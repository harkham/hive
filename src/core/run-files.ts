// Les fichiers d'une exécution : ce qu'un agent produit (une lettre en PDF, un tableau) ou ce que tu déposes au
// lancement. Ils sont éphémères et cloisonnés :
// - une exécution voit ses fichiers et, dans un scénario, ceux des étapes en amont reliées à elle (fixé à son lancement,
//   table run_file_access) ; rien d'autre ;
// - leur contenu est effacé à la fin (fin de l'exécution, ou du scénario), sauf tant qu'une demande d'accord en attente
//   concerne une de ces exécutions : un mail accepté plus tard doit encore trouver sa pièce jointe. Un scénario en échec,
//   arrêté ou coupé les garde 24 heures, de quoi le reprendre sans refaire l'étape qui les a produits ; une tâche horaire
//   les efface ensuite. Le nom, la taille et l'origine restent, pour l'historique.
// Pour garder un fichier, l'agent le dépose ailleurs (le dossier partagé de Hive, Drive, un mail).
import { db, now } from './db.ts';

export const MAX_RUN_FILE_BYTES = 10 * 1024 * 1024;

export interface RunFile {
  id: number;
  run_id: number;
  name: string;
  media_type: string;
  size: number;
  origin: 'produit' | 'depose';
  created_at: string;
  purged_at: string | null;
}

const COLUMNS = 'f.id, f.run_id, f.name, f.media_type, f.size, f.origin, f.created_at, f.purged_at';

/** Un nom de fichier sûr : pas de dossier, pas de caractère de contrôle. */
export function checkFileName(name: string): string {
  const clean = name.trim();
  if (!clean || clean.length > 120 || /[/\\\0-\x1f]/.test(clean) || clean === '.' || clean === '..') {
    throw new Error(`Nom de fichier invalide : « ${name} » (pas de dossier ni de caractère spécial, 120 caractères au plus).`);
  }
  return clean;
}

/** « lettre.pdf » → « lettre (2).pdf ». */
function numbered(name: string, n: number): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${n})${name.slice(dot)}` : `${name} (${n})`;
}

/**
 * Enregistre un fichier de l'exécution. Le même nom dans la même exécution le remplace ; dans un scénario, un nom déjà
 * pris par une autre étape reçoit un numéro (deux lettres « lettre.pdf » ne s'écrasent pas). Renvoie le nom retenu.
 */
export function saveRunFile(runId: number, name: string, mediaType: string, data: Buffer, origin: RunFile['origin']): RunFile {
  const wanted = checkFileName(name);
  if (data.length > MAX_RUN_FILE_BYTES) throw new Error(`Fichier trop gros : ${(data.length / 1024 / 1024).toFixed(1)} Mo, pour 10 Mo au plus.`);
  const d = db();
  const own = d.prepare('SELECT id FROM run_files WHERE run_id = ? AND name = ?').get(runId, wanted) as { id: number } | undefined;
  if (own) {
    d.prepare('UPDATE run_files SET media_type = ?, size = ?, data = ?, origin = ?, created_at = ?, purged_at = NULL WHERE id = ?').run(
      mediaType,
      data.length,
      data,
      origin,
      now(),
      own.id,
    );
    return getRunFile(own.id)!;
  }
  const scenario = (d.prepare('SELECT scenario_run_id FROM runs WHERE id = ?').get(runId) as { scenario_run_id: number | null } | undefined)?.scenario_run_id;
  const rows = (
    scenario
      ? d.prepare('SELECT f.name FROM run_files f JOIN runs r ON r.id = f.run_id WHERE r.scenario_run_id = ?').all(scenario)
      : d.prepare('SELECT name FROM run_files WHERE run_id = ?').all(runId)
  ) as Array<{ name: string }>;
  const taken = new Set(rows.map((r) => r.name));
  let final = wanted;
  for (let n = 2; taken.has(final); n++) final = numbered(wanted, n);
  const { lastInsertRowid } = d
    .prepare('INSERT INTO run_files (run_id, name, media_type, size, origin, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(runId, final, mediaType, data.length, origin, data, now());
  const id = Number(lastInsertRowid);
  d.prepare('INSERT OR IGNORE INTO run_file_access (run_id, file_id) VALUES (?, ?)').run(runId, id);
  return getRunFile(id)!;
}

export function getRunFile(id: number): RunFile | undefined {
  return db().prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.id = ?`).get(id) as unknown as RunFile | undefined;
}

/** Donne à une exécution l'accès à des fichiers (ceux des étapes en amont, à son lancement). */
export function grantRunFiles(runId: number, fileIds: number[]): void {
  const insert = db().prepare('INSERT OR IGNORE INTO run_file_access (run_id, file_id) VALUES (?, ?)');
  for (const id of fileIds) insert.run(runId, id);
}

/** Les fichiers produits ou déposés par ces exécutions (pas ceux qu'elles ont reçus). */
export function filesOfRuns(runIds: number[]): RunFile[] {
  if (runIds.length === 0) return [];
  return db()
    .prepare(`SELECT ${COLUMNS} FROM run_files f WHERE f.run_id IN (${runIds.map(() => '?').join(', ')}) ORDER BY f.id`)
    .all(...runIds) as unknown as RunFile[];
}

