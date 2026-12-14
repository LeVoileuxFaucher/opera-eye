/* Opera Eye Bridge - background service worker (lecture seule) */
importScripts('config.js', 'frames.js', 'gemini.js');
/* Optionnel : cle Gemini par defaut. Absent sur un clone frais, la cle se
   saisit alors dans le popup (stockage de l'extension). */
try { importScripts('gemini-config.js'); } catch (e) { }

const CFG = self.OPERA_EYE_CONFIG;
const MAX_TEXT = 200000;
const MAX_HTML = 400000;

const ICONS = {
  on: { 16: 'icons/on16.png', 32: 'icons/on32.png', 48: 'icons/on48.png', 128: 'icons/on128.png' },
  off: { 16: 'icons/off16.png', 32: 'icons/off32.png', 48: 'icons/off48.png', 128: 'icons/off128.png' }
};

let currentVisible = null;

/* Vert = l'agent recoit le contenu complet de la page. Gris = n'importe quel autre cas. */
async function setStatus(visible, detail) {
  if (currentVisible === visible) return;
  currentVisible = visible;
  try { await chrome.action.setIcon({ path: visible ? ICONS.on : ICONS.off }); } catch (e) { }
  const label = visible
    ? 'Opera Eye - agent connecte' + (detail ? ' (' + detail + ')' : '')
    : 'Opera Eye - page non visible';
  try { await chrome.action.setTitle({ title: label }); } catch (e) { }
}

let debounceTimer = null;
let inflight = false;

function schedule(reason, delay) {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(function () {
    debounceTimer = null;
    push(reason).catch(function () {});
  }, typeof delay === 'number' ? delay : 600);
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs && tabs[0];
}

/* Injectee dans la page : ne doit referencer aucune variable externe. */
function collect() {
  const d = document;
  const cap = (s, n) => (typeof s === 'string' ? s.slice(0, n) : s);
  const attr = (sel, name) => {
    const el = d.querySelector(sel);
    const v = el ? el.getAttribute(name) : null;
    return v ? v.slice(0, 2000) : null;
  };
  const abs = (u) => {
    if (!u) return null;
    try { return new URL(u, location.href).href; } catch (e) { return null; }
  };
  const metas = {};
  const metaEls = d.querySelectorAll('meta[name], meta[property], meta[http-equiv]');
  for (let i = 0; i < metaEls.length && i < 200; i++) {
    const m = metaEls[i];
    const k = m.getAttribute('name') || m.getAttribute('property') || m.getAttribute('http-equiv');
    const v = m.getAttribute('content');
    if (k && v && !(k in metas)) metas[k] = v.slice(0, 1000);
  }
  const headings = Array.prototype.slice.call(d.querySelectorAll('h1,h2,h3'), 0, 80).map((h) => ({
    tag: h.tagName.toLowerCase(),
    text: cap((h.innerText || '').trim(), 200)
  }));
  const links = Array.prototype.slice.call(d.querySelectorAll('a[href]'), 0, 300).map((a) => ({
    text: cap((a.innerText || '').trim(), 120),
    href: abs(a.getAttribute('href'))
  })).filter((l) => !!l.href);
  const images = Array.prototype.slice.call(d.querySelectorAll('img[src]'), 0, 150).map((img) => ({
    alt: cap(img.alt || '', 200),
    src: abs(img.getAttribute('src')),
    width: img.naturalWidth,
    height: img.naturalHeight
  })).filter((x) => !!x.src);
  const forms = Array.prototype.slice.call(d.forms, 0, 20).map((f) => ({
    action: abs(f.getAttribute('action')),
    method: (f.method || 'get').toLowerCase(),
    fields: Array.prototype.slice.call(f.elements, 0, 50).map((e) => e.name || e.id || e.tagName).filter(Boolean)
  }));
  const jsonLd = [];
  const ldEls = d.querySelectorAll('script[type="application/ld+json"]');
  for (let i = 0; i < ldEls.length && i < 10; i++) {
    jsonLd.push(cap(ldEls[i].textContent || '', 20000));
  }
  const bodyText = (d.body && d.body.innerText) || '';
  const html = d.documentElement ? d.documentElement.outerHTML : '';

  /* Contenu des iframes same-origin */
  let framesText = '';
  const frameEls = d.querySelectorAll('iframe, frame');
  for (let i = 0; i < frameEls.length && i < 20; i++) {
    try {
      const doc = frameEls[i].contentDocument;
      const t = doc && doc.body ? doc.body.innerText : '';
      if (t) framesText += '\n' + t;
    } catch (e) { /* cross-origin */ }
  }

  /* Contenu des shadow roots ouverts (web components) */
  let shadowText = '';
  try {
    const all = d.querySelectorAll('*');
    for (let i = 0; i < all.length && shadowText.length < 50000; i++) {
      const sr = all[i].shadowRoot;
      if (sr && sr.textContent) shadowText += '\n' + sr.textContent;
    }
  } catch (e) { }

  const nestedText = cap((framesText + shadowText).replace(/\s+\n/g, '\n').trim(), 50000);

  return {
    url: location.href,
    title: d.title,
    urlOrigin: location.origin,
    contentType: d.contentType || null,
    lang: d.documentElement ? (d.documentElement.lang || null) : null,
    charset: d.characterSet || null,
    referrer: d.referrer || null,
    description: attr('meta[name="description"]', 'content'),
    keywords: attr('meta[name="keywords"]', 'content'),
    author: attr('meta[name="author"]', 'content'),
    canonical: abs(attr('link[rel="canonical"]', 'href')),
    favicon: abs(attr('link[rel~="icon"]', 'href')),
    metas: metas,
    jsonLd: jsonLd,
    headings: headings,
    links: links,
    images: images,
    forms: forms,
    selection: cap(String(window.getSelection() || ''), 20000),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollY: Math.round(window.scrollY || 0),
      scrollHeight: d.documentElement ? d.documentElement.scrollHeight : null,
      devicePixelRatio: window.devicePixelRatio || 1
    },
    text: bodyText.slice(0, 200000),
    textLength: bodyText.length,
    textTruncated: bodyText.length > 200000,
    nestedText: nestedText,
    nestedTextLength: nestedText.length,
    html: html.slice(0, 400000),
    htmlLength: html.length,
    htmlTruncated: html.length > 400000,
    collectedAt: new Date().toISOString()
  };
}

