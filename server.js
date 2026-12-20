/* GhostHub · 静态站点 + 链接读取接口
   为什么需要这个小服务：浏览器有同源策略，网页无法直接抓取别的网站（CORS）。
   放在服务端抓就没有这个限制。只依赖 Node 内置模块，不需要 npm install。 */

const http = require('http')
const https = require('https')
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { sendMail } = require('./mailer')

const PORT = process.env.PORT || 3000
const ROOT = __dirname
const MAX_BYTES = 3 * 1024 * 1024      // 单页最多抓 3MB
const MAX_TEXT = 12000                  // 喂给 AI 的正文上限
const FETCH_TIMEOUT = 15000
/* 网关会把 sharecode 从转发请求里剥掉（它自己消耗掉做鉴权），
   所以清单里要用的访问码只能内置；换了分享码改这里即可。 */
const SHARE_CODE = process.env.SHARE_CODE || 'GT7GTQCHUK'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.ics': 'text/calendar; charset=utf-8',
  '.apk': 'application/vnd.android.package-archive'
}

/* ---------------- 抓网页 ---------------- */
function isBlockedHost(host) {
  const h = String(host || '').toLowerCase()
  if (!h) return true
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) return true
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true
  if (/^169\.254\./.test(h)) return true
  if (h === '::1' || h === '[::1]') return true
  if (/^0\./.test(h)) return true
  return false
}

function fetchOnce(target, redirectsLeft, opts) {
  const o = opts || {};
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(target) } catch (e) { return reject(new Error('链接格式不对')) }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('只支持 http/https 链接'))
    if (isBlockedHost(u.hostname)) return reject(new Error('这个地址不允许读取'))

    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: Object.assign({
        'User-Agent': o.ua || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br'
      }, o.referer ? { 'Referer': o.referer } : {}),
      signal: AbortSignal.timeout(FETCH_TIMEOUT),
      timeout: FETCH_TIMEOUT
    }, (res) => {
      const status = res.statusCode || 0
      const loc = res.headers.location

      if (status >= 300 && status < 400 && loc && redirectsLeft > 0) {
        res.resume()
        let next
        try { next = new URL(loc, target).toString() } catch (e) { return reject(new Error('跳转地址无效')) }
        return resolve(fetchOnce(next, redirectsLeft - 1, o))
      }
      if (status >= 400) {
        res.resume()
        return reject(new Error('对方网站返回 ' + status))
      }

      let total = 0
      const chunks = []
      res.on('data', (c) => {
        total += c.length
        if (total > MAX_BYTES) { req.destroy(new Error('页面过大')); return }
        chunks.push(c)
      })
      res.on('end', async () => {
        let buf = Buffer.concat(chunks)
        const enc = String(res.headers['content-encoding'] || '').toLowerCase()
        try {
          buf = await decompress(buf, enc, MAX_BYTES)
        } catch (e) { return reject(new Error('网页解压失败或超出大小限制')) }
        resolve({
          status: status,
          finalUrl: target,
          contentType: String(res.headers['content-type'] || ''),
          text: buf.toString('utf8')
        })
      })
      res.on('error', reject)
    })

    req.on('timeout', () => { req.destroy(); reject(new Error('对方网站没响应')) })
    req.on('error', (e) => reject(new Error('连不上对方网站（' + e.code + '）')))
    req.end()
  })
}

/* 抓二进制（封面图/视频海报） */
function fetchBinary(target, maxBytes, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let u
    try { u = new URL(target) } catch (e) { return reject(new Error('图片地址无效')) }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('协议不支持'))
    if (isBlockedHost(u.hostname)) return reject(new Error('地址不允许'))

    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request({
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'image/*,*/*;q=0.8',
        'Accept-Encoding': 'gzip, deflate, br',
        'Referer': u.origin + '/'
      },
      signal: AbortSignal.timeout(12000),
      timeout: 12000
    }, (res) => {
      const st = res.statusCode || 0
      if (st >= 300 && st < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume()
        let next
        try { next = new URL(res.headers.location, target).toString() } catch (e) { return reject(new Error('封面跳转无效')) }
        return resolve(fetchBinary(next, maxBytes, redirectsLeft - 1))
      }
      if (st >= 400) { res.resume(); return reject(new Error('封面 HTTP ' + st)) }

      const chunks = []
      let total = 0
      res.on('data', (c) => {
        total += c.length
        if (total > maxBytes) { req.destroy(); return reject(new Error('封面太大')) }
        chunks.push(c)
      })
      res.on('end', async () => {
        let buf = Buffer.concat(chunks)
        const enc = String(res.headers['content-encoding'] || '').toLowerCase()
        try {
          buf = await decompress(buf, enc, maxBytes)
        } catch (e) { return reject(new Error('封面解压失败或超出大小限制')) }
        resolve({ buffer: buf, contentType: String(res.headers['content-type'] || '') })
      })
      res.on('error', reject)
    })
    req.on('timeout', () => { req.destroy(); reject(new Error('封面超时')) })
    req.on('error', reject)
    req.end()
  })
}

