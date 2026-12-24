/* Sun Peaks trip: offline cache + background road checks */
const VER = 'sp-v21';
const HOME = self.registration.scope;
const INDEX = new URL('index.html', HOME).href;
const ASSETS = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'apple-touch-icon.png'].map(path => new URL(path, HOME).href);
const FONTS = ['fonts.googleapis.com', 'fonts.gstatic.com', 'unpkg.com'];   /* fonts, and the Leaflet map library */

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VER).then(c => c.addAll([HOME, ...ASSETS])).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => /^sp-v\d+$/.test(k) && k !== VER).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

const loadHome = async req => {
  const cache = await caches.open(VER);
  try {
    const response = await fetch(req);
    if (response.ok && !new URL(req.url).search) await cache.put(HOME, response.clone()).catch(() => {});
    return response;
  } catch (error) {
    const saved = await cache.match(HOME);
    if (saved) return saved;
    throw error;
  }
};
const cacheFirst = async req => {
  const cache = await caches.open(VER);
  const saved = await cache.match(req);
  if (saved) return saved;
  const response = await fetch(req);
  if (response.ok || response.type === 'opaque') await cache.put(req, response.clone()).catch(() => {});
  return response;
};

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (req.mode === 'navigate' && [HOME, INDEX].includes(url.origin + url.pathname)) {
    e.respondWith(loadHome(req));
  } else if (ASSETS.includes(url.href) || FONTS.includes(url.hostname)) {
    e.respondWith(cacheFirst(req));
  }
});

/* ---- background check (Android Chrome, installed app, roughly hourly when the phone allows) ---- */
const O511 = 'https://api.open511.gov.bc.ca/events?format=json&status=ACTIVE&limit=500';
const onRoute = ev => {
  const road = (ev.roads && ev.roads[0] && ev.roads[0].name) || '';
  const g = ev.geography || {};
  const p = g.type === 'Point' ? g.coordinates : (g.coordinates || [])[0];
  if (!p) return null;
  const [lon, lat] = p;
  if (/sun peaks|tod mountain|heffley/i.test(road)) return 'Kamloops to Sun Peaks';
  if (/^highway 5$/i.test(road)) { if (lat < 49.33) return null; if (lat < 50.12) return 'Coquihalla, Hope to Merritt'; if (lat < 50.70) return 'Hwy 5, Merritt to Kamloops'; if (lat < 51.0) return 'Kamloops to Sun Peaks'; return null; }
  if (/^highway 1$/i.test(road)) { if (lon < -121.35 && lat < 49.45 && lon > -123.3) return 'Hwy 1, Vancouver to Hope'; }
  return null;
};
const severe = ev => {
  const iv = ev.schedule && ev.schedule.intervals && ev.schedule.intervals[0];
  const start = iv ? Date.parse(String(iv).split('/')[0]) : NaN;
  if (!isNaN(start) && start > Date.now() + 12 * 3600e3) return false;
  const st = (ev.roads || []).map(r => r.state || '').join(' ').toUpperCase();
  const t = (ev.description || '').toLowerCase();
  if (/avalanche control/.test(t)) return true;
  if (ev.event_type === 'CONSTRUCTION') return false;
  return /(^|\s)CLOSED(\s|$)/.test(st) || /\b(road|highway) (is )?closed\b|full closure|closed in both directions|closed (north|south|east|west)bound/.test(t) || (ev.event_type === 'INCIDENT' && ev.severity === 'MAJOR');
};
const checkRoads = async () => {
  const urls = [O511 + '&road_name=Highway%201', O511 + '&road_name=Highway%205', O511 + '&bbox=-120.4,50.65,-119.8,51.0'];
  const all = [];
  for (const u of urls) { try { const j = await (await fetch(u, {cache: 'no-store'})).json(); all.push(...(j.events || [])); } catch (e) {} }
  const sc = await caches.open('sp-state');
  let done = [];
  try { const r = await sc.match('notified'); if (r) done = await r.json(); } catch (e) {}
  const fresh = [];
  const seen = new Set();
  for (const ev of all) {
    if (seen.has(ev.id)) continue; seen.add(ev.id);
    const where = onRoute(ev);
    if (where && severe(ev) && !done.includes(ev.id)) fresh.push({id: ev.id, where, text: String(ev.description || '').replace(/\s*Last update:.*$/i, '')});
  }
  for (const a of fresh.slice(0, 3)) await self.registration.showNotification('Road alert: ' + a.where, {body: a.text.slice(0, 180), tag: a.id, icon: 'icon-192.png', data: {url: './#weather'}});
  if (fresh.length) await sc.put('notified', new Response(JSON.stringify(done.concat(fresh.map(a => a.id)).slice(-200))));
};
self.addEventListener('periodicsync', e => { if (e.tag === 'roads') e.waitUntil(checkRoads()); });

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || './#weather', HOME).href;
  e.waitUntil(self.clients.matchAll({type: 'window', includeUncontrolled: true}).then(async clients => {
    const existing = clients.find(client => client.url.startsWith(HOME));
    if (existing) {
      await existing.navigate(url);
      return existing.focus();
    }
    return self.clients.openWindow(url);
  }));
});
