// Réglages : la clé de l'API Claude (rangée dans le coffre, jamais réaffichée), l'app et les notifications sur ce téléphone,
// la personnalité de Hive et la voix de la conversation vocale. Une ligne par réglage, qu'on déplie pour le changer.
import { useEffect, useState } from 'react';
import { api, backupApi, chatApi, pushApi, settingsApi, voiceApi, type Personality, type PushTopic } from '../api';
import { ago, dateTime, ErrorBox, Icon, PALETTES, SettingRow, useData, usePalette, useTheme, type Palette, type RowState } from '../lib';
import { currentSubscription, deviceIdOf, deviceLabel, pushSupported, subscribe, useInstall } from '../push';
import { useFrenchVoices, useServerVoices, useVoicePrefs, VoiceFields, voiceSummary } from '../voice';

/** La clé active, en une ligne. */
const KEY_INFO = {
  interface: 'Enregistrée dans le coffre',
  environnement: 'Lue dans l’environnement du serveur (ANTHROPIC_API_KEY)',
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
          <p className="lead">La clé de l’API Claude, l’app sur ton téléphone, ses notifications, la personnalité de Hive, sa voix et ta connexion.</p>
        </div>
      </header>

      {status && (
        <div className="source-list">
          <SettingRow
            id="reglage-cle"
            state={status.source === 'aucune' ? 'bad' : 'ok'}
            name="Clé API Claude"
            info={`${KEY_INFO[status.source]}${status.updatedAt ? `, depuis le ${dateTime(status.updatedAt)}` : ''}`}
            defaultOpen={status.source === 'aucune'}
          >
            <label className="field">
              <span>{status.source === 'aucune' ? 'Ta clé' : 'Remplacer par une nouvelle clé'}</span>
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
              Crée-la sur <a href="https://platform.claude.com">platform.claude.com</a> (API Keys). Vérifiée par un appel gratuit, puis chiffrée dans
              le coffre : elle ne sera plus affichée, et passe avant celle de l’environnement.
            </p>
            {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
            <div className="row">
              <button className="primary" disabled={!key || busy} onClick={() => act(() => settingsApi.saveApiKey(key), 'Clé vérifiée et enregistrée.')}>
                {busy ? 'Vérification…' : 'Vérifier et enregistrer'}
              </button>
              {status.source !== 'aucune' && (
                <button disabled={busy} onClick={() => act(() => settingsApi.testApiKey(), 'La clé active fonctionne.')}>
                  Tester la clé active
                </button>
              )}
              {status.source === 'interface' && (
                <button className="ghost" disabled={busy} onClick={() => act(() => settingsApi.deleteApiKey(), 'Clé retirée du coffre.')}>
                  Retirer cette clé
                </button>
              )}
            </div>
          </SettingRow>
          <BackupRow />
          <PhoneRows />
          <PersonalityRow />
          <VoiceRow />
          <ThemeRow />
          <PaletteRow />
          <ConnexionRow />
        </div>
      )}
    </>
  );
}

/** La connexion à Hive : changer le mot de passe, déconnecter les autres appareils, se déconnecter. */
function ConnexionRow() {
  const { data: state, reload } = useData(api.authState, []);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  const sessions = state?.sessions ?? 1;

  async function act(action: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      setMessage({ ok: true, text: success });
      setCurrent('');
      setNext('');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    reload();
  }

  async function logout() {
    await api.logout().catch(() => undefined);
    window.dispatchEvent(new Event('hive:deconnecte'));
  }

  return (
    <SettingRow id="reglage-connexion" state="ok" name="Connexion" info={`Connecté, ${sessions} appareil${sessions > 1 ? 's' : ''}`}>
      <form
        className="row form-pair with-action"
        onSubmit={(e) => {
          e.preventDefault();
          void act(() => api.changePassword(current, next), 'Mot de passe changé : les autres appareils sont déconnectés.');
        }}
      >
        <input type="text" name="username" autoComplete="username" value="hive" readOnly hidden />
        <label className="field">
          <span>Mot de passe actuel</span>
          <input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required />
        </label>
        <label className="field">
          <span>Nouveau (12 caractères au moins)</span>
          <input type="password" autoComplete="new-password" minLength={12} value={next} onChange={(e) => setNext(e.target.value)} required />
        </label>
        <button type="submit" disabled={busy}>
          Changer le mot de passe
        </button>
      </form>
      <p className="muted small">
        Une session dure 30 jours et se prolonge à chaque visite. Mot de passe oublié : la commande <code>npm run mot-de-passe-oublie</code>, sur
        le serveur, l’efface ; Hive demande alors le code de première connexion, écrit dans ses journaux.
      </p>
      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
      <div className="row">
        <button disabled={busy || sessions <= 1} onClick={() => act(api.logoutOthers, 'Les autres appareils sont déconnectés.')}>
          Déconnecter les autres appareils
        </button>
        <button className="ghost" onClick={logout}>
          Se déconnecter
        </button>
      </div>
    </SettingRow>
  );
}

