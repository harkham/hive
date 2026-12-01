// La clé d'API d'un agent (webhook) : elle le lance depuis l'extérieur (POST /hooks/<agent>, src/api-hooks.ts). Une clé
// aléatoire par agent, montrée une seule fois ; Hive n'en garde que l'empreinte. Une nouvelle clé rend l'ancienne
// inutilisable ; sans clé créée, rien ne peut lancer l'agent ainsi.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { db, now } from './db.ts';

const digest = (token: string): Buffer => createHash('sha256').update(token).digest();

export interface HookInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

export function hookInfo(agentId: string): HookInfo | null {
  const row = db().prepare('SELECT created_at, last_used_at FROM agent_hooks WHERE agent_id = ?').get(agentId) as
    | { created_at: string; last_used_at: string | null }
    | undefined;
  return row ? { createdAt: row.created_at, lastUsedAt: row.last_used_at } : null;
}

/** Une nouvelle clé pour l'agent (l'ancienne cesse de marcher) ; elle n'est renvoyée qu'ici. */
export function createHook(agentId: string): string {
  // Le préfixe la rend reconnaissable (dans un fichier, un message) ; le reste : 192 bits aléatoires.
  const token = `hive_${randomBytes(24).toString('base64url')}`;
  db()
    .prepare(
      `INSERT INTO agent_hooks (agent_id, token_hash, created_at) VALUES (?, ?, ?)
       ON CONFLICT (agent_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL`,
    )
    .run(agentId, digest(token).toString('hex'), now());
  return token;
}

export function deleteHook(agentId: string): void {
  db().prepare('DELETE FROM agent_hooks WHERE agent_id = ?').run(agentId);
}

/** La clé reçue est-elle celle de cet agent ? (comparaison à temps constant) */
export function checkHook(agentId: string, token: string): boolean {
  const row = db().prepare('SELECT token_hash FROM agent_hooks WHERE agent_id = ?').get(agentId) as { token_hash: string } | undefined;
  if (!row || !timingSafeEqual(Buffer.from(row.token_hash, 'hex'), digest(token))) return false;
  db().prepare('UPDATE agent_hooks SET last_used_at = ? WHERE agent_id = ?').run(now(), agentId);
  return true;
}
