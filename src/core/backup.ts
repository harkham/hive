// Sauvegarde de Hive dans un dossier de ton Google Drive, chaque nuit à 3 h (et à la demande, depuis Réglages).
//
// Ce qui est gardé : une copie cohérente de la base (agents réglés, carnet, conversations, historique, coffre déjà
// chiffré), le dossier des agents (leurs consignes) et l'espace du serveur MCP Fichiers. Le reste de /data se
// reconstruit tout seul (index du registre MCP, cache npm, copie locale du budget Actual).
// L'archive est chiffrée (AES-256-GCM) avec une clé tirée de HIVE_VAULT_KEY : Google ne peut pas la lire, et il faut
// cette clé pour la restaurer (scripts/dechiffrer-sauvegarde.ts). On garde les 7 dernières, puis une par semaine
// pendant 4 semaines.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Cron } from 'croner';
import { config } from '../config.ts';
import { drive, folderIdFrom, googleStatus } from '../tools/google-drive.ts';
import { db } from './db.ts';
import { notify } from './push.ts';
import { derivedKey } from './vault.ts';

/** Les dossiers de /data gardés avec la base. */
const INCLUDED = ['agents', 'fichiers'];
const PREFIX = 'hive-sauvegarde-';
const MAGIC = Buffer.from('HIVESAV1');
const KEEP_RECENT = 7;
const KEEP_WEEKS = 4;

export interface BackupResult {
  at: string;
  ok: boolean;
  /** Nom du fichier dans Drive. */
  name?: string;
  /** Taille de l'archive chiffrée, en octets. */
  size?: number;
  /** Anciennes sauvegardes supprimées par la rotation. */
  deleted?: number;
  error?: string;
}

interface BackupState {
  folder: { id: string; name: string } | null;
  last: BackupResult | null;
}

const stateFile = () => path.join(config.dataDir, 'sauvegarde.json');
const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

export function backupState(): BackupState {
  try {
    return { folder: null, last: null, ...(JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as Partial<BackupState>) };
  } catch {
    return { folder: null, last: null };
  }
}

function saveState(patch: Partial<BackupState>): BackupState {
  const next = { ...backupState(), ...patch };
  fs.writeFileSync(stateFile(), JSON.stringify(next, null, 2));
  return next;
}

/** Le dossier Drive des sauvegardes, d'après son lien : il doit exister et Hive doit pouvoir y écrire. */
export async function setBackupFolder(link: string): Promise<BackupState> {
  const id = folderIdFrom(link);
  const folder = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType,parents,capabilities(canAddChildren)' })).json()) as {
    id: string;
    name: string;
    mimeType: string;
    parents?: string[];
    capabilities?: { canAddChildren?: boolean };
  };
  if (folder.mimeType !== 'application/vnd.google-apps.folder') throw badRequest(`« ${folder.name} » n’est pas un dossier.`);
  if (!folder.capabilities?.canAddChildren) throw badRequest(`Hive ne peut pas écrire dans « ${folder.name} ».`);
  // Affiché avec son dossier parent (« Sauvegarde/Hive ») quand on peut le lire.
  let name = folder.name;
  if (folder.parents?.[0]) {
    try {
      const parent = (await (await drive(`/files/${encodeURIComponent(folder.parents[0])}`, { fields: 'name' })).json()) as { name: string };
      if (parent.name && parent.name !== 'My Drive' && parent.name !== 'Mon Drive') name = `${parent.name}/${folder.name}`;
    } catch {
      // parent illisible : le nom du dossier suffit
    }
  }
  return saveState({ folder: { id: folder.id, name } });
}

export function clearBackupFolder(): BackupState {
  return saveState({ folder: null });
}

// ---- Chiffrement : « HIVESAV1 », vecteur d'initialisation (12 octets), données chiffrées, étiquette (16 octets).
export function encryptBackup(data: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey('hive-sauvegarde'), iv);
  return Buffer.concat([MAGIC, iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

export function decryptBackup(file: Buffer): Buffer {
  if (!file.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Ce fichier n’est pas une sauvegarde de Hive.');
  const iv = file.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = file.subarray(file.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey('hive-sauvegarde'), iv);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(file.subarray(MAGIC.length + 12, file.length - 16)), decipher.final()]);
  } catch {
    throw new Error('Déchiffrement impossible : ce n’est pas la clé du coffre (HIVE_VAULT_KEY) qui a fait cette sauvegarde, ou le fichier est abîmé.');
  }
}

