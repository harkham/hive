// Google Drive, sans intermédiaire : Hive parle directement à l'API Google avec ton propre identifiant OAuth.
// Droits demandés : lire tout ton Drive (drive.readonly) et créer des fichiers (drive.file : Hive ne peut
// modifier que les fichiers qu'il a lui-même créés). Les jetons restent dans le coffre.
// Un dossier autorisé (réglé dans Outils) limite les outils à ce dossier et à ses sous-dossiers. La limite est dans
// Hive : l'autorisation Google, elle, couvre toujours tout le Drive.
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { texteDocx } from '../core/docx.ts';
import { deleteSecret, getSecret, setSecret } from '../core/vault.ts';
import { defineTool, ToolContent, z } from '../sdk.ts';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'openid',
  'email',
];
/** L'envoi de mails (Outils → Mail) : envoyer seulement ; Hive ne peut ni lire ni supprimer de mails. */
export const GMAIL_SEND = 'https://www.googleapis.com/auth/gmail.send';
const MAIL_SCOPES = [GMAIL_SEND, 'openid', 'email'];
const KEYS = {
  clientId: 'google.client_id',
  clientSecret: 'google.client_secret',
  refreshToken: 'google.refresh_token',
  account: 'google.account',
  folderId: 'google.folder_id',
  folderName: 'google.folder_name',
};
const DRIVE = 'https://www.googleapis.com/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const MAX_CHARS = 60_000;
/**
 * Un PDF est envoyé tel quel à Claude (en base64, un tiers plus lourd). Dans le chat, il reste dans la conversation et
 * repart à chaque message : la limite de l'API (32 Mo par requête) laisse ainsi de la place pour plusieurs PDF.
 */
const MAX_PDF_BYTES = 5_000_000;
/** Un fichier Word est lu par Hive, qui n'en garde que le texte : les images le rendent lourd sans compter dans le texte. */
const MAX_DOCX_BYTES = 10_000_000;
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const redirectUri = (): string => `${config.publicUrl}/api/oauth/google/callback`;

export function googleStatus() {
  const configured = !!getSecret(KEYS.clientId) && !!getSecret(KEYS.clientSecret);
  const connected = configured && !!getSecret(KEYS.refreshToken);
  return {
    configured,
    connected,
    account: connected ? (getSecret(KEYS.account) ?? null) : null,
    folder: allowedFolder(),
    redirectUri: redirectUri(),
  };
}

// ---- Le dossier autorisé : id et nom gardés dans le coffre, comme le compte connecté.
const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Le dossier auquel les outils sont limités (avec ses sous-dossiers), ou null : tout le Drive. */
function allowedFolder(): { id: string; name: string } | null {
  const id = getSecret(KEYS.folderId);
  return id ? { id, name: getSecret(KEYS.folderName) ?? id } : null;
}

/** L'id d'un dossier Drive, d'après son lien (copié depuis Drive) ou l'id lui-même. */
export function folderIdFrom(link: string): string {
  const text = link.trim();
  const id = text.match(/\/folders\/([\w-]+)/)?.[1] ?? text.match(/[?&]id=([\w-]+)/)?.[1] ?? (/^[\w-]{10,}$/.test(text) ? text : undefined);
  if (!id) throw badRequest('Colle le lien d’un dossier Drive (drive.google.com/drive/folders/…) ou son id.');
  return id;
}

/** Limite les outils à un dossier, donné par son lien (copié depuis Drive) ou son id. */
export async function setGoogleFolder(link: string): Promise<void> {
  const id = folderIdFrom(link);
  let file: DriveFile;
  try {
    file = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: 'id,name,mimeType' })).json()) as DriveFile;
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : String(error));
  }
  if (file.mimeType !== FOLDER) throw badRequest(`« ${file.name} » n’est pas un dossier.`);
  setSecret(KEYS.folderId, file.id);
  setSecret(KEYS.folderName, file.name);
}

export function clearGoogleFolder(): void {
  deleteSecret(KEYS.folderId);
  deleteSecret(KEYS.folderName);
}

