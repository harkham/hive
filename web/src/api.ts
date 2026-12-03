// Accès à l'API du serveur et types des données échangées.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';

export interface Settings {
  enabled: boolean;
  schedule: string | null;
  model: string;
  effort: Effort;
  task: string;
  /** Seulement s'il y a du nouveau : l'outil que Hive appelle à chaque échéance, et ses paramètres. */
  watch: { tool: string; input: Record<string, unknown> } | null;
  /** Plafond de dépenses en dollars par mois (null : sans plafond). */
  monthlyBudget: number | null;
}

/** La dernière vérification de l'outil surveillé (voir src/core/watch.ts). */
export interface WatchState {
  seen: string | null;
  checkedAt: string;
  outcome: 'reference' | 'rien' | 'lance' | 'occupe' | 'plafond' | 'erreur';
  message?: string;
  runId?: number;
}
export interface WatchInfo {
  state: WatchState | null;
  /** Les outils en lecture activés pour l'agent, que Hive peut appeler tout seul. */
  tools: Array<{ name: string; description: string; params: Array<{ name: string; description: string }> }>;
}

export interface Run {
  id: number;
  agent_id: string;
  trigger: string;
  task: string;
  dry_run: number;
  status: RunStatus;
  result: string | null;
  error: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number;
  started_at: string;
  ended_at: string | null;
  conversation_id: number | null;
  parent_run_id: number | null;
  /** L'exécution de scénario dont elle est une étape, l'id de l'étape, et l'élément traité (pour chaque). */
  scenario_run_id: number | null;
  scenario_step: string | null;
  scenario_item: number | null;
}

// ---- Scénarios (src/core/scenarios.ts, src/core/scenario-graph.ts)
/** La fin du scénario, comme destination d'un lien. */
export const END = '#fin';
export interface ScenarioStep {
  id: string;
  /** agent (par défaut) ou demander (une question pour toi). */
  kind?: 'agent' | 'demander';
  agent: string;
  /** Vide : la tâche habituelle de l'agent. La question, pour une étape « Demander ». */
  task: string;
  /** Pour chaque : une fois par élément de la liste donnée par l'étape d'avant. */
  forEach?: boolean;
  /** Ses actions « avec ton accord » : le scénario attend tes décisions avant de continuer. */
  waitApprovals?: boolean;
  /** Ses mails pour cette étape : avec ton accord ou directement (absent : le réglage de l'agent). */
  mailValidation?: 'avec_accord' | 'direct';
  position?: { x: number; y: number };
}
export interface ScenarioLink {
  from: string;
  /** Une étape, ou END. */
  to: string;
  when: 'termine' | 'erreur' | 'toujours' | 'choix';
  choice?: string;
  /** Un retour (vers une étape déjà passée) : le nombre de tours maximum. */
  max?: number;
}
export interface ScenarioInput {
  name: string;
  goal: string;
  steps: ScenarioStep[];
  links: ScenarioLink[];
  /** Plafond en dollars d'une exécution (null : sans plafond). */
  maxCost: number | null;
  enabled: boolean;
  schedule: string | null;
}
export type StepStatus = 'attente' | 'en_cours' | 'termine' | 'erreur' | 'annule' | 'ignoree';
export interface StepState {
  status: StepStatus;
  runIds: number[];
  choice: string | null;
  list: string[] | null;
  result: string | null;
  message: string | null;
  items: { total: number; done: number; failed: number } | null;
  questionId: number | null;
  attachRunId: number | null;
  back: { from: string; turn: number; max: number; result: string | null } | null;
}
/** Ce que ferait la reprise d'une exécution en échec, arrêtée ou coupée. */
export interface ResumePlan {
  refus: string | null;
  redo: string[];
  kept: string[];
  pendingApprovals: number;
  filesUntil: string | null;
}

export interface ScenarioRun {
  id: number;
  scenario_id: number | null;
  name: string;
  goal: string;
  steps: ScenarioStep[];
  links: ScenarioLink[];
  trigger: 'manuel' | 'planifie';
  dry_run: number;
  status: RunStatus;
  error: string | null;
  max_cost: number | null;
  /** null : une exécution d'avant les liens (la page la déduit des exécutions des étapes). Absent dans les listes. */
  state?: { steps: Record<string, StepState>; trace: Array<{ at: string; step: string | null; text: string }> } | null;
  started_at: string;
  ended_at: string | null;
}
export interface Scenario extends ScenarioInput {
  id: number;
  created_at: string;
  updated_at: string;
  runningRunId: number | null;
  lastRun: ScenarioRun | null;
  nextRun: string | null;
}
export type StepRun = Run & { waiting: { approvals: number; questions: number } };