const megabytes = (bytes = 0) => `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} Mo`;

/** La sauvegarde de chaque nuit dans un dossier Google Drive, chiffrée avec la clé du coffre. */
function BackupRow() {
  const { data, reload } = useData(backupApi.state, []);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  if (!data) return null;

  async function act(action: () => Promise<unknown>, success?: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await action();
      if (success) setMessage({ ok: true, text: success });
      setLink('');
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    await reload();
  }

  const { folder, last } = data;
  const [state, info]: [RowState, string] = !folder
    ? ['honey', 'Pas configurée : choisis un dossier Google Drive']
    : last && !last.ok
      ? ['bad', `Dernière sauvegarde en échec : ${last.error}`]
      : last
        ? ['ok', `Chaque nuit dans ${folder.name}, dernière ${ago(last.at)} (${megabytes(last.size)})`]
        : ['honey', `Chaque nuit dans ${folder.name} : pas encore faite`];

  return (
    <SettingRow id="reglage-sauvegarde" state={state} name="Sauvegarde" info={info}>
      {!data.googleConnected && <p className="warning-box">Connecte d’abord Google Drive, dans Outils.</p>}
      <div className="row">
        <input
          className="wide-input"
          placeholder={folder ? `Autre dossier que ${folder.name} (lien Drive)` : 'Lien du dossier Drive (drive.google.com/drive/folders/…)'}
          value={link}
          onChange={(e) => setLink(e.target.value)}
        />
        <button disabled={!link.trim() || busy} onClick={() => act(() => backupApi.setFolder(link), 'Dossier enregistré.')}>
          {folder ? 'Changer de dossier' : 'Choisir ce dossier'}
        </button>
      </div>
      {folder && (
        <div className="row">
          <button className="primary" disabled={busy || !data.googleConnected} onClick={() => act(() => backupApi.run())}>
            {busy ? 'Sauvegarde…' : 'Sauvegarder maintenant'}
          </button>
          <button className="ghost" disabled={busy} onClick={() => act(() => backupApi.clearFolder(), 'Sauvegardes arrêtées.')}>
            Arrêter les sauvegardes
          </button>
          {last?.ok && (
            <span className="muted small">
              {last.name}, {dateTime(last.at)}
              {last.deleted ? `, ${last.deleted} ancienne${last.deleted > 1 ? 's' : ''} supprimée${last.deleted > 1 ? 's' : ''}` : ''}
            </span>
          )}
        </div>
      )}
      <p className="muted small">
        Gardé : la base (agents, carnet, conversations, historique, coffre), les consignes des agents et l’espace Fichiers ; les 7 dernières, puis
        une par semaine pendant un mois. Chiffrée avec la clé du coffre (HIVE_VAULT_KEY, ou le fichier data/vault.key) : garde-la ailleurs que sur
        le serveur, sans elle la sauvegarde est illisible. Pour restaurer : docs/exploitation.md, « La sauvegarde ».
      </p>
      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
    </SettingRow>
  );
}

