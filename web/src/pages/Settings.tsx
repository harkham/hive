// Réglages : la clé de l'API Claude (rangée dans le coffre, jamais réaffichée).
import { useState } from 'react';
import { settingsApi } from '../api';
import { dateTime, ErrorBox, Icon, useData } from '../lib';

const SOURCE_LABEL = {
  interface: 'Clé enregistrée ici, dans le coffre',
  environnement: 'Clé lue dans la variable ANTHROPIC_API_KEY (.env ou Secret du serveur)',
  aucune: 'Aucune clé : les agents ne peuvent pas appeler Claude',
} as const;

export function SettingsPage({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(settingsApi.apiKey, []);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ ok: true, text: success });
      setKey('');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    reload();
    onChange();
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Réglages</h1>
          <p className="lead">La clé qui permet à tes agents d’appeler Claude.</p>
        </div>
      </header>

      <section className="panel form">
        <h2>Clé API Claude</h2>
        {status && (
          <p className={`key-status ${status.source}`}>
            <Icon name="key" />
            <span>
              {SOURCE_LABEL[status.source]}
              {status.updatedAt && <span className="muted"> (depuis le {dateTime(status.updatedAt)})</span>}
            </span>
          </p>
        )}
        <label className="field">
          <span>{status?.source === 'aucune' ? 'Ta clé' : 'Remplacer par une nouvelle clé'}</span>
          <input
            type="password"
            autoComplete="off"
            placeholder="sk-ant-…"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && key && act(() => settingsApi.saveApiKey(key), 'Clé vérifiée et enregistrée.')}
          />
        </label>
        <p className="muted small">
          Crée-la sur <a href="https://platform.claude.com">platform.claude.com</a>, rubrique API Keys. Elle est vérifiée par un appel gratuit avant
          d’être enregistrée, puis chiffrée dans le coffre : elle ne sera plus jamais affichée. Une clé enregistrée ici passe avant celle de
          l’environnement.
        </p>
        {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
        <div className="row">
          <button className="primary" disabled={!key || busy} onClick={() => act(() => settingsApi.saveApiKey(key), 'Clé vérifiée et enregistrée.')}>
            {busy ? 'Vérification…' : 'Vérifier et enregistrer'}
          </button>
          {status && status.source !== 'aucune' && (
            <button disabled={busy} onClick={() => act(() => settingsApi.testApiKey(), 'La clé active fonctionne.')}>
              Tester la clé active
            </button>
          )}
          {status?.source === 'interface' && (
            <button className="ghost" disabled={busy} onClick={() => act(() => settingsApi.deleteApiKey(), 'Clé retirée du coffre.')}>
              Retirer cette clé
            </button>
          )}
        </div>
      </section>
    </>
  );
}
