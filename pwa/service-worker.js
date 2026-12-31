// CACHE_VERSION and PRECACHE are written by the Web build.
const scope = self.registration.scope
const cachePrefix = `deepchat-shell:${scope}:`
const cacheName = `${cachePrefix}${CACHE_VERSION}`
const assets = new Set(PRECACHE.map(file => new URL(file, scope).href))
const indexUrl = new URL('index.html', scope).href

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(
    [...assets].map(url => new Request(url, { cache: 'reload' })),
  )))
})

self.addEventListener('activate', event => {
  // Let the previous worker keep using its own release until its tabs have closed.
  event.waitUntil(caches.keys().then(names => Promise.all(
    names.filter(name => name.startsWith(cachePrefix) && name !== cacheName).map(name => caches.delete(name)),
  )).then(() => self.clients.claim()))
})

self.addEventListener('fetch', event => {
  const { request } = event
  if (request.method !== 'GET' || request.headers.has('Authorization') || request.headers.has('Range')) return

  const url = new URL(request.url)
  const pageUrl = `${url.origin}${url.pathname}`
  const isAppPage = request.mode === 'navigate' && (pageUrl === scope || pageUrl === indexUrl)
  const key = isAppPage ? scope : request.url
  if (!assets.has(key)) return

  event.respondWith(caches.open(cacheName).then(cache => cache.match(key)).then(hit => hit ?? fetch(request)))
})