export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  /** Le harnais choisi (harnais/<id>/harnais.ts) et son nom. */
  harness: string | null;
  harnessName: string | null;
  error?: string;
  settings?: Settings;
  /** Ce qu'il a coûté depuis le 1er du mois. */
  spentMonth?: number;
  running?: boolean;
  lastRun?: Run | null;
  nextRun?: string | null;
}

export interface ToolInfo {
  name: string;
  description: string;
  input_schema: unknown;
  access: 'lecture' | 'ecriture' | 'validation';
}

export interface Harness {
  id: string;
  name: string;
  description: string;
  error?: string;
}

export interface AgentDetail extends AgentSummary {
  files: string[];
  tools: ToolInfo[];
  state: Array<{ key: string; value: unknown; updated_at: string }>;
}

export interface RunEvent {
  id: number;
  run_id: number;
  at: string;
  type: string;
  title: string;
  data: unknown;
}

export interface Note {
  id: number;
  /** 'global' : lue par tous les agents. 'agents' : seulement par ceux de `agents`. */
  scope: 'global' | 'agents';
  agents: string[];
  title: string;
  content: string;
  author: string;
  /** Épinglée : les agents la lisent en entier à chaque exécution. Sinon, ils n'en voient que le titre. */
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export type NoteInput = Pick<Note, 'title' | 'content' | 'scope' | 'agents' | 'pinned'>;

/** La connexion à Hive : connecté ou non, mot de passe déjà choisi, et le nombre d'appareils connectés. */
export interface AuthState {
  connecte: boolean;
  motDePasseDefini: boolean;
  sessions?: number;
}

/** La clé d'API d'un agent (webhook) : elle n'est jamais renvoyée après sa création. */
export interface HookInfo {
  createdAt: string;
  lastUsedAt: string | null;
}

/** Une question qu'un agent te pose en cours d'exécution : il attend ta réponse. */
export interface Question {
  id: number;
  run_id: number;
  agent_id: string;
  /** Une question d'une étape « Demander » : son exécution de scénario, et le nom du scénario. */
  scenario_run_id: number | null;
  scenario_name: string | null;
  /** Pour une étape « Demander » : le résultat de l'étape qu'elle juge. */
  context: string | null;
  question: string;
  choices: string[];
  answer: string | null;
  status: 'en_attente' | 'repondue' | 'expiree' | 'annulee';
  created_at: string;
  answered_at: string | null;
}

export interface Approval {
  id: number;
  run_id: number | null;
  agent_id: string;
  tool: string;
  input: unknown;
  summary: string | null;
  status: 'en_attente' | 'acceptee' | 'refusee' | 'echec';
  result: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface Overview {
  runsToday: number;
  errorsToday: number;
  costMonth: number;
  pendingApprovals: number;
  pendingQuestions: number;
  unreadNotifications: number;
  models: string[];
  sourceEditing: boolean;
  timezone: string;
  apiKey: 'interface' | 'environnement' | 'aucune';
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  // Session fermée ou échue : l'application revient à l'écran de connexion (App.tsx).
  if (response.status === 401 && (data as { error?: string }).error === 'Connexion requise') window.dispatchEvent(new Event('hive:deconnecte'));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? `Erreur ${response.status}`);
  return data as T;
}

export const api = {
  authState: () => request<AuthState>('GET', '/api/auth/etat'),
  login: (motDePasse: string) => request<{ connecte: boolean }>('POST', '/api/auth/connexion', { motDePasse }),
  firstLogin: (code: string, motDePasse: string) => request<{ connecte: boolean }>('POST', '/api/auth/premiere-connexion', { code, motDePasse }),
  logout: () => request<{ connecte: boolean }>('POST', '/api/auth/deconnexion'),
  changePassword: (actuel: string, nouveau: string) => request<{ sessions: number }>('POST', '/api/auth/mot-de-passe', { actuel, nouveau }),
  logoutOthers: () => request<{ sessions: number }>('POST', '/api/auth/deconnecter-autres'),
  overview: () => request<Overview>('GET', '/api/overview'),
  agents: () => request<AgentSummary[]>('GET', '/api/agents'),
  agent: (id: string) => request<AgentDetail>('GET', `/api/agents/${id}`),
  harnesses: () => request<{ harnesses: Harness[]; roleTemplate: string }>('GET', '/api/harnais'),
  createAgent: (agent: { id: string; name: string; description: string; harness: string; instructions: string }) =>
    request<AgentSummary>('POST', '/api/agents', agent),
  updateAgent: (id: string, patch: { name?: string; description?: string }) => request<AgentSummary>('PUT', `/api/agents/${id}`, patch),
  deleteAgent: (id: string) => request<{ ok: boolean }>('DELETE', `/api/agents/${id}`),
  file: (id: string, name: string) =>
    request<{ name: string; content: string; editable: boolean }>('GET', `/api/agents/${id}/files/${encodeURIComponent(name)}`),
  saveFile: (id: string, name: string, content: string) =>
    request<{ ok: boolean; restart: boolean }>('PUT', `/api/agents/${id}/files/${encodeURIComponent(name)}`, { content }),
  saveSettings: (id: string, settings: Partial<Settings>) => request<Settings>('PUT', `/api/agents/${id}/settings`, settings),
  watch: (id: string) => request<WatchInfo>('GET', `/api/agents/${id}/watch`),
  checkWatch: (id: string) => request<WatchState>('POST', `/api/agents/${id}/watch/check`),
  previewSchedule: (expression: string) =>
    request<{ next: string[] } | { error: string }>('GET', `/api/schedule/preview?expression=${encodeURIComponent(expression)}`),
  startRun: (id: string, task: string, dryRun: boolean, extra: LaunchExtra = {}) =>
    request<{ runId: number }>('POST', `/api/agents/${id}/runs`, { task, dryRun, ...extra }),
  runFiles: (runId: number) => request<RunFile[]>('GET', `/api/runs/${runId}/fichiers`),
  scenarioRunFiles: (id: number) => request<Array<Omit<RunFile, 'received'> & { step: string | null }>>('GET', `/api/scenario-runs/${id}/fichiers`),
  sharedFiles: () => request<SharedFile[]>('GET', '/api/fichiers'),
  uploadSharedFile: (chemin: string, data: string) => request<SharedFile[]>('POST', '/api/fichiers', { chemin, data }),
  deleteSharedFile: (chemin: string) => request<SharedFile[]>('DELETE', `/api/fichiers?chemin=${encodeURIComponent(chemin)}`),
  runs: (agent?: string, limit = 50) => request<Run[]>('GET', `/api/runs?limit=${limit}${agent ? `&agent=${agent}` : ''}`),
  run: (id: number, after = 0) => request<{ run: Run; events: RunEvent[] }>('GET', `/api/runs/${id}?after=${after}`),
  cancelRun: (id: number) => request<{ cancelled: boolean }>('POST', `/api/runs/${id}/cancel`),
  addRetour: (id: number, avis: 'bien' | 'a_corriger', texte: string) => request<Note>('POST', `/api/runs/${id}/retour`, { avis, texte }),
  notes: () => request<Note[]>('GET', '/api/notes'),
  createNote: (note: NoteInput) => request<Note>('POST', '/api/notes', note),
  updateNote: (id: number, note: Partial<NoteInput>) => request<Note>('PUT', `/api/notes/${id}`, note),
  deleteNote: (id: number) => request<{ ok: boolean }>('DELETE', `/api/notes/${id}`),
  adoptNote: (id: number) => request<Note>('POST', `/api/notes/${id}/adopter`),
  approvals: (status?: Approval['status']) => request<Approval[]>('GET', `/api/approvals${status ? `?status=${status}` : ''}`),
  accept: (id: number) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/accept`),
  reject: (id: number, motif?: string) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/reject`, motif ? { motif } : undefined),
  hook: (id: string) => request<{ hook: HookInfo | null }>('GET', `/api/agents/${id}/adresse`),
  createHook: (id: string) => request<{ token: string; hook: HookInfo }>('POST', `/api/agents/${id}/adresse`),
  deleteHook: (id: string) => request<{ hook: null }>('DELETE', `/api/agents/${id}/adresse`),
  questions: (status?: Question['status']) => request<Question[]>('GET', `/api/questions${status ? `?status=${status}` : ''}`),
  answer: (id: number, reponse: string) => request<Question>('POST', `/api/questions/${id}/reponse`, { reponse }),
  scenarios: () => request<Scenario[]>('GET', '/api/scenarios'),
  scenario: (id: number) => request<Scenario & { runs: ScenarioRun[] }>('GET', `/api/scenarios/${id}`),
  createScenario: (scenario: ScenarioInput) => request<Scenario>('POST', '/api/scenarios', scenario),
  updateScenario: (id: number, scenario: ScenarioInput) => request<Scenario>('PUT', `/api/scenarios/${id}`, scenario),
  deleteScenario: (id: number) => request<{ ok: boolean }>('DELETE', `/api/scenarios/${id}`),
  startScenario: (id: number, dryRun: boolean) => request<{ scenarioRunId: number }>('POST', `/api/scenarios/${id}/runs`, { dryRun }),
  scenarioRun: (id: number) =>
    request<{ run: ScenarioRun; cost: number; stepRuns: StepRun[]; questions: Question[]; resume: ResumePlan | null }>('GET', `/api/scenario-runs/${id}`),
  cancelScenarioRun: (id: number) => request<{ cancelled: boolean }>('POST', `/api/scenario-runs/${id}/cancel`),
  resumeScenarioRun: (id: number) => request<{ scenarioRunId: number }>('POST', `/api/scenario-runs/${id}/resume`),
};

