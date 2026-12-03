// Le lanceur de Claude Code, dans son conteneur du pod de Hive (voir deploy/README.md, « Claude Code sur le serveur »).
// Hive lui demande de lancer `claude` (POST /lancer) au lieu de le lancer lui-même : Claude Code tourne ainsi loin de
// la base et du coffre de Hive, qu'il ne voit pas. Ce conteneur ne voit que les clones (ESPACES_DIR).
//
// - N'écoute que sur 127.0.0.1 : seuls les conteneurs du pod peuvent l'appeler. Et jamais un navigateur : une page
//   ouverte dans ce conteneur (Claude Code peut se servir d'un Chromium) ne doit pas pouvoir lui envoyer une commande.
//   Un navigateur met toujours l'en-tête Origin sur un POST ; un nom de domaine qui pointerait ici se voit dans Host.
// - Ne lance que `claude`, avec son propre PATH, dans un dossier sous ESPACES_DIR (chemin réel vérifié).
// - Chaque lancement a un dossier privé, dans ce conteneur (hors du volume partagé), effacé à la fin : son HOME neuf et
//   les fichiers que Hive envoie (la configuration du pont, avec son secret). « {{prive}} » dans les arguments et dans
//   ces fichiers le désigne.
// - Répond une enveloppe JSON par ligne : {t:'out',d} (sortie standard, ligne par ligne), {t:'err',d}, {t:'ping'}
//   toutes les 30 s (une connexion muette serait coupée), puis {t:'fin',code} ou {t:'echec',erreur}.
// - « Arrêter » : POST /arreter/<id> (l'id arrive dans la première enveloppe, {t:'debut',id}). Claude Code et ses
//   enfants reçoivent SIGTERM, puis SIGKILL 5 s après ; la réponse ne se termine ({t:'fin'}) qu'une fois le process
//   mort : Hive ne range l'espace de travail qu'ensuite. Une connexion fermée par Hive arrête tout de même façon.
//   Quand Claude Code finit de lui-même, ce qu'il a laissé tourner (un serveur de développement…) est arrêté aussi :
//   son groupe de processus, et tout ce qui porte la marque du lancement dans son environnement (HIVE_LANCEMENT), même
//   dans une autre session (les tâches de fond de Claude Code, le navigateur).
// - POST /commande : la commande de vérification d'un projet (choisie par toi dans Hive), lancée par sh, l'entrée
//   fermée (rien ne peut attendre le clavier), avec un délai au-delà duquel tout est tué ({t:'fin',code:null,delai:true}).
// - Ne journalise jamais le corps des requêtes : il contient le token de l'abonnement.
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const PORT = Number(process.env.PORT ?? 8090);
const ESPACES_DIR = process.env.ESPACES_DIR ?? '/data/espaces';
fs.mkdirSync(ESPACES_DIR, { recursive: true });
const ESPACES = fs.realpathSync(ESPACES_DIR);
const MAX_CORPS = 2 * 1024 * 1024;
const groupes = new Set();
const lancements = new Map();

// Chaque lancement porte HIVE_LANCEMENT=<son id> dans son environnement, hérité par tout ce qu'il lance. Claude Code met
// ses tâches de fond dans leur propre session, Playwright aussi son navigateur : ni le groupe ni la session de Claude Code
// ne les contiennent, cette variable si.
const MARQUE = 'HIVE_LANCEMENT';
const marques = new WeakMap();

/** Les processus qui portent la marque d'un lancement (leur environnement, lisible : ils tournent sous notre utilisateur). */
function marquesDe(id) {
  const marque = `${MARQUE}=${id}`;
  const pids = [];
  for (const nom of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(nom)) continue;
    try {
      if (fs.readFileSync(`/proc/${nom}/environ`, 'utf8').split('\0').includes(marque)) pids.push(Number(nom));
    } catch {
      // fini entre-temps
    }
  }
  return pids;
}

const envoyerSignal = (cible, signal, quoi) => {
  try {
    process.kill(cible, signal);
  } catch (error) {
    // ESRCH : déjà fini. Toute autre erreur (EPERM, ou EACCES quand AppArmor refuse les signaux, voir deploy/README.md)
    // veut dire qu'il tourne encore : à écrire, sinon la panne ne se voit pas.
    if (error.code !== 'ESRCH') console.error(`[lanceur] ${signal} non remis ${quoi} : ${error.code ?? error.message}`);
  }
};
/** Le signal au groupe du lancement, et à chaque processus qui porte sa marque, où qu'il soit. */
const signaler = (enfant, signal) => {
  envoyerSignal(-enfant.pid, signal, `au groupe ${enfant.pid}`);
  const id = marques.get(enfant);
  if (id) for (const pid of marquesDe(id)) envoyerSignal(pid, signal, `au processus ${pid}`);
};
/** SIGTERM au groupe (Claude Code et ce qu'il a lancé), puis SIGKILL s'il vit encore 5 s après. */
const tuer = (enfant) => {
  signaler(enfant, 'SIGTERM');
  setTimeout(() => {
    if (groupes.has(enfant)) signaler(enfant, 'SIGKILL');
  }, 5000).unref();
};

function lire(req) {
  return new Promise((resolve, reject) => {
    let taille = 0;
    const morceaux = [];
    req.on('data', (chunk) => {
      taille += chunk.length;
      if (taille > MAX_CORPS) reject(new Error('Requête trop grosse'));
      else morceaux.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(morceaux).toString('utf8')));
    req.on('error', reject);
  });
}

function dansEspaces(cwd) {
  try {
    const reel = fs.realpathSync(cwd);
    return reel === ESPACES || reel.startsWith(ESPACES + path.sep) ? reel : null;
  } catch {
    return null;
  }
}

