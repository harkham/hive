// Le paquet France Travail (API Offres d'emploi v2) avec une fausse API : aucun appel réseau.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import type { ToolContext } from '../src/core/types.ts';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-ft-'));
process.env.HIVE_VAULT_KEY = crypto.randomBytes(32).toString('base64');

const { saveFranceTravailClient, forgetFranceTravailClient, testFranceTravail, offresChercher, offreDetail } = await import('../src/tools/france-travail.ts');
const { listSources } = await import('../src/core/toolsources.ts');

const ctx = {} as ToolContext;
const ID = 'PAR_hive_0123456789abcdef';
const SECRET = 'cle-secrete-tres-confidentielle';
const OFFRE = {
  id: '048KLTP',
  intitule: 'Développeur TypeScript (H/F)',
  description: 'Une équipe produit cherche un développeur.',
  dateCreation: '2026-11-28T08:15:42Z',
  dateActualisation: '2026-11-30T08:15:42Z',
  lieuTravail: { libelle: '44 - NANTES', commune: '44109' },
  entreprise: { nom: 'Atelier Logiciel', description: 'Éditeur nantais', url: 'https://atelier.example' },
  typeContrat: 'CDI',
  typeContratLibelle: 'Contrat à durée indéterminée',
  experienceLibelle: '2 ans',
  salaire: { libelle: 'Annuel de 45000.00 Euros', complement1: 'Télétravail partiel' },
  dureeTravailLibelleConverti: 'Temps plein',
  competences: [{ libelle: 'Concevoir une application web' }],
  contact: { nom: 'Etienne Dupont', telephone: '06 12 34 56 78', courriel: 'recrutement@atelier.example', urlPostulation: 'https://atelier.example/carrieres' },
  agence: { telephone: '02 00 00 00 00' },
};

const tokenCalls: Array<{ url: string; body: URLSearchParams; contentType: string | null }> = [];
const apiCalls: Array<{ url: URL; authorization: string | null }> = [];
let next401 = false;
let searchStatus = 206;
let tokenCount = 0;
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers = new Headers(init?.headers);
  if (url.hostname === 'authentification-partenaire.francetravail.io') {
    const body = new URLSearchParams(String(init?.body));
    tokenCalls.push({ url: url.href, body, contentType: headers.get('content-type') });
    if (body.get('client_secret') !== SECRET) return json({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401);
    tokenCount++;
    return json({ scope: 'api_offresdemploiv2 o2dsoffre', expires_in: 1499, token_type: 'Bearer', access_token: `jeton-${tokenCount}` });
  }
  if (url.hostname === 'api.francetravail.io') {
    apiCalls.push({ url, authorization: headers.get('authorization') });
    if (next401) {
      next401 = false;
      return json({ message: 'Token expiré' }, 401);
    }
    const route = url.pathname.replace('/partenaire/offresdemploi/v2', '');
    if (route === '/referentiel/communes') {
      return json([
        { code: '44109', libelle: 'NANTES', codePostal: '44000', codeDepartement: '44' },
        { code: '97411', libelle: 'ST DENIS', codePostal: '97400', codeDepartement: '974' },
        { code: '93066', libelle: 'ST DENIS', codePostal: '93200', codeDepartement: '93' },
        { code: '75101', libelle: 'PARIS 01', codePostal: '75001', codeDepartement: '75' },
        { code: '75102', libelle: 'PARIS 02', codePostal: '75002', codeDepartement: '75' },
      ]);
    }
    if (route === '/offres/search') {
      if (searchStatus === 204) return new Response(null, { status: 204 });
      return json({ resultats: [OFFRE] }, searchStatus, { 'content-range': 'offres 0-0/347' });
    }
    if (route === '/offres/048KLTP') return json(OFFRE);
    return json({ message: 'Offre introuvable' }, 404);
  }
  return new Response('introuvable', { status: 404 });
}) as typeof fetch;

after(() => {
  globalThis.fetch = realFetch;
});

test('sans application enregistrée : paquet pas prêt, l’outil le dit clairement', async () => {
  assert.equal(listSources().find((s) => s.id === 'france-travail')?.ready, false);
  await assert.rejects(async () => offresChercher.run({ motsCles: 'développeur', limite: 5 }, ctx), /France Travail n’est pas configuré/);
  assert.equal(tokenCalls.length, 0);
});