let lastCaptureAt = 0;

function isPdfUrl(url) {
  return !!url && /\.pdf($|[?#])/i.test(url);
}

async function uploadBinary(path, body, contentType) {
  const res = await fetch(CFG.endpoint + path, {
    method: 'POST',
    headers: { 'X-Token': CFG.token, 'Content-Type': contentType || 'application/octet-stream' },
    body: body
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

/* Pages non injectables (PDF, canvas, pages internes) : fichier PDF + capture d'ecran. */
async function collectFallbacks(tab) {
  const out = {};

  if (tab.url && /^https?:/i.test(tab.url)) {
    try {
      const res = await fetch(tab.url, { credentials: 'include', cache: 'no-store' });
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      const announced = Number(res.headers.get('content-length') || 0);
      if (res.ok && (ct.indexOf('pdf') !== -1 || isPdfUrl(tab.url)) && (!announced || announced <= 64 * 1024 * 1024)) {
        const buf = await res.arrayBuffer();
        if (buf.byteLength > 0 && buf.byteLength <= 64 * 1024 * 1024) {
          const info = await uploadBinary('/pdf', buf, 'application/pdf');
          out.pdfPath = info.path;
          out.pdfBytes = info.bytes;
        }
      }
    } catch (e) {
      out.pdfError = String((e && e.message) || e);
    }
  } else if (tab.url && /^file:\/\//i.test(tab.url) && isPdfUrl(tab.url)) {
    try {
      const u = new URL(tab.url);
      const pathname = decodeURIComponent(u.pathname).replace(/^\//, '');
      out.localPath = u.host
        ? '\\\\' + u.host + '\\' + pathname.replace(/\//g, '\\')
        : pathname.replace(/\//g, '\\');
    } catch (e) { }
  }

  const now = Date.now();
  if (now - lastCaptureAt > 1500) {
    lastCaptureAt = now;
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      const blob = await (await fetch(dataUrl)).blob();
      const info = await uploadBinary('/shot', blob, 'image/png');
      out.shotPath = info.path;
      out.shotBytes = info.bytes;
    } catch (e) {
      out.shotError = String((e && e.message) || e);
    }
  }

  return out;
}

async function push(reason) {
  if (inflight) return;
  inflight = true;
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.id) return;

    const base = {
      reason: reason || 'manual',
      tabId: tab.id,
      windowId: tab.windowId,
      url: tab.url || null,
      title: tab.title || null,
      faviconUrl: tab.favIconUrl || null,
      audible: !!tab.audible,
      muted: !!tab.mutedInfo && !!tab.mutedInfo.muted,
      incognito: !!tab.incognito,
      status: tab.status || null,
      collectedAt: new Date().toISOString()
    };

    let payload = base;
    let injected = false;
    const readable = !!tab.url && /^(https?|file|ftp):/i.test(tab.url);
    if (readable) {
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id, frameIds: [0] },
          func: collect
        });
        if (results && results[0] && results[0].result) {
          payload = Object.assign({}, base, results[0].result);
        }
        injected = true;
      } catch (err) {
        payload.injectionError = String((err && err.message) || err);
      }
    }

    /* PDF, canvas, page interne, ou page sans texte : on tente fichier + capture. */
    const noText = (payload.textLength || 0) === 0 && (payload.nestedTextLength || 0) === 0;
    if (!injected || isPdfUrl(tab.url) || noText || payload.contentType === 'application/pdf') {
      const extra = await collectFallbacks(tab);
      payload = Object.assign({}, payload, extra);
    }

    try {
      const res = await fetch(CFG.endpoint + '/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Token': CFG.token },
        body: JSON.stringify(payload)
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);

      const hasContent = (payload.textLength || 0) > 0 || !!payload.pdfPath || !!payload.localPath || !!payload.shotPath;
      await chrome.storage.local.set({
        lastPush: {
          at: Date.now(),
          ok: true,
          reason: payload.reason,
          url: payload.url,
          title: payload.title,
          textLength: payload.textLength || 0,
          kind: payload.pdfPath || payload.localPath ? 'pdf' : (payload.shotPath ? 'capture' : 'html')
        },
        visible: hasContent
      });
      await chrome.storage.local.remove('pending');
      await setStatus(hasContent);
    } catch (err) {
      await chrome.storage.local.set({
        pending: { payload: payload, reason: payload.reason },
        lastPush: { at: Date.now(), ok: false, error: String((err && err.message) || err) },
        visible: false
      });
      await setStatus(false);
      throw err;
    }
  } finally {
    inflight = false;
  }
}

