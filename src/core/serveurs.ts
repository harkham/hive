// Les serveurs de la section Développement, joignables en SSH par l'outil serveur_commande. Hive crée pour chacun sa
// propre paire de clés : la clé privée reste dans le coffre (secret « serveur.<id>.cle »), seule la publique se montre,
// pour être ajoutée dans ~/.ssh/authorized_keys d'un utilisateur dédié du serveur (jamais ton compte personnel).
// La clé du serveur est retenue à la première connexion : si elle change ensuite, Hive refuse de se connecter.
// L'accès : limité (l'utilisateur n'a aucun droit particulier) ou complet (sudo sans mot de passe : l'agent administre
// tout le serveur). C'est le serveur qui décide vraiment ; Hive le dit à l'agent et vérifie au test de connexion.
import crypto from 'node:crypto';
import ssh2 from 'ssh2';
import { db, now } from './db.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

export interface Serveur {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  /** accord : chaque commande attend ta réponse ; auto : les commandes s'exécutent directement. */
  mode: 'accord' | 'auto';
  /** limite : un utilisateur sans droits ; complet : sudo sans mot de passe. */
  acces: Acces;
  public_key: string;
  host_key: string | null;
  created_at: string;
}

export type Acces = 'limite' | 'complet';

/** Le fichier qui donne sudo à l'utilisateur : sudo ignore ceux dont le nom contient un « . » ou finit par « ~ ». */
export const fichierSudoers = (username: string) => `/etc/sudoers.d/${username.replace(/[.~]/g, '_')}`;

export interface ServeurInput {
  name: string;
  host: string;
  port: number;
  username: string;
  mode: 'accord' | 'auto';
  /** Absent : limité à la création, inchangé à la modification. */
  acces?: Acces;
}

const secretOf = (id: number) => `serveur.${id}.cle`;
const notFound = (id: number | string) => Object.assign(new Error(`Serveur inconnu : ${id}`), { statusCode: 404 });

export function listServeurs(): Serveur[] {
  return db().prepare('SELECT * FROM dev_servers ORDER BY name').all() as unknown as Serveur[];
}

export function getServeur(id: number): Serveur | undefined {
  return db().prepare('SELECT * FROM dev_servers WHERE id = ?').get(id) as unknown as Serveur | undefined;
}

export function serveurNomme(name: string): Serveur | undefined {
  return db().prepare('SELECT * FROM dev_servers WHERE name = ? COLLATE NOCASE').get(name.trim()) as unknown as Serveur | undefined;
}

function checkName(name: string, except?: number): void {
  const other = serveurNomme(name);
  if (other && other.id !== except) throw Object.assign(new Error(`Un serveur s’appelle déjà « ${name} ».`), { statusCode: 400 });
}