/** POST /lancer : Claude Code, sa tâche sur l'entrée standard. POST /commande : sh -c, entrée fermée, avec un délai. */
async function lancer(req, res, commande) {
  let demande;
  try {
    demande = JSON.parse(await lire(req));
  } catch {
    res.writeHead(400).end('Requête illisible');
    return;
  }
  const { cwd, env, stdin, fichiers, delaiMs } = demande ?? {};
  const args = commande ? ['-c', demande?.commande] : demande?.args;
  const dossier = typeof cwd === 'string' ? dansEspaces(cwd) : null;
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string') || !dossier || typeof env !== 'object' || env === null) {
    res.writeHead(400).end('Lancement refusé : arguments ou dossier invalides');
    return;
  }
  res.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store' });
  const envoyer = (enveloppe) => res.write(`${JSON.stringify(enveloppe)}\n`);

  const prive = fs.mkdtempSync(path.join(os.tmpdir(), 'lancement-'));
  const home = path.join(prive, 'home');
  fs.mkdirSync(home);
  for (const [nom, contenu] of Object.entries(fichiers ?? {})) {
    if (typeof contenu === 'string') fs.writeFileSync(path.join(prive, path.basename(nom)), contenu.replaceAll('{{prive}}', prive), { mode: 0o600 });
  }
  let fini = false;
  const terminer = (enveloppe) => {
    if (fini) return;
    fini = true;
    clearInterval(battement);
    fs.rmSync(prive, { recursive: true, force: true });
    envoyer(enveloppe);
    res.end();
  };
  const battement = setInterval(() => envoyer({ t: 'ping' }), 30_000);
  // Hive a déjà raccroché (arrêté entre-temps) : on ne lance rien.
  if (res.destroyed) return terminer({ t: 'fin', code: null });

  const id = crypto.randomUUID();
  const enfant = spawn(commande ? 'sh' : 'claude', args.map((a) => a.replaceAll('{{prive}}', prive)), {
    cwd: dossier,
    env: { ...Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string')), PATH: process.env.PATH, HOME: home, [MARQUE]: id },
    stdio: [commande ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    detached: true,
  });
  marques.set(enfant, id);
  let delaiDepasse = false;
  const minuteur = typeof delaiMs === 'number' ? setTimeout(() => ((delaiDepasse = true), tuer(enfant)), delaiMs) : null;
  groupes.add(enfant);
  lancements.set(id, enfant);
  envoyer({ t: 'debut', id });
  enfant.on('error', (error) => {
    groupes.delete(enfant);
    lancements.delete(id);
    terminer({ t: 'echec', erreur: error.code ?? error.message });
  });
  // Fini : ce qu'il a laissé tourner (son groupe, et tout ce qui porte sa marque) s'arrête avec lui. Sur « exit » et non « close » : un enfant resté
  // en vie garde les tubes ouverts, et « close » n'arriverait jamais.
  enfant.on('exit', () => {
    signaler(enfant, 'SIGTERM');
    setTimeout(() => signaler(enfant, 'SIGKILL'), 5000).unref();
  });
  enfant.stderr.on('data', (chunk) => envoyer({ t: 'err', d: chunk.toString() }));
  readline.createInterface({ input: enfant.stdout }).on('line', (d) => envoyer({ t: 'out', d }));
  enfant.on('close', (code) => {
    if (minuteur) clearTimeout(minuteur);
    groupes.delete(enfant);
    lancements.delete(id);
    terminer({ t: 'fin', code, ...(delaiDepasse ? { delai: true } : {}) });
  });
  // Hive a fermé la connexion (Hive redémarre, ou l'arrêt demandé n'a pas abouti) : on arrête tout.
  res.on('close', () => {
    if (!fini) tuer(enfant);
  });
  if (res.destroyed) tuer(enfant);
  if (enfant.stdin) {
    enfant.stdin.on('error', () => undefined);
    enfant.stdin.end(typeof stdin === 'string' ? stdin : '');
  }
}

/** Un autre conteneur du pod, pas une page web : ni Origin, et une adresse locale dans Host. */
const depuisLePod = (req) => req.headers.origin === undefined && /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? '');

const serveur = http.createServer((req, res) => {
  if (!depuisLePod(req)) {
    res.writeHead(403).end();
  } else if (req.method === 'POST' && (req.url === '/lancer' || req.url === '/commande')) {
    lancer(req, res, req.url === '/commande').catch((error) => {
      if (!res.headersSent) res.writeHead(500).end(String(error?.message ?? error));
      else res.end();
    });
  } else if (req.method === 'POST' && req.url?.startsWith('/arreter/')) {
    const enfant = lancements.get(req.url.slice('/arreter/'.length));
    if (enfant) tuer(enfant);
    res.writeHead(enfant ? 204 : 404).end();
  } else if (req.method === 'GET' && req.url === '/version') {
    execFile('claude', ['--version'], { timeout: 15_000 }, (error, stdout) => {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ version: error ? null : stdout.trim() }));
    });
  } else {
    res.writeHead(404).end();
  }
});
// Aucun délai côté serveur : une tâche peut durer des heures (le battement garde la connexion vivante).
serveur.requestTimeout = 0;
serveur.headersTimeout = 60_000;
serveur.listen(PORT, '127.0.0.1', () => console.log(`Lanceur de Claude Code : 127.0.0.1:${serveur.address().port}, espaces ${ESPACES}`));

// Arrêt du conteneur : les Claude Code en cours (et leurs enfants) sont tués, puis on sort.
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.once(signal, () => {
    groupes.forEach(tuer);
    serveur.close();
    setTimeout(() => process.exit(0), 1500).unref();
  });
}
