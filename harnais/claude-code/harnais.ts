/**
 * Harnais « Claude Code » : confie la tâche au vrai Claude Code, lancé en mode headless (`claude -p`) avec ton
 * abonnement (le token de `claude setup-token`, rangé dans le coffre depuis la page Développement).
 *
 * Contrairement au harnais modèle, la boucle n'est pas ici : c'est celle de Claude Code. Ce fichier prépare son
 * travail, suit ce qu'il fait et le range :
 * - le projet : le clone du dépôt de l'agent, dans data/espaces/<agent>/. Ses instructions sont dans son CLAUDE.md,
 *   que Claude Code lit tout seul ; le rôle de l'agent (instructions.md) s'ajoute à son prompt système ;
 * - chaque exécution part de la branche principale à jour, travaille sur sa branche hive/execution-<n> et y commite.
 *   Ce qui n'a pas été commité l'est à la fin ; une branche sans commit est supprimée ;
 * - l'abonnement : Claude Code donne où en sont la semaine et la session (rate_limit_event). Au seuil choisi dans
 *   Développement, rien ne se lance, et ce qui tourne s'arrête ; le travail fait reste sur la branche ;
 * - aucune clé API : l'environnement de Claude Code est construit de zéro (sans .env), avec un HOME à lui, et
 *   l'exécution s'arrête si Claude Code annonce une autre source que l'abonnement ;
 * - pas de coût en dollars dans Hive (c'est l'abonnement) : les plafonds de dépenses ne s'appliquent pas ;
 * - en simulation : outils de lecture seulement, rien n'est modifié ni commité.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../../src/config.ts';
import { claudeCodeToken, overLimit, saveUsage, getUsage, sonderAbonnement, usageFromRateLimit } from '../../src/core/claude-code.ts';
import { envGit, espaceDe, espacePret, preparer, terminer, type AccesGithub, type Bilan, type Preparation } from '../../src/core/espaces.ts';
import { githubToken } from '../../src/core/github.ts';
import { explicationPublication, publierTravail, type ModePublication, type Publication } from '../../src/core/publication.ts';
import { lancerClaude } from '../../src/core/lanceur.ts';
import { ouvrirPont, outilsPont } from '../../src/core/pont-mcp.ts';
import { advisorDe, deploiementDe, depotDe, verificationDe } from '../../src/core/projets.ts';
import { decrireDeploiement, deployerApres, sectionDeploiement, type Deploiement } from '../../src/core/deploiement.ts';
import { decrireVerification, verifier, type Verification } from '../../src/core/verification.ts';
import { recordEvent } from '../../src/core/journal.ts';
import { addUsage } from '../../src/core/runs.ts';
import { sendPush } from '../../src/core/push.ts';
import { askUser } from '../../src/core/questions.ts';
import { isRunning } from '../../src/core/runner.ts';
import { completerBilan, finirTicket, getTicket, prendreTicket, prochainTicket, recupererTickets, type Statut, type Ticket } from '../../src/core/tickets.ts';
import { defineHarness, defineTool, z, type AgentContext } from '../../src/sdk.ts';

/** Au-delà, Claude Code est arrêté (une attente de ton accord sur un serveur peut durer jusqu'à 4 heures). */
const DUREE_MAX_MIN = 5 * 60;
/**
 * Pendant le travail, Hive redemande où en est l'abonnement à cet intervalle (une requête minuscule) : Claude Code ne
 * le dit lui-même qu'au début, et une longue tâche pourrait sinon dépasser le seuil.
 */
const SONDE_MIN = 10;
/** Une exécution qui traite des tickets s'arrête de prendre le suivant au-delà de cette durée. */
const DUREE_TOTALE_MAX_H = 8;
/**
 * Claude Code ne fait plus rien depuis ce temps (une commande qui attend une saisie au clavier, que personne ne peut
 * faire, ou une attente sans fin) : Hive te demande s'il faut arrêter, et arrête sans réponse au bout de REPONSE.
 */
let inactiviteMs = 10 * 60_000;
let reponseMs = 15 * 60_000;
/** Pour les tests : des délais courts. */
export function reglerInactivite(inactivite: number, reponse: number): void {
  inactiviteMs = inactivite;
  reponseMs = reponse;
}
/** Ce qu'un outil de Hive peut durer pour Claude Code : une commande « avec ton accord » attend ta réponse 4 h au plus. */
const ATTENTE_OUTIL_MS = 4.25 * 3600_000;
/** Ce que Claude Code peut faire sans demander. En headless, tout le reste est refusé (et noté dans le journal). */
// TaskStop : arrêter une tâche de fond qu'il a lancée (un serveur de développement). Sans lui, Claude Code attend
// qu'elle finisse avant de rendre la main, et un serveur ne finit jamais.
const OUTILS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git:*)', 'Bash(npm:*)', 'Bash(pnpm:*)', 'Bash(ls:*)', 'TaskStop'];
const OUTILS_SIMULATION = ['Read', 'Glob', 'Grep', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)'];
/** Hive gère les branches et pousse lui-même. */
const INTERDITS = ['Bash(git push:*)', 'Bash(git switch:*)', 'Bash(git checkout:*)', 'Bash(git remote:*)', 'Bash(git config:*)'];

// Le navigateur de Claude Code : Chromium sans écran, par le serveur MCP de Playwright, installés dans son conteneur
// (deploy/claude-code/Dockerfile) ; donc seulement par le lanceur, et pour une vraie exécution. Il n'ouvre que les
// adresses locales (le serveur de développement du projet), ni Hive (8080) ni le lanceur (8090). Il est démarré dans
// le dossier privé du lancement, effacé à la fin, qui lui sert de dossier de travail (--ignore-roots : pas le clone que
// Claude Code lui annoncerait) : ses captures, même nommées par Claude Code, y vont, et il ne peut écrire nulle part
// ailleurs. Jamais dans le clone, donc jamais dans une pull request.
const NAVIGATEUR = {
  type: 'stdio',
  command: 'sh',
  args: [
    '-c', 'mkdir -p "$0" && cd "$0" && exec playwright-mcp "$@"', '{{prive}}/navigateur',
    '--headless',
    '--browser', 'chromium',
    '--isolated',
    '--ignore-roots',
    '--viewport-size', '1280x800',
    '--output-dir', '{{prive}}/navigateur',
    '--allowed-origins', 'http://localhost:*;http://127.0.0.1:*',
    '--blocked-origins', ['8080', '8090'].flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]).join(';'),
  ],
  // Le lanceur ne transmet pas l'environnement de l'image : où trouver Chromium.
  env: { PLAYWRIGHT_BROWSERS_PATH: '/ms-playwright' },
};

// ---- Ce que dit Claude Code (une ligne de --output-format stream-json), traduit pour le journal