/** Des styles tout faits : un clic remplit le texte, que tu peux ensuite retoucher. */
const STYLES: Array<{ nom: string } & Personality> = [
  {
    nom: 'Direct',
    ecrit: 'Va droit au but : la réponse d’abord, puis seulement le détail utile. Pas de formule de politesse ni de conclusion.',
    oral: 'Une phrase, la réponse d’abord, sans rien autour.',
  },
  {
    nom: 'Chaleureux',
    ecrit: 'Chaleureux et encourageant, avec une touche personnelle quand elle vient naturellement, sans en faire trop.',
    oral: 'Le ton d’un ami qui répond avec le sourire, en une ou deux phrases.',
  },
  {
    nom: 'Pince-sans-rire',
    ecrit: 'Une pointe d’humour pince-sans-rire quand le sujet s’y prête, jamais au détriment de la réponse.',
    oral: 'Une réponse courte, avec une pointe d’humour pince-sans-rire quand le sujet s’y prête.',
  },
  {
    nom: 'Majordome',
    ecrit: 'Le ton d’un majordome stylé : poli, posé, un brin cérémonieux. Vouvoie-moi.',
    oral: 'Comme un majordome stylé : poli et posé, en une phrase. Vouvoie-moi.',
  },
];
const PERSONALITY_FIELDS = [
  { key: 'ecrit', label: 'À l’écrit, dans le chat', placeholder: 'Vide : le ton de son rôle (direct, concis, au tutoiement).' },
  { key: 'oral', label: 'À l’oral, en conversation vocale', placeholder: 'Vide : une phrase, la réponse d’abord.' },
] as const;

/** Le nom du style tout fait que le texte reprend tel quel, « personnalisée » s'il a été écrit ou retouché. */
function personalityLabel(text: string, key: keyof Personality): string {
  if (!text) return 'par défaut';
  return STYLES.find((style) => style[key] === text)?.nom ?? 'personnalisée';
}

