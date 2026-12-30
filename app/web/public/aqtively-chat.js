/* Aqtively CRM website chat widget. Embed with:
 * <script src="https://crm.aqtively.com/aqtively-chat.js" async></script>
 * Saves each chat as a conversation and a lead in the CRM. No dependencies.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script) {
    var all = document.getElementsByTagName('script');
    for (var i = 0; i < all.length; i++) {
      if (all[i].src && all[i].src.indexOf('aqtively-chat.js') !== -1) { script = all[i]; break; }
    }
  }
  if (!script || !script.src) return;
  var BASE = new URL(script.src).origin;
  var STORE_KEY = 'aqtively_chat_v1';
  var LANG = (navigator.language || 'en').toLowerCase().indexOf('es') === 0 ? 'es' : 'en';
  var T = LANG === 'es'
    ? {
        bubble: 'Chat', title: 'Chatee con nosotros', sub: 'Le respondemos pronto.',
        close: 'Cerrar', name: 'Nombre', email: 'Correo electrónico', phone: 'Teléfono (opcional)',
        message: '¿En qué podemos ayudarle?', send: 'Enviar', sending: 'Enviando…',
        needName: 'Escriba su nombre.', needContact: 'Escriba su correo o su teléfono.',
        needMsg: 'Escriba un mensaje.', err: 'No se pudo enviar. Intente otra vez.',
        you: 'Usted', agent: 'Equipo', placeholder: 'Escriba un mensaje…',
      }
    : {
        bubble: 'Chat', title: 'Chat with us', sub: 'We reply as soon as we can.',
        close: 'Close', name: 'Name', email: 'Email', phone: 'Phone (optional)',
        message: 'How can we help?', send: 'Send', sending: 'Sending…',
        needName: 'Enter your name.', needContact: 'Enter your email or your phone.',
        needMsg: 'Enter a message.', err: 'Could not send. Please try again.',
        you: 'You', agent: 'Team', placeholder: 'Write a message…',
      };

  var state = { open: false, token: null, messages: [], lastAt: null, config: null, busy: false, timer: null, error: '' };
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (saved && typeof saved.token === 'string') state.token = saved.token;
  } catch (e) { /* ignore */ }

  function saveToken(token) {
    state.token = token;
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ token: token })); } catch (e) { /* ignore */ }
    state.lastAt = null;
    state.messages = [];
  }
  function clearToken() {
    state.token = null; state.messages = []; state.lastAt = null;
    try { localStorage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
  }

  var css = ''
    + '#aqc-root{position:fixed;right:18px;bottom:18px;z-index:2147483000;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.4}'
    + '#aqc-bubble{border:0;border-radius:999px;padding:12px 18px;color:#fff;font-weight:700;font-size:14px;cursor:pointer;box-shadow:0 10px 28px rgba(0,0,0,.28);display:flex;align-items:center;gap:8px}'
    + '#aqc-panel{display:none;position:absolute;right:0;bottom:0;width:340px;max-width:calc(100vw - 24px);height:480px;max-height:calc(100vh - 40px);background:#fff;color:#16223b;border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,.35);overflow:hidden;flex-direction:column}'
    + '#aqc-root.aqc-open #aqc-panel{display:flex}'
    + '#aqc-root.aqc-open #aqc-bubble{display:none}'
    + '#aqc-head{display:flex;align-items:center;gap:8px;padding:12px 14px;color:#fff}'
    + '#aqc-head b{font-size:14px;display:block}#aqc-head small{display:block;font-size:11px;opacity:.85}'
    + '#aqc-x{margin-left:auto;border:0;background:rgba(255,255,255,.18);color:#fff;width:28px;height:28px;border-radius:8px;cursor:pointer;font-size:14px;line-height:1}'
    + '#aqc-body{flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f5f7fb}'
    + '.aqc-msg{max-width:82%;padding:8px 11px;border-radius:12px;word-wrap:break-word;white-space:pre-wrap;font-size:13.5px}'
    + '.aqc-in{background:#fff;border:1px solid #e2e7f0;align-self:flex-start;border-bottom-left-radius:4px}'
    + '.aqc-out{color:#fff;align-self:flex-end;border-bottom-right-radius:4px}'
    + '.aqc-meta{display:block;font-size:10px;opacity:.65;margin-top:3px}'
    + '#aqc-form{padding:12px 14px 14px;display:flex;flex-direction:column;gap:7px;overflow-y:auto;background:#fff;border-top:1px solid #e2e7f0}'
    + '#aqc-form input,#aqc-form textarea{width:100%;box-sizing:border-box;border:1px solid #d7deea;border-radius:9px;padding:8px 10px;font:inherit;font-size:13px;color:#16223b;background:#fff}'
    + '#aqc-form textarea{min-height:64px;resize:vertical}'
    + '.aqc-btn{border:0;border-radius:9px;padding:9px 12px;font-weight:700;font-size:13px;cursor:pointer;color:#fff}'
    + '.aqc-btn:disabled{opacity:.6;cursor:not-allowed}'
    + '#aqc-err{color:#b42318;font-size:12px;background:#fdecea;border:1px solid #f4c7c2;border-radius:8px;padding:6px 8px}'
    + '#aqc-compose{display:flex;gap:7px;padding:10px 12px;border-top:1px solid #e2e7f0;background:#fff}'
    + '#aqc-compose input{flex:1;min-width:0;border:1px solid #d7deea;border-radius:9px;padding:8px 10px;font:inherit;font-size:13px;color:#16223b}'
    + '.aqc-hide{display:none!important}'
    + '@media(max-width:420px){#aqc-panel{width:calc(100vw - 24px);height:calc(100vh - 96px)}}';

  function el(tag, attrs, text) {
    var node = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === 'text') node.textContent = attrs[k]; else node.setAttribute(k, attrs[k]); }
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function timeText(iso) {
    try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (e) { return ''; }
  }

  function mount() {
    var style = el('style');
    style.textContent = css;
    document.head.appendChild(style);

    var root = el('div', { id: 'aqc-root' });
    var panel = el('div', { id: 'aqc-panel', role: 'dialog', 'aria-label': T.title });
    var head = el('div', { id: 'aqc-head' });
    var brand = el('b', null, T.title);
    var sub = el('small', null, T.sub);
    var headWrap = el('div');
    headWrap.appendChild(brand); headWrap.appendChild(sub);
    var x = el('button', { id: 'aqc-x', type: 'button', 'aria-label': T.close, title: T.close }, '✕');
    head.appendChild(headWrap); head.appendChild(x);

    var body = el('div', { id: 'aqc-body' });
    var form = el('form', { id: 'aqc-form', novalidate: 'novalidate' });
    var err = el('div', { id: 'aqc-err', class: 'aqc-hide', role: 'alert' });
    var nameIn = el('input', { type: 'text', name: 'name', placeholder: T.name, 'aria-label': T.name, autocomplete: 'name', maxlength: '120', required: 'required' });
    var emailIn = el('input', { type: 'email', name: 'email', placeholder: T.email, 'aria-label': T.email, autocomplete: 'email', maxlength: '320' });
    var phoneIn = el('input', { type: 'tel', name: 'phone', placeholder: T.phone, 'aria-label': T.phone, autocomplete: 'tel', maxlength: '40' });
    var msgIn = el('textarea', { name: 'message', placeholder: T.message, 'aria-label': T.message, maxlength: '2000', required: 'required' });
    var sendBtn = el('button', { type: 'submit', class: 'aqc-btn' }, T.send);
    form.appendChild(err); form.appendChild(nameIn); form.appendChild(emailIn); form.appendChild(phoneIn); form.appendChild(msgIn); form.appendChild(sendBtn);

    var compose = el('form', { id: 'aqc-compose', class: 'aqc-hide' });
    var replyIn = el('input', { type: 'text', placeholder: T.placeholder, 'aria-label': T.placeholder, maxlength: '2000' });
    var replyBtn = el('button', { type: 'submit', class: 'aqc-btn' }, T.send);
    compose.appendChild(replyIn); compose.appendChild(replyBtn);

    panel.appendChild(head); panel.appendChild(body); panel.appendChild(form); panel.appendChild(compose);
    var bubble = el('button', { id: 'aqc-bubble', type: 'button', 'aria-label': T.bubble }, T.bubble);
    root.appendChild(panel); root.appendChild(bubble);
    document.body.appendChild(root);

    function applyColors() {
      var c = state.config || { color_primary: '#0f1e3d', color_accent: '#f0a020' };
      bubble.style.background = c.color_accent;
      bubble.style.color = c.color_accent === '#f0a020' ? '#211500' : '#fff';
      head.style.background = c.color_primary;
      sendBtn.style.background = c.color_primary;
      replyBtn.style.background = c.color_primary;
      var outs = body.querySelectorAll('.aqc-out');
      for (var i = 0; i < outs.length; i++) outs[i].style.background = c.color_primary;
    }

    function showError(text) { err.textContent = text; if (text) err.classList.remove('aqc-hide'); else err.classList.add('aqc-hide'); }

    function renderMessages() {
      body.innerHTML = '';
      for (var i = 0; i < state.messages.length; i++) {
        var m = state.messages[i];
        var incoming = m.direction === 'inbound';
        var b = el('div', { class: 'aqc-msg ' + (incoming ? 'aqc-in' : 'aqc-out') });
        b.appendChild(document.createTextNode(m.body));
        var meta = el('span', { class: 'aqc-meta' }, timeText(m.created_at));
        b.appendChild(meta);
        body.appendChild(b);
      }
      applyColors();
      body.scrollTop = body.scrollHeight;
    }

    function showForm() { form.classList.remove('aqc-hide'); compose.classList.add('aqc-hide'); }
    function showChat() { form.classList.add('aqc-hide'); compose.classList.remove('aqc-hide'); renderMessages(); }

    function api(path, opts) {
      return fetch(BASE + path, opts).then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) { var e = new Error(data.error || 'request_failed'); e.status = res.status; throw e; }
          return data;
        });
      });
    }

    function poll() {
      if (!state.token) return;
      var url = '/api/v1/chat/messages' + (state.lastAt ? '?after=' + encodeURIComponent(state.lastAt) : '');
      api(url, { headers: { 'x-chat-token': state.token } }).then(function (data) {
        var list = data.messages || [];
        if (!state.lastAt) {
          state.messages = list;
        } else if (list.length) {
          state.messages = state.messages.concat(list);
        }
        if (list.length) state.lastAt = list[list.length - 1].created_at;
        if (state.open) { showChat(); }
      }).catch(function (e) {
        if (e.status === 404) { clearToken(); if (state.open) showForm(); }
      });
    }

    function startPolling() {
      if (state.timer) clearInterval(state.timer);
      state.timer = setInterval(function () { if (state.open && state.token) poll(); }, 4000);
    }

    function openPanel() {
      state.open = true;
      root.classList.add('aqc-open');
      if (state.token) { poll(); showChat(); } else { showForm(); }
      startPolling();
      renderMessages();
      if (!state.token) setTimeout(function () { nameIn.focus(); }, 30);
    }
    function closePanel() { state.open = false; root.classList.remove('aqc-open'); }

    bubble.addEventListener('click', openPanel);
    x.addEventListener('click', function () { closePanel(); });

    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = nameIn.value.trim();
      var email = emailIn.value.trim();
      var phone = phoneIn.value.trim();
      var message = msgIn.value.trim();
      if (!name) return showError(T.needName);
      if (!email && !phone) return showError(T.needContact);
      if (!message) return showError(T.needMsg);
      showError('');
      sendBtn.disabled = true; sendBtn.textContent = T.sending;
      api('/api/v1/chat/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name, email: email || null, phone: phone || null, message: message, page_url: location.href }),
      }).then(function (data) {
        saveToken(data.token);
        state.messages = [];
        msgIn.value = '';
        return poll();
      }).then(function () {
        if (state.token) showChat();
      }).catch(function () {
        showError(T.err);
      }).finally(function () {
        sendBtn.disabled = false; sendBtn.textContent = T.send;
      });
    });

    compose.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var text = replyIn.value.trim();
      if (!text || !state.token) return;
      replyBtn.disabled = true;
      api('/api/v1/chat/messages', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-chat-token': state.token },
        body: JSON.stringify({ body: text }),
      }).then(function () {
        replyIn.value = '';
        return poll();
      }).catch(function (e) {
        if (e.status === 404) { clearToken(); showForm(); }
      }).finally(function () { replyBtn.disabled = false; });
    });

    api('/api/v1/chat/config').then(function (cfg) {
      state.config = cfg;
      if (cfg.brand_name) { brand.textContent = T.title; sub.textContent = cfg.brand_name + ' · ' + T.sub; }
      applyColors();
    }).catch(function () { applyColors(); });
  }

  if (document.body) mount();
  else document.addEventListener('DOMContentLoaded', mount);
})();
