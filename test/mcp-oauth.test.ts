// Connexion OAuth d'un serveur MCP distant, avec un faux Runalyze : ses vrais documents de découverte, une fausse
// adresse de jeton et un faux point MCP. Aucun appel réseau.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-oauth-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
process.env.HIVE_URL = 'https://hive.test';

const { saveMcpServer, refreshTools, closeClient, closeAllClients, deleteMcpServer, getMcpServer } = await import('../src/core/mcp.ts');
const { saveOAuthClient, startOAuth, finishOAuth, oauthStatus, disconnectOAuth } = await import('../src/core/mcp-oauth.ts');
const { listSecrets } = await import('../src/core/vault.ts');

const MCP = 'https://runalyze.com/mcp';
// Relevés sur runalyze.com le 1er décembre 2026.
const PRM = {
  resource: 'https://runalyze.com',
  authorization_servers: ['https://runalyze.com'],
  bearer_methods_supported: ['header'],
  scopes_supported: ['mcp.read', 'offline_access'],
};
const AS = {
  issuer: 'https://runalyze.com',
  authorization_endpoint: 'https://runalyze.com/oauth/v2/auth',
  token_endpoint: 'https://runalyze.com/oauth/v2/token',
  revocation_endpoint: 'https://runalyze.com/oauth/v2/revoke',
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  code_challenge_methods_supported: ['S256'],
  scopes_supported: ['mcp.read', 'offline_access'],
};

let validAccess = 'acces-1';
const tokenCalls: Array<{ params: URLSearchParams; authorization: string | null }> = [];
const mcpAuthorizations: Array<string | null> = [];
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers = new Headers(init?.headers);
  if (url === 'https://runalyze.com/.well-known/oauth-protected-resource') return json(PRM);
  if (url === 'https://runalyze.com/.well-known/oauth-authorization-server') return json(AS);
  if (url === AS.token_endpoint) {
    const params = new URLSearchParams(String(init?.body));
    tokenCalls.push({ params, authorization: headers.get('authorization') });
    return params.get('grant_type') === 'refresh_token'
      ? json({ access_token: 'acces-2', token_type: 'Bearer', expires_in: 3600, refresh_token: 'renouv-2', scope: 'mcp.read offline_access' })
      : json({ access_token: 'acces-1', token_type: 'Bearer', expires_in: 3600, refresh_token: 'renouv-1', scope: 'mcp.read offline_access' });
  }
  if (url === MCP) {
    if ((init?.method ?? 'GET') !== 'POST') return new Response(null, { status: 405 });
    mcpAuthorizations.push(headers.get('authorization'));
    if (headers.get('authorization') !== `Bearer ${validAccess}`) {
      return json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Invalid authentication token.' } }, 401, {
        'www-authenticate': 'Bearer resource_metadata="https://runalyze.com/.well-known/oauth-protected-resource", scope="mcp.read"',
      });
    }
    const message = JSON.parse(String(init?.body)) as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (message.id === undefined) return new Response(null, { status: 202 });
    if (message.method === 'initialize') {
      return json({
        jsonrpc: '2.0',
        id: message.id,
        result: { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'runalyze-test', version: '1' } },
      });
    }
    if (message.method === 'tools/list') {
      return json({ jsonrpc: '2.0', id: message.id, result: { tools: [{ name: 'get_activities', inputSchema: { type: 'object' } }] } });
    }
    return json({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'inconnu' } });
  }
  return new Response('introuvable', { status: 404 });
}) as typeof fetch;

after(async () => {
  await closeAllClients();
  globalThis.fetch = realFetch;
});

let firstState = '';
let firstChallenge = '';

test('sans OAuth : aucun jeton envoyé ; avec une application, « Connecter » donne la page d’accord du service', async () => {
  const server = await saveMcpServer({ id: 'runalyze', name: 'Runalyze', transport: 'http', url: MCP });
  assert.ok(server.last_error, 'sans OAuth ni jeton, Runalyze refuse');
  assert.ok(mcpAuthorizations.length > 0 && mcpAuthorizations.every((a) => a === null), 'aucun en-tête Authorization sans OAuth');

  saveOAuthClient('runalyze', 'client-hive', 'secret-hive');
  const url = new URL((await startOAuth('runalyze', MCP))!);
  assert.equal(url.origin + url.pathname, AS.authorization_endpoint);
  assert.equal(url.searchParams.get('client_id'), 'client-hive');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://hive.test/api/oauth/mcp/callback');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.match(url.searchParams.get('scope') ?? '', /mcp\.read/);
  assert.match(url.searchParams.get('scope') ?? '', /offline_access/, 'sans offline_access, pas de renouvellement');
  assert.ok(!url.href.includes('secret-hive'), 'le secret ne part jamais dans l’adresse');
  firstState = url.searchParams.get('state')!;
  firstChallenge = url.searchParams.get('code_challenge')!;
  assert.ok(firstState && firstChallenge);
});

