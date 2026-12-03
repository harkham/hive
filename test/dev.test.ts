// La section Développement sans réseau extérieur : le pont MCP (avec le vrai client MCP, comme Claude Code), et les
// serveurs SSH face à un serveur SSH jetable écrit en JavaScript (ssh2), qui joue un petit shell.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ssh2 from 'ssh2';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-dev-'));

const { default: Fastify } = await import('fastify');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { registerDevApi } = await import('../src/api-dev.ts');
const { definirAdressePont, ouvrirPont } = await import('../src/core/pont-mcp.ts');
const { createServeur, deleteServeur, executer, fichierSudoers, getServeur, listServeurs, testerServeur, updateServeur } = await import('../src/core/serveurs.ts');
const { choisirDeploiement } = await import('../src/core/projets.ts');
const { deployerApres, sectionDeploiement } = await import('../src/core/deploiement.ts');
const { serveurCommande, serveursListe } = await import('../src/tools/serveurs.ts');
const { db } = await import('../src/core/db.ts');
import type { AgentContext, ToolContext } from '../src/core/types.ts';

// ---- Le pont MCP

const app = Fastify();
await registerDevApi(app);
await app.listen({ port: 0, host: '127.0.0.1' });
definirAdressePont(`http://127.0.0.1:${(app.server.address() as AddressInfo).port}`);
after(() => app.close());

/** Une exécution imitée : deux outils déclarés, dont un exécuté par l'API (pas transmissible), et runTools. */
function fauxContexte(appels: unknown[]): AgentContext {
  return {
    run: { id: 7, trigger: 'test', dryRun: false },
    toolDefinitions: () => [
      { name: 'echo', description: 'Renvoie le texte', input_schema: { type: 'object', properties: { texte: { type: 'string' } }, required: ['texte'] } },
      { type: 'web_search_20260209', name: 'web_search' },
    ],
    runTools: async (blocks: Array<{ id: string; name: string; input: { texte: string } }>) =>
      blocks.map((b) => {
        appels.push(b.input);
        return { type: 'tool_result', tool_use_id: b.id, content: `écho : ${b.input.texte}` };
      }),
  } as unknown as AgentContext;
}

