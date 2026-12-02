// Routes du paquet Mail (Outils → Mail) : tes comptes SMTP (le mot de passe va au coffre et n'en ressort jamais), les
// documents à joindre, les derniers envois.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createMailAccount,
  deleteDocument,
  deleteMailAccount,
  getDocumentData,
  listDocuments,
  listMailAccounts,
  recentMails,
  saveDocument,
  sendTestMail,
  updateMailAccount,
} from './core/mail.ts';

const Id = z.object({ id: z.coerce.number().int() });

const Account = z.object({
  label: z.string().trim().min(1).max(60),
  fromAddress: z.email(),
  fromName: z.string().trim().max(80).nullable().optional(),
  host: z.string().trim().min(1).max(200),
  port: z.number().int().min(1).max(65535),
  security: z.enum(['ssl', 'starttls']),
  username: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(500).optional(),
  dailyLimit: z.number().int().min(1).max(500).default(20),
});

const view = () => ({
  accounts: listMailAccounts(),
  documents: listDocuments(),
  recent: recentMails(),
});

export async function registerMailApi(app: FastifyInstance): Promise<void> {
  app.get('/api/mail', async () => view());

  app.post('/api/mail/comptes', async (req) => {
    createMailAccount(Account.parse(req.body));
    return view();
  });
  app.put('/api/mail/comptes/:id', async (req) => {
    updateMailAccount(Id.parse(req.params).id, Account.parse(req.body));
    return view();
  });
  app.delete('/api/mail/comptes/:id', async (req) => {
    deleteMailAccount(Id.parse(req.params).id);
    return view();
  });
  app.post('/api/mail/comptes/:id/test', async (req) => {
    const { a } = z.object({ a: z.email().optional() }).parse(req.body ?? {});
    return sendTestMail(Id.parse(req.params).id, a);
  });

  // Un document à joindre : envoyé en base64 dans du JSON (10 Mo au plus, donc un peu plus en base64).
  app.post('/api/mail/documents', { bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const body = z
      .object({
        name: z
          .string()
          .trim()
          .min(1)
          .max(120)
          .regex(/^[^/\\\0]+$/, 'Nom de fichier invalide'),
        mediaType: z.string().trim().min(1).max(120),
        data: z.string().min(1),
      })
      .parse(req.body);
    saveDocument(body.name, body.mediaType, Buffer.from(body.data, 'base64'));
    return view();
  });
  app.get('/api/mail/documents/:id', async (req, reply) => {
    const doc = getDocumentData(Id.parse(req.params).id);
    if (!doc) return reply.status(404).send({ error: 'Document introuvable' });
    return reply
      .header('content-type', doc.media_type)
      .header('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`)
      .send(doc.data);
  });
  app.delete('/api/mail/documents/:id', async (req) => {
    deleteDocument(Id.parse(req.params).id);
    return view();
  });
}
