// Petits outils partagés par les pages : navigation, chargement de données, mise en forme, composants communs.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import hljs from 'highlight.js/lib/core';
import typescript from 'highlight.js/lib/languages/typescript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import type { RunStatus } from './api';

hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('json', json);
hljs.registerLanguage('markdown', markdown);

// ---- Navigation par le hash de l'URL (#/agents/carnet, #/runs/12…)
export function useRoute(): string[] {
  const read = () => window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const [parts, setParts] = useState(read);
  useEffect(() => {
    const onChange = () => setParts(read());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return parts;
}

export const go = (path: string) => {
  window.location.hash = path;
};

// ---- Chargement de données, avec rafraîchissement périodique facultatif
export function useData<T>(load: () => Promise<T>, deps: unknown[], refreshMs?: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(async () => {
    try {
      setData(await loadRef.current());
      setError(undefined);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    setData(undefined);
    void reload();
    if (!refreshMs) return;
    const timer = setInterval(reload, refreshMs);
    return () => clearInterval(timer);
  }, deps);
  return { data, error, reload, setData };
}

// ---- Mise en forme
const relative = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });
export function ago(iso: string | null | undefined): string {
  if (!iso) return '—';
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const abs = Math.abs(seconds);
  if (abs < 45) return seconds < 0 ? 'à l’instant' : 'dans un instant';
  if (abs < 3600) return relative.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return relative.format(Math.round(seconds / 3600), 'hour');
  return relative.format(Math.round(seconds / 86400), 'day');
}
export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'medium' }) : '—';
export function duration(start: string, end: string | null): string {
  const ms = (end ? new Date(end).getTime() : Date.now()) - new Date(start).getTime();
  return ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`;
}
export const usd = (n: number) => (n === 0 ? '0 $' : n < 0.01 ? `${(n * 100).toFixed(2)} ¢` : `${n.toFixed(2)} $`);
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} k` : String(n));

// ---- Composants
const STATUS: Record<RunStatus, { label: string; tone: string }> = {
  en_cours: { label: 'En cours', tone: 'info' },
  termine: { label: 'Terminé', tone: 'ok' },
  erreur: { label: 'Erreur', tone: 'bad' },
  annule: { label: 'Arrêté', tone: 'muted' },
  interrompu: { label: 'Interrompu', tone: 'warn' },
};
export function StatusBadge({ status }: { status: RunStatus }) {
  const s = STATUS[status] ?? { label: status, tone: 'muted' };
  return <span className={`badge ${s.tone}`}>{s.label}</span>;
}

const ACCESS: Record<string, { label: string; tone: string; hint: string }> = {
  lecture: { label: 'lecture', tone: 'muted', hint: 'Exécuté directement, même en simulation' },
  ecriture: { label: 'écriture', tone: 'warn', hint: 'Exécuté directement, sauf en simulation' },
  validation: { label: 'validation', tone: 'info', hint: 'Mis en attente dans « À valider »' },
};
export function AccessBadge({ access }: { access: string }) {
  const a = ACCESS[access] ?? { label: access, tone: 'muted', hint: '' };
  return (
    <span className={`badge ${a.tone}`} title={a.hint}>
      {a.label}
    </span>
  );
}

export function Code({ code, language }: { code: string; language: 'typescript' | 'json' | 'markdown' }) {
  const html = hljs.highlight(code, { language }).value;
  return (
    <pre className="code">
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}

export function Json({ value }: { value: unknown }) {
  return <Code code={JSON.stringify(value, null, 2) ?? 'undefined'} language="json" />;
}

export function Fold({ summary, children, open }: { summary: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="fold" open={open}>
      <summary>{summary}</summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

export function ErrorBox({ message }: { message?: string }) {
  return message ? <div className="error-box">{message}</div> : null;
}

export const languageOf = (file: string) => (file.endsWith('.ts') ? 'typescript' : file.endsWith('.json') ? 'json' : 'markdown');
