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
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { claudeCodeToken, overLimit, saveUsage, getUsage, sonderAbonnement, usageFromRateLimit } from '../../src/core/claude-code.ts';
import { envGit, espaceDe, espacePret, git, homeJetable, pousser, preparer, terminer, type AccesGithub, type Bilan, type Preparation } from '../../src/core/espaces.ts';
import { githubToken, openPullRequest } from '../../src/core/github.ts';
import { dossierPonts, ouvrirPont, outilsPont } from '../../src/core/pont-mcp.ts';
import { depotDe } from '../../src/core/projets.ts';
import { defineHarness, type AgentContext } from '../../src/sdk.ts';

/** Au-delà, Claude Code est arrêté (une attente de ton accord sur un serveur peut durer jusqu'à 4 heures). */
const DUREE_MAX_MIN = 5 * 60;
/**
 * Pendant le travail, Hive redemande où en est l'abonnement à cet intervalle (une requête minuscule) : Claude Code ne
 * le dit lui-même qu'au début, et une longue tâche pourrait sinon dépasser le seuil.
 */
const SONDE_MIN = 10;
/** Ce qu'un outil de Hive peut durer pour Claude Code : une commande « avec ton accord » attend ta réponse 4 h au plus. */
const ATTENTE_OUTIL_MS = 4.25 * 3600_000;
/** Ce que Claude Code peut faire sans demander. En headless, tout le reste est refusé (et noté dans le journal). */
const OUTILS = ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash(git:*)', 'Bash(npm:*)', 'Bash(ls:*)'];
const OUTILS_SIMULATION = ['Read', 'Glob', 'Grep', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(ls:*)'];
/** Hive gère les branches et pousse lui-même. */
const INTERDITS = ['Bash(git push:*)', 'Bash(git switch:*)', 'Bash(git checkout:*)', 'Bash(git remote:*)', 'Bash(git config:*)'];

// ---- Ce que dit Claude Code (une ligne de --output-format stream-json), traduit pour le journal

/** Ce que le harnais fait d'un message : l'écrire au journal, arrêter Claude Code, ou retenir son résultat. */
export type Suite =
  | { type: 'journal'; titre: string; data?: unknown }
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
        if (bloc.type === 'tool_use') {
          const detail = bloc.input?.command ?? bloc.input?.file_path ?? bloc.input?.pattern ?? bloc.input?.description;
          suites.push({ type: 'journal', titre: `${bloc.name}${detail ? ` : ${extrait(String(detail), 120)}` : ''}`, data: bloc.input });
        }
      }
      return suites;
    }
    case 'user':
      return (Array.isArray(message.message?.content) ? message.message.content : [])
        .filter((bloc: Message) => bloc.type === 'tool_result')
        .map((bloc: Message): Suite => ({ type: 'journal', titre: bloc.is_error ? 'Résultat : erreur' : 'Résultat', data: { resultat: court(texteDe(bloc.content)) } }));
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

// ---- Les process de Claude Code : arrêtés avec Hive (sinon, détachés, ils continueraient sans surveillance)

const enfants = new Set<ChildProcess>();
let sortieSurveillee = false;
const tuer = (enfant: ChildProcess) => {
  try {
    if (enfant.pid) process.kill(-enfant.pid, 'SIGTERM');
  } catch {
    // déjà fini
  }
};
function surveillerSortie() {
  if (sortieSurveillee) return;
  sortieSurveillee = true;
  process.on('exit', () => enfants.forEach(tuer));
}

/** Un seul Claude Code à la fois par projet (un lancement à la main pendant un lancement planifié). */
const occupes = new Set<string>();

// ---- La boucle

export default defineHarness({
  name: 'Claude Code',
  description:
    'Confie la tâche à Claude Code (headless, avec ton abonnement) sur le dépôt de l’agent : il travaille sur sa propre branche et commite. S’arrête au seuil d’abonnement choisi dans Développement.',
  tools: [],
  defaults: {
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    task: 'Lis CLAUDE.md, puis fais la prochaine tâche du projet.',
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
      const simulation = ctx.run.dryRun;
      // Le dépôt GitHub retenu à la connexion du projet, et le jeton : sans eux, le travail reste dans l'espace.
      const depot = depotDe(ctx.agent.id);
      const jeton = githubToken();
      const github: AccesGithub | null = depot && jeton ? { repo: depot.repo, defaultBranch: depot.defaultBranch, token: jeton } : null;
      if (depot && !jeton) ctx.log('Pas de jeton GitHub : la branche restera dans l’espace de travail, sans pull request.');
      const preparation = simulation ? null : await preparer(ctx.agent.id, ctx.run.id, github);
      if (preparation?.recupere) ctx.log(`Travail d’une exécution interrompue rangé sur ${preparation.recupere}`);
      if (preparation?.avertissement) ctx.log(preparation.avertissement);
      if (preparation) ctx.log(`Branche ${preparation.branche}, depuis ${preparation.base}`);
      let texte: string;
      let bilan: Bilan | null = null;
      try {
        texte = await lancer(ctx, token, preparation);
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
        if (github) lignes.push(await publier(ctx, github, bilan.branche, bilan, texte));
      }
      return lignes.join('\n\n');
    } finally {
      occupes.delete(ctx.agent.id);
    }
  },
});

