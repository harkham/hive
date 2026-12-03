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
export const TRIGGER_LABEL: Record<string, string> = {
  manuel: 'Interface',
  planifie: 'Planification',
  nouveaute: 'Nouveauté',
  scenario: 'Scénario',
  webhook: 'Appel externe',
  cli: 'Terminal',
  test: 'Test',
  chat: 'Chat',
  agent: 'Autre agent',
};
export const tokens = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)} k` : String(n));

// ---- Composants
export const STATUS: Record<RunStatus, { label: string; tone: string }> = {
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
  lecture: { label: 'Lecture', tone: 'muted', hint: 'Exécuté directement, même en simulation' },
  ecriture: { label: 'Écriture', tone: 'write', hint: 'Exécuté directement, sauf en simulation' },
  validation: { label: 'Avec ton accord', tone: 'honey', hint: 'Mis en attente dans « À valider »' },
  api: { label: 'Exécuté par l’API', tone: 'muted', hint: 'Lancé par l’API Claude elle-même : Hive ne peut ni le simuler ni le mettre en attente' },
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

/** Un écran vide : ce qui manque, en une phrase, et quoi faire. compact : dans une section, sous un titre. */
export function EmptyState({
  icon,
  title,
  children,
  action,
  compact,
}: {
  icon: keyof typeof ICONS;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'empty-state compact' : 'empty-state'}>
      <span className="empty-icon" aria-hidden>
        <Icon name={icon} size={compact ? 18 : 22} />
      </span>
      <strong className="empty-title">{title}</strong>
      {children && <p className="empty-text">{children}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}

export function ErrorBox({ message }: { message?: string }) {
  return message ? <div className="error-box">{message}</div> : null;
}

export const languageOf = (file: string) => (file.endsWith('.ts') ? 'typescript' : file.endsWith('.json') ? 'json' : 'markdown');

// ---- Icônes (traits fins, dessinées pour Hive)
const ICONS = {
  agents: 'M12 2.8 19.8 7.3v9.4L12 21.2l-7.8-4.5V7.3z M12 8.6l3 1.7v3.4L12 15.4l-3-1.7v-3.4z',
  approve: 'M12 3 4.5 6v5.5c0 4.6 3.2 8.2 7.5 9.5 4.3-1.3 7.5-4.9 7.5-9.5V6z M8.8 12.2l2.2 2.2 4.4-4.6',
  notes: 'M6 3.5h10.5A1.5 1.5 0 0 1 18 5v15.5H7.5A1.5 1.5 0 0 1 6 19z M9.5 8h5 M9.5 11.5h5 M18 20.5H7.5A1.5 1.5 0 0 1 6 19',
  history: 'M12 20.5a8.5 8.5 0 1 0-8.5-8.5 M3.5 12V7.5 M3.5 12h4.5 M12 7.5V12l3 2',
  back: 'M14.5 6 8.5 12l6 6',
  sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M12 2.5v2 M12 19.5v2 M4.6 4.6l1.4 1.4 M18 18l1.4 1.4 M2.5 12h2 M19.5 12h2 M4.6 19.4 6 18 M18 6l1.4-1.4',
  moon: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.5 7.5 0 1 0 10 10z',
  play: 'M8 5.5v13l10.5-6.5z',
  tools: 'M9 3.5v4 M15 3.5v4 M7 7.5h10v3.5a5 5 0 0 1-10 0z M12 16v4.5',
  lock: 'M7 10.5V8a5 5 0 0 1 10 0v2.5 M5.5 10.5h13v10h-13z M12 14.5v2.5',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z M15.5 15.5l5 5',
  plus: 'M12 5v14 M5 12h14',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19.4 13.5a7.6 7.6 0 0 0 0-3l2-1.6-2-3.4-2.4.9a7.5 7.5 0 0 0-2.6-1.5L14 2.5h-4l-.4 2.4A7.5 7.5 0 0 0 7 6.4l-2.4-.9-2 3.4 2 1.6a7.6 7.6 0 0 0 0 3l-2 1.6 2 3.4 2.4-.9a7.5 7.5 0 0 0 2.6 1.5l.4 2.4h4l.4-2.4a7.5 7.5 0 0 0 2.6-1.5l2.4.9 2-3.4z',
  key: 'M14.5 9.5a4.5 4.5 0 1 1-1.3-3.2 4.5 4.5 0 0 1 1.3 3.2z M13.2 12.7 20.5 20 M17.5 17l2-2 M15.5 15l1.5-1.5',
  star: 'M12 3.8l2.5 5.1 5.6.8-4 3.9.9 5.6-5-2.6-5 2.6.9-5.6-4-3.9 5.6-.8z',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19.5h14',
  external: 'M14 4.5h5.5V10 M19.5 4.5 11 13 M17 13.5v5a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 4 18.5v-10A1.5 1.5 0 0 1 5.5 7h5',
  stop: 'M7 7h10v10H7z',
  pin: 'M9 3.5h6 M10 3.5v5.5L7 12.5h10L14 9V3.5 M12 12.5v8',
  chat: 'M12 3.2 19.6 7.6v8.8L12 20.8l-2.2-1.3L6 21.2v-3.5L4.4 16.4V7.6z M8.5 10.5h7 M8.5 13.5h4.5',
  send: 'M4.5 12h13 M12.5 6.5 18 12l-5.5 5.5',
  voice: 'M4 10v4 M8 7v10 M12 4v16 M16 7v10 M20 10v4',
  mic: 'M12 3.5a2.5 2.5 0 0 1 2.5 2.5v5a2.5 2.5 0 0 1-5 0V6A2.5 2.5 0 0 1 12 3.5z M6.5 11a5.5 5.5 0 0 0 11 0 M12 16.5v4 M9 20.5h6',
  clip: 'M19.5 11.5l-7.4 7.4a4.6 4.6 0 0 1-6.5-6.5l7.7-7.7a3.1 3.1 0 0 1 4.4 4.4l-7.7 7.7a1.5 1.5 0 0 1-2.2-2.2l7-7',
  web: 'M12 20.5a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17z M3.5 12h17 M12 3.5c2.4 2.3 3.5 5.2 3.5 8.5s-1.1 6.2-3.5 8.5c-2.4-2.3-3.5-5.2-3.5-8.5s1.1-6.2 3.5-8.5z',
  // Un scénario : trois alvéoles reliées, l'une après l'autre.
  flow: 'M6 2.8 9 4.5v3.4L6 9.6 3 7.9V4.5z M18 8.3 21 10v3.4l-3 1.7-3-1.7V10z M6 14.4 9 16.1v3.4L6 21.2l-3-1.7v-3.4z M9 6.6l6 4.6 M15 13.2l-6 4.4',
  up: 'M6 14.5 12 8.5l6 6',
  close: 'M6.5 6.5l11 11 M17.5 6.5l-11 11',
  menu: 'M4.5 7h15 M4.5 12h15 M4.5 17h15',
  bell: 'M6.5 16.5V11a5.5 5.5 0 0 1 11 0v5.5l1.5 2h-14z M10 21h4',
  down: 'M6 9.5 12 15.5l6-6',
  // Du code dans une alvéole : la section Développement.
  code: 'M12 2.8 19.8 7.3v9.4L12 21.2l-7.8-4.5V7.3z M10 9.5 7.5 12l2.5 2.5 M14 9.5l2.5 2.5-2.5 2.5',
} as const;

export function Icon({ name, size = 18 }: { name: keyof typeof ICONS; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      <path d={ICONS[name]} />
    </svg>
  );
}

/** Le logo : une alvéole pleine dans une alvéole. */
/** La cloche du téléphone (barre du haut, barre du Chat) : vers la page Notifications, avec le nombre de non vues. */
export function NotificationBell({ count, active }: { count: number; active?: boolean }) {
  const label = count ? `Notifications, ${count} non vue${count > 1 ? 's' : ''}` : 'Notifications';
  return (
    <a className="bell" href="#/notifications" aria-label={label} aria-current={active ? 'page' : undefined}>
      <Icon name="bell" size={21} />
      {count ? (
        <span className="bell-count" aria-hidden>
          {count}
        </span>
      ) : null}
    </a>
  );
}

export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      <path d="M16 2.5 27.7 9.25v13.5L16 29.5 4.3 22.75V9.25z" fill="none" stroke="var(--honey)" strokeWidth="2" strokeLinejoin="round" />
      <path d="M16 10l5.2 3v6L16 22l-5.2-3v-6z" fill="var(--honey)" />
    </svg>
  );
}

/** L'état d'un agent, en alvéole : pleine quand il travaille, contour quand il attend. */
export type AgentState = 'running' | 'scheduled' | 'manual' | 'error';
export function HexGlyph({ state, size = 14 }: { state: AgentState; size?: number }) {
  return (
    <svg className={`hex-glyph ${state}`} width={size} height={size} viewBox="0 0 16 16" aria-hidden>
      <path d="M8 1.2 14 4.6v6.8L8 14.8 2 11.4V4.6z" />
    </svg>
  );
}

// ---- Thème : celui du système par défaut, ou celui choisi (gardé dans ce navigateur)
type Theme = 'light' | 'dark';
const systemTheme = (): Theme => (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
function storedTheme(): Theme | null {
  try {
    const value = localStorage.getItem('hive-theme');
    return value === 'light' || value === 'dark' ? value : null;
  } catch {
    return null;
  }
}
export function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => storedTheme() ?? systemTheme());
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  const toggle = () =>
    setTheme((current) => {
      const next = current === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('hive-theme', next);
      } catch {
        // stockage indisponible (navigation privée) : le choix ne vaut que pour cette page
      }
      return next;
    });
  return [theme, toggle];
}

// ---- Palette : miel (par défaut) ou une autre, choisie pour chaque appareil (gardée dans ce navigateur).
// fond : le fond sombre de la palette, montré dans le nuancier ; favicon : la couleur de l'alvéole dans l'onglet.
export const PALETTES = {
  miel: { label: 'Miel', detail: 'Le thème de Hive : le miel pour ce qui demande ton geste, le pervenche pour Claude.', fond: '#0b1322', accent: '#f2b23a', second: '#3d4bd6', favicon: '#f4b740' },
  fuchsia: { label: 'Fuchsia et cyan', detail: 'Le fuchsia pour ce qui demande ton geste, le cyan pour Claude.', fond: '#0b1322', accent: '#c2187f', second: '#0b6b86', favicon: '#f472b6' },
  palenight: { label: 'Palenight', detail: 'Inspirée du thème d’éditeur : un fond indigo, le violet pour ton geste, le bleu pour Claude.', fond: '#292d3e', accent: '#c792ea', second: '#82aaff', favicon: '#c792ea' },
  catppuccin: { label: 'Catppuccin', detail: 'Mocha en sombre, Latte en clair : le mauve pour ton geste, le bleu pour Claude.', fond: '#1e1e2e', accent: '#cba6f7', second: '#89b4fa', favicon: '#cba6f7' },
  tokyo: { label: 'Tokyo Night', detail: 'Night en sombre, Day en clair : le bleu pour ton geste, le magenta pour Claude.', fond: '#1a1b26', accent: '#7aa2f7', second: '#d2a6f7', favicon: '#7aa2f7' },
  rosepine: { label: 'Rosé Pine', detail: 'Main en sombre, Dawn en clair : le rose pour ton geste, l’iris pour Claude.', fond: '#191724', accent: '#ebbcba', second: '#c4a7e7', favicon: '#ebbcba' },
  menthe: { label: 'Menthe et rose', detail: 'Un fond ardoise, la menthe pour ton geste, le rose pour Claude.', fond: '#272930', accent: '#5dcdbb', second: '#e09bb8', favicon: '#5dcdbb' },
} as const;
export type Palette = keyof typeof PALETTES;

/** Le favicon suit la palette (l'icône de l'app installée, en PNG, reste au miel). */
const faviconSvg = (fill: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><path d="M16 1.8 28.4 9v14.2L16 30.2 3.6 23.2V9z" fill="#0b1322" stroke="${fill}" stroke-width="2.4" stroke-linejoin="round"/><path d="M16 10.2l5.4 3.1v6.3L16 22.8l-5.4-3.2v-6.3z" fill="${fill}"/></svg>`;

