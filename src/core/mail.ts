// L'envoi de mails : tes comptes (Outils → Mail) et l'envoi lui-même (outil mail_envoyer, src/tools/mail.ts). Un compte
// est SMTP (serveur et mot de passe) ou Google (connecté par OAuth, limité à l'envoi, envoi par l'API Gmail en HTTPS). Les
// pièces jointes viennent de l'exécution (un fichier produit par une étape, ou déposé au lancement), du dossier partagé
// de Hive, ou sont écrites sur le moment. Le mot de passe d'un compte (ou son jeton Google) est rangé dans le coffre ;
// ni lui, ni le texte des mails ne sont gardés ailleurs. Garde-fous : un nombre de mails par 24 heures et par compte, 10 Mo de pièces jointes par
// mail ; l'outil n'est jamais en « lecture » (rien ne part en simulation) et demande ton accord par défaut.
import { createTransport } from 'nodemailer';
import { db, now, parseJson } from './db.ts';
import { readVisibleFile } from './run-files.ts';
import { readShared, mediaTypeOf } from './shared-files.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';
import { googleAccessToken, googleStatus, revokeGoogleToken } from '../tools/google-drive.ts';

export type Security = 'ssl' | 'starttls';
export type Provider = 'smtp' | 'google';

export interface MailAccount {
  id: number;
  label: string;
  from_address: string;
  from_name: string | null;
  host: string;
  port: number;
  security: Security;
  username: string;
  daily_limit: number;
  created_at: string;
  /** smtp, ou google (connecté par OAuth : ses colonnes SMTP ne servent pas). */
  provider: Provider;
}

export interface MailAccountInput {
  label: string;
  fromAddress: string;
  fromName?: string | null;
  host: string;
  port: number;
  security: Security;
  username: string;
  /** Absent à la modification : le mot de passe enregistré reste. */
  password?: string;
  dailyLimit: number;
}

/**
 * Une pièce jointe : un fichier, par son nom (un fichier de l'exécution, sinon un chemin du dossier partagé), ou un
 * fichier que l'agent écrit sur le moment (nom et contenu en texte).
 */
export type AttachmentInput = { fichier: string } | { nom: string; contenu: string };

export interface OutgoingMail {
  account?: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments?: AttachmentInput[];
}

export const MAX_ATTACHMENTS_BYTES = 10 * 1024 * 1024;

const passwordKey = (id: number) => `mail.${id}.password`;
const googleKey = (id: number) => `mail.${id}.google`;
/** Ce qui ouvre l'envoi : le mot de passe SMTP, ou le jeton de renouvellement Google. */
const credentialKey = (account: Pick<MailAccount, 'id' | 'provider'>) => (account.provider === 'google' ? googleKey(account.id) : passwordKey(account.id));

// ---- L'envoi réel : remplaçable (les tests passent un faux, rien ne sort).
interface Message {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  replyTo?: string;
  subject: string;
  text: string;
  attachments: Array<{ filename: string; content: Buffer; contentType: string }>;
}
export type MailSender = (account: MailAccount, password: string, message: Message) => Promise<{ messageId: string | null }>;