test('recherche : jeton demandé au bon endroit, critères transmis, total lu dans Content-Range, sans coordonnées', async () => {
  saveFranceTravailClient(ID, SECRET);
  assert.equal(listSources().find((s) => s.id === 'france-travail')?.ready, true);
  const result = (await offresChercher.run(
    { motsCles: 'développeur,typescript', ville: 'Nantes', typeContrat: 'CDI', publieeDepuis: 7, experience: '2', tempsPlein: true, limite: 20 },
    ctx,
  )) as { total: number; offres: Array<Record<string, unknown>> };

  const token = tokenCalls[0]!;
  assert.equal(token.url, 'https://authentification-partenaire.francetravail.io/connexion/oauth2/access_token?realm=%2Fpartenaire');
  assert.equal(token.contentType, 'application/x-www-form-urlencoded');
  assert.equal(token.body.get('grant_type'), 'client_credentials');
  assert.equal(token.body.get('client_id'), ID);
  assert.equal(token.body.get('scope'), 'api_offresdemploiv2 o2dsoffre');

  const search = apiCalls.find((c) => c.url.pathname.endsWith('/offres/search'))!;
  assert.equal(search.authorization, 'Bearer jeton-1');
  const p = search.url.searchParams;
  assert.equal(p.get('motsCles'), 'développeur,typescript');
  assert.equal(p.get('commune'), '44109', 'le nom de la ville devient son code INSEE');
  assert.equal(p.get('distance'), '10');
  assert.equal(p.get('departement'), null);
  assert.equal(p.get('typeContrat'), 'CDI');
  assert.equal(p.get('publieeDepuis'), '7');
  assert.equal(p.get('experience'), '2');
  assert.equal(p.get('tempsPlein'), 'true');
  assert.equal(p.get('sort'), '1');
  assert.equal(p.get('range'), '0-19');

  assert.equal(result.total, 347);
  assert.equal(result.offres[0]!.entreprise, 'Atelier Logiciel');
  assert.equal(result.offres[0]!.lien, 'https://candidat.francetravail.fr/offres/recherche/detail/048KLTP');
  const text = JSON.stringify(result);
  for (const hidden of ['Dupont', '06 12 34 56 78', 'recrutement@', '02 00 00 00 00', SECRET, 'jeton-1']) {
    assert.ok(!text.includes(hidden), `« ${hidden} » ne doit pas être renvoyé à Claude`);
  }
});

test('jeton réutilisé entre deux appels, redemandé une seule fois sur 401', async () => {
  await offresChercher.run({ motsCles: 'développeur', departement: '44', limite: 5 }, ctx);
  assert.equal(tokenCalls.length, 1, 'le jeton gardé en mémoire sert encore');
  assert.equal(apiCalls.at(-1)!.url.searchParams.get('departement'), '44');

  next401 = true;
  await offresChercher.run({ motsCles: 'développeur', limite: 5 }, ctx);
  assert.equal(tokenCalls.length, 2, 'un nouveau jeton après le 401');
  assert.equal(apiCalls.at(-1)!.authorization, 'Bearer jeton-2');
});

test('204 : aucune offre ; communes : code INSEE tel quel, homonymes et arrondissements', async () => {
  searchStatus = 204;
  assert.equal(await offresChercher.run({ motsCles: 'astronaute', limite: 5 }, ctx), 'Aucune offre ne correspond à ces critères.');
  searchStatus = 200;

  await offresChercher.run({ ville: '33063', limite: 5 }, ctx);
  assert.equal(apiCalls.at(-1)!.url.searchParams.get('commune'), '33063');
  await assert.rejects(async () => offresChercher.run({ ville: 'Saint-Denis', limite: 5 }, ctx), /Plusieurs communes.*974.*93|Plusieurs communes.*93.*974/);
  await offresChercher.run({ ville: 'Saint-Denis', departement: '93', limite: 5 }, ctx);
  assert.equal(apiCalls.at(-1)!.url.searchParams.get('commune'), '93066');
  await offresChercher.run({ ville: 'Paris', limite: 5 }, ctx);
  assert.equal(apiCalls.at(-1)!.url.searchParams.get('commune'), '75101');
  await assert.rejects(async () => offresChercher.run({ ville: 'Atlantide', limite: 5 }, ctx), /Commune introuvable/);
  assert.equal(apiCalls.filter((c) => c.url.pathname.endsWith('/referentiel/communes')).length, 1, 'le référentiel est chargé une fois');
});

test('détail : description, compétences, lien pour postuler, sans les coordonnées du recruteur', async () => {
  const offre = (await offreDetail.run({ id: '048KLTP' }, ctx)) as Record<string, unknown>;
  assert.equal(offre.description, 'Une équipe produit cherche un développeur.');
  assert.deepEqual(offre.competences, ['Concevoir une application web']);
  assert.equal(offre.postuler, 'https://atelier.example/carrieres');
  assert.ok(!/Dupont|06 12 34 56 78|recrutement@|02 00 00 00 00/.test(JSON.stringify(offre)));
  await assert.rejects(async () => offreDetail.run({ id: 'INCONNU' }, ctx), /France Travail \(404\) : Offre introuvable/);
});

test('bouton « Tester » : réussite, puis échec clair sans la clé dans le message', async () => {
  assert.deepEqual(await testFranceTravail(), { ok: true, message: 'Connexion réussie : l’API Offres d’emploi répond.' });
  saveFranceTravailClient(ID, 'mauvaise-cle-secrete-123');
  const failed = await testFranceTravail();
  assert.equal(failed.ok, false);
  assert.match(failed.message, /refuse l’authentification \(401 invalid_client\)/);
  assert.ok(!failed.message.includes('mauvaise-cle-secrete-123'));
  forgetFranceTravailClient();
  assert.equal(listSources().find((s) => s.id === 'france-travail')?.ready, false);
});