/**
 * Les tokens de Claude Code, par modèle (le modelUsage de son résultat), ajoutés à ceux de l'exécution. Sans coût : c'est
 * l'abonnement (son équivalent au tarif de l'API reste dans le bilan). Arrêté avant tout résultat, rien n'est compté.
 */
function compterTokens(runId: number, modeles: unknown): void {
  for (const [modele, u] of Object.entries((modeles ?? {}) as Record<string, Record<string, number | undefined>>)) {
    addUsage(
      runId,
      modele,
      { input_tokens: u.inputTokens ?? 0, output_tokens: u.outputTokens ?? 0, cache_read_input_tokens: u.cacheReadInputTokens ?? 0, cache_creation_input_tokens: u.cacheCreationInputTokens ?? 0 },
      0,
    );
  }
}

/** Ce que le harnais fait d'un message : l'écrire au journal, arrêter Claude Code, ou retenir son résultat. */
export type Suite =
  // evenement : un appel d'outil de Claude Code et son résultat vont au journal sous les mêmes types que ceux d'un agent
  // (la page d'une exécution les range dans le détail) ; le reste est une note.
  | { type: 'journal'; titre: string; data?: unknown; evenement?: 'appel_outil' | 'resultat_outil' }
  | { type: 'abonnement'; usage: NonNullable<ReturnType<typeof usageFromRateLimit>> }
  | { type: 'arret'; raison: string; erreur: boolean }
  | { type: 'resultat'; ok: boolean; texte: string; data: Record<string, unknown> };

const extrait = (texte: string, max = 140) => {
  const ligne = texte.trim().split('\n')[0] ?? '';
  return ligne.length > max ? `${ligne.slice(0, max)}…` : ligne;
};
const court = (texte: string, max = 4000) => (texte.length > max ? `${texte.slice(0, max)}…` : texte);
const texteDe = (contenu: unknown): string =>
  typeof contenu === 'string'
    ? contenu
    : Array.isArray(contenu)
      ? contenu.map((bloc) => (bloc && typeof bloc === 'object' && 'text' in bloc ? String(bloc.text) : '')).join('\n')
      : '';

type Message = Record<string, any>;

export function lireMessage(message: Message): Suite[] {
  switch (message.type) {
    case 'system':
      if (message.subtype === 'init') {
        if (message.apiKeySource !== 'none') {
          return [{ type: 'arret', erreur: true, raison: `Claude Code utiliserait une clé API (${message.apiKeySource}) au lieu de l’abonnement : arrêté, pour ne rien facturer.` }];
        }
        return [{ type: 'journal', titre: `Claude Code démarré : ${message.model}, avec l’abonnement`, data: { session: message.session_id, version: message.claude_code_version, outils: message.tools } }];
      }
      if (message.subtype === 'api_retry') return [{ type: 'journal', titre: 'Claude Code réessaie une requête', data: message }];
      return [];
    case 'assistant': {
      const suites: Suite[] = [];
      if (message.error) suites.push({ type: 'journal', titre: `Claude Code : erreur ${message.error}` });
      for (const bloc of message.message?.content ?? []) {
        if (bloc.type === 'text' && String(bloc.text ?? '').trim()) suites.push({ type: 'journal', titre: `Claude Code : ${extrait(bloc.text)}`, data: { texte: bloc.text } });
        // L'advisor (Fable, côté serveur) : la consultation ; son avis arrive chiffré, rien à en montrer.
        if (bloc.type === 'server_tool_use' && bloc.name === 'advisor') suites.push({ type: 'journal', titre: 'Advisor : Claude Code consulte Fable' });
        if (bloc.type === 'tool_use') {
          const detail = bloc.input?.command ?? bloc.input?.file_path ?? bloc.input?.pattern ?? bloc.input?.description;
          suites.push({
            type: 'journal',
            titre: `${bloc.name}${detail ? ` : ${extrait(String(detail), 120)}` : ''}`,
            data: { id: bloc.id, name: bloc.name, input: bloc.input },
            evenement: 'appel_outil',
          });
        }
      }
      return suites;
    }
    case 'user':
      return (Array.isArray(message.message?.content) ? message.message.content : [])
        .filter((bloc: Message) => bloc.type === 'tool_result')
        .map(
          (bloc: Message): Suite => ({
            type: 'journal',
            titre: bloc.is_error ? 'Résultat : erreur' : 'Résultat',
            data: { id: bloc.tool_use_id, result: court(texteDe(bloc.content)), isError: Boolean(bloc.is_error) },
            evenement: 'resultat_outil',
          }),
        );
    case 'rate_limit_event': {
      const usage = usageFromRateLimit(message.rate_limit_info);
      if (!usage) return [{ type: 'arret', erreur: true, raison: 'Claude Code n’a pas donné le niveau de l’abonnement sur la semaine : arrêté par prudence.' }];
      return [{ type: 'abonnement', usage }];
    }
    case 'result':
      return [
        {
          type: 'resultat',
          ok: message.subtype === 'success' && !message.is_error,
          texte: String(message.result ?? (Array.isArray(message.errors) ? message.errors.join('\n') : '') ?? '').trim(),
          data: {
            fin: message.subtype,
            tours: message.num_turns,
            duree_s: Math.round((message.duration_ms ?? 0) / 1000),
            // Une estimation au tarif de l'API : rien n'est facturé, c'est l'abonnement.
            equivalent_api_usd: message.total_cost_usd,
            modeles: message.modelUsage,
            refus: message.permission_denials,
          },
        },
      ];
    default:
      return [];
  }
}

const pourcent = (fraction: number) => `${Math.round(fraction * 100)} %`;
export function ligneAbonnement(usage: Pick<NonNullable<ReturnType<typeof usageFromRateLimit>>, 'week' | 'session'>): string {
  return `Abonnement : semaine ${usage.week ? pourcent(usage.week.utilization) : '?'}${usage.session ? `, session ${pourcent(usage.session.utilization)}` : ''}`;
}

// ---- Les tickets (page du projet) : ce que Claude Code dit d'un ticket, par deux outils de Hive (le pont)

/** Le passage en cours de chaque exécution : le ticket, et ce que Claude Code en a dit. */
const passages = new Map<number, { ticketId: number; bilan: string | null; question: string | null; masquer: (t: string) => string }>();

const ticketTermine = defineTool({
  name: 'ticket_termine',
  description:
    'Quand tu as fini le ticket en cours : ton bilan, en quelques lignes (ce que tu as fait, comment tu l’as vérifié, ce qui reste). Hive commite, publie la branche et range le ticket.',
  input: z.object({ bilan: z.string().min(1).max(6000).describe('Ce que tu as fait et comment tu l’as vérifié') }),
  access: 'ecriture',
  needsRun: true,
  run: ({ bilan }, c) => {
    const passage = c.runId !== null ? passages.get(c.runId) : undefined;
    if (!passage) return 'Pas de ticket en cours : cet outil ne sert qu’en traitant un ticket.';
    passage.bilan = passage.masquer(bilan);
    return 'Bilan noté. Termine ta réponse : Hive s’occupe du commit, de la branche et de la pull request.';
  },
});

