// 离线版占位 Service Worker：仅用于避免原版 PWA 注册 sw.js 时 404，不做任何缓存。
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener('fetch', function () {});
