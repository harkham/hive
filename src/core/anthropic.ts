// La clé de l'API Claude : saisie dans l'interface (rangée dans le coffre), ou à défaut ANTHROPIC_API_KEY.
// Celle de l'interface l'emporte : elle permet de changer de clé sans toucher au serveur.
import Anthropic from '@anthropic-ai/sdk';
import { db } from './db.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

export const API_KEY_SECRET = 'anthropic.api_key';

export interface ApiKeyStatus {
  source: 'interface' | 'environnement' | 'aucune';
  updatedAt: string | null;
}

export function apiKeyStatus(): ApiKeyStatus {
  if (getSecret(API_KEY_SECRET)) {
    const row = db().prepare('SELECT updated_at FROM secrets WHERE name = ?').get(API_KEY_SECRET) as { updated_at: string };
    return { source: 'interface', updatedAt: row.updated_at };
  }
  return { source: process.env.ANTHROPIC_API_KEY ? 'environnement' : 'aucune', updatedAt: null };
}

// Un client par clé : si la clé change, le suivant est créé avec la nouvelle.
let cached: { key: string | undefined; client: Anthropic } | undefined;

export function anthropicClient(): Anthropic {
  const key = getSecret(API_KEY_SECRET) ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('Aucune clé API Claude : ajoute-la dans Réglages (ou ANTHROPIC_API_KEY dans .env).');
  if (cached?.key !== key) cached = { key, client: new Anthropic({ apiKey: key }) };
  return cached.client;
}

/** Vérifie une clé avec un appel gratuit (la liste des modèles) : rien n'est facturé. */
export async function testApiKey(key: string): Promise<void> {
  try {
    await new Anthropic({ apiKey: key, maxRetries: 0, timeout: 15_000 }).models.list({ limit: 1 });
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw new Error('Clé refusée par l’API Claude.');
    if (error instanceof Anthropic.PermissionDeniedError) throw new Error('Clé valide, mais sans accès à l’API (droits du workspace ?).');
    if (error instanceof Anthropic.APIConnectionError) throw new Error('Impossible de joindre l’API Claude : vérifie la connexion.');
    throw error;
  }
}

/** Teste la clé, puis la range dans le coffre. Rien n'est enregistré si le test échoue. */
export async function saveApiKey(key: string, test: (key: string) => Promise<void> = testApiKey): Promise<ApiKeyStatus> {
  const trimmed = key.trim();
  if (!trimmed.startsWith('sk-ant-')) throw new Error('Ce n’est pas une clé API Claude (elle commence par « sk-ant- »).');
  await test(trimmed);
  setSecret(API_KEY_SECRET, trimmed);
  return apiKeyStatus();
}

export function deleteApiKey(): ApiKeyStatus {
  deleteSecret(API_KEY_SECRET);
  return apiKeyStatus();
}

/** Teste la clé active (celle de l'interface, sinon celle de l'environnement). */
export async function testActiveKey(): Promise<void> {
  const key = getSecret(API_KEY_SECRET) ?? process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('Aucune clé à tester.');
  await testApiKey(key);
}