const ticketQuestion = defineTool({
  name: 'ticket_question',
  description:
    'S’il te manque une décision ou une information que tu ne peux pas trancher seul pour le ticket en cours : ta question, claire et autonome (l’utilisateur la lira sans ton contexte). Le ticket passe « Bloqué » ; arrête-toi ensuite, sans deviner.',
  input: z.object({ question: z.string().min(1).max(3000).describe('La question, et les choix possibles si tu en vois') }),
  access: 'ecriture',
  needsRun: true,
  run: ({ question }, c) => {
    const passage = c.runId !== null ? passages.get(c.runId) : undefined;
    if (!passage) return 'Pas de ticket en cours : pose ta question dans ta réponse.';
    passage.question = passage.masquer(question);
    return 'Question notée : le ticket passera « Bloqué » et l’utilisateur répondra. Arrête-toi là.';
  },
});

/** Ce que demande la tâche : traiter des tickets (et lesquels), ou null pour une tâche libre. */
export type Consigne = { mode: 'tous' } | { mode: 'nombre'; n: number } | { mode: 'liste'; ids: number[] };

/**
 * La première ligne de la tâche, si elle demande des tickets : « Traiter les tickets » (ou « : tous »),
 * « Traiter les tickets : 3 », « Traiter le ticket n°12 », « Traiter les tickets n°4, n°7 ». Le reste de la tâche (les
 * données d'un scénario, par exemple) est donné à Claude Code avec chaque ticket.
 */
export function lireConsigne(tache: string): { consigne: Consigne; contexte: string } | null {
  const [premiere = '', ...reste] = tache.trim().split('\n');
  const m = premiere.trim().match(/^traiter\s+(?:les\s+tickets|le\s+ticket)\s*(.*)$/i);
  if (!m) return null;
  const suite = m[1]!.replace(/^:\s*/, '').trim().replace(/\.$/, '');
  const contexte = reste.join('\n').trim();
  const ids = [...suite.matchAll(/n°\s*(\d+)/gi)].map((x) => Number(x[1]));
  if (ids.length) return { consigne: { mode: 'liste', ids }, contexte };
  const nombre = suite.match(/^(\d+)(?:\s+premiers?)?$/i);
  if (nombre) return { consigne: { mode: 'nombre', n: Math.max(1, Number(nombre[1])) }, contexte };
  if (suite === '' || /^tous$/i.test(suite)) return { consigne: { mode: 'tous' }, contexte };
  return null;
}

/**
 * Où va le ticket après le passage, d'après ce que Hive a observé. Ce que Claude Code a dit (bilan, question) aide,
 * mais ne décide pas seul : sans commit et sans bilan, rien n'est « fini ». Un échec ne revient jamais seul « À faire »
 * (la planification le retenterait chaque soir) : il est « Bloqué », avec ce qui s'est passé.
 */
export function decider(o: {
  arret: boolean;
  prevu: boolean;
  erreur: string | null;
  /** L'erreur est survenue avant que Claude Code démarre (jeton expiré, GitHub injoignable, lanceur arrêté…). */
  avantDemarrage?: boolean;
  /** Claude Code a été arrêté faute d'activité : ce qui s'est passé. */
  inactif?: string | null;
  texte: string;
  commits: number;
  bilan: string | null;
  question: string | null;
}): { statut: Exclude<Statut, 'en_cours'>; question?: string; bilan?: string; stop?: string; panne?: string } {
  const gardee = o.commits ? ' Le travail commencé reste sur sa branche, dans l’espace de travail (non publiée).' : '';
  // Plus aucune activité (une commande qui attendait une saisie…) : ce ticket est bloqué, les suivants peuvent partir.
  if (o.inactif) return { statut: 'bloque', question: o.inactif, ...(gardee ? { bilan: gardee.trim() } : {}) };
  if (o.arret) return { statut: 'a_faire', bilan: `Arrêté à la demande avant la fin.${gardee}`, stop: 'Arrêté à la demande.' };
  if (o.prevu) return { statut: 'a_faire', bilan: `${o.texte}${gardee}`, stop: o.texte };
  // Une panne avant le démarrage ne coûte rien et ne dit rien du ticket : il reste à faire, et l'exécution échoue
  // (une exécution planifiée en échec te prévient). Sinon, chaque soir, un ticket de plus partirait en « Bloqué ».
  if (o.erreur && o.avantDemarrage) return { statut: 'a_faire', bilan: `Pas traité : ${o.erreur}`, stop: o.erreur, panne: o.erreur };
  if (o.erreur) return { statut: 'bloque', question: `Erreur : ${o.erreur}`, stop: `Arrêt après une erreur sur un ticket : ${o.erreur}`, ...(gardee ? { bilan: gardee.trim() } : {}) };
  const question = o.question ?? o.texte.match(/^question\s*:\s*([\s\S]+)/i)?.[1]?.trim() ?? null;
  if (question) return { statut: 'bloque', question, ...(gardee ? { bilan: gardee.trim() } : {}) };
  if (o.commits > 0) return { statut: 'a_valider', bilan: o.bilan ?? o.texte };
  if (o.bilan) return { statut: 'fini', bilan: o.bilan };
  return { statut: 'bloque', question: `Claude Code n’a rien modifié et n’a pas dit avoir fini. Sa réponse : ${extrait(o.texte, 600) || '(vide)'}` };
}

/** Le texte du ticket, tel que Claude Code le reçoit. */
export function texteTicket(ticket: Pick<Ticket, 'id' | 'titre' | 'description'>, contexte: string): string {
  return [`Ticket n°${ticket.id} : ${ticket.titre}`, ticket.description, contexte ? `Contexte donné avec la tâche :\n${contexte}` : ''].filter(Boolean).join('\n\n');
}

const CONSIGNES_TICKET = (avecPont: boolean) =>
  avecPont
    ? 'Tu traites un ticket du tableau du projet (la tâche ci-dessous). Fais-le en entier et vérifie-le. Puis : appelle l’outil mcp__hive__ticket_termine avec ton bilan. S’il te manque une décision ou une information que tu ne peux pas trancher seul, appelle mcp__hive__ticket_question avec une question claire, puis arrête-toi sans deviner.'
    : 'Tu traites un ticket du tableau du projet (la tâche ci-dessous). Fais-le en entier et vérifie-le, puis donne ton bilan. S’il te manque une décision que tu ne peux pas trancher seul, commence ta réponse finale par « Question : » suivie de ta question, et arrête-toi sans deviner.';

/** Un seul Claude Code à la fois par projet (un lancement à la main pendant un lancement planifié). */
const occupes = new Set<string>();

