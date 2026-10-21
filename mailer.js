/* 极简 SMTP 客户端：只用 tls，不引任何依赖。
   够用来做一件事——把一条留言发到一个邮箱（QQ 邮箱 465 隐式 TLS / AUTH LOGIN）。*/
const tls = require('tls')
const net = require('net')

function b64(s) { return Buffer.from(String(s), 'utf8').toString('base64') }

function rfcDate(d) {
  const x = d || new Date()
  return x.toUTCString()
}

/* 长行按 76 列折开，Base64 正文必须这么写 */
function chunk76(s) {
  const out = []
  for (let i = 0; i < s.length; i += 76) out.push(s.slice(i, i + 76))
  return out.join('\r\n')
}

function buildMessage(from, to, subject, text) {
  const body = chunk76(b64(text))
  return [
    'From: =?UTF-8?B?' + b64('鬼邮局') + '?= <' + from + '>',
    'To: <' + to + '>',
    'Subject: =?UTF-8?B?' + b64(subject) + '?=',
    'Date: ' + rfcDate(),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body
  ].join('\r\n')
}

/**
 * cfg: { host, port, user, pass, to }
 * mail: { subject, text }
 * 返回 Promise<true>，失败抛错。
 */
function sendMail(cfg, mail, timeoutMs) {
  return new Promise((resolve, reject) => {
    const host = cfg.host || 'smtp.qq.com'
    const port = Number(cfg.port) || 465
    const limit = timeoutMs || 10000

    let settled = false
    let buf = ''
    let step = 'greet'
    const timer = setTimeout(() => fail(new Error('SMTP 超时（' + Math.round(limit / 1000) + 's）')), limit)

    // plain 只在本地测试的假 SMTP 上用，线上永远走 TLS
    const sock = cfg.plain
      ? net.connect({ host, port }, () => {})
      : tls.connect({ host, port, servername: host }, () => {})

    function cleanup() {
      clearTimeout(timer)
      try { sock.destroy() } catch (e) {}
    }
    function fail(e) {
      if (settled) return
      settled = true
      cleanup()
      reject(e instanceof Error ? e : new Error(String(e)))
    }
    function done() {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { sock.end('QUIT\r\n') } catch (e) {}
      setTimeout(() => { try { sock.destroy() } catch (e) {} }, 200)
      resolve(true)
    }
    function send(line) {
      try { sock.write(line + '\r\n') } catch (e) { fail(e) }
    }

    // 服务器回一行结束（第三位是空格）才继续；带 - 的是多行响应
    function onReply(code, text) {
      if (step === 'greet') {
        if (code !== 220) return fail(new Error('SMTP 拒绝连接：' + code + ' ' + text))
        step = 'ehlo'
        return send('EHLO guiji')
      }
      if (step === 'ehlo') {
        if (code !== 250) return fail(new Error('EHLO 失败：' + code + ' ' + text))
        step = 'auth-user'
        return send('AUTH LOGIN')
      }
      if (step === 'auth-user') {
        if (code !== 334) return fail(new Error('服务器不收 AUTH LOGIN：' + code + ' ' + text))
        step = 'auth-pass'
        return send(b64(cfg.user))
      }
      if (step === 'auth-pass') {
        if (code !== 334) return fail(new Error('用户名未被接受：' + code + ' ' + text))
        step = 'auth-ok'
        return send(b64(cfg.pass))
      }
      if (step === 'auth-ok') {
        if (code !== 235) return fail(new Error('授权码不对：' + code + ' ' + text))
        step = 'from'
        return send('MAIL FROM:<' + cfg.user + '>')
      }
      if (step === 'from') {
        if (code !== 250) return fail(new Error('MAIL FROM 被拒：' + code + ' ' + text))
        step = 'rcpt'
        return send('RCPT TO:<' + cfg.to + '>')
      }
      if (step === 'rcpt') {
        if (code !== 250 && code !== 251) return fail(new Error('收件人被拒：' + code + ' ' + text))
        step = 'data'
        return send('DATA')
      }
      if (step === 'data') {
        if (code !== 354) return fail(new Error('DATA 被拒：' + code + ' ' + text))
        step = 'body'
        const msg = buildMessage(cfg.user, cfg.to, mail.subject, mail.text)
        return send(msg + '\r\n.')
      }
      if (step === 'body') {
        if (code !== 250) return fail(new Error('邮件正文被拒：' + code + ' ' + text))
        return done()
      }
    }

    sock.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      let i
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i)
        buf = buf.slice(i + 2)
        if (line.length < 3) continue
        const code = parseInt(line.slice(0, 3), 10)
        if (!/^\d{3}[ ]/.test(line)) continue   // 多行中间行，继续等
        onReply(code, line.slice(4))
      }
    })
    sock.on('error', (e) => fail(new Error('连不上 ' + host + ':' + port + ' — ' + e.message)))
    sock.on('close', () => { if (!settled) fail(new Error('SMTP 连接被关闭')) })
  })
}

module.exports = { sendMail, buildMessage }
