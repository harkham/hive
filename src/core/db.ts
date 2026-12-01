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
