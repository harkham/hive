// Carnet → Fichiers : le dossier partagé de Hive ({{data}}/fichiers). Tout agent qui a les outils Fichiers le voit : ton
// CV, un modèle de lettre, ce qu'un agent y a déposé à ta demande. On y dépose, télécharge et supprime ; rien n'y est
// jamais écrasé.
import { useState } from 'react';
import { api, type SharedFile } from '../api';
import { ago, base64Of, dateTime, EmptyState, ErrorBox, fileSize, go, Icon, useData } from '../lib';

const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Les onglets du Carnet : les notes et le dossier partagé. */
export function CarnetTabs({ current }: { current: 'notes' | 'fichiers' }) {
  return (
    <div className="tabs" role="tablist">
      <button role="tab" aria-selected={current === 'notes'} className={current === 'notes' ? 'active' : ''} onClick={() => go('/carnet')}>
        Notes
      </button>
      <button role="tab" aria-selected={current === 'fichiers'} className={current === 'fichiers' ? 'active' : ''} onClick={() => go('/carnet/fichiers')}>
        Fichiers
      </button>
    </div>
  );
}

export function SharedFilesPage() {
  const { data: files, error, setData } = useData(api.sharedFiles, []);
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const [confirm, setConfirm] = useState<string>();

  async function act(call: () => Promise<SharedFile[]>) {
    setBusy(true);
    setActionError(undefined);
    try {
      setData(await call());
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
    }
    setBusy(false);
    setConfirm(undefined);
  }

  const upload = (list: FileList) =>
    act(async () => {
      let last: SharedFile[] = files ?? [];
      for (const file of [...list]) {
        if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name} est trop gros : 10 Mo au plus.`);
        const where = folder.trim().replace(/^\/+|\/+$/g, '');
        last = await api.uploadSharedFile(where ? `${where}/${file.name}` : file.name, await base64Of(file));
      }
      return last;
    });

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Carnet</h1>
          <p className="lead">
            Le dossier partagé de Hive : les agents qui ont les outils Fichiers le lisent (ton CV, un modèle de lettre). Un agent n’y dépose un
            fichier que si tu le lui demandes, et rien n’y est jamais écrasé.
          </p>
        </div>
      </header>
      <CarnetTabs current="fichiers" />

      <section className="panel shared-upload">
        <div className="row">
          <label className="field">
            <span>Dans le dossier (facultatif)</span>
            <input value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="ex. candidatures" maxLength={120} />
          </label>
          <label className="button primary file-button">
            <Icon name="plus" size={15} />
            Déposer des fichiers
            <input
              type="file"
              multiple
              hidden
              disabled={busy}
              onChange={(e) => {
                if (e.target.files?.length) void upload(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
        </div>
        <ErrorBox message={actionError} />
      </section>

      {!files ? (
        <ErrorBox message={error} />
      ) : files.length === 0 ? (
        <EmptyState icon="notes" title="Le dossier est vide">
          Dépose ici ce que tes agents doivent pouvoir lire ou joindre à un mail : ton CV, une lettre type, une attestation.
        </EmptyState>
      ) : (
        <ul className="shared-files">
          {files.map((file) => {
            const slash = file.path.lastIndexOf('/');
            return (
              <li key={file.path}>
                <a className="shared-file-name" href={`/api/fichiers/contenu?chemin=${encodeURIComponent(file.path)}`}>
                  {slash > 0 && <span className="muted">{file.path.slice(0, slash + 1)}</span>}
                  {file.path.slice(slash + 1)}
                </a>
                <span className="muted small">{fileSize(file.size)}</span>
                <span className="muted small" title={dateTime(file.modified)}>
                  {ago(file.modified)}
                </span>
                {confirm === file.path ? (
                  <button className="danger" disabled={busy} onClick={() => act(() => api.deleteSharedFile(file.path))}>
                    Confirmer
                  </button>
                ) : (
                  <button className="ghost" onClick={() => setConfirm(file.path)}>
                    Supprimer
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