export function saveGoogleClient(clientId: string, clientSecret: string): void {
  setSecret(KEYS.clientId, clientId.trim());
  setSecret(KEYS.clientSecret, clientSecret.trim());
}

// ---- OAuth : état anti-falsification gardé quelques minutes en mémoire, avec ce que la connexion autorise.
// Drive et l'envoi de mails partagent le client OAuth et l'adresse de retour ; chaque compte mail a sa propre
// autorisation, limitée à l'envoi, et un retour « mail » ne touche jamais à la connexion de Drive.
type Purpose = 'drive' | 'mail';
const pendingStates = new Map<string, { expires: number; purpose: Purpose }>();

/** loginHint : l'adresse à proposer chez Google (« Reconnecter » un compte mail). */
export function authorizationUrl(purpose: Purpose = 'drive', loginHint?: string): string {
  const clientId = getSecret(KEYS.clientId);
  if (!clientId) throw new Error('Enregistre d’abord l’identifiant OAuth Google (Outils → Google Drive).');
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, { expires: Date.now() + 10 * 60_000, purpose });
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: (purpose === 'mail' ? MAIL_SCOPES : SCOPES).join(' '),
    access_type: 'offline',
    state,
    // Pour recevoir un refresh_token à chaque connexion. Pour le mail, choisir l'adresse (on peut en ajouter plusieurs),
    // et sans les droits déjà accordés à Drive : le jeton d'un compte mail ne sait qu'envoyer.
    ...(purpose === 'mail' ? { prompt: 'consent select_account' } : { prompt: 'consent', include_granted_scopes: 'true' }),
    ...(loginHint ? { login_hint: loginHint } : {}),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

/** Une autorisation d'envoi de mails : l'adresse du compte Google et son jeton de renouvellement. */
export interface MailGrant {
  purpose: 'mail';
  email: string;
  refreshToken: string;
}

export async function handleCallback(code: string, state: string): Promise<{ purpose: 'drive' } | MailGrant> {
  const pending = pendingStates.get(state);
  pendingStates.delete(state);
  if (!pending || pending.expires < Date.now()) throw new Error('Demande de connexion expirée ou inconnue : recommence.');
  const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
  if (!tokens.refresh_token) throw new Error('Google n’a pas renvoyé de jeton de renouvellement : recommence la connexion.');
  if (pending.purpose === 'mail') {
    // L'écran de Google permet de décocher l'envoi : sans lui, le compte ne servirait à rien.
    if (!(tokens.scope ?? '').split(' ').includes(GMAIL_SEND)) {
      throw new Error('Google n’a pas accordé l’envoi de mails : recommence, en cochant « Envoyer des e-mails en votre nom ».');
    }
    const email = await userEmail(tokens.access_token);
    if (!email) throw new Error('Google n’a pas donné l’adresse du compte : recommence la connexion.');
    return { purpose: 'mail', email, refreshToken: tokens.refresh_token };
  }
  setSecret(KEYS.refreshToken, tokens.refresh_token);
  cachedToken = { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
  const email = await userEmail(tokens.access_token);
  if (email) setSecret(KEYS.account, email);
  return { purpose: 'drive' };
}

/** L'adresse du compte Google qui vient d'autoriser Hive (null si Google ne la donne pas). */
async function userEmail(accessToken: string): Promise<string | null> {
  const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${accessToken}` } });
  return me.ok ? (((await me.json()) as { email?: string }).email ?? null) : null;
}

/** Retire l'autorisation chez Google (au mieux : une erreur réseau n'empêche pas de déconnecter). */
export async function revokeGoogleToken(token: string): Promise<void> {
  await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(token)}`, { method: 'POST' }).catch(() => undefined);
}

/**
 * Déconnecte Drive. revoke: false quand un compte mail utilise la même adresse Google : retirer l'autorisation chez
 * Google pourrait aussi couper l'envoi de ce compte (Google ne dit pas clairement si la révocation vaut pour tout).
 */