export function storedPalette(): Palette {
  try {
    const value = localStorage.getItem('hive-palette');
    return value && Object.hasOwn(PALETTES, value) ? (value as Palette) : 'miel';
  } catch {
    return 'miel';
  }
}

/** Applique la palette à la page : attribut data-palette (styles.css) et favicon. */
export function applyPalette(palette: Palette): void {
  if (palette === 'miel') delete document.documentElement.dataset.palette;
  else document.documentElement.dataset.palette = palette;
  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) icon.href = palette === 'miel' ? '/favicon.svg' : `data:image/svg+xml,${encodeURIComponent(faviconSvg(PALETTES[palette].favicon))}`;
}

export function usePalette(): [Palette, (palette: Palette) => void] {
  const [palette, setPalette] = useState<Palette>(storedPalette);
  const choose = (next: Palette) => {
    setPalette(next);
    applyPalette(next);
    try {
      if (next === 'miel') localStorage.removeItem('hive-palette');
      else localStorage.setItem('hive-palette', next);
    } catch {
      // stockage indisponible : le choix ne vaut que pour cette page
    }
  };
  return [palette, choose];
}

// ---- Réglages en lignes (page Réglages, onglet Réglages d'un agent)
export type RowState = 'ok' | 'honey' | 'bad' | 'neutre';

