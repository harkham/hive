// L'envoi de mails (paquet Mail) et l'attente de tes décisions dans un scénario, avec un faux serveur SMTP et un faux
// Claude : aucun appel réseau.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { before, test } from 'node:test';
import type { BetaMessage, ClaudeParams } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-mail-'));
globalThis.fetch = (async () => {
  throw new Error('aucun appel réseau dans ce test');
}) as typeof fetch;

const { default: Fastify } = await import('fastify');
const { loadAgents, createAgent } = await import('../src/core/registry.ts');
const { registerMailApi } = await import('../src/api-mail.ts');
const { setMailSender } = await import('../src/core/mail.ts');
const { getSecret } = await import('../src/core/vault.ts');
const { setAgentToolSettings, listSources } = await import('../src/core/toolsources.ts');
const { startRun, acceptApproval, rejectApproval } = await import('../src/core/runner.ts');
const { listApprovals } = await import('../src/core/approvals.ts');
const { createScenario, setApprovalWait, startScenario, stepRuns, cancelScenarioRun } = await import('../src/core/scenarios.ts');

type Sent = Parameters<Parameters<typeof setMailSender>[0]>;
const outbox: Array<{ account: Sent[0]; password: string; message: Sent[2] }> = [];
let failWith: unknown = null;
setMailSender(async (account, password, message) => {
  if (failWith) throw failWith;
  outbox.push({ account, password, message });
  return { messageId: `<${outbox.length}@test>` };
});

const message = (stop: BetaMessage['stop_reason'], content: unknown[]) =>
  ({ id: 'm', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content, stop_reason: stop, stop_details: null, usage: { input_tokens: 10, output_tokens: 5 } }) as unknown as BetaMessage;
const reply = (text: string) => message('end_turn', [{ type: 'text', text }]);
/** Claude envoie un mail (outil mail_envoyer), puis répond. */
const mailing = (input: Record<string, unknown>) => async (params: ClaudeParams) =>
  params.messages.length === 1 ? message('tool_use', [{ type: 'tool_use', id: 't1', name: 'mail_envoyer', input }]) : reply('Fait.');
const firstText = (params: ClaudeParams) => {
  const content = params.messages[0]!.content ?? '';
  return typeof content === 'string' ? content : content.map((b) => ('text' in b ? b.text : '')).join('');
};
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
const until = async (condition: () => boolean) => {
  for (let i = 0; i < 200 && !condition(); i++) await tick();
};

const app = Fastify();
app.setErrorHandler((error: Error & { statusCode?: number }, _req, reply) => reply.status(error.statusCode ?? 500).send({ error: error.message }));
await registerMailApi(app);
const account = {
  label: 'Perso',
  fromAddress: 'moi@exemple.fr',
  fromName: 'Moi',
  host: 'smtp.exemple.fr',
  port: 465,
  security: 'ssl',
  username: 'moi@exemple.fr',
  password: 'mot-de-passe-application',
  dailyLimit: 3,
};

before(async () => {
  // Courrier est livré avec Hive : il arrive au premier démarrage.
  await loadAgents();
  await createAgent({ id: 'offres', name: 'Offres', description: 'Offres.', harness: 'modele', instructions: 'x' });
});

const pdf = Buffer.from('%PDF-1.4 faux pdf');
/** Le CV déposé au lancement (formulaire de Courrier) : un fichier de l'exécution. */
const cv = [{ name: 'CV.pdf', mediaType: 'application/pdf', data: pdf }];

test('un compte : le mot de passe va au coffre et n’en ressort jamais ; modifier sans mot de passe le garde', async () => {
  const created = (await app.inject({ method: 'POST', url: '/api/mail/comptes', payload: account })).json();
  assert.equal(created.accounts.length, 1);
  const [saved] = created.accounts;
  assert.equal(saved.hasPassword, true);
  assert.ok(!JSON.stringify(created).includes('mot-de-passe-application'), 'le mot de passe n’est jamais renvoyé');
  assert.equal(getSecret(`mail.${saved.id}.password`), 'mot-de-passe-application');
  const { password: _p, ...withoutPassword } = account;
  await app.inject({ method: 'PUT', url: `/api/mail/comptes/${saved.id}`, payload: { ...withoutPassword, label: 'Perso' } });
  assert.equal(getSecret(`mail.${saved.id}.password`), 'mot-de-passe-application');
  // « Envoyer un test » : à l'adresse du compte par défaut.
  const tested = (await app.inject({ method: 'POST', url: `/api/mail/comptes/${saved.id}/test`, payload: {} })).json();
  assert.deepEqual(tested, { ok: true, message: 'Mail de test envoyé à moi@exemple.fr.' });
  assert.deepEqual(outbox.at(-1)!.message.to, ['moi@exemple.fr']);
  assert.equal(outbox.at(-1)!.message.from, '"Moi" <moi@exemple.fr>');
  assert.equal(outbox.at(-1)!.password, 'mot-de-passe-application');
});

