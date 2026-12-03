// Les voix du serveur vues par Hive (Google, Chirp 3 HD) : liste des voix, synthèse relayée et clé Google, avec un faux
// Google (aucun appel réseau).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-voix-'));

const { default: Fastify } = await import('fastify');
const { registerVoiceApi } = await import('../src/api-voice.ts');

const googleCalls: Array<{ path: string; key: string | null; body?: Record<string, unknown> }> = [];
const GOOD_KEY = 'AIza-cle-de-test-valide-0123456789';
let down = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  if (url.host !== 'texttospeech.googleapis.com') throw new Error(`Appel inattendu : ${url}`);
  if (down) throw new TypeError('fetch failed');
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
}) as typeof fetch;
after(() => {
  globalThis.fetch = realFetch;
});

const app = Fastify();
await registerVoiceApi(app);

test('sans clé : aucune voix du serveur, aucun appel à Google, et une phrase est refusée clairement', async () => {
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), { google: false, voix: [] });
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr-FR-Chirp3-HD-Aoede' } });
  assert.equal(res.statusCode, 404);
  assert.match(res.json().message, /Pas de clé Google/);
  assert.equal(googleCalls.length, 0);
});

test('un nom de voix suspect, ou une ancienne voix de Piper, est refusé avant d’appeler Google', async () => {
  for (const voix of ['../../etc/passwd', 'fr_FR-siwis-medium']) {
    const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'x', voix } });
    assert.equal(res.statusCode, 500); // ZodError : le serveur de Hive en fait une 400 (gestionnaire d'erreurs de server.ts)
  }
  assert.equal(googleCalls.length, 0);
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

  // Les voix françaises Chirp 3 HD seulement (pas Neural2), Aoede d'abord (la voix par défaut).
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), {
    google: true,
    voix: [
      { id: 'fr-FR-Chirp3-HD-Aoede', nom: 'Aoede, voix de femme' },
      { id: 'fr-FR-Chirp3-HD-Kore', nom: 'Kore, voix de femme' },
      { id: 'fr-FR-Chirp3-HD-Puck', nom: 'Puck, voix d’homme' },
    ],
  });

  // Une phrase : la vitesse est passée telle quelle, le son revient en MP3.
  const res = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr-FR-Chirp3-HD-Aoede', vitesse: 1.25 } });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.rawPayload.toString(), 'ID3');
  assert.deepEqual(googleCalls.at(-1), {
    path: '/v1/text:synthesize',
    key: GOOD_KEY,
    body: { input: { text: 'Bonjour.' }, voice: { languageCode: 'fr-FR', name: 'fr-FR-Chirp3-HD-Aoede' }, audioConfig: { audioEncoding: 'MP3', speakingRate: 1.25 } },
  });

  // Google injoignable : plus de voix du serveur (l'appareil prend le relais), et une erreur claire pour une phrase.
  down = true;
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), { google: false, voix: [] });
  const unreachable = await app.inject({ method: 'POST', url: '/api/voix/parler', payload: { texte: 'Bonjour.', voix: 'fr-FR-Chirp3-HD-Aoede' } });
  assert.equal(unreachable.statusCode, 502);
  assert.match(unreachable.json().message, /La voix de Google ne répond pas/);
  down = false;

  assert.deepEqual((await app.inject({ method: 'DELETE', url: '/api/voix/google' })).json(), { configured: false });
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/voix' })).json(), { google: false, voix: [] });
});
