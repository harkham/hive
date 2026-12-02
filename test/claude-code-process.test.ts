// Le harnais Claude Code face à un faux « claude » lancé directement (en local) : la vie du process sans quota.
// Les tests communs sont dans claude-code-process.partage.ts (rejoués par le lanceur dans claude-code-lanceur.test.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import { fauxClaude, lancer, preparerProjet, testsCommuns } from './claude-code-process.partage.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-cc-'));
const faux = fauxClaude();
const PATH_NORMAL = process.env.PATH;
process.env.PATH = `${faux}:${PATH_NORMAL}`;

before(preparerProjet);
testsCommuns();

test('Claude Code absent : un message clair', async () => {
  process.env.PATH = '/usr/bin:/bin';
  try {
    const run = await (await lancer('normal')).done;
    assert.equal(run.status, 'erreur');
    assert.match(run.error ?? '', /Claude Code n’est pas installé ici/);
  } finally {
    process.env.PATH = `${faux}:${PATH_NORMAL}`;
  }
});
