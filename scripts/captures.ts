// Les captures du README (docs/*.jpg), refaites en une commande :
//   npm run captures
// Sur un Hive jetable : un dossier temporaire (effacé à la fin), les données inventées de captures-donnees.ts et un faux
// Claude, donc rien n'est facturé ni envoyé. L'interface est d'abord reconstruite (web/dist, ce que sert le serveur),
// puis Chrome sans écran, piloté par son protocole de débogage, photographie chaque page et assemble les planches du
// téléphone. Il faut Google Chrome, ou CHROME=<chemin> pour un autre (Chromium). Les ports 3999 (Hive), 8766 (faux
// Claude) et 9341 (Chrome) doivent être libres. docs/ n'est modifié qu'à la fin, si toutes les captures ont réussi.
//
// Les pages et leur cadrage sont dans les listes plus bas : une page qui grandit se règle là.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const racine = path.resolve(import.meta.dirname, '..');
const PORT_HIVE = 3999;
const PORT_CLAUDE = 8766;
const PORT_CHROME = 9341;
const ADRESSE = `http://localhost:${PORT_HIVE}`;
const MOT_DE_PASSE = 'captures-de-hive';
// Les images du README : 1600 px de large pour les pages, 1500 pour les planches du téléphone.
const LARGEUR_PAGE = 1600;
const LARGEUR_PLANCHE = 1500;

// L'interface telle qu'elle est dans le dépôt : une version construite plus tôt montrerait d'anciens écrans.
execFileSync(process.execPath, [path.join(racine, 'node_modules/vite/bin/vite.js'), 'build', '--config', 'web/vite.config.ts', '--logLevel', 'warn'], {
  cwd: racine,
  stdio: 'inherit',
});

const donnees = fs.mkdtempSync(path.join(os.tmpdir(), 'hive-captures-'));
const images = path.join(donnees, 'images');
fs.mkdirSync(images);
// Posé avant le premier import de src/ (la configuration se lit à l'import), et avant le .env du dépôt, qui ne
// remplace pas une variable déjà là : ni vraie clé ni vraies données.
Object.assign(process.env, {
  DATA_DIR: donnees,
  PORT: String(PORT_HIVE),
  HIVE_URL: ADRESSE,
  ANTHROPIC_API_KEY: '',
  ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT_CLAUDE}`,
});

const { DELAI_FAUX_SERVEUR, fauxServeurClaude, remplir } = await import('./captures-donnees.ts');
await fauxServeurClaude(PORT_CLAUDE);
const { setPassword } = await import('../src/core/auth.ts');
await setPassword(MOT_DE_PASSE);
await import('../src/server.ts');
const ids = await remplir();

// ---- Ce qu'on photographie. Une page : le bureau, en JPEG dans docs/. Un écran : le téléphone, pour une planche.
interface Capture {
  nom: string;
  route: string;
  largeur: number;
  hauteur: number;
  telephone?: boolean;
  theme?: 'dark' | 'light';
  palette?: string;
  /** La conversation vocale : le réglage du faux micro (captures-faux-micro.js), et le bouton qui l'ouvre. */
  voix?: string;
  /** Le temps laissé à la page avant la photo (après l'ouverture de la conversation vocale, s'il y en a une). */
  attente?: number;
}
const page = (nom: string, route: string, hauteur: number): Capture => ({ nom, route, largeur: 1280, hauteur });
const ecran = (nom: string, route: string, autre: Partial<Capture> = {}): Capture => ({ nom, route, largeur: 390, hauteur: 844, telephone: true, ...autre });

const pages = [
  page('chat', `#/chat/${ids.conversation}`, 1300),
  page('agents', '#/', 740),
  page('execution', `#/runs/${ids.veille}`, 720),
  page('validations', '#/validations', 800),
  page('scenario', `#/scenario-runs/${ids.scenarioRun}`, 820),
  page('carnet', '#/carnet', 760),
  page('outils', '#/agents/veille/outils', 760),
];
// La question dite à Hive, mot à mot. Elle n'est envoyée (finir) que pour les deux derniers écrans : chaque envoi crée
// une conversation et des exécutions, c'est pourquoi la voix passe en dernier (le menu compte les exécutions du jour).
const question = "window.__voix.mots = 'Combien j’ai dépensé en sorties ce mois-ci ?'.split(' ');";
const envoyee = `${question} window.__voix.finir = true; window.__voix.tenir = true;`;
// Les temps, depuis l'appui : « Je t'écoute » (0,4 s), puis les mots (0,5 s + 0,28 s par mot) ; la question part vers
// 3,2 s, et chaque réponse du faux serveur se fait attendre DELAI_FAUX_SERVEUR (Hive, Dépenses, puis Hive).
const ecrans = [
  ecran('accueil', '#/chat'),
  ecran('a-valider', '#/validations', { theme: 'light' }),
  ecran('carnet', '#/carnet', { palette: 'catppuccin' }),
  // Juste après le dernier mot : les dernières alvéoles allumées brillent encore.
  ecran('ecoute', '#/chat', { voix: question, attente: 3000 }),
  // Pendant que Dépenses travaille : « Confie une tâche à Dépenses » sous la question.
  ecran('reflechit', '#/chat', { voix: envoyee, attente: 3200 + 2.3 * DELAI_FAUX_SERVEUR }),
  // La réponse arrivée : Hive la lit, sans fin (tenir).
  ecran('parle', '#/chat', { voix: envoyee, attente: 3200 + 3 * DELAI_FAUX_SERVEUR + 2700 }),
];
const planches = [
  { fichier: 'vocal.jpg', ecrans: ['ecoute', 'reflechit', 'parle'] },
  { fichier: 'telephone.jpg', ecrans: ['accueil', 'a-valider', 'carnet'] },
];