/** La personnalité de Hive, à l'écrit et à l'oral : gardée sur le serveur, elle vaut pour tous les appareils. */
function PersonalityRow() {
  const { data, reload } = useData(chatApi.personality, []);
  const [draft, setDraft] = useState<Personality>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  if (!data) return null;
  const current = draft ?? data;
  const changed = current.ecrit.trim() !== data.ecrit || current.oral.trim() !== data.oral;
  const edit = (patch: Partial<Personality>) => {
    setDraft({ ...current, ...patch });
    setMessage(undefined);
  };

  async function save() {
    setBusy(true);
    setMessage(undefined);
    try {
      await chatApi.savePersonality(current);
      await reload();
      setDraft(undefined);
      setMessage({ ok: true, text: 'Enregistrée : elle vaut dès ton prochain message.' });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
  }

  return (
    <SettingRow
      id="reglage-personnalite"
      state="neutre"
      name="Personnalité de Hive"
      info={`À l’écrit : ${personalityLabel(data.ecrit, 'ecrit')}, à l’oral : ${personalityLabel(data.oral, 'oral')}`}
    >
      {PERSONALITY_FIELDS.map(({ key, label, placeholder }) => (
        <div className="personnalite-champ" key={key}>
          <label className="field">
            <span>{label}</span>
            <textarea rows={3} maxLength={2000} placeholder={placeholder} value={current[key]} onChange={(e) => edit({ [key]: e.target.value })} />
          </label>
          <div className="row personnalite-styles" role="group" aria-label={`Styles tout faits, ${label.toLowerCase()}`}>
            {STYLES.map((style) => (
              <button
                key={style.nom}
                type="button"
                className="small-button"
                aria-pressed={current[key] === style[key]}
                onClick={() => edit({ [key]: style[key] })}
              >
                {style.nom}
              </button>
            ))}
          </div>
        </div>
      ))}
      <p className="muted small">
        Comment Hive te parle, en plus de son rôle (page de l’agent Hive). Un style remplit le texte : retouche-le à ton goût. À l’oral, ta
        personnalité passe avant la consigne « une phrase ».
      </p>
      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
      <div className="row">
        <button className="primary" disabled={!changed || busy} onClick={save}>
          {busy ? 'Enregistrement…' : 'Enregistrer'}
        </button>
        {changed && (
          <button className="ghost" disabled={busy} onClick={() => setDraft(undefined)}>
            Annuler
          </button>
        )}
      </div>
    </SettingRow>
  );
}

/** La voix de la conversation vocale (pour cet appareil). */
function VoiceRow() {
  const voices = useFrenchVoices();
  const [server, reloadServer] = useServerVoices();
  const [prefs, update] = useVoicePrefs();
  return (
    <SettingRow id="reglage-voix" state="neutre" name="Voix" info={voiceSummary(prefs, voices, server)}>
      <VoiceFields prefs={prefs} voices={voices} server={server} onChange={update} />
      <GoogleVoiceKey onChange={reloadServer} />
    </SettingRow>
  );
}

/**
 * La clé Google des voix Chirp 3 HD, pour tous les appareils : vérifiée en demandant à Google ses voix françaises,
 * chiffrée dans le coffre, jamais réaffichée.
 */
function GoogleVoiceKey({ onChange }: { onChange: () => void }) {
  const { data: status, reload } = useData(voiceApi.googleKey, []);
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
    await reload();
    onChange();
  }
  const save = () => act(() => voiceApi.saveGoogleKey(key), 'Clé vérifiée et enregistrée : les voix de Google sont dans la liste ci-dessus.');

  if (!status) return null;
  return (
    <div className="voix-google">
      <p className="small">
        <strong>Voix de Google</strong>, pour tous les appareils :{' '}
        {status.configured ? 'clé enregistrée dans le coffre.' : 'les plus naturelles, avec une clé d’API Google.'}
      </p>
      {!status.configured && (
        <>
          <label className="field">
            <span>Clé d’API Google (Text-to-Speech)</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="AIza…"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && key && save()}
            />
          </label>
          <p className="muted small">
            Dans la console Google Cloud, active l’API Cloud Text-to-Speech : la facturation doit être activée, mais le premier million de
            caractères par mois est gratuit. Crée ensuite une clé d’API limitée à cette API. Hive la vérifie en demandant les voix françaises,
            puis la chiffre dans le coffre.
          </p>
        </>
      )}
      {message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />)}
      <div className="row">
        {status.configured ? (
          <button className="ghost" disabled={busy} onClick={() => act(() => voiceApi.deleteGoogleKey(), 'Clé retirée du coffre.')}>
            Retirer la clé
          </button>
        ) : (
          <button className="primary" disabled={!key || busy} onClick={save}>
            {busy ? 'Vérification…' : 'Vérifier et enregistrer'}
          </button>
        )}
      </div>
    </div>
  );
}

/** Le thème clair ou sombre, pour cet appareil (celui du système tant qu'aucun n'est choisi) : appliqué tout de suite. */
function ThemeRow() {
  const [theme, toggle] = useTheme();
  return (
    <SettingRow id="reglage-theme" state="neutre" name="Thème" info={`${theme === 'dark' ? 'Sombre' : 'Clair'}, sur cet appareil`}>
      <fieldset className="palette-choix">
        <legend className="sr-only">Thème de l’interface</legend>
        {(['light', 'dark'] as const).map((id) => (
          <label key={id} className={`palette-option${theme === id ? ' choisie' : ''}`}>
            {/* Deux choix : choisir celui qui ne l'est pas, c'est basculer. */}
            <input type="radio" name="theme" checked={theme === id} onChange={toggle} />
            <Icon name={id === 'dark' ? 'moon' : 'sun'} />
            <strong>{id === 'dark' ? 'Sombre' : 'Clair'}</strong>
          </label>
        ))}
      </fieldset>
    </SettingRow>
  );
}