/* ---------------- 正文提取 ---------------- */
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => safeChar(parseInt(d, 10)))
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&mdash;/g, '—').replace(/&ldquo;/g, '“').replace(/&rdquo;/g, '”')
    .replace(/&amp;/g, '&')
}
function safeChar(code) {
  try { return String.fromCodePoint(code) } catch (e) { return '' }
}

function pick(html, re) {
  const m = String(html).match(re)
  return m ? decodeEntities(m[1]).replace(/\s+/g, ' ').trim() : ''
}

function htmlToText(html) {
  let s = String(html || '')
  s = s.replace(/<!--[\s\S]*?-->/g, ' ')
  s = s.replace(/<(script|style|noscript|svg|iframe|template)[\s\S]*?<\/\1>/gi, ' ')

  // 有 article 就优先取 article，通常正好是正文
  const art = s.match(/<article[\s\S]*?<\/article>/i)
  if (art && art[0].length > 600) s = art[0]

  s = s.replace(/<(br|hr)\s*\/?>/gi, '\n')
  s = s.replace(/<\/(p|div|section|article|li|tr|h[1-6]|blockquote|td)>/gi, '\n')
  s = s.replace(/<[^>]+>/g, ' ')
  s = decodeEntities(s)
  s = s.replace(/[ \t\u00a0\u3000]+/g, ' ')
  s = s.replace(/\n[ \t]*/g, '\n')
  s = s.replace(/\n{3,}/g, '\n\n')
  return s.trim()
}

const VIDEO_HOSTS = ['bilibili.com', 'douyin.com', 'iesdouyin.com', 'kuaishou.com', 'youtube.com',
  'youtu.be', 'v.qq.com', 'ixigua.com', 'weibo.com', 'xiaohongshu.com', 'xhslink.com',
  'mp.weixin.qq.com', 'tiktok.com', 'vimeo.com']

/* 直链文件用文件名当标题，比整条 URL 好看 */
function fileNameOf(target) {
  try {
    const u = new URL(target)
    const last = decodeURIComponent(u.pathname.split('/').filter(Boolean).pop() || '')
    return last || ''
  } catch (e) { return '' }
}

function looksLikeVideoHost(host) {
  return VIDEO_HOSTS.some((h) => host === h || host.endsWith('.' + h))
}

const MOBILE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

/* 视频站普遍有反爬：桌面 UA 被 412/403 挡下来时，换移动端 UA + Referer 再试一次 */
function loadPage(target, host) {
  const isVideoHost = looksLikeVideoHost(host)
  return fetchOnce(target, 5).catch((err) => {
    if (!isVideoHost) throw err
    if (!/4\d\d|403|412|401|超时/.test(String(err && err.message))) throw err
    let ref = ''
    try { ref = new URL(target).origin + '/' } catch (e) {}
    return fetchOnce(target, 5, { ua: MOBILE_UA, referer: ref })
  })
}