// ---- Outils : sources, catalogue, MCP, coffre, Google
export type Access = 'lecture' | 'ecriture' | 'validation';

export interface SourceTool {
  key: string;
  name: string;
  description: string;
  inputSchema: unknown;
  defaultAccess: Access;
  /** Niveaux qu'on peut choisir (aucun pour un outil exécuté par l'API). */
  choices: Access[];
  readOnlyHint?: boolean;
}

export interface ToolSource {
  id: string;
  kind: 'integre' | 'mcp';
  name: string;
  description: string;
  ready: boolean;
  message?: string;
  error?: string | null;
  details?: {
    transport: string;
    target: string;
    source: string;
    toolsAt: string | null;
    /** Serveurs distants : leur connexion OAuth. */
    oauth?: { configured: boolean; clientId: string | null; connected: boolean; redirectUri: string };
  };
  tools: SourceTool[];
}

export interface InstallField {
  name: string;
  label: string;
  secret: boolean;
  required: boolean;
  placeholder?: string;
  default?: string;
  format?: string;
}

export type InstallSpec =
  | { transport: 'http'; url: string; headers: InstallField[] }
  | { transport: 'stdio'; command: string; args: string[]; env: InstallField[] };

export interface CatalogEntry {
  id: string;
  name: string;
  description: string;
  publisher: string;
  homepage?: string;
  kind: 'integre' | 'mcp';
  verified: boolean;
  install?: InstallSpec;
  unsupported?: string;
  notes?: string;
  installed?: boolean;
}

