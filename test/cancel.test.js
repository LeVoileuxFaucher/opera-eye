// Simule le service worker avec un faux chrome : annulation, delai global, cas normal.
// Lancer : node test/cancel.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ext = path.join(__dirname, '..', 'extension');

async function scenario(name, { fetchImpl, heartbeatMs, act }) {
  const store = { };
  const states = [];
  const calls = { applyActions: 0, toast: [] };
  let listener = null;
  const schema = { url: 'https://x.test/', title: 'T', lang: 'fr', pageToken: 'tok', text: '', choices: [],
    fields: [{ id: 'oe-1', tag: 'textarea', type: 'textarea', label: 'Pourquoi ce programme ?', value: '' }] };
  const chrome = {
    storage: { local: {
      get: async (k) => { const o = {}; [].concat(k).forEach(x => { if (x in store) o[x] = store[x]; }); return o; },
      set: async (o) => { Object.assign(store, o); if (o.assistState) states.push(o.assistState); },
      remove: async () => {} }, onChanged: { addListener() {} } },
    tabs: { query: async () => [{ id: 1, windowId: 1, url: 'https://x.test/', title: 'T', active: true }], get: async () => ({ id: 1, url: 'https://x.test/' }),
      onActivated: { addListener() {} }, onUpdated: { addListener() {} }, captureVisibleTab: async () => 'data:image/jpeg;base64,QQ==' },
    windows: { onFocusChanged: { addListener() {} } },
    alarms: { create() {}, onAlarm: { addListener() {} } },
    action: { setIcon: async () => {}, setTitle: async () => {} },
    webNavigation: { getAllFrames: async () => [{ frameId: 0, parentFrameId: -1, url: 'https://x.test/' }] },
    runtime: { onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
    scripting: { executeScript: async (opt) => {
      if (opt.files) return [];
      const m = opt.args && opt.args[0];
      if (m === 'capture') return [{ result: { ok: true, data: schema } }];
      if (m === 'autofill') return [{ result: { ok: true, data: { applied: [], schema } } }];
      if (m === 'applyActions') { calls.applyActions++; return [{ result: { ok: true, data: { ok: true, applied: ['oe-1'], skipped: [] } } }]; }
      if (m === 'toast') { calls.toast.push(opt.args[1][0].notes); return [{ result: { ok: true, data: true } }]; }
      return [{ result: { lang: 'fr', headings: ['H'], text: 'Texte de la page', selection: '' } }];
    } }
  };
  const ctx = { chrome, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, Date, JSON, Promise,
    fetch: async (url) => {
      if (/127\.0\.0\.1/.test(url)) return { ok: true, json: async () => ({ identity: {}, answers: {} }) };
      return fetchImpl.apply(null, arguments);
    },
    importScripts() {}, module: undefined };
  ctx.self = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  ctx.fetch = (url, o) => /127\.0\.0\.1/.test(url) ? Promise.resolve({ ok: true, json: async () => ({ identity: {}, answers: {} }) }) : fetchImpl(url, o);
  ctx.OPERA_EYE_CONFIG = { token: 't', endpoint: 'http://127.0.0.1:8787' };
  ctx.OPERA_EYE_GEMINI = { apiKey: 'AQ.fake', model: 'gemini-flash-latest' };
  for (const f of ['frames.js', 'gemini.js']) vm.runInContext(fs.readFileSync(path.join(ext, f), 'utf8'), ctx);
  let bg = fs.readFileSync(path.join(ext, 'background.js'), 'utf8').replace("importScripts('config.js', 'gemini-config.js', 'frames.js', 'gemini.js');", '');
  if (heartbeatMs) bg = bg.replace('const HEARTBEAT_MS = 15000;', 'const HEARTBEAT_MS = ' + heartbeatMs + ';');
  vm.runInContext(bg, ctx);
  const send = (msg) => new Promise((res) => { const r = listener(msg, {}, res); if (r !== true) res(undefined); });
  await send({ type: 'assist-start', instruction: '', includeProfile: true });
  await act({ send, states, store, calls });
  await new Promise(r => setTimeout(r, 150));
  return { states, calls, last: states[states.length - 1] };
}
const waitFor = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await new Promise(r => setTimeout(r, 10)); } throw new Error('attente depassee'); };

