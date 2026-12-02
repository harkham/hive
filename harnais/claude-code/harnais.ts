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
import readline from 'node:readline';
import { claudeCodeToken, overLimit, saveUsage, getUsage, usageFromRateLimit } from '../../src/core/claude-code.ts';
import { envGit, espaceDe, preparer, terminer, type Bilan, type Preparation } from '../../src/core/espaces.ts';
import { defineHarness, type AgentContext } from '../../src/sdk.ts';

/** Au-delà, Claude Code est arrêté (une attente de ton accord sur un serveur peut durer jusqu'à 4 heures). */
const DUREE_MAX_MIN = 5 * 60;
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
export function ligneAbonnement(usage: NonNullable<ReturnType<typeof usageFromRateLimit>>): string {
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
    const token = claudeCodeToken();
    if (!token) throw new Error('Pas de token d’abonnement Claude Code : ajoute-le dans Développement (créé avec « claude setup-token »).');
    if (occupes.has(ctx.agent.id)) throw new Error('Claude Code travaille déjà sur ce projet : réessaie quand il aura fini.');
    occupes.add(ctx.agent.id);
    try {
      const simulation = ctx.run.dryRun;
      const preparation = simulation ? null : await preparer(ctx.agent.id, ctx.run.id, null);
      if (preparation?.recupere) ctx.log(`Travail d’une exécution interrompue rangé sur ${preparation.recupere}`);
      if (preparation) ctx.log(`Branche ${preparation.branche}, depuis ${preparation.base}`);
      let texte: string;
      let bilan: Bilan | null = null;
      try {
        texte = await lancer(ctx, token, preparation);
      } finally {
        if (preparation) {
          bilan = await terminer(ctx.agent.id, preparation);
          ctx.log(bilan.branche ? `${bilan.commits} commit${bilan.commits > 1 ? 's' : ''} sur ${bilan.branche}` : 'Aucune modification : branche supprimée', bilan);
        }
      }
      return [texte, bilan?.branche ? `Branche ${bilan.branche} : ${bilan.commits} commit${bilan.commits > 1 ? 's' : ''}${bilan.enCours ? ' (dont le travail en cours, commité par Hive)' : ''}.` : null]
        .filter(Boolean)
        .join('\n\n');
    } finally {
      occupes.delete(ctx.agent.id);
    }
  },
});

/** Lance Claude Code et suit son flux jusqu'au bout ; renvoie sa réponse finale (ou la raison d'un arrêt prévu). */
function lancer(ctx: AgentContext, token: string, preparation: Preparation | null): Promise<string> {
  const consignes = [
    ctx.instructions().trim(),
    'Tu travailles pour Hive, sans personne pour te répondre en direct : ne pose pas de question, fais au mieux et dis-le dans ta réponse finale.',
    preparation
      ? `Tu es sur la branche ${preparation.branche}, créée pour toi. Commite ton travail avec des messages clairs. Ne change pas de branche et ne pousse rien : Hive s'en charge.`
      : 'Simulation : ne modifie aucun fichier et ne commite rien. Décris ce que tu ferais.',
    'Ta réponse finale, en français et en quelques lignes : ce que tu as fait, ce qui reste à faire, ce qui a posé problème.',
  ]
    .filter(Boolean)
    .join('\n\n');
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--verbose',
    '--model', ctx.settings.model,
    '--effort', ctx.settings.effort,
    '--append-system-prompt', consignes,
    '--allowedTools', ...(preparation ? OUTILS : OUTILS_SIMULATION),
    '--disallowedTools', ...INTERDITS,
  ];

  return new Promise((resolve, reject) => {
    surveillerSortie();
    // Le token passe par l'environnement seulement : ni sur la ligne de commande, ni dans le journal.
    const enfant = spawn('claude', args, {
      cwd: espaceDe(ctx.agent.id),
      env: envGit({ CLAUDE_CODE_OAUTH_TOKEN: token, DISABLE_AUTOUPDATER: '1' }),
      stdio: ['pipe', 'pipe', 'pipe'],
      detached: true,
    });
    enfants.add(enfant);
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
    const surAbandon = () => tuer(enfant);
    ctx.signal.addEventListener('abort', surAbandon, { once: true });

    enfant.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(minuteur);
      enfants.delete(enfant);
      ctx.signal.removeEventListener('abort', surAbandon);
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
        ctx.log('Ligne illisible de Claude Code', { ligne: court(ligne, 500) });
        return;
      }
      for (const suite of lireMessage(message)) {
        if (suite.type === 'journal') ctx.log(suite.titre, suite.data);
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
      clearTimeout(minuteur);
      enfants.delete(enfant);
      ctx.signal.removeEventListener('abort', surAbandon);
      if (ctx.signal.aborted) return reject(new Error('Arrêté à la demande'));
      const fin = arret as { raison: string; erreur: boolean } | null;
      if (fin) return fin.erreur ? reject(new Error(fin.raison)) : resolve(fin.raison);
      const final = resultat as Extract<Suite, { type: 'resultat' }> | null;
      if (!final) return reject(new Error(`Claude Code s’est arrêté sans résultat (code ${code}).${erreurs.trim() ? `\n${erreurs.trim()}` : ''}`));
      ctx.log('Bilan de Claude Code', final.data);
      if (final.ok) resolve(final.texte);
      else reject(new Error(final.texte || `Claude Code a échoué (${String(final.data.fin)}).`));
    });
    enfant.stdin.end(ctx.task);
  });
}