async function flushPending() {
  const stored = await chrome.storage.local.get('pending');
  if (!stored.pending) return;
  try {
    const res = await fetch(CFG.endpoint + '/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Token': CFG.token },
      body: JSON.stringify(stored.pending.payload)
    });
    if (res.ok) {
      await chrome.storage.local.remove('pending');
      const payload = stored.pending.payload || {};
      const hasContent = (payload.textLength || 0) > 0 || (payload.nestedTextLength || 0) > 0 ||
        !!payload.pdfPath || !!payload.localPath || !!payload.shotPath;
      await chrome.storage.local.set({ visible: hasContent });
      await setStatus(hasContent);
    }
  } catch (e) { /* on retentera */ }
}

async function initStatus() {
  const stored = await chrome.storage.local.get('visible');
  await setStatus(stored.visible === true);
}

chrome.tabs.onActivated.addListener(function () { schedule('activated'); });
chrome.tabs.onUpdated.addListener(function (tabId, info) {
  if (info.status === 'complete' || info.url) schedule('updated');
});
chrome.windows.onFocusChanged.addListener(function () { schedule('focus'); });

chrome.alarms.create('opera-eye-refresh', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener(function (alarm) {
  if (alarm.name === 'opera-eye-refresh') {
    flushPending().catch(function () {});
    schedule('alarm', 1500);
  }
});

/* ================= Assistance de formulaire ================= */
function friendlyAiError(message) {
  if (!message) return message;
  if (/quota|429|RESOURCE_EXHAUSTED/i.test(message)) {
    return 'quota Gemini atteint, réessaie plus tard (ou change de modèle dans le popup)';
  }
  if (/delai depasse|timeout|timed out/i.test(message)) return 'délai dépassé';
  return message;
}

/* Parametres Gemini : le popup (chrome.storage) prime sur gemini-config.js. */
async function getGeminiSettings() {
  const def = self.OPERA_EYE_GEMINI || {};
  let stored = {};
  try { stored = (await chrome.storage.local.get('gemini')).gemini || {}; } catch (e) { }
  return {
    apiKey: String(stored.apiKey || def.apiKey || '').trim(),
    model: String(stored.model || def.model || __oeGemini.DEFAULT_MODEL).trim()
  };
}

/* Historique d'utilisation des modeles : le dernier utilise passe en tete du popup. */
async function noteModelUse(model) {
  const id = String(model || '').trim();
  if (!id) return;
  try {
    const stored = await chrome.storage.local.get('geminiRecentModels');
    const list = Array.isArray(stored.geminiRecentModels) ? stored.geminiRecentModels : [];
    const next = [id].concat(list.filter(function (m) { return m !== id; })).slice(0, 12);
    await chrome.storage.local.set({ geminiRecentModels: next });
  } catch (e) { }
}

/* Injectee dans chaque cadre : texte et titres de la page pour l'IA. Aucune variable externe. */
function readPageForAi(maxText) {
  const d = document;
  const headings = Array.prototype.slice.call(d.querySelectorAll('h1,h2,h3'), 0, 60)
    .map(function (h) { return (h.innerText || '').trim().slice(0, 200); })
    .filter(Boolean);
  const text = ((d.body && (d.body.innerText || d.body.textContent)) || '').replace(/\n{3,}/g, '\n\n').slice(0, maxText);
  return {
    lang: d.documentElement ? (d.documentElement.getAttribute('lang') || null) : null,
    headings: headings,
    text: text,
    selection: String(window.getSelection() || '').slice(0, 2000)
  };
}

/* Contexte complet de la page pour Gemini : cadre principal + iframes de meme origine. */
async function collectAiContext(tab, caps) {
  const out = { lang: null, headings: [], text: '', frames: [] };
  let budget = 45000;
  for (const c of caps) {
    if (budget <= 0) break;
    try {
      const limit = c.frameId === 0 ? 30000 : Math.min(8000, budget);
      const res = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [c.frameId] },
        args: [limit],
        func: readPageForAi
      });
      const r = res && res[0] && res[0].result;
      if (!r) continue;
      budget -= r.text.length;
      if (c.frameId === 0) {
        out.lang = r.lang;
        out.headings = r.headings;
        out.text = r.text;
        if (r.selection) out.selection = r.selection;
      } else if (r.text) {
        out.frames.push({ frameId: c.frameId, url: c.data && c.data.url, text: r.text });
      }
    } catch (e) { /* cadre illisible */ }
  }
  if (!out.text && caps[0] && caps[0].data) out.text = caps[0].data.text || '';
  return out;
}

