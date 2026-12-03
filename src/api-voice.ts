// Les voix du serveur pour la conversation vocale. Hive liste leurs voix et leur relaie chaque phrase à dire ; le
// navigateur reçoit le son.
// - Google (Chirp 3 HD), les plus naturelles : avec une clé d'API rangée dans le coffre (Réglages → Voix). Le texte lu
//   part chez Google ; le premier million de caractères par mois est gratuit.
// - Piper (deploy/piper), un service à part sur le serveur : rien ne sort de chez toi.
// Sans l'une ni l'autre, ou si elles ne répondent pas, l'interface garde les voix de l'appareil.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';
import { deleteSecret, getSecret, hasSecret, setSecret } from './core/vault.ts';

/** La clé d'API Google, limitée à Text-to-Speech. */
export const GOOGLE_TTS_SECRET = 'google.tts_api_key';
const GOOGLE_TTS = 'https://texttospeech.googleapis.com/v1';
/** Seules les voix françaises Chirp 3 HD sont proposées : leur nom dit la langue et le modèle. */
const GOOGLE_PREFIX = 'fr-FR-Chirp3-HD-';
/** Proposée par défaut quand elle existe : une voix de femme, comme Siwis avant elle. */
const GOOGLE_DEFAULT = `${GOOGLE_PREFIX}Aoede`;

export interface ServerVoice {
  id: string;
  nom: string;
  source: 'google' | 'piper';
}

/** Les voix installées dans l'image (deploy/piper/Dockerfile), avec un nom lisible. */
const NAMES: Record<string, string> = {
  'fr_FR-siwis-medium': 'Siwis, voix de femme',
  'fr_FR-tom-medium': 'Tom, voix d’homme',
};

const Speak = z.object({
  texte: z.string().trim().min(1).max(1500),
  voix: z.string().regex(/^[\w-]{1,80}$/, 'Voix inconnue'),
  // 1 : vitesse normale ; Piper la règle par la durée des sons (length_scale), l'inverse de la vitesse.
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
    .map((v) => ({ id: v.name, nom: `${v.name.slice(GOOGLE_PREFIX.length)}${gender[v.ssmlGender ?? ''] ?? ''}`, source: 'google' }));
}

/** Les voix de Google si une clé est enregistrée ; aucune si Google refuse ou ne répond pas (les autres voix restent). */
async function googleList(): Promise<ServerVoice[]> {
  const key = getSecret(GOOGLE_TTS_SECRET);
  if (!key) return [];
  try {
    return await googleVoices(key);
  } catch {
    return [];
  }
}

/** Les voix de Piper ; aucune sans PIPER_URL ou s'il ne répond pas. */
async function piperList(): Promise<ServerVoice[]> {
  if (!config.piperUrl) return [];
  try {
    const response = await fetch(`${config.piperUrl}/voices`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(String(response.status));
    return voiceIds(await response.json())
      .sort()
      .map((id) => ({ id, nom: NAMES[id] ?? id, source: 'piper' }));
  } catch {
    return [];
  }
}

/** Les noms de voix renvoyés par Piper (GET /voices), quelle que soit la forme de la réponse (liste ou objet). */
function voiceIds(data: unknown): string[] {
  if (Array.isArray(data)) {
    return data.map((v) => (typeof v === 'string' ? v : ((v as Record<string, unknown>)?.key ?? (v as Record<string, unknown>)?.name) as string)).filter(Boolean);
  }
  return data && typeof data === 'object' ? Object.keys(data) : [];
}

export async function registerVoiceApi(app: FastifyInstance): Promise<void> {
  // Google d'abord : la première voix est celle que l'interface prend par défaut.
  app.get('/api/voix', async () => {
    const [google, piper] = await Promise.all([googleList(), piperList()]);
    return { google: google.length > 0, piper: piper.length > 0, voix: [...google, ...piper] };
  });

  app.post('/api/voix/parler', async (req, reply) => {
    const { texte, voix, vitesse } = Speak.parse(req.body);
    if (voix.startsWith(GOOGLE_PREFIX)) {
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
    }
    if (!config.piperUrl) throw httpError(404, 'Pas de voix sur le serveur (PIPER_URL).');
    let response: Response;
    try {
      response = await fetch(`${config.piperUrl}/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: texte, voice: voix, length_scale: Math.round((1 / vitesse) * 100) / 100 }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw httpError(502, `La voix du serveur ne répond pas : ${messageOf(error)}`);
    }
    if (!response.ok) throw httpError(502, `La voix du serveur a échoué (${response.status}).`);
    return reply
      .header('content-type', 'audio/wav')
      .header('cache-control', 'no-store')
      .send(Buffer.from(await response.arrayBuffer()));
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
