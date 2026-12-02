// Outils → Mail : tes comptes d'envoi (SMTP), les documents qu'un agent peut joindre, et les derniers mails partis.
import { useState } from 'react';
import { toolsApi, type MailAccount, type MailAccountInput, type MailView } from '../api';
import { ago, dateTime, ErrorBox, useData } from '../lib';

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
const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} Ko` : `${(bytes / 1024 / 1024).toFixed(1)} Mo`);

export function MailSetup({ onChange }: { onChange: () => void }) {
  const { data, error, setData } = useData(toolsApi.mail, []);
  const [form, setForm] = useState<{ id: number | null; value: MailAccountInput; hint?: string }>();
  const [result, setResult] = useState<{ ok: boolean; message: string }>();
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<string>();
  if (!data) return <ErrorBox message={error} />;

  async function act(call: () => Promise<MailView | { ok: boolean; message: string }>) {
    setBusy(true);
    setResult(undefined);
    try {
      const value = await call();
      if ('accounts' in value) setData(value);
      else setResult(value);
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
      const view = form!.id === null ? await toolsApi.createMailAccount(value) : await toolsApi.updateMailAccount(form!.id, value);
      setForm(undefined);
      return view;
    });

  const upload = (file: File) =>
    act(async () => {
      if (file.size > 10 * 1024 * 1024) throw new Error('Document trop gros : 10 Mo au plus.');
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      return toolsApi.uploadDocument(file.name, file.type || 'application/octet-stream', data);
    });

  const set = (patch: Partial<MailAccountInput>) => setForm({ ...form!, value: { ...form!.value, ...patch } });

  return (
    <div className="mail-setup">
      <h3>Comptes d’envoi</h3>
      {data.accounts.length === 0 && !form && <p className="muted small">Aucun compte : ajoute celui depuis lequel les agents enverront leurs mails.</p>}
      {data.accounts.map((account) => (
        <div key={account.id} className="mail-account">
          <span>
            <strong>{account.label}</strong> <span className="muted">{account.from_address}</span>
          </span>
          <span className="muted small">
            {account.sentLastDay} sur {account.daily_limit} en 24 h
          </span>
          <span className="row">
            <button disabled={busy} onClick={() => act(() => toolsApi.testMailAccount(account.id))}>
              Envoyer un test
            </button>
            <button className="ghost" onClick={() => setForm({ id: account.id, value: fromAccount(account) })}>
              Modifier
            </button>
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
        <div className="row">
          <button onClick={() => setForm({ id: null, value: empty() })}>Ajouter un compte</button>
        </div>
      )}
      {result && <p className={result.ok ? 'notice' : 'error-box'}>{result.message}</p>}

      <h3>Documents à joindre</h3>
      <p className="muted small">Un agent peut joindre ces fichiers à un mail en donnant leur nom (10 Mo au plus chacun). Il peut aussi joindre un fichier qu’il écrit lui-même.</p>
      {data.documents.map((doc) => (
        <div key={doc.id} className="mail-account">
          <span>
            <a href={`/api/mail/documents/${doc.id}`}>{doc.name}</a> <span className="muted small">{size(doc.size)}</span>
          </span>
          <span className="muted small" title={dateTime(doc.created_at)}>
            déposé {ago(doc.created_at)}
          </span>
          {confirm === `doc-${doc.id}` ? (
            <button className="danger" disabled={busy} onClick={() => act(() => toolsApi.deleteDocument(doc.id))}>
              Confirmer
            </button>
          ) : (
            <button className="ghost" onClick={() => setConfirm(`doc-${doc.id}`)}>
              Supprimer
            </button>
          )}
        </div>
      ))}
      <label className="button file-button">
        Déposer un document
        <input
          type="file"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void upload(file);
          }}
        />
      </label>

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