test('l’outil n’est jamais en « lecture », et demande ton accord par défaut', () => {
  const mail = listSources().find((s) => s.id === 'mail')!;
  const tool = mail.tools.find((t) => t.name === 'mail_envoyer')!;
  assert.deepEqual([tool.defaultAccess, tool.choices], ['validation', ['ecriture', 'validation']]);
  assert.deepEqual([mail.ready, mail.message], [true, '1 compte']);
});

test('envoi direct avec des pièces jointes : un fichier déposé au lancement, un du dossier partagé, un écrit par l’agent', async () => {
  const { config } = await import('../src/config.ts');
  fs.mkdirSync(path.join(config.dataDir, 'fichiers', 'docs'), { recursive: true });
  fs.writeFileSync(path.join(config.dataDir, 'fichiers', 'docs', 'diplome.pdf'), '%PDF-1.4 diplome');
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  const before = outbox.length;
  const run = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    files: cv,
    claudeCall: mailing({
      a: ['rh@entreprise.fr'],
      objet: 'Candidature',
      texte: 'Bonjour,\n\nVoici ma candidature.',
      pieces_jointes: [{ fichier: 'CV.pdf' }, { fichier: 'docs/diplome.pdf' }, { nom: 'offres.csv', contenu: 'titre;ville\nDev;Rennes' }],
    }),
  }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(outbox.length, before + 1);
  const { message: sent } = outbox.at(-1)!;
  assert.deepEqual([sent.to, sent.subject, sent.text], [['rh@entreprise.fr'], 'Candidature', 'Bonjour,\n\nVoici ma candidature.']);
  assert.deepEqual(
    sent.attachments.map((a) => [a.filename, a.contentType, a.content.toString('utf8')]),
    [
      ['CV.pdf', 'application/pdf', '%PDF-1.4 faux pdf'],
      ['diplome.pdf', 'application/pdf', '%PDF-1.4 diplome'],
      ['offres.csv', 'text/csv; charset=utf-8', 'titre;ville\nDev;Rennes'],
    ],
  );
  const listed = (await app.inject({ url: '/api/mail' })).json();
  assert.deepEqual([listed.recent[0].to, listed.recent[0].attachments], [['rh@entreprise.fr'], ['CV.pdf', 'diplome.pdf', 'offres.csv']]);
  // L'exécution finie, ses fichiers sont effacés (le nom reste, pour l'historique).
  const { filesOfRuns, runFileData } = await import('../src/core/run-files.ts');
  const [file] = filesOfRuns([run.id]);
  assert.deepEqual([file!.name, file!.origin, Boolean(file!.purged_at), runFileData(file!.id)], ['CV.pdf', 'depose', true, null]);
  assert.equal(listed.accounts[0].sentLastDay, 1);
});

test('erreurs claires : fichier inconnu, chemin hors du dossier partagé, mot de passe refusé, limite par jour atteinte', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  const tryRun = async (input: Record<string, unknown>) => {
    let result = '';
    await startRun('courrier', {
      trigger: 'manuel',
      task: 'Envoie',
      files: cv,
      claudeCall: async (params) => {
        if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
        return mailing(input)(params);
      },
    }).done;
    return result;
  };
  assert.match(
    await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't', pieces_jointes: [{ fichier: 'lettre.pdf' }] }),
    /Fichier inconnu : lettre.pdf\. Fichiers disponibles : CV.pdf\. Ni dans l’exécution, ni dans le dossier partagé de Hive\./,
  );
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't', pieces_jointes: [{ fichier: '../hive.db' }] }), /Fichier inconnu : \.\.\/hive\.db/);
  assert.equal(outbox.filter((m) => m.message.attachments.some((a) => a.filename === 'hive.db')).length, 0);
  failWith = Object.assign(new Error('Invalid login'), { code: 'EAUTH', responseCode: 535 });
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' }), /refuse l’identifiant ou le mot de passe de « Perso »\. Pour Gmail, il faut un mot de passe d’application/);
  failWith = null;
  // La limite du compte est de 3 par 24 heures : un déjà parti, deux de plus passent, le suivant est refusé.
  await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' });
  await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' });
  assert.match(await tryRun({ a: ['x@y.fr'], objet: 'o', texte: 't' }), /Limite atteinte pour « Perso » : 3 mails en 24 heures/);
});