test('retour : state inconnu refusé sans appel ; puis code échangé (vérificateur, authentification Basic), une seule fois', async () => {
  const serverUrlOf = (id: string) => getMcpServer(id)?.url ?? undefined;
  await assert.rejects(finishOAuth('inconnu', 'code-x', serverUrlOf), /expirée ou inconnue/);
  assert.equal(tokenCalls.length, 0, 'aucun appel à l’adresse de jeton pour un state inconnu');

  assert.equal(await finishOAuth(firstState, 'code-1', serverUrlOf), 'runalyze');
  const call = tokenCalls.at(-1)!;
  assert.equal(call.params.get('grant_type'), 'authorization_code');
  assert.equal(call.params.get('code'), 'code-1');
  assert.equal(call.params.get('redirect_uri'), 'https://hive.test/api/oauth/mcp/callback');
  const verifier = call.params.get('code_verifier')!;
  assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'), firstChallenge, 'le vérificateur correspond au défi');
  assert.equal(call.authorization, `Basic ${Buffer.from('client-hive:secret-hive').toString('base64')}`);

  const status = oauthStatus('runalyze');
  assert.equal(status.connected, true);
  assert.ok(!/acces-1|renouv-1|secret-hive/.test(JSON.stringify(status)), 'ni jetons ni secret dans l’état renvoyé');

  await assert.rejects(finishOAuth(firstState, 'code-1', serverUrlOf), /expirée ou inconnue/, 'un state ne sert qu’une fois');
});

test('« Connecter » déjà connecté : les jetons gardés suffisent ; un state expiré (plus de 10 minutes) est refusé', async () => {
  assert.equal(await startOAuth('runalyze', MCP), null, 'pas de nouvelle page d’accord');
  disconnectOAuth('runalyze');
  const url = new URL((await startOAuth('runalyze', MCP))!);
  const realNow = Date.now;
  Date.now = () => realNow() + 11 * 60_000;
  try {
    await assert.rejects(finishOAuth(url.searchParams.get('state')!, 'code-2', () => MCP), /expirée ou inconnue/);
  } finally {
    Date.now = realNow;
  }
});

test('une connexion de fond sans jeton échoue clairement, sans casser l’autorisation en cours', async () => {
  const url = new URL((await startOAuth('runalyze', MCP))!);
  await closeClient('runalyze');
  await assert.rejects(refreshTools('runalyze'), /Connexion OAuth à faire/);
  assert.equal(await finishOAuth(url.searchParams.get('state')!, 'code-3', () => MCP), 'runalyze');
});

test('les connexions envoient le jeton, et le renouvellent quand le service le refuse', async () => {
  mcpAuthorizations.length = 0;
  await closeClient('runalyze');
  assert.equal((await refreshTools('runalyze')).length, 1);
  assert.ok(mcpAuthorizations.every((a) => a === 'Bearer acces-1'));

  // Le service n'accepte plus acces-1 : le SDK renouvelle avec le jeton de renouvellement, puis réessaie.
  validAccess = 'acces-2';
  mcpAuthorizations.length = 0;
  await closeClient('runalyze');
  assert.equal((await refreshTools('runalyze')).length, 1);
  const refresh = tokenCalls.at(-1)!;
  assert.equal(refresh.params.get('grant_type'), 'refresh_token');
  assert.equal(refresh.params.get('refresh_token'), 'renouv-1');
  assert.equal(mcpAuthorizations.at(-1), 'Bearer acces-2');
  // Les nouveaux jetons sont gardés : une nouvelle connexion part directement avec acces-2.
  mcpAuthorizations.length = 0;
  await closeClient('runalyze');
  await refreshTools('runalyze');
  assert.equal(mcpAuthorizations[0], 'Bearer acces-2');
});

test('supprimer le serveur efface son application et ses jetons', async () => {
  assert.ok(listSecrets().some((s) => s.name.startsWith('mcp.runalyze.oauth.')));
  await deleteMcpServer('runalyze');
  assert.ok(!listSecrets().some((s) => s.name.startsWith('mcp.runalyze.')));
});
