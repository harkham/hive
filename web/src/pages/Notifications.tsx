import { useEffect, useState } from 'react';
import { pushApi, type PushTopic, type SentNotification } from '../api';
import { EmptyState, ErrorBox, useData } from '../lib';

const TOPIC_LABEL: Record<PushTopic, string> = {
  validation: 'À valider',
  chat: 'Réponse de Hive',
  erreur: 'Erreur',
  agent: 'Message d’un agent',
  scenario: 'Fin d’un scénario',
};

const plural = (n: number) => `${n} appareil${n > 1 ? 's' : ''}`;

/** Ce que Hive sait de l'envoi : le service de push l'a acceptée ou non. Il ne voit pas si le téléphone l'a affichée. */
function delivery(n: SentNotification): { text: string; tone: string } {
  if (n.failed) return { text: n.sent ? `Envoyée à ${plural(n.sent)}, échec sur ${plural(n.failed)}` : `Échec de l’envoi (${plural(n.failed)})`, tone: 'bad' };
  if (n.sent) return { text: `Envoyée à ${plural(n.sent)}`, tone: '' };
  return { text: 'Aucun appareil abonné à ce sujet', tone: 'warn' };
}

/** « Aujourd’hui à 14:48 », « Hier à 9:30 », « 2 déc. à 8:00 ». */
function when(iso: string): string {
  const date = new Date(iso);
  const time = date.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(iso).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `Aujourd’hui à ${time}`;
  if (days === 1) return `Hier à ${time}`;
  return `${date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} à ${time}`;
}

export function NotificationsPage({ onSeen }: { onSeen: () => void }) {
  const { data, error } = useData(pushApi.notifications, [], 10_000);
  // « Vue » vaut pour tous les appareils : un onglet resté ouvert en arrière-plan ne doit rien marquer.
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  // Celles qui n'étaient pas encore vues quand elles sont arrivées à l'écran : en évidence tant que la page reste ouverte,
  // même après qu'elles sont marquées vues (le rafraîchissement les renvoie lues).
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const unread = (data ?? []).filter((n) => !n.read_at).map((n) => n.id);
    if (!visible || unread.length === 0) return;
    setFresh((previous) => new Set([...previous, ...unread]));
    // Après l'affichage, et jusqu'à la dernière affichée : une notification arrivée entre-temps reste à voir.
    pushApi.markRead(Math.max(...unread)).then(onSeen, () => undefined);
  }, [data, visible]);

  return (
    <>
      <header className="page-head hex-field">
        <div>
          <h1>Notifications</h1>
          <p className="lead">Ce que Hive t’a envoyé, même si ton téléphone ne l’a pas affiché. Les 200 dernières.</p>
        </div>
      </header>
      <ErrorBox message={error} />
      {data?.length === 0 && (
        <EmptyState icon="bell" title="Aucune notification pour l’instant">
          Les messages de tes agents, les actions à valider et les erreurs apparaîtront ici dès leur envoi.
        </EmptyState>
      )}
      {data && data.length > 0 && (
        <ol className="notif-list">
          {data.map((n) => {
            const sent = delivery(n);
            return (
              <li key={n.id} className={fresh.has(n.id) ? 'notif fresh' : 'notif'}>
                <a href={n.url}>
                  <span className="notif-head">
                    <span>
                      {TOPIC_LABEL[n.topic] ?? n.topic}
                      {fresh.has(n.id) && <span className="badge honey">Nouvelle</span>}
                    </span>
                    <time dateTime={n.created_at}>{when(n.created_at)}</time>
                  </span>
                  <strong className="notif-title">{n.title}</strong>
                  {n.body && <span className="notif-body">{n.body}</span>}
                  <span className={`notif-delivery ${sent.tone}`}>{sent.text}</span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
      {data && data.length > 0 && (
        <p className="muted small notif-note">
          « Envoyée » veut dire que le service de notifications de ton navigateur l’a acceptée : Hive ne voit pas plus loin. Si une
          notification envoyée n’est pas arrivée, regarde les réglages de notifications du téléphone. Ce que reçoit chaque appareil
          se choisit dans <a href="#/reglages">Réglages</a>.
        </p>
      )}
    </>
  );
}