// ---- Chrome sans écran, par son protocole de débogage (un WebSocket).
const profil = path.join(donnees, 'chrome');
const chrome = spawn(process.env.CHROME ?? 'google-chrome', ['--headless=new', `--remote-debugging-port=${PORT_CHROME}`, `--user-data-dir=${profil}`, '--hide-scrollbars', '--lang=fr-FR', 'about:blank'], { stdio: 'ignore' });
const attendre = (ms: number) => new Promise((r) => setTimeout(r, ms));
let code = 0;
try {
  const absent = new Promise<never>((_, reject) =>
    chrome.once('error', () => reject(new Error('Chrome introuvable : installe Google Chrome, ou donne le chemin d’un navigateur Chromium dans CHROME.'))),
  );
  const navigateur = await Promise.race([connecter(), absent]);
  const envoyer = navigateur.envoyer;
  const evaluer = async (expression: string) => {
    const r = await envoyer('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`Dans la page : ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  };
  let visite = 0;
  const ouvrir = async (url: string) => {
    await envoyer('Page.navigate', { url });
    await attendre(1800);
  };

  await envoyer('Page.enable');
  await ouvrir(`${ADRESSE}/`);
  const connexion = await evaluer(
    `fetch('/api/auth/connexion', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ motDePasse: '${MOT_DE_PASSE}' }) }).then((r) => r.status)`,
  );
  if (connexion !== 200) throw new Error(`Connexion refusée par le Hive jetable (${connexion})`);

  const photographier = async (c: Capture, echelle: number, format: 'jpeg' | 'png') => {
    await envoyer('Emulation.setDeviceMetricsOverride', { width: c.largeur, height: c.hauteur, deviceScaleFactor: echelle, mobile: !!c.telephone });
    await envoyer('Emulation.setTouchEmulationEnabled', { enabled: !!c.telephone });
    await evaluer(`localStorage.setItem('hive-theme', '${c.theme ?? 'dark'}'); localStorage.setItem('hive-palette', '${c.palette ?? 'miel'}')`);
    const micro = c.voix
      ? (await envoyer('Page.addScriptToEvaluateOnNewDocument', { source: `${fs.readFileSync(path.join(import.meta.dirname, 'captures-faux-micro.js'), 'utf8')}\n${c.voix}` })).identifier
      : null;
    // Une adresse neuve à chaque fois : la page se recharge en entier, même quand seule la route change.
    await ouvrir(`${ADRESSE}/?capture=${++visite}${c.route}`);
    if (c.voix) {
      await evaluer(`document.querySelector('[aria-label="Conversation vocale"]').click()`);
      await attendre(c.attente ?? 0);
      await envoyer('Page.removeScriptToEvaluateOnNewDocument', { identifier: micro });
    } else if (c.attente) await attendre(c.attente);
    const photo = await envoyer('Page.captureScreenshot', format === 'jpeg' ? { format, quality: 84 } : { format });
    return Buffer.from(photo.data, 'base64');
  };

  for (const c of pages) {
    fs.writeFileSync(path.join(images, `${c.nom}.jpg`), await photographier(c, LARGEUR_PAGE / c.largeur, 'jpeg'));
    console.log(`  ${c.nom}.jpg`);
  }
  for (const c of ecrans) fs.writeFileSync(path.join(images, `ecran-${c.nom}.png`), await photographier(c, 2, 'png'));

  // Les planches : les écrans côte à côte, arrondis et cerclés d'un liseré (les écrans sombres ne se perdent pas dans
  // le fond), assemblés par Chrome dans une page locale.
  for (const p of planches) {
    const marge = 35;
    const largeur = marge * 2 + 390 * p.ecrans.length + marge * (p.ecrans.length - 1);
    const html = path.join(images, `${p.fichier}.html`);
    fs.writeFileSync(
      html,
      `<!doctype html><body style="margin:0;padding:${marge}px;display:flex;gap:${marge}px;background:#070c16">` +
        p.ecrans.map((n) => `<img src="ecran-${n}.png" style="width:390px;height:844px;border-radius:22px;outline:1.5px solid #34405c;outline-offset:1px">`).join('') +
        '</body>',
    );
    await envoyer('Emulation.setDeviceMetricsOverride', { width: largeur, height: 844 + marge * 2, deviceScaleFactor: LARGEUR_PLANCHE / largeur, mobile: false });
    await envoyer('Emulation.setTouchEmulationEnabled', { enabled: false });
    await envoyer('Page.navigate', { url: `file://${html}` });
    await attendre(500);
    await evaluer('Promise.all([...document.images].map((i) => i.decode()))');
    const photo = await envoyer('Page.captureScreenshot', { format: 'jpeg', quality: 86 });
    fs.writeFileSync(path.join(images, p.fichier), Buffer.from(photo.data, 'base64'));
    console.log(`  ${p.fichier}`);
  }
  navigateur.fermer();

  for (const fichier of [...pages.map((c) => `${c.nom}.jpg`), ...planches.map((p) => p.fichier)]) {
    fs.copyFileSync(path.join(images, fichier), path.join(racine, 'docs', fichier));
  }
  console.log('Captures refaites dans docs/ : relis-les avant de les commiter.');
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  code = 1;
} finally {
  chrome.kill();
  // Chrome doit avoir lâché son profil avant qu'on efface le dossier.
  await attendre(800);
  fs.rmSync(donnees, { recursive: true, force: true });
  process.exit(code);
}

/** Se connecte à l'onglet de Chrome dès qu'il répond, et renvoie de quoi lui envoyer des commandes. */
async function connecter() {
  let onglets: Array<{ type: string; webSocketDebuggerUrl: string }> | undefined;
  for (let essai = 0; essai < 60 && !onglets; essai++) {
    try {
      onglets = (await (await fetch(`http://127.0.0.1:${PORT_CHROME}/json/list`)).json()) as typeof onglets;
    } catch {
      await attendre(250);
    }
  }
  const onglet = onglets?.find((o) => o.type === 'page');
  if (!onglet) throw new Error(`Chrome ne répond pas sur le port ${PORT_CHROME}`);
  const ws = new WebSocket(onglet.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let numero = 0;
  // Les réponses du protocole sont de forme libre : any, plutôt que de recopier ses types.
  const enAttente = new Map<number, (message: { result?: any; error?: { message: string } }) => void>();
  ws.addEventListener('message', (e) => {
    const message = JSON.parse(String(e.data));
    enAttente.get(message.id)?.(message);
    enAttente.delete(message.id);
  });
  return {
    envoyer: (methode: string, parametres: Record<string, unknown> = {}): Promise<any> =>
      new Promise((resolve, reject) => {
        const id = ++numero;
        enAttente.set(id, (m) => (m.error ? reject(new Error(`${methode} : ${m.error.message}`)) : resolve(m.result)));
        ws.send(JSON.stringify({ id, method: methode, params: parametres }));
      }),
    fermer: () => ws.close(),
  };
}
