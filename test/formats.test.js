// Banc d'essai : le vrai assist.js + le vrai background.js dans jsdom, sur une galerie de formats de formulaires.
// Prerequis : npm i jsdom (dans test/). Lancer : node test/formats.test.js
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { JSDOM } = require('jsdom');
const ext = path.join(__dirname, '..', 'extension');
const read = (f) => fs.readFileSync(path.join(ext, f), 'utf8');

function makePage() {
  const dom = new JSDOM(fs.readFileSync(path.join(__dirname, 'formats.html'), 'utf8'),
    { runScripts: 'outside-only', url: 'https://moodle.test/page', pretendToBeVisual: true });
  const top = dom.window;
  top.eval(`
    customElements.define('oe-field', class extends HTMLElement { constructor() { super();
      const r = this.attachShadow({ mode: 'open' });
      r.innerHTML = '<label for="sx">Nom de l\\'employeur</label><input id="sx" type="text">'; } });

    document.addEventListener('click', (e) => {
      const t = e.target.closest ? e.target.closest('[role=radio],[role=switch],[role=checkbox]') : null;
      if (!t) return;
      if (t.getAttribute('role') === 'radio') t.parentElement.querySelectorAll('[role=radio]').forEach((x) => x.setAttribute('aria-checked', x === t ? 'true' : 'false'));
      else t.setAttribute('aria-checked', t.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
    });
    const pays = document.getElementById('pays');
    pays.addEventListener('change', () => { document.getElementById('prov-wrap').style.display = pays.value === 'CA' ? 'block' : 'none'; });
    const inp = document.getElementById('ville'), lb = document.getElementById('villes');
    const norm = (s) => s.normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase();
    inp.addEventListener('input', () => {
      lb.innerHTML = '';
      ['Montréal', 'Québec', 'Sherbrooke'].filter((v) => norm(v).includes(norm(inp.value))).forEach((v) => {
        const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = v;
        li.addEventListener('click', () => { inp.value = v; lb.style.display = 'none'; lb.innerHTML = ''; });
        lb.appendChild(li);
      });
      lb.style.display = lb.children.length ? 'block' : 'none';
    });
  `);
  const embed = top.document.getElementById('embed').contentDocument;
  embed.open();
  embed.write('<!doctype html><html lang="fr"><body><label for="org">Nom de l\'organisme</label><input id="org" type="text"><iframe id="inner"></iframe></body></html>');
  embed.close();
  const inner = embed.getElementById('inner').contentDocument;
  inner.open();
  inner.write('<!doctype html><body><div class="h5p-question"><div class="h5p-question-introduction">Quelle est la couleur du ciel ?</div>' +
    '<div role="radiogroup"><div role="radio" aria-checked="false">Bleu</div><div role="radio" aria-checked="false">Vert</div></div></div></body>');
  inner.close();
  inner.defaultView.eval(`
    document.addEventListener('click', (e) => {
      const t = e.target.closest ? e.target.closest('[role=radio],[role=switch],[role=checkbox]') : null;
      if (!t) return;
      if (t.getAttribute('role') === 'radio') t.parentElement.querySelectorAll('[role=radio]').forEach((x) => x.setAttribute('aria-checked', x === t ? 'true' : 'false'));
      else t.setAttribute('aria-checked', t.getAttribute('aria-checked') === 'true' ? 'false' : 'true');
    });
`);
  const ex = top.document.getElementById('ext').contentDocument;
  ex.open(); ex.write('<!doctype html><body><label for="e1">Courriel professionnel</label><input id="e1" type="email"></body>'); ex.close();
  return top;
}

function listFrames(top) {
  const out = [{ frameId: 0, parentFrameId: -1, url: top.location.href, win: top }];
  let id = 1;
  (function walk(win, parentId) {
    for (const f of Array.from(win.document.querySelectorAll('iframe'))) {
      const w = f.contentWindow; if (!w) continue;
      const fid = id++;
      const url = f.id === 'ext' ? 'https://forms.other.com/embed' : (w.location.href || 'about:blank');
      out.push({ frameId: fid, parentFrameId: parentId, url: url, win: w });
      walk(w, fid);
    }
  })(top, 0);
  return out;
}

