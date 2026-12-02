// Routes du paquet Mail (Outils → Mail) : tes comptes SMTP (le mot de passe va au coffre et n'en ressort jamais) et les
// derniers envois.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createMailAccount, deleteMailAccount, listMailAccounts, recentMails, sendTestMail, updateMailAccount } from './core/mail.ts';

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
}