/** La palette de l'interface, pour cet appareil : appliquée tout de suite. */
function PaletteRow() {
  const [palette, choose] = usePalette();
  return (
    <SettingRow id="reglage-palette" state="neutre" name="Palette" info={`${PALETTES[palette].label}, sur cet appareil`}>
      <fieldset className="palette-choix">
        <legend className="sr-only">Palette de l’interface</legend>
        {(Object.keys(PALETTES) as Palette[]).map((id) => (
          <label key={id} className={`palette-option${palette === id ? ' choisie' : ''}`}>
            <input type="radio" name="palette" checked={palette === id} onChange={() => choose(id)} />
            <span className="palette-nuancier" aria-hidden>
              <span style={{ background: PALETTES[id].fond }} />
              <span style={{ background: PALETTES[id].accent }} />
              <span style={{ background: PALETTES[id].second }} />
            </span>
            <span>
              <strong>
                {PALETTES[id].label}
                {id === 'miel' ? ' (par défaut)' : ''}
              </strong>
              <small>{PALETTES[id].detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="muted small">L’icône de l’app installée reste au miel.</p>
    </SettingRow>
  );
}

/** L'app sur l'écran d'accueil et les notifications de cet appareil, plus les autres appareils. */
function PhoneRows() {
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

  // Les notifications de cet appareil, en une ligne.
  const [notifState, notifInfo]: [RowState, string] = !supported
    ? ['bad', 'Non gérées par ce navigateur']
    : permission === 'denied' && !device
      ? ['bad', 'Bloquées dans ce navigateur']
      : !device
        ? ['honey', 'Désactivées sur cet appareil']
        : device.last_error
          ? ['bad', `Dernier envoi en échec : ${device.last_error}`]
          : ['ok', `Activées sur ${device.label} : ${device.topics.length} sujet${device.topics.length > 1 ? 's' : ''} sur ${info!.topics.length}`];

  const feedback = message && (message.ok ? <p className="success-box">{message.text}</p> : <ErrorBox message={message.text} />);

  return (
    <>
      <SettingRow
        id="reglage-app"
        state={install.installed ? 'ok' : 'honey'}
        name="Application"
        info={install.installed ? 'Ouverte comme une app' : 'Pas installée sur l’écran d’accueil'}
      >
        <p className="muted small">
          Installé sur l’écran d’accueil, Hive s’ouvre comme une app, directement sur le chat.
          {!install.installed && !install.canInstall && ' Dans Chrome sur Android : menu ⋮, puis « Ajouter à l’écran d’accueil ».'}
        </p>
        {install.canInstall && (
          <div className="row">
            <button className="primary" onClick={() => void install.install()}>
              Installer
            </button>
          </div>
        )}
      </SettingRow>

      <SettingRow id="reglage-notifications" state={notifState} name="Notifications" info={notifInfo}>
        {!supported ? (
          <p className="muted small">Sur Android, ouvre Hive dans Chrome.</p>
        ) : permission === 'denied' && !device ? (
          <p className="muted small">Autorise-les dans les réglages du site (le cadenas à gauche de l’adresse), puis reviens ici.</p>
        ) : !device ? (
          <>
            <p className="muted small">
              Quand une action attend ta décision, quand Hive a répondu alors que tu étais ailleurs, quand un agent lancé tout seul échoue, ou
              quand un agent te prévient. Chiffrées de bout en bout.
            </p>
            <div className="row">
              <button className="primary" disabled={busy || !info || thisId === undefined} onClick={enable}>
                Activer sur cet appareil
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="topic-list">
              {info!.topics.map((topic) => (
                <label key={topic.id} className="check">
                  <input type="checkbox" checked={device.topics.includes(topic.id)} disabled={busy} onChange={(e) => toggle(topic.id, e.target.checked)} />
                  <span>{topic.label}</span>
                </label>
              ))}
            </div>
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
        {feedback}
      </SettingRow>

      {others.length > 0 && (
        <SettingRow
          id="reglage-appareils"
          state="neutre"
          name="Autres appareils"
          info={`${others.length} appareil${others.length > 1 ? 's' : ''} : ${others.map((d) => d.label).join(', ')}`}
        >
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
          {feedback}
        </SettingRow>
      )}
    </>
  );
}
