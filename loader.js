/*! gx-el loader v2 | Gaia (Octonom) Bubble HTML elements served from GitHub (SaltukKirac/gaia-elements) via jsDelivr.
 *
 * Bubble holds only a stub per element:  <div data-gx-el="NAME" hidden></div>  + a tiny script that loads this file.
 * Flow per page view:
 *   manifest.json  (@channel, revalidated every page load)  ->  { elements: { NAME: { commit, path } } }
 *   el/NAME.html   (@commit, immutable, browser-cached)      ->  replaces the placeholder in place
 *   (the stub prefetches the main manifest in parallel with this file: window.__gxElMan)
 *   <script> tags of the element then run in document order; external ones are awaited (3 s cap) like a parser would,
 *   inline ones see document.currentScript = themselves. type="application/json" data blocks stay inert.
 * Channel: page URL ?gxel=dev (kept for the tab session), ?gxel=main resets. Harness: set window.__gxElLocal = 'http://host/'.
 * v2 (30.09.2026): deferred globals. Bubble "Run javascript" actions call element entry points (gaiaNotifyToolkits(...),
 *   window.dynamicTable.refresh(), ...) as soon as their workflow fires; with the code coming from the CDN the element may
 *   not be mounted yet (or not be on the page at all). Until the real function exists a shim queues the call; every mount
 *   replays the queue in call order. A shim never replaces something that already exists. Stub v2 installs the same
 *   shims synchronously (window.__gxElShim) so the gap before this file arrives is covered too; the loader adopts them.
 *   The two name lists live in element-deploy.ps1 ($StubTemplate) and here; the deploy script checks they match.
 * Debug: window.__gxEl (mounted, errors, manifest, shims), console lines prefixed [gx-el], window event 'gx:el-mounted'.
 * Source of truth: elementler/element-deploy/loader.js (deployed by element-deploy.ps1). Do not edit on GitHub.
 */
