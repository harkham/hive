// Connexion OAuth aux serveurs MCP distants qui l'exigent (ou la proposent, comme Runalyze).
// Le SDK MCP fait le protocole (découverte, PKCE, échange du code, renouvellement) ; Hive lui fournit où ranger
// les choses : l'identifiant et le secret de l'application, et les jetons, dans le coffre (mcp.<id>.oauth.*, effacés
// avec le serveur) ; le vérificateur PKCE en mémoire, sous le « state », à usage unique et pour 10 minutes.
// Le parcours : « Connecter » dans Outils → page d'accord du service → retour sur /api/oauth/mcp/callback (derrière
// le lobby, comme Google) → jetons enregistrés. Ensuite, chaque connexion envoie le jeton et le renouvelle seule.
import crypto from 'node:crypto';
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import { config } from '../config.ts';
import { deleteSecret, getSecret, setSecret } from './vault.ts';

export const oauthRedirectUri = (): string => `${config.publicUrl}/api/oauth/mcp/callback`;

const keys = (serverId: string) => ({ client: `mcp.${serverId}.oauth.client`, tokens: `mcp.${serverId}.oauth.tokens` });
const read = <T>(name: string): T | undefined => {
  const value = getSecret(name);
  return value ? (JSON.parse(value) as T) : undefined;
};

/** OAuth est activé pour ce serveur dès qu'une application y est enregistrée (saisie, ou inscrite automatiquement). */
export function usesOAuth(serverId: string): boolean {
  return !!getSecret(keys(serverId).client);
}

export function oauthStatus(serverId: string) {
  const client = read<OAuthClientInformationMixed>(keys(serverId).client);
  return {
    configured: !!client,
    clientId: client?.client_id ?? null,
    connected: !!getSecret(keys(serverId).tokens),
    redirectUri: oauthRedirectUri(),
  };
}

/** L'identifiant et le secret donnés par le service (ex. Runalyze, menu MCP). Une nouvelle application oublie les jetons. */
export function saveOAuthClient(serverId: string, clientId: string, clientSecret?: string): void {
  setSecret(keys(serverId).client, JSON.stringify({ client_id: clientId, ...(clientSecret ? { client_secret: clientSecret } : {}) }));
  deleteSecret(keys(serverId).tokens);
}

export function disconnectOAuth(serverId: string): void {
  deleteSecret(keys(serverId).tokens);
}

// ---- Les autorisations en cours : state → serveur et vérificateur PKCE
const pending = new Map<string, { serverId: string; verifier?: string; expires: number }>();

/**
 * Le fournisseur que le SDK interroge. Trois usages :
 * - « fond » (une connexion pour un agent) : jetons envoyés et renouvelés, mais jamais de redirection : s'il faut
 *   l'accord de l'utilisateur, la connexion échoue avec un message clair ;
 * - « départ » (bouton Connecter) : ouvre une autorisation, dont l'adresse est remise à l'interface ;
 * - « retour » (adresse de retour) : échange le code avec le vérificateur gardé pour ce state.
 */
class HiveOAuthProvider implements OAuthClientProvider {
  authorizationUrl?: URL;
  private startedState?: string;
  private readonly serverId: string;
  private readonly mode: 'fond' | 'depart' | 'retour';
  private readonly verifier?: string;

  constructor(serverId: string, mode: 'fond' | 'depart' | 'retour', verifier?: string) {
    this.serverId = serverId;
    this.mode = mode;
    this.verifier = verifier;
  }

  // Toujours définie : sans adresse de retour, le SDK tenterait un échange sans navigateur (client_credentials).
  get redirectUrl(): string {
    return oauthRedirectUri();
  }