async function run({ plan, crossOrigin, profile, instruction, setup }) {
  const top = makePage();
  if (setup) setup(top);
  const store = {}; const states = []; const payloads = []; const toasts = [];
  const prepared = new Set();
  const prep = (w) => { if (prepared.has(w)) return; prepared.add(w);
    /* Comme un vrai navigateur : taille nulle si l'element ou un ancetre est en display:none. */
    w.Element.prototype.getBoundingClientRect = function () {
      const zero = { width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 };
      for (let n = this; n; n = (n.parentNode && n.parentNode.nodeType === 11) ? n.parentNode.host : n.parentNode) {
        if (n.nodeType === 1 && w.getComputedStyle(n).display === 'none') return zero;
      }
      return { width: 100, height: 20, top: 0, left: 0, right: 100, bottom: 20 };
    }; };
  let listener = null;
  const chrome = {
    storage: { local: {
      get: async (k) => { const o = {}; [].concat(k).forEach((x) => { if (x in store) o[x] = store[x]; }); return o; },
      set: async (o) => { Object.assign(store, o); if (o.assistState) states.push(o.assistState); }, remove: async () => {} }, onChanged: { addListener() {} } },
    tabs: { query: async () => [{ id: 1, windowId: 1, url: top.location.href, title: 'T', active: true }], get: async () => ({ id: 1, url: top.location.href }),
      onActivated: { addListener() {} }, onUpdated: { addListener() {} }, captureVisibleTab: async () => 'data:image/jpeg;base64,QQ==' },
    windows: { onFocusChanged: { addListener() {} } }, alarms: { create() {}, onAlarm: { addListener() {} } },
    action: { setIcon: async () => {}, setTitle: async () => {} },
    webNavigation: { getAllFrames: async () => listFrames(top).map(({ win, ...f }) => f) },
    runtime: { onMessage: { addListener(fn) { listener = fn; } }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
    scripting: { executeScript: async (opt) => {
      const frames = listFrames(top); const results = [];
      for (const id of (opt.target.frameIds || [0])) {
        const fr = frames.find((f) => f.frameId === id); if (!fr) throw new Error('cadre inconnu ' + id);
        prep(fr.win);
        if (opt.files) { opt.files.forEach((f) => fr.win.eval(read(f))); results.push({ frameId: id, result: null }); continue; }
        const fn = fr.win.eval('(' + opt.func.toString() + ')');
        const out = await fn.apply(null, JSON.parse(JSON.stringify(opt.args || [])));
        const clean = out === undefined ? undefined : JSON.parse(JSON.stringify(out));
        if (clean && clean.data && clean.data.notes !== undefined) toasts.push(clean.data.notes);
        results.push({ frameId: id, result: clean });
        if (opt.args && opt.args[0] === 'toast') toasts.push(opt.args[1][0].notes);
      }
      return results;
    } }
  };
  const ctx = { chrome, console, setTimeout, clearTimeout, setInterval, clearInterval, AbortController, URL, Date, JSON, Promise, Map, Set, importScripts() {} };
  ctx.self = ctx; ctx.globalThis = ctx; vm.createContext(ctx);
  ctx.fetch = async (url, o) => {
    if (/127\.0\.0\.1/.test(url)) return { ok: true, json: async () => profile };
    const payload = JSON.parse(JSON.parse(o.body).contents[0].parts[0].text);
    payloads.push(payload);
    const out = plan(payload);
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }) };
  };
  ctx.OPERA_EYE_CONFIG = { token: 't', endpoint: 'http://127.0.0.1:8787' };
  ctx.OPERA_EYE_GEMINI = { apiKey: 'AQ.fake', model: 'gemini-flash-latest' };
  for (const f of ['frames.js', 'gemini.js']) vm.runInContext(read(f), ctx);
  vm.runInContext(read('background.js').replace("importScripts('config.js', 'gemini-config.js', 'frames.js', 'gemini.js');", ''), ctx);
  const send = (msg) => new Promise((res) => { const r = listener(msg, {}, res); if (r !== true) res(undefined); });
  await send({ type: 'assist-start', instruction: instruction || '', includeProfile: true, crossOrigin: !!crossOrigin });
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    const last = states[states.length - 1];
    if (last && (last.phase === 'termine' || last.phase === 'erreur')) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  return { top, states, payloads, toasts, send, last: states[states.length - 1] };
}

