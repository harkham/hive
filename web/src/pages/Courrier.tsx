// Le formulaire de Courrier (onglet Lancer) : la boîte d'envoi, les destinataires, une consigne ou ton texte exact, les
// fichiers à joindre, et si le mail attend ton accord. Ce que tu fixes ici, l'agent ne peut pas le changer : l'outil
// d'envoi refuse un autre compte, d'autres destinataires, un autre objet et, en texte exact, un autre texte.
// Les fichiers joints sont des fichiers de l'exécution : effacés une fois le mail parti (ou refusé).
import { useState } from 'react';
import { api, toolsApi, type AgentDetail } from '../api';
import { base64Of, EmptyState, ErrorBox, FileChips, go, Icon, useData } from '../lib';

// Comme src/core/mail.ts : 10 Mo de pièces jointes au plus par mail.
const MAX_FILES_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 10;
const EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const addresses = (text: string) => text.split(/[\s,;]+/).filter(Boolean);

export function CourrierForm({ agent }: { agent: AgentDetail }) {
  const { data: mail, error: mailError } = useData(toolsApi.mail, []);
  const [account, setAccount] = useState('');
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState('');
  const [mode, setMode] = useState<'consigne' | 'exact'>('consigne');
  const [body, setBody] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [approve, setApprove] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  if (!mail) return <ErrorBox message={mailError} />;
  const accounts = mail.accounts;
  if (accounts.length === 0) {
    return (
      <EmptyState icon="send" title="Aucun compte d’envoi" action={<a className="button" href="#/outils">Ajouter un compte dans Outils → Mail</a>}>
        Courrier envoie depuis tes comptes : ajoute celui de ton adresse, avec son serveur SMTP.
      </EmptyState>
    );
  }
  const chosen = accounts.find((a) => a.label === account) ?? accounts[0]!;

  const addFiles = (list: FileList) => {
    // Un fichier du même nom remplace le précédent : dans l'exécution, le nom est la clé.
    const added = [...list];
    setFiles([...files.filter((f) => !added.some((a) => a.name === f.name)), ...added].slice(0, MAX_FILES));
  };

  async function send() {
    setError(undefined);
    const recipients = addresses(to);
    const copies = addresses(cc);
    const wrong = [...recipients, ...copies].filter((a) => !EMAIL.test(a));
    const total = files.reduce((sum, f) => sum + f.size, 0);
    const problem =
      recipients.length === 0
        ? 'Indique au moins un destinataire.'
        : wrong.length
          ? `Adresse invalide : ${wrong.join(', ')}.`
          : mode === 'exact' && !subject.trim()
            ? 'Avec ton texte exact, l’objet est obligatoire.'
            : !body.trim()
              ? mode === 'exact'
                ? 'Écris le texte du mail.'
                : 'Dis à Courrier ce que le mail doit dire.'
              : total > MAX_FILES_BYTES
                ? 'Pièces jointes trop lourdes : 10 Mo au plus en tout.'
                : null;
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const payload = await Promise.all(files.map(async (f) => ({ name: f.name, type: f.type, data: await base64Of(f) })));
      const task = [
        `Envoie un mail depuis le compte « ${chosen.label} » (${chosen.from_address}).`,
        `À : ${recipients.join(', ')}`,
        copies.length ? `Copie : ${copies.join(', ')}` : '',
        subject.trim() ? `Objet, tel quel : ${subject.trim()}` : 'Objet : à toi de l’écrire, court et clair.',
        files.length ? `Pièces jointes (fichiers de l’exécution, par leur nom) : ${files.map((f) => f.name).join(', ')}` : '',
        mode === 'exact' ? `Texte exact, à envoyer sans rien changer :\n\n${body.trim()}` : `Ce que le mail doit dire :\n\n${body.trim()}`,
      ]
        .filter(Boolean)
        .join('\n');
      const { runId } = await api.startRun(agent.id, task, false, {
        files: payload,
        mailValidation: approve ? 'avec_accord' : 'direct',
        mailLock: {
          account: chosen.label,
          to: recipients,
          cc: copies,
          ...(subject.trim() ? { subject: subject.trim() } : {}),
          ...(mode === 'exact' ? { text: body.trim() } : {}),
        },
      });
      go(`/runs/${runId}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  return (
    <form
      className="composer courrier-form"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <span className="composer-label">Écrire un mail</span>
      <div className="row form-pair">
        <label className="field">
          <span>Depuis</span>
          <select value={chosen.label} onChange={(e) => setAccount(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.label}>
                {a.label} ({a.from_address})
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>À</span>
          <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="adresse@exemple.fr, autre@exemple.fr" inputMode="email" autoComplete="off" />
        </label>
      </div>
      <div className="row form-pair">
        <label className="field">
          <span>Copie (facultatif)</span>
          <input value={cc} onChange={(e) => setCc(e.target.value)} inputMode="email" autoComplete="off" />
        </label>
        <label className="field">
          <span>Objet{mode === 'consigne' ? ' (facultatif : Courrier l’écrit)' : ''}</span>
          <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
        </label>
      </div>
      <div className="visibility" role="radiogroup" aria-label="Le texte du mail">
        <span className="visibility-label">Le texte</span>
        <label className="check">
          <input type="radio" name="courrier-mode" checked={mode === 'consigne'} onChange={() => setMode('consigne')} />
          <span>Courrier le rédige d’après ta consigne</span>
        </label>
        <label className="check">
          <input type="radio" name="courrier-mode" checked={mode === 'exact'} onChange={() => setMode('exact')} />
          <span>Mon texte, envoyé tel quel</span>
        </label>
      </div>
      <textarea
        rows={mode === 'exact' ? 8 : 4}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        aria-label={mode === 'exact' ? 'Texte du mail' : 'Consigne pour Courrier'}
        placeholder={mode === 'exact' ? 'Bonjour,\n\n…' : 'ex. Réponds que je suis disponible jeudi après-midi, sur un ton cordial, et joins mon CV.'}
      />
      <div className="courrier-files">
        {files.length > 0 && <FileChips files={files} onRemove={(i) => setFiles(files.filter((_, j) => j !== i))} />}
        <label className="button file-button">
          <Icon name="clip" size={15} />
          Joindre des fichiers
          <input
            type="file"
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = '';
            }}
          />
        </label>
      </div>
      <div className="composer-bar">
        <label className="switch">
          <input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} />
          <span className="switch-track" aria-hidden />
          <span>
            Valider avant envoi
            <small>{approve ? 'Le mail attend ton accord dans « À valider »' : 'Le mail part dès qu’il est prêt'}</small>
          </span>
        </label>
        <span className="composer-hint">Les fichiers joints sont effacés une fois le mail parti.</span>
        <button className="primary" disabled={busy}>
          <Icon name="send" size={16} />
          {approve ? 'Préparer le mail' : 'Envoyer'}
        </button>
      </div>
      <ErrorBox message={error} />
    </form>
  );
}
