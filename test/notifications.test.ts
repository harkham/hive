// Teste les notifications avec un faux service de push (rien ne part) et un faux Claude.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, beforeEach, test } from 'node:test';
import { createECDH, randomBytes } from 'node:crypto';
import webpush from 'web-push';
import type { BetaMessage } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-push-'));

const { loadAgents } = await import('../src/core/registry.ts');
const { startRun } = await import('../src/core/runner.ts');
const { createConversation } = await import('../src/core/conversations.ts');
const { createNote } = await import('../src/core/notes.ts');
const { countUnreadNotifications, listDevices, listNotifications, markNotificationsRead, pushPublicKey, saveDevice, sendPush, setPushSender } =
  await import('../src/core/push.ts');
const { markConversationViewed, startNotifications } = await import('../src/core/notifications.ts');
const { notifier } = await import('../src/tools/notifier.ts');
const { setAgentToolSettings } = await import('../src/core/toolsources.ts');

type Sent = { endpoint: string; message: { title: string; body: string; url: string; tag?: string }; urgency?: string };
let sent: Sent[] = [];
let failWith: number | undefined;
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

const reply = (stop_reason: string, content: unknown[]) =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-opus-5-5',
    content,
    stop_reason,
    stop_details: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }) as unknown as BetaMessage;
const scripted = (script: BetaMessage[]) => async () => script.shift()!;

before(async () => {
  await loadAgents();
  startNotifications();
  setPushSender(async (subscription, payload, options) => {
    if (failWith) throw Object.assign(new Error('Gone'), { statusCode: failWith });
    sent.push({ endpoint: subscription.endpoint, message: JSON.parse(payload), urgency: options.urgency });
  });
  saveDevice({ endpoint: 'https://push.example/telephone', keys: { p256dh: 'p', auth: 'a' }, label: 'Android', topics: ['validation', 'chat'] });
  saveDevice({ endpoint: 'https://push.example/tablette', keys: { p256dh: 'p', auth: 'a' }, label: 'Tablette', topics: ['agent'] });
});

beforeEach(() => {
  sent = [];
  failWith = undefined;
});

test('les clés VAPID sont créées une fois et gardées dans le coffre', () => {
  const key = pushPublicKey();
  assert.match(key, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(pushPublicKey(), key);
});

test('une action mise « À valider » prévient les appareils abonnés à ce sujet, et eux seuls', async () => {
  setAgentToolSettings('carnet', [{ key: 'harnais:carnet_supprimer', access: 'validation' }]); // choisi, plus par défaut
  const note = createNote({ scope: 'global', title: 'Vieille note', content: 'x', author: 'moi' });
  const run = await startRun('carnet', {
    trigger: 'test',
    task: 'Range',
    claudeCall: scripted([
      reply('tool_use', [{ type: 'tool_use', id: 't1', name: 'carnet_supprimer', input: { id: note.id, raison: 'obsolète' } }]),
      reply('end_turn', [{ type: 'text', text: 'Une suppression attend.' }]),
    ]),
  }).done;
  assert.equal(run.status, 'termine');
  await flush();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.endpoint, 'https://push.example/telephone');
  assert.deepEqual(sent[0]!.message, {
    title: 'Carnet attend ta décision',
    body: `Supprimer la note n°${note.id} « Vieille note » : obsolète`,
    url: '#/validations',
    tag: 'validations',
  });
  assert.equal(sent[0]!.urgency, 'high');
});

test('une réponse de Hive est notifiée seulement si la conversation n’est pas à l’écran', async () => {
  const conversation = createConversation('hive', 'Bonjour');
  const ask = (task: string) =>
    startRun('hive', {
      trigger: 'chat',
      task,
      conversationId: conversation.id,
      claudeCall: scripted([reply('end_turn', [{ type: 'text', text: 'Voici **la réponse**, avec un [lien](https://exemple.fr).' }])]),
    }).done;

  await ask('Bonjour');
  await flush();
  assert.deepEqual(sent[0]?.message, {
    title: 'Hive a répondu',
    body: 'Voici la réponse, avec un lien.',
    url: `#/chat/${conversation.id}`,
    tag: `chat-${conversation.id}`,
  });

  sent = [];
  markConversationViewed(conversation.id);
  await ask('Encore');
  await flush();
  assert.equal(sent.length, 0);
});

