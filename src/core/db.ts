// Base SQLite (module node:sqlite intégré à Node, pas de dépendance native).
// Un seul fichier : data/hive.db en local, /data/hive.db sur le serveur (volume persistant).
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.ts';

// Chaque entrée fait passer la base à la version suivante. Ne jamais modifier une migration déjà appliquée :
// en ajouter une nouvelle à la fin.
const migrations: string[] = [
  `
  CREATE TABLE agent_settings (
    agent_id   TEXT PRIMARY KEY,
    enabled    INTEGER NOT NULL DEFAULT 0,   -- planification active
    schedule   TEXT,                         -- expression cron, ou NULL
    model      TEXT,
    effort     TEXT,
    task       TEXT,                         -- tâche donnée quand l'agent est lancé par la planification
    updated_at TEXT NOT NULL
  );

  CREATE TABLE runs (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id           TEXT NOT NULL,
    trigger            TEXT NOT NULL,        -- manuel | planifie | cli | test
    task               TEXT NOT NULL,
    dry_run            INTEGER NOT NULL DEFAULT 0,
    status             TEXT NOT NULL,        -- en_cours | termine | erreur | annule | interrompu
    result             TEXT,
    error              TEXT,
    input_tokens       INTEGER NOT NULL DEFAULT 0,
    output_tokens      INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
    cache_write_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd           REAL NOT NULL DEFAULT 0,
    started_at         TEXT NOT NULL,
    ended_at           TEXT
  );
  CREATE INDEX runs_agent ON runs(agent_id, id DESC);

  -- Journal détaillé d'une exécution : requêtes envoyées à Claude, réponses, appels d'outils, logs.
  CREATE TABLE run_events (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    at     TEXT NOT NULL,
    type   TEXT NOT NULL,
    title  TEXT NOT NULL,
    data   TEXT                              -- JSON
  );
  CREATE INDEX run_events_run ON run_events(run_id, id);

  -- Le carnet : mémoire libre, écrite par toi ou par les agents.
  CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    scope      TEXT NOT NULL DEFAULT 'global', -- 'global' (tous les agents) ou l'id d'un agent
    title      TEXT NOT NULL,
    content    TEXT NOT NULL DEFAULT '',
    author     TEXT NOT NULL DEFAULT 'moi',    -- 'moi' ou l'id de l'agent qui l'a écrite
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- État technique propre à chaque agent (dernier mail traité, date de la dernière synchro…).
  CREATE TABLE agent_state (
    agent_id   TEXT NOT NULL,
    key        TEXT NOT NULL,
    value      TEXT NOT NULL,                  -- JSON
    updated_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, key)
  );

  -- Actions qu'un agent a demandées mais qui attendent ta décision.
  CREATE TABLE approvals (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id     INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    agent_id   TEXT NOT NULL,
    tool       TEXT NOT NULL,
    input      TEXT NOT NULL,                  -- JSON
    summary    TEXT,                           -- phrase lisible fournie par l'outil (preview)
    status     TEXT NOT NULL DEFAULT 'en_attente', -- en_attente | acceptee | refusee | echec
    result     TEXT,
    created_at TEXT NOT NULL,
    decided_at TEXT
  );
  `,
  `
  -- Le coffre : secrets chiffrés (AES-256-GCM). Les valeurs ne sortent jamais vers l'interface ni vers Claude.
  CREATE TABLE secrets (
    name       TEXT PRIMARY KEY,
    iv         TEXT NOT NULL,
    tag        TEXT NOT NULL,
    data       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Serveurs MCP installés : chacun apporte des outils.
  CREATE TABLE mcp_servers (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    source     TEXT NOT NULL DEFAULT 'manuel',  -- id du catalogue, nom dans le registre MCP, ou « manuel »
    transport  TEXT NOT NULL,                   -- http | stdio
    url        TEXT,
    command    TEXT,
    args       TEXT NOT NULL DEFAULT '[]',      -- JSON
    headers    TEXT NOT NULL DEFAULT '{}',      -- JSON nom → modèle ({{secret:…}}, {{data}})
    env        TEXT NOT NULL DEFAULT '{}',      -- JSON nom → modèle
    tools      TEXT NOT NULL DEFAULT '[]',      -- JSON : outils annoncés par le serveur à la dernière connexion
    tools_at   TEXT,
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  -- Outils ajoutés à un agent depuis l'interface (en plus de ceux déclarés dans son agent.ts).
  CREATE TABLE agent_tools (
    agent_id TEXT NOT NULL,
    tool_key TEXT NOT NULL,                     -- pack:<pack>:<outil> ou mcp:<serveur>:<outil>
    access   TEXT NOT NULL,
    PRIMARY KEY (agent_id, tool_key)
  );
  `,
  `
  -- Notes épinglées : lues en entier par les agents à chaque exécution ; des autres, ils ne voient que le titre.
  -- Les notes déjà écrites par l'utilisateur restent lues en entier, comme avant.
  ALTER TABLE notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  UPDATE notes SET pinned = 1 WHERE author = 'moi';
  `,
  `
  -- Une note peut être lue par plusieurs agents choisis. notes.scope vaut désormais 'global' (tous les agents)
  -- ou 'agents' (seulement ceux listés ici). Les notes réservées à un agent gardent cet agent.
  CREATE TABLE note_agents (
    note_id  INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    agent_id TEXT NOT NULL,
    PRIMARY KEY (note_id, agent_id)
  );
  INSERT INTO note_agents (note_id, agent_id) SELECT id, scope FROM notes WHERE scope <> 'global';
  UPDATE notes SET scope = 'agents' WHERE scope <> 'global';
  `,
  `
  -- Le chat : une conversation avec un agent (le chat principal, « hive »). history garde les messages au format de
  -- l'API (réflexions et résultats d'outils compris) : l'agent les reçoit tels quels au message suivant.
  CREATE TABLE conversations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id   TEXT NOT NULL,
    title      TEXT NOT NULL,
    history    TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Chaque message du chat est une exécution de l'agent. Une tâche confiée à un autre agent aussi : elle est
  -- rattachée à l'exécution qui l'a demandée.
  ALTER TABLE runs ADD COLUMN conversation_id INTEGER REFERENCES conversations(id) ON DELETE SET NULL;
  ALTER TABLE runs ADD COLUMN parent_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
  CREATE INDEX runs_conversation ON runs(conversation_id, id);
  CREATE INDEX runs_parent ON runs(parent_run_id);
  `,
  `
  -- Les appareils qui reçoivent les notifications (Web Push) : l'abonnement donné par le navigateur, et les sujets
  -- choisis sur cet appareil (validation, chat, erreur, agent).
  CREATE TABLE push_devices (
    id              TEXT PRIMARY KEY,           -- empreinte de l'endpoint
    endpoint        TEXT NOT NULL UNIQUE,
    p256dh          TEXT NOT NULL,
    auth            TEXT NOT NULL,
    label           TEXT NOT NULL,
    topics          TEXT NOT NULL,              -- JSON
    created_at      TEXT NOT NULL,
    last_success_at TEXT,
    last_error      TEXT
  );
  `,
  `
  -- Les fichiers joints à un message du chat. Le fichier est chez Anthropic (API Files) : Hive garde sa référence
  -- (file_id), de quoi l'afficher sous ton message, et le supprime avec la conversation.
  CREATE TABLE attachments (
    id         INTEGER PRIMARY KEY,
    run_id     INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    file_id    TEXT NOT NULL,
    name       TEXT NOT NULL,
    media_type TEXT NOT NULL,                  -- tel qu'envoyé à l'API (text/plain pour un .csv, un .md…)
    kind       TEXT NOT NULL,                  -- image ou document
    size       INTEGER NOT NULL,               -- octets
    created_at TEXT NOT NULL
  );
  CREATE INDEX attachments_run ON attachments(run_id);
  `,
  `
  -- Une conversation ouverte depuis un rapport (« Discuter ») : l'exécution dont elle parle. Son résultat est joint au
  -- message tant que la conversation n'a pas d'historique.
  ALTER TABLE conversations ADD COLUMN about_run_id INTEGER REFERENCES runs(id) ON DELETE SET NULL;
  `,
  `
  -- Lancer seulement s'il y a du nouveau : l'outil en lecture que Hive appelle lui-même à chaque échéance de la
  -- planification ({ tool, input }), et la dernière vérification (empreinte du résultat vu, ce qu'elle a fait).
  ALTER TABLE agent_settings ADD COLUMN watch TEXT;
  ALTER TABLE agent_settings ADD COLUMN watch_state TEXT;
  `,
  `
  -- Plafond de dépenses d'un agent, en dollars par mois (NULL : sans plafond). Au-delà, il ne travaille plus jusqu'au
  -- 1er du mois suivant.
  ALTER TABLE agent_settings ADD COLUMN monthly_budget REAL;
  `,
  `
  -- Lancé aussi après d'autres agents : [{ agent, when: termine | erreur | toujours }] (JSON).
  ALTER TABLE agent_settings ADD COLUMN after_runs TEXT;
  `,
  `
  -- Les questions qu'un agent te pose en cours d'exécution (outil demander) : il attend ta réponse.
  CREATE TABLE questions (
    id          INTEGER PRIMARY KEY,
    run_id      INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    agent_id    TEXT NOT NULL,
    question    TEXT NOT NULL,
    choices     TEXT,                          -- JSON : les réponses proposées, ou NULL
    answer      TEXT,
    status      TEXT NOT NULL,                 -- en_attente | repondue | expiree | annulee
    created_at  TEXT NOT NULL,
    answered_at TEXT
  );
  CREATE INDEX questions_status ON questions(status);
  `,
  `
  -- L'adresse secrète d'un agent (webhook) : l'empreinte de son jeton, jamais le jeton lui-même.
  CREATE TABLE agent_hooks (
    agent_id     TEXT PRIMARY KEY,
    token_hash   TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    last_used_at TEXT
  );
  `,
  `
  -- La connexion à Hive : l'empreinte du mot de passe (scrypt) et les sessions ouvertes (l'empreinte de leur cookie).
  CREATE TABLE auth_password (
    id         INTEGER PRIMARY KEY CHECK (id = 1),
    hash       TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    user_agent TEXT
  );
  `,
  `
  -- Les scénarios : un but (la consigne principale) et des étapes, chacune un agent et sa consigne, lancées d'une traite.
  -- definition est du JSON : { steps: [{ id, agent, task }] }, l'ordre du tableau étant celui de l'exécution. Les liens
  -- entre étapes (branches, parallèle, boucles) s'y ajouteront, en désignant les étapes par leur id.
  -- Remplace « lancé aussi après un autre agent » : agent_settings.after_runs n'est plus lue.
  CREATE TABLE scenarios (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL,
    goal       TEXT NOT NULL,
    definition TEXT NOT NULL,
    enabled    INTEGER NOT NULL DEFAULT 0,
    schedule   TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  -- Une exécution de scénario, avec le scénario tel qu'il était au lancement (le modifier ensuite ne la change pas).
  CREATE TABLE scenario_runs (
    id          INTEGER PRIMARY KEY,
    scenario_id INTEGER REFERENCES scenarios(id) ON DELETE SET NULL,
    name        TEXT NOT NULL,
    goal        TEXT NOT NULL,
    definition  TEXT NOT NULL,
    trigger     TEXT NOT NULL,                 -- manuel | planifie
    dry_run     INTEGER NOT NULL DEFAULT 0,
    status      TEXT NOT NULL,                 -- en_cours | termine | erreur | annule | interrompu
    error       TEXT,
    started_at  TEXT NOT NULL,
    ended_at    TEXT
  );
  CREATE INDEX scenario_runs_scenario ON scenario_runs(scenario_id);
  -- Chaque étape est une exécution normale de son agent : celle du scénario, et l'id de l'étape (une étape pourra en
  -- avoir plusieurs, dans une boucle).
  ALTER TABLE runs ADD COLUMN scenario_run_id INTEGER REFERENCES scenario_runs(id) ON DELETE SET NULL;
  ALTER TABLE runs ADD COLUMN scenario_step TEXT;
  CREATE INDEX runs_scenario ON runs(scenario_run_id);
  `,
  `
  -- Scénarios en graphe (definition.links : branches, parallèle, retours ; étapes « Demander » et « pour chaque »).
  -- Le plafond en dollars d'une exécution de scénario (NULL : sans plafond), copié dans chaque exécution.
  ALTER TABLE scenarios ADD COLUMN max_cost REAL;
  ALTER TABLE scenario_runs ADD COLUMN max_cost REAL;
  -- Où en est chaque étape (ignorée, choix, tours, éléments) et ce qui s'est passé : { steps, trace } (JSON).
  ALTER TABLE scenario_runs ADD COLUMN state TEXT;
  -- Pour chaque : l'élément de la liste traité par cette exécution (0, 1, 2…).
  ALTER TABLE runs ADD COLUMN scenario_item INTEGER;
  -- Une question d'une étape « Demander » : l'exécution de scénario qui attend ta réponse (run_id et agent_id sont
  -- ceux de l'étape d'avant, dont tu juges le résultat).
  ALTER TABLE questions ADD COLUMN scenario_run_id INTEGER REFERENCES scenario_runs(id) ON DELETE CASCADE;
  `,
  `
  -- L'envoi de mails (outil mail_envoyer) : tes comptes SMTP. Le mot de passe est dans le coffre
  -- (secret « mail.<id>.password »), jamais ici.
  CREATE TABLE mail_accounts (
    id           INTEGER PRIMARY KEY,
    label        TEXT NOT NULL,                 -- son nom, celui que l'agent donne pour choisir le compte
    from_address TEXT NOT NULL,
    from_name    TEXT,
    host         TEXT NOT NULL,
    port         INTEGER NOT NULL,
    security     TEXT NOT NULL,                 -- ssl (465) | starttls (587)
    username     TEXT NOT NULL,
    daily_limit  INTEGER NOT NULL DEFAULT 20,   -- mails par 24 heures, au plus
    created_at   TEXT NOT NULL
  );
  -- Chaque mail parti : la limite par jour, et ce qui a été envoyé (sans le texte).
  CREATE TABLE mail_sent (
    id          INTEGER PRIMARY KEY,
    account_id  INTEGER NOT NULL,
    run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL,
    recipients  TEXT NOT NULL,                  -- JSON : à, cc, cci
    subject     TEXT NOT NULL,
    attachments TEXT,                           -- JSON : les noms
    message_id  TEXT,
    sent_at     TEXT NOT NULL
  );
  CREATE INDEX mail_sent_account ON mail_sent(account_id, sent_at);
  -- Les documents que tu déposes pour qu'un agent puisse les joindre à un mail (désignés par leur nom).
  CREATE TABLE documents (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,
    media_type TEXT NOT NULL,
    size       INTEGER NOT NULL,
    data       BLOB NOT NULL,
    created_at TEXT NOT NULL
  );
  `,
  `
  -- Les fichiers d'une exécution : produits par l'agent (fichier_ecrire, pdf_creer) ou déposés au lancement. Éphémères :
  -- leur contenu est effacé à la fin (data NULL, purged_at), sauf tant qu'une demande d'accord en attente en a besoin.
  -- Dans un scénario, leur nom est unique pour toute l'exécution du scénario (« lettre (2).pdf »).
  CREATE TABLE run_files (
    id         INTEGER PRIMARY KEY,
    run_id     INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    media_type TEXT NOT NULL,
    size       INTEGER NOT NULL,
    origin     TEXT NOT NULL,                 -- produit | depose
    data       BLOB,
    created_at TEXT NOT NULL,
    purged_at  TEXT
  );
  CREATE INDEX run_files_run ON run_files(run_id);
  -- Ce qu'une exécution peut voir, fixé à son lancement : ses fichiers, et ceux des étapes en amont dans un scénario.
  -- Gardé en base pour qu'une demande d'accord décidée plus tard (scénario fini, serveur redémarré) retrouve ses fichiers.
  CREATE TABLE run_file_access (
    run_id  INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    file_id INTEGER NOT NULL REFERENCES run_files(id) ON DELETE CASCADE,
    PRIMARY KEY (run_id, file_id)
  );
  `,
  // 19 : un compte mail Google (connecté par OAuth, envoi par l'API Gmail) à côté des comptes SMTP. Il n'a ni serveur
  // ni mot de passe : ses colonnes SMTP gardent des valeurs fixes, et son jeton est dans le coffre.
  `
  ALTER TABLE mail_accounts ADD COLUMN provider TEXT NOT NULL DEFAULT 'smtp'; -- smtp | google (ne change jamais)
  `,
  // 20 : la section Développement. Ses réglages (seuil de l'abonnement Claude Code, dernier niveau connu), et les
  // serveurs joignables en SSH : la clé privée est dans le coffre (secret « serveur.<id>.cle »), jamais ici.
  `
  CREATE TABLE dev_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,                  -- JSON
    updated_at TEXT NOT NULL
  );
  CREATE TABLE dev_servers (
    id         INTEGER PRIMARY KEY,
    name       TEXT NOT NULL UNIQUE,           -- le nom que l'agent donne pour choisir le serveur
    host       TEXT NOT NULL,
    port       INTEGER NOT NULL DEFAULT 22,
    username   TEXT NOT NULL,
    mode       TEXT NOT NULL DEFAULT 'accord', -- accord (chaque commande attend ta réponse) | auto
    public_key TEXT NOT NULL,                  -- à ajouter dans ~/.ssh/authorized_keys du serveur
    host_key   TEXT,                           -- empreinte SHA256 de la clé du serveur, retenue à la première connexion
    created_at TEXT NOT NULL
  );
  `,
  // 21 : les tickets des projets (section Développement) : ce que Claude Code doit faire, dans un tableau.
  `
  CREATE TABLE dev_tickets (
    id          INTEGER PRIMARY KEY,
    agent_id    TEXT NOT NULL,                   -- le projet (agent au harnais Claude Code)
    titre       TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    statut      TEXT NOT NULL DEFAULT 'a_faire', -- a_faire | en_cours | bloque | a_valider | fini
    position    REAL NOT NULL,                   -- l'ordre dans sa colonne
    question    TEXT,                            -- bloqué : la question de Claude Code (ou ce qui a échoué)
    bilan       TEXT,                            -- ce que Claude Code a fait, au dernier passage
    branche     TEXT,                            -- la branche du dernier passage
    pr_url      TEXT,
    pr_numero   INTEGER,
    run_id      INTEGER REFERENCES runs(id) ON DELETE SET NULL, -- la dernière exécution qui l'a traité
    created_at  TEXT NOT NULL,
    updated_at  TEXT NOT NULL
  );
  CREATE INDEX dev_tickets_projet ON dev_tickets(agent_id, statut, position);
  `,
  // 22 : le résultat de la vérification du projet (lancée par Hive après le travail), sur le ticket.
  `
  ALTER TABLE dev_tickets ADD COLUMN verification TEXT; -- JSON : commande, réussie ou non, code, durée, fin de la sortie
  `,
  // 23 : l'accès d'un serveur SSH : limité (un utilisateur sans droits) ou complet (sudo sans mot de passe).
  `
  ALTER TABLE dev_servers ADD COLUMN acces TEXT NOT NULL DEFAULT 'limite'; -- limite | complet
  `,
  // 24 : les notifications que Hive a envoyées, pour les retrouver dans Hive même si le téléphone ne les a pas affichées.
  `
  CREATE TABLE notifications (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    topic      TEXT NOT NULL,              -- validation | chat | erreur | agent
    title      TEXT NOT NULL,
    body       TEXT NOT NULL,
    url        TEXT NOT NULL,
    sent       INTEGER NOT NULL DEFAULT 0, -- appareils dont le service de push a accepté l'envoi
    failed     INTEGER NOT NULL DEFAULT 0, -- appareils où l'envoi a échoué
    created_at TEXT NOT NULL,
    read_at    TEXT                        -- vue dans la page Notifications
  );
  `,
  // 25 : la section Développement retirée (Claude Code, projets, tickets) : ses tickets et ses réglages partent. Les
  // serveurs SSH restent (dev_servers), pour le paquet Serveurs.
  `
  DROP TABLE dev_tickets;
  DROP TABLE dev_settings;
  `,
];

let database: DatabaseSync | undefined;

export function db(): DatabaseSync {
  if (database) return database;
  fs.mkdirSync(config.dataDir, { recursive: true });
  database = new DatabaseSync(path.join(config.dataDir, 'hive.db'));
  database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(database);
  return database;
}

function migrate(d: DatabaseSync): void {
  const row = d.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < migrations.length; v++) {
    d.exec('BEGIN');
    try {
      d.exec(migrations[v]!);
      d.exec(`PRAGMA user_version = ${v + 1}`);
      d.exec('COMMIT');
    } catch (error) {
      d.exec('ROLLBACK');
      throw error;
    }
  }
}

export const now = (): string => new Date().toISOString();

export function parseJson<T = unknown>(text: unknown): T | undefined {
  if (typeof text !== 'string') return undefined;
  try {
    return JSON.parse(text) as T;
  } catch {
    return undefined;
  }
}
