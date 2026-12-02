// Outils → Mail : tes comptes d'envoi (Google, connecté en un clic, ou SMTP) et les derniers mails partis. Les pièces jointes viennent de chaque envoi
// (formulaire de Courrier, fichiers d'un scénario, dossier partagé), pas d'ici.
import { useState } from 'react';
import { toolsApi, type MailAccount, type MailAccountInput, type MailView } from '../api';
import { ago, dateTime, ErrorBox, useData } from '../lib';
import { GoogleClientForm } from './GoogleClient';

// Les réglages des fournisseurs courants (le mot de passe, lui, est souvent un « mot de passe d'application »).
const PROVIDERS: Array<{ name: string; host: string; port: number; security: 'ssl' | 'starttls'; hint?: string }> = [
  { name: 'Gmail', host: 'smtp.gmail.com', port: 465, security: 'ssl', hint: 'Mot de passe d’application : Compte Google → Sécurité → Validation en deux étapes → Mots de passe des applications.' },
  { name: 'OVH', host: 'ssl0.ovh.net', port: 465, security: 'ssl' },
  { name: 'Infomaniak', host: 'mail.infomaniak.com', port: 465, security: 'ssl' },
];

const empty = (): MailAccountInput => ({ label: '', fromAddress: '', fromName: '', host: '', port: 465, security: 'ssl', username: '', password: '', dailyLimit: 20 });
const fromAccount = (a: MailAccount): MailAccountInput => ({
  label: a.label,
  fromAddress: a.from_address,
  fromName: a.from_name ?? '',
  host: a.host,
  port: a.port,
  security: a.security,
  username: a.username,
  password: '',
  dailyLimit: a.daily_limit,
});