/** Pousse la branche et ouvre sa pull request : c'est là que tu relis et décides. Renvoie la ligne du résultat. */
async function publier(ctx: AgentContext, github: AccesGithub, branche: string, bilan: Bilan, texte: string): Promise<string> {
  try {
    await pousser(ctx.agent.id, branche, github);
    ctx.log(`Branche poussée sur ${github.repo}`);
    const sujets = (await git(espaceDe(ctx.agent.id), ['log', '--format=%s', `origin/${github.defaultBranch}..${branche}`])).split('\n').filter(Boolean);
    const titre = sujets.length === 1 ? sujets[0]! : extrait(ctx.task, 100);
    const pr = await openPullRequest({
      repo: github.repo,
      head: branche,
      base: github.defaultBranch,
      title: titre,
      body: `${texte}\n\n---\n${bilan.commits} commit${bilan.commits > 1 ? 's' : ''}, fait${bilan.commits > 1 ? 's' : ''} par Claude Code depuis Hive (exécution n°${ctx.run.id} de ${ctx.agent.name}).\n\n\`\`\`\n${bilan.stat}\n\`\`\``,
    });
    ctx.log(`Pull request n°${pr.number} ouverte`, pr);
    return `Pull request : ${pr.url}`;
  } catch (error) {
    // Le travail n'est pas perdu : la branche reste dans l'espace de travail.
    const message = error instanceof Error ? error.message : String(error);
    ctx.log(`Publication sur GitHub impossible : ${message}`);
    return `Publication sur GitHub impossible (${message}) : la branche reste dans l’espace de travail.`;
  }
}