export interface InstallRequest {
  id: string;
  name: string;
  description: string;
  source: string;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args: string[];
  fields: Array<{ kind: 'header' | 'env'; name: string; value: string; secret: boolean; format?: string }>;
}

export interface GoogleStatus {
  configured: boolean;
  connected: boolean;
  account: string | null;
  /** Le dossier auquel les outils Drive sont limités (avec ses sous-dossiers) ; null : tout le Drive. */
  folder: { id: string; name: string } | null;
  redirectUri: string;
}

export interface AgentTools {
  /** access : le niveau écrit dans le code. Celui choisi dans l'interface est dans active, clé harnais:<nom>. */
  declared: Array<{ name: string; description: string; access: Access; choices: Access[] }>;
  active: Array<{ tool_key: string; access: Access }>;
  sources: ToolSource[];
}

export const toolsApi = {
  sources: () => request<ToolSource[]>('GET', '/api/sources'),
  catalog: () => request<CatalogEntry[]>('GET', '/api/catalog'),
  install: (body: InstallRequest) => request<{ last_error: string | null; tools: unknown[] }>('POST', '/api/mcp-servers', body),
  refresh: (id: string) => request<{ tools: number }>('POST', `/api/mcp-servers/${id}/refresh`),
  remove: (id: string) => request<{ ok: boolean }>('DELETE', `/api/mcp-servers/${id}`),
  saveOAuthClient: (id: string, clientId: string, clientSecret: string) =>
    request<unknown>('PUT', `/api/mcp-servers/${id}/oauth/client`, { clientId, clientSecret }),
  startOAuth: (id: string) => request<{ url?: string; connected?: boolean }>('POST', `/api/mcp-servers/${id}/oauth/start`),
  disconnectOAuth: (id: string) => request<unknown>('POST', `/api/mcp-servers/${id}/oauth/disconnect`),
  vault: () => request<Array<{ name: string; updated_at: string }>>('GET', '/api/vault'),
  setSecret: (name: string, value: string) => request<{ ok: boolean }>('PUT', `/api/vault/${encodeURIComponent(name)}`, { value }),
  deleteSecret: (name: string) => request<{ ok: boolean }>('DELETE', `/api/vault/${encodeURIComponent(name)}`),
  agentTools: (id: string) => request<AgentTools>('GET', `/api/agents/${id}/tools`),
  saveAgentTools: (id: string, tools: Array<{ key: string; access: Access }>) =>
    request<{ ok: boolean }>('PUT', `/api/agents/${id}/tools`, { tools }),
  google: () => request<GoogleStatus>('GET', '/api/google/status'),
  saveGoogleClient: (clientId: string, clientSecret: string) =>
    request<GoogleStatus>('PUT', '/api/google/client', { clientId, clientSecret }),
  disconnectGoogle: () => request<GoogleStatus>('POST', '/api/google/disconnect'),
  setGoogleFolder: (link: string) => request<GoogleStatus>('PUT', '/api/google/folder', { link }),
  clearGoogleFolder: () => request<GoogleStatus>('DELETE', '/api/google/folder'),
  mail: () => request<MailView>('GET', '/api/mail'),
  createMailAccount: (account: MailAccountInput) => request<MailView>('POST', '/api/mail/comptes', account),
  updateMailAccount: (id: number, account: MailAccountInput) => request<MailView>('PUT', `/api/mail/comptes/${id}`, account),
  updateGoogleMailAccount: (id: number, account: { label: string; fromName: string | null; dailyLimit: number }) =>
    request<MailView>('PUT', `/api/mail/comptes/${id}`, account),
  deleteMailAccount: (id: number) => request<MailView>('DELETE', `/api/mail/comptes/${id}`),
  testMailAccount: (id: number, a?: string) => request<{ ok: boolean; message: string }>('POST', `/api/mail/comptes/${id}/test`, a ? { a } : {}),
};