export async function disconnectGoogle({ revoke = true }: { revoke?: boolean } = {}): Promise<void> {
  const refresh = getSecret(KEYS.refreshToken);
  if (refresh && revoke) await revokeGoogleToken(refresh);
  deleteSecret(KEYS.refreshToken);
  deleteSecret(KEYS.account);
  cachedToken = undefined;
}

/** Un jeton d'accès à partir d'un jeton de renouvellement (les comptes mail Google). */
export async function googleAccessToken(refreshToken: string): Promise<{ value: string; expiresAt: number }> {
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refreshToken });
  return { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
}

async function tokenRequest(params: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: getSecret(KEYS.clientId) ?? '', client_secret: getSecret(KEYS.clientSecret) ?? '', ...params }),
  });
  const data = (await response.json()) as {
    access_token: string;
    expires_in: number;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  // code : invalid_grant quand l'accès a été retiré ou a expiré (reconnecter).
  if (!response.ok) throw Object.assign(new Error(`Google OAuth : ${data.error_description ?? data.error ?? response.status}`), { code: data.error });
  return data;
}

let cachedToken: { value: string; expiresAt: number } | undefined;

async function accessToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const refresh = getSecret(KEYS.refreshToken);
  if (!refresh) throw new Error('Google Drive n’est pas connecté : connecte-le dans Outils.');
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
  cachedToken = { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
  return cachedToken.value;
}

/** Une requête à l'API Drive avec le compte connecté ; une réponse en erreur lève une exception lisible. */
export async function drive(path: string, params: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> {
  const url = `${path.startsWith('http') ? path : DRIVE + path}${Object.keys(params).length ? `?${new URLSearchParams(params)}` : ''}`;
  const response = await fetch(url, { ...init, headers: { ...init.headers, authorization: `Bearer ${await accessToken()}` } });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(`Google Drive (${response.status}) : ${body.error?.message ?? response.statusText}`);
  }
  return response;
}

const FILE_FIELDS = 'id,name,mimeType,modifiedTime,webViewLink,size';
interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  webViewLink?: string;
  size?: string;
}
const describe = (f: DriveFile) => ({
  id: f.id,
  nom: f.name,
  type: f.mimeType === 'application/vnd.google-apps.folder' ? 'dossier' : f.mimeType,
  modifie: f.modifiedTime?.slice(0, 10),
  lien: f.webViewLink,
});
const quote = (text: string) => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;

// ---- La limite au dossier autorisé
const inParents = (ids: string[]) => `(${ids.map((id) => `${quote(id)} in parents`).join(' or ')})`;
/** Des paquets de 40 dossiers : une requête par paquet, pour garder des adresses de taille raisonnable. */
const chunks = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 40) }, (_, i) => ids.slice(i * 40, i * 40 + 40));

/**
 * Refuse un fichier ou un dossier hors du dossier autorisé (s'il y en a un) : on remonte ses parents jusqu'à le
 * trouver. Un parent illisible (fichier partagé depuis le Drive de quelqu'un d'autre…) compte comme « dehors ».
 */
async function checkInside(id: string): Promise<void> {
  const folder = allowedFolder();
  if (!folder) return;
  const seen = new Set<string>();
  let level = [id];
  while (level.length > 0) {
    if (level.includes(folder.id)) return;
    const next: string[] = [];
    for (const current of level) {
      if (seen.has(current)) continue;
      seen.add(current);
      try {
        const { parents } = (await (await drive(`/files/${encodeURIComponent(current)}`, { fields: 'parents' })).json()) as { parents?: string[] };
        next.push(...(parents ?? []));
      } catch (error) {
        if (current === id) throw error; // le fichier demandé lui-même est introuvable : on le dit tel quel
      }
    }
    level = next;
  }
  throw new Error(`Hors du dossier autorisé : tu n’as accès qu’au dossier « ${folder.name} » (id ${folder.id}) et à ses sous-dossiers.`);
}

