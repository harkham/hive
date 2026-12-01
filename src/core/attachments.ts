// Les fichiers joints à un message du chat. Ils sont envoyés une fois à l'API Files d'Anthropic, puis le harnais les
// met dans le message par leur file_id : la conversation n'en garde que cette référence, pas des mégaoctets de
// base64 renvoyés à chaque message. Hive garde de quoi les afficher sous ton message, et les supprime chez Anthropic
// avec la conversation (un fichier envoyé ne peut pas être retéléchargé).
import { toFile } from '@anthropic-ai/sdk';
import { anthropicClient } from './anthropic.ts';
import { db, now } from './db.ts';
import type { Attachment } from './types.ts';

/** Un fichier reçu de l'interface, pas encore envoyé. */
export interface IncomingFile {
  name: string;
  /** Le type donné par le navigateur (parfois vide : on regarde alors l'extension). */
  type: string;
  data: Buffer;
}

/** Par message. Le corps de la requête (en base64) est gardé en mémoire le temps de l'envoi : on reste raisonnable. */
export const MAX_FILES = 10;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const TYPE_BY_EXTENSION: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
};
/** Lus comme du texte. Un bloc document n'accepte que du PDF ou du text/plain : ils sont envoyés en text/plain. */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'log', 'yaml', 'yml', 'xml', 'html']);

const badRequest = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

/** Comment l'API lira le fichier, ou null s'il n'est pas pris en charge (Word, Excel… : à convertir en PDF d'abord). */
export function kindOf(name: string, type: string): Pick<Attachment, 'kind' | 'mediaType'> | null {
  const extension = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const mediaType = type || TYPE_BY_EXTENSION[extension] || '';
  if (IMAGE_TYPES.has(mediaType)) return { kind: 'image', mediaType };
  if (mediaType === 'application/pdf') return { kind: 'document', mediaType };
  if (mediaType.startsWith('text/') || mediaType === 'application/json' || TEXT_EXTENSIONS.has(extension)) {
    return { kind: 'document', mediaType: 'text/plain' };
  }
  return null;
}

/** Refuse tout de suite ce que l'API ne lira pas : appelée avant d'envoyer quoi que ce soit, un refus ne laisse rien chez Anthropic. */
export function checkFiles(files: IncomingFile[]): void {
  if (files.length > MAX_FILES) throw badRequest(`${MAX_FILES} fichiers au plus par message.`);
  for (const file of files) {
    if (file.data.length === 0) throw badRequest(`${file.name} est vide.`);
    if (!kindOf(file.name, file.type)) {
      throw badRequest(`${file.name} : type non pris en charge. Images (JPEG, PNG, GIF, WebP), PDF et fichiers texte seulement.`);
    }
  }
  const total = files.reduce((sum, file) => sum + file.data.length, 0);
  if (total > MAX_TOTAL_BYTES) throw badRequest(`Fichiers trop lourds : ${MAX_TOTAL_BYTES / 1024 / 1024} Mo au plus par message.`);
}

/** Envoie les fichiers à l'API Files. Si l'un échoue, ceux déjà envoyés sont supprimés. */
export async function uploadFiles(files: IncomingFile[]): Promise<Attachment[]> {
  if (files.length === 0) return [];
  const client = anthropicClient();
  const uploaded: Attachment[] = [];
  try {
    for (const file of files) {
      const { kind, mediaType } = kindOf(file.name, file.type)!;
      const meta = await client.files.upload({ file: await toFile(file.data, file.name, { type: mediaType }) });
      uploaded.push({ fileId: meta.id, name: file.name, mediaType, kind, size: file.data.length });
    }
    return uploaded;
  } catch (error) {
    await deleteFiles(uploaded.map((a) => a.fileId));
    throw error;
  }
}

/** Supprime des fichiers chez Anthropic. Sans effet bloquant : un échec est seulement signalé dans les journaux du serveur. */
export async function deleteFiles(fileIds: string[]): Promise<void> {
  if (fileIds.length === 0) return;
  const report = (id: string, error: unknown) => console.error(`[fichiers] ${id} non supprimé chez Anthropic : ${error instanceof Error ? error.message : error}`);
  let client;
  try {
    client = anthropicClient();
  } catch (error) {
    for (const id of fileIds) report(id, error);
    return;
  }
  await Promise.all(fileIds.map((id) => client.files.delete(id).catch((error: unknown) => report(id, error))));
}

export function saveAttachments(runId: number, attachments: Attachment[]): void {
  const insert = db().prepare(
    'INSERT INTO attachments (run_id, file_id, name, media_type, kind, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  for (const a of attachments) insert.run(runId, a.fileId, a.name, a.mediaType, a.kind, a.size, now());
}

export function attachmentsOf(runId: number): Attachment[] {
  const rows = db()
    .prepare('SELECT file_id, name, media_type, kind, size FROM attachments WHERE run_id = ? ORDER BY id')
    .all(runId) as Array<{ file_id: string; name: string; media_type: string; kind: Attachment['kind']; size: number }>;
  return rows.map((r) => ({ fileId: r.file_id, name: r.name, mediaType: r.media_type, kind: r.kind, size: r.size }));
}

/**
 * Supprime les fichiers d'une conversation, chez Anthropic puis ici : à appeler avant de supprimer la conversation.
 * On les trouve par ses exécutions, pas par son historique : un message en erreur n'a rien laissé dans l'historique,
 * mais ses fichiers ont bien été envoyés.
 */
export async function deleteConversationFiles(conversationId: number): Promise<void> {
  const rows = db()
    .prepare('SELECT a.file_id FROM attachments a JOIN runs r ON r.id = a.run_id WHERE r.conversation_id = ?')
    .all(conversationId) as Array<{ file_id: string }>;
  await deleteFiles(rows.map((r) => r.file_id));
  db().prepare('DELETE FROM attachments WHERE run_id IN (SELECT id FROM runs WHERE conversation_id = ?)').run(conversationId);
}