test('l’outil notifier prévient les appareils qui acceptent les messages des agents', async () => {
  const text = await notifier.run(
    { titre: 'Budget', message: '3 dépenses sans catégorie.' },
    { agentId: 'carnet', runId: 42, dryRun: false } as Parameters<typeof notifier.run>[1],
  );
  await flush();
  assert.equal(text, 'Notification envoyée (1 appareil).');
  assert.equal(sent[0]!.endpoint, 'https://push.example/tablette');
  assert.equal(sent[0]!.message.title, 'Carnet : Budget');
  assert.equal(sent[0]!.message.url, '#/runs/42');
  assert.equal(sent[0]!.urgency, 'high'); // en priorité normale, Android peut la retenir tant que le téléphone dort
});

test('un abonnement expiré (410) est oublié', async () => {
  failWith = 410;
  await notifier.run({ titre: 'x', message: 'y' }, { agentId: 'carnet', runId: 1, dryRun: false } as Parameters<typeof notifier.run>[1]);
  assert.deepEqual(
    listDevices().map((d) => d.label),
    ['Android'],
  );
});

test('chaque notification est gardée dans Hive, avec le nombre d’appareils, même sans appareil abonné ; pas le test d’un appareil', async () => {
  const message = (title: string) => ({ title, body: 'corps', url: '#/historique' });
  await sendPush('validation', message('Acceptée'));
  await sendPush('erreur', message('Personne')); // aucun appareil abonné aux erreurs
  failWith = 500;
  await sendPush('chat', message('Refusée'));
  failWith = undefined;
  await sendPush(null, message('Essai'), listDevices()[0]!.id);

  const [refusee, personne, acceptee] = listNotifications();
  assert.deepEqual(
    [acceptee, personne, refusee].map((n) => [n!.topic, n!.title, n!.url, n!.sent, n!.failed, n!.read_at]),
    [
      ['validation', 'Acceptée', '#/historique', 1, 0, null],
      ['erreur', 'Personne', '#/historique', 0, 0, null],
      ['chat', 'Refusée', '#/historique', 0, 1, null],
    ],
  );
  assert.ok(!listNotifications().some((n) => n.title === 'Essai'));
  assert.deepEqual(listDevices().map((d) => d.label), ['Android']); // une erreur 500 n'oublie pas l'appareil

  // Lues jusqu'à la dernière affichée : celle arrivée après reste à voir.
  markNotificationsRead(personne!.id);
  assert.equal(countUnreadNotifications(), 1);
  assert.ok(listNotifications().find((n) => n.id === personne!.id)!.read_at);

  // Seulement les 200 dernières.
  for (let i = 0; i < 200; i++) await sendPush('erreur', message(`n°${i}`));
  const kept = listNotifications();
  assert.equal(kept.length, 200);
  assert.equal(kept.at(-1)!.title, 'n°0');
});

test('le vrai chiffrement de web-push fonctionne ici (requête préparée, pas envoyée)', () => {
  // Les clés qu'un navigateur fournirait dans son abonnement.
  const browser = createECDH('prime256v1');
  browser.generateKeys();
  const subscription = {
    endpoint: 'https://fcm.googleapis.com/fcm/send/exemple',
    keys: { p256dh: browser.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') },
  };
  const keys = webpush.generateVAPIDKeys();
  const request = webpush.generateRequestDetails(subscription, JSON.stringify({ title: 'Test' }), {
    vapidDetails: { subject: 'mailto:notifications@hive.invalid', publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: 60,
  });
  assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
  assert.match(String(request.headers.Authorization), /^vapid t=.+, k=/);
  assert.ok(Buffer.isBuffer(request.body) && request.body.length > 0);
});
