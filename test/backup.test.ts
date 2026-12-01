// La sauvegarde dans Google Drive, avec un faux Google : aucun appel réseau.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-sauvegarde-test-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { loadAgents } = await import('../src/core/registry.ts');
const { createNote } = await import('../src/core/notes.ts');
const { setSecret, deleteSecret } = await import('../src/core/vault.ts');
const { backupState, decryptBackup, encryptBackup, expiredBackups, runBackup, setBackupFolder } = await import('../src/core/backup.ts');

const FOLDER = '1O_3lzx6vLKCJ2-4jEcmVieI4I94A3XFU';
const uploads: Buffer[] = [];
const deleted: string[] = [];
let existing: Array<{ id: string; name: string; createdTime: string }> = [];

const realFetch = globalThis.fetch;
before(async () => {
  await loadAgents();
  createNote({ scope: 'global', title: 'À garder', content: 'Une note du carnet', author: 'moi' });
  setSecret('google.client_id', 'id-test');
  setSecret('google.client_secret', 'secret-test');
  setSecret('google.refresh_token', 'refresh-test');
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? 'GET';
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'jeton', expires_in: 3600 });
    if (url.pathname === `/drive/v3/files/${FOLDER}`) {
      return Response.json({ id: FOLDER, name: 'Hive', mimeType: 'application/vnd.google-apps.folder', parents: ['parent'], capabilities: { canAddChildren: true } });
    }
    if (url.pathname === '/drive/v3/files/parent') return Response.json({ name: 'Sauvegarde' });
    if (url.pathname === '/upload/drive/v3/files' && url.searchParams.get('uploadType') === 'resumable') {
      const metadata = JSON.parse(String(init?.body)) as { name: string; parents: string[] };
      assert.deepEqual(metadata.parents, [FOLDER]);
      return new Response(null, { status: 200, headers: { location: 'https://www.googleapis.com/upload/session/1' } });
    }
    if (url.pathname === '/upload/session/1' && method === 'PUT') {
      uploads.push(Buffer.from(init!.body as Uint8Array));
      return Response.json({ id: 'nouveau' });
    }
    if (url.pathname === '/drive/v3/files' && method === 'GET') return Response.json({ files: existing });
    if (url.pathname.startsWith('/drive/v3/files/') && method === 'DELETE') {
      deleted.push(url.pathname.split('/').pop()!);
      return new Response(null, { status: 204 });
    }
    return new Response('introuvable', { status: 404 });
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
});

test('chiffrement : relu avec la même clé ; un fichier abîmé ou étranger est refusé clairement', () => {
  const data = Buffer.from('contenu de la sauvegarde');
  const file = encryptBackup(data);
  assert.ok(!file.includes(data), 'rien de lisible dans le fichier');
  assert.deepEqual(decryptBackup(file), data);
  const damaged = Buffer.from(file);
  damaged[20] = damaged[20]! ^ 1;
  assert.throws(() => decryptBackup(damaged), /Déchiffrement impossible/);
  assert.throws(() => decryptBackup(Buffer.from('pas une sauvegarde')), /n’est pas une sauvegarde de Hive/);
});

test('rotation : les 7 plus récentes, puis une par semaine pendant 4 semaines', () => {
  // Une sauvegarde par jour pendant 40 jours, la plus récente le 2 décembre 2026.
  const files = Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, createdTime: new Date(Date.UTC(2026, 11, 2 - i, 2)).toISOString() }));
  const expired = new Set(expiredBackups(files).map((f) => f.id));
  const kept = files.filter((f) => !expired.has(f.id)).map((f) => f.createdTime.slice(0, 10));
  assert.equal(kept.length, 11);
  assert.deepEqual(kept.slice(0, 7), ['2026-12-02', '2026-12-01', '2026-11-30', '2026-11-29', '2026-11-28', '2026-11-27', '2026-11-26']);
  // Puis la plus récente de chaque semaine suivante (la semaine du 23 au 29 novembre est déjà en partie couverte par les 7 plus récentes).
  assert.deepEqual(kept.slice(7), ['2026-11-25', '2026-11-22', '2026-11-15', '2026-11-08']);
});

test('sauvegarde : base, agents et carnet envoyés chiffrés dans le dossier choisi, anciennes supprimées', async () => {
  const state = await setBackupFolder(`https://drive.google.com/drive/folders/${FOLDER}`);
  assert.deepEqual(state.folder, { id: FOLDER, name: 'Sauvegarde/Hive' });
  existing = Array.from({ length: 9 }, (_, i) => ({
    id: `ancienne${i}`,
    name: `hive-sauvegarde-2026-11-${String(20 + i).padStart(2, '0')}_03h00.enc`,
    createdTime: new Date(Date.UTC(2026, 10, 20 + i, 2)).toISOString(),
  }));

  const result = await runBackup();
  assert.equal(result.ok, true, result.error);
  assert.match(result.name!, /^hive-sauvegarde-\d{4}-\d{2}-\d{2}_\d{2}h\d{2}\.enc$/);
  assert.equal(result.size, uploads[0]!.length);
  assert.ok(deleted.length > 0 && deleted.every((id) => id.startsWith('ancienne')));
  assert.equal(result.deleted, deleted.length);

  // Ce qui est parti se déchiffre en une archive qui contient la base (avec le carnet) et le dossier des agents.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-restauration-'));
  fs.writeFileSync(path.join(dir, 'sauvegarde.tar.gz'), decryptBackup(uploads[0]!));
  execFileSync('tar', ['-xzf', 'sauvegarde.tar.gz'], { cwd: dir });
  assert.ok(fs.existsSync(path.join(dir, 'agents', 'hive', 'agent.json')));
  const { DatabaseSync } = await import('node:sqlite');
  const restored = new DatabaseSync(path.join(dir, 'hive.db'), { readOnly: true });
  assert.equal((restored.prepare("SELECT title FROM notes WHERE title = 'À garder'").get() as { title: string }).title, 'À garder');
  assert.ok(!fs.existsSync(path.join(dir, 'registre-mcp.db')), 'les caches ne partent pas');
});

test('sans connexion Google : échec gardé dans l’état, et la sauvegarde suivante peut repartir', async () => {
  deleteSecret('google.refresh_token');
  const failed = await runBackup();
  assert.equal(failed.ok, false);
  assert.match(failed.error!, /Google Drive n’est pas connecté/);
  assert.equal(backupState().last?.ok, false);
  setSecret('google.refresh_token', 'refresh-test');
  assert.equal((await runBackup()).ok, true, 'le verrou est libéré après un échec');
});