export function MailSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData } = useData(toolsApi.mail, []);
  // google : la modification d'un compte Google (nom, nom affiché, limite ; ni serveur ni mot de passe).
  const [form, setForm] = useState<{ id: number | null; value: MailAccountInput; hint?: string; google?: boolean }>();
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  // L'identifiant OAuth Google, à créer une fois (sans Drive : il ne sert qu'à l'envoi).
  const [googleClient, setGoogleClient] = useState(false);
  if (!data) return <ErrorBox message={error} />;

  async function act(call: () => Promise<MailView | { ok: boolean; message: string }>) {
    setBusy(true);
    setResult(undefined);
    try {
      const value = await call();
      if ('accounts' in value) {
        setData(value);
        if (value.notice) setResult({ ok: true, message: value.notice });
      } else setResult(value);
      onChange();
    } catch (e) {
      setResult({ ok: false, message: e instanceof Error ? e.message : String(e) });
    }
    setBusy(false);
    setConfirm(undefined);
  }

  const save = () =>
    act(async () => {
      const value = { ...form!.value, fromName: form!.value.fromName?.trim() || null, ...(form!.value.password ? {} : { password: undefined }) };
      const view = form!.google
        ? await toolsApi.updateGoogleMailAccount(form!.id!, { label: value.label, fromName: value.fromName, dailyLimit: value.dailyLimit })
        : form!.id === null
          ? await toolsApi.createMailAccount(value)
          : await toolsApi.updateMailAccount(form!.id, value);
      setForm(undefined);
      return view;
    });

  const set = (patch: Partial<MailAccountInput>) => setForm({ ...form!, value: { ...form!.value, ...patch } });

  return (
    <div className="mail-setup">
      <h3>Comptes d’envoi</h3>
      {data.accounts.length === 0 && !form && <p className="muted small">Aucun compte : ajoute celui depuis lequel les agents enverront leurs mails.</p>}
      {data.accounts.map((account) => (
        <div key={account.id} className="mail-account">
          <span>
            <strong>{account.label}</strong> {account.label !== account.from_address && <span className="muted">{account.from_address}</span>}{' '}
            {account.provider === 'google' && <span className="badge info">Google</span>}
          </span>
          <span className="muted small">
            {account.provider === 'google' && !account.hasPassword
              ? 'à reconnecter'
              : `${account.sentLastDay} sur ${account.daily_limit} en 24 h`}
          </span>
          <span className="row">
            <button disabled={busy} onClick={() => act(() => toolsApi.testMailAccount(account.id))}>
              Envoyer un test
            </button>
            <button className="ghost" onClick={() => setForm({ id: account.id, value: fromAccount(account), google: account.provider === 'google' })}>
              Modifier
            </button>
            {account.provider === 'google' && (
              <a className="button ghost" href={`/api/oauth/google/mail/start?compte=${account.id}`} title="Redonner l’accord chez Google">
                Reconnecter
              </a>
            )}
            {confirm === `compte-${account.id}` ? (
              <button className="danger" disabled={busy} onClick={() => act(() => toolsApi.deleteMailAccount(account.id))}>
                Confirmer
              </button>
            ) : (
              <button className="ghost" onClick={() => setConfirm(`compte-${account.id}`)}>
                Supprimer
              </button>
            )}
          </span>
        </div>
      ))}
      {form ? (
        <form
          className="panel form compact-form mail-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {form.google ? (
            <>
              <div className="row form-pair">
                <label className="field">
                  <span>Nom du compte (celui que l’agent donne)</span>
                  <input value={form.value.label} onChange={(e) => set({ label: e.target.value })} required maxLength={60} />
                </label>
                <label className="field">
                  <span>Nom affiché (facultatif)</span>
                  <input value={form.value.fromName ?? ''} onChange={(e) => set({ fromName: e.target.value })} placeholder="ex. Prénom Nom" />
                </label>
                <label className="field narrow">
                  <span>Mails par 24 h, au plus</span>
                  <input type="number" min={1} max={500} value={form.value.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} />
                </label>
              </div>
              <p className="muted small">L’adresse d’envoi est celle du compte Google ({form.value.fromAddress}).</p>
            </>
          ) : (
            <>
              <div className="row form-pair">
                <label className="field">
                  <span>Nom du compte (celui que l’agent donne)</span>
                  <input value={form.value.label} onChange={(e) => set({ label: e.target.value })} placeholder="ex. Perso" required maxLength={60} />
                </label>
                <label className="field">
                  <span>Fournisseur</span>
                  <select
                    value=""
                    onChange={(e) => {
                      const provider = PROVIDERS.find((p) => p.name === e.target.value);
                      if (provider) setForm({ ...form, value: { ...form.value, host: provider.host, port: provider.port, security: provider.security }, hint: provider.hint });
                    }}
                  >
                    <option value="">Remplir pour…</option>
                    {PROVIDERS.map((p) => (
                      <option key={p.name}>{p.name}</option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>Adresse d’envoi</span>
                  <input
                    type="email"
                    value={form.value.fromAddress}
                    onChange={(e) => set({ fromAddress: e.target.value, ...(form.value.username === form.value.fromAddress ? { username: e.target.value } : {}) })}
                    required
                  />
                </label>
                <label className="field">
                  <span>Nom affiché (facultatif)</span>
                  <input value={form.value.fromName ?? ''} onChange={(e) => set({ fromName: e.target.value })} placeholder="ex. Prénom Nom" />
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>Serveur SMTP</span>
                  <input value={form.value.host} onChange={(e) => set({ host: e.target.value })} placeholder="smtp.exemple.fr" required />
                </label>
                <label className="field narrow">
                  <span>Port</span>
                  <input type="number" value={form.value.port} onChange={(e) => set({ port: Number(e.target.value) })} required />
                </label>
                <label className="field narrow">
                  <span>Sécurité</span>
                  <select value={form.value.security} onChange={(e) => set({ security: e.target.value as 'ssl' | 'starttls' })}>
                    <option value="ssl">SSL/TLS (465)</option>
                    <option value="starttls">STARTTLS (587)</option>
                  </select>
                </label>
              </div>
              <div className="row form-pair">
                <label className="field">
                  <span>Identifiant</span>
                  <input value={form.value.username} onChange={(e) => set({ username: e.target.value })} autoComplete="off" required />
                </label>
                <label className="field">
                  <span>Mot de passe</span>
                  <input
                    type="password"
                    value={form.value.password ?? ''}
                    onChange={(e) => set({ password: e.target.value })}
                    autoComplete="new-password"
                    placeholder={form.id === null ? '' : 'Inchangé si vide'}
                    required={form.id === null}
                  />
                </label>
                <label className="field narrow">
                  <span>Mails par 24 h, au plus</span>
                  <input type="number" min={1} max={500} value={form.value.dailyLimit} onChange={(e) => set({ dailyLimit: Number(e.target.value) })} />
                </label>
              </div>
              {form.hint && <p className="muted small">{form.hint}</p>}
              <p className="muted small">Le mot de passe est rangé dans le coffre de Hive ; il ne réapparaît jamais ici.</p>
            </>
          )}
          <div className="row">
            <button className="primary" type="submit" disabled={busy}>
              {form.id === null ? 'Ajouter le compte' : 'Enregistrer'}
            </button>
            <button type="button" className="ghost" onClick={() => setForm(undefined)}>
              Annuler
            </button>
          </div>
        </form>
      ) : (
        <>
          <div className="row">
            {data.googleReady ? (
              <a className="button primary" href="/api/oauth/google/mail/start">
                Ajouter un compte Google
              </a>
            ) : (
              <button className={googleClient ? '' : 'primary'} onClick={() => setGoogleClient(!googleClient)} aria-expanded={googleClient}>
                Ajouter un compte Google
              </button>
            )}
            <button onClick={() => setForm({ id: null, value: empty() })}>Ajouter un compte SMTP</button>
          </div>
          <p className="muted small">
            SMTP : rien à configurer chez Google Cloud. Pour une adresse Gmail, avec un mot de passe d’application ; marche aussi avec OVH,
            Infomaniak ou tout autre serveur d’envoi.
          </p>
          <p className="muted small">
            Google : tu choisis ton adresse et tu acceptes chez Google, sans mot de passe. Hive peut seulement envoyer, ni lire ni supprimer
            tes mails.
            {data.googleReady ? ' Il faut l’API Gmail activée dans ton projet Google Cloud.' : ' Il faut d’abord, une fois, un identifiant OAuth Google :'}
          </p>
          {!data.googleReady && googleClient && <GoogleClientForMail onSaved={() => act(toolsApi.mail)} />}
        </>
      )}
      {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}

      {data.recent.length > 0 && (
        <>
          <h3>Derniers envois</h3>
          <ul className="mail-recent">
            {data.recent.map((mail) => (
              <li key={mail.id}>
                <span className="muted small" title={dateTime(mail.sent_at)}>
                  {ago(mail.sent_at)}
                </span>{' '}
                <strong>{mail.subject}</strong> <span className="muted">à {mail.to.join(', ')}</span>
                {mail.attachments.length > 0 && <span className="muted small">, avec {mail.attachments.join(', ')}</span>}
                {mail.run_id !== null && (
                  <>
                    {' '}
                    <a className="small" href={`#/runs/${mail.run_id}`}>
                      exécution {mail.run_id}
                    </a>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** L'identifiant OAuth Google, depuis Outils → Mail : le même que celui de Google Drive, qui n'est pas nécessaire. */
function GoogleClientForMail({ onSaved }: { onSaved: () => void }) {
  const { data: status } = useData(toolsApi.google, []);
  if (!status) return null;
  return (
    <div className="setup">
      <GoogleClientForm
        redirectUri={status.redirectUri}
        enableApi={
          <>
            Dans la <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com">console Google Cloud</a>, active l’API Gmail
            pour un projet (crée-le si besoin). Google Drive n’est pas nécessaire.
          </>
        }
        onSaved={onSaved}
      />
    </div>
  );
}
