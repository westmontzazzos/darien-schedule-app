// Shows a notification when the server sends one, even if the app is closed. It does nothing else (no caching, no request handling).
self.addEventListener('install', function(){ self.skipWaiting(); });
self.addEventListener('activate', function(e){ e.waitUntil(self.clients.claim()); });
self.addEventListener('push', function(event){
  var d = {};
  try { d = event.data ? event.data.json() : {}; } catch(e) { d = { title: "Zazzo's", body: event.data ? event.data.text() : '' }; }
  event.waitUntil(self.registration.showNotification(d.title || "Zazzo's reminder", {
    body: d.body || '',
    tag: d.tag || 'zazzos',
    renotify: true,
    requireInteraction: true,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    data: { url: d.url || '/alerts/' }
  }));
});
self.addEventListener('notificationclick', function(event){
  event.notification.close();
  var url = (event.notification.data && event.notification.data.url) || '/alerts/';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function(list){
    for (var i = 0; i < list.length; i++) { if ('focus' in list[i]) return list[i].focus(); }
    return self.clients.openWindow(url);
  }));
});