/* "Gemini" simule : une reponse par champ, selon l'etiquette ou le contexte. */
function planFor(p) {
  const A = [];
  const set = (f, value) => A.push({ type: 'setValue', target: f.id, value: value });
  for (const f of p.schema.fields) {
    const l = (f.label || '') + ' ' + (f.context || '');
    if (/Date de naissance/.test(l)) set(f, '12/05/2000');
    else if (/Rendez-vous/.test(l)) set(f, '2026-12-20 9h30');
    else if (/Heure d'arrivée/.test(l)) set(f, '9h30');
    else if (/Mois de début/.test(l)) set(f, '2027-9');
    else if (/Budget/.test(l)) set(f, '1 234,5');
    else if (/Niveau d'intérêt/.test(l)) set(f, '7');
    else if (/Site web/.test(l)) set(f, 'https://exemple.org');
    else if (/Biographie/.test(l)) set(f, 'x'.repeat(200));
    else if (/Pays/.test(l)) A.push({ type: 'selectOption', target: f.id, label: 'Canada' });
    else if (/Matières/.test(l)) A.push({ type: 'selectOption', target: f.id, labels: ['Maths', 'Chimie'] });
    else if (/employeur/.test(l)) set(f, 'Cégep');
    else if (/Ville/.test(l)) set(f, 'Québec');
    else if (/\[___\]/.test(l)) set(f, 'canapé');
    else if (/Message au responsable/.test(l)) A.push({ type: 'setContentEditable', target: f.id, value: 'Bonjour\nMonde' });
    else if (/Commentaire/.test(l)) A.push({ type: 'setContentEditable', target: f.id, value: 'Merci' });
    else if (/Province/.test(l)) set(f, 'Québec');
    else if (/organisme/.test(l)) set(f, 'Cégep Exemple');
    else if (/Courriel professionnel/.test(l)) set(f, 'a@b.ca');
  }
  const pick = (c, re) => { const o = (c.options || []).find((x) => re.test(x.label)); if (o) A.push({ type: 'choose', target: o.id }); };
  for (const c of p.schema.choices) {
    const q = c.question || '';
    if (c.kind === 'radio') {
      if (/capitale/.test(q)) pick(c, /Paris/);
      else if (/clair|rythme/.test(q)) pick(c, /D'accord/);
      else if (/résidence/.test(q)) pick(c, /Oui/);
      else if (/ciel/.test(q)) pick(c, /Bleu/);
    } else if (/^(Rouge|Bleu)$/.test(q) || /Recevoir|week-end/.test(q)) {
      A.push({ type: 'setChecked', target: c.id, checked: true });
    }
  }
  return { actions: A, notes: 'brouillon' };
}

const profile = { identity: { firstName: 'Alex' }, contact: {}, address: {}, answers: {} };
const val = (top, sel) => top.document.querySelector(sel).value;

(async () => {
  // ---- A. galerie complete, sans cadres d'autres domaines ----
  const A = await run({ plan: planFor, profile, crossOrigin: false });
  assert.strictEqual(A.last.phase, 'termine', JSON.stringify(A.last));
  const t = A.top;
  assert.strictEqual(val(t, '#prenom'), 'Alex');                         // remplissage local
  assert.strictEqual(val(t, '#naiss'), '2000-05-12');                       // jj/mm/aaaa -> ISO
  assert.strictEqual(val(t, '#rdv'), '2026-12-20T09:30');                   // datetime-local
  assert.strictEqual(val(t, '#heure'), '09:30');                            // 9h30 -> HH:MM
  assert.strictEqual(val(t, '#mois'), '2027-09');                           // month
  assert.strictEqual(val(t, '#budget'), '1234.5');                          // 1 234,5 -> 1234.5
  assert.strictEqual(val(t, '#note'), '7');                                 // curseur
  assert.strictEqual(val(t, '#site'), 'https://exemple.org');
  assert.strictEqual(val(t, '#biog').length, 120);                          // maxlength
  assert.strictEqual(val(t, '#pays'), 'CA');
  assert.deepStrictEqual(Array.from(t.document.getElementById('langues').selectedOptions).map((o) => o.text), ['Maths', 'Chimie']); // select multiple
  assert.strictEqual(t.document.getElementById('shadowhost').shadowRoot.getElementById('sx').value, 'Cégep'); // shadow DOM
  assert.strictEqual(val(t, '#ville'), 'Québec');                           // suggestion cliquee
  assert.strictEqual(t.document.getElementById('villes').style.display, 'none');
  assert.strictEqual(val(t, '#trou'), 'canapé');                            // texte a trous
  assert(/Bonjour/.test(t.document.getElementById('ed1').textContent));     // editeur riche
  assert.strictEqual(t.document.getElementById('ed2').textContent, 'Merci');// plaintext-only
  assert.strictEqual(val(t, '#prov'), 'Québec');                            // champ apparu apres le choix du pays (tour 2)
  assert(t.document.querySelector('input[name=cap][value=b]').checked);     // radios sans <label>
  assert(t.document.querySelector('input[name=l1][value="2"]').checked && t.document.querySelector('input[name=l2][value="2"]').checked); // matrice
  const cb = (v) => t.document.querySelector('input[name=c][value=' + v + ']').checked;
  assert(cb('r') && cb('b') && !cb('v'));                                   // groupe de cases
  assert(!t.document.getElementById('conditions').checked);                 // consentement jamais coche
  const aria = t.document.querySelectorAll('[role=radiogroup] [role=radio]');
  assert.strictEqual(aria[0].getAttribute('aria-checked'), 'true');         // ARIA radios
  assert.strictEqual(t.document.querySelector('[role=switch]').getAttribute('aria-checked'), 'true'); // interrupteur
  assert.strictEqual(t.document.querySelector('[role=checkbox]').getAttribute('aria-checked'), 'true');
  const embedDoc = t.document.getElementById('embed').contentDocument;
  assert.strictEqual(embedDoc.getElementById('org').value, 'Cégep Exemple'); // iframe meme origine
  assert.strictEqual(embedDoc.getElementById('inner').contentDocument.querySelector('[role=radio]').getAttribute('aria-checked'), 'true'); // about:blank imbrique
  assert.strictEqual(t.document.getElementById('ext').contentDocument.getElementById('e1').value, ''); // autre domaine : ignore par defaut
  // champs a ne jamais toucher
  assert.strictEqual(val(t, '#mdp'), ''); assert.strictEqual(val(t, '#rech'), ''); assert.strictEqual(val(t, '#dis'), '');
  assert.strictEqual(val(t, '#ro'), 'fixe');
  const allLabels = A.payloads.flatMap((p) => p.schema.fields.map((f) => f.label + '|' + f.type));
  assert(!allLabels.some((l) => /Mot de passe|Rechercher|CV|désactivé|lecture seule|color/i.test(l)), allLabels.join('\n'));
  // contexte envoye a l'IA
  const p1 = A.payloads[0];
  const trou = p1.schema.fields.find((f) => /\[___\]/.test(f.context || ''));
  assert(trou && /chat dort sur le \[___\] de la maison/.test(trou.context), 'texte a trous');
  const likert = p1.schema.choices.find((c) => /clair/.test(c.question));
  assert(likert && likert.options.map((o) => o.label).join() === "Pas d'accord,D'accord" && likert.group === 'Évaluation du cours', JSON.stringify(likert));
  assert(p1.schema.fields.some((f) => f.multiple && f.selected));
  assert(A.last.rounds === 2, 'deux tours attendus, obtenu ' + A.last.rounds);
  assert(A.payloads.length === 2, 'un appel IA par tour, obtenu ' + A.payloads.length + ' : ' + A.payloads.map((p) => p.schema.fields.length + 'c/' + p.schema.choices.length + 'k').join(' ; '));
  assert(!A.payloads[1].schema.fields.some((f) => /Date de naissance/.test(f.label)), 'tour 2 : seulement les nouveaux champs');
  console.log('A ok: ' + A.last.fields + ' champs + ' + A.last.choices + ' choix, ' + A.last.rounds + ' tours, a la main : ' + A.last.manual);

  // ---- annulation complete ----
  await A.send({ type: 'assist-undo' });
  await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(val(t, '#naiss'), ''); assert.strictEqual(val(t, '#budget'), ''); assert.strictEqual(val(t, '#pays'), '');
  assert.strictEqual(Array.from(t.document.getElementById('langues').selectedOptions).length, 0);
  assert.strictEqual(t.document.getElementById('ed1').innerHTML, '');
  assert(!t.document.querySelector('input[name=cap][value=b]').checked);
  assert.strictEqual(t.document.querySelector('[role=switch]').getAttribute('aria-checked'), 'false');
  assert.strictEqual(t.document.getElementById('shadowhost').shadowRoot.getElementById('sx').value, '');
  assert.strictEqual(val(t, '#prov'), ''); assert.strictEqual(val(t, '#prenom'), '');
  assert.strictEqual(embedDoc.getElementById('org').value, '');
  console.log('A ok: annulation complete (tours 1 et 2, cadres imbriques, shadow DOM, editeur, liste multiple)');

  // ---- B. avec formulaires d'autres domaines ----
  const B = await run({ plan: planFor, profile, crossOrigin: true });
  assert.strictEqual(B.last.phase, 'termine', JSON.stringify(B.last));
  assert.strictEqual(B.top.document.getElementById('ext').contentDocument.getElementById('e1').value, 'a@b.ca');
  assert.strictEqual(JSON.stringify(B.last.crossHosts), '["forms.other.com"]');
  assert(B.toasts.some((n) => /forms\.other\.com/.test(n)), 'le bandeau nomme le domaine');
  console.log('B ok: formulaire d\'un autre domaine rempli sur demande, domaine signale');

  // ---- C. formulaire qui s'affiche avec du retard (SPA, chargement asynchrone) ----
  const C = await run({ plan: planFor, profile, setup: (top) => {
    const kids = Array.from(top.document.body.children);
    kids.forEach((n) => n.remove());
    setTimeout(() => kids.forEach((n) => top.document.body.appendChild(n)), 1500);
  } });
  assert.strictEqual(C.last.phase, 'termine', JSON.stringify(C.last));
  assert.strictEqual(val(C.top, '#prenom'), 'Alex');
  assert(C.states.some((s) => /Attente du chargement/.test(s.step || '')), 'le popup indique l\'attente');
  console.log('C ok: formulaire charge apres 1,5 s, attente puis remplissage');

  // ---- D. rien de lisible + cadre d'un autre domaine : message explicite ----
  const D = await run({ plan: planFor, profile, crossOrigin: false, setup: (top) => {
    Array.from(top.document.body.children).forEach((n) => { if (n.id !== 'ext') n.remove(); });
  } });
  assert.strictEqual(D.last.phase, 'erreur');
  assert(/Cadres ignorés/.test(D.last.error) && /autre origine/.test(D.last.error) && /autres domaines/.test(D.last.error), D.last.error);
  console.log('D ok: message d\'erreur avec cadres ignores et piste inter-domaines');
})().catch((e) => { console.error('ECHEC', e); process.exit(1); });
