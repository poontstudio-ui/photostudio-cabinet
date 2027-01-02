/* Кнопка обратной связи «Есть замечание?» — общая для мини-аппа и кабинета.
   Один и тот же файл лежит в photostudio-frontend и photostudio-cabinet: правьте
   оба одинаково.

   Подключение (в <head>, без defer — чтобы ловить ошибки страницы с самого начала):
     <script src="feedback.js?v=1" data-app="client" data-api="https://api.poont.space"
             data-token-keys="ps_phone_session"></script>
   data-app        — client | cabinet
   data-token-keys — ключи localStorage с Bearer-сессией (через запятую). В Telegram
                     автор берётся из initData.
   Необязательно: window.PoontFeedbackScreen = () => 'Название экрана' — уточнить экран.
   Открыть вручную (например, из меню): window.PoontFeedback.open().

   Что уходит на сервер (POST /api/feedback): текст, голосовое (MediaRecorder),
   снимок экрана (modern-screenshot.js рядом с этим файлом; не вышло — человек может приложить свою картинку) и контекст: экран,
   адрес без параметров, устройство, последние ошибки страницы и сбойные запросы.
   Как выглядит кнопка, решает сервер (GET /api/feedback/config): launch — заметная
   на каждом экране, quiet — маленький значок, off — нет. */