// ---- La boucle

export default defineHarness({
  name: 'Claude Code',
  description:
    'Confie le travail à Claude Code (headless, avec ton abonnement) sur le dépôt de l’agent : les tickets de son tableau (« Traiter les tickets »), ou une tâche libre. Une branche et une pull request par travail. S’arrête au seuil d’abonnement choisi dans Développement.',
  tools: [ticketTermine, ticketQuestion],
  defaults: {
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    task: 'Traiter les tickets : tous',
    schedule: null,
  },

  async run(ctx) {
    const deja = overLimit(getUsage());
    if (deja) return `Rien lancé : ${deja}. Hive reprendra quand l’abonnement aura de la marge.`;
    if (!espacePret(ctx.agent.id)) throw new Error(`Pas de projet pour cet agent : connecte un dépôt dans Développement (dossier attendu : ${espaceDe(ctx.agent.id)}).`);
    const token = claudeCodeToken();
    if (!token) throw new Error('Pas de token d’abonnement Claude Code : ajoute-le dans Développement (créé avec « claude setup-token »).');
    if (occupes.has(ctx.agent.id)) throw new Error('Claude Code travaille déjà sur ce projet : réessaie quand il aura fini.');
    occupes.add(ctx.agent.id);
    try {
      // Le dépôt GitHub retenu à la connexion du projet, et le jeton : sans eux, le travail reste dans l'espace.
      const depot = depotDe(ctx.agent.id);
      const jeton = githubToken();
      const github: AccesGithub | null = depot && jeton ? { repo: depot.repo, defaultBranch: depot.defaultBranch, token: jeton } : null;
      if (depot && !jeton) ctx.log('Pas de jeton GitHub : les branches resteront dans l’espace de travail, sans pull request.');
      // Après le travail : une pull request (par défaut), fusionnée par Hive, ou poussé sur la branche principale.
      const mode: ModePublication = depot?.publication ?? 'pr';
      const tickets = lireConsigne(ctx.task);
      return tickets ? await traiterTickets(ctx, token, github, mode, tickets.consigne, tickets.contexte) : await travailLibre(ctx, token, github, mode);
    } finally {
      occupes.delete(ctx.agent.id);
    }
  },
});

/** Une tâche libre : une branche, un passage de Claude Code, une pull request. */
async function travailLibre(ctx: AgentContext, token: string, github: AccesGithub | null, mode: ModePublication): Promise<string> {
  const preparation = ctx.run.dryRun ? null : await preparer(ctx.agent.id, `hive/execution-${ctx.run.id}`, github);
  if (preparation?.recupere) ctx.log(`Travail d’une exécution interrompue rangé sur ${preparation.recupere}`);
  if (preparation?.avertissement) ctx.log(preparation.avertissement);
  if (preparation) ctx.log(`Branche ${preparation.branche}, depuis ${preparation.base}`);
  let texte: string;
  let bilan: Bilan | null = null;
  try {
    texte = (await lancer(ctx, token, preparation, { tache: ctx.task })).texte;
  } finally {
    if (preparation) {
      bilan = await terminer(ctx.agent.id, preparation);
      if (bilan.recupere) ctx.log(`Travail laissé hors de la branche de l’exécution : rangé sur ${bilan.recupere}`);
      ctx.log(bilan.branche ? `${bilan.commits} commit${bilan.commits > 1 ? 's' : ''} sur ${bilan.branche}` : 'Aucune modification : branche supprimée', bilan);
    }
  }
  const lignes = [texte];
  if (bilan?.recupere) lignes.push(`Du travail laissé hors de la branche a été rangé sur ${bilan.recupere} (dans l’espace de travail).`);
  if (bilan?.branche) {
    lignes.push(`Branche ${bilan.branche} : ${bilan.commits} commit${bilan.commits > 1 ? 's' : ''}${bilan.enCours ? ' (dont le travail en cours, commité par Hive)' : ''}.`);
    const verif = await verifierTravail(ctx);
    if (verif) lignes.push(`Vérification (\`${verif.commande}\`) : ${decrireVerification(verif)}.`);
    if (github) lignes.push(await publier(ctx, github, verif && !verif.ok ? 'pr' : mode, bilan.branche, bilan, `${texte}${sectionVerification(verif)}`));
  }
  return lignes.join('\n\n');
}

const LIBELLE: Record<Exclude<Statut, 'en_cours'>, string> = { a_faire: 'remis à faire', bloque: 'bloqué', a_valider: 'à valider', fini: 'fini' };

/**
 * Traiter des tickets, l'un après l'autre : chacun a sa branche (partie de la branche principale à jour) et son passage
 * de Claude Code, puis Hive le range. On s'arrête quand il n'y en a plus, au nombre demandé, au seuil de l'abonnement,
 * sur « Arrêter », après une erreur, ou au bout de DUREE_TOTALE_MAX_H.
 */