test('le vrai nodemailer (sans réseau) : en-têtes, copie cachée, réponse et pièces jointes dans le message', async () => {
  const { createTransport } = await import('nodemailer');
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  let mime = '';
  let envelope: { from: string; to: string[] } | undefined;
  setMailSender(async (_account, _password, message) => {
    const info = await createTransport({ streamTransport: true, buffer: true }).sendMail(message);
    mime = (info.message as Buffer).toString('utf8');
    envelope = info.envelope as typeof envelope;
    return { messageId: info.messageId ?? null };
  });
  const { sendMail } = await import('../src/core/mail.ts');
  await sendMail(
    {
      to: ['rh@entreprise.fr'],
      cc: ['copie@entreprise.fr'],
      bcc: ['cache@exemple.fr'],
      replyTo: 'reponse@exemple.fr',
      subject: 'Candidature développeur',
      text: 'Bonjour,\n\nCi-joint mon CV.',
      attachments: [{ fichier: 'docs/diplome.pdf' }, { nom: 'notes.md', contenu: '# Notes' }],
    },
    null,
  );
  setMailSender(async (account, password, message) => {
    if (failWith) throw failWith;
    outbox.push({ account, password, message });
    return { messageId: `<${outbox.length}@test>` };
  });
  assert.match(mime, /^From: Moi <moi@exemple\.fr>/m);
  assert.match(mime, /^To: rh@entreprise\.fr/m);
  assert.match(mime, /^Cc: copie@entreprise\.fr/m);
  assert.match(mime, /^Reply-To: reponse@exemple\.fr/m);
  // La copie cachée reçoit le mail (enveloppe). Son en-tête « Bcc » reste ici parce que le transport de test le garde
  // exprès (keepBcc) ; le transport SMTP, lui, ne le met pas dans le message envoyé.
  assert.deepEqual(envelope!.to.sort(), ['cache@exemple.fr', 'copie@entreprise.fr', 'rh@entreprise.fr']);
  assert.match(mime, /Content-Type: application\/pdf; name=diplome\.pdf[^]*Content-Disposition: attachment; filename=diplome\.pdf/);
  assert.match(mime, new RegExp(Buffer.from('%PDF-1.4 diplome').toString('base64')));
  assert.match(mime, /Content-Type: text\/markdown; charset=utf-8; name=notes\.md/);
});

test('un fichier ou un compte inconnu revient à l’agent avant toute demande d’accord', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = listApprovals('en_attente').length;
  let result = '';
  await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    claudeCall: async (params) => {
      if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
      return mailing({ a: ['x@y.fr'], objet: 'o', texte: 't', compte: 'Pro', pieces_jointes: [{ fichier: 'CV.pdf' }] })(params);
    },
  }).done;
  assert.match(result, /Compte mail inconnu : Pro\. Comptes : Perso \(moi@exemple\.fr\)/);
  assert.equal(listApprovals('en_attente').length, before, 'aucune demande créée');
});

test('avec ton accord : rien ne part avant que tu acceptes, la pièce jointe attend ta décision ; en simulation, rien du tout', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = outbox.length;
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', dryRun: true, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Essai', texte: 't' }) }).done;
  assert.equal(listApprovals('en_attente').length, 0, 'en simulation : pas de demande');
  const run = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    files: cv,
    claudeCall: mailing({ a: ['x@y.fr'], objet: 'Bonjour', texte: 't', pieces_jointes: [{ fichier: 'CV.pdf' }] }),
  }).done;
  assert.equal(outbox.length, before, 'rien n’est parti');
  const [approval] = listApprovals('en_attente');
  assert.equal(approval!.summary, 'Mail de Perso (moi@exemple.fr) à x@y.fr : « Bonjour », avec CV.pdf');
  // L'exécution est finie, mais sa pièce jointe est gardée tant que la demande attend.
  const { filesOfRuns } = await import('../src/core/run-files.ts');
  assert.equal(filesOfRuns([run.id])[0]!.purged_at, null);
  await acceptApproval(approval!.id);
  assert.equal(outbox.length, before + 1);
  assert.equal(outbox.at(-1)!.message.subject, 'Bonjour');
  assert.equal(outbox.at(-1)!.message.attachments[0]!.content.toString(), '%PDF-1.4 faux pdf');
  assert.ok(filesOfRuns([run.id])[0]!.purged_at, 'effacée une fois décidée');
});

