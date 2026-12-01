// La voix neuronale (Piper) vue par Hive : liste des voix et synthèse relayée, avec un faux Piper (aucun appel réseau).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-voix-'));
process.env.PIPER_URL = 'http://piper.test:5000/';

const { default: Fastify } = await import('fastify');
const { registerVoiceApi } = await import('../src/api-voice.ts');

const synthesized: Array<Record<string, unknown>> = [];
let down = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.host !== 'piper.test:5000') throw new Error(`Appel inattendu : ${url}`);
  if (down) throw new TypeError('fetch failed');
  if (url.pathname === '/voices') return Response.json({ 'fr_FR-tom-medium': {}, 'fr_FR-siwis-medium': {} });
  if (url.pathname === '/synthesize' && init?.method === 'POST') {
    synthesized.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return new Response(new Uint8Array([82, 73, 70, 70]), { headers: { 'content-type': 'audio/wav' } });
  }
  return new Response('introuvable', { status: 404 });
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

const app = Fastify();
await registerVoiceApi(app);

test('les voix de Piper, avec un nom lisible', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/voix' });
  assert.deepEqual(res.json(), {
    piper: true,
    voix: [
      { id: 'fr_FR-siwis-medium', nom: 'Siwis, voix de femme' },
      { id: 'fr_FR-tom-medium', nom: 'Tom, voix d’homme' },
    ],
  });
});

test('une phrase : la vitesse devient la durée des sons, le son revient en WAV', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr_FR-tom-medium', vitesse: 1.25 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
  assert.deepEqual([...res.rawPayload], [82, 73, 70, 70]);
  assert.deepEqual(synthesized.at(-1), { text: 'Bonjour.', voice: 'fr_FR-tom-medium', length_scale: 0.8 });
});

test('un nom de voix suspect est refusé avant d’appeler Piper ; Piper injoignable : pas de voix, erreur claire', async () => {
  const before = synthesized.length;
  const bad = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'x', voix: '../../etc/passwd' } });
  assert.equal(bad.statusCode, 500); // ZodError : le serveur de Hive en fait une 400 (gestionnaire d'erreurs de server.ts)
  assert.equal(synthesized.length, before);

  down = true;
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), { piper: false, voix: [] });
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'x', voix: 'fr_FR-siwis-medium' } });
  assert.equal(res.statusCode, 502);
  assert.match(res.json().message, /La voix du serveur ne répond pas/);
  down = false;
});