(function (W, D) {
  'use strict';
  if (W.__gxEl && W.__gxEl.v) { W.__gxEl.scan(); return; }

  var REPO = 'SaltukKirac/gaia-elements';
  var CDN = 'https://cdn.jsdelivr.net/gh/' + REPO + '@';
  var RAW = 'https://raw.githubusercontent.com/' + REPO + '/';
  var EXT_TIMEOUT_MS = 3000;
  var JS_TYPE = /^(|text\/javascript|application\/javascript|text\/ecmascript|application\/ecmascript|module)$/i;
  var SAFE_REF = /^[A-Za-z0-9._\/-]{1,100}$/;
  var SAFE_SHA = /^[0-9a-f]{7,40}$/;
  var SAFE_PATH = /^[A-Za-z0-9._\/-]{1,200}$/;

  // Entry points Bubble workflows call on the elements (window.NAME = function ... inside the element code).
  // Only names that are called FROM Bubble go here. Names other code probes with typeof (gaiaSetTab,
  // gaiaOpenAgentDashboard, gaiaTriggerOnboarding, gaiaConnectApp, bubble_fn_hydratePromptBuilder, flagship helpers,
  // dynamicTable.refreshTable/setTableData/reloadFromConfig ...) stay out: a shim would make that probe true and hide
  // the fallback path. GX-SHIM-FN / GX-SHIM-OBJ markers: element-deploy.ps1 compares these with the stub template.
  var SHIM_FN = /*GX-SHIM-FN*/'gaiaNotifyToolkits,gaiaNotifyTools,gaiaNotifyTriggers,gaiaNotifyConnected,gaiaNotifyAuthCheck,gaiaNotifyResponse,gaiaNotifyContext,gaiaNotifyCustomFields,gaiaOnScheduleStatus,gaiaReceiveKnowledgeUrls,gaiaTmplLoad,gaiaAutomationCompleted,gaiaIngestResponse,gaiaHandleArchitectToolCall,gaiaRouting,gaiaSetOpenAIKey,setTableData,refreshTable,reloadFromConfig,refreshTableAssistant,bubble_fn_notifyCustomFields,bdf_setUploaderUrls,bdf_setUploaderUrlsByUploaderId,bdf_resetUploaderByField,bdf_resetUploaderByUploaderId,bdf_forceUnlockUi'/*GX-SHIM-FN*/.split(',');
  // Objects Bubble calls methods on. The element assigns a NEW object (window.dynamicTable = {...}); the queue is
  // replayed once the global no longer points at the shim object.
  var SHIM_OBJ = /*GX-SHIM-OBJ*/'dynamicTable:refresh|setAssistant|wakeResult,gaiaRoutingManager:onRoutingResponse|send'/*GX-SHIM-OBJ*/;
  var REPLAY_LATER_MS = [0, 1000, 4000];   // an element may define its globals a beat after its scripts ran
  var QUEUE_CAP = 20;                      // per key; these are "latest state" notifications, older ones are dropped

  var LOCAL = typeof W.__gxElLocal === 'string' && /^https?:\/\//.test(W.__gxElLocal) ? W.__gxElLocal : null;
  var channel = readChannel();
  var manifestP = null;
  var bodies = {};
  var shimQ = [];      // [{ k: 'name' | 'obj.method', a: [args] }] in call order
  var shimFns = {};    // name -> shim function (identity: "still the shim?")
  var shimObjs = {};   // obj -> shim object
  var shimSeen = {};   // key -> number of calls queued so far (log once per key)

  var api = W.__gxEl = {
    v: 2,
    channel: channel,
    local: LOCAL,
    manifest: null,
    mounted: {},
    errors: [],
    shims: { queued: 0, replayed: 0, dropped: 0, pending: pendingShims },
    scan: scan,
    replay: replayShims
  };

  function readChannel() {
    var c = null, KEY = 'gxel';
    try { var m = /[?&]gxel=([^&#]*)/.exec(location.search || ''); if (m) c = decodeURIComponent(m[1]); } catch (e) { c = null; }
    try {
      if (c !== null) {
        if (!c || c === 'main') sessionStorage.removeItem(KEY); else sessionStorage.setItem(KEY, c);
      } else {
        c = sessionStorage.getItem(KEY);
      }
    } catch (e) { /* storage blocked: URL value (or main) still applies */ }
    return c && SAFE_REF.test(c) ? c : 'main';
  }

  function log(level, msg, extra) {
    try {
      var fn = console[level] || console.log;
      if (extra === undefined) fn.call(console, '[gx-el] ' + msg); else fn.call(console, '[gx-el] ' + msg, extra);
    } catch (e) { /* no console */ }
  }

  function now() { return W.performance && performance.now ? performance.now() : Date.now(); }

  function isConnected(node) {
    if (typeof node.isConnected === 'boolean') return node.isConnected;
    return D.documentElement.contains(node);
  }

  // ---- deferred globals
  function enqueue(key, args) {
    var n = 0, i;
    for (i = 0; i < shimQ.length; i++) if (shimQ[i].k === key) n++;
    if (n >= QUEUE_CAP) {
      for (i = 0; i < shimQ.length; i++) if (shimQ[i].k === key) { shimQ.splice(i, 1); api.shims.dropped += 1; break; }
    }
    shimQ.push({ k: key, a: args });
    api.shims.queued += 1;
    shimSeen[key] = (shimSeen[key] || 0) + 1;
    if (shimSeen[key] === 1) log('info', key + ' was called before its element mounted; queued');
  }

  function makeShim(key) {
    var f = function () { enqueue(key, Array.prototype.slice.call(arguments)); };
    f.__gxShim = true;
    return f;
  }

  function parseObj(spec) {
    var out = {}, parts = spec.split(','), i, kv;
    for (i = 0; i < parts.length; i++) { kv = parts[i].split(':'); out[kv[0]] = kv[1].split('|'); }
    return out;
  }

  // Stub v2 installed the same shims synchronously and kept their queue in window.__gxElShim
  // ({ fns, objs, q: [{ k, a }, ...] }). Take them over: the stub's functions are re-pointed at loader shims (same
  // global names, same object identity for dynamicTable/gaiaRoutingManager), its queue is imported in order.
  function adoptStubShims() {
    var S = W.__gxElShim, k, m, o, q, i;
    if (!S || typeof S !== 'object' || S.adopted) return;
    try {
      q = S.q || [];
      for (i = 0; i < q.length; i++) if (q[i] && typeof q[i].k === 'string') enqueue(q[i].k, q[i].a || []);
      S.q = [];
      if (S.fns) for (k in S.fns) {
        if (!Object.prototype.hasOwnProperty.call(S.fns, k)) continue;
        try { if (W[k] === S.fns[k]) { shimFns[k] = W[k] = makeShim(k); } } catch (e1) { /* non-writable */ }
      }
      if (S.objs) for (k in S.objs) {
        if (!Object.prototype.hasOwnProperty.call(S.objs, k)) continue;
        o = S.objs[k];
        if (W[k] !== o) continue;
        for (m in o) if (Object.prototype.hasOwnProperty.call(o, m) && typeof o[m] === 'function' && o[m].__gxShim) o[m] = makeShim(k + '.' + m);
        shimObjs[k] = o;
      }
      S.adopted = true;
      if (q.length) log('info', 'adopted ' + q.length + ' call(s) queued by the stub before the loader arrived');
    } catch (e) { log('warn', 'stub shim adoption failed', e); }
  }

  function installShims() {
    var i, n, o, ms, objs = parseObj(SHIM_OBJ);
    adoptStubShims();
    for (i = 0; i < SHIM_FN.length; i++) {
      n = SHIM_FN[i];
      try { if (typeof W[n] === 'undefined') { shimFns[n] = W[n] = makeShim(n); } } catch (e) { /* non-writable global */ }
    }
    for (n in objs) {
      if (!Object.prototype.hasOwnProperty.call(objs, n)) continue;
      try {
        if (W[n] === undefined || W[n] === null) {
          o = {}; ms = objs[n];
          for (i = 0; i < ms.length; i++) o[ms[i]] = makeShim(n + '.' + ms[i]);
          o.__gxShim = true;
          shimObjs[n] = W[n] = o;
        }
      } catch (e) { /* non-writable global */ }
    }
  }

  function pendingShims() {
    var out = {}, i;
    for (i = 0; i < shimQ.length; i++) out[shimQ[i].k] = (out[shimQ[i].k] || 0) + 1;
    return out;
  }

  // Replays, in call order, every queued call whose real target now exists; the rest stay queued.
  function replayShims() {
    if (!shimQ.length) return;
    var keep = [], done = {}, i, e, parts, target, fn, ready;
    for (i = 0; i < shimQ.length; i++) {
      e = shimQ[i];
      parts = e.k.split('.');
      ready = false; target = null; fn = null;
      if (parts.length === 1) {
        fn = W[e.k];
        if (typeof fn === 'function' && fn !== shimFns[e.k] && !fn.__gxShim) { target = W; ready = true; }
      } else {
        target = W[parts[0]];
        if (target && target !== shimObjs[parts[0]] && !target.__gxShim) {
          fn = target[parts[1]];
          if (typeof fn === 'function') ready = true;
          else { log('warn', e.k + ': element mounted without this method, call dropped'); api.shims.dropped += 1; continue; }
        }
      }
      if (!ready) { keep.push(e); continue; }
      try { fn.apply(target, e.a); api.shims.replayed += 1; done[e.k] = (done[e.k] || 0) + 1; }
      catch (x) { log('error', e.k + ': replayed call threw', x); }
    }
    shimQ.length = 0;
    for (i = 0; i < keep.length; i++) shimQ.push(keep[i]);
    for (i in done) if (Object.prototype.hasOwnProperty.call(done, i)) log('info', i + ': ' + done[i] + ' queued call(s) replayed');
  }

  function replaySoon() {
    for (var i = 0; i < REPLAY_LATER_MS.length; i++) setTimeout(replayShims, REPLAY_LATER_MS[i]);
  }

  function fetchFirst(urls, cacheMode) {
    var i = 0, lastErr = null;
    function next() {
      if (i >= urls.length) return Promise.reject(lastErr || new Error('no source'));
      var url = urls[i++];
      return fetch(url, { cache: cacheMode, credentials: 'omit', mode: 'cors' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + url);
        return r.text();
      }).catch(function (e) {
        lastErr = e;
        if (i < urls.length) log('warn', 'source failed, trying fallback: ' + url, String(e && e.message || e));
        return next();
      });
    }
    return next();
  }

  function getManifest() {
    if (!manifestP) {
      var urls = LOCAL ? [LOCAL + 'manifest.json'] : [CDN + channel + '/manifest.json', RAW + channel + '/manifest.json'];
      var pre = W.__gxElMan;
      if (pre) W.__gxElMan = null;
      var textP = !LOCAL && channel === 'main' && pre && typeof pre.then === 'function'
        ? pre.then(function (t) { if (typeof t !== 'string' || !t) throw new Error('empty prefetch'); return t; })
          .catch(function () { return fetchFirst(urls, 'no-cache'); })
        : fetchFirst(urls, 'no-cache');
      manifestP = textP.then(function (text) {
        var m = JSON.parse(text);
        if (!m || typeof m.elements !== 'object') throw new Error('manifest has no elements');
        api.manifest = m;
        return m;
      });
      manifestP.catch(function () { manifestP = null; });
    }
    return manifestP;
  }

  function getBody(entry) {
    var key = entry.commit + '/' + entry.path;
    if (!bodies[key]) {
      var urls = LOCAL ? [LOCAL + entry.path + '?c=' + entry.commit]
        : [CDN + entry.commit + '/' + entry.path, RAW + entry.commit + '/' + entry.path];
      bodies[key] = fetchFirst(urls, LOCAL ? 'no-store' : 'default');
      bodies[key].catch(function () { delete bodies[key]; });
    }
    return bodies[key];
  }

  function scan() {
    var list = D.querySelectorAll('[data-gx-el]:not([data-gx-state])');
    for (var i = 0; i < list.length; i++) mount(list[i]);
    replayShims();
  }

  function mount(ph) {
    var name = ph.getAttribute('data-gx-el');
    var t0 = now();
    ph.setAttribute('data-gx-state', 'loading');
    getManifest().then(function (m) {
      var entry = Object.prototype.hasOwnProperty.call(m.elements, name) ? m.elements[name] : null;
      if (!entry) throw new Error('element "' + name + '" is not in the manifest (' + channel + ')');
      if (!SAFE_SHA.test(String(entry.commit)) || !SAFE_PATH.test(String(entry.path))) throw new Error('bad manifest entry for ' + name);
      return getBody(entry).then(function (html) { return { entry: entry, html: html }; });
    }).then(function (res) {
      if (!isConnected(ph)) { log('info', name + ': placeholder left the page before mount (element re-rendered), skipped'); return; }
      inject(ph, res.html, function () {
        var ms = Math.round(now() - t0);
        var rec = api.mounted[name] || { count: 0 };
        rec.commit = res.entry.commit;
        rec.ms = ms;
        rec.at = new Date().toISOString();
        rec.count += 1;
        api.mounted[name] = rec;
        log('info', name + ' @' + res.entry.commit.slice(0, 7) + (channel !== 'main' ? ' [' + channel + ']' : '') +
          (LOCAL ? ' [local]' : '') + ' mounted in ' + ms + ' ms');
        replayShims();
        replaySoon();
        try {
          W.dispatchEvent(new CustomEvent('gx:el-mounted', { detail: { name: name, commit: res.entry.commit, channel: channel } }));
        } catch (e) { /* old browser */ }
      });
    }).catch(function (e) {
      api.errors.push({ name: name, error: String(e && e.message || e), at: new Date().toISOString() });
      log('error', name + ' could not be loaded', e);
      if (ph.hasAttribute('data-gx-auto')) { if (ph.parentNode) ph.parentNode.removeChild(ph); return; }   // kendiliginden kurulan: sessiz
      if (isConnected(ph)) {
        ph.setAttribute('data-gx-state', 'error');
        ph.hidden = false;
        ph.style.cssText = 'padding:12px 14px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;' +
          'border-radius:10px;font:13px/1.4 Inter,system-ui,sans-serif';
        ph.textContent = 'This component could not be loaded. Please refresh the page.';
      }
    });
  }

  // Markup goes in first (scripts inert), then scripts run in order: same shape as the element being parsed in place.
  function inject(ph, html, done) {
    var nm = '';
    try { nm = String(ph.getAttribute('data-gx-el') || '').replace(/[^A-Za-z0-9_-]/g, ''); } catch (e) { nm = ''; }
    var tpl = D.createElement('template');
    tpl.innerHTML = html;
    var frag = tpl.content;
    var scripts = Array.prototype.slice.call(frag.querySelectorAll('script'));
    ph.parentNode.replaceChild(frag, ph);
    runScripts(scripts, 0, done, nm);
  }

  function runScripts(list, i, done, nm) {
    for (; i < list.length; i++) {
      var old = list[i];
      if (!old.parentNode) continue;
      if (!JS_TYPE.test((old.getAttribute('type') || '').trim())) continue;
      var s = D.createElement('script');
      for (var a = 0; a < old.attributes.length; a++) s.setAttribute(old.attributes[a].name, old.attributes[a].value);
      if (old.hasAttribute('src')) {
        if (old.hasAttribute('async') || old.hasAttribute('defer')) { old.parentNode.replaceChild(s, old); continue; }
        waitFor(s, list, i, done, nm);
        old.parentNode.replaceChild(s, old);
        return;
      }
      // GX-NAVLOG: hata / gezinme yiginlarinda <anonymous> yerine element adi gorunsun
      s.text = old.text + (nm ? '\n//# sourceURL=gx-el/' + nm + '-' + i + '.js' : '');
      old.parentNode.replaceChild(s, old);
    }
    if (done) done();
  }

  function waitFor(s, list, i, done, nm) {
    var fired = false, timer = null;
    function go() {
      if (fired) return;
      fired = true;
      if (timer) clearTimeout(timer);
      runScripts(list, i + 1, done, nm);
    }
    s.onload = go;
    s.onerror = function () { log('warn', 'external script failed, continuing: ' + s.src); go(); };
    timer = setTimeout(function () { log('warn', 'external script slow (>' + EXT_TIMEOUT_MS / 1000 + ' s), continuing: ' + s.src); go(); }, EXT_TIMEOUT_MS);
  }

  // LANG-TR (17.11.2026): Bubble'da yer tutucusu OLMAYAN, sayfa yoluna gore kendiliginden kurulan elementler (stub yapistirmak
  // gerekmez). Yalniz kanalin manifestinde varsa kurulur; yoksa sessizce hicbir sey yapmaz (manifestten silmek = kapatmak).
  // GUIDE-UX (24.11.2026, SEO-UX): rehber / uygulama sayfalari (/guides/<slug>, /apps/<slug>) icin calisma aninda duzeltmeler.
  var AUTO = [{ name: 'lang-tr', path: /^\/(version-test\/)?app(\/|$)/ },
              { name: 'guide-ux', path: /^\/(version-test\/)?(guides|apps)\/[^\/?#.]+\/?$/ },
              // HOME-SEO (01.12.2026): ana sayfa başlık / açıklama yedeği (yalnız boş ya da eski metinse yazar)
              { name: 'home-seo', path: /^\/(version-test\/?)?$/ },
              // SETUP-VEIL (03.12.2026): "Use this template" ile gelen ziyaretçi /app yüklenirken beyaz ekran yerine "Setting up <şablon>" görür.
              // q = adresteki parametre koşulu (yalnız şablondan gelişte kurulur, öbür /app açılışları dosyayı istemez)
              { name: 'setup-veil', path: /^\/(version-test\/)?app(\/|$)/, q: /[?&]use_template=[A-Za-z0-9_-]+/ },
              // LOGIN-NEXT (04.12.2026): /login'de kayıttan sonra boş kalan sayfadan uygulamaya geçirir, kurulumdan geleni bilgilendirir
              { name: 'login-next', path: /^\/(version-test\/)?login\/?$/ }];
  var autoDone = {};
  function autoMount() {
    var want = [], i;
    for (i = 0; i < AUTO.length; i++) {
      try {
        if (!autoDone[AUTO[i].name] && AUTO[i].path.test(location.pathname || '') && (!AUTO[i].q || AUTO[i].q.test(location.search || ''))) want.push(AUTO[i]);
      } catch (e) { /* no location */ }
    }
    if (!want.length) return;
    getManifest().then(function (m) {
      for (var j = 0; j < want.length; j++) {
        var a = want[j];
        if (autoDone[a.name] || !Object.prototype.hasOwnProperty.call(m.elements, a.name)) continue;
        autoDone[a.name] = true;
        if (D.querySelector('[data-gx-el="' + a.name + '"]') || api.mounted[a.name]) continue;
        var ph = D.createElement('div');
        ph.setAttribute('data-gx-el', a.name);
        ph.hidden = true;
        ph.setAttribute('data-gx-auto', '1');
        D.body.appendChild(ph);
        mount(ph);
      }
    }).catch(function () { /* manifest error is logged by the element mounts */ });
  }
  api.auto = autoMount;

  // TR-ORTU (06.12.2026, Saltuk: "ilk acilirken farkli header tipleri gelip gidiyor"): Turkce secilen /app acilisinda sayfa
  // once Ingilizce cizilip lang-tr gelince Turkceye donuyordu (My Workspace -> Calisma Alanim, Add Table -> Tablo Ekle...).
  // Dil karari lang-tr'nin pick() ile ayni (?lang= > gx_lang > saat dilimi). Turkce ise govde lang-tr ilk cevirisini bitirene
  // dek gorunmez (lang-tr 'gx-tr-ortu' sinifini kaldirir); en cok TR_ORTU_MS. Manifestte lang-tr yoksa hemen acilir.
  // Sablondan gelis (use_template, SETUP-VEIL kendi perdesini gosterir) ortulmez. Kapatma: window.__gxNoTrOrtu = true.
  var TR_ORTU_MS = 1800;
  function trOrtuAc() { try { D.documentElement.classList.remove('gx-tr-ortu'); } catch (e) { /* ignore */ } }
  (function trOrtu() {
    try {
      if (W.__gxNoTrOrtu || !/^\/(version-test\/)?app(\/|$)/.test(location.pathname || '') || /[?&]use_template=/.test(location.search || '')) return;
      var q = /[?&]lang=(tr|en)(?:&|#|$)/i.exec(location.search || ''), v = q ? q[1].toLowerCase() : null;
      if (!v) { try { v = localStorage.getItem('gx_lang'); } catch (e) { v = null; } }
      if (v !== 'tr' && v !== 'en') {
        var tz = '';
        try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { tz = ''; }
        v = tz === 'Europe/Istanbul' || tz === 'Asia/Istanbul' ? 'tr' : 'en';
      }
      if (v !== 'tr' || (W.__gxTr && W.__gxTr.observer)) return;   // lang-tr zaten calisiyor
      var st = D.createElement('style');
      st.setAttribute('data-gx-tr-ortu', '1');
      st.textContent = 'html.gx-tr-ortu body{opacity:0!important}';
      (D.head || D.documentElement).appendChild(st);
      D.documentElement.classList.add('gx-tr-ortu');
      setTimeout(trOrtuAc, TR_ORTU_MS);
      getManifest().then(function (m) { if (!Object.prototype.hasOwnProperty.call(m.elements, 'lang-tr')) trOrtuAc(); }, trOrtuAc);
    } catch (e) { trOrtuAc(); }
  })();
  api.trOrtuAc = trOrtuAc;

  // GX-NAVLOG (16.12.2026, Saltuk: "giris yapinca workspace birkac kez yenileniyor"): /app'te her tam yuklemeyi ve adres
  // degisimini, onu baslatan kodla birlikte kaydeder (Navigation API 'navigate' olayi, cagiranin yigini). Sayfayi degistirmez.
  // Okuma: konsolda copy(__gxEl.navlog()) -> panoya; temizleme: __gxEl.navlog.clear(). Sekmede kalir (sessionStorage gx_navlog,
  // en cok 40 kayit, 30 dk). NAV- = tam yukleme, url- = yenilemesiz adres degisimi; 'bubble' = Bubble is akisi (WorkflowEngine).
  (function navlog() {
    var KEY = 'gx_navlog';
    function rd() { try { var L = JSON.parse(sessionStorage.getItem(KEY) || '[]'); return Array.isArray(L) ? L : []; } catch (e) { return []; } }
    function wr(L) { try { sessionStorage.setItem(KEY, JSON.stringify(L.slice(-40))); } catch (e) { /* ignore */ } }
    function add(o) {
      var cut = Date.now() - 1800000, L = rd().filter(function (x) { return x && x.at > cut; });
      o.at = Date.now(); L.push(o); wr(L);
    }
    function short(u) { try { return String(u || '').replace(location.origin, ''); } catch (e) { return ''; } }
    function stk() {
      try {
        return String(new Error().stack || '').split('\n').slice(3, 9).map(function (x) {
          return x.trim().replace(/^at /, '').replace(/https?:\/\/[^\s)]*\/package\/run_js\/[^\s):]*/g, 'bubble').slice(0, 110);
        });
      } catch (e) { return []; }
    }
    api.navlog = function () {
      var L = rd(), t0 = L.length ? L[0].at : 0;
      return L.map(function (x) {
        return '+' + ((x.at - t0) / 1000).toFixed(1) + 's ' + x.k + ' ' + (x.to || '') + (x.s && x.s.length ? '\n    ' + x.s.join('\n    ') : '');
      }).join('\n');
    };
    api.navlog.clear = function () { wr([]); };
    api.navlog.add = function (k, to) { try { add({ k: String(k), to: String(to || ''), s: [] }); } catch (e) { /* ignore */ } };
    if (!/^\/(version-test\/)?app(\/|$)/.test(location.pathname || '')) return;
    var ne = null;
    try { ne = performance.getEntriesByType('navigation')[0]; } catch (e) { ne = null; }
    add({ k: 'LOAD(' + (ne && ne.type ? ne.type : '?') + ') ch=' + channel, to: short(location.href), s: [] });
    try {
      if (W.navigation && W.navigation.addEventListener) {
        W.navigation.addEventListener('navigate', function (e) {
          var d = e.destination || {};
          add({ k: (d.sameDocument ? 'url-' : 'NAV-') + e.navigationType + (e.userInitiated ? '(user)' : ''), to: short(d.url), s: stk() });
        });
      }
    } catch (e) { /* ignore */ }
    try { W.addEventListener('pagehide', function () { add({ k: 'unload', to: '', s: [] }); }); } catch (e) { /* ignore */ }
  })();

  // APP-VEIL (16.12.2026, Saltuk: "app'te ilk giriste sayfa yuklenene kadar workspace alani 2-3 sn bos gorunuyor"):
  // /app acilisinda bos calisma alani yerine logodan canlanan dalga + ne oldugunu soyleyen cumle (gaia-ux ilke 1).
  // Kalkar: sayfadaki Gaia elementleri kurulup (yuklenen placeholder kalmayinca) tablo satiri ya da bos durum karti
  // cizilince; tablo yoksa architect / templates-button kurulunca; 16.12'den beri sabit VEIL_MS (3 sn). html'e baglanir (TR-ORTU body'yi gizler).
  // Ilk surum (16.12) yalniz dev kanalindaydi; ayni gun herkese acildi (loader kanaldan bagimsiz @main'den gelir).
  // Elle ac: localStorage gx_app_veil = '1'; kapat: '0' ya da window.__gxNoAppVeil = true. 16.12.2026'dan beri herkese acik.
  var VEIL_MS = 3000;   // 16.12.2026 Saltuk: sabit 3 sn (kendi ve baska hesaplarda denedi); hazir sinyali yalniz tani (readyAt)
  (function appVeil() {
    var v, msgEl, srEl, rot, t0 = now(), closed = false, k = 0, poll = null, sawEl = false, okTicks = 0;
    function flag() { try { return localStorage.getItem('gx_app_veil'); } catch (e) { return null; } }
    try {
      if (W.__gxNoAppVeil || W.top !== W || !/^\/(version-test\/)?app(\/|$)/.test(location.pathname || '') ||
          /[?&]use_template=/.test(location.search || '')) return;
      var f = flag(), VEIL_ON = f !== '0';   // 16.12.2026 Saltuk: herkese acik (kisisel kapatma: gx_app_veil = '0')
      if (!VEIL_ON) return;
    } catch (e) { return; }
    var tr = D.documentElement.classList.contains('gx-tr-ortu') || /^tr/i.test(D.documentElement.lang || '');
    try { var lv = localStorage.getItem('gx_lang'); if (lv === 'tr' || lv === 'en') tr = lv === 'tr'; } catch (e) { /* ignore */ }
    var MSG = tr ? ['\u00c7al\u0131\u015fma alan\u0131n\u0131z a\u00e7\u0131l\u0131yor', 'Verileriniz y\u00fckleniyor', 'Neredeyse haz\u0131r']
                 : ['Opening your workspace', 'Loading your data', 'Almost ready'];
    var CSS = '#gx-app-veil{position:fixed;inset:0;z-index:2147483000;background:#fff;display:flex;flex-direction:column;' +
      'align-items:center;justify-content:center;gap:18px;opacity:1;transition:opacity .28s ease;font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif}' +
      '#gx-app-veil.out{opacity:0;pointer-events:none}' +
      '#gx-app-veil .v-bar{position:absolute;left:0;top:0;height:2px;width:0;background:#6366f1;animation:gxv-bar 3.2s cubic-bezier(.1,.6,.2,1) forwards}' +
      '#gx-app-veil.done .v-bar{animation:none;width:100%;transition:width .2s ease}' +
      '@keyframes gxv-bar{to{width:86%}}' +
      '#gx-app-veil svg{width:112px;height:112px;display:block}' +
      '#gx-app-veil .v-rise{transform:translateY(150px);animation:gxv-rise 2.6s cubic-bezier(.22,.61,.36,1) .1s forwards}' +
      '#gx-app-veil.done .v-rise{animation:none;transform:translateY(40px);transition:transform .35s ease}' +
      '@keyframes gxv-rise{to{transform:translateY(96px)}}' +
      '#gx-app-veil .v-w{animation:gxv-x linear infinite}#gx-app-veil .v-a{animation-duration:3.8s}' +
      '#gx-app-veil .v-b{animation-duration:2.7s;animation-direction:reverse}' +
      '@keyframes gxv-x{from{transform:translateX(-200px)}to{transform:translateX(0)}}' +
      '#gx-app-veil .v-word{font:600 30px/1 Inter,system-ui,sans-serif;letter-spacing:.06em;fill:#161d1d}' +
      '#gx-app-veil .v-msg{min-height:22px;font-size:14px;font-weight:500;color:#475569;display:flex;justify-content:center}' +
      '#gx-app-veil .v-msg span{display:inline-block;white-space:pre;animation:gxv-ch .32s ease both}' +
      '@keyframes gxv-ch{from{opacity:0;transform:translateY(5px);filter:blur(5px)}to{opacity:1;transform:none;filter:none}}' +
      '#gx-app-veil .v-sr{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}' +
      '@media (prefers-reduced-motion:reduce){#gx-app-veil .v-w,#gx-app-veil .v-rise,#gx-app-veil .v-bar,#gx-app-veil .v-msg span{animation:none!important}' +
      '#gx-app-veil .v-rise{transform:translateY(96px)}#gx-app-veil .v-bar{width:60%}}';
    var SVG = '<svg viewBox="0 0 200 200" aria-hidden="true"><defs><clipPath id="gxvClip"><circle cx="100" cy="100" r="96"/></clipPath></defs>' +
      '<circle cx="100" cy="100" r="96" fill="#ededed"/><g clip-path="url(#gxvClip)">' +
      '<g class="v-rise"><g class="v-w v-a"><path fill="#e0e0e0" d="M0 12 C50 0 50 0 100 12 S150 24 200 12 S250 0 300 12 S350 24 400 12 L400 260 L0 260 Z"/></g></g>' +
      '<g class="v-rise" style="animation-delay:.25s"><g class="v-w v-b"><path fill="#a6a6a6" d="M0 22 C50 8 50 8 100 22 S150 36 200 22 S250 8 300 22 S350 36 400 22 L400 270 L0 270 Z"/></g></g>' +
      '</g><text class="v-word" x="100" y="112" text-anchor="middle">GAIA</text></svg>';
    function say(t) {   // TextMorph: harf harf bulaniktan netlesir; ekran okuyucu cumleyi bir kez duyar
      if (!msgEl) return;
      msgEl.textContent = '';
      for (var i = 0; i < t.length; i++) {
        var s = D.createElement('span'); s.textContent = t.charAt(i); s.style.animationDelay = (i * 30) + 'ms'; msgEl.appendChild(s);
      }
      srEl.textContent = t;
    }
    function close(why) {
      if (closed) return; closed = true;
      clearInterval(rot); if (poll) clearInterval(poll);
      api.appVeil.closedAt = Math.round(now() - t0); api.appVeil.why = why;
      veilTrace(why);
      if (!v) return;
      v.classList.add('done');
      setTimeout(function () { v.classList.add('out'); }, 260);
      setTimeout(function () { if (v.parentNode) v.parentNode.removeChild(v); }, 600);
    }
    // VEIL-IZ (16.12.2026, Saltuk: "ortu 2-3 sn bekledi, yine tablonun duzelmesini gordum"): ortu kalkarken kabugun durumu ve
    // sonraki 12 sn'de tablo kutusunun her kaymasi navlog'a yazilir (copy(__gxEl.navlog())). Sayfayi degistirmez.
    function shellState() {
      var o = W.octo, R = o && o._rail, M = R && R.M, d = null, c = null, out = [];
      try { d = o && o._wsbar && o._wsbar.diag ? o._wsbar.diag() : null; } catch (e) { d = null; }
      try { c = R && R.readCtx ? R.readCtx() : null; } catch (e) { c = null; }
      out.push('ready=' + ready());
      out.push('rail=' + (M ? (M.armed ? 'a' : '-') + (M.mounted ? 'm' : '-') + (M.yielded ? 'y' : '-') : 'none'));
      try { if (R && R.home) out.push('home'); } catch (e) { /* ignore */ }
      if (d) { out.push('pre=' + d.pre); var dk = d.wsh && d.wsh.dock; if (dk) out.push('dock=' + (dk.want ? 'w' : '-') + (dk.on ? 'o' : '-')); }
      out.push('ctx=' + (c && c.key ? String(c.key).slice(0, 12) : '-'));
      try { out.push('own=' + owner() + ' scr=' + screenSet()); } catch (e) { /* ignore */ }
      return out.join(' ');
    }
    function twKey() {
      var tw = D.getElementById('dynamic-table-wrapper'), b = tw && tw.getClientRects().length ? tw.getBoundingClientRect() : null;
      return b ? Math.round(b.left) + ',' + Math.round(b.top) + ',' + Math.round(b.width) : '-';
    }
    // tablonun sagindaki (ve ustundeki) gorunur dugum: kaymaya ne sebep oldu
    function nbAt(x, y) {
      try {
        if (x < 0 || y < 0 || x >= W.innerWidth || y >= W.innerHeight) return '';
        var el = D.elementFromPoint(x, y), out = '';
        for (var i = 0; el && i < 6 && !out; i++, el = el.parentElement) {
          var g = el.getAttribute && el.getAttribute('data-gx-el');
          if (g) out = 'el:' + g;
          else if (el.id) out = '#' + String(el.id).slice(0, 30);
          else if (typeof el.className === 'string' && /octo|gx|gad|dt-/.test(el.className)) out = '.' + el.className.split(/\s+/).filter(function (c) { return /octo|gx|gad|dt-/.test(c); })[0];
        }
        return out || '?';
      } catch (e) { return ''; }
    }
    function nb() {
      var tw = D.getElementById('dynamic-table-wrapper'), b = tw && tw.getClientRects().length ? tw.getBoundingClientRect() : null;
      if (!b) return '';
      return ' R=' + nbAt(Math.round(b.right) + 30, Math.round(b.top) + 120) + ' T=' + nbAt(Math.round(b.left) + 60, Math.round(b.top) - 20);
    }
    function veilTrace(why) {
      var nl = api.navlog && api.navlog.add;
      if (!nl) return;
      nl('VEIL ' + why + ' ' + Math.round(now() - t0) + 'ms ' + shellState(), 'tw=' + twKey() + nb());
      var last = twKey(), n = 0, tc = now();
      var iv = setInterval(function () {
        var k = twKey();
        if (k !== last && n < 8) { n++; nl('SHIFT +' + Math.round(now() - tc) + 'ms ' + shellState(), 'tw=' + k + nb()); last = k; }
        if (now() - tc > 12000) clearInterval(iv);
      }, 100);
    }
    function pending() {
      return D.querySelectorAll('[data-gx-el]:not([data-gx-auto]):not([data-gx-state]),[data-gx-el][data-gx-state="loading"]:not([data-gx-auto])').length;
    }
    // 0 = bekle, 1 = hazir, 2 = tablo kurulu ama gizli (yeni / misafir calisma alani: ekranda Architect sablonlari var)
    function ready() {
      if (!sawEl || pending()) return 0;
      if (!api.mounted.table) return 1;
      // satir var / alan yok ya da hata karti (#dt-empty-state, id) / alanlar var kayit yok (ilk kosu seridi)
      if (D.querySelector('.handsontable .htCore tbody tr,#dt-empty-state.is-visible:not(.is-loading),#dt-empty-state.is-error,#dt-first-run-banner')) return 1;
      var tw = D.getElementById('dynamic-table-wrapper');
      if (tw && !tw.getClientRects().length) return 2;
      return 0;
    }
    api.appVeil = { on: true, close: close };
    try {
      var st = D.createElement('style'); st.setAttribute('data-gx-app-veil', '1'); st.textContent = CSS;
      (D.head || D.documentElement).appendChild(st);
      v = D.createElement('div'); v.id = 'gx-app-veil'; v.setAttribute('role', 'status'); v.setAttribute('aria-live', 'polite');
      v.innerHTML = '<div class="v-bar"></div>' + SVG + '<div class="v-msg" aria-hidden="true"></div><span class="v-sr"></span>';
      msgEl = v.querySelector('.v-msg'); srEl = v.querySelector('.v-sr');
      D.documentElement.appendChild(v);
      say(MSG[0]);
      rot = setInterval(function () { k = Math.min(k + 1, MSG.length - 1); say(MSG[k]); if (k === MSG.length - 1) clearInterval(rot); }, 1000);
    } catch (e) { close('error'); return; }
    W.addEventListener('gx:el-mounted', function (e) {
      var n = e && e.detail && e.detail.name;
      if (n === 'table' || n === 'architect' || n === 'templates-button' || n === 'form') sawEl = true;
    });
    // Ayni sekmede 15 sn icinde yeniden yukleme (misafir / yeni calisma alani 2-5 kez yonlenir): sabit 3 sn bastan
    // baslamasin, sayfa hazir olunca kalksin (yine en cok VEIL_MS). Ilk acilista hazir sinyali yalniz tani.
    var again = false;
    try { var p0 = +sessionStorage.getItem('gx_veil_t0') || 0; again = !!p0 && Date.now() - p0 < 15000; if (!again) sessionStorage.setItem('gx_veil_t0', String(Date.now())); } catch (e) { /* ignore */ }
    api.appVeil.again = again;
    // Tani: sayfa ne zaman hazir oldu (__gxEl.appVeil.readyAt, ms; 'no-table' = tablo gizli).
    poll = setInterval(function () {
      if (closed) return;
      var r = ready();
      okTicks = r ? okTicks + 1 : 0;
      if (okTicks >= (r === 2 ? 5 : 2)) {
        api.appVeil.readyAt = Math.round(now() - t0); api.appVeil.readyKind = r === 2 ? 'no-table' : 'ready';
        clearInterval(poll); poll = null;
        if (again) close('ready-again');
      }
    }, 150);
    // APP-SETTLE (16.12.2026, Saltuk: "ustteki sekme seridi sola kaydi, tablo tertemiz ve tek duze acilmiyor"): kabugun rayi
    // calisma alani verisini sunucudan bekleyip ~6 sn sonra kurulur (once yatay serit, sonra sol dok): tablo iki kez kayar.
    // Bu kipte sure alt siniri yok (Saltuk 16.12: "ekranin tamamlandigiyla alakali tetiklemeyle bitecekse saniye kisitina gerek yok"):
    // ortu sayfa SON duzenine oturunca kalkar: tablo satiri / bos durum + kabuk rayi
    // kurulu (ya da bu sayfada ray yok / Start yuzeyi) + sol dok isteniyorsa yerinde + tablo kutusu 5 tur (750 ms) kimildamadi.
    // SETTLE_MAX yalniz emniyet: sinyal hic gelmezse kullanici ortunun altinda kalmasin. 16.12.2026 aksam: butun kanallarda
    // (Saltuk ilk-tablo'da denedi: "bu kez oldu"). Eski sabit 3 sn: localStorage gx_app_veil = 'fixed'.
    var SETTLE_MAX = 15000, settle = f !== 'fixed';
    // Sayfa kimin: 1 = oturum sahibi kendi /app/<id> sayfasinda, 0 = misafir / baskasinin sayfasi, -1 = henuz belli degil
    // (Bubble /app -> /app/<id> adresini ~1,5 sn'de yazar).
    function owner() {
      try {
        var pg = W.octo && W.octo.page; if (!pg || !pg.pageUser || !pg.ids) return -1;
        var pu = String(pg.pageUser() || ''), u = String((pg.ids() || {}).user_id || '');
        if (!pu || !u) return -1;
        return pu === u ? 1 : 0;
      } catch (e) { return -1; }
    }
    // Tablo ayarinda ekran: 1 = secili, 0 = bos (Bubble calisma alanini henuz secmedi), 2 = ayarda screen_id yok (eski kurulum).
    function screenSet() {
      var L = D.querySelectorAll('#bubble-table-config'), el = L.length ? L[L.length - 1] : null;
      if (!el) return 2;
      var t = String(el.textContent || ''), m = /"screen_id"\s*:\s*(null|"([^"]*)")/.exec(t);
      if (!m) return 2;
      return m[2] ? 1 : 0;
    }
    var zeroSince = 0;
    function noSheets() {
      var o = W.octo, R = o && o._rail, M = R && R.M, n = -1;
      if (!M || !M.armed) { zeroSince = 0; return false; }
      try { var d = o._wsbar && o._wsbar.diag ? o._wsbar.diag() : null; n = d && d.chrome ? d.chrome.sheets : -1; } catch (e) { n = -1; }
      if (n !== 0) { zeroSince = 0; return false; }
      if (!zeroSince) zeroSince = now();
      return now() - zeroSince >= 2500;
    }
    function shellSettled() {
      var o = W.octo, R = o && o._rail, M = R && R.M;
      if (!M || !M.armed || M.yielded) return true;   // bu sayfada kabuk rayi yok
      try { if (R.home) return true; } catch (e) { /* ignore */ }   // tablosuz Start yuzeyi (son hal)
      var own = owner();
      if (own < 0) return false;
      // Oturum sahibi: Bubble ilk calisma alanini secip grubu yeniden cizene kadar (tablo / form ikinci kez kurulur) bekle.
      if (own === 1 && api.mounted.table && screenSet() === 0) return false;
      var d = null;
      try { d = o._wsbar && o._wsbar.diag ? o._wsbar.diag() : null; } catch (e) { d = null; }
      if (own === 0 && d && d.pre === 'guest') return true;   // misafir: ray kurulmaz, ekrandaki son hal
      if (!M.mounted) return false;
      try {
        var dk = d && d.wsh && d.wsh.dock;
        if (dk && dk.want && !dk.on) return false;   // sol dok istenmis, serit henuz tasinmadi
      } catch (e) { /* ignore */ }
      return true;
    }
    if (!settle) { setTimeout(function () { close('fixed'); }, VEIL_MS); return; }
    api.appVeil.settle = true;
    api.appVeil.state = function () { return { ready: ready(), owner: owner(), screen: screenSet(), shell: shellSettled(), ticks: sTicks, key: sKey, t: Math.round(now() - t0) }; };
    var sTicks = 0, sKey = '';
    // Bubble grubu yeniden cizdi (tablo / architect yeniden kuruldu): bastan say. prompt-builder misafirde ~0,4 sn'de bir
    // yeniden kuruluyor (16.12), duzeni etkilemiyor: sayaci sifirlamaz.
    W.addEventListener('gx:el-mounted', function (e) { var n = e && e.detail && e.detail.name; if (n === 'table' || n === 'architect') { sTicks = 0; sKey = ''; } });
    var sp = setInterval(function () {
      if (closed) { clearInterval(sp); return; }
      var r = ready();
      if (r === 2) {
        // Tablo kurulu ama gizli. Misafir / baskasinin sayfasi: son hal. Oturum sahibi: Bubble tabloyu calisma alani secilince
        // gosterir (Saltuk 16.12 kaydi: 0,8 sn'de burada kalkiyordu); yalniz menude hic calisma alani yoksa (yeni kullanici,
        // kabuk kurulduktan sonra 2,5 sn boyunca 0) son hal.
        var ow = owner();
        if (ow === 0) { close('settle-no-table'); return; }
        if (ow === 1 && noSheets()) { close('settle-no-sheets'); return; }
        sTicks = 0; sKey = ''; return;
      }
      if (r !== 1 || !shellSettled()) { sTicks = 0; sKey = ''; return; }
      var tw = D.getElementById('dynamic-table-wrapper'), b = tw && tw.getClientRects().length ? tw.getBoundingClientRect() : null;
      var key = b ? Math.round(b.left) + ',' + Math.round(b.top) + ',' + Math.round(b.width) : '-';
      sTicks = key === sKey ? sTicks + 1 : 0; sKey = key;
      if (sTicks >= 5) close('settled');
    }, 150);
    setTimeout(function () { close('settle-cap'); }, SETTLE_MAX);
  })();

  installShims();
  scan();
  setTimeout(scan, 400);
  if (D.body) autoMount(); else D.addEventListener('DOMContentLoaded', autoMount);
})(window, document);