async function traiterTickets(
  ctx: AgentContext,
  token: string,
  github: AccesGithub | null,
  mode: ModePublication,
  consigne: Consigne,
  contexte: string,
): Promise<string> {
  recupererTickets(ctx.agent.id, isRunning);
  if (ctx.run.dryRun) {
    const premier = prochainTicket(ctx.agent.id);
    return premier ? `Simulation : les tickets ne sont pas traités. Le premier serait le n°${premier.id} « ${premier.titre} ».` : 'Simulation : aucun ticket à faire.';
  }
  const debut = Date.now();
  const liste = consigne.mode === 'liste' ? [...consigne.ids] : null;
  const faits: string[] = [];
  const compte: Partial<Record<Exclude<Statut, 'en_cours'>, number>> = {};
  let arret: string | null = null;
  let panne: string | null = null;
  let deploiementsRates = 0;
  for (let traites = 0; ; ) {
    if (consigne.mode === 'nombre' && traites >= consigne.n) break;
    let ticket: Ticket | undefined;
    if (liste) {
      const id = liste.shift();
      if (id === undefined) break;
      ticket = getTicket(id);
      if (!ticket || ticket.agent_id !== ctx.agent.id || ticket.statut !== 'a_faire') {
        ctx.log(`Ticket n°${id} laissé de côté : ${ticket && ticket.agent_id === ctx.agent.id ? 'il n’est plus « À faire »' : 'il n’existe pas dans ce projet'}.`);
        continue;
      }
    } else {
      ticket = prochainTicket(ctx.agent.id);
      if (!ticket) break;
    }
    if (ctx.signal.aborted) {
      arret = 'Arrêté à la demande.';
      break;
    }
    const depasse = overLimit(getUsage());
    if (depasse) {
      arret = `Seuil atteint : ${depasse}.`;
      break;
    }
    if (Date.now() - debut > DUREE_TOTALE_MAX_H * 3600_000) {
      arret = `Durée maximale de l’exécution atteinte (${DUREE_TOTALE_MAX_H} h).`;
      break;
    }
    if (!prendreTicket(ticket.id, ctx.run.id)) continue;
    traites++;
    const issue = await traiterUnTicket(ctx, token, github, mode, ticket, contexte);
    compte[issue.statut] = (compte[issue.statut] ?? 0) + 1;
    faits.push(`- n°${ticket.id} « ${ticket.titre} » : ${LIBELLE[issue.statut]}${issue.detail ? ` (${issue.detail})` : ''}`);
    if (issue.panne) panne = issue.panne;
    if (issue.deploiementRate) deploiementsRates++;
    if (issue.stop) {
      arret = issue.stop;
      break;
    }
  }
  // Arrêtée à la demande : les tickets sont rangés, l'exécution finit « Arrêté » (pas « Terminé »), sans notification.
  ctx.signal.throwIfAborted();
  if (panne) throw new Error(`Tickets non traités : ${panne} (le ticket est resté « À faire »).`);
  if (!faits.length) return arret ? `Aucun ticket traité : ${arret}` : 'Aucun ticket à faire.';
  const resume = [
    ...(['a_valider', 'bloque', 'fini', 'a_faire'] as const).filter((s) => compte[s]).map((s) => `${compte[s]} ${LIBELLE[s]}`),
    ...(deploiementsRates ? [`${deploiementsRates} déploiement${deploiementsRates > 1 ? 's' : ''} raté${deploiementsRates > 1 ? 's' : ''}`] : []),
  ].join(', ');
  // Prévenir sur le téléphone : un ticket bloqué attend ta réponse, une pull request ta relecture.
  void sendPush('agent', { title: `${ctx.agent.name} : tickets traités`, body: resume, url: `#/dev/${ctx.agent.id}`, tag: `tickets-${ctx.agent.id}-${ctx.run.id}` }).catch(() => undefined);
  return [`${faits.length} ticket${faits.length > 1 ? 's' : ''} traité${faits.length > 1 ? 's' : ''} : ${resume}.`, faits.join('\n'), arret ? `Arrêt : ${arret}` : null]
    .filter(Boolean)
    .join('\n\n');
}

/** Un ticket : sa branche, le passage de Claude Code, le rangement de l'espace, la publication, puis son statut. */
async function traiterUnTicket(
  ctx: AgentContext,
  token: string,
  github: AccesGithub | null,
  mode: ModePublication,
  ticket: Ticket,
  contexte: string,
): Promise<{ statut: Exclude<Statut, 'en_cours'>; detail: string | null; stop?: string; panne?: string; deploiementRate?: boolean }> {
  ctx.log(`Ticket n°${ticket.id} : ${ticket.titre}`);
  const passage = { ticketId: ticket.id, bilan: null as string | null, question: null as string | null, masquer: (t: string) => t.replaceAll(token, '[secret masqué]') };
  passages.set(ctx.run.id, passage);
  let preparation: Preparation | null = null;
  let resultat: { texte: string; prevu: boolean } | null = null;
  let erreur: string | null = null;
  let avantDemarrage = false;
  let inactif: string | null = null;
  let bilanGit: Bilan | null = null;
  try {
    try {
      preparation = await preparer(ctx.agent.id, `hive/ticket-${ticket.id}-r${ctx.run.id}`, github);
    } catch (error) {
      avantDemarrage = true;
      throw error;
    }
    if (preparation.recupere) ctx.log(`Travail d’une exécution interrompue rangé sur ${preparation.recupere}`);
    if (preparation.avertissement) ctx.log(preparation.avertissement);
    resultat = await lancer(ctx, token, preparation, { tache: texteTicket(ticket, contexte), consignes: CONSIGNES_TICKET });
  } catch (error) {
    erreur = error instanceof Error ? error.message : String(error);
    if ((error as { avantDemarrage?: boolean }).avantDemarrage) avantDemarrage = true;
    if ((error as { inactif?: boolean }).inactif) {
      inactif = erreur;
      erreur = null;
    }
  } finally {
    passages.delete(ctx.run.id);
    if (preparation) {
      try {
        bilanGit = await terminer(ctx.agent.id, preparation);
      } catch (error) {
        erreur ??= `rangement de l’espace de travail : ${error instanceof Error ? error.message : String(error)}`;
      }
    }
  }
  let issue = decider({
    arret: ctx.signal.aborted,
    prevu: resultat?.prevu ?? false,
    erreur,
    avantDemarrage,
    inactif,
    texte: resultat?.texte ?? '',
    commits: bilanGit?.commits ?? 0,
    bilan: passage.bilan,
    question: passage.question,
  });
  // La vérification du projet, lancée par Hive (toujours de la même façon) : son résultat va sur le ticket et dans la
  // pull request. Ratée, elle interdit la fusion automatique et le push direct : une pull request attend ta décision.
  const verif = issue.statut === 'a_valider' && bilanGit?.branche ? await verifierTravail(ctx) : null;
  let publication: Publication | null = null;
  if (issue.statut === 'a_valider' && github && bilanGit?.branche) {
    try {
      publication = await publierTravail(ctx.agent.id, github, bilanGit.branche, {
        titre: ticket.titre,
        corps: `${issue.bilan ?? ''}\n\n---\nTicket n°${ticket.id} « ${ticket.titre} », traité par Claude Code depuis Hive (exécution n°${ctx.run.id} de ${ctx.agent.name}).\n\n\`\`\`\n${bilanGit.stat}\n\`\`\`${sectionVerification(verif)}`,
        mode: verif && !verif.ok ? 'pr' : mode,
      });
      if (verif && !verif.ok && mode !== 'pr') publication = { ...publication, note: 'Vérification ratée : pull request à relire, sans fusion.' };
      // Le travail est dans la branche principale (pull request fusionnée, ou poussé directement) : le ticket est fini.
      if (publication.etat !== 'pr') issue = { ...issue, statut: 'fini' };
      if (publication.note) issue = { ...issue, bilan: `${issue.bilan ?? ''}\n\n${publication.note}`.trim() };
      ctx.log(`Ticket n°${ticket.id} : ${decrirePublication(publication, github)}`, publication);
    } catch (error) {
      issue = { statut: 'bloque', question: `Publication impossible : ${explicationPublication(error)} La branche ${bilanGit.branche} reste dans l’espace de travail.`, bilan: issue.bilan };
    }
  }
  const range = finirTicket(ticket.id, ctx.run.id, {
    statut: issue.statut,
    question: issue.question ?? null,
    bilan: issue.bilan ?? null,
    branche: bilanGit?.branche ?? null,
    pr_url: publication?.pr?.url ?? null,
    pr_numero: publication?.pr?.number ?? null,
    verification: verif ? JSON.stringify(verif) : null,
  });
  if (!range) ctx.log(`Ticket n°${ticket.id} déplacé ou supprimé pendant le travail : laissé tel quel.`);
  ctx.log(`Ticket n°${ticket.id} : ${LIBELLE[issue.statut]}`, issue);
  // Arrivé dans la branche principale : le déploiement du projet, s'il est réglé. Le ticket est déjà rangé (« Fini ») :
  // un redémarrage pendant le déploiement ne le remet pas à faire. Le résultat s'ajoute à son bilan ; raté, il reste fini.
  const deploiement = publication ? await deployer(ctx, publication) : null;
  if (deploiement && range) completerBilan(ticket.id, sectionDeploiement(deploiement));
  const detail =
    publication && github
      ? `${decrirePublication(publication, github)}${deploiement ? (deploiement.ok ? ', déployé' : ', déploiement raté') : ''}`
      : issue.statut === 'bloque'
        ? extrait(issue.question ?? '', 120)
        : null;
  return {
    statut: issue.statut,
    detail,
    ...(issue.stop ? { stop: issue.stop } : {}),
    ...(issue.panne ? { panne: issue.panne } : {}),
    ...(deploiement && !deploiement.ok ? { deploiementRate: true } : {}),
  };
}

