// Le dossier partagé de Hive : {{data}}/fichiers, celui du serveur MCP « Fichiers » (lire, écrire du texte, chercher,
// déplacer). On n'y dépose que sur demande explicite ; tout agent qui a ses outils le voit. Hive y ajoute ce que le MCP
// ne sait pas faire : déposer un fichier binaire (un PDF), joindre un fichier à un mail, faire lire un PDF à Claude, et
// le gérer depuis l'interface. Il est compris dans la sauvegarde (src/core/backup.ts).
// Aucun chemin ne sort du dossier : ni « .. », ni chemin absolu, ni lien symbolique qui mènerait ailleurs.
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';

export const MAX_SHARED_FILE_BYTES = 10 * 1024 * 1024;

export const sharedRoot = (): string => path.join(config.dataDir, 'fichiers');

/** Un chemin relatif au dossier partagé, vérifié : il reste dedans, même à travers les liens symboliques. */
export function resolveShared(relative: string, { mustExist = true } = {}): string {
  const clean = relative.trim().replace(/^\/+/, '');
  if (!clean || clean.includes('\0') || path.isAbsolute(clean) || clean.split(/[/\\]/).includes('..')) {
    throw new Error(`Chemin refusé : « ${relative} » (un chemin dans le dossier partagé, sans « .. »).`);
  }
  fs.mkdirSync(sharedRoot(), { recursive: true });
  const root = fs.realpathSync(sharedRoot());
  const target = path.resolve(root, clean);
  // Le dossier parent existant le plus proche, résolu : un lien symbolique vers l'extérieur est refusé.
  let parent = path.dirname(target);
  while (!fs.existsSync(parent)) parent = path.dirname(parent);
  const real = fs.realpathSync(parent);
  const inside = (p: string) => p === root || p.startsWith(root + path.sep);
  if (!inside(real)) throw new Error(`Chemin refusé : « ${relative} » sort du dossier partagé.`);
  if (fs.existsSync(target)) {
    if (!inside(fs.realpathSync(target))) throw new Error(`Chemin refusé : « ${relative} » sort du dossier partagé.`);
  } else if (mustExist) {
    throw new Error(`Fichier introuvable dans le dossier partagé : ${clean}.`);
  }
  return target;
}

export function readShared(relative: string): { name: string; data: Buffer } {
  const file = resolveShared(relative);
  const stat = fs.statSync(file);
  if (!stat.isFile()) throw new Error(`« ${relative} » n’est pas un fichier.`);
  if (stat.size > MAX_SHARED_FILE_BYTES) throw new Error(`« ${relative} » est trop gros : 10 Mo au plus.`);
  return { name: path.basename(file), data: fs.readFileSync(file) };
}

/** Dépose un fichier, sans jamais en écraser un (le CV que tu y as mis, par exemple). Renvoie son chemin relatif. */
export function depositShared(relative: string, data: Buffer): string {
  if (data.length > MAX_SHARED_FILE_BYTES) throw new Error('Fichier trop gros : 10 Mo au plus.');
  const file = resolveShared(relative, { mustExist: false });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(file, data, { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(`Un fichier « ${relative} » existe déjà dans le dossier partagé : choisis un autre nom.`);
    throw error;
  }
  return path.relative(fs.realpathSync(sharedRoot()), file).split(path.sep).join('/');
}

export function deleteShared(relative: string): void {
  const file = resolveShared(relative);
  if (!fs.statSync(file).isFile()) throw new Error(`« ${relative} » n’est pas un fichier.`);
  fs.rmSync(file);
}

export interface SharedEntry {
  path: string;
  size: number;
  modified: string;
}

/** Tous les fichiers du dossier partagé (sous-dossiers compris), du plus récent au plus ancien. */
export function listShared(limit = 500): SharedEntry[] {
  const root = sharedRoot();
  if (!fs.existsSync(root)) return [];
  const entries: SharedEntry[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entries.length >= limit) return;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const stat = fs.statSync(full);
        entries.push({ path: path.relative(root, full).split(path.sep).join('/'), size: stat.size, modified: stat.mtime.toISOString() });
      }
    }
  };
  walk(root);
  return entries.sort((a, b) => b.modified.localeCompare(a.modified));
}

const TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  txt: 'text/plain',
  md: 'text/markdown',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  ics: 'text/calendar',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** Le type d'un fichier d'après son extension. */
export function mediaTypeOf(name: string): string {
  return TYPES[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
}

export const isText = (mediaType: string) => mediaType.startsWith('text/') || mediaType === 'application/json' || mediaType === 'application/xml';
