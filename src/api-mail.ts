// Routes du paquet Mail (Outils → Mail) : tes comptes SMTP (le mot de passe va au coffre et n'en ressort jamais) ou
// Google (ajoutés par OAuth : src/api-tools.ts, /api/oauth/google/mail/start) et les derniers envois.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createMailAccount,
  deleteMailAccount,
  getMailAccount,
  listMailAccounts,
  recentMails,
  sendTestMail,
  updateGoogleMailAccount,
  updateMailAccount,
} from './core/mail.ts';
import { googleStatus } from './tools/google-drive.ts';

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

/** Un compte Google : seulement son nom, son nom affiché et sa limite. */
const GoogleAccount = z.object({
  label: z.string().trim().min(1).max(60),
  fromName: z.string().trim().max(80).nullable().optional(),
  dailyLimit: z.number().int().min(1).max(500).default(20),
});

// googleReady : le client OAuth Google est enregistré (Outils → Google Drive), le bouton « Ajouter un compte Google » marche.
const view = () => ({
  accounts: listMailAccounts(),
  recent: recentMails(),
  googleReady: googleStatus().configured,
});

export async function registerMailApi(app: FastifyInstance): Promise<void> {
  app.get('/api/mail', async () => view());

  app.post('/api/mail/comptes', async (req) => {
    createMailAccount(Account.parse(req.body));
    return view();
  });
  app.put('/api/mail/comptes/:id', async (req) => {
    const { id } = Id.parse(req.params);
    if (getMailAccount(id)?.provider === 'google') updateGoogleMailAccount(id, GoogleAccount.parse(req.body));
    else updateMailAccount(id, Account.parse(req.body));
    return view();
  });
  app.delete('/api/mail/comptes/:id', async (req) => {
    const { revokeSkipped } = await deleteMailAccount(Id.parse(req.params).id);
    return {
      ...view(),
      ...(revokeSkipped
        ? { notice: 'Compte retiré de Hive. Son accès reste listé dans ton compte Google, car Drive utilise la même adresse : le retirer là-bas déconnecterait aussi Drive.' }
        : {}),
    };
  });
  app.post('/api/mail/comptes/:id/test', async (req) => {
    const { a } = z.object({ a: z.email().optional() }).parse(req.body ?? {});
    return sendTestMail(Id.parse(req.params).id, a);
  });
}