/** La vérification du projet, si elle est réglée (et l'exécution pas arrêtée) ; null sinon. */
async function verifierTravail(ctx: AgentContext): Promise<Verification | null> {
  const commande = verificationDe(ctx.agent.id);
  if (!commande || ctx.signal.aborted) return null;
  ctx.log(`Vérification : ${commande}`);
  const verif = await verifier(ctx.agent.id, commande, ctx.signal);
  ctx.log(`Vérification ${decrireVerification(verif)}`, verif);
  return verif;
}

/** Le déploiement du projet, si le travail est arrivé dans la branche principale et qu'il est réglé ; null sinon. */
async function deployer(ctx: AgentContext, publication: Publication): Promise<Deploiement | null> {
  const reglage = publication.etat === 'pr' ? null : deploiementDe(ctx.agent.id);
  if (!reglage) return null;
  ctx.log(`Déploiement : ${reglage.commande}`);
  const d = await deployerApres(ctx.agent.id, publication, ctx.signal);
  if (d) ctx.log(`Déploiement ${decrireDeploiement(d)}`, d);
  return d;
}

/** Le résultat de la vérification, pour la pull request (avec la fin de sa sortie si elle a échoué). */
function sectionVerification(v: Verification | null): string {
  if (!v) return '';
  const fin = v.ok ? '' : `\n\n\`\`\`\n${v.sortie.slice(-3000)}\n\`\`\``;
  return `\n\n**Vérification** (\`${v.commande}\`) : ${decrireVerification(v)}.${fin}`;
}

/** « PR n°4 », « PR n°4 fusionnée », « poussé sur main » : ce que la publication a donné. */
function decrirePublication(p: Publication, github: AccesGithub): string {
  if (p.etat === 'principale') return `poussé directement sur ${github.defaultBranch}`;
  return `PR n°${p.pr?.number}${p.etat === 'fusionnee' ? ' fusionnée' : ''}`;
}

/** Publie le travail selon le mode du projet (pull request, fusion, branche principale). Renvoie la ligne du résultat. */
async function publier(ctx: AgentContext, github: AccesGithub, mode: ModePublication, branche: string, bilan: Bilan, texte: string): Promise<string> {
  try {
    const publication = await publierTravail(ctx.agent.id, github, branche, {
      titre: extrait(ctx.task, 100),
      corps: `${texte}\n\n---\n${bilan.commits} commit${bilan.commits > 1 ? 's' : ''}, fait${bilan.commits > 1 ? 's' : ''} par Claude Code depuis Hive (exécution n°${ctx.run.id} de ${ctx.agent.name}).\n\n\`\`\`\n${bilan.stat}\n\`\`\``,
      mode,
    });
    ctx.log(`Publication : ${decrirePublication(publication, github)}`, publication);
    const ligne = publication.etat === 'principale' ? `Poussé directement sur ${github.defaultBranch}.` : `Pull request${publication.etat === 'fusionnee' ? ' fusionnée' : ''} : ${publication.pr?.url}`;
    const deploiement = await deployer(ctx, publication);
    return [ligne, publication.note, deploiement ? sectionDeploiement(deploiement) : null].filter(Boolean).join('\n');
  } catch (error) {
    // Le travail n'est pas perdu : la branche reste dans l'espace de travail (« Publier » sur la page du projet).
    const message = explicationPublication(error);
    ctx.log(`Publication sur GitHub impossible : ${message}`);
    return `Publication sur GitHub impossible (${message}) : la branche reste dans l’espace de travail.`;
  }
}

/**
 * Lance Claude Code sur un travail (sa tâche, des consignes en plus) et suit son flux jusqu'au bout. Renvoie sa réponse
 * finale, ou la raison d'un arrêt prévu (le seuil de l'abonnement : prevu = true).
 */