  get clientMetadata(): OAuthClientMetadata {
    // Pour les services qui inscrivent les applications d'eux-mêmes (inscription dynamique).
    return {
      client_name: 'Hive',
      redirect_uris: [oauthRedirectUri()],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    const state = crypto.randomBytes(16).toString('hex');
    if (this.mode === 'depart') {
      this.startedState = state;
      pending.set(state, { serverId: this.serverId, expires: Date.now() + 10 * 60_000 });
    }
    return state;
  }

  clientInformation(): OAuthClientInformationMixed | undefined {
    return read<OAuthClientInformationMixed>(keys(this.serverId).client);
  }

  saveClientInformation(info: OAuthClientInformationMixed): void {
    setSecret(keys(this.serverId).client, JSON.stringify(info));
  }

  tokens(): OAuthTokens | undefined {
    return read<OAuthTokens>(keys(this.serverId).tokens);
  }

  saveTokens(tokens: OAuthTokens): void {
    setSecret(keys(this.serverId).tokens, JSON.stringify(tokens));
  }

  saveCodeVerifier(verifier: string): void {
    const entry = this.startedState ? pending.get(this.startedState) : undefined;
    if (entry) entry.verifier = verifier;
  }

  codeVerifier(): string {
    if (!this.verifier) throw new Error('Aucune autorisation en cours pour ce serveur : clique à nouveau sur « Connecter ».');
    return this.verifier;
  }

  redirectToAuthorization(url: URL): void {
    if (this.mode !== 'depart') {
      throw new Error('Connexion OAuth à faire ou à refaire : Outils → ce serveur → « Connecter avec OAuth ».');
    }
    this.authorizationUrl = url;
  }

  // Le SDK l'appelle quand le service refuse les jetons, ou l'application elle-même. On oublie les jetons, jamais
  // l'identifiant et le secret saisis par l'utilisateur (il les change lui-même s'ils sont faux).
  invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): void {
    if (scope === 'all' || scope === 'tokens') deleteSecret(keys(this.serverId).tokens);
  }
}

/** Le fournisseur des connexions ordinaires (agents, rafraîchissement des outils), ou rien si OAuth n'est pas activé. */
export function backgroundProvider(serverId: string): OAuthClientProvider | undefined {
  return usesOAuth(serverId) ? new HiveOAuthProvider(serverId, 'fond') : undefined;
}

/** Bouton « Connecter » : l'adresse de la page d'accord du service, ou null si les jetons gardés suffisent. */
export async function startOAuth(serverId: string, serverUrl: string, fetchFn?: typeof fetch): Promise<string | null> {
  const provider = new HiveOAuthProvider(serverId, 'depart');
  let result;
  try {
    result = await auth(provider, { serverUrl, ...(fetchFn ? { fetchFn } : {}) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Sans application enregistrée, le SDK tente l'inscription automatique, que beaucoup de services n'ont pas.
    throw new Error(
      usesOAuth(serverId)
        ? message
        : `Ce service n’inscrit pas les applications automatiquement : saisis l’identifiant et le secret qu’il te donne, puis reconnecte. (${message})`,
    );
  }
  return result === 'REDIRECT' && provider.authorizationUrl ? provider.authorizationUrl.toString() : null;
}

/** Retour du service : échange le code. Un state inconnu, expiré ou déjà utilisé est refusé avant tout appel. */
export async function finishOAuth(
  state: string,
  code: string,
  serverUrlOf: (serverId: string) => string | undefined,
  fetchFn?: typeof fetch,
): Promise<string> {
  const entry = pending.get(state);
  pending.delete(state);
  if (!entry || entry.expires < Date.now() || !entry.verifier) throw new Error('Autorisation expirée ou inconnue : recommence la connexion.');
  const serverUrl = serverUrlOf(entry.serverId);
  if (!serverUrl) throw new Error('Ce serveur MCP n’existe plus.');
  await auth(new HiveOAuthProvider(entry.serverId, 'retour', entry.verifier), {
    serverUrl,
    authorizationCode: code,
    ...(fetchFn ? { fetchFn } : {}),
  });
  return entry.serverId;
}