function handleLink(reqUrl, res) {
  let target = ''
  try {
    const u = new URL(reqUrl, 'http://localhost')
    target = u.searchParams.get('url') || ''
  } catch (e) {}

  target = String(target).trim()
  // 用户可能没带协议
  if (target && !/^https?:\/\//i.test(target)) target = 'https://' + target

  if (!target) return sendJSON(res, 400, { ok: false, error: '缺少 url 参数' })
  if (target.length > 2000) return sendJSON(res, 400, { ok: false, error: '链接太长了' })

  let hostEarly = ''
  try { hostEarly = new URL(target).hostname.replace(/^www\./, '') } catch (e) {}

  loadPage(target, hostEarly).then((r) => {
    const isHtml = /html|xml/i.test(r.contentType) || /^\s*</.test(r.text.slice(0, 200))
    const meta = (prop) => pick(r.text, new RegExp('<meta[^>]+(?:property|name)=["\']' + prop + '["\'][^>]+content=["\']([^"\']+)["\']', 'i'))

    const title = isHtml ? (meta('og:title') || pick(r.text, /<title[^>]*>([\s\S]*?)<\/title>/i)) : ''
    const desc = isHtml ? (meta('og:description') || meta('description')) : ''
    const ogType = isHtml ? meta('og:type').toLowerCase() : ''
    const ogImage = isHtml ? meta('og:image') : ''
    const ogVideo = isHtml ? (meta('og:video:url') || meta('og:video') || meta('og:video:secure_url')) : ''
    const siteName = isHtml ? meta('og:site_name') : ''

    // 非文本内容（视频/图片/二进制）不要把字节当正文，否则会变成乱码
    const textish = /text|json|xml|javascript/i.test(r.contentType)
    let text = isHtml ? htmlToText(r.text)
      : (textish ? String(r.text || '').trim() : '')
    text = text.replace(/\n{3,}/g, '\n\n')

    // 视频站：og:type 是 video.*，或者域名在名单里，或者页面给了 og:video
    const host = hostEarly
    const isVideoPage = /^video/.test(ogType) || !!ogVideo || looksLikeVideoHost(host)
    const directVideo = /\.(mp4|mov|m4v|webm|flv|m3u8)(\?|$)/i.test(target)

    const thin = text.length < 120
    const truncated = text.length > MAX_TEXT
    if (truncated) text = text.slice(0, MAX_TEXT)

    const payload = {
      ok: true,
      url: target,
      title: title || fileNameOf(target) || target,
      desc: desc,
      text: text,
      thin: thin,
      truncated: truncated,
      chars: text.length,
      host: host,
      siteName: siteName,
      ogType: ogType,
      isVideo: isVideoPage || directVideo,
      videoUrl: directVideo ? target : (/\.(mp4|m3u8)(\?|$)/i.test(ogVideo) ? ogVideo : ''),
      cover: ogImage || ''
    }

    // 封面图取回来转 base64，前端才能绕过跨域直接喂给模型
    const coverAbs = ogImage
      ? (() => { try { return new URL(ogImage, target).toString() } catch (e) { return '' } })()
      : ''

    if (!coverAbs) return sendJSON(res, 200, payload)

    fetchBinary(coverAbs, 350 * 1024, 3).then((img) => {
      if (img && img.buffer && /^image\//i.test(img.contentType)) {
        payload.coverData = 'data:' + img.contentType.split(';')[0] + ';base64,' + img.buffer.toString('base64')
      }
      sendJSON(res, 200, payload)
    }).catch(() => sendJSON(res, 200, payload))
  }).catch((e) => {
    sendJSON(res, 200, { ok: false, error: (e && e.message) || '读取失败', url: target })
  })
}

/* ---------------- 开发者留言 ---------------- */
/* 只做一件事：把一条留言追加进 data/feedback.jsonl。
   写不进去就回 500，前端会把留言留在本机，之后自己重试。
   不存 IP，只用来做内存里的限流。 */
const FEEDBACK_DIR = path.join(ROOT, 'data')
const FEEDBACK_FILE = path.join(FEEDBACK_DIR, 'feedback.jsonl')
const MAIL_FILE = path.join(ROOT, 'mail.config.json')
const MAIL_LOG = path.join(FEEDBACK_DIR, 'mail.log')
const FB_HITS = new Map()
setInterval(() => {
  const cutoff = Date.now() - 3600e3
  for (const [ip, hit] of FB_HITS) if (hit.t < cutoff) FB_HITS.delete(ip)
}, 600000).unref()
let MAIL_LAST = { at: 0, ok: null, error: '' }

/* 授权码不进仓库：优先读 mail.config.json，其次读环境变量 GUJI_MAIL（JSON 串） */
function loadMailConfig() {
  let c = null
  try {
    c = JSON.parse(fs.readFileSync(MAIL_FILE, 'utf8'))
  } catch (e) {
    c = null
  }
  if (!c && process.env.GUJI_MAIL) {
    try { c = JSON.parse(process.env.GUJI_MAIL) } catch (e) { c = null }
  }
  if (!c || !c.user || !c.pass || !c.to) return null
  return {
    host: c.host || 'smtp.qq.com',
    port: Number(c.port) || 465,
    user: String(c.user),
    pass: String(c.pass),
    to: String(c.to)
  }
}

function maskMail(s) {
  const m = String(s || '').match(/^([^@]{1,3})[^@]*(@.*)$/)
  return m ? m[1] + '****' + m[2] : '***'
}

function mailStatus() {
  const cfg = loadMailConfig()
  let hasFile = false
  try { hasFile = fs.existsSync(MAIL_FILE) } catch (e) { hasFile = false }
  let hasPass = false
  try {
    const raw = JSON.parse(fs.readFileSync(MAIL_FILE, 'utf8'))
    hasPass = !!(raw && String(raw.pass || '').length > 0)
  } catch (e) { hasPass = false }
  return {
    configFile: hasFile,
    hasPass,
    enabled: !!cfg,
    to: cfg ? maskMail(cfg.to) : '',
    lastAt: MAIL_LAST.at || 0,
    lastOk: MAIL_LAST.ok,
    lastError: MAIL_LAST.error ? String(MAIL_LAST.error).slice(0, 160) : ''
  }
}

function feedbackStatus(res) {
  let lines = 0
  try {
    lines = fs.readFileSync(FEEDBACK_FILE, 'utf8').split('\n').filter(Boolean).length
  } catch (e) { lines = 0 }
  sendJSON(res, 200, { ok: true, saved: lines, mail: mailStatus() })
}

function fbRateLimited(ip) {
  const now = Date.now()
  const b = FB_HITS.get(ip) || { n: 0, t: now }
  if (now - b.t > 3600e3) { b.n = 0; b.t = now }
  if (b.n >= 20) { FB_HITS.set(ip, b); return true }
  b.n++
  FB_HITS.set(ip, b)
  return false
}

function handleFeedback(req, res) {
  if (req.method === 'GET') return feedbackStatus(res)
  if (req.method !== 'POST') return sendJSON(res, 405, { ok: false, error: '只收 POST' })

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
             (req.socket && req.socket.remoteAddress) || '-'
  if (fbRateLimited(ip)) return sendJSON(res, 429, { ok: false, error: '提交太频繁，歇一会儿' })

  let size = 0
  const chunks = []
  req.on('data', (d) => {
    size += d.length
    if (size > 8192) {
      if (!res.headersSent) sendJSON(res, 413, {ok:false,error:'留言过长'})
      return
    }
    chunks.push(d)
  })
  req.on('end', async () => {
    if (size > 8192) return
    let body = {}
    try {
      body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    } catch (e) {
      return sendJSON(res, 400, { ok: false, error: '格式不对' })
    }
    if (!body || typeof body.text !== 'string') return sendJSON(res, 400, {ok:false,error:'留言格式无效'})
    const text = body.text.trim().slice(0, 2000)
    if (text.length < 2) return sendJSON(res, 400, { ok: false, error: '内容太短' })

    const meta = (body.meta && typeof body.meta === 'object') ? body.meta : {}
    const rec = {
      id: 'fb_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      at: new Date().toISOString(),
      text,
      ver: (typeof meta.ver === 'string' ? meta.ver : '').slice(0, 24),
      ua: (typeof meta.ua === 'string' ? meta.ua : '').slice(0, 200),
      from: (typeof meta.screen === 'string' ? meta.screen : '').slice(0, 24)
    }
    try {
      await fs.promises.mkdir(FEEDBACK_DIR, { recursive: true })
      await fs.promises.appendFile(FEEDBACK_FILE, JSON.stringify(rec) + '\n', 'utf8')
    } catch (e) {
      return sendJSON(res, 500, { ok: false, error: '存不下来' })
    }

    // 先落盘再发信：邮件发不出去也不能让用户的提交失败
    const cfg = loadMailConfig()
    if (!cfg) return sendJSON(res, 200, { ok: true, id: rec.id, mail: false, mailError: '未配置邮箱' })

    const when = new Date(rec.at).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })
    const text2 = [
      '时间：' + when,
      '版本：' + (rec.ver || '未知'),
      '来源页：' + (rec.from || '-'),
      '机型：' + (rec.ua || '-'),
      '编号：' + rec.id,
      '',
      '正文：',
      rec.text
    ].join('\n')

    sendMail(cfg, {
      subject: '【GhostHub留言】' + rec.text.slice(0, 18).replace(/\s+/g, ' '),
      text: text2
    }, 7000).then(() => {
      MAIL_LAST = { at: Date.now(), ok: true, error: '' }
      sendJSON(res, 200, { ok: true, id: rec.id, mail: true })
    }).catch((e) => {
      const msg = (e && e.message) || String(e)
      MAIL_LAST = { at: Date.now(), ok: false, error: msg }
      try {
        fs.appendFileSync(MAIL_LOG, JSON.stringify({
          id: rec.id, ok: false, error: msg, at: new Date().toISOString()
        }) + '\n', 'utf8')
      } catch (e2) { /* 日志写不了就算了 */ }
      sendJSON(res, 200, { ok: true, id: rec.id, mail: false, mailError: msg.slice(0, 120) })
    })
  })
}

