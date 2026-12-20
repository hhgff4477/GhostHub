/* GhostHub Service Worker
   作用：1) 让页面能被「装到桌面」并弹系统通知；2) 断网时还能打开外壳。
   装的是网页，更新策略必须偏保守——宁可多走网络，也不能让用户看到旧脚本。 */

const CACHE = 'guiji-shell-v10';
const SHARE_CODE = new URL(self.location.href).searchParams.get('sharecode');
const HOME = new URL('./', self.location.href);
if (SHARE_CODE) HOME.searchParams.set('sharecode', SHARE_CODE);

let updating;
function cacheShell(previous) {
  if (!updating) updating = updateShell(previous).finally(() => { updating = null; });
  return updating;
}

async function updateShell(previous) {
  const cache = await caches.open(CACHE);
  const page = await fetch(HOME, { cache: 'no-cache' });
  if (!page.ok || page.redirected || !(page.headers.get('Content-Type') || '').includes('text/html')) throw new Error('shell unavailable');
  const html = await page.clone().text();
  if (!html.includes('assets/app.js') || !html.includes('assets/style.css')) throw new Error('invalid shell');
  const unchanged = previous && html === await previous.text();
  const shell = Array.from(html.matchAll(/(?:src|href)="(assets\/[^"]+\.(?:js|css)(?:\?[^"]*)?)"/g), match => {
    const url = new URL(match[1], HOME);
    if (SHARE_CODE) url.searchParams.set('sharecode', SHARE_CODE);
    return url.href;
  });
  // Publish the cached HTML only after all referenced scripts and styles are valid.
  await Promise.all(shell.map(async url => {
    if (await cache.match(url)) return;
    const resource = await fetch(url);
    const mime = resource.headers.get('Content-Type') || '';
    const expected = new URL(url).pathname.endsWith('.css') ? /text\/css/i : /javascript/i;
    if (!resource.ok || resource.redirected || !expected.test(mime)) throw new Error('invalid asset');
    await cache.put(url, resource);
  }));
  if (unchanged) return;
  await cache.put('./index.html', page);
  const icon = new URL('./assets/icon-96.png', HOME);
  if (SHARE_CODE) icon.searchParams.set('sharecode', SHARE_CODE);
  await cache.add(icon).catch(() => {});
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheShell().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('guiji-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

/* 无版本号的脚本和样式使用网络优先。
   这样每次发版都是新代码，不会出现「新页面 + 旧脚本」。 */
async function networkFirst(req) {
  const saved = matchScript(req).catch(() => null);
  const controller = new AbortController();
  const timer = setTimeout(() => saved.then(hit => {
    if (hit) controller.abort();
  }), 4000);
  try {
    const response = await fetch(req, {signal: controller.signal});
    if (response.status >= 500 || response.status === 429) return (await saved) || response;
    if (response.ok && !response.redirected && /javascript|text\/css/i.test(response.headers.get('Content-Type') || '')) {
      const copy = response.clone();
      caches.open(CACHE).then(cache => cache.put(req, copy)).catch(() => {});
    }
    return response;
  } catch (error) {
    return (await saved) || Response.error();
  } finally {
    clearTimeout(timer);
  }
}

async function matchScript(req) {
  const cache = await caches.open(CACHE);
  const exact = await cache.match(req);
  if (exact) return exact;
  const normalized = new URL(req.url);
  normalized.searchParams.delete('sharecode');
  const entries = await cache.keys();
  const match = entries.find(entry => {
    const stored = new URL(entry.url);
    stored.searchParams.delete('sharecode');
    return stored.href === normalized.href;
  });
  return match ? cache.match(match) : undefined;
}

function cacheFirst(req, ignoreSearch) {
  return caches.match(req, { ignoreSearch }).catch(() => null).then((hit) => {
    if (hit) return hit;
    return fetch(req).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
      }
      return res;
    });
  });
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (e) { return }
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;

  // 常规启动直接使用已配套的页面和资源。刷新时立即检查新版本。
  if (req.mode === 'navigate') {
    if (url.pathname !== '/' && url.pathname !== '/index.html') return;
    const saved = caches.open(CACHE).then(cache => cache.match('./index.html')).catch(() => null);
    const quick = req.cache !== 'reload' && req.cache !== 'no-cache' &&
      url.searchParams.get('sharecode') === SHARE_CODE;
    // iOS 桌面启动可能长期复用旧页面。先等配套资源就绪，弱网时仍能离线启动。
    const appleMobile = /iPhone|iPad|iPod/i.test(req.headers.get('User-Agent') || self.navigator.userAgent);
    const refresh = saved.then(hit => hit && (quick || appleMobile) && cacheShell(hit.clone())).catch(() => {});
    event.waitUntil(refresh);
    event.respondWith(saved.then(hit => {
      if (appleMobile && hit) {
        const latest = refresh.then(() => caches.open(CACHE))
          .then(cache => cache.match('./index.html'))
          .then(page => page || hit).catch(() => hit);
        return Promise.race([latest, new Promise(resolve => setTimeout(() => resolve(hit), 1800))]);
      }
      if (quick && hit) return hit;
      const controller = new AbortController();
      const timer = hit && setTimeout(() => controller.abort(), 5000);
      return fetch(req, {signal:controller.signal}).then(response => {
        if (hit && (response.status >= 500 || response.status === 429)) return hit;
        return response;
      }).finally(() => clearTimeout(timer)).catch(() => hit || new Response('没网，连上再打开一次', {
        status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      }));
    }));
    return;
  }

  if (/\.(js|css)$/.test(url.pathname)) {
    // 版本参数随实际文件变动。不匹配的旧版本不能作为脚本回退。
    event.respondWith(url.searchParams.has('v')
      ? matchScript(req).catch(() => null).then(hit => hit || networkFirst(req))
      : networkFirst(req));
    return;
  }

  if (/\.(png|jpg|jpeg|svg|ico)$/.test(url.pathname)) {
    event.respondWith(cacheFirst(req, true));
  }
});

/* 点通知：优先聚焦已开的页面并跳到时间表 */
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if ('focus' in c) {
          try { c.postMessage({ type: 'open-todos' }); } catch (e) {}
          return c.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(HOME.href + (HOME.search ? '&' : '?') + 'tab=todos');
    })
  );
});