test('scénario : « attendre mes décisions » attend ton accord, puis la suite connaît ta décision', async () => {
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const s = createScenario({
    name: 'Envoi',
    goal: 'Envoyer et en rendre compte.',
    steps: [
      { id: 'e1', agent: 'courrier', task: 'Envoie', waitApprovals: true },
      { id: 'e2', agent: 'offres', task: 'Rends compte' },
    ],
    links: [{ from: 'e1', to: 'e2', when: 'termine' }],
    maxCost: null,
    enabled: false,
    schedule: null,
  });
  const seen: ClaudeParams[] = [];
  const claude = async (params: ClaudeParams) => {
    seen.push(params);
    if (firstText(params).startsWith('Envoie')) return mailing({ a: ['rh@entreprise.fr'], objet: 'Candidature', texte: 't' })(params);
    return reply('Compte rendu.');
  };
  const { scenarioRunId, done } = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  await tick();
  assert.equal(stepRuns(scenarioRunId).length, 1, 'la suite attend ta décision');
  const before = outbox.length;
  await acceptApproval(listApprovals('en_attente')[0]!.id);
  const run = await done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.equal(outbox.length, before + 1);
  assert.match(firstText(seen.at(-1)!), /Décisions de l’utilisateur sur ses actions :\n- Mail de Perso \(moi@exemple\.fr\) à rh@entreprise\.fr : « Candidature » : acceptée/);

  // Refusée : le scénario continue, et la suite le sait. Arrêté pendant l'attente : il s'arrête.
  const refused = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  rejectApproval(listApprovals('en_attente')[0]!.id);
  assert.equal((await refused.done).status, 'termine');
  assert.match(firstText(seen.at(-1)!), /« Candidature » : refusée/);

  const stopped = startScenario(s.id, { trigger: 'manuel', claudeCall: claude });
  await until(() => listApprovals('en_attente').length === 1);
  cancelScenarioRun(stopped.scenarioRunId);
  assert.equal((await stopped.done).status, 'annule');
  rejectApproval(listApprovals('en_attente')[0]!.id);

  // Pas de décision à temps : l'étape échoue, l'action reste dans « À valider ».
  setApprovalWait(60);
  const late = await startScenario(s.id, { trigger: 'manuel', claudeCall: claude }).done;
  setApprovalWait(12 * 3600_000);
  assert.deepEqual([late.status, late.error], ['erreur', 'L’étape 1 (Courrier) : Pas de décision à temps : 1 action(s) toujours dans « À valider ».']);
  assert.equal(listApprovals('en_attente').length, 1);
});

