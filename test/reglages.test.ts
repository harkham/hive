// Clé API saisie dans l'interface : testée avant d'être gardée, chiffrée, prioritaire sur l'environnement.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-reglages-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');
delete process.env.ANTHROPIC_API_KEY;

const { apiKeyStatus, saveApiKey, deleteApiKey, anthropicClient, API_KEY_SECRET } = await import('../src/core/anthropic.ts');
const { getSecret, listSecrets } = await import('../src/core/vault.ts');

test('sans clé : statut « aucune » et message clair', () => {
  assert.equal(apiKeyStatus().source, 'aucune');
  assert.throws(() => anthropicClient(), /Aucune clé API Claude/);
});

test('une clé refusée par le test n’est pas enregistrée', async () => {
  await assert.rejects(
    saveApiKey('sk-ant-mauvaise', async () => {
      throw new Error('Clé refusée par l’API Claude.');
    }),
    /Clé refusée/,
  );
  assert.equal(getSecret(API_KEY_SECRET), undefined);
  await assert.rejects(saveApiKey('pas-une-cle', async () => undefined), /sk-ant-/);
});

test('clé de l’interface : chiffrée, prioritaire sur l’environnement, retirable', async () => {
  process.env.ANTHROPIC_API_KEY = 'sk-ant-environnement';
  assert.equal(apiKeyStatus().source, 'environnement');

  const status = await saveApiKey('  sk-ant-interface  ', async (key) => assert.equal(key, 'sk-ant-interface'));
  assert.equal(status.source, 'interface');
  assert.equal(getSecret(API_KEY_SECRET), 'sk-ant-interface');
  assert.deepEqual(
    listSecrets().map((s) => s.name),
    [API_KEY_SECRET],
  );
  assert.equal(anthropicClient().apiKey, 'sk-ant-interface');

  assert.equal(deleteApiKey().source, 'environnement');
  assert.equal(anthropicClient().apiKey, 'sk-ant-environnement');
  delete process.env.ANTHROPIC_API_KEY;
});
