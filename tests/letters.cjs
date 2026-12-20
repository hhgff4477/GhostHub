// Run with Playwright on NODE_PATH. All records are isolated in a temporary server.
const {chromium} = require('playwright')
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {spawn} = require('node:child_process')
const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(),'gh-letter-'))
const port = 38000 + Math.floor(Math.random()*10000)
const base = 'http://127.0.0.1:'+port
let server, browser, logs = ''
async function main() {
  for (const file of ['server.js','mailer.js','index.html','sw.js','manifest.json','assets'])
    fs.cpSync(path.join(__dirname,'..',file),path.join(root,file),{recursive:true})
  server = spawn(process.execPath,['server.js'],{cwd:root,env:{...process.env,PORT:String(port),GHOSTHUB_BIND:'127.0.0.1'}})
  server.stdout.on('data',x=>logs+=x)
  server.stderr.on('data',x=>logs+=x)
  browser = await chromium.launch({channel:process.env.PW_CHANNEL || 'msedge'})
  const traffic = [], replies = [], pages = []
  for (const width of [360,320]) {
    const ctx = await browser.newContext({viewport:{width,height:720},permissions:['clipboard-read','clipboard-write']})
    const page = await ctx.newPage()
    page.setDefaultTimeout(5000)
    pages.push(page)
    ctx.on('request',r=>traffic.push([r.url(),r.headers(),r.postData()]))
    page.on('console',m=>logs+=m.text())
    page.on('response',r=>{if(r.url().includes('/api/letters/')) replies.push(r)})
    await page.goto(base+'/?sharecode=demo',{waitUntil:'domcontentloaded'})
    await page.click('#letter-open')
    assert(await page.locator('#letters').evaluate(e=>e.scrollWidth<=e.clientWidth))
  }
  const [a,b] = pages
  const preview = await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:360,height:720}})
  await preview.addInitScript(()=>Object.defineProperty(window.crypto,'subtle',{value:undefined}))
  await preview.goto(base,{waitUntil:'domcontentloaded'})
  await preview.tap('#letter-open')
  await preview.tap('#lt-message')
  await preview.keyboard.insertText('中文试写🌙')
  assert.equal(await preview.inputValue('#lt-message'),'中文试写🌙')
  assert(await preview.isDisabled('#lt-send'))
  await preview.tap('#lt-read')
  assert(await preview.isDisabled('#lt-fetch'))
  await preview.tap('#lt-write')
  assert.equal(await preview.inputValue('#lt-message'),'中文试写🌙')
  await preview.close()
  const msg = ' 密信测试 🐼\n<script>alert(1)</script>\n尾行  '
  await a.fill('#lt-message',msg)
  await a.context().setOffline(true)
  await a.click('#lt-send')
  await a.waitForFunction(()=>document.querySelector('#lt-status').textContent.includes('已保留'))
  assert((await a.inputValue('#lt-message'))===msg)
  await a.context().setOffline(false)
  let accepted, acceptedBody
  const sendRoute = '**/api/letters/send*'
  await a.route(sendRoute, async route => {
    const response = await route.fetch()
    accepted = await response.json()
    acceptedBody = route.request().postData()
    await route.abort()
  })
  await a.click('#lt-send')
  await a.waitForFunction(()=>!document.querySelector('#lt-send').disabled)
  assert(accepted.ok)
  assert.equal(await a.inputValue('#lt-message'),msg)
  await a.unroute(sendRoute)
  await a.click('#lt-send')
  await a.waitForSelector('#lt-code')
  // Mock only clipboard write so tests never replace the desktop clipboard.
  await a.evaluate(()=>Object.defineProperty(navigator.clipboard,'writeText',{value:async s=>{window.copied=s}}))
  await a.click('#lt-copy')
  const code = await a.evaluate(()=>window.copied)
  assert(/^GH1-[a-f0-9]{32}-[a-f0-9]{64}$/.test(code))
  const [,id,key] = code.split('-')
  const file = path.join(root,'data','letters',id+'.box')
  const stored = fs.readFileSync(file,'utf8')
  const sent = await replies.at(-1).json()
  assert.equal(sent.expiresAt,accepted.expiresAt)
  assert.equal(traffic.filter(([url])=>url.includes('/api/letters/send')).at(-1)[2],acceptedBody)
  await a.evaluate(()=>Object.defineProperty(navigator,'share',{value:async data=>{window.shared=data.text}}))
  await a.click('#lt-share')
  const shared = await a.evaluate(()=>window.shared)
  assert(shared.includes(code))
  await a.evaluate(()=>{window.GuijiApp={shareLetter(text){window.androidShared=text;return true}}})
  await a.click('#lt-share')
  assert.equal(await a.evaluate(()=>window.androidShared),shared)
  await a.evaluate(()=>{
    window.androidShared = window.copied = ''
    window.GuijiApp.openPersonalApp=pkg=>{window.launched=pkg;window.copiedAtLaunch=window.copied;return true}
  })
  await a.click('#lt-douyin')
  assert(await a.evaluate(()=>window.copiedAtLaunch===window.shared))
  assert.equal(await a.evaluate(()=>window.launched),'com.ss.android.ugc.aweme')
  assert(!(await a.isVisible('#lt-dy-copy')))
  assert((await a.textContent('#lt-sent-expiry')).includes('有效至'))
  assert(!shared.includes(msg))
  assert(await a.evaluate(()=>!window.androidShared))
  await a.evaluate(()=>{window.GuijiApp.openPersonalApp=()=>false})
  await a.click('#lt-douyin')
  await a.waitForSelector('#lt-dy-copy')
  await a.evaluate(()=>{window.GuijiApp.shareLetter=()=>false;window.copied=''})
  await a.click('#lt-share')
  await a.waitForFunction(()=>document.querySelector('#lt-status').textContent.includes('已复制取信说明'))
  assert.equal(await a.evaluate(()=>window.copied),shared)
  assert(Math.abs(sent.expiresAt-Date.now()-72*3600000)<5000)
  await b.click('#lt-read')
  await b.evaluate(text=>Object.defineProperty(navigator.clipboard,'readText',{value:async()=>text}),shared)
  await b.click('#lt-paste')
  await b.waitForFunction(()=>document.querySelector('#lt-token').value.includes('GH1-'))
  await b.click('#lt-fetch')
  await b.waitForSelector('#lt-text')
  assert.equal(await b.textContent('#lt-text'),msg)
  await b.evaluate(text=>{
    navigator.clipboard.readText=()=>Promise.reject(new Error('Web clipboard unavailable'))
    window.GuijiApp={version(){return '4.3'},readClipboard(){return text}}
  },shared)
  await b.fill('#lt-token','')
  await b.click('#lt-paste')
  await b.waitForFunction(()=>document.querySelector('#lt-token').value.includes('GH1-'))
  await b.click('#lt-fetch')
  await b.waitForSelector('#lt-text')
  assert.equal(await b.textContent('#lt-text'),msg)
  async function retrieve(s) {
    await b.fill('#lt-token',s)
    await b.click('#lt-fetch')
    await b.waitForFunction(()=>!document.querySelector('#lt-fetch').disabled)
  }
  await retrieve('1234')
  assert((await b.textContent('#lt-status')).includes('格式'))
  await retrieve(code.slice(0,-1)+(code.endsWith('0')?'1':'0'))
  assert((await b.textContent('#lt-status')).includes('错误'))
  fs.utimesSync(file,new Date(0),new Date(0))
  for (let i=0;i<2;i++) {
    await retrieve(code)
    assert((await b.textContent('#lt-text'))===msg)
    assert.equal(await b.locator('#lt-text *').count(),0)
    assert.equal((await replies.at(-1).json()).expiresAt,sent.expiresAt)
  }
  fs.writeFileSync(file,stored.split('\n')[0]+'\n'+(Date.now()-1))
  await retrieve(code)
  assert((await b.textContent('#lt-status')).includes('过期'))
  assert(!fs.existsSync(file))
  assert.equal(await b.textContent('#lt-text'),'')
  for (const r of replies) assert.equal(r.headers()['cache-control'],'no-store')
  for (const p of pages) {
    logs += await p.evaluate(()=>JSON.stringify([localStorage,sessionStorage]))
    assert(await p.evaluate(async()=> {
      for(const k of await caches.keys()) if((await (await caches.open(k)).keys()).some(r=>r.url.includes('/api/letters/'))) return false
      return true
    }))
  }
  const audit = JSON.stringify(traffic)+stored+logs
  for (const secret of [key,code,'密信测试',encodeURIComponent('密信测试'),Buffer.from(key,'hex').toString('base64')]) assert(!audit.includes(secret))
  const post = body=>fetch(base+'/api/letters/send',{method:'POST',headers:{'Content-Type':'application/json'},body})
  assert.equal((await post('x'.repeat(24000))).status,413)
  let status
  for(let i=0;i<16;i++) status=(await post('{}')).status
  assert.equal(status,429)
  console.log('PASS two contexts, offline, copy handler, text, wrong code, expiry, deletion, cache, privacy, limits')
}
main().catch(e=>{console.error(e.stack);process.exitCode=1}).finally(async()=>{
  if(browser) await browser.close()
  if(server && server.exitCode===null) {server.kill(); await require('node:events').once(server,'exit')}
  fs.rmSync(root,{recursive:true,force:true})
})