/** Lance Claude Code et suit son flux jusqu'au bout ; renvoie sa réponse finale (ou la raison d'un arrêt prévu). */
function lancer(ctx: AgentContext, token: string, preparation: Preparation | null): Promise<string> {
  // Arrêté pendant la préparation (git fetch…) : on ne lance rien (le signal déjà annulé ne préviendrait plus).
  ctx.signal.throwIfAborted();
  // Ce que Claude Code affiche peut contenir son environnement (un « npm run env ») : le token et le secret du pont
  // sont masqués dans tout ce que Hive garde (journal, résultat) ou publie (pull request).
  const secrets = [token];
  const masquer = (texte: string) => secrets.reduce((t, s) => t.replaceAll(s, '[secret masqué]'), texte);
  const log = (titre: string, data?: unknown) => ctx.log(masquer(titre), data === undefined ? undefined : JSON.parse(masquer(JSON.stringify(data))));
  const projet = instructionsProjet(espaceDe(ctx.agent.id));
  const consignes = [
    ctx.instructions().trim(),
    projet ? `Les instructions du projet (son CLAUDE.md, lu pour toi par Hive) :\n\n${projet}` : null,
    'Tu travailles pour Hive, sans personne pour te répondre en direct : ne pose pas de question, fais au mieux et dis-le dans ta réponse finale.',
    preparation
      ? `Tu es sur la branche ${preparation.branche}, créée pour toi. Commite ton travail avec des messages clairs. Ne change pas de branche et ne pousse rien : Hive s'en charge.`
      : 'Simulation : ne modifie aucun fichier et ne commite rien. Décris ce que tu ferais.',
    'Ta réponse finale, en français et en quelques lignes : ce que tu as fait, ce qui reste à faire, ce qui a posé problème.',
  ]
    .filter(Boolean)
    .join('\n\n');
  // Les outils de Hive activés pour l'agent (carnet, serveurs…), par le pont MCP de cette exécution. Le fichier de
  // configuration (avec le secret du pont) est hors des espaces de travail, et disparaît avec l'exécution.
  const pont = ouvrirPont(ctx);
  if (pont) secrets.push(pont.secret);
  if (!pont && outilsPont(ctx).length > 0) ctx.log('Outils de Hive indisponibles pour Claude Code : Hive ne tourne pas en serveur (lancé depuis le terminal).');
  const configMcp = pont ? path.join(dossierPonts(), `${ctx.run.id}.json`) : null;
  if (pont && configMcp) {
    // timeout : Claude Code abandonne un outil resté silencieux 5 minutes ; celui de Hive peut attendre ta réponse.
    const hive = { type: 'http', url: pont.url, headers: { Authorization: `Bearer ${pont.secret}` }, timeout: ATTENTE_OUTIL_MS };
    fs.writeFileSync(configMcp, JSON.stringify({ mcpServers: { hive } }), { mode: 0o600 });
    ctx.log(`Outils de Hive pour Claude Code : ${pont.outils.map((o) => o.name).join(', ')}`);
  }
  const home = homeJetable(`${ctx.agent.id}-${ctx.run.id}`);
  const fermerPont = () => {
    pont?.fermer();
    if (configMcp) fs.rmSync(configMcp, { force: true });
    home.effacer();
  };
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', ctx.settings.model,
    '--effort', ctx.settings.effort,
    '--append-system-prompt', consignes,
    // Pas les réglages du dépôt (.claude/settings.json) : ils pourraient ajouter des hooks, des permissions, ou envoyer
    // le token ailleurs (ANTHROPIC_BASE_URL). Le HOME de l'agent est vide : rien d'autre n'est chargé. Revers : Claude
    // Code ne lit plus le CLAUDE.md lui-même, Hive le lui donne (plus haut).
    '--setting-sources', 'user',
    // Seulement le pont de Hive : pas les serveurs MCP qu'un .mcp.json du dépôt déclarerait.
    '--strict-mcp-config',
    ...(configMcp ? ['--mcp-config', configMcp] : []),
    // mcp__hive : Hive applique lui-même les niveaux d'accès de ses outils (et la simulation).
    '--allowedTools', ...(preparation ? OUTILS : OUTILS_SIMULATION), ...(pont ? ['mcp__hive'] : []),
    '--disallowedTools', ...INTERDITS,
  ];

  return new Promise<string>((resolve, reject) => {
    surveillerSortie();
    // Le token passe par l'environnement seulement : ni sur la ligne de commande, ni dans le journal.
    const enfant = spawn('claude', args, {
      cwd: espaceDe(ctx.agent.id),
      env: envGit({
        HOME: home.chemin,
        CLAUDE_CODE_OAUTH_TOKEN: token,
        DISABLE_AUTOUPDATER: '1',
        // Un outil de Hive peut attendre ta réponse (une commande sur un serveur « avec ton accord ») : 4 h au plus.
        MCP_TOOL_TIMEOUT: String(ATTENTE_OUTIL_MS),
      }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    enfants.add(enfant);
    if (ctx.signal.aborted) tuer(enfant);
    let arret: { raison: string; erreur: boolean } | null = null;
    let resultat: Extract<Suite, { type: 'resultat' }> | null = null;
    let erreurs = '';
    const stop = (raison: string, erreur: boolean) => {
      if (arret) return;
      arret = { raison, erreur };
      ctx.log(raison);
      tuer(enfant);
    };
    const minuteur = setTimeout(() => stop(`Durée maximale atteinte (${DUREE_MAX_MIN / 60} h) : Claude Code arrêté.`, true), DUREE_MAX_MIN * 60_000);
    const sonde = setInterval(() => {
      sonderAbonnement().then(
        (usage) => {
          ctx.log(`${ligneAbonnement(usage)} (vérification en cours de route)`, usage);
          const depasse = overLimit(usage);
          if (depasse) stop(`Seuil atteint : ${depasse}. Claude Code arrêté.`, false);
        },
        (error: Error) => ctx.log(`Vérification de l’abonnement impossible : ${error.message}`),
      );
    }, SONDE_MIN * 60_000);
    const finirSuivi = () => {
      clearTimeout(minuteur);
      clearInterval(sonde);
      enfants.delete(enfant);
      ctx.signal.removeEventListener('abort', surAbandon);
    };
    const surAbandon = () => tuer(enfant);
    ctx.signal.addEventListener('abort', surAbandon, { once: true });

    enfant.on('error', (error: NodeJS.ErrnoException) => {
      finirSuivi();
      reject(error.code === 'ENOENT' ? new Error('Claude Code n’est pas installé ici : commande « claude » introuvable.') : error);
    });
    enfant.stderr.on('data', (chunk: Buffer) => {
      erreurs = (erreurs + chunk.toString()).slice(-4000);
    });
    readline.createInterface({ input: enfant.stdout }).on('line', (ligne) => {
      if (!ligne.trim()) return;
      let message: Message;
      try {
        message = JSON.parse(ligne);
      } catch {
        log('Ligne illisible de Claude Code', { ligne: court(ligne, 500) });
        return;
      }
      for (const suite of lireMessage(message)) {
        if (suite.type === 'journal') log(suite.titre, suite.data);
        else if (suite.type === 'arret') stop(suite.raison, suite.erreur);
        else if (suite.type === 'abonnement') {
          saveUsage(suite.usage);
          ctx.log(ligneAbonnement(suite.usage), suite.usage);
          const depasse = overLimit(suite.usage);
          if (depasse) stop(`Seuil atteint : ${depasse}. Claude Code arrêté.`, false);
        } else resultat = suite;
      }
    });
    enfant.on('close', (code) => {
      finirSuivi();
      if (ctx.signal.aborted) return reject(new Error('Arrêté à la demande'));
      const fin = arret as { raison: string; erreur: boolean } | null;
      if (fin) return fin.erreur ? reject(new Error(fin.raison)) : resolve(fin.raison);
      const final = resultat as Extract<Suite, { type: 'resultat' }> | null;
      if (!final) return reject(new Error(masquer(`Claude Code s’est arrêté sans résultat (code ${code}).${erreurs.trim() ? `\n${erreurs.trim()}` : ''}`)));
      log('Bilan de Claude Code', final.data);
      if (final.ok) resolve(masquer(final.texte));
      else reject(new Error(masquer(final.texte) || `Claude Code a échoué (${String(final.data.fin)}).`));
    });
    enfant.stdin.end(ctx.task);
  }).finally(fermerPont);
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