function lancer(
  ctx: AgentContext,
  token: string,
  preparation: Preparation | null,
  travail: { tache: string; consignes?: (avecPont: boolean) => string },
): Promise<{ texte: string; prevu: boolean }> {
  // Arrêté pendant la préparation (git fetch…) : on ne lance rien (le signal déjà annulé ne préviendrait plus).
  ctx.signal.throwIfAborted();
  // Ce que Claude Code affiche peut contenir son environnement (un « npm run env ») : le token et le secret du pont
  // sont masqués dans tout ce que Hive garde (journal, résultat) ou publie (pull request).
  const secrets = [token];
  const masquer = (texte: string) => secrets.reduce((t, s) => t.replaceAll(s, '[secret masqué]'), texte);
  const log = (titre: string, data?: unknown, type: 'log' | 'appel_outil' | 'resultat_outil' = 'log') => {
    const propre = data === undefined ? undefined : JSON.parse(masquer(JSON.stringify(data)));
    if (type === 'log') ctx.log(masquer(titre), propre);
    else recordEvent(ctx.run.id, type, masquer(titre), propre);
  };
  // L'abonnement au journal quand son niveau sur la semaine (celui du seuil) change : pas à chaque requête.
  let semaineNotee: string | null = null;
  const noterAbonnement = (usage: Parameters<typeof ligneAbonnement>[0], suffixe = '') => {
    const semaine = usage.week ? pourcent(usage.week.utilization) : '?';
    if (semaine === semaineNotee) return;
    semaineNotee = semaine;
    ctx.log(`${ligneAbonnement(usage)}${suffixe}`, usage);
  };
  const projet = instructionsProjet(espaceDe(ctx.agent.id));
  // Les outils de Hive activés pour l'agent (carnet, serveurs, tickets…), par le pont MCP de cette exécution. Sa
  // configuration (avec le secret du pont) va dans le dossier privé du lancement, effacé à la fin.
  const pont = ouvrirPont(ctx, (t) => masquer(t));
  if (pont) secrets.push(pont.secret);
  const navigateur = preparation !== null && config.claudeCodeLanceur !== null;
  const consignes = [
    ctx.instructions().trim(),
    projet ? `Les instructions du projet (son CLAUDE.md, lu pour toi par Hive) :\n\n${projet}` : null,
    travail.consignes?.(pont !== null) ?? null,
    verificationDe(ctx.agent.id)
      ? `Quand tu auras fini, Hive lancera lui-même la vérification du projet (\`${verificationDe(ctx.agent.id)}\`) : ne la lance pas en entier. Pour avancer, une commande ciblée suffit (un test précis, un typecheck). Les installations de dépendances (npm, pnpm) restent à toi.`
      : null,
    navigateur
      ? 'Tu as un navigateur (les outils mcp__navigateur, Chromium sans écran) pour voir le rendu de ce que tu changes : lance le serveur de développement du projet en tâche de fond (son script npm ou pnpm), puis ouvre-le sur http://localhost:<port>. Il n’ouvre que les adresses locales. Pour le téléphone, redimensionne la fenêtre (390 × 844). Ses captures restent hors du dépôt.'
      : null,
    'Tu travailles pour Hive, sans personne pour te répondre en direct : ne pose pas de question, fais au mieux et dis-le dans ta réponse finale.',
    'Personne ne peut taper au clavier : ne lance aucune commande interactive, et ferme l’entrée de celles qui pourraient en attendre une (`commande < /dev/null`). N’attends pas sans fin une commande ou une tâche de fond : si elle ne finit pas, arrête-la et dis-le. Avant ta réponse finale, arrête avec TaskStop ce que tu as lancé en tâche de fond (un serveur de développement) : tant qu’une tâche de fond tourne, ton travail ne se termine pas.',
    preparation
      ? `Tu es sur la branche ${preparation.branche}, créée pour toi. Commite ton travail avec des messages clairs. Ne change pas de branche et ne pousse rien : Hive s'en charge.`
      : 'Simulation : ne modifie aucun fichier et ne commite rien. Décris ce que tu ferais.',
    'Ce que tu écris entre deux actions s’affiche en direct, comme l’avancement de ton travail : à chaque étape (comprendre, modifier, tester, regarder le rendu), dis en une phrase courte, en français, ce que tu fais.',
    'Ta réponse finale, en français et en quelques lignes : ce que tu as fait, ce qui reste à faire, ce qui a posé problème.',
  ]
    .filter(Boolean)
    .join('\n\n');
  if (!pont && outilsPont(ctx).length > 0) ctx.log('Outils de Hive indisponibles pour Claude Code : Hive ne tourne pas en serveur (lancé depuis le terminal).');
  if (pont) ctx.log(`Outils de Hive pour Claude Code : ${pont.outils.map((o) => o.name).join(', ')}`);
  const advisor = advisorDe(ctx.agent.id);
  if (advisor) ctx.log('Advisor : Fable, consulté quand Claude Code le juge utile');
  // timeout : Claude Code abandonne un outil resté silencieux 5 minutes ; celui de Hive peut attendre ta réponse.
  const serveurs = {
    ...(pont ? { hive: { type: 'http', url: pont.url, headers: { Authorization: `Bearer ${pont.secret}` }, timeout: ATTENTE_OUTIL_MS } } : {}),
    ...(navigateur ? { navigateur: NAVIGATEUR } : {}),
  };
  const configMcp = Object.keys(serveurs).length ? JSON.stringify({ mcpServers: serveurs }) : null;
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', ctx.settings.model,
    '--effort', ctx.settings.effort,
    // Option du projet : chaque consultation relit toute la conversation, et compte dans la semaine de l'abonnement.
    ...(advisor ? ['--advisor', 'fable'] : []),
    '--append-system-prompt', consignes,
    // Pas les réglages du dépôt (.claude/settings.json) : ils pourraient ajouter des hooks, des permissions, ou envoyer
    // le token ailleurs (ANTHROPIC_BASE_URL). Son HOME est neuf : rien d'autre n'est chargé. Revers : Claude Code ne
    // lit plus le CLAUDE.md lui-même, Hive le lui donne (plus haut).
    '--setting-sources', 'user',
    // Seulement le pont de Hive et le navigateur : pas les serveurs MCP qu'un .mcp.json du dépôt déclarerait.
    '--strict-mcp-config',
    ...(configMcp ? ['--mcp-config', '{{prive}}/mcp.json'] : []),
    // mcp__hive : Hive applique lui-même les niveaux d'accès de ses outils (et la simulation).
    '--allowedTools', ...(preparation ? OUTILS : OUTILS_SIMULATION), ...(pont ? ['mcp__hive'] : []), ...(navigateur ? ['mcp__navigateur'] : []),
    '--disallowedTools', ...INTERDITS,
  ];

  return new Promise<{ texte: string; prevu: boolean }>((resolve, reject) => {
    let arret: { raison: string; erreur: boolean; inactif?: boolean } | null = null;
    let resultat: Extract<Suite, { type: 'resultat' }> | null = null;
    let erreurs = '';
    let processus: { arreter(): void } | null = null;
    const stop = (raison: string, erreur: boolean, inactif = false) => {
      if (arret) return;
      arret = { raison, erreur, inactif };
      ctx.log(raison);
      processus?.arreter();
    };
    // Plus rien depuis inactiviteMs (aucune ligne de Claude Code) : une question dans « À valider » (sauf dans le chat
    // ou pour une tâche confiée, où personne n'attend) ; sans réponse au bout de reponseMs, ou « Arrêter », on arrête.
    let derniereActivite = Date.now();
    let derniereEtape = 'le démarrage';
    /** Claude Code a écrit au moins une ligne : il a démarré, une panne ensuite n'est plus « avant le démarrage ». */
    let demarre = false;
    let enQuestion = false;
    const veille = setInterval(() => {
      // Un outil de Hive en cours (il attend peut-être ta réponse) : ce n'est pas Claude Code qui est inactif.
      if (pont?.occupe()) derniereActivite = Date.now();
      if (enQuestion || arret || Date.now() - derniereActivite < inactiviteMs) return;
      const minutes = Math.round((Date.now() - derniereActivite) / 60_000);
      const constat = `Claude Code ne faisait plus rien depuis ${minutes} min (dernière étape : ${derniereEtape}). Une commande attendait peut-être une saisie au clavier, que personne ne peut faire.`;
      if (!ctx.askUser) return stop(`Arrêté : ${constat}`, true, true);
      enQuestion = true;
      const delai = new AbortController();
      const minuteurReponse = setTimeout(() => delai.abort(), reponseMs);
      const surArret = () => delai.abort();
      ctx.signal.addEventListener('abort', surArret, { once: true });
      askUser({
        runId: ctx.run.id,
        agentId: ctx.agent.id,
        question: `${constat} Faut-il l’arrêter ?`,
        choices: ['Arrêter ce travail', 'Laisser tourner'],
        signal: delai.signal,
        title: `${ctx.agent.name} : Claude Code ne fait plus rien`,
      })
        .catch(() => null)
        .then((reponse) => {
          clearTimeout(minuteurReponse);
          ctx.signal.removeEventListener('abort', surArret);
          enQuestion = false;
          if (reponse === 'Laisser tourner') {
            derniereActivite = Date.now();
            ctx.log('Laissé tourner, à ta demande.');
          } else if (!ctx.signal.aborted) {
            stop(`Arrêté ${reponse ? 'à ta demande' : `sans réponse au bout de ${Math.round(reponseMs / 60_000)} min`} : ${constat}`, true, true);
          }
        });
    }, Math.min(60_000, Math.max(50, Math.floor(inactiviteMs / 4))));
    const minuteur = setTimeout(() => stop(`Durée maximale atteinte (${DUREE_MAX_MIN / 60} h) : Claude Code arrêté.`, true), DUREE_MAX_MIN * 60_000);
    const sonde = setInterval(() => {
      sonderAbonnement().then(
        (usage) => {
          noterAbonnement(usage, ' (vérification en cours de route)');
          const depasse = overLimit(usage);
          if (depasse) stop(`Seuil atteint : ${depasse}. Claude Code arrêté.`, false);
        },
        (error: Error) => ctx.log(`Vérification de l’abonnement impossible : ${error.message}`),
      );
    }, SONDE_MIN * 60_000);
    const surAbandon = () => processus?.arreter();
    ctx.signal.addEventListener('abort', surAbandon, { once: true });
    // Appelé une fois, quand Claude Code a fini ou que la connexion au lanceur est coupée.
    const finirSuivi = () => {
      clearTimeout(minuteur);
      clearInterval(sonde);
      clearInterval(veille);
      ctx.signal.removeEventListener('abort', surAbandon);
      // Réveillé par une tâche de fond, Claude Code envoie un résultat de plus : ses tokens y sont cumulés depuis son
      // démarrage. Seul le dernier compte.
      const dernier = resultat as Extract<Suite, { type: 'resultat' }> | null;
      if (dernier) compterTokens(ctx.run.id, dernier.data.modeles);
    };

    processus = lancerClaude(
      {
        args,
        cwd: espaceDe(ctx.agent.id),
        // Le token passe par l'environnement seulement : ni sur la ligne de commande, ni dans le journal.
        env: envGit({
          CLAUDE_CODE_OAUTH_TOKEN: token,
          DISABLE_AUTOUPDATER: '1',
          // Un outil de Hive peut attendre ta réponse (une commande sur un serveur « avec ton accord ») : 4 h au plus.
          MCP_TOOL_TIMEOUT: String(ATTENTE_OUTIL_MS),
          // Personne au clavier : la convention des outils (npm, pnpm, les tests…), qui ne posent alors plus de question.
          CI: 'true',
          // Ses commandes : 3 min par défaut, 10 au plus (une installation) ; rien ne tourne indéfiniment.
          BASH_DEFAULT_TIMEOUT_MS: String(3 * 60_000),
          BASH_MAX_TIMEOUT_MS: String(10 * 60_000),
        }),
        stdin: travail.tache,
        ...(configMcp ? { fichiers: { 'mcp.json': configMcp } } : {}),
      },
      {
        ligne(ligne) {
          derniereActivite = Date.now();
          demarre = true;
          if (!ligne.trim()) return;
          let message: Message;
          try {
            message = JSON.parse(ligne);
          } catch {
            log('Ligne illisible de Claude Code', { ligne: court(ligne, 500) });
            return;
          }
          for (const suite of lireMessage(message)) {
            if (suite.type === 'journal') {
              log(suite.titre, suite.data, suite.evenement);
              derniereEtape = masquer(suite.titre);
            }
            else if (suite.type === 'arret') stop(suite.raison, suite.erreur);
            else if (suite.type === 'abonnement') {
              saveUsage(suite.usage);
              noterAbonnement(suite.usage);
              const depasse = overLimit(suite.usage);
              if (depasse) stop(`Seuil atteint : ${depasse}. Claude Code arrêté.`, false);
            } else resultat = suite;
          }
        },
        erreur(texte) {
          erreurs = (erreurs + texte).slice(-4000);
        },
        echec(error) {
          finirSuivi();
          // Claude Code n'a pas démarré (absent, lanceur injoignable…) : rien n'a été fait ni consommé. Sinon, la connexion
          // au lanceur a été coupée en plein travail (redéploiement…) : une erreur sur le ticket, pas une panne de départ.
          reject(Object.assign(new Error(masquer(error.message)), { avantDemarrage: !demarre }));
        },
        fin(code) {
          finirSuivi();
          if (ctx.signal.aborted) return reject(new Error('Arrêté à la demande'));
          const fin = arret as { raison: string; erreur: boolean; inactif?: boolean } | null;
          if (fin?.inactif) return reject(Object.assign(new Error(fin.raison), { inactif: true }));
          if (fin) return fin.erreur ? reject(new Error(fin.raison)) : resolve({ texte: fin.raison, prevu: true });
          const final = resultat as Extract<Suite, { type: 'resultat' }> | null;
          if (!final) return reject(new Error(masquer(`Claude Code s’est arrêté sans résultat (code ${code}).${erreurs.trim() ? `\n${erreurs.trim()}` : ''}`)));
          log('Bilan de Claude Code', final.data);
          if (final.ok) resolve({ texte: masquer(final.texte), prevu: false });
          else reject(new Error(masquer(final.texte) || `Claude Code a échoué (${String(final.data.fin)}).`));
        },
      },
    );
    // Arrêté entre-temps : le signal déjà annulé ne préviendrait plus.
    if (ctx.signal.aborted) processus.arreter();
  }).finally(() => pont?.fermer());
}

/** Au-delà, le CLAUDE.md est coupé : il va dans le prompt système à chaque requête. */
const MAX_INSTRUCTIONS = 40_000;

/**
 * Le CLAUDE.md à la racine du projet, s'il y en a un : un vrai fichier, pas un lien (qui pourrait désigner un fichier
 * hors du dépôt, envoyé ensuite à Claude).
 */
export function instructionsProjet(espace: string): string | null {
  const fichier = path.join(espace, 'CLAUDE.md');
  try {
    const stat = fs.lstatSync(fichier);
    if (!stat.isFile()) return null;
    const texte = fs.readFileSync(fichier, 'utf8').trim();
    if (!texte) return null;
    return texte.length > MAX_INSTRUCTIONS ? `${texte.slice(0, MAX_INSTRUCTIONS)}\n\n[… CLAUDE.md coupé : lis la suite dans le fichier]` : texte;
  } catch {
    return null;
  }
}