/** Le dossier et tous ses sous-dossiers, niveau par niveau (l'API ne cherche que dans les parents directs). */
async function folderTree(root: string): Promise<string[]> {
  const all = new Set([root]);
  let level = [root];
  while (level.length > 0) {
    const next: string[] = [];
    for (const ids of chunks(level)) {
      let pageToken: string | undefined;
      do {
        const q = `mimeType = '${FOLDER}' and trashed = false and ${inParents(ids)}`;
        const data = (await (await drive('/files', { q, pageSize: '1000', fields: 'nextPageToken,files(id)', ...(pageToken ? { pageToken } : {}) })).json()) as {
          nextPageToken?: string;
          files: Array<{ id: string }>;
        };
        for (const { id } of data.files) {
          if (all.has(id)) continue;
          all.add(id);
          next.push(id);
        }
        pageToken = data.nextPageToken;
      } while (pageToken);
    }
    level = next;
  }
  return [...all];
}

// ---- Les outils
export const driveChercher = defineTool({
  name: 'drive_chercher',
  description:
    'Cherche des fichiers dans le Google Drive de l’utilisateur, par nom ou par contenu (si l’accès est limité à un dossier : dans ce dossier et ses sous-dossiers seulement). Renvoie au plus 20 fichiers (id, nom, type, date, lien).',
  input: z.object({ texte: z.string().describe('Mots à chercher dans le nom ou le contenu') }),
  access: 'lecture',
  run: async ({ texte }) => {
    const q = `trashed = false and (name contains ${quote(texte)} or fullText contains ${quote(texte)})`;
    const folder = allowedFolder();
    // Limité à un dossier : une recherche par paquet de dossiers (le dossier autorisé et ses sous-dossiers).
    const scopes = folder ? chunks(await folderTree(folder.id)).map((ids) => ` and ${inParents(ids)}`) : [''];
    const files: DriveFile[] = [];
    for (const scope of scopes) {
      if (files.length >= 20) break;
      const data = (await (await drive('/files', { q: q + scope, pageSize: String(20 - files.length), fields: `files(${FILE_FIELDS})` })).json()) as {
        files: DriveFile[];
      };
      files.push(...data.files);
    }
    return files.length ? files.map(describe) : 'Aucun fichier trouvé.';
  },
});

export const driveLister = defineTool({
  name: 'drive_lister',
  description:
    'Liste le contenu d’un dossier du Google Drive. Sans dossier : la racine, ou le dossier autorisé si l’accès est limité à un dossier. Au plus 100 éléments.',
  input: z.object({ dossier_id: z.string().optional().describe('Id du dossier ; vide pour la racine (ou le dossier autorisé)') }),
  access: 'lecture',
  run: async ({ dossier_id }) => {
    if (dossier_id) await checkInside(dossier_id);
    const q = `${quote(dossier_id || allowedFolder()?.id || 'root')} in parents and trashed = false`;
    const data = (await (await drive('/files', { q, pageSize: '100', orderBy: 'folder,name', fields: `files(${FILE_FIELDS})` })).json()) as {
      files: DriveFile[];
    };
    return data.files.length ? data.files.map(describe) : 'Dossier vide.';
  },
});

const EXPORTS: Record<string, string> = {
  'application/vnd.google-apps.document': 'text/plain',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain',
};
// Le type entier, pas un mot dedans : celui d'un fichier Word (application/vnd.openxmlformats-…) contient « xml », et
// son contenu brut (une archive zip) arrivait à l'agent comme du texte illisible.
const isText = (mime: string) => mime.startsWith('text/') || /^application\/(x-)?(json|xml|csv|markdown|yaml|javascript)$|\+(json|xml)$/.test(mime);

