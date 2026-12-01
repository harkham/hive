// Google Drive, sans intermédiaire : Hive parle directement à l'API Google avec ton propre identifiant OAuth.
// Droits demandés : lire tout ton Drive (drive.readonly) et créer des fichiers (drive.file : Hive ne peut
// modifier que les fichiers qu'il a lui-même créés). Les jetons restent dans le coffre.
import crypto from 'node:crypto';
import { config } from '../config.ts';
import { deleteSecret, getSecret, setSecret } from '../core/vault.ts';
import { defineTool, ToolContent, z } from '../sdk.ts';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'openid',
  'email',
];
const KEYS = {
  clientId: 'google.client_id',
  clientSecret: 'google.client_secret',
  refreshToken: 'google.refresh_token',
  account: 'google.account',
};
const DRIVE = 'https://www.googleapis.com/drive/v3';
const MAX_CHARS = 60_000;
/**
 * Un PDF est envoyé tel quel à Claude (en base64, un tiers plus lourd). Dans le chat, il reste dans la conversation et
 * repart à chaque message : la limite de l'API (32 Mo par requête) laisse ainsi de la place pour plusieurs PDF.
 */
const MAX_PDF_BYTES = 5_000_000;

export const redirectUri = (): string => `${config.publicUrl}/api/oauth/google/callback`;

export function googleStatus() {
  const configured = !!getSecret(KEYS.clientId) && !!getSecret(KEYS.clientSecret);
  const connected = configured && !!getSecret(KEYS.refreshToken);
  return { configured, connected, account: connected ? (getSecret(KEYS.account) ?? null) : null, redirectUri: redirectUri() };
}

export function saveGoogleClient(clientId: string, clientSecret: string): void {
  setSecret(KEYS.clientId, clientId.trim());
  setSecret(KEYS.clientSecret, clientSecret.trim());
}

// ---- OAuth : état anti-falsification gardé quelques minutes en mémoire
const pendingStates = new Map<string, number>();

export function authorizationUrl(): string {
  const clientId = getSecret(KEYS.clientId);
  if (!clientId) throw new Error('Enregistre d’abord l’identifiant OAuth Google.');
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, Date.now() + 10 * 60_000);
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent', // pour recevoir un refresh_token à chaque connexion
    include_granted_scopes: 'true',
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

export async function handleCallback(code: string, state: string): Promise<void> {
  const expires = pendingStates.get(state);
  pendingStates.delete(state);
  if (!expires || expires < Date.now()) throw new Error('Demande de connexion expirée ou inconnue : recommence.');
  const tokens = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri() });
  if (!tokens.refresh_token) throw new Error('Google n’a pas renvoyé de jeton de renouvellement : recommence la connexion.');
  setSecret(KEYS.refreshToken, tokens.refresh_token);
  cachedToken = { value: tokens.access_token, expiresAt: Date.now() + (tokens.expires_in - 60) * 1000 };
  const me = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
    headers: { authorization: `Bearer ${tokens.access_token}` },
  });
  if (me.ok) setSecret(KEYS.account, String(((await me.json()) as { email?: string }).email ?? ''));
}

export async function disconnectGoogle(): Promise<void> {
  const refresh = getSecret(KEYS.refreshToken);
  if (refresh) {
    await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refresh)}`, { method: 'POST' }).catch(() => undefined);
  }
  deleteSecret(KEYS.refreshToken);
  deleteSecret(KEYS.account);
  cachedToken = undefined;
}

async function tokenRequest(params: Record<string, string>) {
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: getSecret(KEYS.clientId) ?? '', client_secret: getSecret(KEYS.clientSecret) ?? '', ...params }),
  });
  const data = (await response.json()) as { access_token: string; expires_in: number; refresh_token?: string; error?: string; error_description?: string };
  if (!response.ok) throw new Error(`Google OAuth : ${data.error_description ?? data.error ?? response.status}`);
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

async function drive(path: string, params: Record<string, string> = {}, init: RequestInit = {}): Promise<Response> {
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

// ---- Les outils
export const driveChercher = defineTool({
  name: 'drive_chercher',
  description:
    'Cherche des fichiers dans le Google Drive de l’utilisateur, par nom ou par contenu. Renvoie au plus 20 fichiers (id, nom, type, date, lien).',
  input: z.object({ texte: z.string().describe('Mots à chercher dans le nom ou le contenu') }),
  access: 'lecture',
  run: async ({ texte }) => {
    const q = `trashed = false and (name contains ${quote(texte)} or fullText contains ${quote(texte)})`;
    const data = (await (await drive('/files', { q, pageSize: '20', fields: `files(${FILE_FIELDS})` })).json()) as { files: DriveFile[] };
    return data.files.length ? data.files.map(describe) : 'Aucun fichier trouvé.';
  },
});

export const driveLister = defineTool({
  name: 'drive_lister',
  description: 'Liste le contenu d’un dossier du Google Drive (la racine si aucun dossier n’est donné). Au plus 100 éléments.',
  input: z.object({ dossier_id: z.string().optional().describe('Id du dossier ; vide pour la racine') }),
  access: 'lecture',
  run: async ({ dossier_id }) => {
    const q = `${quote(dossier_id || 'root')} in parents and trashed = false`;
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
const isText = (mime: string) => mime.startsWith('text/') || /json|xml|csv|markdown|yaml|javascript/.test(mime);

export const driveLire = defineTool({
  name: 'drive_lire',
  description:
    'Lit le contenu d’un fichier du Google Drive : Google Docs et Slides en texte, Google Sheets en CSV (première feuille), fichiers texte tels quels, PDF en entier (texte et images des pages, 5 Mo au plus). Les autres fichiers binaires (images, Word…) ne sont pas lus.',
  input: z.object({ id: z.string().describe('Id du fichier (donné par drive_chercher ou drive_lister)') }),
  access: 'lecture',
  run: async ({ id }) => {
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
    dossier_id: z.string().optional().describe('Dossier où le créer ; la racine par défaut'),
  }),
  access: 'validation',
  preview: ({ titre, contenu }) => `Créer le Google Doc « ${titre} » (${contenu.length} caractères)`,
  run: async ({ titre, contenu, dossier_id }) => {
    const boundary = `hive${crypto.randomBytes(8).toString('hex')}`;
    const metadata = { name: titre, mimeType: 'application/vnd.google-apps.document', ...(dossier_id ? { parents: [dossier_id] } : {}) };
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

export const googleDriveTools = [driveChercher, driveLister, driveLire, driveCreerDocument];
