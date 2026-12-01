// Index local du registre MCP : copie paginée, popularité (GitHub, npm) et tri, avec un faux réseau.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-registre-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { startSync, browseRegistry, syncState, parseGithubRepo, GITHUB_TOKEN_SECRET } = await import('../src/core/mcp-registry.ts');
const { publisherLabel } = await import('../src/core/catalog.ts');
const { setSecret } = await import('../src/core/vault.ts');

const server = (name: string, extra: Record<string, unknown>) => ({
  server: { name, description: `Serveur ${name}`, version: '1.0.0', ...extra },
  _meta: { 'io.modelcontextprotocol.registry/official': { publishedAt: extra.publishedAt ?? '2026-01-01T00:00:00Z' } },
});

const PAGES: Record<string, unknown> = {
  first: {
    servers: [
      server('io.github.alice/meteo', {
        title: 'Météo',
        repository: { url: 'https://github.com/alice/meteo' },
        remotes: [{ type: 'streamable-http', url: 'https://meteo.example/mcp' }],
        publishedAt: '2026-11-01T00:00:00Z',
      }),
      server('com.example/notes', {
        title: 'Notes',
        packages: [{ registryType: 'npm', identifier: 'notes-mcp', version: '2.0.0', transport: { type: 'stdio' } }],
      }),
    ],
    metadata: { nextCursor: 'page2' },
  },
  page2: {
    servers: [
      server('io.github.bob/agenda', {
        title: 'Agenda',
        repository: { url: 'https://github.com/bob/agenda.git' },
        packages: [{ registryType: 'npm', identifier: '@bob/agenda-mcp', version: '1.0.0' }],
      }),
      server('org.python/outil', { title: 'Outil Python', packages: [{ registryType: 'pypi', identifier: 'outil' }] }),
    ],
    metadata: {},
  },
};

const fakeFetch = (async (input: string | URL, init?: RequestInit) => {
  const url = String(input);
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  if (url.startsWith('https://registry.modelcontextprotocol.io/')) {
    const cursor = new URL(url).searchParams.get('cursor') ?? 'first';
    return json(PAGES[cursor]);
  }
  if (url === 'https://api.github.com/graphql') {
    assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer jeton-github');
    const query = JSON.parse(String(init?.body)).query as string;
    const data: Record<string, unknown> = {};
    for (const [, alias, owner] of query.matchAll(/(r\d+): repository\(owner: "([^"]+)"/g)) {
      data[alias!] = { stargazerCount: owner === 'alice' ? 1200 : 40 };
    }
    return json({ data });
  }
  if (url.startsWith('https://api.npmjs.org/downloads/point/last-week/')) {
    const pkg = decodeURIComponent(url.split('/last-week/')[1]!);
    if (pkg === 'notes-mcp') return json({ downloads: 900, package: 'notes-mcp' });
    if (pkg === '@bob/agenda-mcp') return json({ downloads: 15, package: '@bob/agenda-mcp' });
    return json({ error: 'not found' }, 404);
  }
  return json({}, 404);
}) as typeof fetch;

test('éditeur lisible et dépôt GitHub reconnus', () => {
  assert.equal(publisherLabel('io.github.github/github-mcp-server'), 'github.com/github');
  assert.equal(publisherLabel('com.notion/mcp'), 'notion.com');
  assert.equal(publisherLabel('ai.smithery/x'), 'smithery.ai');
  assert.deepEqual(parseGithubRepo('https://github.com/bob/agenda.git'), { owner: 'bob', name: 'agenda' });
  assert.deepEqual(parseGithubRepo('https://github.com/a/b/tree/main/src'), { owner: 'a', name: 'b' });
  assert.equal(parseGithubRepo('https://gitlab.com/a/b'), null);
});

test('synchronisation paginée, popularité, tri et filtres', async () => {
  setSecret(GITHUB_TOKEN_SECRET, 'jeton-github');
  await startSync(fakeFetch);

  const state = syncState();
  assert.equal(state.lastError, null);
  assert.equal(state.count, 4);
  assert.ok(state.lastSuccessAt);

  // Le paquet Python n'est pas installable par Hive : il n'apparaît pas.
  const byStars = browseRegistry({ sort: 'popularite' });
  assert.equal(byStars.total, 3);
  assert.deepEqual(
    byStars.items.map((i) => [i.name, i.stars]),
    [
      ['Météo', 1200],
      ['Agenda', 40],
      ['Notes', null],
    ],
  );
  assert.equal(byStars.items[0]!.publisher, 'github.com/alice');
  assert.equal(byStars.items[0]!.install?.transport, 'http');

  const byDownloads = browseRegistry({ sort: 'telechargements' });
  assert.deepEqual(
    byDownloads.items.map((i) => [i.name, i.downloads]),
    [
      ['Notes', 900],
      ['Agenda', 15],
      ['Météo', null],
    ],
  );
  assert.equal(browseRegistry({ sort: 'recents' }).items[0]!.name, 'Météo');
  assert.deepEqual(
    browseRegistry({ kind: 'npm', sort: 'nom' }).items.map((i) => i.name),
    ['Agenda', 'Notes'],
  );
  assert.deepEqual(
    browseRegistry({ q: 'alice' }).items.map((i) => i.name),
    ['Météo'],
  );
  assert.ok(byStars.items.every((i) => i.samePackage === 0));
  const notes = browseRegistry({ q: 'notes' }).items[0]!;
  assert.deepEqual(notes.install, { transport: 'stdio', command: 'npx', args: ['-y', 'notes-mcp@2.0.0'], env: [] });
});
