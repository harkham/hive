// Les serveurs SSH (paquet Serveurs, Outils → Serveurs) face à un serveur SSH jetable écrit en JavaScript (ssh2), qui
// joue un petit shell.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import ssh2 from 'ssh2';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-serveurs-'));

const { default: Fastify } = await import('fastify');
const { registerServeursApi } = await import('../src/api-serveurs.ts');
const { createServeur, executer, fichierSudoers, getServeur, listServeurs, testerServeur, updateServeur } = await import('../src/core/serveurs.ts');
const { serveurCommande, serveursListe } = await import('../src/tools/serveurs.ts');
const { db } = await import('../src/core/db.ts');
const { getSecret } = await import('../src/core/vault.ts');
import type { ToolContext } from '../src/core/types.ts';

const app = Fastify();
await registerServeursApi(app);
after(() => app.close());

test('la base : les tables de la section Développement (retirée) sont parties, celle des serveurs reste', () => {
  const tables = (db().prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'dev_%'").all() as Array<{ name: string }>).map((t) => t.name);
  assert.deepEqual(tables, ['dev_servers']);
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
  const cree = await app.inject({ method: 'POST', url: '/api/serveurs', payload: { name: 'complet', host: '127.0.0.1', port, username: 'hive', acces: 'complet' } });
  assert.equal(cree.statusCode, 200, cree.body);
  assert.equal(getServeur(cree.json().id)!.acces, 'complet');
  const refus = await app.inject({ method: 'POST', url: '/api/serveurs', payload: { name: 'x', host: 'h', username: 'u', acces: 'root' } });
  assert.ok(refus.statusCode >= 400);
});

test('les routes d’Outils → Serveurs : la liste, la modification, la suppression avec sa clé', async () => {
  const noms = async () => ((await app.inject({ method: 'GET', url: '/api/serveurs' })).json() as { serveurs: Array<{ name: string }> }).serveurs.map((s) => s.name);
  const cree = await app.inject({ method: 'POST', url: '/api/serveurs', payload: { name: 'jetable', host: '127.0.0.1', port, username: 'hive' } });
  const { id } = cree.json() as { id: number };
  assert.ok((await noms()).includes('jetable'));
  const modifie = await app.inject({ method: 'PUT', url: `/api/serveurs/${id}`, payload: { name: 'jetable', host: '127.0.0.1', port, username: 'hive', mode: 'auto' } });
  assert.equal(modifie.statusCode, 200, modifie.body);
  assert.equal(getServeur(id)!.mode, 'auto');
  const supprime = await app.inject({ method: 'DELETE', url: `/api/serveurs/${id}` });
  assert.equal(supprime.statusCode, 200, supprime.body);
  assert.ok(!(await noms()).includes('jetable'));
  assert.equal(getSecret(`serveur.${id}.cle`), undefined, 'la clé privée a quitté le coffre');
  assert.equal((await app.inject({ method: 'DELETE', url: `/api/serveurs/${id}` })).statusCode, 404);
});