function sendJSON(res, code, obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8')
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

/* ---------------- 清单文件（分享目标要带上访问码）---------------- */
/* 这套部署的网关要求所有资源都带 sharecode，而 manifest 里的图标是绝对路径，
   浏览器不会自动带参数，所以这里按当前请求的 sharecode 现拼一份。 */
function serveManifest(reqUrl, res) {
  let code = ''
  let all = null
  try {
    all = new URL(reqUrl, 'http://localhost')
    code = all.searchParams.get('sharecode') || all.searchParams.get('code') || SHARE_CODE
  } catch (e) {}
  const q = code ? '?sharecode=' + encodeURIComponent(code) : ''

  fs.readFile(path.join(ROOT, 'manifest.json'), 'utf8', (err, raw) => {
    if (err) { res.writeHead(404); return res.end('no manifest') }
    let m
    try { m = JSON.parse(raw) } catch (e) { res.writeHead(500); return res.end('bad manifest') }

    // 图标改成带访问码的绝对路径
    if (code && Array.isArray(m.icons)) {
      m.icons = m.icons.map((ic) => ({
        src: '/' + String(ic.src).replace(/^\.?\//, '') + q,
        sizes: ic.sizes,
        type: ic.type,
        purpose: ic.purpose
      }))
    }
    // 长按图标弹出的快捷方式也要能用
    if (code && Array.isArray(m.shortcuts)) {
      m.shortcuts = m.shortcuts.map((s) => {
        const u = Object.assign({}, s)
        u.url = String(s.url).replace(/^\.\//, '/') + '&sharecode=' + encodeURIComponent(code)
        if (Array.isArray(s.icons)) {
          u.icons = s.icons.map((ic) => ({
            src: '/' + String(ic.src).replace(/^\.?\//, '') + q,
            sizes: ic.sizes
          }))
        }
        return u
      })
    }
    // 启动地址和分享目标也带上
    if (code) {
      m.start_url = '/index.html' + q
      m.scope = '/'
      if (m.share_target) m.share_target.action = '/index.html?share=1&sharecode=' + encodeURIComponent(code)
    }

    if (all && all.searchParams.get('dbg') === '1') {
      m._debug = { incoming: reqUrl, code: code, search: (all && all.search) || '' }
    }

    const body = Buffer.from(JSON.stringify(m, null, 2), 'utf8')
    res.writeHead(200, {
      'Content-Type': 'application/manifest+json; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-cache'
    })
    res.end(body)
  })
}

/* ---------------- 静态文件 ---------------- */
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.webmanifest'])
const staticBodies = new Map()
const {promisify} = require('node:util')
const gzipAsync = promisify(zlib.gzip)
const decoders = new Map([
  ['gzip', promisify(zlib.gunzip)],
  ['deflate', promisify(zlib.inflate)],
  ['br', promisify(zlib.brotliDecompress)]
])
function decompress(bytes, encoding, maxOutputLength) {
  const decode = decoders.get(encoding)
  return decode ? decode(bytes, {maxOutputLength}) : bytes
}
const compressing = new Map()
let homeTemplate

// Cold requests for the same release share one read and compression task.
function compressedAsset(file, version, body) {
  const key = file + ':' + version
  if (compressing.has(key)) return compressing.get(key)
  const task = Promise.resolve(body || fs.promises.readFile(file))
    .then(bytes => gzipAsync(bytes))
    .then(bytes => {
      if (staticBodies.size >= 24) staticBodies.delete(staticBodies.keys().next().value)
      staticBodies.set(file, {version, body:bytes})
      return bytes
    }).finally(() => compressing.delete(key))
  compressing.set(key, task)
  return task
}

function renderHome(file, version, modified) {
  // Recheck asset revisions shortly after deployment even if index.html was unchanged.
  if (homeTemplate && homeTemplate.version === version && homeTemplate.until > Date.now()) {
    return homeTemplate.task
  }
  const task = buildHome(file, version, modified)
  homeTemplate = {version, task, until:Date.now()+1000}
  task.catch(() => { if (homeTemplate.task === task) homeTemplate = null })
  return task
}


const startupVersions = new Map()
async function assetVersionFor(name, stat) {
  const stamp = fileVersion(stat)
  if (!/^assets\/(app\.js|style\.css|letters\.(js|css))$/.test(name)) return stamp
  const cached = startupVersions.get(name)
  if (cached && cached.stamp === stamp) return cached.hash
  const data = await fs.promises.readFile(path.join(ROOT, name))
  const hash = require('node:crypto').createHash('sha256').update(data).digest('hex')
  startupVersions.set(name, {stamp, hash})
  return hash
}

async function buildHome(file, version, modified) {
  const template = await fs.promises.readFile(file, 'utf8')
  const assetPattern = /(assets\/[a-zA-Z0-9._-]+\.(?:js|css))(["'])/g
  const assets = [...new Set(Array.from(template.matchAll(assetPattern), match => match[1]))]
  const versions = new Map(await Promise.all(assets.map(async asset => {
    const assetStat = await fs.promises.stat(path.join(ROOT, asset)).catch(() => null)
    if (!assetStat) return [asset, '']
    modified = Math.max(modified, assetStat.mtimeMs)
    return [asset, await assetVersionFor(asset, assetStat)]
  })))
  const representation = [version, ...versions.values()].join('.')
  const body = Buffer.from(template.replace(assetPattern, (ref, asset, quote) => {
    const assetVersion = versions.get(asset)
    return assetVersion ? asset + '?v=' + assetVersion + '&sharecode=' + encodeURIComponent(SHARE_CODE) + quote : ref
  }))
  return {representation, modified, body}
}

function fileVersion(st) {
  return Math.floor(st.mtimeMs).toString(36) + '-' + st.size.toString(36)
}

function acceptsGzip(header) {
  const encodings = new Map(String(header || '').toLowerCase().split(',').map(entry => {
    const [name, ...params] = entry.trim().split(';')
    const quality = params.map(p => p.trim()).find(p => p.startsWith('q='))
    return [name.trim(), quality ? Number(quality.slice(2)) : 1]
  }))
  return (encodings.has('gzip') ? encodings.get('gzip') : encodings.get('*')) > 0
}

function serveStatic(req, res) {
  let url, pathname
  try {
    url = new URL(req.url, 'http://localhost')
    pathname = decodeURIComponent(url.pathname)
  } catch (e) {
    res.writeHead(400); return res.end('bad request')
  }
  if (pathname === '/') pathname = '/index.html'
  // Only public app resources belong on the static route.
  if (!/^\/(?:index\.html|sw\.js|assets\/[\w.-]+\.(?:js|css|png|svg|jpg|webp)|download\/[\w.-]+\.apk)$/.test(pathname)) {
    res.writeHead(404)
    return res.end('Not found')
  }

  const file = path.join(ROOT, path.normalize(pathname).replace(/^(\.\.[\/\\])+/, ''))
  if (!file.startsWith(ROOT + path.sep)) { res.writeHead(403); return res.end('forbidden') }
  if (file.startsWith(FEEDBACK_DIR + path.sep) || file === FEEDBACK_DIR) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('404 没有这个文件')
  }

  fs.stat(file, async (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('404 没有这个文件')
    }

    const ext = path.extname(file).toLowerCase()
    const compressible = COMPRESSIBLE.has(ext)
    const gzip = compressible && acceptsGzip(req.headers['accept-encoding'])
    const version = fileVersion(st)
    let immutable = false
    let modified = st.mtimeMs
    let representation = version
    let body

    try {
      if (/^\/assets\/[^/]+\.(js|css)$/.test(pathname) && url.searchParams.has('v')) {
        representation = await assetVersionFor(pathname.slice(1), st)
        immutable = url.searchParams.get('v') === representation
      }
      if (ext === '.html') {
        const page = await renderHome(file, version, modified)
        body = page.body
        representation = page.representation
        modified = page.modified
      }

      const head = {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        'ETag': '"' + representation + (gzip ? '-gzip' : '') + '"',
        'Last-Modified': new Date(modified).toUTCString()
      }
      if (compressible) head.Vary = 'Accept-Encoding'
      if (gzip) head['Content-Encoding'] = 'gzip'
      if (ext === '.apk') head['Content-Disposition'] = 'attachment; filename="' + path.basename(file).replace(/[^\w.-]/g, '_') + '"'

      const etags = req.headers['if-none-match']
      const since = Date.parse(req.headers['if-modified-since'])
      if ((req.method === 'GET' || req.method === 'HEAD') && (etags
        ? etags.split(',').some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === head.ETag)
        : Math.floor(modified / 1000) * 1000 <= since)) {
        res.writeHead(304, head)
        return res.end()
      }

      if (gzip) {
        const cached = staticBodies.get(file)
        if (cached && cached.version === representation) {
          body = cached.body
        } else {
          body = await compressedAsset(file, representation, body)
        }
      }
      head['Content-Length'] = body ? body.length : st.size
      res.writeHead(200, head)
      if (req.method === 'HEAD') return res.end()
      if (body) return res.end(body)
      const stream = fs.createReadStream(file)
      stream.on('error', () => res.destroy())
      res.once('close', () => stream.destroy())
      stream.pipe(res)
    } catch (e) {
      if (res.headersSent) return res.destroy()
      res.writeHead(500); res.end('read error')
    }
  })
}

/* ---------------- 应用内更新 ---------------- */
/* 发新版只要改这一段：文件名、版本号、更新说明 */
const APP_RELEASE = {
  versionCode: 41,
  versionName: '4.4.4',
  file: 'download/GhostHub-4.4.4.apk',
  notes: [
    '精简密信发送成功页，支持复制完整取信说明并打开抖音',
    '1.7 至 2.0 可覆盖升级。1.6 及更早版本签名不同，卸载会清除本机数据，请先保留重要内容'
  ],
  minSupported: 0
}

function handleAppVersion(reqUrl, res) {
  let size = 0
  try { size = fs.statSync(path.join(ROOT, APP_RELEASE.file)).size } catch (e) {}

  sendJSON(res, 200, {
    ok: true,
    latest: {
      versionCode: APP_RELEASE.versionCode,
      versionName: APP_RELEASE.versionName,
      size: size,
      url: '/' + APP_RELEASE.file,
      notes: APP_RELEASE.notes
    },
    minSupported: APP_RELEASE.minSupported
  })
}

const AI_ENDPOINTS = new Map([
  ['ark', 'https://ark.cn-beijing.volces.com/api/v3/chat/completions'],
  ['xai', 'https://api.x.ai/v1/chat/completions'],
  ['qwen', 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions'],
  ['qwen-sg', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions'],
  ['deepseek', 'https://api.deepseek.com/chat/completions'],
  ['openai', 'https://api.openai.com/v1/chat/completions']
])

async function readLimited(response, maximum) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > maximum) throw new Error('Response too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function upstreamSignal(res, timeout) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  res.once('close', () => {
    clearTimeout(timer)
    controller.abort()
  })
  if (res.destroyed) controller.abort()
  return controller.signal
}

async function forwardAi(req, res) {
  if (req.method !== 'POST') return sendJSON(res, 405, { error: '需要 POST 请求' })
  try {
    const chunks = []
    let size = 0
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > 12 * 1024 * 1024) {
        req.resume()
        return sendJSON(res, 413, { error: '材料超过 12 MB' })
      }
      chunks.push(chunk)
    }
    let input
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {
      return sendJSON(res, 400, { error: '请求格式无效' })
    }
    const url = input && AI_ENDPOINTS.get(input.provider)
    if (!url || typeof input.key !== 'string' || !/^[!-~]{1,512}$/.test(input.key) ||
        typeof input.model !== 'string' || !/^[A-Za-z0-9_.:/-]{1,120}$/.test(input.model) ||
        !Array.isArray(input.messages) || input.messages.length !== 2) {
      return sendJSON(res, 400, { error: '请检查供应商、模型和 API Key' })
    }
    const body = { model: input.model, messages: input.messages, stream: false }
    if (input.provider === 'deepseek') body.thinking = { type: 'disabled' }
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: upstreamSignal(res, 38000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + input.key },
      body: JSON.stringify(body)
    })
    if (!response.ok) {
      if (response.body) await response.body.cancel()
      const status = [400, 401, 403, 404, 429].includes(response.status) ? response.status : 502
      return sendJSON(res, status, { error: '供应商请求失败' })
    }
    const data = JSON.parse((await readLimited(response, 4*1024*1024)).toString('utf8'))
    const content = data.choices?.[0]?.message?.content
    if (typeof content !== 'string') return sendJSON(res, 502, { error: '模型没有返回文本' })
    return sendJSON(res, 200, { content })
  } catch {
    if (!res.headersSent) sendJSON(res, 502, { error: '模型连接失败' })
  }
}

