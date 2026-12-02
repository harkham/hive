// L'identifiant OAuth Google (ID client et secret) : un seul pour Hive, partagé par Google Drive et les comptes mail
// Google. On peut se servir de l'un sans l'autre : il s'enregistre depuis la carte Google Drive comme depuis Outils → Mail.
import { useState, type ReactNode } from 'react';
import { toolsApi } from '../api';
import { ErrorBox } from '../lib';

/** Les étapes pour créer l'identifiant dans Google Cloud, et le formulaire qui l'enregistre (dans le coffre). */
export function GoogleClientForm({ redirectUri, enableApi, onSaved }: { redirectUri: string; enableApi: ReactNode; onSaved: () => void }) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  // L'adresse de Hive (HIVE_URL), d'après l'adresse de retour : la page d'accueil et les règles de confidentialité.
  const home = redirectUri.replace(/\/api\/oauth\/google\/callback$/, '');

  async function save() {
    try {
      await toolsApi.saveGoogleClient(clientId, clientSecret);
      setClientId('');
      setClientSecret('');
      setError(undefined);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <>
      <ol className="steps">
        <li>{enableApi}</li>
        <li>
          Google Auth Platform : type « Externe ». Dans Branding, page d’accueil <code>{home}/</code>, règles de confidentialité{' '}
          <code>{home}/confidentialite</code> et domaine autorisé celui de cette adresse. Puis Audience → « Publier l’application » (en mode
          test, Google coupe l’accès tous les 7 jours ; l’écran « application non validée » est normal pour un usage personnel).
        </li>
        <li>
          Identifiants → Créer un ID client OAuth → Application Web, avec cette URI de redirection autorisée :
          <span className="copy-line">
            <code>{redirectUri}</code>
            <button
              className="ghost"
              onClick={() => {
                void navigator.clipboard?.writeText(redirectUri);
                setCopied(true);
              }}
            >
              {copied ? 'Copiée' : 'Copier'}
            </button>
          </span>
        </li>
        <li>Colle ici l’ID client et le code secret obtenus. Ils sont rangés dans le coffre, et servent aussi à l’autre outil Google.</li>
      </ol>
      <div className="row">
        <input placeholder="ID client" value={clientId} onChange={(e) => setClientId(e.target.value)} />
        <input placeholder="Code secret du client" type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
        <button onClick={save} disabled={!clientId || !clientSecret}>
          Enregistrer
        </button>
      </div>
      <ErrorBox message={error} />
    </>
  );
}