/* Capture JPEG de la zone visible (optionnelle) pour le contexte visuel. */
async function captureForAi(tab) {
  try {
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 60 });
    const m = /^data:(image\/[a-z]+);base64,(.+)$/i.exec(dataUrl || '');
    return m ? { mime: m[1], data: m[2] } : null;
  } catch (e) {
    return null;
  }
}

async function setAssistState(state) {
  try { await chrome.storage.local.set({ assistState: state }); } catch (e) { }
}

/* Cadres de la page : principal + iframes de meme origine + about:blank imbriques (H5P). */
let lastFrameReport = { accepted: [], skipped: [] };
let frameOptions = { crossOrigin: false };

async function pageFrames(tabId, topUrl) {
  let frames = [];
  try {
    frames = await chrome.webNavigation.getAllFrames({ tabId: tabId });
  } catch (e) { }
  if (!frames || !frames.length) {
    lastFrameReport = { accepted: [{ frameId: 0, url: topUrl }], skipped: [] };
    return lastFrameReport.accepted;
  }
  lastFrameReport = __oeFrames.selectFrames(frames, topUrl, frameOptions);
  return lastFrameReport.accepted;
}

async function injectAssist(tabId, topUrl) {
  const frames = await pageFrames(tabId, topUrl);
  const ids = frames.map(function (f) { return f.frameId; });
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tabId, frameIds: ids },
      files: ['assist.js']
    });
    return frames;
  } catch (e) {
    /* un cadre protege fait echouer le lot : on injecte cadre par cadre */
    for (const id of ids) {
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tabId, frameIds: [id] },
          files: ['assist.js']
        });
      } catch (e2) { }
    }
    return frames;
  }
}

