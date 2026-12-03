// Routes HTTP des notifications : la clé publique pour s'abonner, les appareils et leurs sujets, une notification de test.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  deleteDevice,
  listDevices,
  listNotifications,
  markNotificationsRead,
  pushPublicKey,
  saveDevice,
  sendPush,
  setDeviceTopics,
  TOPICS,
  type PushTopic,
} from './core/push.ts';

const Topics = z.array(z.enum(TOPICS.map((t) => t.id) as [PushTopic, ...PushTopic[]]));
const DeviceParam = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) });

export async function registerPushApi(app: FastifyInstance): Promise<void> {
  app.get('/api/push', async () => ({ publicKey: pushPublicKey(), topics: TOPICS, devices: listDevices() }));

  // L'abonnement que le navigateur vient de créer (PushSubscription.toJSON()).
  app.post('/api/push/devices', async (req) => {
    const body = z
      .object({
        subscription: z.object({
          endpoint: z.url().startsWith('https://'),
          keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
        }),
        label: z.string().trim().min(1).max(60),
        topics: Topics.default(TOPICS.map((t) => t.id)),
      })
      .parse(req.body);
    return saveDevice({ ...body.subscription, label: body.label, topics: body.topics });
  });

  app.put('/api/push/devices/:id', async (req) => {
    const { id } = DeviceParam.parse(req.params);
    const { topics } = z.object({ topics: Topics }).parse(req.body);
    setDeviceTopics(id, topics);
    return { ok: true };
  });

  app.delete('/api/push/devices/:id', async (req) => {
    deleteDevice(DeviceParam.parse(req.params).id);
    return { ok: true };
  });

  app.post('/api/push/test', async (req) => {
    const { id } = DeviceParam.parse(req.body);
    const result = await sendPush(null, { title: 'Hive', body: 'Les notifications arrivent bien sur cet appareil.', url: '#/reglages', tag: 'test' }, id);
    if (result.sent === 0) throw Object.assign(new Error(listDevices().find((d) => d.id === id)?.last_error ?? 'Appareil introuvable'), { statusCode: 502 });
    return result;
  });

  // Les notifications envoyées (page Notifications), et celles qu'on vient d'y voir.
  app.get('/api/notifications', async () => listNotifications());
  app.post('/api/notifications/lues', async (req) => {
    const { jusqua } = z.object({ jusqua: z.number().int().positive() }).parse(req.body);
    markNotificationsRead(jusqua);
    return { ok: true };
  });
}
