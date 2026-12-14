const assert = require('assert');
const G = require('../extension/gemini.js');
const schema = {
  fields: [{ id: 'f0-oe-1', type: 'text', label: 'Prénom' }, { id: 'f0-oe-2', tag: 'select', options: [{value:'QC',label:'Québec'}] }],
  choices: [{ id: 'f0-oe-3', kind: 'radio', question: 'Q', options: [{ id: 'f0-oe-3', label: 'A' }, { id: 'opt-f0-oe-3-1', label: 'B' }] },
            { id: 'f0-oe-4', kind: 'checkbox', question: 'ok' }]
};
const job = { url: 'https://x.test/', title: 'T', instruction: 'sois bref', page: { text: 'Bonjour', headings: ['H'], frames: [] }, schema, profile: { identity: { firstName: 'Alex' } }, alreadyFilled: [] };
const resp = (status, body) => ({ ok: status < 300, status, json: async () => body });
const okBody = (obj) => resp(200, { candidates: [{ content: { parts: [{ text: 'réflexion', thought: true }, { text: '```json\n' + JSON.stringify(obj) + '\n```' }] } }] });

(async () => {
  // 1. requête + validation
  let seen;
  const f1 = async (url, o) => { seen = { url, o }; return okBody({ notes: 'ok', actions: [
    { type: 'setValue', target: 'f0-oe-1', value: 'Alex' },
    { type: 'selectOption', target: 'f0-oe-2', label: 'Québec' },
    { type: 'choose', target: 'opt-f0-oe-3-1' },
    { type: 'setChecked', target: 'f0-oe-4', checked: 'true' },
    { type: 'click', target: 'f0-oe-1' },
    { type: 'setValue', target: 'inconnu', value: 'x' },
    { type: 'submit', target: 'f0-oe-4' } ] }); };
  const r = await G.plan({ apiKey: 'AQ.test', model: 'gemini-flash-latest', job, fetchImpl: f1 });
  assert.strictEqual(r.actions.length, 4); assert.strictEqual(r.rejected, 3);
  assert.strictEqual(r.actions[3].checked, true);
  assert.strictEqual(seen.o.headers['x-goog-api-key'], 'AQ.test');
  assert(!seen.url.includes('key='), 'cle hors URL');
  assert(seen.url.endsWith('/models/gemini-flash-latest:generateContent'));
  const body = JSON.parse(seen.o.body);
  assert(body.systemInstruction && body.generationConfig.responseMimeType === 'application/json');
  assert(!('temperature' in body.generationConfig));
  assert(JSON.parse(body.contents[0].parts[0].text).page.text === 'Bonjour');
  console.log('1 ok: requete + validation');

  // 2. capture jointe
  const b2 = G.buildRequestBody(job, 'QUJD', 'image/jpeg');
  assert.strictEqual(b2.contents[0].parts[1].inlineData.data, 'QUJD');
  console.log('2 ok: capture');

  // 3. repli de modele sur 404
  const tried = [];
  const f3 = async (url) => { tried.push(url.split('/models/')[1].split(':')[0]); return tried.length === 1 ? resp(404, { error: { message: 'not found' } }) : okBody({ actions: [] }); };
  const r3 = await G.plan({ apiKey: 'k', model: 'vieux-modele', job, fetchImpl: f3 });
  assert.deepStrictEqual(tried, ['vieux-modele', 'gemini-3.8-flash']); assert.strictEqual(r3.model, 'gemini-3.8-flash');
  console.log('3 ok: repli modele');

  // 4. 429 avec retryDelay
  const f4 = async () => resp(429, { error: { message: 'quota', details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '34s' }] } });
  try { await G.plan({ apiKey: 'k', job, fetchImpl: f4 }); assert.fail(); } catch (e) { assert.strictEqual(e.retryAfterMs, 34000); assert(/quota/.test(e.message)); }
  console.log('4 ok: quota');

  // 5. 401 type AQ non supporte
  const f5 = async () => resp(401, { error: { message: 'Expected OAuth 2', status: 'UNAUTHENTICATED', details: [{ reason: 'ACCESS_TOKEN_TYPE_UNSUPPORTED' }] } });
  try { await G.plan({ apiKey: 'k', job, fetchImpl: f5 }); assert.fail(); } catch (e) { assert(/AI Studio/.test(e.message), e.message); assert.strictEqual(e.reason, 'ACCESS_TOKEN_TYPE_UNSUPPORTED'); }
  console.log('5 ok: 401');

  // 6. blocage, vide, JSON invalide, 503 puis succes
  try { await G.plan({ apiKey: 'k', job, fetchImpl: async () => resp(200, { promptFeedback: { blockReason: 'SAFETY' } }) }); assert.fail(); } catch (e) { assert(/bloqu/.test(e.message)); }
  try { await G.plan({ apiKey: 'k', job, fetchImpl: async () => resp(200, { candidates: [{ content: { parts: [{ text: 'pas du json' }] } }] }) }); assert.fail(); } catch (e) { assert(/JSON/.test(e.message)); }
  let n = 0;
  const r6 = await G.plan({ apiKey: 'k', job, retryDelayMs: 1, fetchImpl: async () => (++n === 1 ? resp(503, { error: { message: 'busy' } }) : okBody({ actions: [{ type: 'setValue', target: 'f0-oe-1', value: 'a' }] })) });
  assert.strictEqual(r6.actions.length, 1);
  console.log('6 ok: blocage / parse / 503');

  // 7. ping
  const p = await G.ping({ apiKey: 'k', fetchImpl: async () => okBody({}) .then ? null : resp(200, { candidates: [{ content: { parts: [{ text: 'OK' }] } }] }) });
  assert(p.ok);
  console.log('7 ok: ping');
})().catch(e => { console.error('ECHEC', e); process.exit(1); });
assert(/TOUJOURS/.test(G.SYSTEM_PROMPT) && /brouillons/.test(G.SYSTEM_PROMPT), 'regle des textes libres');
console.log('8 ok: regle textes libres');
