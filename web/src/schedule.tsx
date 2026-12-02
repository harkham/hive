// L'horaire d'un lancement automatique (un agent, un scénario) : l'expression cron, des exemples, et ce qu'elle veut
// dire en français avec les prochaines dates.
import { useEffect, useState } from 'react';
import { api } from './api';
import { describeCron } from './cron-text';
import { dateTime } from './lib';

const PRESETS: Array<[string, string]> = [
  ['Tous les jours à 8 h', '0 8 * * *'],
  ['En semaine à 8 h', '0 8 * * 1-5'],
  ['Toutes les heures', '0 * * * *'],
  ['Toutes les 15 minutes', '*/15 * * * *'],
  ['Le lundi à 9 h', '0 9 * * 1'],
  ['Le 1er du mois à 9 h', '0 9 1 * *'],
];

export function ScheduleField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [preview, setPreview] = useState<{ next: string[] } | { error: string }>();

  useEffect(() => {
    if (!value.trim()) return setPreview(undefined);
    const timer = setTimeout(() => api.previewSchedule(value.trim()).then(setPreview), 300);
    return () => clearTimeout(timer);
  }, [value]);

  return (
    <>
      <div className="row">
        <input
          className="mono wide-input"
          value={value}
          placeholder="Horaire cron, ex. 0 8 * * *"
          aria-label="Horaire (expression cron, heure de Paris)"
          onChange={(e) => onChange(e.target.value)}
        />
        <select className="presets-select" value="" onChange={(e) => e.target.value && onChange(e.target.value)} aria-label="Exemples d’horaires">
          <option value="">Exemples…</option>
          {PRESETS.map(([label, preset]) => (
            <option key={preset} value={preset}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {value.trim() && (
        <p className="muted small">
          {preview && 'error' in preview ? (
            <span className="bad-text">{preview.error}</span>
          ) : (
            <>
              {describeCron(value)}
              {preview && 'next' in preview && preview.next.length > 0 && ` : ${preview.next.map((d) => dateTime(d)).join(', ')}`}
            </>
          )}
        </p>
      )}
    </>
  );
}
