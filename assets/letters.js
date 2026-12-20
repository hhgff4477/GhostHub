window.initLetters = function (withSharecode, readClipboardText, copyText) {
  'use strict';
  var open = document.getElementById('letter-open');
  var panel = document.createElement('dialog');
  panel.id = 'letters';
  panel.setAttribute('aria-label','密信');
  panel.innerHTML =
    '<header><strong>密信</strong><button id="lt-close" aria-label="关闭密信">✕</button></header>'+
    '<nav><button id="lt-write">写信</button><button id="lt-read">取信</button></nav>'+
    '<div class="signal" aria-hidden="true">· — ·　 — —　 · · ·　 — · —</div><div id="lt-compose"><label>信件内容<textarea id="lt-message" rows="6" placeholder="写下想说的话…" maxlength="16384"></textarea></label>'+
    '<small>仅文字 · 最多 16 KB · 发送后 72 小时有效</small><label class="once"><input type="checkbox" id="lt-once">只能读一次</label><small id="lt-warning" hidden>首次取信时服务器即删除密文。断网可能导致丢失，无法阻止对方截图或复制。</small><button class="primary" id="lt-send">加密发送</button></div>'+
    '<div id="lt-sent" hidden><label for="lt-code">已发送 · 取信码</label><small id="lt-sent-expiry"></small><textarea id="lt-code" rows="3" readonly></textarea>'+
    '<button class="primary" id="lt-copy">复制取信码</button><div class="lt-actions"><button id="lt-share">分享</button><button id="lt-douyin">复制并打开抖音</button><button id="lt-new">再写一封</button></div>'+
    '<div id="lt-dy-help" hidden><button id="lt-dy-copy">复制完整说明</button></div></div>'+
    '<div id="lt-inbox" hidden><label>取信码<textarea rows="3" id="lt-token" placeholder="粘贴取信码或分享消息" maxlength="4096"></textarea></label>'+
    '<button id="lt-paste">粘贴</button>'+
    '<button class="primary" id="lt-fetch">解密取信</button><pre id="lt-text" hidden></pre></div>'+
    '<small id="lt-expiry"></small><div role="status" id="lt-status"></div>'+
    '<footer>取信码仅发给你信任的人</footer>';
  document.body.appendChild(panel);
  function el(id) { return panel.querySelector('#lt-' + id); }
  ['message','code','token'].forEach(function (id) {
    el(id).spellcheck = false;
    el(id).setAttribute('autocomplete','off');
    el(id).setAttribute('autocorrect','off');
  });
  var generation = 0, sentUntil = '', busy = false, available = false;
  var pending = null, exported = false;
  function note(s) { el('status').textContent = s; }
  function lock(value) {
    busy = value; el("once").disabled = value;
    el('write').disabled = el('read').disabled = value;
    el('send').disabled = el('fetch').disabled = el('paste').disabled = value || !available;
    el('message').readOnly = value;
    el('token').readOnly = value || !available;
  }
  function clearResult() {
    el('text').hidden = true;
    el('text').textContent = el('expiry').textContent = '';
    note('');
  }
  function page(read) {
    panel.classList.toggle("reading",read);
    clearResult();
    el('write').setAttribute('aria-pressed',String(!read));
    el('read').setAttribute('aria-pressed',String(read));
    el('inbox').hidden = !read;
    el('compose').hidden = read || !!sentUntil;
    el('sent').hidden = read || !sentUntil;
    el('sent-expiry').textContent = sentUntil;
    if (!available) note(read ? '此环境无法安全取信，请在 HTTPS 站点输入取信码。' :
      '仅可试写，关闭后清空。请勿输入敏感内容，安全收发需要 HTTPS。');
  }
  function reset() {
    generation++;
    el("once").checked = false; el("warning").hidden = true;
    el('dy-help').hidden = true;
    pending = null;
    exported = false;
    el('send').textContent = '加密发送';
    lock(false);
    sentUntil = el('message').value = el('token').value = el('code').value = '';
    page(false);
  }
  el('once').onchange = function () { el('warning').hidden = !this.checked; };
  function switchMode(read) {
    if (el('inbox').hidden !== read || busy) return;
    page(read);
    if (window.ghostPulse) window.ghostPulse(read ? [18,65,48,65,18] : [48,65,18,65,48]);
  }
  open.hidden = false;
  open.onclick = function () {
    if (!panel.showModal) return window.alert('请升级浏览器后使用密信');
    available = !!(window.crypto && crypto.subtle && window.TextEncoder && window.TextDecoder);
    reset();
    panel.showModal();
  };
  panel.addEventListener('close',reset);
  window.addEventListener('pagehide',function () { if (panel.open) { panel.close(); reset(); } });
  function canLeave() {
    if (busy) { note('操作进行中，请稍候'); return false; }
    return !sentUntil || exported || window.confirm('取信码还没复制或分享。离开后无法找回，仍要离开吗？');
  }
  panel.addEventListener('cancel',function (e) { if (!canLeave()) e.preventDefault(); });
  el('close').onclick = function () { if (canLeave()) panel.close(); };
  el('write').onclick = function () { switchMode(false); };
  el('read').onclick = function () { switchMode(true); };
  el('new').onclick = function () { if (canLeave()) reset(); };
  el('token').oninput = clearResult;
  function exportText(text, message) {
    var ticket = generation;
    return copyText(text).then(function (ok) {
      if (ticket !== generation) return;
      if (ok) { exported = true; return note(message); }
      el('code').select();
      note('请长按取信码复制');
    });
  }
  el('copy').onclick = function () { return exportText(el('code').value,'已复制'); };
  function shareText() {
    var beta = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(location.hostname) && location.port === '4312';
    var entry = beta ? '打开同一 Wi-Fi 下的 GhostHub Beta' : '打开 GhostHub '+location.origin+withSharecode('/');
    return entry+' → 密信 → 取信\n'+el('code').value+'\n'+sentUntil;
  }
  el('dy-copy').onclick = function () {
    return exportText(shareText(),'已复制完整说明，请粘贴到抖音好友私信');
  };
  el('douyin').onclick = function () {
    el('dy-help').hidden = true;
    note('');
    var ticket = generation;
    var button = el('douyin');
    button.disabled = true;
    return copyText(shareText()).then(function (ok) {
      button.disabled = false;
      if (ticket !== generation || el('sent').hidden) return;
      if (!ok) {
        el('code').select();
        return note('复制失败，请长按复制取信码后再打开抖音');
      }
      exported = true;
      var bridge = window.GuijiApp;
      var opened = false;
      try {
        opened = bridge && bridge.openPersonalApp && bridge.openPersonalApp('com.ss.android.ugc.aweme');
      } catch (_) {}
      if (opened) return;
      el('dy-help').hidden = false;
      note('已复制，请打开抖音私信粘贴');
    });
  };
  el('share').onclick = function () {
    el('dy-help').hidden = true;

    var ticket = generation;
    var text = shareText();
    function fallback() {
      if (ticket !== generation) return;
      return exportText(text,'已复制取信说明，可粘贴到聊天');
    }
    if (window.GuijiApp && typeof window.GuijiApp.shareLetter === 'function') {
      try {
        if (window.GuijiApp.shareLetter(text)) {
          exported = true;
          return note('已打开分享面板');
        }
      } catch (_) {}
      return fallback();
    }
    if (!navigator.share) return fallback();
    return navigator.share({text:text}).then(function () {
      if (ticket === generation) { exported = true; note('已分享'); }
    },function (err) { if (err.name !== 'AbortError') return fallback(); });
  };
  el('paste').onclick = function () {
    var ticket = generation;
    readClipboardText().then(function (text) {
      if (ticket !== generation || busy || el('inbox').hidden) return;
      clearResult();
      if (!text) { el('token').focus(); return note('无法读取剪贴板，请长按输入框粘贴'); }
      el('token').value = text.trim().slice(0,4096);
    });
  };
  function hex(bytes) {
    return Array.prototype.map.call(bytes,function (b) { return ('0'+b.toString(16)).slice(-2); }).join('');
  }
  function singleId(salt,key) {
    return crypto.subtle.digest('SHA-256',new TextEncoder().encode('GH2-'+salt+'-'+hex(key))).then(function (hash) {
      return hex(new Uint8Array(hash).slice(0,16));
    });
  }
  function cipher(id, key, iv, input, action) {
    return crypto.subtle.importKey('raw',key,'AES-GCM',false,[action]).then(function (k) {
      return crypto.subtle[action]({name:'AES-GCM',iv:iv,additionalData:new TextEncoder().encode(id)},k,input);
    });
  }
  function post(action, data) {
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); },15000);
    return fetch(withSharecode('/api/letters/'+action),{
      method:'POST', cache:'no-store', redirect:'error', referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),signal:controller.signal
    }).then(function (r) {
      if (!r.ok) throw r.status;
      return r.json();
    }).then(function (result) {
      clearTimeout(timer);
      if (!result.ok || !result.expiresAt) throw 500;
      return result;
    },function (err) { clearTimeout(timer); throw err; });
  }
  function run(send, task) {
    if (busy) return;
    var ticket = generation;
    clearResult();
    lock(true);
    note(send ? '正在加密发送…' : '正在取信…');
    Promise.resolve().then(task).then(function (done) {
      if (ticket !== generation) return;
      lock(false);
      note('');
      done();
    }).catch(function (err) {
      if (ticket !== generation) return;
      lock(false);
      if (send && (err === 404 || err === 409)) pending = null;
      if (send) el('send').textContent = '重试发送';
      note(err === 429 ? '操作频繁，请稍后重试' : err === 410 || (err === 404 && !send) ? '密信已取走、不存在或已过期' :
        err && err.name === 'OperationError' ? '取信码错误或密信已损坏' :
        send ? '发送未确认，内容已保留，请检查网络后重试' : '取信失败，请检查网络后重试');
    });
  }
  function expiry(r) { return '有效至 '+new Date(r.expiresAt).toLocaleString(); }
  el('send').onclick = function () {
    if (busy || !available) return;
    var once = el('once').checked;
    var draft = el('message').value;
    var bytes = new TextEncoder().encode(draft);
    if (!bytes.length || bytes.length > 16384) return note('请输入 1 至 16384 字节的文字');
    var ticket = generation;
    run(true,function () {
      if (pending && pending.draft === draft && !!pending.body.once === once) return sendPending(pending);
      var id = hex(crypto.getRandomValues(new Uint8Array(16)));
      var key = crypto.getRandomValues(new Uint8Array(32));
      var iv = crypto.getRandomValues(new Uint8Array(12));
      var recordId;
      return (once ? singleId(id,key) : Promise.resolve(id)).then(function (record) {
        recordId = record;
        return cipher(record,key,iv,bytes,'encrypt');
      }).then(function (encrypted) {
        var box = new Uint8Array(12 + encrypted.byteLength);
        box.set(iv);
        box.set(new Uint8Array(encrypted),12);
        if (ticket !== generation) throw new Error('closed');
        pending = {draft:draft,code:(once?'GH2-':'GH1-')+id+'-'+hex(key),body:{id:id,box:btoa(String.fromCharCode.apply(null,box))}};
        if (once) { pending.body.id = recordId; pending.body.once = true; }
        return sendPending(pending);
      });
    });
  };
  function sendPending(letter) {
      return post('send',letter.body).then(function (r) {
        return function () {
          el('message').value = '';
          el('code').value = letter.code;
          pending = null;
          el('send').textContent = '加密发送';
          sentUntil = (letter.body.once ? '仅可取一次 · ' : '') + expiry(r);
          page(false);
        };
      });
  }
  el('fetch').onclick = function () {
    if (!el('text').hidden && !el('token').value) return;
    if (busy || !available) return;
    clearResult();
    var matches = el('token').value.match(/\bGH[12]-[a-f0-9]{32}-[a-f0-9]{64}\b/gi);
    if (!matches || matches.length !== 1) return note('取信码格式不正确，请粘贴一条完整取信码');
    var match = matches[0].split('-');
    run(false,function () {
      var id = match[1].toLowerCase();
      var key = new Uint8Array(match[2].match(/../g).map(function (s) { return parseInt(s,16); }));
      var once = match[0].toUpperCase() === 'GH2';
      return (once ? singleId(id,key) : Promise.resolve(id)).then(function (record) {
        id = record;
        return post('read',once ? {id:id,once:true} : {id:id});
      }).then(function (r) {
        var box = Uint8Array.from(atob(r.box),function (c) { return c.charCodeAt(0); });
        return cipher(id,key,box.slice(0,12),box.slice(12),'decrypt').then(function (plain) {
          return function () {
            el('text').textContent = new TextDecoder('utf-8',{ignoreBOM:true}).decode(plain);
            el('text').hidden = false;
            el('expiry').textContent = once ? '服务器密文已销毁 · 离开后无法再次查看' : expiry(r);
            if (once) el('token').value = '';
          };
        });
      });
    });
  };
};
