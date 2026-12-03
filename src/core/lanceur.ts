// Lancer Claude Code : directement (en local), ou en le demandant au lanceur de son conteneur (sur le serveur,
// config.claudeCodeLanceur, voir deploy/claude-code/lanceur.mjs). Dans les deux cas, le même résultat : les lignes de
// sa sortie standard une à une, sa sortie d'erreur, sa fin, et de quoi l'arrêter.
//
// Chaque lancement a un dossier privé, effacé ensuite : HOME neuf (rien d'une exécution n'atteint la suivante) et les
// fichiers demandés (la configuration du pont MCP, avec son secret). « {{prive}} » dans les arguments et dans ces
// fichiers désigne ce dossier. En local, il est dans data/lancements ; avec le lanceur, dans le conteneur de Claude Code, hors du volume
// partagé.
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { config } from '../config.ts';

export interface Lancement {
  args: string[];
  cwd: string;
  /** L'environnement complet (PATH et HOME exceptés : ceux du lanceur, et le HOME neuf). */
  env: Record<string, string>;
  /** Ce que Claude Code lit sur son entrée standard (la tâche). */
  stdin: string;
  /** Des fichiers à écrire dans le dossier privé du lancement : { nom: contenu }. */
  fichiers?: Record<string, string>;
}

export interface Suivi {
  ligne(ligne: string): void;
  erreur(texte: string): void;
  /** La fin du process (code de sortie, null s'il a été tué ; delai : tué parce qu'il a dépassé son délai). */
  fin(code: number | null, delai?: boolean): void;
  /** Le lancement n'a pas pu se faire (Claude Code absent, lanceur injoignable…). */
  echec(error: Error): void;
}

export const PAS_INSTALLE = 'Claude Code n’est pas installé ici : commande « claude » introuvable.';

const PRIVE = '{{prive}}';

/** Lance Claude Code ; renvoie de quoi l'arrêter. Suivi.fin ou Suivi.echec est appelé une seule fois. */
export function lancerClaude(lancement: Lancement, suivi: Suivi): { arreter(): void } {
  return config.claudeCodeLanceur
    ? parLanceur(config.claudeCodeLanceur, '/lancer', lancement, suivi)
    : enLocal({ programme: 'claude', args: lancement.args, stdin: lancement.stdin, cwd: lancement.cwd, env: lancement.env, fichiers: lancement.fichiers }, suivi);
}

/**
 * Lance une commande shell dans l'espace de travail (la vérification d'un projet), au même endroit que Claude Code :
 * l'entrée fermée (rien ne peut attendre le clavier), tuée avec ses enfants au-delà de delaiMs.
 */
export function lancerCommande(c: { cwd: string; commande: string; env: Record<string, string>; delaiMs: number }, suivi: Suivi): { arreter(): void } {
  return config.claudeCodeLanceur
    ? parLanceur(config.claudeCodeLanceur, '/commande', c, suivi)
    : enLocal({ programme: 'sh', args: ['-c', c.commande], stdin: null, cwd: c.cwd, env: c.env, delaiMs: c.delaiMs }, suivi);
}

// ---- En local

const enfants = new Set<ChildProcess>();
let sortieSurveillee = false;
const signaler = (enfant: ChildProcess, signal: NodeJS.Signals) => {
  try {
    if (enfant.pid) process.kill(-enfant.pid, signal);
  } catch (error) {
    // ESRCH : le groupe est déjà fini. Toute autre erreur veut dire qu'il tourne encore : à écrire.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH') console.error(`[lanceur] ${signal} non remis au groupe ${enfant.pid} : ${code ?? error}`);
  }
};
/** SIGTERM au groupe (Claude Code et ce qu'il a lancé), puis SIGKILL s'il vit encore 5 s après. */
const tuer = (enfant: ChildProcess) => {
  signaler(enfant, 'SIGTERM');
  setTimeout(() => {
    if (enfants.has(enfant)) signaler(enfant, 'SIGKILL');
  }, 5000).unref();
};

interface LancementLocal {
  programme: string;
  args: string[];
  /** null : entrée fermée. */
  stdin: string | null;
  cwd: string;
  env: Record<string, string>;
  fichiers?: Record<string, string>;
  delaiMs?: number;
}