// ---- Fichiers (src/core/run-files.ts, src/core/shared-files.ts)
/** Ce que le formulaire de Courrier ajoute à un lancement. */
export interface LaunchExtra {
  files?: Array<{ name: string; type: string; data: string }>;
  mailValidation?: 'avec_accord' | 'direct';
  mailLock?: { account?: string; to?: string[]; cc?: string[]; subject?: string; text?: string };
}
export interface RunFile {
  id: number;
  run_id: number;
  name: string;
  media_type: string;
  size: number;
  origin: 'produit' | 'depose';
  created_at: string;
  purged_at: string | null;
  /** Reçu d'une étape d'avant (scénario). */
  received: boolean;
}
export interface SharedFile {
  path: string;
  size: number;
  modified: string;
}

// ---- Mail (src/core/mail.ts)
export interface MailAccount {
  id: number;
  label: string;
  from_address: string;
  from_name: string | null;
  host: string;
  port: number;
  security: 'ssl' | 'starttls';
  username: string;
  daily_limit: number;
  /** smtp, ou google (connecté par OAuth : ni serveur ni mot de passe). */
  provider: 'smtp' | 'google';
  /** Il peut envoyer : son mot de passe, ou pour Google son jeton, est enregistré. */
  hasPassword: boolean;
  sentLastDay: number;
}
export interface MailAccountInput {
  label: string;
  fromAddress: string;
  fromName: string | null;
  host: string;
  port: number;
  security: 'ssl' | 'starttls';
  username: string;
  /** Absent à la modification : le mot de passe enregistré reste. */
  password?: string;
  dailyLimit: number;
}
export interface MailView {
  accounts: MailAccount[];
  /** Le client OAuth Google est enregistré (Outils → Google Drive) : on peut ajouter un compte Google. */
  googleReady: boolean;
  /** Une remarque après une action (ex. une autorisation Google laissée en place). */
  notice?: string;
  recent: Array<{ id: number; account: string; to: string[]; subject: string; attachments: string[]; sent_at: string; run_id: number | null }>;
}

// ---- Index du registre MCP
export type BrowseSort = 'popularite' | 'telechargements' | 'recents' | 'nom';
export interface BrowseItem extends CatalogEntry {
  stars: number | null;
  downloads: number | null;
  publishedAt: string | null;
  samePackage: number;
}
export interface RegistrySync {
  running: boolean;
  phase: 'copie' | 'popularite' | null;
  seen: number;
  lastSuccessAt: string | null;
  lastError: string | null;
  count: number;
  starsAvailable: boolean;
}

export const registryApi = {
  browse: (p: { q: string; sort: BrowseSort; kind: string; offset: number }) =>
    request<{ total: number; items: BrowseItem[]; sync: RegistrySync }>(
      'GET',
      `/api/registry/browse?${new URLSearchParams({ q: p.q, sort: p.sort, kind: p.kind, offset: String(p.offset) })}`,
    ),
  status: () => request<RegistrySync>('GET', '/api/registry/status'),
  sync: () => request<RegistrySync>('POST', '/api/registry/sync'),
};

// ---- Réglages
export interface ApiKeyStatus {
  source: 'interface' | 'environnement' | 'aucune';
  updatedAt: string | null;
}
export const settingsApi = {
  apiKey: () => request<ApiKeyStatus>('GET', '/api/settings/anthropic'),
  saveApiKey: (apiKey: string) => request<ApiKeyStatus>('PUT', '/api/settings/anthropic', { apiKey }),
  deleteApiKey: () => request<ApiKeyStatus>('DELETE', '/api/settings/anthropic'),
  testApiKey: () => request<{ ok: boolean }>('POST', '/api/settings/anthropic/test'),
};

