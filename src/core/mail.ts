// L'envoi de mails : tes comptes SMTP (Outils → Mail), les documents à joindre, et l'envoi lui-même (outil
// mail_envoyer, src/tools/mail.ts). Le mot de passe d'un compte est rangé dans le coffre ; ni lui, ni le texte des mails
// ne sont gardés ailleurs. Garde-fous : un nombre de mails par 24 heures et par compte, 10 Mo de pièces jointes par
// mail ; l'outil n'est jamais en « lecture » (rien ne part en simulation) et demande ton accord par défaut.
import { createTransport } from 'nodemailer';
import { db, now, parseJson } from './db.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

export type Security = 'ssl' | 'starttls';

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

export interface MailDocument {
  id: number;
  name: string;
  media_type: string;
  size: number;
  created_at: string;
}

/** Une pièce jointe : un document déposé (par son nom), ou un fichier que l'agent écrit (nom et contenu en texte). */
export type AttachmentInput = { document: string } | { nom: string; contenu: string };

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
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

const passwordKey = (id: number) => `mail.${id}.password`;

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

// ---- Les comptes

export function listMailAccounts(): Array<MailAccount & { hasPassword: boolean; sentLastDay: number }> {
  return (db().prepare('SELECT * FROM mail_accounts ORDER BY id').all() as unknown as MailAccount[]).map((account) => ({
    ...account,
    hasPassword: !!getSecret(passwordKey(account.id)),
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
  const { changes } = db()
    .prepare(
      `UPDATE mail_accounts SET label = ?, from_address = ?, from_name = ?, host = ?, port = ?, security = ?, username = ?, daily_limit = ?
       WHERE id = ?`,
    )
    .run(input.label, input.fromAddress, input.fromName || null, input.host, input.port, input.security, input.username, input.dailyLimit, id);
  if (changes === 0) throw Object.assign(new Error(`Compte mail n°${id} introuvable`), { statusCode: 404 });
  if (input.password) setSecret(passwordKey(id), input.password);
  return getMailAccount(id)!;
}

export function deleteMailAccount(id: number): void {
  db().prepare('DELETE FROM mail_accounts WHERE id = ?').run(id);
  deleteSecret(passwordKey(id));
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
  const found = accounts.find((a) => a.label.toLowerCase() === key || a.from_address.toLowerCase() === key);
  if (!found) throw new Error(`Compte mail inconnu : ${wanted}. Comptes : ${accounts.map((a) => `${a.label} (${a.from_address})`).join(', ')}.`);
  return found;
}

// ---- Les documents à joindre

export function listDocuments(): MailDocument[] {
  return db().prepare('SELECT id, name, media_type, size, created_at FROM documents ORDER BY name COLLATE NOCASE').all() as unknown as MailDocument[];
}

export function saveDocument(name: string, mediaType: string, data: Buffer): MailDocument {
  if (data.length > MAX_DOCUMENT_BYTES) throw Object.assign(new Error('Document trop gros : 10 Mo au plus.'), { statusCode: 413 });
  db()
    .prepare(
      `INSERT INTO documents (name, media_type, size, data, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET media_type = excluded.media_type, size = excluded.size, data = excluded.data, created_at = excluded.created_at`,
    )
    .run(name, mediaType, data.length, data, now());
  return listDocuments().find((d) => d.name === name)!;
}

export function getDocumentData(id: number): (MailDocument & { data: Buffer }) | undefined {
  const row = db().prepare('SELECT * FROM documents WHERE id = ?').get(id) as (MailDocument & { data: Uint8Array }) | undefined;
  return row ? { ...row, data: Buffer.from(row.data) } : undefined;
}

export function deleteDocument(id: number): void {
  db().prepare('DELETE FROM documents WHERE id = ?').run(id);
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

/** Les pièces jointes, prêtes à partir : un document déposé, ou un fichier écrit par l'agent. */
function buildAttachments(inputs: AttachmentInput[]): Message['attachments'] {
  const attachments: Message['attachments'] = [];
  for (const input of inputs) {
    if ('document' in input) {
      const row = db().prepare('SELECT * FROM documents WHERE name = ? COLLATE NOCASE').get(input.document) as
        | (MailDocument & { data: Uint8Array })
        | undefined;
      if (!row) {
        const names = listDocuments().map((d) => d.name);
        throw new Error(`Document inconnu : ${input.document}. ${names.length ? `Documents déposés : ${names.join(', ')}.` : 'Aucun document déposé (Outils → Mail).'}`);
      }
      attachments.push({ filename: row.name, content: Buffer.from(row.data), contentType: row.media_type });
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
  if (e.code === 'EAUTH' || e.responseCode === 535) {
    return new Error(
      `Le serveur ${account.host} refuse l’identifiant ou le mot de passe de « ${account.label} ». Pour Gmail, il faut un mot de passe d’application (avec la validation en deux étapes), pas le mot de passe du compte.`,
    );
  }
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET' || e.code === 'ECONNREFUSED' || e.code === 'EDNS') {
    return new Error(`Impossible de joindre ${account.host}:${account.port} (${e.code}) : vérifie le serveur, le port et la sécurité.`);
  }
  return new Error(`Envoi refusé par ${account.host} : ${e.message ?? String(error)}`);
}

const fromOf = (account: MailAccount) => (account.from_name ? `"${account.from_name.replaceAll('"', '')}" <${account.from_address}>` : account.from_address);

/**
 * Vérifie un mail avant de le proposer (aperçu dans « À valider ») : le compte d'envoi existe, les documents aussi.
 * Une erreur revient tout de suite à l'agent, plutôt qu'après ton accord.
 */
export function checkOutgoing(mail: Pick<OutgoingMail, 'account' | 'attachments'>): { account: MailAccount; attachments: string[] } {
  const account = findAccount(mail.account);
  return { account, attachments: buildAttachments(mail.attachments ?? []).map((a) => a.filename) };
}

/** Envoie un mail, et le note (pour la limite par jour). */
export async function sendMail(mail: OutgoingMail, runId: number | null): Promise<{ account: MailAccount; messageId: string | null; attachments: string[] }> {
  const account = findAccount(mail.account);
  const password = getSecret(passwordKey(account.id));
  if (!password) throw new Error(`Le compte « ${account.label} » n’a pas de mot de passe enregistré (Outils → Mail).`);
  const used = sentLastDay(account.id);
  if (used >= account.daily_limit) {
    throw new Error(`Limite atteinte pour « ${account.label} » : ${account.daily_limit} mails en 24 heures. Elle se règle dans Outils → Mail.`);
  }
  const attachments = buildAttachments(mail.attachments ?? []);
  let messageId: string | null;
  try {
    ({ messageId } = await sender(account, password, {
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
  const password = getSecret(passwordKey(account.id));
  if (!password) return { ok: false, message: 'Pas de mot de passe enregistré pour ce compte.' };
  const recipient = to?.trim() || account.from_address;
  try {
    await sender(account, password, {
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
