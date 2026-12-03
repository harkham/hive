// Les voix du serveur vues par Hive (Piper, Google) : liste des voix, synthèse relayée et clé Google, avec un faux Piper
// et un faux Google (aucun appel réseau).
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
const googleCalls: Array<{ path: string; key: string | null; body?: Record<string, unknown> }> = [];
const GOOD_KEY = 'AIza-cle-de-test-valide-0123456789';
let down = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.host === 'texttospeech.googleapis.com') {
    const key = new Headers(init?.headers).get('x-goog-api-key');
    googleCalls.push({ path: `${url.pathname}${url.search}`, key, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    if (key !== GOOD_KEY) return Response.json({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }, { status: 400 });
    if (url.pathname === '/v1/voices') {
      return Response.json({
        voices: [
          { name: 'fr-FR-Chirp3-HD-Puck', ssmlGender: 'MALE', languageCodes: ['fr-FR'] },
          { name: 'fr-FR-Neural2-A', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
          { name: 'fr-FR-Chirp3-HD-Aoede', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
          { name: 'fr-FR-Chirp3-HD-Kore', ssmlGender: 'FEMALE', languageCodes: ['fr-FR'] },
        ],
      });
    }
    if (url.pathname === '/v1/text:synthesize') return Response.json({ audioContent: Buffer.from('ID3').toString('base64') });
    return new Response('introuvable', { status: 404 });
  }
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

const PIPER_VOICES = [
  { id: 'fr_FR-siwis-medium', nom: 'Siwis, voix de femme', source: 'piper' },
  { id: 'fr_FR-tom-medium', nom: 'Tom, voix d’homme', source: 'piper' },
];

test('les voix de Piper, avec un nom lisible ; sans clé, pas de voix de Google ni d’appel à Google', async () => {
  const res = await app.inject({ method: 'GET', url: '/api/voix' });
  assert.deepEqual(res.json(), { google: false, piper: true, voix: PIPER_VOICES });
  assert.equal(googleCalls.length, 0);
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
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), { google: false, piper: false, voix: [] });
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'x', voix: 'fr_FR-siwis-medium' } });
  assert.equal(res.statusCode, 502);
  assert.match(res.json().message, /La voix du serveur ne répond pas/);
  down = false;
});

test('clé Google : vérifiée en listant les voix françaises, refusée sans rien garder, puis retirée', async () => {
  const refused = await app.inject({ method: 'PUT', url: '/api/voix/google', payload: { apiKey: 'AIza-mauvaise-cle-0123456789' } });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json().message, /Clé refusée par Google : API key not valid/);
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix/google' })).json(), { configured: false });

  const saved = await app.inject({ method: 'PUT', url: '/api/voix/google', payload: { apiKey: ` ${GOOD_KEY} ` } });
  assert.deepEqual(saved.json(), { configured: true, voix: 3 });
  assert.equal(googleCalls.at(-1)!.path, '/v1/voices?languageCode=fr-FR');
  assert.equal(googleCalls.at(-1)!.key, GOOD_KEY);

  // Les voix françaises Chirp 3 HD seulement (pas Neural2), Aoede d'abord (la voix par défaut), puis celles de Piper.
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), {
    google: true,
    piper: true,
    voix: [
      { id: 'fr-FR-Chirp3-HD-Aoede', nom: 'Aoede, voix de femme', source: 'google' },
      { id: 'fr-FR-Chirp3-HD-Kore', nom: 'Kore, voix de femme', source: 'google' },
      { id: 'fr-FR-Chirp3-HD-Puck', nom: 'Puck, voix d’homme', source: 'google' },
      ...PIPER_VOICES,
    ],
  });

  // Une phrase avec une voix de Google : la vitesse est passée telle quelle, le son revient en MP3.
  const before = synthesized.length;
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr-FR-Chirp3-HD-Aoede', vitesse: 1.25 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.rawPayload.toString(), 'ID3');
  assert.deepEqual(googleCalls.at(-1), {
    path: '/v1/text:synthesize',
    key: GOOD_KEY,
    body: { input: { text: 'Bonjour.' }, voice: { languageCode: 'fr-FR', name: 'fr-FR-Chirp3-HD-Aoede' }, audioConfig: { audioEncoding: 'MP3', speakingRate: 1.25 } },
  });
  assert.equal(synthesized.length, before); // Piper n'a rien reçu

  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/voix/google' })).json(), { configured: false });
  const without = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr-FR-Chirp3-HD-Aoede' } });
  assert.equal(without.statusCode, 404);
  assert.match(without.json().message, /Pas de clé Google/);
});