export const driveLire = defineTool({
  name: 'drive_lire',
  description:
    'Lit le contenu d’un fichier du Google Drive : Google Docs et Slides en texte, Google Sheets en CSV (première feuille), fichiers texte tels quels, Word (.docx) en texte, PDF en entier (texte et images des pages, 5 Mo au plus). Les autres fichiers binaires (images, Excel, PowerPoint, ancien Word .doc…) ne sont pas lus. Si l’accès est limité à un dossier, seulement les fichiers qui s’y trouvent.',
  input: z.object({ id: z.string().describe('Id du fichier (donné par drive_chercher ou drive_lister)') }),
  access: 'lecture',
  run: async ({ id }) => {
    await checkInside(id);
    const file = (await (await drive(`/files/${encodeURIComponent(id)}`, { fields: FILE_FIELDS })).json()) as DriveFile;
    if (file.mimeType === 'application/pdf') {
      const size = Number(file.size ?? 0);
      if (size > MAX_PDF_BYTES) {
        return { ...describe(file), contenu: null, remarque: `PDF de ${(size / 1e6).toFixed(1)} Mo : trop gros pour être lu (5 Mo au plus).` };
      }
      const pdf = Buffer.from(await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).arrayBuffer());
      const info = JSON.stringify(describe(file), null, 2);
      return new ToolContent(
        [
          { type: 'text', text: info },
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') }, title: file.name },
        ],
        `${info}\n[PDF de ${pdf.length} octets transmis à Claude]`,
      );
    }
    let content: string;
    if (EXPORTS[file.mimeType]) {
      content = await (await drive(`/files/${encodeURIComponent(id)}/export`, { mimeType: EXPORTS[file.mimeType]! })).text();
    } else if (isText(file.mimeType) && Number(file.size ?? 0) < 2_000_000) {
      content = await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).text();
    } else if (file.mimeType === DOCX) {
      const size = Number(file.size ?? 0);
      if (size > MAX_DOCX_BYTES) {
        return { ...describe(file), contenu: null, remarque: `Fichier Word de ${(size / 1e6).toFixed(1)} Mo : trop gros pour être lu (10 Mo au plus).` };
      }
      content = texteDocx(Buffer.from(await (await drive(`/files/${encodeURIComponent(id)}`, { alt: 'media' })).arrayBuffer()));
    } else {
      return { ...describe(file), contenu: null, remarque: `Fichier de type ${file.mimeType} : contenu non lisible par cet outil.` };
    }
    const truncated = content.length > MAX_CHARS;
    return {
      ...describe(file),
      contenu: truncated ? content.slice(0, MAX_CHARS) : content,
      ...(truncated ? { remarque: `Contenu tronqué à ${MAX_CHARS} caractères sur ${content.length}.` } : {}),
    };
  },
});

