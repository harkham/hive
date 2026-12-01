// Le coffre : secrets chiffrés en AES-256-GCM dans la base.
// La clé vient de HIVE_VAULT_KEY (32 octets en base64, à mettre dans le Secret Kubernetes en production).
// Sans elle, une clé est générée dans data/vault.key : à sauvegarder, sans elle les secrets sont illisibles.
// Les valeurs ne sont jamais renvoyées par l'API ni montrées à Claude : seuls les noms le sont.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.ts';
import { db, now } from './db.ts';

const NAME_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
let cachedKey: Buffer | undefined;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  const fromEnv = process.env.HIVE_VAULT_KEY;
  if (fromEnv) {
    const decoded = Buffer.from(fromEnv, 'base64');
    if (decoded.length !== 32) throw new Error('HIVE_VAULT_KEY doit faire 32 octets encodés en base64 (openssl rand -base64 32).');
    return (cachedKey = decoded);
  }
  const file = path.join(config.dataDir, 'vault.key');
  if (!fs.existsSync(file)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(file, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    console.warn(`[coffre] Nouvelle clé générée dans ${file} : sauvegarde-la, ou définis HIVE_VAULT_KEY.`);
  }
  return (cachedKey = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64'));
}

/**
 * Une clé à part pour un autre usage (ex. chiffrer les sauvegardes), tirée de celle du coffre : la même clé
 * HIVE_VAULT_KEY suffit à tout relire, sans que la clé du coffre serve telle quelle à autre chose.
 */
export function derivedKey(purpose: string): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', key(), Buffer.alloc(0), purpose, 32));
}

export function setSecret(name: string, value: string): void {
  if (!NAME_PATTERN.test(name)) throw new Error('Nom de secret invalide : lettres, chiffres et . _ : - uniquement.');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const at = now();
  db()
    .prepare(
      `INSERT INTO secrets (name, iv, tag, data, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET iv = excluded.iv, tag = excluded.tag, data = excluded.data, updated_at = excluded.updated_at`,
    )
    .run(name, iv.toString('base64'), cipher.getAuthTag().toString('base64'), data.toString('base64'), at, at);
}

export function getSecret(name: string): string | undefined {
  const row = db().prepare('SELECT iv, tag, data FROM secrets WHERE name = ?').get(name) as
    | { iv: string; tag: string; data: string }
    | undefined;
  if (!row) return undefined;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(row.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(row.data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(`Le secret « ${name} » ne peut pas être déchiffré : la clé du coffre a changé ?`);
  }
}

export const hasSecret = (name: string): boolean => !!db().prepare('SELECT 1 FROM secrets WHERE name = ?').get(name);

export function deleteSecret(name: string): void {
  db().prepare('DELETE FROM secrets WHERE name = ?').run(name);
}

export function deleteSecretsWithPrefix(prefix: string): void {
  db().prepare("DELETE FROM secrets WHERE substr(name, 1, length(?)) = ?").run(prefix, prefix);
}

export function listSecrets(): Array<{ name: string; updated_at: string }> {
  return db().prepare('SELECT name, updated_at FROM secrets ORDER BY name').all() as Array<{ name: string; updated_at: string }>;
}

/**
 * Remplace dans une valeur de configuration {{secret:NOM}} par le secret déchiffré et {{data}} par le dossier de données.
 * Sert aux en-têtes et variables d'environnement des serveurs MCP : la configuration enregistrée ne contient que les modèles.
 */
export function resolveTemplate(template: string): string {
  return template
    .replaceAll('{{data}}', config.dataDir)
    .replace(/\{\{secret:([A-Za-z0-9_.:-]+)\}\}/g, (_match, name: string) => {
      const value = getSecret(name);
      if (value === undefined) throw new Error(`Secret manquant dans le coffre : ${name}`);
      return value;
    });
}
