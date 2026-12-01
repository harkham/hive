// France Travail : les offres d'emploi par l'API officielle « Offres d'emploi v2 » de francetravail.io, avec ton
// application (identifiant et clé secrète, rangés dans le coffre). Jeton : « client credentials », gardé en mémoire
// jusqu'à son expiration (environ 25 minutes). Documentation : francetravail.io → Offres d'emploi → Voir la documentation.
// Licence de réutilisation : usage libre pour le rapprochement offre / demande, pas de diffusion à des tiers. Les
// coordonnées des recruteurs (données personnelles) ne sont jamais renvoyées à Claude.
import { deleteSecret, getSecret, setSecret } from '../core/vault.ts';
import { defineTool, z } from '../sdk.ts';

const KEYS = { clientId: 'francetravail.client_id', clientSecret: 'francetravail.client_secret' };
const TOKEN_URL = 'https://authentification-partenaire.francetravail.io/connexion/oauth2/access_token?realm=%2Fpartenaire';
const API = 'https://api.francetravail.io/partenaire/offresdemploi/v2';
const SCOPE = 'api_offresdemploiv2 o2dsoffre';
const MAX_DESCRIPTION = 6000;

export const offerUrl = (id: string): string => `https://candidat.francetravail.fr/offres/recherche/detail/${encodeURIComponent(id)}`;

export function franceTravailStatus(): { configured: boolean } {
  return { configured: !!getSecret(KEYS.clientId) && !!getSecret(KEYS.clientSecret) };
}

export function saveFranceTravailClient(clientId: string, clientSecret: string): void {
  setSecret(KEYS.clientId, clientId.trim());
  setSecret(KEYS.clientSecret, clientSecret.trim());
  cachedToken = undefined;
}

export function forgetFranceTravailClient(): void {
  deleteSecret(KEYS.clientId);
  deleteSecret(KEYS.clientSecret);
  cachedToken = undefined;
}

// ---- Jeton et appels
let cachedToken: { value: string; expiresAt: number } | undefined;

async function accessToken(renew = false): Promise<string> {
  if (!renew && cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const clientId = getSecret(KEYS.clientId);
  const clientSecret = getSecret(KEYS.clientSecret);
  if (!clientId || !clientSecret) {
    throw new Error('France Travail n’est pas configuré : saisis l’identifiant et la clé de ton application dans Outils → France Travail.');
  }
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret, scope: SCOPE }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await response.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!response.ok || !data.access_token) {
    throw new Error(
      `France Travail refuse l’authentification (${response.status}${data.error ? ` ${data.error}` : ''}) : vérifie l’identifiant, la clé, ` +
        'et que ton application est abonnée à l’API Offres d’emploi.',
    );
  }
  cachedToken = { value: data.access_token, expiresAt: Date.now() + ((data.expires_in ?? 1499) - 60) * 1000 };
  return cachedToken.value;
}