// ---- La clé Google des voix Chirp 3 HD (Réglages → Voix) : pour tous les appareils, jamais réaffichée.
export const voiceApi = {
  googleKey: () => request<{ configured: boolean }>('GET', '/api/voix/google'),
  saveGoogleKey: (apiKey: string) => request<{ configured: boolean; voix: number }>('PUT', '/api/voix/google', { apiKey }),
  deleteGoogleKey: () => request<{ configured: boolean }>('DELETE', '/api/voix/google'),
};

// ---- Chat
export interface Conversation {
  id: number;
  agent_id: string;
  title: string;
  about_run_id: number | null;
  created_at: string;
  updated_at: string;
}
/** Un message du chat : ce que tu as écrit, et la réponse de l'agent (une exécution). */
export interface ChatMessage {
  runId: number;
  message: string;
  /** Les fichiers joints à ton message. */
  attachments: Array<{ name: string; kind: 'image' | 'document'; size: number }>;
  status: RunStatus;
  reply: string | null;
  /** La réponse en train de s'écrire, pendant qu'il travaille (reply reste vide jusqu'à la fin). */
  partial: string | null;
  error: string | null;
  startedAt: string;
  endedAt: string | null;
  /** Tâches confiées comprises. */
  costUsd: number;
  /** Ce qu'il fait, pendant qu'il travaille. */
  activity: string[];
  delegations: Array<{ runId: number; agentId: string; agentName: string; status: RunStatus }>;
  /** Les actions mises « À valider » par Hive ou les agents à qui il a confié une tâche, décidées ou non. */
  approvals: Array<Approval & { agentName: string }>;
}
/** Le rapport dont parle une conversation ouverte avec « Discuter ». */
export interface ConversationAbout {
  runId: number;
  agentId: string;
  agentName: string;
  task: string;
  startedAt: string;
}
export interface ConversationDetail {
  conversation: Conversation;
  agent: { id: string; name: string };
  about: ConversationAbout | null;
  messages: ChatMessage[];
  busy: boolean;
}
/** Un fichier joint à un message, en base64 (le serveur l'envoie à l'API Files). */
export interface ChatFile {
  name: string;
  type: string;
  data: string;
}
export const chatApi = {
  conversations: () => request<Conversation[]>('GET', '/api/conversations'),
  // visible : la page est à l'écran (une réponse qui arrive n'a pas besoin de notification).
  conversation: (id: number, visible = false) =>
    request<ConversationDetail>('GET', `/api/conversations/${id}${visible ? '?visible=1' : ''}`),
  // aboutRunId : la conversation part d'un rapport (« Discuter »), joint au message.
  // voice : dicté en conversation vocale (Hive répond en phrases courtes, lues à voix haute).
  start: (message: string, files: ChatFile[] = [], aboutRunId?: number, voice = false) =>
    request<{ id: number; runId: number }>('POST', '/api/conversations', { message, files, aboutRunId, voice }),
  send: (id: number, message: string, files: ChatFile[] = [], voice = false) =>
    request<{ runId: number }>('POST', `/api/conversations/${id}/messages`, { message, files, voice }),
  remove: (id: number) => request<{ ok: boolean }>('DELETE', `/api/conversations/${id}`),
  // La personnalité de Hive (Réglages) : vide, c'est le ton de son rôle.
  personality: () => request<Personality>('GET', '/api/chat/personnalite'),
  savePersonality: (personality: Personality) => request<Personality>('PUT', '/api/chat/personnalite', personality),
};
export interface Personality {
  ecrit: string;
  oral: string;
}

// ---- Dépenses Claude du mois, par agent
export interface CostsView {
  since: string;
  total: number;
  agents: Array<{ id: string; name: string; spent: number; runs: number; budget: number | null }>;
}
export const costsApi = { month: () => request<CostsView>('GET', '/api/couts') };

// ---- Sauvegarde dans Google Drive
export interface BackupView {
  folder: { id: string; name: string } | null;
  last: { at: string; ok: boolean; name?: string; size?: number; deleted?: number; error?: string } | null;
  next: string | null;
  googleConnected: boolean;
}
export const backupApi = {
  state: () => request<BackupView>('GET', '/api/backup'),
  setFolder: (link: string) => request<BackupView>('PUT', '/api/backup/folder', { link }),
  clearFolder: () => request<BackupView>('DELETE', '/api/backup/folder'),
  run: () => request<BackupView>('POST', '/api/backup/run'),
};