/** Un réglage sur une ligne (état, nom, ce qui compte), qu'on déplie pour le changer : comme les outils installés. */
export function SettingRow({
  id,
  state,
  name,
  info,
  defaultOpen = false,
  children,
}: {
  id: string;
  state: RowState;
  name: string;
  info: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={`source-row${open ? ' open' : ''}`}>
      <button type="button" className="source-row-head" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        <span className={`source-dot ${state}`} aria-hidden />
        <span className="source-name">{name}</span>
        <span className={`source-info ${state}`}>{info}</span>
        <span className="source-count" />
        <span className="source-chevron" aria-hidden />
      </button>
      {open && (
        <div className="source-body" id={id}>
          {children}
        </div>
      )}
    </div>
  );
}

// ---- Fichiers joints (chat, formulaire de Courrier)
export function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // « data:<type>;base64,<données> » : on garde les données.
    reader.onload = () => resolve(String(reader.result).split(',', 2)[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error(`Lecture impossible : ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function fileSize(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} Ko` : `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;
}

/** Des fichiers joints : envoyés (sous ton message) ou à envoyer (au-dessus de la zone de saisie, avec onRemove). */
export function FileChips({ files, onRemove }: { files: Array<{ name: string; size: number }>; onRemove?: (index: number) => void }) {
  return (
    <ul className="chat-files">
      {files.map((file, i) => (
        <li key={`${file.name}-${i}`}>
          <Icon name="clip" size={14} />
          <span className="chat-file-name">{file.name}</span>
          <span className="chat-file-size">{fileSize(file.size)}</span>
          {onRemove && (
            <button className="ghost" onClick={() => onRemove(i)} aria-label={`Retirer ${file.name}`} title="Retirer">
              ×
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