async function workshopConvert(req, res) {
  const ext = new URL(req.url, 'http://localhost').searchParams.get('ext')
  if (req.method !== 'POST' || !/^(pdf|docx?)$/.test(ext)) return sendJSON(res, 400, {ok:false})
  const reverse = ext === 'pdf'
  const service = reverse ? process.env.PDF2DOCX_URL : process.env.GOTENBERG_URL
  if (!service) return sendJSON(res, 503, {ok:false})
  try {
    const chunks = []
    let bytes = 0
    for await (const chunk of req.iterator({destroyOnReturn:false})) {
      bytes += chunk.length
      if (bytes > 48 * 1024 * 1024) {
        req.resume()
        return sendJSON(res, 413, {ok:false})
      }
      chunks.push(chunk)
    }
    const body = new FormData()
    body.append('files', new Blob(chunks), 'input.' + ext)
    const path = reverse ? '/convert' : '/forms/libreoffice/convert'
    const response = await fetch(new URL(path, service), {
      method:'POST', body, redirect:'error', signal:upstreamSignal(res, 90000)
    })
    if (!response.ok) {
      if (response.body) await response.body.cancel()
      throw new Error('Conversion failed')
    }
    const output = await readLimited(response, 64*1024*1024)
    const magic = reverse ? 'PK' : '%PDF-'
    if (!output.subarray(0, magic.length).equals(Buffer.from(magic))) throw new Error('Invalid output')
    res.writeHead(200, {'Cache-Control':'no-store', 'Content-Type':reverse ?
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document' : 'application/pdf'})
    res.end(output)
  } catch (error) {
    sendJSON(res, 502, {ok:false})
  }
}

// Keep heavy jobs from exhausting the memory needed for page loads.
const pools = new Map([
  ['/api/workshop', {active:0, max:2}],
  ['/api/ai/chat', {active:0, max:6}],
  ['/api/link', {active:0, max:16}]
])
const server = http.createServer({headersTimeout:30000, requestTimeout:120000}, (req, res) => {
  const route = (req.url || '/').split('?')[0]
  const pool = pools.get(route)
  if (pool && req.method !== 'OPTIONS') {
    if (pool.active >= pool.max) {
      req.resume()
      res.setHeader('Retry-After','3')
      return sendJSON(res, 429, {ok:false,error:'服务繁忙，请稍后重试'})
    }
    pool.active++
    res.once('close', () => { pool.active-- })
  }
  req.on('error', () => res.destroy())
  res.on('error', () => res.destroy())
  dispatch(req,res).catch(() => {
    if (res.headersSent || res.destroyed) return res.destroy()
    sendJSON(res, 500, {ok:false,error:'处理失败，请稍后重试'})
  })
})

// 密信：密文写入后追加固定到期时间，读取和迁移均不续期。
const letters = path.join(FEEDBACK_DIR, 'letters')
const letterTTL = 72 * 3600000
const letterRates = new Map()
async function readLetter(file) {
  const [box, stamp] = (await fs.promises.readFile(file,'ascii')).split('\n')
  return {box, expiresAt:Number(stamp) || 0}
}
let sweeping = false
async function sweepLetters() {
  if (sweeping) return
  sweeping = true
  try {
    for (const name of await fs.promises.readdir(letters)) {
      if (!/^[a-f0-9]{32}\.(?:box|single|used)$/.test(name)) continue
      const file = path.join(letters, name)
      try {
        const {expiresAt} = await readLetter(file)
        if (expiresAt ? expiresAt <= Date.now() : (await fs.promises.stat(file)).mtimeMs < Date.now()-60000)
          await fs.promises.unlink(file)
      } catch { /* retry next sweep */ }
    }
  } catch { /* directory created on first send */ }
  finally { sweeping = false }
}
sweepLetters()
setInterval(sweepLetters, 60000).unref()
setInterval(() => letterRates.clear(), 60000).unref()

async function letterRequest(req, res, route) {
  res.setHeader('Cache-Control','no-store')
  const fail = status => sendJSON(res,status,{ok:false})
  const send = route === '/api/letters/send'
  if (!send && route !== '/api/letters/read') return fail(404)
  if (req.method !== 'POST') return fail(405)
  const bucket = route + ':' + req.socket.remoteAddress
  const count = letterRates.get(bucket) || 0
  if (count >= (send ? 15 : 60) || (!count && letterRates.size >= 5000)) {
    req.resume()
    return fail(429)
  }
  letterRates.set(bucket,count+1)
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return fail(415)
  let raw = ''
  req.setEncoding('latin1')
  for await (const chunk of req.iterator({destroyOnReturn:false})) {
    if (raw.length + chunk.length > 23000) { req.resume(); return fail(413) }
    raw += chunk
  }
  let data
  try { data = JSON.parse(raw) } catch { return fail(400) }
  if (!data || typeof data.id !== 'string' || !/^[a-f0-9]{32}$/.test(data.id)) return fail(400)
  const once = data.once === true
  const file = path.join(letters, data.id + (once ? '.single' : '.box'))
  const used = path.join(letters, data.id + '.used')
  const io = fs.promises
  try {
    if (send) {
      const box = data.box
      if (typeof box !== 'string' || box.length < 40 || box.length > 21884 ||
          Buffer.from(box,'base64').toString('base64') !== box ||
          Buffer.from(box,'base64').length > 16384 + 28) return fail(400)
      await io.mkdir(letters,{recursive:true,mode:0o700})
      const expiresAt = Date.now() + letterTTL
      const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp'
      try {
        await io.writeFile(temp,box+'\n'+expiresAt,{flag:'wx',mode:0o600})
        if (once && fs.existsSync(used)) return fail(410)
        await io.link(temp,file)
        if (once && fs.existsSync(used)) {
          await io.unlink(file).catch(() => {})
          return fail(410)
        }
      } catch (err) {
        if (err.code !== 'EEXIST') throw err
        const saved = await readLetter(file)
        if (saved.box !== box) return fail(409)
        if (saved.expiresAt <= Date.now()) return fail(404)
        return sendJSON(res,200,{ok:true,expiresAt:saved.expiresAt})
      } finally {
        await io.unlink(temp).catch(() => {})
      }
      return sendJSON(res,200,{ok:true,expiresAt})
    }
    const {box,expiresAt} = await readLetter(file)
    if (!expiresAt) return fail(404)
    if (Date.now() >= expiresAt) {
      await io.unlink(file).catch(() => {})
      return fail(404)
    }
    if (once) {
      // Exclusive marker prevents concurrent delivery and revival on send retry.
      try {
        await io.writeFile(used,'\n'+expiresAt,{flag:'wx',mode:0o600})
      } catch (err) {
        if (err.code === 'EEXIST') return fail(410)
        throw err
      }
      await io.unlink(file)
      if (Date.now() >= expiresAt) return fail(404)
    }
    return sendJSON(res,200,{ok:true,expiresAt,box})
  } catch (err) {
    return fail(err.code === 'ENOENT' ? 404 : err.code === 'EEXIST' ? 409 : 503)
  }
}

async function dispatch(req,res) {
  const u = req.url || '/'
  if (u.startsWith('/api/letters/')) return letterRequest(req,res,u.split('?')[0])

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    })
    return res.end()
  }

  if (u.split('?')[0] === '/api/ai/chat') return forwardAi(req, res)
  if (u.indexOf('/api/app-version') === 0) return handleAppVersion(u, res)
  if (u.indexOf('/api/feedback') === 0) return handleFeedback(req, res)
  if (u.split('?')[0] === '/api/link') return handleLink(u, res)
  if (u.split('?')[0] === '/api/workshop/status') {
    return sendJSON(res, 200, {office:!!process.env.GOTENBERG_URL, pdf:!!process.env.PDF2DOCX_URL})
  }
  if (u.split('?')[0] === '/api/workshop') return workshopConvert(req, res)
  if (u.indexOf('/api/health') === 0) return sendJSON(res, 200, { ok: true, ts: Date.now() })
  // 网关对静态扩展名的请求可能不转发查询串，所以动态清单走 /api/ 前缀
  if (u.indexOf('/api/manifest') === 0) return serveManifest(u, res)
  if (u.indexOf('/manifest.json') === 0) return serveManifest(u, res)

  serveStatic(req, res)
}

server.listen(PORT, process.env.GHOSTHUB_BIND || '0.0.0.0', () => {
  console.log('GhostHub on ' + PORT)
})