test('au lancement : la validation choisie remplace celle de l’agent ; le formulaire fixe ce qui peut partir', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const before = outbox.length;
  const pending = listApprovals('en_attente').length;
  // « Envoyer directement » pour ce lancement : l'agent est réglé « avec ton accord », le mail part quand même.
  const direct = await startRun('courrier', {
    trigger: 'manuel',
    task: 'Envoie',
    accessOverrides: { mail_envoyer: 'ecriture' },
    claudeCall: mailing({ a: ['x@y.fr'], objet: 'Direct', texte: 't' }),
  }).done;
  assert.equal(direct.status, 'termine', direct.error ?? '');
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending]);
  // L'inverse : réglé « directement », « valider avant envoi » au lancement demande ton accord.
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'ecriture' }]);
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', accessOverrides: { mail_envoyer: 'validation' }, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Accord', texte: 't' }) }).done;
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending + 1]);
  rejectApproval(listApprovals('en_attente').at(-1)!.id);
  // Jamais « lecture » : un niveau impossible pour l'outil est ignoré.
  await startRun('courrier', { trigger: 'manuel', task: 'Envoie', accessOverrides: { mail_envoyer: 'lecture' }, claudeCall: mailing({ a: ['x@y.fr'], objet: 'Lecture', texte: 't' }) }).done;
  assert.equal(outbox.at(-1)!.message.subject, 'Lecture', 'le réglage de l’agent (directement) s’applique');

  // Le formulaire : destinataires (tous, et eux seuls), compte, objet, et en texte exact le texte. Tout écart revient à l'agent.
  const lock = { account: 'Perso', to: ['rh@entreprise.fr', 'direction@entreprise.fr'], cc: ['moi@exemple.fr'], subject: 'Candidature', text: 'Bonjour,\nCi-joint.' };
  const tryLocked = async (input: Record<string, unknown>) => {
    let result = '';
    await startRun('courrier', {
      trigger: 'manuel',
      task: 'Envoie',
      mailLock: lock,
      claudeCall: async (params) => {
        if (params.messages.length > 1) result = JSON.stringify(params.messages.at(-1)!.content);
        return mailing(input)(params);
      },
    }).done;
    return result;
  };
  const ok = { a: ['RH@entreprise.fr', 'direction@entreprise.fr'], cc: ['moi@exemple.fr'], objet: 'Candidature', texte: 'Bonjour,\nCi-joint.', compte: 'perso' };
  const recipients = /Hors du formulaire : les destinataires doivent être exactement ceux donnés\. À : rh@entreprise\.fr, direction@entreprise\.fr ; Copie : moi@exemple\.fr\./;
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr', 'espion@ailleurs.fr'] }), recipients);
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr'] }), recipients, 'un seul des deux');
  assert.match(await tryLocked({ ...ok, a: ['rh@entreprise.fr'], cci: ['direction@entreprise.fr'] }), recipients, 'déplacé en copie cachée');
  assert.match(await tryLocked({ ...ok, cc: [] }), recipients, 'la copie oubliée');
  assert.match(await tryLocked({ ...ok, cci: ['espion@ailleurs.fr'] }), /pas de copie cachée/);
  assert.match(await tryLocked({ ...ok, repondre_a: 'espion@ailleurs.fr' }), /pas d’adresse de réponse/);
  assert.match(await tryLocked({ ...ok, compte: undefined }), /doit partir du compte « Perso »/);
  assert.match(await tryLocked({ ...ok, objet: 'Autre' }), /l’objet doit être exactement « Candidature »/);
  assert.match(
    await tryLocked({ ...ok, texte: 'Bonjour,\nVoici mon CV.' }),
    /le texte doit être exactement celui donné, sans rien changer \(à partir de .*Voici mon CV.*, il fallait .*Ci-joint/,
  );
  const count = outbox.length;
  // Les espaces (insécables comprises) et les fins de ligne ne comptent pas.
  await tryLocked({ ...ok, texte: 'Bonjour, \r\nCi-joint.\u00a0' });
  assert.equal(outbox.length, count + 1);
  assert.deepEqual([outbox.at(-1)!.message.to, outbox.at(-1)!.message.cc], [['RH@entreprise.fr', 'direction@entreprise.fr'], ['moi@exemple.fr']]);
});

test('scénario : la validation choisie pour une étape remplace celle de l’agent', async () => {
  const { db } = await import('../src/core/db.ts');
  db().prepare('DELETE FROM mail_sent').run();
  setAgentToolSettings('courrier', [{ key: 'pack:mail:mail_envoyer', access: 'validation' }]);
  const s = createScenario({
    name: 'Direct',
    goal: 'Envoyer sans attendre.',
    steps: [{ id: 'e1', agent: 'courrier', task: 'Envoie', mailValidation: 'direct' }],
    links: [],
    maxCost: null,
    enabled: false,
    schedule: null,
  });
  assert.equal(s.steps[0]!.mailValidation, 'direct', 'gardée à l’enregistrement');
  const before = outbox.length;
  const pending = listApprovals('en_attente').length;
  const run = await startScenario(s.id, { trigger: 'manuel', claudeCall: mailing({ a: ['x@y.fr'], objet: 'Étape directe', texte: 't' }) }).done;
  assert.equal(run.status, 'termine', run.error ?? '');
  assert.deepEqual([outbox.length, listApprovals('en_attente').length], [before + 1, pending]);
});
