// La voix neuronale de la conversation vocale : Piper (deploy/piper), un service à part sur le serveur. Hive liste ses
// voix et lui relaie chaque phrase à dire ; le navigateur reçoit le son (WAV). Sans PIPER_URL, ou si Piper ne répond
// pas, l'interface garde les voix de l'appareil.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from './config.ts';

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

/** Les noms de voix renvoyés par Piper (GET /voices), quelle que soit la forme de la réponse (liste ou objet). */
function voiceIds(data: unknown): string[] {
  if (Array.isArray(data)) {
    return data.map((v) => (typeof v === 'string' ? v : ((v as Record<string, unknown>)?.key ?? (v as Record<string, unknown>)?.name) as string)).filter(Boolean);
  }
  return data && typeof data === 'object' ? Object.keys(data) : [];
}

export async function registerVoiceApi(app: FastifyInstance): Promise<void> {
  app.get('/api/voix', async () => {
    if (!config.piperUrl) return { piper: false, voix: [] };
    try {
      const response = await fetch(`${config.piperUrl}/voices`, { signal: AbortSignal.timeout(3000) });
      if (!response.ok) throw new Error(String(response.status));
      const ids = voiceIds(await response.json()).sort();
      return { piper: ids.length > 0, voix: ids.map((id) => ({ id, nom: NAMES[id] ?? id })) };
    } catch {
      return { piper: false, voix: [] };
    }
  });

  app.post('/api/voix/parler', async (req, reply) => {
    if (!config.piperUrl) throw httpError(404, 'Pas de voix sur le serveur (PIPER_URL).');
    const { texte, voix, vitesse } = Speak.parse(req.body);
    let response: Response;
    try {
      response = await fetch(`${config.piperUrl}/synthesize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: texte, voice: voix, length_scale: Math.round((1 / vitesse) * 100) / 100 }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw httpError(502, `La voix du serveur ne répond pas : ${error instanceof Error ? error.message : error}`);
    }
    if (!response.ok) throw httpError(502, `La voix du serveur a échoué (${response.status}).`);
    return reply
      .header('content-type', 'audio/wav')
      .header('cache-control', 'no-store')
      .send(Buffer.from(await response.arrayBuffer()));
  });
}