async function client(url: string, secret: string) {
  const c = new Client({ name: 'test', version: '1.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { Authorization: `Bearer ${secret}` } } }));
  return c;
}

test('le pont : Claude Code voit les outils de l’agent exécutés par Hive, et les appelle par runTools', async () => {
  const appels: unknown[] = [];
  const pont = ouvrirPont(fauxContexte(appels))!;
  assert.ok(pont);
  const c = await client(pont.url, pont.secret);
  const { tools } = await c.listTools();
  assert.deepEqual(tools.map((t) => t.name), ['echo'], 'web_search est exécuté par l’API : pas sur le pont');
  const result = await c.callTool({ name: 'echo', arguments: { texte: 'salut' } });
  assert.deepEqual(result.content, [{ type: 'text', text: 'écho : salut' }]);
  assert.deepEqual(appels, [{ texte: 'salut' }]);
  const inconnu = await c.callTool({ name: 'web_search', arguments: {} });
  assert.equal(inconnu.isError, true);
  await c.close();
  pont.fermer();
});

test('le pont : sans le bon secret, ou une fois fermé, rien ne passe', async () => {
  const pont = ouvrirPont(fauxContexte([]))!;
  await assert.rejects(client(pont.url, 'mauvais-secret'));
  pont.fermer();
  await assert.rejects(client(pont.url, pont.secret));
  const response = await fetch(pont.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(response.status, 401);
  // Un secret de la bonne longueur en caractères mais pas en octets : 401, pas une erreur du serveur.
  const autre = ouvrirPont(fauxContexte([]))!;
  const accentue = await fetch(autre.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${'é'.repeat(autre.secret.length)}` }, body: '{}' });
  assert.equal(accentue.status, 401);
  autre.fermer();
});

// ---- Les serveurs SSH, face à un serveur jetable

let autorisee: ReturnType<typeof ssh2.utils.parseKey> | null = null;
const recues: string[] = [];
/** L'utilisateur du faux serveur a-t-il sudo sans mot de passe ? */
let sudoSansMotDePasse = false;
const sshd = new ssh2.Server({ hostKeys: [ssh2.utils.generateKeyPairSync('ed25519').private] }, (connexion) => {
  connexion.on('authentication', (auth) => {
    const cle = autorisee && !(autorisee instanceof Error) ? autorisee : null;
    if (auth.method === 'publickey' && cle && auth.key.algo === cle.type && Buffer.compare(auth.key.data, cle.getPublicSSH()) === 0) {
      if (!auth.signature) return auth.accept();
      return cle.verify(auth.blob!, auth.signature, auth.hashAlgo) === true ? auth.accept() : auth.reject();
    }
    auth.reject(['publickey']);
  });
  connexion.on('ready', () => {
    connexion.on('session', (accepter) => {
      accepter().on('exec', (ok, _refus, info) => {
        const flux = ok();
        recues.push(info.command);
        if (info.command.includes('whoami')) flux.write('hive@essai\n up 3 days\n');
        else if (info.command.startsWith('echo ')) flux.write(`${info.command.slice(5)}\n`);
        else if (info.command === 'erreur') {
          flux.stderr.write('boum\n');
          flux.exit(3);
          return flux.end();
        } else if (info.command === 'attente') return; // ne répond jamais
        else if (info.command === 'sudo -n true' && !sudoSansMotDePasse) {
          flux.stderr.write('sudo: a password is required\n');
          flux.exit(1);
          return flux.end();
        }
        else if (info.command === 'bavard') for (let i = 0; i < 200; i++) flux.write(`${String(i).padStart(4, '0')} ${'x'.repeat(995)}\n`);
        flux.exit(0);
        flux.end();
      });
    });
  });
  connexion.on('error', () => undefined);
});
let port = 0;
before(async () => {
  await new Promise<void>((resolve) => sshd.listen(0, '127.0.0.1', () => resolve()));
  port = (sshd.address() as AddressInfo).port;
});
after(() => sshd.close());

function fauxOutil(extra: Partial<ToolContext> = {}): ToolContext {
  return { agentId: 'a', runId: null, dryRun: false, log: () => undefined, ...extra } as ToolContext;
}

test('un serveur : sa clé créée par Hive (la privée au coffre), la clé du serveur retenue, les commandes et leur sortie', async () => {
  const serveur = createServeur({ name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  assert.match(serveur.public_key, /^ssh-ed25519 /);
  assert.ok(!('private_key' in serveur));
  autorisee = ssh2.utils.parseKey(serveur.public_key) as ReturnType<typeof ssh2.utils.parseKey>;

  const essai = await testerServeur(serveur.id);
  assert.deepEqual(essai, { ok: true, message: 'hive@essai\n up 3 days' });
  assert.match(getServeur(serveur.id)!.host_key ?? '', /^SHA256:/);

  assert.deepEqual(await executer(serveur, 'echo bonjour'), { code: 0, stdout: 'bonjour\n', stderr: '', interrompue: false });
  assert.deepEqual(await executer(serveur, 'erreur'), { code: 3, stdout: '', stderr: 'boum\n', interrompue: false });
  assert.equal((await executer(serveur, 'attente', { delaiMs: 300 })).interrompue, true);
  // Une sortie énorme : gardée au fil de l'eau, le début et la fin seulement.
  const bavard = await executer(serveur, 'bavard');
  assert.ok(bavard.stdout.length < 21_000, `${bavard.stdout.length} caractères gardés`);
  assert.match(bavard.stdout, /^0000 x+/);
  assert.match(bavard.stdout, /caractères coupés/);
  assert.match(bavard.stdout, /0199 x+\n$/);
  const arret = new AbortController();
  setTimeout(() => arret.abort(), 100);
  assert.equal((await executer(serveur, 'attente', { signal: arret.signal })).interrompue, true);
});

test('un serveur dont la clé a changé est refusé ; une autre adresse oublie la clé retenue', async () => {
  const serveur = listServeurs().find((s) => s.name === 'essai')!;
  db().prepare('UPDATE dev_servers SET host_key = ? WHERE id = ?').run('SHA256:autre', serveur.id);
  await assert.rejects(executer(serveur, 'echo x'), /a changé/);
  const deplace = updateServeur(serveur.id, { name: 'essai', host: 'localhost', port, username: 'hive', mode: 'auto' });
  assert.equal(deplace.host_key, null);
  updateServeur(serveur.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
});

test('serveur_commande : avec accord, la commande attend ta réponse ; refusée là où personne ne peut répondre', async () => {
  const serveur = listServeurs().find((s) => s.name === 'essai')!;
  updateServeur(serveur.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'accord' });
  const input = { serveur: 'Essai', commande: 'echo accord', raison: 'test', delai_minutes: 1 };
  recues.length = 0;

  const questions: string[] = [];
  const oui = await serveurCommande.run(input, fauxOutil({ askUser: async (q) => (questions.push(q), 'Exécuter') }));
  assert.match(String(oui), /Code de sortie : 0[\s\S]*accord/);
  assert.match(questions[0]!, /Exécuter sur essai \(hive@127\.0\.0\.1\)[\s\S]*echo accord[\s\S]*Pourquoi : test/);

  const non = await serveurCommande.run(input, fauxOutil({ askUser: async () => 'Refuser' }));
  assert.match(String(non), /refusé/);
  const silence = await serveurCommande.run(input, fauxOutil({ askUser: async () => null }));
  assert.match(String(silence), /Pas de réponse/);
  await assert.rejects(Promise.resolve(serveurCommande.run(input, fauxOutil())), /pas possible ici/);
  assert.deepEqual(recues, ['echo accord'], 'seule la commande acceptée a été exécutée');

  // Acceptée dans « À valider » (niveau « avec ton accord » choisi pour l'outil) : elle s'exécute sans redemander.
  assert.match(String(await serveurCommande.run(input, fauxOutil({ approved: true }))), /Code de sortie : 0/);
  // Automatique : directement, même sans personne pour répondre.
  updateServeur(serveur.id, { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  assert.match(String(await serveurCommande.run(input, fauxOutil())), /Code de sortie : 0/);
  await assert.rejects(Promise.resolve(serveurCommande.run({ ...input, serveur: 'inconnu' }, fauxOutil())), /Serveur inconnu/);
});

test('l’accès : limité par défaut ; complet, le test vérifie sudo sans mot de passe, et l’agent le sait', async () => {
  const serveur = listServeurs().find((s) => s.name === 'essai')!;
  const reglages = { name: 'essai', host: '127.0.0.1', port, username: 'hive', mode: 'auto' as const };
  assert.equal(serveur.acces, 'limite', 'limité par défaut');
  // Limité, sans sudo : le test dit comme avant.
  sudoSansMotDePasse = false;
  assert.deepEqual(await testerServeur(serveur.id), { ok: true, message: 'hive@essai\n up 3 days' });
  // Limité, mais l'utilisateur a sudo sans mot de passe : le test le signale.
  sudoSansMotDePasse = true;
  const trompeur = await testerServeur(serveur.id);
  assert.equal(trompeur.ok, true);
  assert.match(trompeur.message, /a sudo sans mot de passe : l’accès n’est pas limité/);
  // Complet : sudo marche, c'est dit ; s'il manque, le test échoue avec la marche à suivre.
  updateServeur(serveur.id, { ...reglages, acces: 'complet' });
  assert.match((await testerServeur(serveur.id)).message, /Accès complet : sudo sans mot de passe, vérifié\.$/);
  sudoSansMotDePasse = false;
  const sansSudo = await testerServeur(serveur.id);
  assert.equal(sansSudo.ok, false);
  assert.match(sansSudo.message, /\/etc\/sudoers\.d\/hive/);
  // Un nom que sudo ignorerait (un point, un tilde final) est remplacé.
  assert.equal(fichierSudoers('jean.dupont~'), '/etc/sudoers.d/jean_dupont_');
  // Une modification qui ne dit rien de l'accès le garde.
  updateServeur(serveur.id, reglages);
  assert.equal(getServeur(serveur.id)!.acces, 'complet');
  assert.match(String(await serveursListe.run({}, fauxOutil())), /- essai : hive@127\.0\.0\.1:\d+ \(commandes directes ; accès complet : sudo -n, sans mot de passe\)/);
  updateServeur(serveur.id, { ...reglages, acces: 'limite' });
  assert.match(String(await serveursListe.run({}, fauxOutil())), /\(commandes directes ; accès limité : pas de sudo\)/);
  // Par la route : l'accès se choisit à la création, et une valeur inconnue est refusée.
  const cree = await app.inject({ method: 'POST', url: '/api/dev/serveurs', payload: { name: 'complet', host: '127.0.0.1', port, username: 'hive', acces: 'complet' } });
  assert.equal(cree.statusCode, 200, cree.body);
  assert.equal(getServeur(cree.json().id)!.acces, 'complet');
  const refus = await app.inject({ method: 'POST', url: '/api/dev/serveurs', payload: { name: 'x', host: 'h', username: 'u', acces: 'root' } });
  assert.ok(refus.statusCode >= 400);
});

test('le déploiement : lancé en SSH seulement quand le travail arrive dans la branche principale ; raté, il le dit sans lever d’erreur', async () => {
  const serveur = createServeur({ name: 'prod', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  autorisee = ssh2.utils.parseKey(serveur.public_key) as ReturnType<typeof ssh2.utils.parseKey>;
  const fusionnee = { etat: 'fusionnee' as const, pr: { number: 4, url: 'https://github.com/h/p/pull/4' } };
  // Rien de réglé : rien à faire.
  assert.equal(await deployerApres('projet-deploye', fusionnee), null);
  assert.throws(() => choisirDeploiement('projet-deploye', { serveur: 9999, commande: 'echo x' }), /Serveur inconnu/);
  choisirDeploiement('projet-deploye', { serveur: serveur.id, commande: ' echo en ligne ' });
  // Une pull request à relire (ou une fusion refusée, une vérification ratée : elles retombent en pull request) : pas de déploiement.
  const avant = recues.length;
  assert.equal(await deployerApres('projet-deploye', { etat: 'pr', pr: fusionnee.pr }), null);
  assert.equal(recues.length, avant, 'aucune commande envoyée');
  // Fusionnée par Hive, ou poussé directement : la commande part, telle que réglée.
  const reussi = (await deployerApres('projet-deploye', fusionnee))!;
  assert.deepEqual({ ...reussi, duree_s: 0 }, { serveur: 'prod', commande: 'echo en ligne', ok: true, code: 0, delai: false, duree_s: 0, sortie: 'en ligne' });
  assert.equal(recues.at(-1), 'echo en ligne');
  assert.match(sectionDeploiement(reussi), /^\*\*Déploiement\*\* sur prod : réussi en \d+ s\.$/);
  choisirDeploiement('projet-deploye', { serveur: serveur.id, commande: 'erreur' });
  const rate = (await deployerApres('projet-deploye', { etat: 'principale' }))!;
  assert.equal(rate.ok, false);
  assert.equal(rate.code, 3);
  assert.match(sectionDeploiement(rate), /raté \(code 3, \d+ s\)\.\n\n```\nboum\n```$/);
  // Un serveur « avec ton accord » : personne ne peut répondre, la commande n'est pas envoyée.
  updateServeur(serveur.id, { name: 'prod', host: '127.0.0.1', port, username: 'hive', mode: 'accord' });
  const envoyees = recues.length;
  const accord = (await deployerApres('projet-deploye', fusionnee))!;
  assert.equal(accord.ok, false);
  assert.match(accord.sortie, /demande ton accord pour chaque commande/);
  assert.equal(recues.length, envoyees);
  // Arrêtée avant : rien n'est envoyé. Arrêtée pendant : la commande est coupée, et c'est dit (ce n'est pas le délai).
  updateServeur(serveur.id, { name: 'prod', host: '127.0.0.1', port, username: 'hive', mode: 'auto' });
  const deja = new AbortController();
  deja.abort();
  const avantArret = recues.length;
  const arretee = (await deployerApres('projet-deploye', fusionnee, deja.signal))!;
  assert.equal(arretee.ok, false);
  assert.match(arretee.sortie, /Exécution arrêtée avant le déploiement/);
  assert.equal(recues.length, avantArret);
  choisirDeploiement('projet-deploye', { serveur: serveur.id, commande: 'attente' });
  const pendant = new AbortController();
  setTimeout(() => pendant.abort(), 300);
  const coupee = (await deployerApres('projet-deploye', fusionnee, pendant.signal))!;
  assert.deepEqual([coupee.ok, coupee.code, coupee.delai, coupee.sortie], [false, null, false, 'Arrêté pendant le déploiement.']);
  // Le serveur supprimé : dit, sans erreur. Une commande vide retire le déploiement.
  deleteServeur(serveur.id);
  const supprime = (await deployerApres('projet-deploye', fusionnee))!;
  assert.equal(supprime.ok, false);
  assert.match(supprime.sortie, /n’existe plus/);
  assert.equal(choisirDeploiement('projet-deploye', null), null);
  assert.equal(await deployerApres('projet-deploye', fusionnee), null);
});