// ---- Notifications
export type PushTopic = 'validation' | 'chat' | 'erreur' | 'agent' | 'scenario';
export interface PushDevice {
  id: string;
  label: string;
  topics: PushTopic[];
  created_at: string;
  last_success_at: string | null;
  last_error: string | null;
}
/** Une notification envoyée par Hive (page Notifications). */
export interface SentNotification {
  id: number;
  topic: PushTopic;
  title: string;
  body: string;
  url: string;
  /** Appareils dont le service de push a accepté l'envoi. */
  sent: number;
  failed: number;
  created_at: string;
  read_at: string | null;
}
export interface PushInfo {
  publicKey: string;
  topics: Array<{ id: PushTopic; label: string }>;
  devices: PushDevice[];
}
export const pushApi = {
  info: () => request<PushInfo>('GET', '/api/push'),
  register: (subscription: PushSubscriptionJSON, label: string, topics?: PushTopic[]) =>
    request<PushDevice>('POST', '/api/push/devices', { subscription, label, topics }),
  setTopics: (id: string, topics: PushTopic[]) => request<{ ok: boolean }>('PUT', `/api/push/devices/${id}`, { topics }),
  remove: (id: string) => request<{ ok: boolean }>('DELETE', `/api/push/devices/${id}`),
  test: (id: string) => request<{ sent: number }>('POST', '/api/push/test', { id }),
  notifications: () => request<SentNotification[]>('GET', '/api/notifications'),
  markRead: (jusqua: number) => request<{ ok: boolean }>('POST', '/api/notifications/lues', { jusqua }),
};

// ---- Développement (src/api-dev.ts) : l'abonnement Claude Code, GitHub, les projets et les serveurs SSH
export interface UsageWindow {
  /** La part utilisée, de 0 à 1. */
  utilization: number;
  resetsAt: string | null;
}
export interface DevView {
  abonnement: {
    token: boolean;
    /** La version de Claude Code sur le serveur, ou null s'il n'y est pas installé. */
    installe: string | null;
    settings: { weekLimit: number; sessionLimit: number | null };
    usage: { week: UsageWindow | null; session: UsageWindow | null; at: string } | null;
    /** Le seuil dépassé, en une phrase (null : il reste de la marge). */
    depasse: string | null;
  };
  github: { connecte: boolean; compte: string | null };
  projets: DevProjet[];
  serveurs: DevServeur[];
}
export interface DevProjet {
  agentId: string;
  name: string;
  depot: { repo: string; defaultBranch: string; connectedAt: string } | null;
  espace: { ready: boolean; remote: string | null; repo: string | null; defaultBranch: string | null; branches: Array<{ name: string; date: string; subject: string }> };
  settings: { enabled: boolean; schedule: string | null; model: string };
  running: boolean;
  lastRun: Run | null;
  nextRun: string | null;
  /** Le nombre de tickets par colonne. */
  tickets: Record<StatutTicket, number>;
}
export interface DevServeur {
  id: number;
  name: string;
  host: string;
  port: number;
  username: string;
  mode: 'accord' | 'auto';
  /** limite : un utilisateur sans droits ; complet : sudo sans mot de passe. */
  acces: 'limite' | 'complet';
  public_key: string;
  host_key: string | null;
  created_at: string;
}
export type DevServeurInput = Pick<DevServeur, 'name' | 'host' | 'port' | 'username' | 'mode' | 'acces'>;
export interface GithubRepo {
  fullName: string;
  description: string | null;
  private: boolean;
  defaultBranch: string;
  pushedAt: string | null;
  url: string;
}

export const devApi = {
  view: () => request<DevView>('GET', '/api/dev'),
  saveClaudeToken: (token: string) => request<DevView>('PUT', '/api/dev/abonnement/token', { token }),
  forgetClaudeToken: () => request<DevView>('DELETE', '/api/dev/abonnement/token'),
  saveLimits: (limits: { weekLimit?: number; sessionLimit?: number | null }) => request<DevView>('PUT', '/api/dev/abonnement', limits),
  refreshUsage: () => request<DevView>('POST', '/api/dev/abonnement/actualiser'),
  saveGithubToken: (token: string) => request<DevView>('PUT', '/api/dev/github', { token }),
  forgetGithubToken: () => request<DevView>('DELETE', '/api/dev/github'),
  githubRepos: () => request<GithubRepo[]>('GET', '/api/dev/github/depots'),
  connectRepo: (repo: string) => request<DevView & { id: string }>('POST', '/api/dev/projets', { repo }),
  removeProject: (id: string) => request<DevView>('DELETE', `/api/dev/projets/${encodeURIComponent(id)}`),
  createServer: (serveur: DevServeurInput) => request<DevView & { id: number }>('POST', '/api/dev/serveurs', serveur),
  updateServer: (id: number, serveur: DevServeurInput) => request<DevView>('PUT', `/api/dev/serveurs/${id}`, serveur),
  deleteServer: (id: number) => request<DevView>('DELETE', `/api/dev/serveurs/${id}`),
  testServer: (id: number) => request<{ ok: boolean; message: string }>('POST', `/api/dev/serveurs/${id}/tester`),
};