/** Ajoute le serveur et crée sa paire de clés. */
export function createServeur(input: ServeurInput): Serveur {
  checkName(input.name);
  const keys = ssh2.utils.generateKeyPairSync('ed25519', { comment: `hive-${input.name.replace(/\s+/g, '-')}` });
  const { lastInsertRowid } = db()
    .prepare('INSERT INTO dev_servers (name, host, port, username, mode, acces, public_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(input.name.trim(), input.host.trim(), input.port, input.username.trim(), input.mode, input.acces ?? 'limite', keys.public, now());
  const id = Number(lastInsertRowid);
  setSecret(secretOf(id), keys.private);
  return getServeur(id)!;
}

/** Change ses réglages ; une autre adresse oublie la clé retenue du serveur (elle sera retenue à la connexion suivante). */
export function updateServeur(id: number, input: ServeurInput): Serveur {
  const current = getServeur(id);
  if (!current) throw notFound(id);
  checkName(input.name, id);
  const moved = current.host !== input.host.trim() || current.port !== input.port;
  db()
    .prepare('UPDATE dev_servers SET name = ?, host = ?, port = ?, username = ?, mode = ?, acces = ?, host_key = ? WHERE id = ?')
    .run(input.name.trim(), input.host.trim(), input.port, input.username.trim(), input.mode, input.acces ?? current.acces, moved ? null : current.host_key, id);
  return getServeur(id)!;
}

export function deleteServeur(id: number): void {
  if (!getServeur(id)) throw notFound(id);
  db().prepare('DELETE FROM dev_servers WHERE id = ?').run(id);
  deleteSecret(secretOf(id));
}

/** Ce qu'une commande a donné. La sortie est tronquée (le début et la fin sont gardés). */
export interface Sortie {
  code: number | null;
  stdout: string;
  stderr: string;
  /** Arrêtée par le délai ou par l'arrêt de l'exécution. */
  interrompue: boolean;
}

const MAX_SORTIE = 20_000;

/** Une sortie gardée au fil de l'eau : le début et la fin seulement, quelle que soit sa taille. */
class Tampon {
  private debut = '';
  private fin = '';
  private coupes = 0;
  ajouter(chunk: string): void {
    if (this.debut.length < MAX_SORTIE / 2) {
      const place = MAX_SORTIE / 2 - this.debut.length;
      this.debut += chunk.slice(0, place);
      chunk = chunk.slice(place);
    }
    if (!chunk) return;
    this.fin += chunk;
    if (this.fin.length > MAX_SORTIE / 2) {
      this.coupes += this.fin.length - MAX_SORTIE / 2;
      this.fin = this.fin.slice(-MAX_SORTIE / 2);
    }
  }
  texte(): string {
    return this.coupes ? `${this.debut}\n[… ${this.coupes} caractères coupés …]\n${this.fin}` : this.debut + this.fin;
  }
}

/** Exécute une commande sur le serveur, avec un délai, et s'arrête si signal est annulé. */
export function executer(serveur: Serveur, commande: string, options: { delaiMs?: number; signal?: AbortSignal } = {}): Promise<Sortie> {
  const privateKey = getSecret(secretOf(serveur.id));
  if (!privateKey) return Promise.reject(new Error(`La clé de ${serveur.name} manque dans le coffre : supprime et recrée le serveur.`));
  options.signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const client = new ssh2.Client();
    const stdout = new Tampon();
    const stderr = new Tampon();
    let fini = false;
    let interrompue = false;
    let refus: string | null = null;
    const finir = (fn: () => void) => {
      if (fini) return;
      fini = true;
      clearTimeout(minuteur);
      options.signal?.removeEventListener('abort', surArret);
      client.end();
      fn();
    };
    const couper = () => {
      interrompue = true;
      finir(() => resolve({ code: null, stdout: stdout.texte(), stderr: stderr.texte(), interrompue }));
    };
    const minuteur = setTimeout(couper, options.delaiMs ?? 120_000);
    const surArret = () => couper();
    options.signal?.addEventListener('abort', surArret, { once: true });

    client.on('ready', () => {
      client.exec(commande, (error, stream) => {
        if (error) return finir(() => reject(error));
        stream.on('data', (chunk: Buffer) => stdout.ajouter(chunk.toString()));
        stream.stderr.on('data', (chunk: Buffer) => stderr.ajouter(chunk.toString()));
        stream.on('close', (code: number | null) => finir(() => resolve({ code, stdout: stdout.texte(), stderr: stderr.texte(), interrompue })));
      });
    });
    client.on('error', (error) => finir(() => reject(new Error(refus ?? `Connexion à ${serveur.name} impossible : ${error.message}`))));
    client.connect({
      host: serveur.host,
      port: serveur.port,
      username: serveur.username,
      privateKey,
      readyTimeout: 15_000,
      // La clé du serveur : retenue à la première connexion, exigée ensuite (un serveur qui change de clé est refusé).
      hostVerifier: (key: Buffer) => {
        const fingerprint = `SHA256:${crypto.createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
        const known = getServeur(serveur.id)?.host_key;
        if (!known) {
          db().prepare('UPDATE dev_servers SET host_key = ? WHERE id = ?').run(fingerprint, serveur.id);
          return true;
        }
        if (known === fingerprint) return true;
        refus = `La clé de ${serveur.name} a changé (${fingerprint}, retenue : ${known}) : connexion refusée. Si c’est normal (serveur réinstallé), modifie son adresse ou recrée-le.`;
        return false;
      },
    });
  });
}

/** Une connexion d'essai : qui, où, depuis quand ; et si sudo marche sans mot de passe (ce que l'accès promet ou non). */
export async function testerServeur(id: number): Promise<{ ok: boolean; message: string }> {
  const serveur = getServeur(id);
  if (!serveur) throw notFound(id);
  try {
    const sortie = await executer(serveur, 'echo "$(whoami)@$(hostname)" && uptime', { delaiMs: 20_000 });
    if (sortie.code !== 0) return { ok: false, message: sortie.stderr.trim() || `Code de sortie ${sortie.code}` };
    const qui = sortie.stdout.trim();
    const sudo = await executer(serveur, 'sudo -n true', { delaiMs: 20_000 });
    if (serveur.acces === 'complet') {
      if (sudo.code === 0) return { ok: true, message: `${qui}\nAccès complet : sudo sans mot de passe, vérifié.` };
      const raison = sudo.stderr.trim().split('\n')[0] || `code de sortie ${sudo.code}`;
      return {
        ok: false,
        message: `${qui}\nAccès complet choisi, mais sudo -n échoue (${raison}) : sur le serveur, crée ${fichierSudoers(serveur.username)} (la commande est sur la carte du serveur).`,
      };
    }
    return { ok: true, message: sudo.code === 0 ? `${qui}\nAttention : ${serveur.username} a sudo sans mot de passe : l’accès n’est pas limité.` : qui };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}
