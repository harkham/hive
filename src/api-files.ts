// Routes des fichiers : ceux d'une exécution (produits, déposés, reçus ; téléchargeables tant qu'ils ne sont pas
// effacés) et le dossier partagé de Hive (Carnet → Fichiers : lister, déposer, télécharger, supprimer).
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { filesOfRuns, filesOfScenarioRun, runFileData, visibleFiles } from './core/run-files.ts';
import { deleteShared, depositShared, listShared, mediaTypeOf, readShared } from './core/shared-files.ts';

const Id = z.object({ id: z.coerce.number().int() });
const Path = z.object({ chemin: z.string().min(1).max(500) });
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });
const attachment = (name: string) => `attachment; filename*=UTF-8''${encodeURIComponent(name)}`;

export async function registerFilesApi(app: FastifyInstance): Promise<void> {
  // ---- Les fichiers d'une exécution
  app.get('/api/runs/:id/fichiers', async (req) => {
    const { id } = Id.parse(req.params);
    const own = new Set(filesOfRuns([id]).map((f) => f.id));
    return visibleFiles(id).map((f) => ({ ...f, received: !own.has(f.id) }));
  });
  app.get('/api/scenario-runs/:id/fichiers', async (req) => filesOfScenarioRun(Id.parse(req.params).id));
  app.get('/api/run-files/:id', async (req, reply) => {
    const file = runFileData(Id.parse(req.params).id);
    if (!file) return reply.status(410).send({ error: 'Fichier effacé à la fin de son exécution.' });
    return reply.header('content-type', file.media_type).header('content-disposition', attachment(file.name)).send(file.data);
  });

  // ---- Le dossier partagé
  app.get('/api/fichiers', async () => listShared());
  app.get('/api/fichiers/contenu', async (req, reply) => {
    const { chemin } = Path.parse(req.query);
    try {
      const file = readShared(chemin);
      return reply.header('content-type', mediaTypeOf(file.name)).header('content-disposition', attachment(file.name)).send(file.data);
    } catch (error) {
      throw httpError(404, error instanceof Error ? error.message : String(error));
    }
  });
  app.post('/api/fichiers', { bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const { chemin, data } = z.object({ chemin: z.string().trim().min(1).max(240), data: z.string() }).parse(req.body);
    try {
      depositShared(chemin, Buffer.from(data, 'base64'));
    } catch (error) {
      throw httpError(400, error instanceof Error ? error.message : String(error));
    }
    return listShared();
  });
  app.delete('/api/fichiers', async (req) => {
    const { chemin } = Path.parse(req.query);
    try {
      deleteShared(chemin);
    } catch (error) {
      throw httpError(400, error instanceof Error ? error.message : String(error));
    }
    return listShared();
  });
}
