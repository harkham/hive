// Réglages : la clé de l'API Claude (rangée dans le coffre, jamais réaffichée), et les notifications sur ce téléphone.
import { useEffect, useState } from 'react';
import { pushApi, settingsApi, type PushTopic } from '../api';
import { ago, dateTime, ErrorBox, Icon, useData } from '../lib';
import { currentSubscription, deviceIdOf, deviceLabel, pushSupported, subscribe, useInstall } from '../push';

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
          <p className="lead">La clé qui permet à tes agents d’appeler Claude, et les notifications sur ton téléphone.</p>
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

      <Notifications />
    </>
  );
}

/** L'app sur l'écran d'accueil et les notifications de cet appareil, plus la liste des autres appareils. */
function Notifications() {
  const { data: info, reload } = useData(pushApi.info, []);
  const install = useInstall();
  // L'identifiant de cet appareil s'il est abonné (calculé depuis l'abonnement du navigateur).
  const [thisId, setThisId] = useState<string | null>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    void currentSubscription().then(async (sub) => setThisId(sub ? await deviceIdOf(sub.endpoint) : null));
  }, [info]);

  const supported = pushSupported();
  const permission = supported ? Notification.permission : 'denied';
  const device = info?.devices.find((d) => d.id === thisId);
  const others = info?.devices.filter((d) => d.id !== thisId) ?? [];

  async function act(action: () => Promise<unknown>, success?: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      if (success) setMessage({ ok: true, text: success });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    await reload();
  }

  const enable = () =>
    act(async () => {
      const subscription = await subscribe(info!.publicKey);
      await pushApi.register(subscription.toJSON(), deviceLabel());
    }, 'Notifications activées sur cet appareil.');

  const toggle = (topic: PushTopic, on: boolean) =>
    device && act(() => pushApi.setTopics(device.id, on ? [...device.topics, topic] : device.topics.filter((t) => t !== topic)));

  const disable = () =>
    act(async () => {
      await (await currentSubscription())?.unsubscribe();
      if (device) await pushApi.remove(device.id);
      setThisId(null);
    }, 'Notifications désactivées sur cet appareil.');

  return (
    <section className="panel form">
      <h2>Sur ton téléphone</h2>

      <div className="install-row">
        <img src="/icons/icon-192.png" alt="" width={44} height={44} />
        <div>
          {install.installed ? (
            <p>Hive est ouvert comme une app.</p>
          ) : (
            <p>
              Installe Hive sur ton écran d’accueil : il s’ouvre comme une app, directement sur le chat.
              {!install.canInstall && ' Dans Chrome sur Android : menu ⋮, puis « Ajouter à l’écran d’accueil ».'}
            </p>
          )}
        </div>
        {install.canInstall && (
          <button className="primary" onClick={() => void install.install()}>
            Installer
          </button>
        )}
      </div>

      {!supported ? (
        <p className="warning-box">Ce navigateur ne gère pas les notifications. Sur Android, ouvre Hive dans Chrome.</p>
      ) : permission === 'denied' && !device ? (
        <p className="warning-box">
          Les notifications sont bloquées pour Hive dans ce navigateur. Autorise-les dans les réglages du site (le cadenas à gauche de l’adresse),
          puis reviens ici.
        </p>
      ) : !device ? (
        <>
          <p className="muted">
            Reçois une notification quand une action attend ta décision, quand Hive a répondu alors que tu étais ailleurs, ou quand un agent
            planifié échoue. Le contenu est chiffré de bout en bout : le service de push de ton navigateur le transmet sans pouvoir le lire.
          </p>
          <div className="row">
            <button className="primary" disabled={busy || !info || thisId === undefined} onClick={enable}>
              Activer sur cet appareil
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted">Cet appareil ({device.label}) reçoit :</p>
          <div className="topic-list">
            {info!.topics.map((topic) => (
              <label key={topic.id} className="check">
                <input type="checkbox" checked={device.topics.includes(topic.id)} disabled={busy} onChange={(e) => toggle(topic.id, e.target.checked)} />
                <span>{topic.label}</span>
              </label>
            ))}
          </div>
          {device.last_error && <ErrorBox message={`Dernier envoi en échec : ${device.last_error}`} />}
          <div className="row">
            <button disabled={busy} onClick={() => act(() => pushApi.test(device.id), 'Notification de test envoyée : elle doit arriver dans quelques secondes.')}>
              Envoyer un test
            </button>
            <button className="ghost" disabled={busy} onClick={disable}>
              Désactiver sur cet appareil
            </button>
          </div>
        </>
      )}

      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}

      {others.length > 0 && (
        <>
          <h3 className="devices-title">Autres appareils</h3>
          <ul className="device-list">
            {others.map((d) => (
              <li key={d.id}>
                <span>
                  <strong>{d.label}</strong>
                  <small className="muted">
                    {d.last_error ? `En échec : ${d.last_error}` : d.last_success_at ? `Dernière notification ${ago(d.last_success_at)}` : `Ajouté ${ago(d.created_at)}`}
                  </small>
                </span>
                <button className="ghost" disabled={busy} onClick={() => act(() => pushApi.remove(d.id))}>
                  Retirer
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