// ---- La page d'un projet (Développement)
export interface VueDepot {
  pret: boolean;
  principale: string | null;
  base: string | null;
  /** null pendant que Claude Code travaille. */
  modifications: string[] | null;
  branches: Array<{ nom: string; date: string; sujet: string; commits: number }>;
  commits: Array<{ sha: string; date: string; auteur: string; sujet: string }>;
}
export type ModePublication = 'pr' | 'fusion' | 'main';
export interface DevProjetDetail {
  id: string;
  name: string;
  depot: { repo: string; defaultBranch: string; connectedAt: string; publication?: ModePublication } | null;
  /** La commande de vérification du projet, lancée par Hive après le travail (null : aucune). */
  verification: string | null;
  /** Le déploiement : la commande lancée sur un serveur quand le travail arrive dans la branche principale (null : aucun). */
  deploiement: { serveur: number; commande: string } | null;
  /** Les serveurs, pour choisir celui du déploiement. */
  serveurs: Array<{ id: number; name: string; mode: 'accord' | 'auto' }>;
  /** Claude Code consulte Fable (advisor) quand il le juge utile. */
  advisor: boolean;
  running: boolean;
  lastRun: Run | null;
  nextRun: string | null;
  vue: VueDepot;
  tickets: Ticket[];
}
export interface EtatPullRequest {
  numero: number;
  url: string;
  branche: string;
  etat: 'ouverte' | 'fusionnee' | 'fermee';
  titre: string;
}

export const projetApi = {
  projet: (id: string) => request<DevProjetDetail>('GET', `/api/dev/projets/${encodeURIComponent(id)}`),
  /** disponible : false sans dépôt GitHub ou sans jeton (l'état des branches sur GitHub n'est alors pas connu). */
  github: (id: string) => request<{ branches: string[]; prs: EtatPullRequest[]; disponible: boolean }>('GET', `/api/dev/projets/${encodeURIComponent(id)}/github`),
  publier: (id: string, branche: string) => request<{ number: number; url: string }>('POST', `/api/dev/projets/${encodeURIComponent(id)}/publier`, { branche }),
  publication: (id: string, mode: ModePublication) => request<unknown>('PUT', `/api/dev/projets/${encodeURIComponent(id)}/publication`, { mode }),
  verification: (id: string, commande: string | null) => request<{ verification: string | null }>('PUT', `/api/dev/projets/${encodeURIComponent(id)}/verification`, { commande }),
  deploiement: (id: string, deploiement: { serveur: number; commande: string } | null) =>
    request<{ deploiement: { serveur: number; commande: string } | null }>('PUT', `/api/dev/projets/${encodeURIComponent(id)}/deploiement`, { deploiement }),
  advisor: (id: string, actif: boolean) => request<{ advisor: boolean }>('PUT', `/api/dev/projets/${encodeURIComponent(id)}/advisor`, { actif }),
  traiter: (id: string, choix: { mode: 'tous' } | { mode: 'nombre'; nombre: number } | { mode: 'liste'; ids: number[] }) =>
    request<{ runId: number }>('POST', `/api/dev/projets/${encodeURIComponent(id)}/traiter`, choix),
};

// ---- Les tickets d'un projet
export type StatutTicket = 'a_faire' | 'en_cours' | 'bloque' | 'a_valider' | 'fini';
export interface Ticket {
  id: number;
  agent_id: string;
  titre: string;
  description: string;
  statut: StatutTicket;
  position: number;
  question: string | null;
  bilan: string | null;
  branche: string | null;
  pr_url: string | null;
  pr_numero: number | null;
  run_id: number | null;
  /** JSON : { commande, ok, code, delai, duree_s, sortie }. */
  verification: string | null;
  created_at: string;
  updated_at: string;
}
export interface Verification {
  commande: string;
  ok: boolean;
  code: number | null;
  delai: boolean;
  duree_s: number;
  sortie: string;
}

export const ticketApi = {
  creer: (projet: string, ticket: { titre: string; description: string }) => request<Ticket>('POST', `/api/dev/projets/${encodeURIComponent(projet)}/tickets`, ticket),
  modifier: (id: number, patch: { titre?: string; description?: string }) => request<Ticket>('PUT', `/api/dev/tickets/${id}`, patch),
  deplacer: (id: number, statut: StatutTicket, ou: 'debut' | 'fin' = 'fin') => request<Ticket>('POST', `/api/dev/tickets/${id}/deplacer`, { statut, ou }),
  ordonner: (id: number, sens: 'haut' | 'bas') => request<Ticket>('POST', `/api/dev/tickets/${id}/ordre`, { sens }),
  repondre: (id: number, reponse: string) => request<Ticket>('POST', `/api/dev/tickets/${id}/repondre`, { reponse }),
  supprimer: (id: number) => request<{ ok: boolean }>('DELETE', `/api/dev/tickets/${id}`),
};