/** L'archive (.tar.gz) : la copie de la base, puis les dossiers gardés qui existent. */
async function archive(): Promise<Buffer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-sauvegarde-'));
  try {
    const snapshot = path.join(dir, 'hive.db');
    // Une copie cohérente, prise pendant que Hive tourne (les écritures en cours attendent la fin).
    db().exec(`VACUUM INTO '${snapshot.replaceAll("'", "''")}'`);
    const folders = INCLUDED.filter((name) => fs.existsSync(path.join(config.dataDir, name)));
    const { stdout } = await promisify(execFile)('tar', ['-czf', '-', '-C', dir, 'hive.db', '-C', config.dataDir, ...folders], {
      encoding: 'buffer',
      maxBuffer: 500 * 1024 * 1024,
    });
    return stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Envoi en reprise possible (pas de limite de taille, contrairement à l'envoi en une requête). */
async function upload(folderId: string, name: string, data: Buffer): Promise<void> {
  const start = await drive(
    'https://www.googleapis.com/upload/drive/v3/files',
    { uploadType: 'resumable' },
    {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-type': 'application/octet-stream', 'x-upload-content-length': String(data.length) },
      body: JSON.stringify({ name, parents: [folderId], description: 'Sauvegarde de Hive, chiffrée avec la clé du coffre (HIVE_VAULT_KEY).' }),
    },
  );
  const location = start.headers.get('location');
  if (!location) throw new Error('Google Drive n’a pas renvoyé d’adresse d’envoi.');
  await drive(location, {}, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(data) });
}

/** Semaine ISO d'une date (« 2026-W49 ») : une sauvegarde gardée par semaine au-delà des plus récentes. */
function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const week = Math.ceil(((d.getTime() - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/** Les sauvegardes à supprimer : on garde les 7 plus récentes, puis la plus récente de chacune des 4 semaines suivantes. */
export function expiredBackups<T extends { createdTime: string }>(files: T[]): T[] {
  const sorted = [...files].sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  const weeks = new Set<string>();
  return sorted.filter((file, i) => {
    if (i < KEEP_RECENT) return false;
    const week = isoWeek(new Date(file.createdTime));
    if (weeks.has(week) || weeks.size >= KEEP_WEEKS) return true;
    weeks.add(week);
    return false;
  });
}

async function rotate(folderId: string): Promise<number> {
  const q = `'${folderId}' in parents and name contains '${PREFIX}' and trashed = false`;
  const { files } = (await (await drive('/files', { q, fields: 'files(id,name,createdTime)', pageSize: '200' })).json()) as {
    files: Array<{ id: string; name: string; createdTime: string }>;
  };
  let deleted = 0;
  for (const file of expiredBackups(files)) {
    try {
      await drive(`/files/${encodeURIComponent(file.id)}`, {}, { method: 'DELETE' });
      deleted++;
    } catch {
      // un fichier que Hive n'a pas créé (copié à la main) : Google refuse, on le laisse
    }
  }
  return deleted;
}

let running: Promise<BackupResult> | null = null;

/** Fait une sauvegarde maintenant (une seule à la fois). Une erreur est gardée dans l'état et notifiée. */
export function runBackup(): Promise<BackupResult> {
  // Libéré après coup (.finally) : une erreur immédiate ne doit pas laisser le verrou pris.
  running ??= backup().finally(() => {
    running = null;
  });
  return running;
}

/** « 2026-12-02_03h00 », à l'heure de Paris. */
const stamp = (at: Date) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone: config.timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
    .format(at)
    .replace(' ', '_')
    .replace(':', 'h');

async function backup(): Promise<BackupResult> {
  const at = new Date();
  try {
    const { folder } = backupState();
    if (!folder) throw new Error('Aucun dossier de sauvegarde : choisis-en un dans Réglages.');
    if (!googleStatus().connected) throw new Error('Google Drive n’est pas connecté : connecte-le dans Outils.');
    const data = encryptBackup(await archive());
    const name = `${PREFIX}${stamp(at)}.enc`;
    await upload(folder.id, name, data);
    const deleted = await rotate(folder.id);
    return saveState({ last: { at: at.toISOString(), ok: true, name, size: data.length, deleted } }).last!;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    notify('erreur', { title: 'Sauvegarde de Hive : échec', body: message, url: '#/reglages', tag: 'sauvegarde' });
    return saveState({ last: { at: at.toISOString(), ok: false, error: message } }).last!;
  }
}

let job: Cron | undefined;

/** Chaque nuit à 3 h, si un dossier est choisi. */
export function startBackups(): void {
  job ??= new Cron('0 3 * * *', { timezone: config.timezone, protect: true }, () => {
    if (backupState().folder) void runBackup();
  });
}

export const nextBackup = (): string | null => (backupState().folder ? (job?.nextRun()?.toISOString() ?? null) : null);
