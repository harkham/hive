// Les voix du serveur pour la conversation vocale : celles de Google (Chirp 3 HD), avec une clé d'API rangée dans le
// coffre (Réglages → Voix). Hive liste leurs voix et relaie à Google chaque phrase à dire ; le navigateur reçoit le
// son. Le texte lu part chez Google ; le premier million de caractères par mois est gratuit.
// Sans clé, ou si Google ne répond pas, l'interface garde les voix de l'appareil.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { deleteSecret, getSecret, hasSecret, setSecret } from './core/vault.ts';

/** La clé d'API Google, limitée à Text-to-Speech. */
export const GOOGLE_TTS_SECRET = 'google.tts_api_key';
const GOOGLE_TTS = 'https://texttospeech.googleapis.com/v1';
/** Seules les voix françaises Chirp 3 HD sont proposées : leur nom dit la langue et le modèle. */
const GOOGLE_PREFIX = 'fr-FR-Chirp3-HD-';
/** Proposée par défaut quand elle existe : une voix de femme. */
const GOOGLE_DEFAULT = `${GOOGLE_PREFIX}Aoede`;

export interface ServerVoice {
  id: string;
  nom: string;
}

const Speak = z.object({
  texte: z.string().trim().min(1).max(1500),
  voix: z.string().regex(/^fr-FR-Chirp3-HD-\w{1,40}$/, 'Voix inconnue'),
  // 1 : vitesse normale.
  vitesse: z.number().min(0.5).max(2).default(1),
});

const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Le message d'une erreur de Google ({ error: { message } }), lisible tel quel (API désactivée, clé refusée…). */
async function googleError(response: Response): Promise<string> {
  const data = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
  return data.error?.message ?? `erreur ${response.status}`;
}

/** Les voix françaises Chirp 3 HD que Google propose avec cette clé, la voix par défaut d'abord. */
async function googleVoices(key: string): Promise<ServerVoice[]> {
  const response = await fetch(`${GOOGLE_TTS}/voices?languageCode=fr-FR`, { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(await googleError(response));
  const { voices = [] } = (await response.json()) as { voices?: Array<{ name: string; ssmlGender?: string; languageCodes?: string[] }> };
  const gender: Record<string, string> = { FEMALE: ', voix de femme', MALE: ', voix d’homme' };
  return voices
    .filter((v) => v.name.startsWith(GOOGLE_PREFIX) && v.languageCodes?.includes('fr-FR'))
    .sort((a, b) => Number(b.name === GOOGLE_DEFAULT) - Number(a.name === GOOGLE_DEFAULT) || a.name.localeCompare(b.name))
    .map((v) => ({ id: v.name, nom: `${v.name.slice(GOOGLE_PREFIX.length)}${gender[v.ssmlGender ?? ''] ?? ''}` }));
}

/** Les voix de Google si une clé est enregistrée ; aucune si Google refuse ou ne répond pas (l'appareil prend le relais). */
async function googleList(): Promise<ServerVoice[]> {
  const key = getSecret(GOOGLE_TTS_SECRET);
  if (!key) return [];
  try {
    return await googleVoices(key);
  } catch {
    return [];
  }
}

export async function registerVoiceApi(app: FastifyInstance): Promise<void> {
  // La première voix est celle que l'interface prend par défaut.
  app.get('/api/voix', async () => {
    const voix = await googleList();
    return { google: voix.length > 0, voix };
  });

  app.post('/api/voix/parler', async (req, reply) => {
    const { texte, voix, vitesse } = Speak.parse(req.body);
    const key = getSecret(GOOGLE_TTS_SECRET);
    if (!key) throw httpError(404, 'Pas de clé Google pour les voix (Réglages → Voix).');
    let google: Response;
    try {
      google = await fetch(`${GOOGLE_TTS}/text:synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({
          input: { text: texte },
          voice: { languageCode: 'fr-FR', name: voix },
          audioConfig: { audioEncoding: 'MP3', speakingRate: vitesse },
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw httpError(502, `La voix de Google ne répond pas : ${messageOf(error)}`);
    }
    if (!google.ok) throw httpError(502, `La voix de Google a échoué : ${await googleError(google)}`);
    const { audioContent } = (await google.json()) as { audioContent?: string };
    if (!audioContent) throw httpError(502, 'La voix de Google n’a pas renvoyé de son.');
    return reply.header('content-type', 'audio/mpeg').header('cache-control', 'no-store').send(Buffer.from(audioContent, 'base64'));
  });

  // La clé Google : vérifiée en demandant les voix françaises (une clé refusée, une API désactivée ou sans voix
  // française n'est pas gardée), puis chiffrée dans le coffre. Elle n'est jamais réaffichée.
  app.get('/api/voix/google', async () => ({ configured: hasSecret(GOOGLE_TTS_SECRET) }));

  app.put('/api/voix/google', async (req) => {
    const { apiKey } = z.object({ apiKey: z.string().trim().min(20, 'Clé trop courte').max(200) }).parse(req.body);
    let voices: ServerVoice[];
    try {
      voices = await googleVoices(apiKey);
    } catch (error) {
      throw httpError(400, `Clé refusée par Google : ${messageOf(error)}`);
    }
    if (voices.length === 0) throw httpError(400, 'Google ne propose aucune voix française Chirp 3 HD avec cette clé.');
    setSecret(GOOGLE_TTS_SECRET, apiKey);
    return { configured: true, voix: voices.length };
  });

  app.delete('/api/voix/google', async () => {
    deleteSecret(GOOGLE_TTS_SECRET);
    return { configured: false };
  });
}