/** Les fichiers produits ou déposés pendant un scénario, avec l'étape de chacun. */
export function filesOfScenarioRun(scenarioRunId: number): Array<RunFile & { step: string | null }> {
  return db()
    .prepare(`SELECT ${COLUMNS}, r.scenario_step AS step FROM run_files f JOIN runs r ON r.id = f.run_id WHERE r.scenario_run_id = ? ORDER BY f.id`)
    .all(scenarioRunId) as unknown as Array<RunFile & { step: string | null }>;
}

/** Ce qu'une exécution peut voir : ses fichiers et ceux qu'elle a reçus. */
export function visibleFiles(runId: number): RunFile[] {
  return db()
    .prepare(`SELECT ${COLUMNS} FROM run_files f JOIN run_file_access a ON a.file_id = f.id WHERE a.run_id = ? ORDER BY f.id`)
    .all(runId) as unknown as RunFile[];
}

/** Le contenu d'un fichier visible par l'exécution, par son nom. */
export function readVisibleFile(runId: number, name: string): RunFile & { data: Buffer } {
  const row = db()
    .prepare(`SELECT ${COLUMNS}, f.data FROM run_files f JOIN run_file_access a ON a.file_id = f.id WHERE a.run_id = ? AND f.name = ?`)
    .get(runId, name.trim()) as (RunFile & { data: Uint8Array | null }) | undefined;
  if (!row) {
    const names = visibleFiles(runId).map((f) => f.name);
    throw new Error(`Fichier inconnu : ${name}. ${names.length ? `Fichiers disponibles : ${names.join(', ')}.` : 'Aucun fichier pour cette exécution.'}`);
  }
  if (!row.data) throw new Error(`Le fichier ${row.name} a été effacé (fin de l’exécution).`);
  return { ...row, data: Buffer.from(row.data) };
}

/** Le contenu d'un fichier, pour le télécharger depuis l'interface (null : effacé ou inconnu). */
export function runFileData(id: number): (RunFile & { data: Buffer }) | null {
  const row = db().prepare(`SELECT ${COLUMNS}, f.data FROM run_files f WHERE f.id = ?`).get(id) as (RunFile & { data: Uint8Array | null }) | undefined;
  return row?.data ? { ...row, data: Buffer.from(row.data) } : null;
}

// ---- Effacement

const pendingApprovals = (runIds: number[]) =>
  runIds.length === 0
    ? 0
    : (
        db()
          .prepare(`SELECT count(*) AS n FROM approvals WHERE status = 'en_attente' AND run_id IN (${runIds.map(() => '?').join(', ')})`)
          .get(...runIds) as { n: number }
      ).n;

function purge(runIds: number[]): void {
  if (runIds.length === 0) return;
  db()
    .prepare(`UPDATE run_files SET data = NULL, purged_at = ? WHERE data IS NOT NULL AND run_id IN (${runIds.map(() => '?').join(', ')})`)
    .run(now(), ...runIds);
}

/**
 * Efface les fichiers d'une exécution finie, ou de tout son scénario s'il en fait partie, quand plus rien ne les attend :
 * exécution (ou scénario) terminée, et aucune demande d'accord en attente dans son périmètre.
 */
export function purgeIfSettled(runId: number): void {
  const run = db().prepare('SELECT id, status, scenario_run_id FROM runs WHERE id = ?').get(runId) as
    | { id: number; status: string; scenario_run_id: number | null }
    | undefined;
  if (!run) return;
  if (run.scenario_run_id !== null) return purgeScenarioIfSettled(run.scenario_run_id);
  if (run.status === 'en_cours') return;
  if (pendingApprovals([run.id]) > 0) return;
  purge([run.id]);
}

/** Combien de temps un scénario qu'on peut reprendre garde ses fichiers après sa fin (les tests le raccourcissent). */
let KEEP_FOR_RESUME_MS = 24 * 3600_000;
export function setKeepForResume(ms: number): void {
  KEEP_FOR_RESUME_MS = ms;
}
/** Jusqu'à quand un scénario fini de cette façon garde ses fichiers (null : effacés dès la fin). */
export function filesKeptUntil(status: string, endedAt: string | null): string | null {
  if (!['erreur', 'annule', 'interrompu'].includes(status) || !endedAt) return null;
  return new Date(Date.parse(endedAt) + KEEP_FOR_RESUME_MS).toISOString();
}

export function purgeScenarioIfSettled(scenarioRunId: number): void {
  const scenario = db().prepare('SELECT status, ended_at FROM scenario_runs WHERE id = ?').get(scenarioRunId) as
    | { status: string; ended_at: string | null }
    | undefined;
  if (!scenario || scenario.status === 'en_cours') return;
  // En échec, arrêté ou coupé : gardés le temps de le reprendre (la lettre d'une étape réussie sert encore à la suite).
  const until = filesKeptUntil(scenario.status, scenario.ended_at);
  if (until && Date.now() < Date.parse(until)) return;
  const runIds = (db().prepare('SELECT id FROM runs WHERE scenario_run_id = ?').all(scenarioRunId) as Array<{ id: number }>).map((r) => r.id);
  if (pendingApprovals(runIds) > 0) return;
  purge(runIds);
}

/**
 * Au démarrage, puis chaque heure : les fichiers que plus rien n'attend sont effacés (exécutions coupées par un
 * redémarrage, scénarios en échec dont les 24 heures de reprise sont passées).
 */
export function purgeSettledFiles(): void {
  const runs = db().prepare('SELECT DISTINCT run_id FROM run_files WHERE data IS NOT NULL').all() as Array<{ run_id: number }>;
  for (const { run_id } of runs) purgeIfSettled(run_id);
}