(function () {
  'use strict';
  if (window.PoontFeedback) return;

  var script = document.currentScript || {};
  var ds = script.dataset || {};
  var APP = ds.app === 'cabinet' ? 'cabinet' : 'client';
  var API = (ds.api || 'https://api.poont.space').replace(/\/+$/, '');
  var TOKEN_KEYS = String(ds.tokenKeys || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  // Библиотека снимков лежит рядом с этим файлом (не CDN: в Беларуси и России jsDelivr бывает недоступен).
  var SHOT_LIB = (script.src ? script.src.replace(/[^/]*$/, '') : '') + 'modern-screenshot.js?v=4.7.0';
  var MAX_REC_SEC = 180;
  var POS_KEY = 'pfb.pos';

  // ---------- Журнал ошибок страницы: последние 20 ошибок и 20 сбойных запросов ----------
  var errors = [];
  var failed = [];
  function now() { return new Date().toISOString(); }

  // ---------- Автосбор: сбои уходят на сервер сами, даже если человек ничего не напишет ----------
  // Каждая ошибка — один раз за загрузку страницы, не больше 10 всего; пачкой через 3 секунды.
  var origFetch = window.fetch;
  var reported = {};
  var reportedCount = 0;
  var queue = [];
  var queueTimer = null;
  function report(item) {
    var key = item.kind + '|' + (item.kind === 'request' ? item.method + item.url + item.status : item.message);
    if (!origFetch || reported[key] || reportedCount >= 10) return;
    reported[key] = 1;
    reportedCount++;
    queue.push(item);
    if (!queueTimer) queueTimer = setTimeout(flushReports, 3000);
  }
  function flushReports() {
    clearTimeout(queueTimer);
    queueTimer = null;
    if (!queue.length) return;
    // Телефон без сети: подождём, пока она вернётся.
    if (navigator.onLine === false) { queueTimer = setTimeout(flushReports, 30000); return; }
    var batch = queue;
    queue = [];
    try {
      var c = context();
      origFetch.call(window, API + '/api/client-errors', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: true,
        body: JSON.stringify({
          app: APP, errors: batch,
          context: { screen: c.screen, url: c.url, studioId: c.studioId, userAgent: c.userAgent, platform: c.platform, viewport: c.viewport },
        }),
      }).catch(function () {});
    } catch (e) {}
  }
  function stackOf(e) { return e && e.stack ? String(e.stack).slice(0, 1500) : ''; }
  // Обрыв, когда вкладку закрыли, свернули или пропала сеть, — не наш сбой.
  var leaving = false;
  window.addEventListener('pagehide', function () { leaving = true; flushReports(); });
  window.addEventListener('pageshow', function () { leaving = false; });
  function reportRequest(method, url, status, err) {
    if (url.indexOf(API) !== 0) return;
    if (status === 0) {
      if (leaving || document.visibilityState === 'hidden' || navigator.onLine === false) return;
      if (err && err.name === 'AbortError') return;
    } else if (status < 500 || status === 501) return;   // 501 — «не настроено», это не сбой
    report({ kind: 'request', method: String(method).toUpperCase(), url: url, status: status, error: err ? short(err).slice(0, 300) : '' });
  }

  function push(list, item) { list.push(item); if (list.length > 20) list.shift(); }
  function short(v) {
    try {
      if (v instanceof Error) return (v.name || 'Error') + ': ' + v.message;
      if (typeof v === 'string') return v;
      return JSON.stringify(v);
    } catch (e) { return String(v); }
  }
  window.addEventListener('error', function (e) {
    if (e && e.message) push(errors, { at: now(), message: String(e.message).slice(0, 500), source: (e.filename || '') + ':' + (e.lineno || 0) });
    if (e && e.message) report({ kind: 'js', message: String(e.message).slice(0, 500), source: pathOnly(e.filename || '') + ':' + (e.lineno || 0) + ':' + (e.colno || 0), stack: stackOf(e.error) });
  });
  window.addEventListener('unhandledrejection', function (e) {
    push(errors, { at: now(), message: 'Promise: ' + short(e && e.reason).slice(0, 480) });
    var why = e && e.reason;
    // Обрыв сети уже записан как сбойный запрос.
    if (why && (why.name === 'AbortError' || /Failed to fetch|Load failed|NetworkError/i.test(String(why.message)))) return;
    report({ kind: 'js', message: 'Promise: ' + short(why).slice(0, 480), stack: stackOf(why) });
  });
  if (window.console && console.error) {
    var origError = console.error;
    console.error = function () {
      try { push(errors, { at: now(), message: Array.prototype.map.call(arguments, short).join(' ').slice(0, 500), source: 'console' }); } catch (e) {}
      return origError.apply(console, arguments);
    };
  }
  function pathOnly(u) {
    try { var x = new URL(u, location.href); return x.origin + x.pathname; } catch (e) { return String(u).split('?')[0]; }
  }
  if (window.fetch) {
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = (init && init.method) || (input && input.method) || 'GET';
      var mine = url.indexOf('/api/feedback') !== -1;
      return origFetch.apply(this, arguments).then(function (res) {
        if (!mine && res && res.status >= 400) push(failed, { at: now(), method: method, url: pathOnly(url), status: res.status });
        if (!mine && res) reportRequest(method, pathOnly(url), res.status);
        return res;
      }, function (err) {
        if (!mine) push(failed, { at: now(), method: method, url: pathOnly(url), status: 0, error: short(err).slice(0, 300) });
        if (!mine) reportRequest(method, pathOnly(url), 0, err);
        throw err;
      });
    };
  }

  // ---------- Контекст ----------
  function tg() { return window.Telegram && window.Telegram.WebApp; }
  function visible(el) {
    if (!el || !el.getClientRects().length) return false;
    var s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && Number(s.opacity) > 0.05;
  }
  // Какой экран открыт: хук страницы, иначе видимые блоки *View / *Screen / *Modal / *Sheet / *Page.
  function screenName() {
    try { if (typeof window.PoontFeedbackScreen === 'function') { var s = window.PoontFeedbackScreen(); if (s) return String(s); } } catch (e) {}
    var ids = [];
    var nodes = document.querySelectorAll('[id$="View"],[id$="Screen"],[id$="Modal"],[id$="Sheet"],[id$="Page"],dialog[open]');
    for (var i = 0; i < nodes.length && ids.length < 6; i++) {
      var n = nodes[i];
      if (n.closest && n.closest('.pfb-root')) continue;
      if (visible(n)) ids.push(n.id || n.tagName.toLowerCase());
    }
    var h = document.querySelector('h1, .page-title, #pageTitle');
    var head = h && visible(h) ? (h.textContent || '').trim().slice(0, 60) : '';
    return [ids.join(', '), head].filter(Boolean).join(' · ') || (location.hash || location.pathname);
  }
  function studioId() {
    var p = new URLSearchParams(location.search);
    var raw = p.get('tenant') || p.get('id') || p.get('studio') || '';
    if (!raw) {
      var t = tg();
      var sp = (t && t.initDataUnsafe && t.initDataUnsafe.start_param) || p.get('startapp') || '';
      if (sp && !/^link_/.test(sp)) raw = sp.replace(/^studio[_-]/i, '');
    }
    return /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : '';
  }
  function context() {
    var t = tg();
    return {
      screen: screenName(),
      title: document.title,
      // Telegram кладёт в hash данные для входа (tgWebAppData) — их никуда не отправляем.
      url: location.origin + location.pathname + (/tgWebApp|=/.test(location.hash) ? '' : location.hash || ''),
      studioId: studioId(),
      userAgent: navigator.userAgent,
      platform: t && t.platform && t.platform !== 'unknown' ? 'telegram-' + t.platform : (navigator.platform || ''),
      tgVersion: t && t.version ? String(t.version) : '',
      viewport: innerWidth + 'x' + innerHeight + '@' + (window.devicePixelRatio || 1),
      language: navigator.language || '',
      theme: document.documentElement.getAttribute('data-theme') || (t && t.colorScheme) || '',
      sentAt: now(),
      errors: errors.slice(),
      failedRequests: failed.slice(),
    };
  }
  function authHeaders() {
    var t = tg();
    if (t && t.initData) return { 'X-Telegram-Init-Data': t.initData };
    for (var i = 0; i < TOKEN_KEYS.length; i++) {
      try { var v = localStorage.getItem(TOKEN_KEYS[i]); if (v) return { Authorization: 'Bearer ' + v }; } catch (e) {}
    }
    return {};
  }

  // ---------- Снимок экрана ----------
  var libPromise = null;
  function loadLib() {
    if (window.modernScreenshot) return Promise.resolve(window.modernScreenshot);
    if (libPromise) return libPromise;
    libPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SHOT_LIB;
      s.async = true;
      s.onload = function () { window.modernScreenshot ? resolve(window.modernScreenshot) : reject(new Error('lib')); };
      s.onerror = function () { libPromise = null; reject(new Error('lib')); };
      document.head.appendChild(s);
    });
    return libPromise;
  }
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('timeout')); }, ms); })]);
  }
  // Шрифты страницы для снимка. Снимок рисуется отдельной картинкой, ей шрифты страницы недоступны:
  // без них текст шёл системным шрифтом, оказывался шире и обрезался («52 м²» → «52»).
  // Берём файлы Google Fonts (уже в кэше браузера), только латиницу и кириллицу.
  var fontPromise = null;
  function fontCss() {
    if (!fontPromise) fontPromise = loadFontCss().catch(function () { fontPromise = null; return ''; });
    return fontPromise;
  }
  function loadFontCss() {
    var links = Array.prototype.slice.call(document.querySelectorAll('link[rel="stylesheet"][href^="https://fonts.googleapis.com/"]'));
    return Promise.all(links.map(function (l) {
      return origFetch.call(window, l.href).then(function (r) { if (!r.ok) throw new Error('fonts'); return r.text(); });
    })).then(function (css) {
      var files = {};
      (css.join('\n').match(/@font-face\s*{[^}]*}/g) || []).forEach(function (face) {
        if (/unicode-range/.test(face) && !/U\+0000-00FF|U\+0400-045F/i.test(face)) return;
        var url = (face.match(/url\(["']?(https:[^)"']+)/) || [])[1];
        if (!url) return;
        var w = Number((face.match(/font-weight:\s*(\d+)/) || [])[1]) || 400;
        // Один файл на несколько толщин (переменный шрифт) вкладываем один раз.
        var f = files[url] || (files[url] = { face: face, min: w, max: w });
        f.min = Math.min(f.min, w);
        f.max = Math.max(f.max, w);
      });
      return Promise.all(Object.keys(files).map(function (url) {
        return origFetch.call(window, url).then(function (r) { if (!r.ok) throw new Error('font'); return r.blob(); }).then(blobToBase64).then(function (b64) {
          var f = files[url];
          return f.face.replace(url, 'data:font/woff2;base64,' + b64)
            .replace(/font-weight:[^;]+;/, 'font-weight: ' + (f.min === f.max ? f.min : f.min + ' ' + f.max) + ';');
        });
      }));
    }).then(function (faces) { return faces.join('\n'); });
  }
  // Строка, которая на экране помещается в одну линию, и на снимке не должна переноситься:
  // перенесённый хвост уходит за край блока. Страховка на случай, если шрифт не загрузился.
  function oneLine(text) {
    var p = text.parentElement;
    if (!p || !/\S/.test(text.data) || !(p instanceof HTMLElement) || /^(TEXTAREA|OPTION|TITLE)$/.test(p.tagName)) return false;
    var r = document.createRange();
    r.selectNodeContents(text);
    var rects = r.getClientRects();
    if (!rects.length || getComputedStyle(p).whiteSpace !== 'normal') return false;
    for (var i = 1; i < rects.length; i++) if (Math.abs(rects[i].top - rects[0].top) > 2) return false;
    return true;
  }
  function keepLines(clone, texts) {
    var walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    var copies = [];
    while (walker.nextNode()) copies.push(walker.currentNode);
    if (copies.length !== texts.length) return;
    copies.forEach(function (copy, i) {
      if (copy.data !== texts[i].data || !oneLine(texts[i])) return;
      var span = document.createElement('span');
      span.style.whiteSpace = 'nowrap';
      copy.parentNode.replaceChild(span, copy);
      span.appendChild(copy);
    });
  }
  // «Липкая» шапка: на сколько прокрутка страницы сдвинула её с обычного места. Внутри прокручиваемых
  // блоков не считаем (null): на снимке они в начальном положении.
  function stickyShift(node) {
    for (var p = node.parentElement; p && p !== document.body; p = p.parentElement) {
      if (getComputedStyle(p).overflowY !== 'visible') return null;
    }
    var top = node.getBoundingClientRect().top;
    var was = node.style.getPropertyValue('position'), prio = node.style.getPropertyPriority('position');
    node.style.setProperty('position', 'static', 'important');
    var shift = top - node.getBoundingClientRect().top;
    if (was) node.style.setProperty('position', was, prio); else node.style.removeProperty('position');
    return shift;
  }
  // Что видно на экране в момент нажатия. Снимок готовится пару секунд, а клавиатура за это время
  // прокручивает страницу — поэтому положение запоминаем сразу и дальше берём только отсюда.
  function viewNow() {
    var v = { w: innerWidth, h: innerHeight, x: scrollX, y: scrollY, stuck: new Map() };
    if (v.x || v.y) Array.prototype.forEach.call(document.body.querySelectorAll('*'), function (n) {
      if (/sticky/.test(getComputedStyle(n).position)) v.stuck.set(n, stickyShift(n));
    });
    return v;
  }
  // Прокрученная страница сдвигается на снимке целиком, а закреплённое на экране должно остаться на месте.
  function keepPinned(clone, stickies, view) {
    if (!view.x && !view.y) return;
    var stuck = [];
    Array.prototype.forEach.call(clone.querySelectorAll('*'), function (n) {
      var pos = n.style && n.style.position;
      if (pos === 'fixed') {
        for (var p = n.parentElement; p && p !== clone; p = p.parentElement) if (p.style.position === 'fixed') return;
        n.style.setProperty('translate', view.x + 'px ' + view.y + 'px');
      } else if (/sticky/.test(pos)) stuck.push(n);
    });
    if (stuck.length !== stickies.length) return;
    stuck.forEach(function (n, i) {
      var shift = view.stuck.get(stickies[i]);
      if (shift == null) return;
      n.style.position = 'relative';
      n.style.inset = 'auto';
      n.style.top = shift + 'px';
    });
  }
  // Видимая часть страницы, JPEG не шире 1280px. Делается, пока окно уже открыто (окно в снимок не попадает).
  function captureScreen(view) {
    // Шрифты ждём не дольше 4 секунд: снимок с системным шрифтом лучше, чем никакого.
    var fonts = withTimeout(fontCss(), 4000).catch(function () { return ''; });
    return withTimeout(Promise.all([loadLib(), fonts]).then(function (got) {
      var lib = got[0], css = got[1];
      var w = view.w, h = view.h;
      var bg = getComputedStyle(document.body).backgroundColor;
      if (!bg || bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent') bg = getComputedStyle(document.documentElement).backgroundColor;
      var texts = [], stickies = [];
      var ctx = null;
      return lib.createContext(document.body, {
        type: 'image/jpeg',
        quality: 0.72,
        width: w,
        height: h,
        scale: Math.min(window.devicePixelRatio || 1, 2, 1280 / w),
        backgroundColor: bg && bg !== 'rgba(0, 0, 0, 0)' ? bg : '#ffffff',
        font: css ? { cssText: css } : false,
        timeout: 2500,
        autoDestruct: true,
        // margin: библиотека снимает отступы с body, и браузер возвращал свои 8px — снимок съезжал вправо и вниз.
        style: { margin: '0', transform: 'translate(' + (-view.x) + 'px,' + (-view.y) + 'px)', transformOrigin: '0 0' },
        filter: function (node) {
          if (node.classList && node.classList.contains('pfb-root')) return false;
          if (node.nodeType === 3) texts.push(node);
          else if (node.nodeType === 1 && /sticky/.test(getComputedStyle(node).position)) stickies.push(node);
          return true;
        },
        onCloneNode: function (clone) { keepLines(clone, texts); keepPinned(clone, stickies, view); },
        // Safari показывает вложенный шрифт не с первой отрисовки: библиотека перерисует ещё несколько раз.
        onCreateForeignObjectSvg: function () { if (css) ctx.drawImageCount = Math.max(ctx.drawImageCount, 3); },
      }).then(function (c) { ctx = c; return lib.domToDataUrl(c); });
    }), 15000);
  }
  function dataUrlBytes(u) { var i = u.indexOf(','); return Math.floor((u.length - i - 1) * 3 / 4); }

  // ---------- Голос ----------
  function pickMime() {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return '';
    var list = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/aac'];
    for (var i = 0; i < list.length; i++) if (MediaRecorder.isTypeSupported(list[i])) return list[i];
    return '';
  }
  var canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result).replace(/^data:[^,]*,/, '')); };
      r.onerror = reject;
      r.readAsDataURL(blob);
    });
  }

  // ---------- Стили ----------
  var CSS = [
    '.pfb-root{--pfb-accent:var(--accent,#2f6fe4);--pfb-surface:var(--surface,#fff);--pfb-surface2:var(--surface-2,#f4f5f7);--pfb-text:var(--text,#1c1e21);--pfb-text2:var(--text-2,#5a5f68);--pfb-line:var(--line,#e3e5e9);--pfb-red:var(--red,#d93b3b);--pfb-on:var(--on-accent,var(--on-solid,#fff));font-family:var(--f,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif);-webkit-tap-highlight-color:transparent}',
    '.pfb-root *{box-sizing:border-box}',
    '.pfb-fab{position:fixed;right:0;z-index:2147483000;display:flex;align-items:center;gap:6px;border:0;cursor:pointer;touch-action:none;user-select:none;-webkit-user-select:none;font:600 13px/1 inherit;font-family:inherit;color:var(--pfb-on);background:var(--pfb-accent);box-shadow:0 6px 20px rgba(20,30,60,.28)}',
    '.pfb-fab.launch{padding:11px 12px 11px 14px;border-radius:22px 0 0 22px}',
    '.pfb-fab.quiet{width:36px;height:36px;justify-content:center;border-radius:18px 0 0 18px;opacity:.55;padding:0 0 0 2px}',
    '.pfb-fab.quiet .pfb-fab-label{display:none}',
    '.pfb-fab svg{width:18px;height:18px;flex:none}',
    '@keyframes pfb-spin{to{transform:rotate(360deg)}}',
    '.pfb-back{position:fixed;inset:0;z-index:2147483001;background:rgba(10,12,16,.45);display:flex;align-items:flex-end;justify-content:center;animation:pfb-fade .15s ease}',
    '@media(min-width:640px){.pfb-back{align-items:center}}',
    '@keyframes pfb-fade{from{opacity:0}}',
    '.pfb-sheet{width:100%;max-width:440px;max-height:min(92vh,100%);overflow:auto;overscroll-behavior:contain;background:var(--pfb-surface);color:var(--pfb-text);border-radius:18px 18px 0 0;padding:18px 18px calc(18px + env(safe-area-inset-bottom));box-shadow:0 -8px 40px rgba(0,0,0,.25);animation:pfb-up .2s ease}',
    '@media(min-width:640px){.pfb-sheet{border-radius:18px}}',
    '@keyframes pfb-up{from{transform:translateY(24px);opacity:.6}}',
    '.pfb-head{display:flex;align-items:flex-start;gap:10px;margin-bottom:4px}',
    '.pfb-title{flex:1;font-size:18px;font-weight:700;line-height:1.25;margin:0}',
    '.pfb-x{border:0;background:var(--pfb-surface2);color:var(--pfb-text2);width:30px;height:30px;border-radius:15px;font-size:18px;line-height:30px;cursor:pointer;flex:none}',
    '.pfb-sub{font-size:13.5px;color:var(--pfb-text2);margin:0 0 14px;line-height:1.4}',
    '.pfb-rec{display:flex;align-items:center;gap:12px;padding:12px;border:1px solid var(--pfb-line);border-radius:14px;margin-bottom:10px}',
    '.pfb-mic{width:52px;height:52px;border-radius:26px;border:0;cursor:pointer;background:var(--pfb-accent);color:var(--pfb-on);display:flex;align-items:center;justify-content:center;flex:none}',
    '.pfb-mic svg{width:24px;height:24px}',
    '.pfb-mic.on{background:var(--pfb-red);animation:pfb-pulse 1.2s ease-in-out infinite}',
    '@keyframes pfb-pulse{50%{box-shadow:0 0 0 8px rgba(217,59,59,.18)}}',
    '.pfb-rec-text{flex:1;min-width:0;font-size:14px;line-height:1.35}',
    '.pfb-rec-text b{display:block;font-weight:600}',
    '.pfb-rec-text span{color:var(--pfb-text2);font-size:12.5px}',
    '.pfb-rec audio{width:100%;height:36px;margin-top:6px}',
    '.pfb-link{border:0;background:none;color:var(--pfb-accent);font:inherit;font-size:12.5px;padding:4px 0;cursor:pointer}',
    '.pfb-text{width:100%;min-height:84px;resize:vertical;border:1px solid var(--pfb-line);border-radius:14px;padding:11px 12px;font:inherit;font-size:16px;line-height:1.4;color:var(--pfb-text);background:var(--pfb-surface2);outline:none}', // меньше 16px Safari на iPhone приближает страницу
    '.pfb-text:focus{border-color:var(--pfb-accent)}',
    '.pfb-shot{display:flex;align-items:center;gap:10px;margin:10px 0 0;font-size:13.5px;color:var(--pfb-text2);cursor:pointer}',
    '.pfb-shot img{width:44px;height:60px;object-fit:cover;object-position:top;border-radius:6px;border:1px solid var(--pfb-line);flex:none}',
    '.pfb-shot input{width:18px;height:18px;accent-color:var(--pfb-accent);flex:none;margin:0}',
    '.pfb-shot-wait{cursor:default}',
    '.pfb-spin{display:inline-flex;width:18px;height:18px;flex:none;animation:pfb-spin 1s linear infinite}',
    '.pfb-spin svg{width:18px;height:18px}',
    '.pfb-attach{display:flex;align-items:center;gap:8px;width:100%;margin-top:10px;padding:11px 12px;border:1px dashed var(--pfb-line);border-radius:14px;background:none;color:var(--pfb-text2);font:inherit;font-size:13.5px;cursor:pointer;text-align:left}',
    '.pfb-attach svg{width:18px;height:18px;flex:none}',
    '.pfb-err{color:var(--pfb-red);font-size:13px;margin:10px 0 0;min-height:0}',
    '.pfb-send{width:100%;margin-top:14px;border:0;border-radius:14px;padding:14px;font:inherit;font-size:15.5px;font-weight:600;color:var(--pfb-on);background:var(--pfb-accent);cursor:pointer}',
    '.pfb-send:disabled{opacity:.45;cursor:default}',
    '.pfb-done{text-align:center;padding:18px 4px 8px}',
    '.pfb-done-ico{width:56px;height:56px;margin:0 auto 12px;border-radius:28px;background:var(--pfb-accent);color:var(--pfb-on);display:flex;align-items:center;justify-content:center}',
    '.pfb-done-ico svg{width:28px;height:28px}',
  ].join('\n');

  // Круг и средняя точка — ровно в центре поля 24×24, хвостик выступает за круг: так значок стоит в кнопке по центру.
  var ICON_BUBBLE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22z"/><path stroke-width="2.4" d="M8 12h.01M12 12h.01M16 12h.01"/></svg>';
  var ICON_SPIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';
  var ICON_MIC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  var ICON_STOP = '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>';
  var ICON_CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"/></svg>';
  var ICON_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }
  function haptic(kind) {
    try { var t = tg(); if (t && t.HapticFeedback) t.HapticFeedback.impactOccurred(kind || 'light'); } catch (e) {}
  }

  // ---------- Плавающая кнопка ----------
  var root = null, fab = null, mode = 'launch';

  function savedTop() {
    try { var v = Number(localStorage.getItem(POS_KEY)); if (v > 0 && v < 1) return v; } catch (e) {}
    return 0.62;
  }
  // Высота экрана для кнопки. В Safari на iPhone адресная строка при прокрутке прячется, и
  // innerHeight меняется — кнопка прыгала бы. 100svh — высота с раскрытой строкой, она постоянна.
  var ruler = null;
  function screenH() { return (ruler && ruler.offsetHeight) || innerHeight; }
  function placeFab(frac) {
    var h = fab.offsetHeight || 40;
    var top = Math.round(frac * screenH() - h / 2);
    top = Math.max(60, Math.min(screenH() - h - 70, top));
    fab.style.top = top + 'px';
  }

  function buildFab() {
    fab = el('button', 'pfb-fab ' + mode, ICON_BUBBLE + '<span class="pfb-fab-label">Есть замечание?</span>');
    fab.type = 'button';
    fab.setAttribute('aria-label', 'Написать нам: замечание или идея');
    root.appendChild(fab);
    if (window.CSS && window.CSS.supports && window.CSS.supports('height', '100svh')) {
      ruler = el('div');
      ruler.style.cssText = 'position:fixed;top:0;left:0;width:0;height:100svh;visibility:hidden;pointer-events:none';
      root.appendChild(ruler);
    }
    var frac = savedTop();
    placeFab(frac);
    addEventListener('resize', function () { placeFab(frac); });

    // Кнопку можно сдвинуть вверх-вниз, если она закрывает нужное. Короткое нажатие — открыть.
    var startY = 0, startTop = 0, moved = false, dragging = false;
    fab.addEventListener('pointerdown', function (e) {
      dragging = true; moved = false; startY = e.clientY; startTop = fab.offsetTop;
      try { fab.setPointerCapture(e.pointerId); } catch (x) {}
    });
    fab.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      var dy = e.clientY - startY;
      if (!moved && Math.abs(dy) < 8) return;
      moved = true;
      var h = fab.offsetHeight;
      fab.style.top = Math.max(60, Math.min(screenH() - h - 70, startTop + dy)) + 'px';
    });
    function end() {
      if (!dragging) return;
      dragging = false;
      if (moved) {
        frac = (fab.offsetTop + fab.offsetHeight / 2) / screenH();
        try { localStorage.setItem(POS_KEY, String(frac)); } catch (x) {}
      }
    }
    fab.addEventListener('pointerup', end);
    fab.addEventListener('pointercancel', end);
    fab.addEventListener('click', function (e) {
      if (moved) { e.preventDefault(); moved = false; return; }
      open();
    });
  }

  // ---------- Окно ----------
  var state = null;

  function open() {
    if (state) return;
    haptic('light');
    var view = viewNow();
    // Курсор остался в поле страницы — клавиатура не убралась бы и закрыла окно.
    var a = document.activeElement;
    if (a && a !== document.body && a.blur) a.blur();
    showSheet(context());
    var s = state;
    s.shotState = 'pending';
    s.shotPromise = captureScreen(view).then(function (shot) {
      if (!shot || dataUrlBytes(shot) > 1.4 * 1024 * 1024) throw new Error(shot ? 'снимок слишком большой' : 'пустой снимок');
      if (state !== s || s.shotState === 'own') return;
      s.shot = shot;
      s.shotState = 'auto';
    }).catch(function (e) {
      if (state !== s || s.shotState === 'own') return;
      s.shotState = 'none';
      s.ctx.shotError = String((e && (e.message || e.type)) || e).slice(0, 200);
    }).then(function () { paintShot(); });
    paintShot();
  }

  function showSheet(ctx) {
    var back = el('div', 'pfb-back');
    var sheet = el('div', 'pfb-sheet');
    sheet.setAttribute('role', 'dialog');
    sheet.setAttribute('aria-modal', 'true');
    sheet.setAttribute('aria-label', 'Обратная связь');
    back.appendChild(sheet);
    root.appendChild(back);
    state = { back: back, sheet: sheet, ctx: ctx, shot: null, audio: null, rec: null };
    renderForm();
    back.addEventListener('click', function (e) { if (e.target === back) close(); });
    document.addEventListener('keydown', onKey);
    if (window.visualViewport) {
      visualViewport.addEventListener('resize', onViewResize);
      visualViewport.addEventListener('scroll', fitSheet);
      fitSheet();
    }
  }

  // Клавиатура на iPhone ложится поверх страницы и закрывает низ окна. Держим окно в видимой
  // части экрана (так же устроено окно допов); затемнение остаётся на весь экран.
  function fitSheet() {
    var v = window.visualViewport;
    if (!state || !v) return;
    var on = v.scale <= 1.01, b = state.back;   // страницу приблизили пальцами — не двигаем
    b.style.paddingTop = on ? Math.max(0, v.offsetTop) + 'px' : '';
    b.style.paddingBottom = on ? Math.max(0, b.offsetHeight - v.offsetTop - v.height) + 'px' : '';
  }
  // Клавиатура поднялась — окно стало ниже: прокручиваем его так, чтобы поле было видно целиком.
  function onViewResize() {
    fitSheet();
    var a = document.activeElement;
    if (!state || !a || a.tagName !== 'TEXTAREA' || !state.sheet.contains(a)) return;
    var t = a.getBoundingClientRect(), s = state.sheet.getBoundingClientRect(), gap = 12;
    if (t.bottom > s.bottom - gap) state.sheet.scrollTop += Math.min(t.bottom - s.bottom + gap, t.top - s.top - gap);
    else if (t.top < s.top + gap) state.sheet.scrollTop += t.top - s.top - gap;
  }

  function onKey(e) { if (e.key === 'Escape') close(); }

  function close() {
    if (!state) return;
    stopRecording(true);
    if (state.audio && state.audio.url) URL.revokeObjectURL(state.audio.url);
    state.back.remove();
    document.removeEventListener('keydown', onKey);
    if (window.visualViewport) {
      visualViewport.removeEventListener('resize', onViewResize);
      visualViewport.removeEventListener('scroll', fitSheet);
    }
    state = null;
  }

  function renderForm() {
    var s = state;
    s.sheet.innerHTML = '';
    var head = el('div', 'pfb-head');
    head.appendChild(el('h2', 'pfb-title', 'Что не так или что улучшить?'));
    var x = el('button', 'pfb-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Закрыть');
    x.addEventListener('click', close);
    head.appendChild(x);
    s.sheet.appendChild(head);
    s.sheet.appendChild(el('p', 'pfb-sub', canRecord
      ? 'Расскажите голосом или напишите. Мы всё прочитаем и быстро поправим.'
      : 'Напишите, что случилось или что хочется поменять. Мы всё прочитаем и быстро поправим.'));

    if (canRecord) {
      var rec = el('div', 'pfb-rec');
      var mic = el('button', 'pfb-mic', ICON_MIC);
      mic.type = 'button';
      var info = el('div', 'pfb-rec-text');
      rec.appendChild(mic);
      rec.appendChild(info);
      s.sheet.appendChild(rec);
      s.recUi = { mic: mic, info: info };
      mic.addEventListener('click', function () { s.rec ? stopRecording(false) : startRecording(); });
      paintRec();
    }

    var ta = el('textarea', 'pfb-text');
    ta.placeholder = canRecord ? 'Или напишите здесь…' : 'Например: не получается выбрать время на завтра';
    ta.maxLength = 4000;
    ta.value = s.text || '';
    ta.addEventListener('input', function () { s.text = ta.value; paintSend(); });
    s.sheet.appendChild(ta);

    s.shotBox = el('div', 'pfb-shotbox');
    s.sheet.appendChild(s.shotBox);
    paintShot();

    s.errBox = el('p', 'pfb-err');
    s.sheet.appendChild(s.errBox);
    var send = el('button', 'pfb-send', 'Отправить');
    send.type = 'button';
    send.addEventListener('click', submit);
    s.sheet.appendChild(send);
    s.sendBtn = send;
    paintSend();
  }

  // Строка снимка: делается → готов (можно убрать галочкой или заменить своим) →
  // не вышло (кнопка «Приложить снимок или фото»).
  function paintShot() {
    var s = state;
    if (!s || !s.shotBox) return;
    var box = s.shotBox;
    box.innerHTML = '';
    if (s.shotState === 'pending') {
      box.appendChild(el('div', 'pfb-shot pfb-shot-wait', '<span class="pfb-spin">' + ICON_SPIN + '</span><span>Делаю снимок экрана…</span>'));
      return;
    }
    var file = el('input');
    file.type = 'file';
    file.accept = 'image/*';
    file.style.display = 'none';
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      if (!f) return;
      s.errBox.textContent = '';
      imageFileToJpeg(f).then(function (u) {
        if (state !== s) return;
        s.shot = u; s.shotState = 'own'; s.withShot = true;
        paintShot();
      }, function () {
        if (state === s) s.errBox.textContent = 'Не получилось открыть картинку. Попробуйте другую.';
      });
    });
    box.appendChild(file);
    var pick = function (e) { if (e) e.preventDefault(); file.click(); };
    if (s.shot) {
      var lab = el('label', 'pfb-shot');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = s.withShot !== false;
      cb.addEventListener('change', function () { s.withShot = cb.checked; });
      var img = el('img');
      img.src = s.shot;
      img.alt = '';
      lab.appendChild(cb);
      lab.appendChild(img);
      var txt = el('span', null, s.shotState === 'own' ? 'Приложить эту картинку' : 'Приложить снимок экрана — так нам будет понятнее, о чём речь');
      var other = el('button', 'pfb-link', 'Заменить своей картинкой');
      other.type = 'button';
      other.addEventListener('click', pick);
      txt.appendChild(el('br'));
      txt.appendChild(other);
      lab.appendChild(txt);
      box.appendChild(lab);
    } else {
      var btn = el('button', 'pfb-attach', ICON_CLIP + '<span>Приложить снимок экрана или фото</span>');
      btn.type = 'button';
      btn.addEventListener('click', pick);
      box.appendChild(btn);
    }
  }

  // Своя картинка (скриншот из галереи, фото): уменьшаем до 1600px по длинной стороне, JPEG.
  function imageFileToJpeg(f) {
    return new Promise(function (resolve, reject) {
      if (!/^image\//.test(f.type || '')) return reject(new Error('не картинка'));
      var url = URL.createObjectURL(f);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        var k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
        var c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k));
        c.height = Math.max(1, Math.round(img.naturalHeight * k));
        var g = c.getContext('2d');
        g.fillStyle = '#fff';
        g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        var q = 0.82, u = c.toDataURL('image/jpeg', q);
        while (dataUrlBytes(u) > 1.4 * 1024 * 1024 && q > 0.4) { q -= 0.15; u = c.toDataURL('image/jpeg', q); }
        dataUrlBytes(u) > 1.4 * 1024 * 1024 ? reject(new Error('большая')) : resolve(u);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('не открылась')); };
      img.src = url;
    });
  }

  function fmt(sec) { sec = Math.max(0, Math.round(sec)); return Math.floor(sec / 60) + ':' + ('0' + (sec % 60)).slice(-2); }

  function paintRec() {
    var s = state;
    if (!s || !s.recUi) return;
    var mic = s.recUi.mic, info = s.recUi.info;
    if (s.rec) {
      mic.className = 'pfb-mic on';
      mic.innerHTML = ICON_STOP;
      mic.setAttribute('aria-label', 'Остановить запись');
      info.innerHTML = '<b>Идёт запись · ' + fmt((Date.now() - s.rec.started) / 1000) + '</b><span>Нажмите, чтобы закончить. До ' + (MAX_REC_SEC / 60) + ' минут.</span>';
      return;
    }
    mic.className = 'pfb-mic';
    mic.innerHTML = ICON_MIC;
    mic.setAttribute('aria-label', s.audio ? 'Записать заново' : 'Начать запись');
    if (s.audio) {
      info.innerHTML = '<b>Голосовое · ' + fmt(s.audio.seconds) + '</b>';
      var a = el('audio');
      a.controls = true;
      a.src = s.audio.url;
      info.appendChild(a);
      var del = el('button', 'pfb-link', 'Удалить запись');
      del.type = 'button';
      del.addEventListener('click', function () { URL.revokeObjectURL(s.audio.url); s.audio = null; paintRec(); paintSend(); });
      info.appendChild(del);
    } else {
      info.innerHTML = '<b>Наговорить голосом</b><span>' + (s.micError || 'Нажмите на микрофон и расскажите, что случилось') + '</span>';
    }
  }

  function paintSend() {
    var s = state;
    if (!s || !s.sendBtn) return;
    s.sendBtn.disabled = !!s.sending || !!s.rec || !((s.text || '').trim() || s.audio);
  }

  function startRecording() {
    var s = state;
    s.micError = '';
    navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
      if (state !== s) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      var mime = pickMime();
      var mr;
      try { mr = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream); }
      catch (e) { mr = new MediaRecorder(stream); }
      var chunks = [];
      mr.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      mr.onstop = function () {
        stream.getTracks().forEach(function (t) { t.stop(); });
        var r = s.rec;
        s.rec = null;
        clearInterval(r.timer);
        if (r.discard || state !== s) return;
        var type = (mr.mimeType || mime || 'audio/webm');
        var blob = new Blob(chunks, { type: type });
        var seconds = (Date.now() - r.started) / 1000;
        if (blob.size && seconds >= 1) {
          if (s.audio) URL.revokeObjectURL(s.audio.url);
          s.audio = { blob: blob, mime: type, seconds: seconds, url: URL.createObjectURL(blob) };
        }
        paintRec();
        paintSend();
      };
      s.rec = { mr: mr, started: Date.now() };
      s.rec.timer = setInterval(function () {
        if (!s.rec) return;
        if ((Date.now() - s.rec.started) / 1000 >= MAX_REC_SEC) stopRecording(false);
        else paintRec();
      }, 500);
      mr.start(1000);
      haptic('medium');
      paintRec();
      paintSend();
    }, function () {
      s.micError = 'Нет доступа к микрофону. Разрешите его в настройках или напишите текстом.';
      paintRec();
    });
  }

  function stopRecording(discard) {
    var s = state;
    if (!s || !s.rec) return;
    s.rec.discard = !!discard;
    try { s.rec.mr.stop(); } catch (e) {}
  }

  function submit() {
    var s = state;
    if (!s || s.sending) return;
    s.sending = true;
    s.errBox.textContent = '';
    s.sendBtn.textContent = 'Отправляю…';
    paintSend();
    // Снимок ещё делается — дождёмся его (он ограничен по времени), чтобы не уйти без него.
    var shotP = s.shotState === 'pending' && s.shotPromise ? s.shotPromise : Promise.resolve();
    var audioP = shotP.then(function () { return s.audio ? blobToBase64(s.audio.blob) : null; });
    audioP.then(function (audio64) {
      var body = { app: APP, text: (s.text || '').trim(), context: s.ctx };
      if (audio64) body.audio = { mime: s.audio.mime, data: audio64, seconds: Math.round(s.audio.seconds) };
      if (s.shot && s.withShot !== false) body.screenshot = { mime: 'image/jpeg', data: s.shot.replace(/^data:[^,]*,/, '') };
      var headers = { 'Content-Type': 'application/json' };
      var auth = authHeaders();
      for (var k in auth) headers[k] = auth[k];
      return fetch(API + '/api/feedback', { method: 'POST', headers: headers, body: JSON.stringify(body) });
    }).then(function (res) {
      if (res.ok) return done();
      return res.json().catch(function () { return {}; }).then(function (d) {
        throw new Error((d && d.error) || ('Не получилось отправить (' + res.status + ')'));
      });
    }).catch(function (e) {
      if (state !== s) return;
      s.sending = false;
      s.sendBtn.textContent = 'Отправить';
      s.errBox.textContent = e && e.message && !/fetch|network/i.test(e.message) ? e.message : 'Нет связи с сервером. Попробуйте ещё раз через минуту.';
      paintSend();
    });
  }

  function done() {
    var s = state;
    if (!s) return;
    haptic('light');
    s.sheet.innerHTML = '';
    var box = el('div', 'pfb-done');
    box.appendChild(el('div', 'pfb-done-ico', ICON_OK));
    box.appendChild(el('h2', 'pfb-title', 'Спасибо, получили!'));
    box.appendChild(el('p', 'pfb-sub', 'Посмотрим в ближайшее время. Если что-то срочное, мы напишем вам сами.'));
    s.sheet.appendChild(box);
    setTimeout(function () { if (state === s) close(); }, 2600);
  }

  // ---------- Запуск ----------
  function mount() {
    if (root) return;
    root = el('div', 'pfb-root');
    var style = el('style');
    style.textContent = CSS;
    root.appendChild(style);
    document.body.appendChild(root);
    if (mode !== 'off') buildFab();
  }

  function start() {
    // Режим знает сервер; не ответил — показываем заметную кнопку (идёт запуск).
    var p = window.fetch
      ? fetch(API + '/api/feedback/config').then(function (r) { return r.ok ? r.json() : {}; }).catch(function () { return {}; })
      : Promise.resolve({});
    p.then(function (cfg) {
      mode = cfg && (cfg.mode === 'quiet' || cfg.mode === 'off') ? cfg.mode : 'launch';
      mount();
      // Библиотеку снимков — заранее, когда страница отдохнёт: первый тап быстрее.
      if (mode === 'off') return;
      var idle = window.requestIdleCallback || function (f) { setTimeout(f, 3000); };
      idle(function () { loadLib().catch(function () {}); });
    });
  }

  window.PoontFeedback = {
    open: function () { if (!root) { mode = mode || 'launch'; mount(); } open(); },
    context: context,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
