// Accès à l'API du serveur et types des données échangées.

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type RunStatus = 'en_cours' | 'termine' | 'erreur' | 'annule' | 'interrompu';

export interface Settings {
  enabled: boolean;
  schedule: string | null;
  model: string;
  effort: Effort;
  task: string;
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
}

export interface AgentSummary {
  id: string;
  name: string;
  description: string;
  error?: string;
  settings?: Settings;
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
  scope: string;
  title: string;
  content: string;
  author: string;
  created_at: string;
  updated_at: string;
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
  models: string[];
  sourceEditing: boolean;
  timezone: string;
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((data as { error?: string }).error ?? `Erreur ${response.status}`);
  return data as T;
}

export const api = {
  overview: () => request<Overview>('GET', '/api/overview'),
  agents: () => request<AgentSummary[]>('GET', '/api/agents'),
  agent: (id: string) => request<AgentDetail>('GET', `/api/agents/${id}`),
  file: (id: string, name: string) =>
    request<{ name: string; content: string; editable: boolean }>('GET', `/api/agents/${id}/files/${encodeURIComponent(name)}`),
  saveFile: (id: string, name: string, content: string) =>
    request<{ ok: boolean; restart: boolean }>('PUT', `/api/agents/${id}/files/${encodeURIComponent(name)}`, { content }),
  saveSettings: (id: string, settings: Partial<Settings>) => request<Settings>('PUT', `/api/agents/${id}/settings`, settings),
  previewSchedule: (expression: string) =>
    request<{ next: string[] } | { error: string }>('GET', `/api/schedule/preview?expression=${encodeURIComponent(expression)}`),
  startRun: (id: string, task: string, dryRun: boolean) => request<{ runId: number }>('POST', `/api/agents/${id}/runs`, { task, dryRun }),
  runs: (agent?: string, limit = 50) => request<Run[]>('GET', `/api/runs?limit=${limit}${agent ? `&agent=${agent}` : ''}`),
  run: (id: number, after = 0) => request<{ run: Run; events: RunEvent[] }>('GET', `/api/runs/${id}?after=${after}`),
  cancelRun: (id: number) => request<{ cancelled: boolean }>('POST', `/api/runs/${id}/cancel`),
  notes: () => request<Note[]>('GET', '/api/notes'),
  createNote: (note: { title: string; content: string; scope: string }) => request<Note>('POST', '/api/notes', note),
  updateNote: (id: number, note: { title: string; content: string; scope: string }) => request<Note>('PUT', `/api/notes/${id}`, note),
  deleteNote: (id: number) => request<{ ok: boolean }>('DELETE', `/api/notes/${id}`),
  approvals: (status?: Approval['status']) => request<Approval[]>('GET', `/api/approvals${status ? `?status=${status}` : ''}`),
  accept: (id: number) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/accept`),
  reject: (id: number) => request<{ ok: boolean }>('POST', `/api/approvals/${id}/reject`),
};