export const driveCreerDocument = defineTool({
  name: 'drive_creer_document',
  description: 'Crée un nouveau Google Doc dans le Drive de l’utilisateur à partir d’un texte. Renvoie son lien.',
  input: z.object({
    titre: z.string(),
    contenu: z.string().describe('Texte du document'),
    dossier_id: z.string().optional().describe('Dossier où le créer ; par défaut la racine, ou le dossier autorisé si l’accès est limité à un dossier'),
  }),
  access: 'ecriture',
  preview: ({ titre, contenu }) => `Créer le Google Doc « ${titre} » (${contenu.length} caractères)`,
  run: async ({ titre, contenu, dossier_id }) => {
    if (dossier_id) await checkInside(dossier_id);
    const parent = dossier_id || allowedFolder()?.id;
    const boundary = `hive${crypto.randomBytes(8).toString('hex')}`;
    const metadata = { name: titre, mimeType: 'application/vnd.google-apps.document', ...(parent ? { parents: [parent] } : {}) };
    const body =
      `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\ncontent-type: text/plain; charset=UTF-8\r\n\r\n${contenu}\r\n--${boundary}--`;
    const response = await drive(
      'https://www.googleapis.com/upload/drive/v3/files',
      { uploadType: 'multipart', fields: FILE_FIELDS },
      { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${boundary}` }, body },
    );
    const file = (await response.json()) as DriveFile;
    return { cree: true, ...describe(file) };
  },
});

// ---- Les tableurs (API Google Sheets, à activer dans le projet Google Cloud comme l'API Drive)
const SPREADSHEET = 'application/vnd.google-apps.spreadsheet';
const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

async function sheets(path: string, init: RequestInit, params: Record<string, string> = {}): Promise<Response> {
  try {
    return await drive(`${SHEETS}${path}`, params, { ...init, headers: { 'content-type': 'application/json', ...init.headers } });
  } catch (error) {
    if (/Sheets API has not been used|SERVICE_DISABLED|API is disabled/i.test(String(error))) {
      throw new Error('L’API Google Sheets n’est pas activée dans ton projet Google Cloud : active-la (console Google Cloud, « API et services »), puis réessaie.');
    }
    throw error;
  }
}

export const driveTableurAjouter = defineTool({
  name: 'drive_tableur_ajouter',
  description:
    'Ajoute des lignes à la fin d’un tableur Google Sheets du Drive de l’utilisateur (un suivi : offres, dépenses, courses…). Le tableur est retrouvé par son titre dans le dossier, et créé au premier appel avec la ligne des colonnes. Chaque ligne donne une valeur par colonne, dans le même ordre ; les valeurs sont gardées telles quelles (jamais lues comme des formules). Renvoie le lien du tableur.',
  input: z.object({
    titre: z.string().min(1).describe('Titre du tableur : le même à chaque appel pour compléter le même'),
    colonnes: z.array(z.string()).min(1).describe('Les intitulés des colonnes, écrits à la création du tableur'),
    lignes: z.array(z.array(z.union([z.string(), z.number(), z.null()]))).min(1).max(500).describe('Les lignes à ajouter, une valeur par colonne'),
    dossier_id: z.string().optional().describe('Dossier du tableur ; par défaut la racine, ou le dossier autorisé si l’accès est limité à un dossier'),
  }),
  access: 'ecriture',
  preview: ({ titre, lignes }) => `Ajouter ${lignes.length} ligne${lignes.length > 1 ? 's' : ''} au tableur « ${titre} »`,
  run: async ({ titre, colonnes, lignes, dossier_id }) => {
    if (dossier_id) await checkInside(dossier_id);
    const parent = dossier_id || allowedFolder()?.id || 'root';
    const tooLong = lignes.findIndex((ligne) => ligne.length > colonnes.length);
    if (tooLong >= 0) throw new Error(`La ligne ${tooLong + 1} a ${lignes[tooLong]!.length} valeurs pour ${colonnes.length} colonnes.`);

    // Le tableur : retrouvé par son titre dans le dossier, sinon créé (vide) dans ce dossier.
    const q = `name = ${quote(titre)} and mimeType = '${SPREADSHEET}' and ${quote(parent)} in parents and trashed = false`;
    const { files } = (await (await drive('/files', { q, fields: `files(${FILE_FIELDS})`, pageSize: '1' })).json()) as { files: DriveFile[] };
    let sheet = files[0];
    const created = !sheet;
    if (!sheet) {
      sheet = (await (
        await drive('/files', { fields: FILE_FIELDS }, {
          method: 'POST',
          headers: { 'content-type': 'application/json; charset=UTF-8' },
          body: JSON.stringify({ name: titre, mimeType: SPREADSHEET, parents: [parent] }),
        })
      ).json()) as DriveFile;
    }

    // RAW : une valeur venue du web (« =IMPORTXML(…) ») reste du texte, jamais une formule.
    const rows = (created ? [colonnes, ...lignes] : lignes).map((ligne) => ligne.map((value) => value ?? ''));
    await sheets(`/${sheet.id}/values/A1:append`, { method: 'POST', body: JSON.stringify({ values: rows }) }, { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
    if (created) {
      // La ligne des colonnes en gras, et figée quand on fait défiler.
      await sheets(`/${sheet.id}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            { updateSheetProperties: { properties: { sheetId: 0, gridProperties: { frozenRowCount: 1 } }, fields: 'gridProperties.frozenRowCount' } },
            { repeatCell: { range: { sheetId: 0, startRowIndex: 0, endRowIndex: 1 }, cell: { userEnteredFormat: { textFormat: { bold: true } } }, fields: 'userEnteredFormat.textFormat.bold' } },
          ],
        }),
      });
    }
    return { ajoutees: lignes.length, cree: created, tableur: titre, lien: sheet.webViewLink };
  },
});

export const googleDriveTools = [driveChercher, driveLister, driveLire, driveCreerDocument, driveTableurAjouter];
