// Le service worker de Hive : il reçoit les notifications (Web Push) et ouvre la bonne page quand on les touche.
// Pas de cache hors ligne : Hive a besoin du serveur pour tout, et chaque page reste toujours à jour.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

// Une notification envoyée par Hive (src/core/push.ts) : { title, body, url, tag }.
self.addEventListener('push', (event) => {
  let message = { title: 'Hive', body: '', url: '#/' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // contenu illisible : on affiche quand même une notification (Chrome l'exige)
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      // Même tag : la nouvelle remplace l'ancienne, mais le téléphone vibre quand même.
      renotify: Boolean(message.tag),
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      lang: 'fr',
      data: { url: message.url },
    }),
  );
});

// Toucher la notification : revient dans Hive s'il est ouvert (sans recharger), sinon l'ouvre, sur la bonne page.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const hash = event.notification.data?.url ?? '#/';
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        await open.focus();
        open.postMessage({ type: 'ouvrir', hash });
        return;
      }
      await self.clients.openWindow(`/${hash}`);
    })(),
  );
});