/** Un appel à l'API. Un jeton refusé (401, expiré ou révoqué) est redemandé une fois. */
async function get(path: string, params: Record<string, string | undefined> = {}): Promise<Response> {
  const query = new URLSearchParams(Object.entries(params).filter((entry): entry is [string, string] => !!entry[1]));
  const url = `${API}${path}${query.size ? `?${query}` : ''}`;
  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${await accessToken(attempt > 0)}`, accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 401 && attempt === 0) continue;
    if (!response.ok) throw new Error(`France Travail (${response.status}) : ${explain(await response.text().catch(() => ''))}`);
    return response;
  }
}

function explain(body: string): string {
  try {
    const data = JSON.parse(body) as { message?: string; error_description?: string; error?: string };
    return data.message ?? data.error_description ?? data.error ?? body.slice(0, 300);
  } catch {
    return body.slice(0, 300) || 'réponse vide';
  }
}

/** Connexion d'essai (bouton « Tester » de la page Outils) : un jeton, puis une recherche d'une seule offre. */
export async function testFranceTravail(): Promise<{ ok: boolean; message: string }> {
  try {
    await accessToken(true);
    await get('/offres/search', { range: '0-0', publieeDepuis: '1' });
    return { ok: true, message: 'Connexion réussie : l’API Offres d’emploi répond.' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

// ---- Communes : le paramètre « commune » attend un code INSEE ; le référentiel est chargé une fois.
interface Commune {
  code: string;
  libelle: string;
  codePostal?: string;
  codeDepartement?: string;
}
let communes: Promise<Commune[]> | undefined;

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase()
    .replace(/[-'’]/g, ' ')
    .replace(/\bSAINTE\b/g, 'STE')
    .replace(/\bSAINT\b/g, 'ST')
    .replace(/\s+/g, ' ')
    .trim();

async function communeCode(ville: string, departement?: string): Promise<string> {
  const text = ville.trim();
  if (/^\d[\dAB]\d{3}$/.test(text)) return text; // déjà un code INSEE (2A, 2B pour la Corse)
  communes ??= get('/referentiel/communes').then((r) => r.json() as Promise<Commune[]>);
  let list: Commune[];
  try {
    list = await communes;
  } catch (error) {
    communes = undefined;
    throw error;
  }
  const wanted = normalize(text);
  const inDepartement = (c: Commune) => !departement || c.codeDepartement === departement;
  const exact = list.filter((c) => normalize(c.libelle) === wanted && inDepartement(c));
  if (exact.length === 1) return exact[0]!.code;
  if (exact.length > 1) {
    const choices = exact.slice(0, 8).map((c) => `${c.libelle} (département ${c.codeDepartement}, code ${c.code})`);
    throw new Error(`Plusieurs communes s’appellent « ${ville} » : ${choices.join(', ')}. Précise le département, ou donne le code INSEE.`);
  }
  // Villes à arrondissements (PARIS 01, LYON 01…) : le premier arrondissement ; la doc précise que Paris et Lyon
  // remontent alors toutes leurs offres.
  const districts = list.filter((c) => normalize(c.libelle).startsWith(`${wanted} `) && /\d+$/.test(c.libelle) && inDepartement(c));
  if (districts.length > 0) return districts.sort((a, b) => a.code.localeCompare(b.code))[0]!.code;
  throw new Error(`Commune introuvable : « ${ville} ». Donne son code INSEE, ou cherche par département.`);
}

// ---- Ce que Claude reçoit d'une offre : pas les coordonnées des recruteurs (données personnelles)
interface Offre {
  id: string;
  intitule?: string;
  description?: string;
  dateCreation?: string;
  dateActualisation?: string;
  lieuTravail?: { libelle?: string };
  entreprise?: { nom?: string; description?: string; url?: string };
  typeContrat?: string;
  typeContratLibelle?: string;
  experienceLibelle?: string;
  experienceCommentaire?: string;
  salaire?: { libelle?: string; commentaire?: string; complement1?: string; complement2?: string };
  dureeTravailLibelle?: string;
  dureeTravailLibelleConverti?: string;
  alternance?: boolean;
  qualificationLibelle?: string;
  secteurActiviteLibelle?: string;
  competences?: Array<{ libelle?: string }>;
  formations?: Array<{ niveauLibelle?: string; domaineLibelle?: string }>;
  langues?: Array<{ libelle?: string }>;
  permis?: Array<{ libelle?: string }>;
  qualitesProfessionnelles?: Array<{ libelle?: string }>;
  conditionExercice?: string;
  deplacementLibelle?: string;
  nombrePostes?: number;
  contact?: { urlPostulation?: string };
  origineOffre?: { urlOrigine?: string };
}

const summary = (o: Offre) => ({
  id: o.id,
  intitule: o.intitule,
  entreprise: o.entreprise?.nom,
  lieu: o.lieuTravail?.libelle,
  contrat: o.typeContratLibelle ?? o.typeContrat,
  temps: o.dureeTravailLibelleConverti,
  experience: o.experienceLibelle,
  salaire: o.salaire?.libelle,
  publiee: o.dateCreation?.slice(0, 10),
  actualisee: o.dateActualisation?.slice(0, 10),
  lien: offerUrl(o.id),
});
const labels = (items?: Array<{ libelle?: string }>) => items?.map((i) => i.libelle).filter(Boolean);

// ---- Les outils
export const offresChercher = defineTool({
  name: 'offres_chercher',
  description:
    'Cherche des offres d’emploi sur France Travail (API officielle). Renvoie au plus `limite` offres (intitulé, entreprise, ' +
    'lieu, contrat, expérience, salaire, date, lien), les plus récentes d’abord, et le nombre total trouvé. Les mots-clés ' +
    'sont combinés par ET : chaque mot ajouté restreint la recherche, mets-en peu. Pour le détail d’une offre : offre_detail.',
  input: z.object({
    motsCles: z
      .string()
      .optional()
      .describe('Mots ou expressions séparés par des virgules, 2 caractères au moins chacun (ex. « développeur » ou « développeur,react »)'),
    ville: z.string().optional().describe('Commune autour de laquelle chercher : son nom, ou son code INSEE'),
    departement: z.string().optional().describe('Numéro de département (ex. 44). Avec une ville, sert seulement à la distinguer d’une homonyme'),
    distance: z.number().int().min(0).optional().describe('Rayon en km autour de la ville (10 par défaut ; 0 : la commune seule)'),
    typeContrat: z.string().optional().describe('Codes de type de contrat séparés par des virgules (ex. CDI ou CDI,CDD)'),
    publieeDepuis: z.number().int().min(1).optional().describe('Offres publiées depuis au plus ce nombre de jours (ex. 7)'),
    experience: z.string().optional().describe('Expérience demandée : 1 moins d’un an, 2 de 1 à 3 ans, 3 plus de 3 ans'),
    qualification: z.string().optional().describe('0 non-cadre, 9 cadre'),
    tempsPlein: z.boolean().optional().describe('true : temps plein seulement ; false : temps partiel seulement'),
    limite: z.number().int().min(1).max(50).default(20).describe('Nombre d’offres à renvoyer (50 au plus)'),
  }),
  access: 'lecture',
  run: async (input) => {
    const commune = input.ville ? await communeCode(input.ville, input.departement) : undefined;
    const response = await get('/offres/search', {
      motsCles: input.motsCles,
      commune,
      distance: commune ? String(input.distance ?? 10) : undefined,
      departement: commune ? undefined : input.departement,
      typeContrat: input.typeContrat,
      publieeDepuis: input.publieeDepuis?.toString(),
      experience: input.experience,
      qualification: input.qualification,
      tempsPlein: input.tempsPlein?.toString(),
      sort: '1', // les plus récentes d'abord
      range: `0-${input.limite - 1}`,
    });
    if (response.status === 204) return 'Aucune offre ne correspond à ces critères.';
    const data = (await response.json()) as { resultats?: Offre[] };
    const offres = (data.resultats ?? []).map(summary);
    // 206 : une partie seulement ; le total est dans Content-Range (« offres 0-19/347 »).
    const total = Number(response.headers.get('content-range')?.split('/')[1]);
    return { total: Number.isFinite(total) ? total : offres.length, offres, source: 'France Travail, API Offres d’emploi v2' };
  },
});

export const offreDetail = defineTool({
  name: 'offre_detail',
  description:
    'Lit le détail d’une offre d’emploi France Travail : description, compétences, formation, expérience, salaire et ' +
    'avantages, conditions, lien pour postuler. Sans les coordonnées du recruteur.',
  input: z.object({ id: z.string().describe('Identifiant de l’offre (donné par offres_chercher, ex. 048KLTP)') }),
  access: 'lecture',
  run: async ({ id }) => {
    const o = (await (await get(`/offres/${encodeURIComponent(id)}`)).json()) as Offre;
    const description = o.description ?? '';
    return {
      ...summary(o),
      description: description.length > MAX_DESCRIPTION ? `${description.slice(0, MAX_DESCRIPTION)}…` : description,
      entreprise: { nom: o.entreprise?.nom, presentation: o.entreprise?.description, site: o.entreprise?.url },
      dureeTravail: o.dureeTravailLibelle,
      experienceCommentaire: o.experienceCommentaire,
      qualification: o.qualificationLibelle,
      secteur: o.secteurActiviteLibelle,
      competences: labels(o.competences),
      formations: o.formations?.map((f) => [f.niveauLibelle, f.domaineLibelle].filter(Boolean).join(', ')),
      langues: labels(o.langues),
      permis: labels(o.permis),
      qualitesProfessionnelles: labels(o.qualitesProfessionnelles),
      salaireDetail: { commentaire: o.salaire?.commentaire, avantages: [o.salaire?.complement1, o.salaire?.complement2].filter(Boolean) },
      conditions: o.conditionExercice,
      deplacements: o.deplacementLibelle,
      alternance: o.alternance,
      nombrePostes: o.nombrePostes,
      postuler: o.contact?.urlPostulation ?? o.origineOffre?.urlOrigine ?? offerUrl(o.id),
    };
  },
});

export const franceTravailTools = [offresChercher, offreDetail];