async function callInFrame(method, args) {
  const api = globalThis.__oeAssist;
  if (!api) return { ok: false, error: 'moteur non injecte' };
  try { return { ok: true, data: await api[method].apply(null, args) }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/* Appelle assist.js dans un cadre precis. */
async function assistCallFrame(tabId, frameId, method, args) {
  const results = await chrome.scripting.executeScript({
    target: { tabId: tabId, frameIds: [frameId] },
    args: [method, args || []],
    func: callInFrame
  });
  const r = results && results[0] && results[0].result;
  if (!r) throw new Error('aucune reponse de la page');
  if (!r.ok) throw new Error(r.error || 'echec dans la page');
  return r.data;
}

/* Appelle assist.js dans chaque cadre de meme origine et garde ceux qui repondent. */
async function assistFrames(tabId, topUrl, method, args) {
  const frames = await pageFrames(tabId, topUrl);
  const out = [];
  for (const f of frames) {
    try {
      const data = await assistCallFrame(tabId, f.frameId, method, args);
      out.push({ frameId: f.frameId, data: data });
    } catch (e) { }
  }
  return out;
}

/* Appelle assist.js dans le cadre principal (toast, etc.). */
async function assistCall(tabId, method, args) {
  return assistCallFrame(tabId, 0, method, args);
}

async function fetchProfile() {
  try {
    const res = await fetch(CFG.endpoint + '/profile', {
      headers: { 'X-Token': CFG.token },
      cache: 'no-store'
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

/* Les donnees de tiers (famille, colocataires, references) restent locales :
   elles ne sont pas envoyees au fournisseur du modele. */
function profileForAi(profile) {
  if (!profile) return null;
  try {
    const copy = JSON.parse(JSON.stringify(profile));
    delete copy.family;
    delete copy.roommates;
    delete copy.references;
    delete copy.doNotAutofill;
    return copy;
  } catch (e) {
    return null;
  }
}

/* Execution en cours (une seule a la fois) : permet l'annulation depuis le popup. */
let currentRun = null;
const HEARTBEAT_MS = 15000;

function cancelledError() { const e = new Error('interrompu'); e.cancelled = true; return e; }
function checkCancelled(run) { if (run && run.cancelled) throw cancelledError(); }

function describeAiEvent(ev) {
  switch (ev.step) {
    case 'send':
      return 'Envoi à ' + ev.model + (ev.attempt > 1 ? ' (essai ' + ev.attempt + ')' : '') + ', attente de la réponse…';
    case 'retry':
      return 'Serveur occupé (HTTP ' + ev.status + '), nouvel essai dans ' + Math.round(ev.inMs / 1000) + ' s…';
    case 'fallback':
      return 'Modèle ' + ev.from + ' introuvable, essai avec ' + ev.to + '…';
    case 'received':
      return 'Réponse reçue en ' + (ev.ms / 1000).toFixed(1) + ' s, lecture…';
    case 'parsed':
      return ev.actions + ' action(s) proposée(s)' + (ev.rejected ? ' (' + ev.rejected + ' rejetée(s))' : '') + '…';
  }
  return '';
}

async function cancelAssist() {
  const run = currentRun;
  if (run) {
    run.cancelled = true;
    try { run.controller.abort(); } catch (e) { }
  }
  /* L'etat est libere tout de suite, meme si l'execution ne repond plus. */
  await setAssistState({ phase: 'interrompu', at: Date.now(), localApplied: run ? run.localApplied : 0 });
  return { cancelled: !!run };
}

const MAX_ROUNDS = 3;          /* passes max : formulaires qui revelent de nouveaux champs */
const ROUND_DELAY_MS = 700;
const WAIT_ATTEMPTS = 6;       /* attente d'un formulaire encore en chargement */
const WAIT_MS = 700;

function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function shortHost(u) {
  try { return new URL(u).host || String(u); } catch (e) { return String(u || '').slice(0, 40); }
}

async function runAssist(instruction, includeShot, crossOrigin) {
  const startedAt = Date.now();
  const run = { cancelled: false, controller: new AbortController(), localApplied: 0, heartbeat: null };
  currentRun = run;
  frameOptions = { crossOrigin: !!crossOrigin };
  try { await chrome.storage.local.set({ assistCrossOrigin: !!crossOrigin }); } catch (e) { }
  let tab = null;
  try {
    tab = await getActiveTab();
    if (!tab || !tab.id) throw new Error('aucun onglet actif');
    if (!tab.url || !/^(https?|file):/i.test(tab.url)) throw new Error('cette page ne peut pas etre remplie');

    await setAssistState({ phase: 'lecture', at: startedAt, url: tab.url, title: tab.title || '', step: 'Lecture des cadres de la page…' });

    /* 1. Capture de tous les cadres lus ; on patiente si le formulaire se charge encore. */
    let caps = [];
    let live = null;
    for (let attempt = 0; attempt <= WAIT_ATTEMPTS; attempt++) {
      await injectAssist(tab.id, tab.url);
      checkCancelled(run);
      caps = (await assistFrames(tab.id, tab.url, 'capture', [])).filter(function (c) { return !!c.data; });
      live = __oeFrames.merge(caps);
      if (live.fields.length || live.choices.length) break;
      if (attempt < WAIT_ATTEMPTS) {
        await setAssistState({
          phase: 'lecture', at: Date.now(), url: tab.url, title: tab.title || '',
          step: 'Attente du chargement du formulaire… (' + (attempt + 1) + '/' + WAIT_ATTEMPTS + ')'
        });
        await sleep(WAIT_MS);
        checkCancelled(run);
      }
    }
    if (!caps.length) throw new Error('impossible de lire cette page');
    if (!live.fields.length && !live.choices.length) {
      const read = caps.map(function (c) {
        return 'cadre ' + c.frameId + ' : ' + ((c.data.fields || []).length + (c.data.choices || []).length);
      }).join(', ');
      const skipped = (lastFrameReport.skipped || []).slice(0, 4).map(function (f) {
        return shortHost(f.url) + ' (' + f.reason + ')';
      }).join(', ');
      throw new Error('aucun formulaire à remplir détecté sur cette page (recherche, menus, fichiers et champs sensibles ignorés).' +
        '\nCadres lus -> ' + read +
        (skipped ? '\nCadres ignorés -> ' + skipped : '') +
        (skipped && !crossOrigin ? '\nSi le formulaire est intégré depuis un autre site, coche « Inclure les formulaires intégrés d\'autres domaines ».' : ''));
    }

    const profile = await fetchProfile();

    const known = new Set();
    const counts = { fields: 0, choices: 0 };
    let localTotal = 0;
    let aiAppliedTotal = 0;
    let aiSkippedTotal = 0;
    let aiError = null;
    let rounds = 0;
    const notes = [];
    const crossHosts = new Set();
    let aiStartedAt = Date.now();
    let lastStep = '';
    let lastExtra = {};
    let pending = 0;

    const aiState = function (step, extra) {
      if (run.cancelled) return Promise.resolve();
      lastStep = step;
      lastExtra = extra || {};
      return setAssistState(Object.assign({
        phase: 'assistant', at: Date.now(), aiStartedAt: aiStartedAt, url: tab.url, title: tab.title || '',
        localApplied: localTotal, remaining: pending, step: step, round: rounds
      }, extra || {}));
    };

    for (let round = 1; round <= MAX_ROUNDS; round++) {
      if (round > 1) {
        await setAssistState({
          phase: 'remplissage', at: Date.now(), url: tab.url, title: tab.title || '',
          step: 'Tour ' + round + ' : recherche de nouveaux champs…', localApplied: localTotal, remaining: 0
        });
        await sleep(ROUND_DELAY_MS);
        checkCancelled(run);
        await injectAssist(tab.id, tab.url);
        caps = (await assistFrames(tab.id, tab.url, 'capture', [{ keepUndo: true }])).filter(function (c) { return !!c.data; });
        live = __oeFrames.merge(caps);
      }

      /* Signatures stables (sans id) pour reconnaitre les champs deja traites aux tours precedents. */
      const knownBefore = new Set(known);
      const seen = {};
      const sigOf = function (key) { seen[key] = (seen[key] || 0) + 1; return key + '#' + seen[key]; };
      const fieldSig = new Map();
      live.fields.forEach(function (f) {
        fieldSig.set(f.id, sigOf(['f', f.tag, f.type, f.name, f.label, f.placeholder, f.context || ''].join('|')));
      });
      const choiceSig = new Map();
      live.choices.forEach(function (c) {
        choiceSig.set(c.id, sigOf(['c', c.kind, c.question, (c.options || []).map(function (o) { return o.label; }).join(',')].join('|')));
      });
      const fresh = function (sigMap, id) { return !knownBefore.has(sigMap.get(id)); };
      if (round > 1 &&
          !live.fields.some(function (f) { return fresh(fieldSig, f.id); }) &&
          !live.choices.some(function (c) { return fresh(choiceSig, c.id); })) break;
      rounds = round; /* ce tour apporte vraiment du nouveau */
      fieldSig.forEach(function (v) { known.add(v); });
      choiceSig.forEach(function (v) { known.add(v); });

      caps.forEach(function (c) {
        const fr = (lastFrameReport.accepted || []).find(function (x) { return x.frameId === c.frameId; });
        if (fr && fr.crossOrigin && ((c.data.fields || []).length + (c.data.choices || []).length)) crossHosts.add(shortHost(fr.url));
      });

      /* 2. Remplissage deterministe local, cadre par cadre. */
      let appliedIds = [];
      if (profile) {
        const parts = [];
        for (const c of caps) {
          try {
            const r = await assistCallFrame(tab.id, c.frameId, 'autofill', [profile, instruction || '', round > 1]);
            appliedIds = appliedIds.concat((r.applied || []).map(function (id) { return 'f' + c.frameId + '-' + id; }));
            parts.push({ frameId: c.frameId, data: r.schema || c.data });
          } catch (e) {
            parts.push(c);
          }
        }
        live = __oeFrames.merge(parts);
      }
      localTotal += appliedIds.length;
      run.localApplied = localTotal;
      checkCancelled(run);

      const tally = function (ids) {
        (ids || []).forEach(function (id) {
          if (live.fieldIds.has(id)) counts.fields++;
          else if (live.choiceIds.has(id)) counts.choices++;
        });
      };
      tally(appliedIds);

      const appliedSet = new Set(appliedIds);
      const remainingFields = live.fields.filter(function (f) { return !appliedSet.has(f.id) && (round === 1 || fresh(fieldSig, f.id)); });
      const remainingChoices = live.choices.filter(function (c) { return !appliedSet.has(c.id) && (round === 1 || fresh(choiceSig, c.id)); });
      pending = remainingFields.length + remainingChoices.length;

      await setAssistState({
        phase: 'remplissage', at: Date.now(), url: tab.url, title: tab.title || '',
        step: 'Remplissage local terminé', localApplied: localTotal, remaining: pending
      });

      /* 3. Etape IA pour ce qui reste (consigne, questions, textes libres). */
      let ai = null;
      if (pending > 0) {
        aiStartedAt = Date.now();
        /* Pas de limite de temps : ce signal de vie garde le popup a jour (et le service worker actif)
           pendant une longue attente ; seul le bouton Arreter coupe la requete. */
        run.heartbeat = setInterval(function () { aiState(lastStep, lastExtra).catch(function () { }); }, HEARTBEAT_MS);
        try {
          await aiState('Préparation de la requête…');
          const gem = await getGeminiSettings();
          if (!gem.apiKey) throw new Error('clé API Gemini absente : colle-la dans la section « Gemini » du popup');

          await aiState('Lecture du texte de la page…');
          const pageCtx = await collectAiContext(tab, caps);
          checkCancelled(run);
          let shot = null;
          if (includeShot) {
            await aiState("Capture d'écran…");
            shot = await captureForAi(tab);
            checkCancelled(run);
          }

          ai = await __oeGemini.plan({
            apiKey: gem.apiKey,
            model: gem.model,
            screenshot: shot && shot.data,
            screenshotMime: shot && shot.mime,
            signal: run.controller.signal,
            onEvent: function (ev) { aiState(describeAiEvent(ev), { model: ev.model }).catch(function () { }); },
            job: {
              url: tab.url,
              title: tab.title || '',
              instruction: instruction || '',
              page: pageCtx,
              schema: { fields: remainingFields, choices: remainingChoices },
              profile: profileForAi(profile),
              alreadyFilled: appliedIds
            }
          });
          if (ai && ai.model) await noteModelUse(ai.model);
          checkCancelled(run);
        } catch (e) {
          if (run.cancelled || (e && e.cancelled)) throw (e && e.cancelled) ? e : cancelledError();
          aiError = String((e && e.message) || e);
        }
        if (run.heartbeat) { clearInterval(run.heartbeat); run.heartbeat = null; }
      }
      checkCancelled(run);

      /* 4. Application : l'URL ne doit pas avoir bouge. */
      let aiApplied = [];
      if (ai && ai.notes && notes.indexOf(ai.notes) === -1) notes.push(ai.notes);
      if (ai && ai.actions && ai.actions.length) {
        await aiState('Application de ' + ai.actions.length + ' action(s) dans la page…');
        let stillSame = true;
        try {
          const now = await chrome.tabs.get(tab.id);
          stillSame = !!now && now.url === tab.url;
        } catch (e) { stillSame = false; }

        if (stillSame) {
          const split = __oeFrames.splitActions(live, ai.actions);
          aiSkippedTotal += split.unknown.length;
          for (const entry of split.byFrame) {
            const frameId = entry[0];
            const actions = entry[1];
            try {
              const res = await assistCallFrame(tab.id, frameId, 'applyActions', [{ actions: actions, pageToken: live.tokens[frameId] }]);
              if (res && res.ok) {
                (res.applied || []).forEach(function (id) { aiApplied.push('f' + frameId + '-' + id); });
                aiSkippedTotal += (res.skipped || []).length;
                if (res.combos && res.combos.length) {
                  /* Listes a suggestions : on clique l'option correspondante. */
                  await aiState('Choix dans les listes à suggestions (' + res.combos.length + ')…');
                  try {
                    const pk = await assistCallFrame(tab.id, frameId, 'pickSuggestions', [{ combos: res.combos }]);
                    (pk.picked || []).forEach(function (id) {
                      const g = 'f' + frameId + '-' + id;
                      if (aiApplied.indexOf(g) === -1) aiApplied.push(g);
                    });
                    aiSkippedTotal += (pk.failed || []).filter(function (id) {
                      return res.combos.some(function (c) { return c.id === id && !c.typed; });
                    }).length;
                  } catch (e) { }
                }
              } else if (res) {
                aiError = res.error || 'page modifiée';
              }
            } catch (e) {
              aiError = String((e && e.message) || e);
            }
          }
        } else {
          aiError = 'page modifiée, actions ignorées';
        }
      }
      aiAppliedTotal += aiApplied.length;
      tally(aiApplied);
      checkCancelled(run);

      /* Un nouveau tour n'a de sens que si la page a pu changer et si l'IA n'a pas echoue. */
      if (aiError || (!appliedIds.length && !aiApplied.length)) break;
    }

    if (aiError) aiError = friendlyAiError(aiError);

    /* Decompte final fiable : on relit la page et on compte ce qui reste vide. */
    let manual = 0;
    try {
      const fin = await assistFrames(tab.id, tab.url, 'capture', [{ keepUndo: true }]);
      manual = fin.reduce(function (n, c) { return n + Number((c.data && c.data.empty) || 0); }, 0);
    } catch (e) { }

    const noteParts = [];
    if (notes.length) noteParts.push(notes.join(' '));
    if (aiError) noteParts.push('IA : ' + aiError);
    if (rounds > 1) noteParts.push(rounds + ' tours (champs apparus après tes choix).');
    if (crossHosts.size) noteParts.push('Formulaire intégré lu : ' + Array.from(crossHosts).join(', ') + '.');
    if (manual) noteParts.push(manual + ' élément' + (manual > 1 ? 's' : '') + ' à remplir à la main.');
    try {
      await assistCall(tab.id, 'toast', [{ counts: counts, notes: noteParts.join(' ') }]);
    } catch (e) { }

    checkCancelled(run);
    await setAssistState({
      phase: 'termine',
      at: Date.now(),
      url: tab.url,
      localApplied: localTotal,
      aiApplied: aiAppliedTotal,
      aiSkipped: aiSkippedTotal,
      aiError: aiError,
      fields: counts.fields,
      choices: counts.choices,
      manual: manual,
      rounds: rounds,
      crossHosts: Array.from(crossHosts),
      total: counts.fields + counts.choices,
      durationMs: Date.now() - startedAt
    });
  } catch (e) {
    if (run.cancelled || (e && e.cancelled)) {
      await setAssistState({ phase: 'interrompu', at: Date.now(), url: tab && tab.url, localApplied: run.localApplied });
      if (tab && tab.id) {
        try {
          await injectAssist(tab.id, tab.url);
          await assistCall(tab.id, 'toast', [{ counts: {}, notes: 'Interrompu. Le remplissage local est conservé ; clique Annuler pour le retirer.' }]);
        } catch (e2) { }
      }
      return;
    }
    const message = String((e && e.message) || e);
    await setAssistState({ phase: 'erreur', at: Date.now(), url: tab && tab.url, error: message });
    if (tab && tab.id) {
      try {
        await injectAssist(tab.id, tab.url);
        await assistCall(tab.id, 'toast', [{ counts: {}, notes: message }]);
      } catch (e2) { }
    }
    throw e;
  } finally {
    if (run.heartbeat) { clearInterval(run.heartbeat); run.heartbeat = null; }
    if (currentRun === run) currentRun = null;
  }
}

async function undoAssist() {
  const tab = await getActiveTab();
  if (!tab || !tab.id) throw new Error('aucun onglet actif');
  try { frameOptions = { crossOrigin: !!(await chrome.storage.local.get('assistCrossOrigin')).assistCrossOrigin }; } catch (e) { }
  try { await injectAssist(tab.id, tab.url); } catch (e) { }
  let restored = 0;
  try {
    const parts = await assistFrames(tab.id, (tab && tab.url) || '', 'undo', []);
    parts.forEach(function (p) { restored += Number((p.data && p.data.restored) || 0); });
  } catch (e) { }
  await setAssistState({ phase: 'annule', at: Date.now(), restored: restored });
  return { restored: restored };
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (msg && msg.type === 'push-now') {
    push('manual')
      .then(function () { sendResponse({ ok: true }); })
      .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
    return true;
  }
  if (msg && msg.type === 'assist-start') {
    if (currentRun) { sendResponse({ ok: false, error: 'un remplissage est déjà en cours' }); return true; }
    runAssist(msg.instruction || '', msg.includeShot === true, msg.crossOrigin === true)
      .catch(function () { /* l'etat d'erreur est deja publie */ });
    sendResponse({ ok: true, started: true });
    return true;
  }
  if (msg && msg.type === 'gemini-test') {
    (async function () {
      const saved = await getGeminiSettings();
      const key = String(msg.apiKey || saved.apiKey || '').trim();
      const model = String(msg.model || saved.model || '').trim();
      if (!key) throw new Error('clé API absente');
      return __oeGemini.ping({ apiKey: key, model: model });
    })()
      .then(function (r) { noteModelUse(r && r.model); sendResponse({ ok: true, result: r }); })
      .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
    return true;
  }
  if (msg && msg.type === 'assist-cancel') {
    cancelAssist()
      .then(function (r) { sendResponse({ ok: true, result: r }); })
      .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
    return true;
  }
  if (msg && msg.type === 'assist-undo') {
    undoAssist()
      .then(function (r) { sendResponse({ ok: true, result: r }); })
      .catch(function (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); });
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(function () { initStatus().catch(function () { }); schedule('installed', 1000); });
chrome.runtime.onStartup.addListener(function () { initStatus().catch(function () { }); schedule('startup', 1000); });

initStatus().catch(function () { });
schedule('load', 1200);