(async () => {
  // 1. annulation pendant l'attente de Gemini
  let aborted = false;
  const hang = (url, o) => new Promise((_, rej) => { o.signal.addEventListener('abort', () => { aborted = true; const e = new Error('abort'); e.name = 'AbortError'; rej(e); }); });
  const r1 = await scenario('cancel', { fetchImpl: hang, act: async ({ send, states, calls }) => {
    await waitFor(() => states.some(s => /Envoi à/.test(s.step || '')));
    const t0 = Date.now(); const res = await send({ type: 'assist-cancel' });
    assert(res.ok && res.result.cancelled);
    await waitFor(() => aborted);
    assert(Date.now() - t0 < 500, 'annulation immediate');
  } });
  assert.strictEqual(r1.last.phase, 'interrompu'); assert.strictEqual(r1.calls.applyActions, 0);
  assert(r1.calls.toast.some(t => /Interrompu/.test(t)));
  assert(!r1.states.some(s => s.phase === 'termine' || s.phase === 'erreur'));
  console.log('1 ok: annulation immediate, requete abandonnee, rien applique, etat "interrompu"');

  // 2. aucune limite de temps : la requete reste en attente, le signal de vie rafraichit l'etat
  const r2 = await scenario('heartbeat', { fetchImpl: hang, heartbeatMs: 80, act: async ({ send, states }) => {
    await waitFor(() => states.some(s => /Envoi à/.test(s.step || '')));
    await new Promise(r => setTimeout(r, 450));
    const beats = states.filter(s => s.phase === 'assistant' && /Envoi à/.test(s.step || ''));
    assert(beats.length >= 4, 'signal de vie, battements: ' + beats.length);
    assert(beats[beats.length - 1].at > beats[0].at, 'horodatage rafraichi');
    assert(!states.some(s => s.phase === 'termine' || s.phase === 'erreur'), 'aucune fin automatique');
    await send({ type: 'assist-cancel' });
  } });
  assert.strictEqual(r2.last.phase, 'interrompu');
  const n = r2.states.length; await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(r2.states.length, n, 'le signal de vie s\'arrete apres l\'annulation');
  console.log('2 ok: pas de limite de temps, signal de vie actif, arret propre');

  // 3. cas normal + etapes visibles
  const ok = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"actions":[{"type":"setValue","target":"f0-oe-1","value":"Parce que..."}],"notes":"brouillon"}' }] } }] }) });
  const r3 = await scenario('normal', { fetchImpl: ok, act: async ({ states }) => { await waitFor(() => states.some(s => s.phase === 'termine')); } });
  const steps = r3.states.map(s => s.step).filter(Boolean);
  assert(steps.some(x => /Envoi à/.test(x)) && steps.some(x => /Réponse reçue/.test(x)) && steps.some(x => /Application de 1/.test(x)), steps.join(' | '));
  assert.strictEqual(r3.calls.applyActions, 1); assert.strictEqual(r3.last.phase, 'termine');
  console.log('3 ok: etapes -> ' + steps.join(' > '));

  // 4. deuxieme demarrage refuse pendant une execution
  let dup;
  await scenario('dup', { fetchImpl: hang, act: async ({ send, states }) => {
    await waitFor(() => states.some(s => /Envoi à/.test(s.step || '')));
    dup = await send({ type: 'assist-start', instruction: '' });
    await send({ type: 'assist-cancel' });
  } });
  assert.strictEqual(dup.ok, false);
  console.log('4 ok: double demarrage refuse');
})().catch(e => { console.error('ECHEC', e); process.exit(1); });