const smtpSender: MailSender = async (account, password, message) => {
  const transport = createTransport({
    host: account.host,
    port: account.port,
    secure: account.security === 'ssl',
    requireTLS: account.security === 'starttls',
    auth: { user: account.username, pass: password },
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
  try {
    const info = await transport.sendMail(message);
    return { messageId: info.messageId ?? null };
  } finally {
    transport.close();
  }
};

let sender: MailSender = smtpSender;
/** Les tests remplacent l'envoi SMTP. */
export function setMailSender(next: MailSender): void {
  sender = next;
}

// ---- L'envoi par l'API Gmail (compte Google) : le message est construit par nodemailer, puis envoyé tel quel.
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media';
const googleTokens = new Map<number, { value: string; expiresAt: number }>();

/** Une erreur de l'API Gmail, avec ce qu'il faut pour l'expliquer (explain). */
class GmailError extends Error {
  readonly status: number;
  readonly reason: string;
  constructor(message: string, status: number, reason: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

const gmailSender: MailSender = async (account, refreshToken, message) => {
  // Le transport « flux » garde l'en-tête Bcc : Gmail s'en sert pour les copies cachées, puis le retire du message.
  const built = await createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail(message);
  const body = new Uint8Array(built.message as Buffer);
  // Un jeton d'accès refusé (401) : un nouveau, et un seul nouvel essai avant de conclure à un accès retiré.
  for (let attempt = 1; ; attempt++) {
    let token = googleTokens.get(account.id);
    if (!token || token.expiresAt <= Date.now()) {
      token = await googleAccessToken(refreshToken);
      googleTokens.set(account.id, token);
    }
    const response = await fetch(GMAIL_SEND_URL, {
      method: 'POST',
      headers: { authorization: `Bearer ${token.value}`, 'content-type': 'message/rfc822' },
      body,
      // Jusqu'à 10 Mo de pièces jointes (environ 14 Mo à envoyer), depuis un serveur à la maison.
      signal: AbortSignal.timeout(5 * 60_000),
    });
    const data = (await response.json().catch(() => ({}))) as {
      id?: string;
      error?: { code?: number; message?: string; status?: string; errors?: Array<{ reason?: string }>; details?: Array<{ reason?: string }> };
    };
    if (response.ok) return { messageId: data.id ?? null };
    if (response.status === 401) {
      googleTokens.delete(account.id);
      if (attempt === 1) continue;
    }
    const reason = data.error?.errors?.[0]?.reason ?? data.error?.details?.find((d) => d.reason)?.reason ?? data.error?.status ?? '';
    throw new GmailError(data.error?.message ?? `Erreur ${response.status}`, response.status, reason);
  }
};

/** L'envoi d'un compte : Gmail pour un compte Google, sinon SMTP (remplaçable par les tests). */
const sendWith = (account: MailAccount): MailSender => (account.provider === 'google' ? gmailSender : sender);

// ---- Les comptes

/** hasPassword : le compte peut envoyer (son mot de passe, ou pour Google son jeton, est dans le coffre). */
export function listMailAccounts(): Array<MailAccount & { hasPassword: boolean; sentLastDay: number }> {
  return (db().prepare('SELECT * FROM mail_accounts ORDER BY id').all() as unknown as MailAccount[]).map((account) => ({
    ...account,
    hasPassword: !!getSecret(credentialKey(account)),
    sentLastDay: sentLastDay(account.id),
  }));
}

export function getMailAccount(id: number): MailAccount | undefined {
  return db().prepare('SELECT * FROM mail_accounts WHERE id = ?').get(id) as unknown as MailAccount | undefined;
}

export function createMailAccount(input: MailAccountInput): MailAccount {
  if (!input.password) throw Object.assign(new Error('Le mot de passe est nécessaire.'), { statusCode: 400 });
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO mail_accounts (label, from_address, from_name, host, port, security, username, daily_limit, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(input.label, input.fromAddress, input.fromName || null, input.host, input.port, input.security, input.username, input.dailyLimit, now());
  const id = Number(lastInsertRowid);
  setSecret(passwordKey(id), input.password);
  return getMailAccount(id)!;
}

export function updateMailAccount(id: number, input: MailAccountInput): MailAccount {
  if (getMailAccount(id)?.provider === 'google') throw Object.assign(new Error('Un compte Google se modifie sans serveur ni mot de passe.'), { statusCode: 400 });
  const { changes } = db()
    .prepare(
      `UPDATE mail_accounts SET label = ?, from_address = ?, from_name = ?, host = ?, port = ?, security = ?, username = ?, daily_limit = ?
       WHERE id = ? AND provider = 'smtp'`,
    )
    .run(input.label, input.fromAddress, input.fromName || null, input.host, input.port, input.security, input.username, input.dailyLimit, id);
  if (changes === 0) throw Object.assign(new Error(`Compte mail n°${id} introuvable`), { statusCode: 404 });
  if (input.password) setSecret(passwordKey(id), input.password);
  return getMailAccount(id)!;
}

/**
 * Un compte Google, après l'accord donné chez Google : ajouté, ou reconnecté si son adresse est déjà là (pas de
 * doublon). L'adresse d'envoi est celle du compte Google. Son nom de départ est « Gmail » (l'adresse s'il est pris) ;
 * il se change ensuite.
 */
export function connectGoogleMailAccount(email: string, refreshToken: string): { account: MailAccount; reconnected: boolean } {
  const existing = db().prepare("SELECT * FROM mail_accounts WHERE provider = 'google' AND lower(from_address) = lower(?)").get(email) as
    | MailAccount
    | undefined;
  if (existing) {
    setSecret(googleKey(existing.id), refreshToken);
    googleTokens.delete(existing.id);
    return { account: existing, reconnected: true };
  }
  const taken = db().prepare('SELECT 1 FROM mail_accounts WHERE lower(label) = ?').get('gmail');
  const { lastInsertRowid } = db()
    .prepare(
      `INSERT INTO mail_accounts (label, from_address, from_name, host, port, security, username, daily_limit, created_at, provider)
       VALUES (?, ?, NULL, 'gmail.googleapis.com', 443, 'ssl', ?, 20, ?, 'google')`,
    )
    .run(taken ? email : 'Gmail', email, email, now());
  const id = Number(lastInsertRowid);
  setSecret(googleKey(id), refreshToken);
  return { account: getMailAccount(id)!, reconnected: false };
}

/** Un compte Google ne se règle que par son nom, son nom affiché et sa limite (l'adresse est celle de Google). */
export function updateGoogleMailAccount(id: number, input: { label: string; fromName?: string | null; dailyLimit: number }): MailAccount {
  const { changes } = db()
    .prepare("UPDATE mail_accounts SET label = ?, from_name = ?, daily_limit = ? WHERE id = ? AND provider = 'google'")
    .run(input.label, input.fromName || null, input.dailyLimit, id);
  if (changes === 0) throw Object.assign(new Error(`Compte Google n°${id} introuvable`), { statusCode: 404 });
  return getMailAccount(id)!;
}

/** Les adresses des comptes mail Google (Drive ne révoque pas l'accès d'une adresse qui sert aussi à envoyer). */
export function googleMailAddresses(): string[] {
  return (db().prepare("SELECT from_address FROM mail_accounts WHERE provider = 'google'").all() as Array<{ from_address: string }>).map((r) =>
    r.from_address.toLowerCase(),
  );
}

/**
 * Supprime un compte. Pour un compte Google, l'autorisation est aussi retirée chez Google, sauf si Drive est connecté
 * avec la même adresse : la révocation pourrait couper Drive aussi. L'accès reste alors visible dans les autorisations
 * du compte Google (renvoyé : revokeSkipped).
 */
export async function deleteMailAccount(id: number): Promise<{ revokeSkipped: boolean }> {
  const account = getMailAccount(id);
  let revokeSkipped = false;
  if (account?.provider === 'google') {
    const token = getSecret(googleKey(id));
    const driveAccount = googleStatus().account?.toLowerCase();
    revokeSkipped = !!token && driveAccount === account.from_address.toLowerCase();
    if (token && !revokeSkipped) await revokeGoogleToken(token);
    googleTokens.delete(id);
  }
  db().prepare('DELETE FROM mail_accounts WHERE id = ?').run(id);
  deleteSecret(passwordKey(id));
  deleteSecret(googleKey(id));
  return { revokeSkipped };
}

function sentLastDay(accountId: number): number {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  return (db().prepare('SELECT count(*) AS n FROM mail_sent WHERE account_id = ? AND sent_at >= ?').get(accountId, since) as { n: number }).n;
}

/** Le compte demandé (par son nom ou son adresse), ou le premier s'il n'y en a pas de demandé. */
function findAccount(wanted: string | undefined): MailAccount {
  const accounts = db().prepare('SELECT * FROM mail_accounts ORDER BY id').all() as unknown as MailAccount[];
  if (accounts.length === 0) throw new Error('Aucun compte mail configuré : ajoute-en un dans Outils → Mail.');
  if (!wanted) return accounts[0]!;
  const key = wanted.trim().toLowerCase();
  // Le nom d'abord : un compte Google et un ancien compte SMTP peuvent avoir la même adresse.
  const found = accounts.find((a) => a.label.toLowerCase() === key) ?? accounts.find((a) => a.from_address.toLowerCase() === key);
  if (!found) throw new Error(`Compte mail inconnu : ${wanted}. Comptes : ${accounts.map((a) => `${a.label} (${a.from_address})`).join(', ')}.`);
  return found;
}

const TEXT_TYPES: Record<string, string> = {
  csv: 'text/csv',
  md: 'text/markdown',
  txt: 'text/plain',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  ics: 'text/calendar',
};

/** Un fichier par son nom : d'abord ceux de l'exécution, puis le dossier partagé de Hive. */
function findFile(name: string, runId: number | null): { filename: string; content: Buffer; contentType: string } {
  let fromRun: Error | null = null;
  if (runId !== null) {
    try {
      const file = readVisibleFile(runId, name);
      return { filename: file.name, content: file.data, contentType: file.media_type };
    } catch (error) {
      fromRun = error as Error;
      // Effacé : inutile de chercher ailleurs, c'est bien ce fichier-là qui manque.
      if (/a été effacé/.test(fromRun.message)) throw fromRun;
    }
  }
  try {
    const file = readShared(name);
    return { filename: file.name, content: file.data, contentType: mediaTypeOf(file.name) };
  } catch {
    throw new Error(`${fromRun ? fromRun.message : `Fichier inconnu : ${name}.`} Ni dans l’exécution, ni dans le dossier partagé de Hive.`);
  }
}

/** Les pièces jointes, prêtes à partir : un fichier (exécution, dossier partagé), ou un fichier écrit sur le moment. */
function buildAttachments(inputs: AttachmentInput[], runId: number | null): Message['attachments'] {
  const attachments: Message['attachments'] = [];
  for (const input of inputs) {
    if ('fichier' in input) {
      attachments.push(findFile(input.fichier, runId));
    } else {
      const extension = input.nom.split('.').pop()?.toLowerCase() ?? '';
      attachments.push({ filename: input.nom, content: Buffer.from(input.contenu, 'utf8'), contentType: `${TEXT_TYPES[extension] ?? 'text/plain'}; charset=utf-8` });
    }
  }
  const total = attachments.reduce((sum, a) => sum + a.content.length, 0);
  if (total > MAX_ATTACHMENTS_BYTES) throw new Error(`Pièces jointes trop lourdes : ${(total / 1024 / 1024).toFixed(1)} Mo, pour 10 Mo au plus par mail.`);
  return attachments;
}

/** Un message d'erreur SMTP compréhensible (le plus courant : un mot de passe refusé). */
function explain(error: unknown, account: MailAccount): Error {
  const e = error as { code?: string; responseCode?: number; message?: string };
  if (account.provider === 'google') return explainGoogle(error, account);
  if (e.code === 'EAUTH' || e.responseCode === 535) {
    return new Error(
      `Le serveur ${account.host} refuse l’identifiant ou le mot de passe de « ${account.label} ». Pour Gmail, il faut un mot de passe d’application (avec la validation en deux étapes), pas le mot de passe du compte ; ou ajoute-le plutôt comme compte Google.`,
    );
  }
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'ECONNREFUSED' || e.code === 'EDNS') {
    return new Error(`Impossible de joindre ${account.host}:${account.port} (${e.code}) : vérifie le serveur, le port et la sécurité.`);
  }
  return new Error(`Envoi refusé par ${account.host} : ${e.message ?? String(error)}`);
}

/** Les erreurs d'un compte Google : accès retiré ou expiré, API Gmail non activée, quota. */
function explainGoogle(error: unknown, account: MailAccount): Error {
  const e = error as { code?: string; status?: number; reason?: string; message?: string; name?: string };
  const message = e.message ?? String(error);
  if (e.code === 'invalid_grant' || e.status === 401) {
    return new Error(
      `L’accès Google de « ${account.label} » a été retiré ou a expiré : reconnecte ce compte (Outils → Mail, « Reconnecter »). Si cela revient chaque semaine, passe l’application Google en production (docs/outils.md, « Google Drive »).`,
    );
  }
  if (e.status === 403 && /accessNotConfigured|SERVICE_DISABLED|has not been used|is disabled/i.test(`${e.reason} ${message}`)) {
    return new Error('L’API Gmail n’est pas activée dans ton projet Google Cloud (celui de Google Drive) : active-la, attends une minute, puis réessaie.');
  }
  if (e.status === 403 && /insufficient|scope/i.test(`${e.reason} ${message}`)) {
    return new Error(`Google n’autorise pas l’envoi pour « ${account.label} » : reconnecte ce compte en acceptant l’envoi de mails.`);
  }
  if (e.status === 429 || /rateLimitExceeded|userRateLimitExceeded|dailyLimitExceeded/.test(e.reason ?? '')) {
    return new Error(`Gmail limite les envois de « ${account.label} » pour l’instant : réessaie plus tard. (${message})`);
  }
  if (e.name === 'TimeoutError' || e.name === 'TypeError') return new Error(`Impossible de joindre Gmail (${message}) : vérifie la connexion du serveur.`);
  return new Error(`Envoi refusé par Gmail pour « ${account.label} » : ${message}`);
}

const fromOf = (account: MailAccount) => (account.from_name ? `"${account.from_name.replaceAll('"', '')}" <${account.from_address}>` : account.from_address);

/**
 * Vérifie un mail avant de le proposer (aperçu dans « À valider ») : le compte d'envoi existe, les fichiers à joindre aussi.
 * Une erreur revient tout de suite à l'agent, plutôt qu'après ton accord.
 */
export function checkOutgoing(mail: Pick<OutgoingMail, 'account' | 'attachments'>, runId: number | null): { account: MailAccount; attachments: string[] } {
  const account = findAccount(mail.account);
  return { account, attachments: buildAttachments(mail.attachments ?? [], runId).map((a) => a.filename) };
}

const missingCredential = (account: MailAccount) =>
  account.provider === 'google'
    ? `Le compte Google « ${account.label} » n’est plus connecté : reconnecte-le (Outils → Mail).`
    : `Le compte « ${account.label} » n’a pas de mot de passe enregistré (Outils → Mail).`;

/** Envoie un mail, et le note (pour la limite par jour). */
export async function sendMail(mail: OutgoingMail, runId: number | null): Promise<{ account: MailAccount; messageId: string | null; attachments: string[] }> {
  const account = findAccount(mail.account);
  const password = getSecret(credentialKey(account));
  if (!password) throw new Error(missingCredential(account));
  const used = sentLastDay(account.id);
  if (used >= account.daily_limit) {
    throw new Error(`Limite atteinte pour « ${account.label} » : ${account.daily_limit} mails en 24 heures. Elle se règle dans Outils → Mail.`);
  }
  const attachments = buildAttachments(mail.attachments ?? [], runId);
  let messageId: string | null;
  try {
    ({ messageId } = await sendWith(account)(account, password, {
      from: fromOf(account),
      to: mail.to,
      ...(mail.cc?.length ? { cc: mail.cc } : {}),
      ...(mail.bcc?.length ? { bcc: mail.bcc } : {}),
      ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
      subject: mail.subject,
      text: mail.text,
      attachments,
    }));
  } catch (error) {
    throw explain(error, account);
  }
  const names = attachments.map((a) => a.filename);
  db()
    .prepare('INSERT INTO mail_sent (account_id, run_id, recipients, subject, attachments, message_id, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(account.id, runId, JSON.stringify({ to: mail.to, cc: mail.cc ?? [], bcc: mail.bcc ?? [] }), mail.subject, names.length ? JSON.stringify(names) : null, messageId, now());
  return { account, messageId, attachments: names };
}

/** « Envoyer un test » : un petit mail, sans compter dans la limite. */
export async function sendTestMail(accountId: number, to?: string): Promise<{ ok: boolean; message: string }> {
  const account = getMailAccount(accountId);
  if (!account) throw Object.assign(new Error(`Compte mail n°${accountId} introuvable`), { statusCode: 404 });
  const password = getSecret(credentialKey(account));
  if (!password) return { ok: false, message: missingCredential(account) };
  const recipient = to?.trim() || account.from_address;
  try {
    await sendWith(account)(account, password, {
      from: fromOf(account),
      to: [recipient],
      subject: 'Hive : test d’envoi',
      text: `Ce mail confirme que Hive peut envoyer depuis « ${account.label} » (${account.from_address}).`,
      attachments: [],
    });
    return { ok: true, message: `Mail de test envoyé à ${recipient}.` };
  } catch (error) {
    return { ok: false, message: explain(error, account).message };
  }
}

/** Les derniers mails envoyés (sans leur texte), pour Outils → Mail. */
export function recentMails(limit = 20): Array<{ id: number; account: string; to: string[]; subject: string; attachments: string[]; sent_at: string; run_id: number | null }> {
  const rows = db()
    .prepare('SELECT s.*, a.label FROM mail_sent s LEFT JOIN mail_accounts a ON a.id = s.account_id ORDER BY s.id DESC LIMIT ?')
    .all(limit) as Array<{ id: number; label: string | null; recipients: string; subject: string; attachments: string | null; sent_at: string; run_id: number | null }>;
  return rows.map((r) => ({
    id: r.id,
    account: r.label ?? '(compte supprimé)',
    to: parseJson<{ to: string[] }>(r.recipients)?.to ?? [],
    subject: r.subject,
    attachments: parseJson<string[]>(r.attachments) ?? [],
    sent_at: r.sent_at,
    run_id: r.run_id,
  }));
}
