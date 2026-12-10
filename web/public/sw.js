/*
 * Service worker do CRM L7. Só existe para (1) o CRM poder ser instalado
 * como aplicativo e (2) mostrar notificações no celular. NÃO guarda páginas
 * nem dados em cache: tudo vem sempre do servidor, então nunca se vê
 * informação velha e nada de cliente fica salvo no aparelho.
 */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Clique na notificação: traz o CRM para a frente, já na conversa.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const destino = (e.notification.data && e.notification.data.url) || '/caixa';
  e.waitUntil((async () => {
    const janelas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const j of janelas) {
      if (new URL(j.url).origin === self.location.origin) {
        await j.focus();
        j.postMessage({ tipo: 'abrir', url: destino });
        return;
      }
    }
    await self.clients.openWindow(destino);
  })());
});
