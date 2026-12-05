// Routes du paquet Serveurs (Outils → Serveurs) : les serveurs joignables en SSH par les agents. Hive crée la clé de
// chacun : la privée va au coffre et n'en ressort jamais, la publique s'affiche pour être installée sur le serveur.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createServeur, deleteServeur, listServeurs, testerServeur, updateServeur } from './core/serveurs.ts';

const Id = z.object({ id: z.coerce.number().int() });

const ServeurInput = z.object({
  name: z.string().trim().min(1).max(40),
  host: z.string().trim().min(1).max(253),
  port: z.number().int().min(1).max(65535).default(22),
  username: z.string().trim().min(1).max(64),
  mode: z.enum(['accord', 'auto']).default('accord'),
  // Absent : limité à la création, inchangé à la modification.
  acces: z.enum(['limite', 'complet']).optional(),
});

const view = () => ({ serveurs: listServeurs() });

export async function registerServeursApi(app: FastifyInstance): Promise<void> {
  app.get('/api/serveurs', async () => view());
  app.post('/api/serveurs', async (req) => {
    const serveur = createServeur(ServeurInput.parse(req.body));
    return { id: serveur.id, ...view() };
  });
  app.put('/api/serveurs/:id', async (req) => {
    updateServeur(Id.parse(req.params).id, ServeurInput.parse(req.body));
    return view();
  });
  app.delete('/api/serveurs/:id', async (req) => {
    deleteServeur(Id.parse(req.params).id);
    return view();
  });
  app.post('/api/serveurs/:id/tester', async (req) => testerServeur(Id.parse(req.params).id));
}