function enLocal(lancement: LancementLocal, suivi: Suivi): { arreter(): void } {
  // Un dossier absent ferait dire « commande introuvable » à spawn : on le dit tel quel.
  if (!fs.existsSync(lancement.cwd)) {
    queueMicrotask(() => suivi.echec(new Error(`Dossier introuvable : ${lancement.cwd}`)));
    return { arreter: () => undefined };
  }
  // Détachés, ils survivraient à Hive : arrêtés avec lui.
  if (!sortieSurveillee) {
    sortieSurveillee = true;
    process.on('exit', () => enfants.forEach((e) => signaler(e, 'SIGKILL')));
  }
  const racine = path.join(config.dataDir, 'lancements');
  fs.mkdirSync(racine, { recursive: true, mode: 0o700 });
  const prive = fs.mkdtempSync(path.join(racine, 'l-'));
  const home = path.join(prive, 'home');
  fs.mkdirSync(home);
  for (const [nom, contenu] of Object.entries(lancement.fichiers ?? {})) fs.writeFileSync(path.join(prive, path.basename(nom)), contenu.replaceAll(PRIVE, prive), { mode: 0o600 });
  const effacer = () => fs.rmSync(prive, { recursive: true, force: true });

  let fini = false;
  const terminer = (fn: () => void) => {
    if (fini) return;
    fini = true;
    effacer();
    fn();
  };
  const enfant = spawn(lancement.programme, lancement.args.map((a) => a.replaceAll(PRIVE, prive)), {
    cwd: lancement.cwd,
    env: { ...lancement.env, PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: home },
    stdio: [lancement.stdin === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    detached: true,
  });
  enfants.add(enfant);
  let delaiDepasse = false;
  const minuteur = lancement.delaiMs ? setTimeout(() => ((delaiDepasse = true), tuer(enfant)), lancement.delaiMs) : null;
  enfant.on('error', (error: NodeJS.ErrnoException) => {
    if (minuteur) clearTimeout(minuteur);
    enfants.delete(enfant);
    terminer(() => suivi.echec(error.code === 'ENOENT' && lancement.programme === 'claude' ? new Error(PAS_INSTALLE) : error));
  });
  enfant.stderr!.on('data', (chunk: Buffer) => suivi.erreur(chunk.toString()));
  const lignes = readline.createInterface({ input: enfant.stdout! });
  lignes.on('line', (ligne) => suivi.ligne(ligne));
  enfant.on('close', (code) => {
    if (minuteur) clearTimeout(minuteur);
    enfants.delete(enfant);
    terminer(() => suivi.fin(code, delaiDepasse));
  });
  if (enfant.stdin) {
    enfant.stdin.on('error', () => undefined);
    enfant.stdin.end(lancement.stdin ?? '');
  }
  return { arreter: () => tuer(enfant) };
}

// ---- Par le lanceur de son conteneur (une enveloppe JSON par ligne, un battement toutes les 30 s)

/**
 * « Arrêter » passe par une demande au lanceur (POST /arreter/<id>) : la connexion reste ouverte jusqu'à ce que
 * Claude Code soit vraiment mort ({t:'fin'}), pour que Hive ne range l'espace de travail qu'ensuite. Si la demande
 * échoue, ou si rien ne vient en 20 s, Hive raccroche (le lanceur tue alors tout de même).
 */
function parLanceur(base: string, chemin: '/lancer' | '/commande', lancement: object, suivi: Suivi): { arreter(): void } {
  const abandon = new AbortController();
  let id: string | null = null;
  let arretDemande = false;
  const demanderArret = () => {
    arretDemande = true;
    if (!id) return; // envoyé dès que l'id arrive
    fetch(`${base}/arreter/${id}`, { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => abandon.abort());
    setTimeout(() => abandon.abort(), 20_000).unref();
  };
  let fini = false;
  const terminer = (fn: () => void) => {
    if (fini) return;
    fini = true;
    fn();
  };
  void (async () => {
    try {
      const response = await fetch(`${base}${chemin}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(lancement),
        signal: abandon.signal,
      });
      if (!response.ok || !response.body) throw new Error(`Le lanceur de Claude Code refuse : ${response.status} ${await response.text().catch(() => '')}`.trim());
      const decoder = new TextDecoder();
      let reste = '';
      for await (const chunk of response.body) {
        reste += decoder.decode(chunk, { stream: true });
        let n: number;
        while ((n = reste.indexOf('\n')) >= 0) {
          const ligne = reste.slice(0, n);
          reste = reste.slice(n + 1);
          if (!ligne) continue;
          const enveloppe = JSON.parse(ligne) as { t: string; d?: string; code?: number | null; erreur?: string; delai?: boolean };
          if (enveloppe.t === 'debut') {
            id = enveloppe.d ?? (enveloppe as { id?: string }).id ?? null;
            if (arretDemande) demanderArret();
          } else if (enveloppe.t === 'out') suivi.ligne(enveloppe.d ?? '');
          else if (enveloppe.t === 'err') suivi.erreur(enveloppe.d ?? '');
          else if (enveloppe.t === 'echec') return terminer(() => suivi.echec(new Error(enveloppe.erreur === 'ENOENT' ? PAS_INSTALLE : `Lancement impossible : ${enveloppe.erreur}`)));
          else if (enveloppe.t === 'fin') return terminer(() => suivi.fin(enveloppe.code ?? null, enveloppe.delai === true));
        }
      }
      terminer(() => suivi.echec(new Error('Le lanceur de Claude Code a coupé la connexion avant la fin (redémarré ?).')));
    } catch (error) {
      // Arrêté à la demande : le lanceur tue Claude Code en voyant la connexion fermée.
      if (abandon.signal.aborted) return terminer(() => suivi.fin(null));
      terminer(() => suivi.echec(new Error(`Le lanceur de Claude Code ne répond pas (${error instanceof Error ? error.message : String(error)}).`)));
    }
  })();
  return { arreter: demanderArret };
}

/** La version de Claude Code (« 2.1.334 (Claude Code) »), ou null s'il n'est pas là (ni le lanceur). */
export function versionClaude(): Promise<string | null> {
  if (config.claudeCodeLanceur) {
    return fetch(`${config.claudeCodeLanceur}/version`, { signal: AbortSignal.timeout(10_000) })
      .then(async (r) => (r.ok ? ((await r.json()) as { version: string | null }).version : null))
      .catch(() => null);
  }
  return new Promise((resolve) => execFile('claude', ['--version'], { timeout: 15_000 }, (error, stdout) => resolve(error ? null : stdout.trim())));
}
