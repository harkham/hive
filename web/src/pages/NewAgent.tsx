// Créer un agent depuis le site : un dossier de données (data/agents/<id>/) qui choisit un harnais du dépôt.
// Il est utilisable tout de suite, sans redémarrage ; ses outils et sa planification se règlent ensuite sur sa page.
import { useState, type FormEvent } from 'react';
import { api } from '../api';
import { ErrorBox, go, Icon, useData } from '../lib';

/** « Tri des mails » → « tri-des-mails » : minuscules, chiffres et tirets, 40 caractères au plus. */
const slug = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');

export function NewAgentPage() {
  const { data, error: loadError } = useData(api.harnesses, []);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [harness, setHarness] = useState('modele');
  // L'identifiant suit le nom tant qu'on ne l'a pas changé ; le rôle suit le modèle tant qu'on ne l'a pas modifié.
  const [customId, setCustomId] = useState<string>();
  const [customRole, setCustomRole] = useState<string>();
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);

  const id = customId ?? slug(name);
  const role =
    customRole ?? (data?.roleTemplate ?? '').replaceAll('NOM_AGENT', name.trim() || 'cet agent').replaceAll('DESCRIPTION_AGENT', description.trim() || '…');
  const chosen = data?.harnesses.find((h) => h.id === harness);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    try {
      const agent = await api.createAgent({ id, name, description, harness, instructions: role });
      go(`/agents/${agent.id}/outils`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setSaving(false);
    }
  }

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <a className="crumb" href="#/">
            <Icon name="back" size={16} />
            Agents
          </a>
          <h1>Nouvel agent</h1>
          <p className="lead">
            Un nom, ce qu’il fait, son rôle, et la boucle qui le fait tourner. Il est utilisable dès sa création : tu choisiras ensuite ses
            outils.
          </p>
        </div>
      </header>
      <ErrorBox message={loadError} />

      <form className="panel form compact-form" onSubmit={submit}>
        {/* Deux champs par ligne quand la place le permet : tout le formulaire tient presque sur un écran. */}
        <div className="row form-pair">
          <label className="field">
            <span>Nom</span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. Tri des mails" required autoFocus />
          </label>
          <label className="field">
            <span>Identifiant (ne change plus ensuite)</span>
            <input className="mono" value={id} onChange={(e) => setCustomId(e.target.value)} placeholder="tri-des-mails" required />
            <small>
              Minuscules, chiffres et tirets : son adresse, et l’outil <code>agent_{id.replaceAll('-', '_') || '…'}</code>.
            </small>
          </label>
        </div>
        <div className="row form-pair">
          <label className="field">
            <span>Description</span>
            <textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} required />
            <small>Ce que lit Hive pour décider de lui confier une tâche.</small>
          </label>
          <label className="field">
            <span>Harnais (sa boucle, dans le dépôt)</span>
          <select value={harness} onChange={(e) => setHarness(e.target.value)}>
            {(data?.harnesses ?? []).map((h) => (
              <option key={h.id} value={h.id} disabled={!!h.error}>
                {h.name}
                {h.error ? ' (en erreur)' : ''}
              </option>
            ))}
          </select>
            {chosen && (
              <small>
                {chosen.description} Code : <code>harnais/{chosen.id}/harnais.ts</code>.
              </small>
            )}
          </label>
        </div>
        <label className="field">
          <span>Rôle</span>
          <textarea className="editor" rows={11} value={role} onChange={(e) => setCustomRole(e.target.value)} required spellCheck={false} />
          <small>Son instructions.md : relu à chaque exécution, modifiable ensuite dans l’onglet Harnais.</small>
        </label>
        <ErrorBox message={error} />
        <div className="row">
          <button className="primary" type="submit" disabled={saving || !data || !name.trim() || !id || !description.trim()}>
            {saving ? 'Création…' : 'Créer l’agent'}
          </button>
          <a className="button ghost" href="#/">
            Annuler
          </a>
        </div>
      </form>
    </>
  );
}
