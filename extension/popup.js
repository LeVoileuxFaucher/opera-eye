const CFG = self.OPERA_EYE_CONFIG;
const dot = document.getElementById('dot');
const healthEl = document.getElementById('health');
const metaEl = document.getElementById('meta');
const instrEl = document.getElementById('instruction');
const includeShotEl = document.getElementById('includeShot');
const crossOriginEl = document.getElementById('crossOrigin');
const gKeyEl = document.getElementById('gKey');
const gModelEl = document.getElementById('gModel');
const gSaveBtn = document.getElementById('gSave');
const gTestBtn = document.getElementById('gTest');
const gStateEl = document.getElementById('gState');
const gModelsStateEl = document.getElementById('gModelsState');
const assistBtn = document.getElementById('assist');
const undoBtn = document.getElementById('undo');
const stopBtn = document.getElementById('stop');
let lastState = null;
const assistStateEl = document.getElementById('assistState');

function renderAssist(state) {
  if (!state) { assistStateEl.textContent = 'Aucun remplissage en cours.'; return; }
  if (['lecture', 'remplissage', 'assistant'].indexOf(state.phase) !== -1 && (Date.now() - (state.at || 0) > 150000)) {
    assistStateEl.textContent = 'Remplissage interrompu (extension rechargée ?). Réessaie.';
    return;
  }
  if (state.phase === 'lecture') { assistStateEl.textContent = state.step || 'Lecture du formulaire…'; return; }
  if (state.phase === 'remplissage') {
    assistStateEl.textContent = 'Remplissage local : ' + (state.localApplied || 0) +
      '\nReste à traiter : ' + (state.remaining || 0);
    return;
  }
  if (state.phase === 'assistant') {
    const sec = Math.max(0, Math.round((Date.now() - (state.aiStartedAt || state.at || Date.now())) / 1000));
    assistStateEl.textContent = 'Remplissage local : ' + (state.localApplied || 0) +
      (state.round > 1 ? '\nTour ' + state.round : '') +
      '\nIA : ' + (state.step || 'en cours…') +
      '\n⏱ ' + sec + ' s (clique Arrêter pour annuler)' +
      '\nReste à traiter : ' + (state.remaining || 0);
    return;
  }
  if (state.phase === 'interrompu') {
    assistStateEl.textContent = 'Interrompu.' +
      (state.localApplied ? '\nRemplissage local conservé : ' + state.localApplied + ' champ(s). Clique Annuler pour le retirer.' : '\nRien n\'a été rempli.');
    return;
  }
  if (state.phase === 'termine') {
    const bits = [];
    if (state.fields) bits.push(state.fields + ' champ' + (state.fields > 1 ? 's' : '') + ' rempli' + (state.fields > 1 ? 's' : ''));
    if (state.choices) bits.push(state.choices + ' choix');
    let text = (bits.length ? bits.join(', ') : 'Aucun champ rempli') + '.\nVérifie, puis clique toi-même sur Continuer / Envoyer.';
    if (state.manual) text += '\nÀ remplir à la main : ' + state.manual + ' élément' + (state.manual > 1 ? 's' : '');
    if (state.rounds > 1) text += '\n' + state.rounds + ' tours (champs apparus après tes choix)';
    if (state.crossHosts && state.crossHosts.length) text += '\nFormulaire intégré lu : ' + state.crossHosts.join(', ');
    if (state.aiError) text += '\nIA : ' + state.aiError;
    assistStateEl.textContent = text;
    return;
  }
  if (state.phase === 'erreur') {
    assistStateEl.textContent = 'Erreur : ' + (state.error || 'inconnue');
    return;
  }
  if (state.phase === 'annule') {
    assistStateEl.textContent = 'Remplissage annulé (' + (state.restored || 0) + ' champ(s) restauré(s)).';
    return;
  }
  assistStateEl.textContent = '';
}

function assistBusy(state) {
  if (!state) return false;
  if (['lecture', 'remplissage', 'assistant'].indexOf(state.phase) === -1) return false;
  return (Date.now() - (state.at || 0)) <= 150000;
}

function refreshAssistUi(state) {
  lastState = state;
  renderAssist(state);
  const busy = assistBusy(state);
  assistBtn.disabled = busy;
  assistBtn.textContent = busy ? 'En cours…' : 'Compléter';
  undoBtn.disabled = busy;
  undoBtn.style.display = busy ? 'none' : '';
  stopBtn.style.display = busy ? '' : 'none';
  stopBtn.disabled = false;
  stopBtn.textContent = 'Arrêter';
}

/* Chronometre en direct pendant l'attente de Gemini. */
setInterval(function () {
  if (assistBusy(lastState)) renderAssist(lastState);
}, 500);


function setHealth(ok, text) {
  dot.className = 'status ' + (ok ? 'ok' : 'ko');
  healthEl.textContent = text;
}

async function refreshHealth() {
  try {
    const res = await fetch(CFG.endpoint + '/health', { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    setHealth(true, 'Pont : actif (port ' + data.port + ')');
  } catch (e) {
    setHealth(false, 'Pont : injoignable');
  }
}

async function loadMeta() {
  const stored = await chrome.storage.local.get(['lastPush', 'visible']);
  const last = stored.lastPush;

  const lines = [];
  lines.push('Contenu : texte complet (toujours)');
  lines.push('Page lue : ' + (stored.visible ? 'oui (icône verte)' : 'non (icône grise)'));
  lines.push('Jeton : ' + (CFG.token ? 'configuré' : 'ABSENT'));
  if (last) {
    const when = new Date(last.at).toLocaleTimeString();
    if (last.ok) {
      lines.push('Dernier envoi : ' + when + ' ✓');
      if (last.kind) {
        lines.push('Contenu : ' + (last.kind === 'pdf' ? 'PDF téléchargé' : (last.kind === 'capture' ? "capture d'écran" : 'HTML')));
      }
      lines.push((last.title || '') + '\n' + (last.url || ''));
    } else {
      lines.push('Dernier envoi : ' + when + ' ✗');
      if (last.error) lines.push(last.error);
    }
  } else {
    lines.push('Aucun envoi pour le moment.');
  }
  metaEl.textContent = lines.join('\n');
  metaEl.style.whiteSpace = 'pre-wrap';
}

assistBtn.addEventListener('click', async function () {
  assistBtn.disabled = true;
  assistBtn.textContent = 'En cours…';
  renderAssist({ phase: 'lecture' });
  try {
    await chrome.runtime.sendMessage({
      type: 'assist-start',
      instruction: instrEl.value || '',
      includeShot: includeShotEl.checked,
      crossOrigin: crossOriginEl.checked
    });
  } catch (e) {
    assistStateEl.textContent = 'Erreur : ' + String((e && e.message) || e);
    assistBtn.disabled = false;
    assistBtn.textContent = 'Compléter';
  }
});

stopBtn.addEventListener('click', async function () {
  stopBtn.disabled = true;
  stopBtn.textContent = 'Arrêt…';
  try {
    await chrome.runtime.sendMessage({ type: 'assist-cancel' });
  } catch (e) { /* ignore */ }
  const stored = await chrome.storage.local.get('assistState');
  refreshAssistUi(stored.assistState);
});

undoBtn.addEventListener('click', async function () {
  undoBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'assist-undo' });
  } catch (e) { /* ignore */ }
  const stored = await chrome.storage.local.get('assistState');
  refreshAssistUi(stored.assistState);
});

chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== 'local') return;
  if (changes.assistState) refreshAssistUi(changes.assistState.newValue);
  if (changes.geminiRecentModels) renduListeModeles(derniersModeles, gModelEl.value);
});

(async function initAssist() {
  const stored = await chrome.storage.local.get('assistState');
  refreshAssistUi(stored.assistState);
})();

/* ---------- Gemini : cle + modele ---------- */
function maskKey(k) {
  if (!k) return 'aucune';
  return k.length > 10 ? k.slice(0, 4) + '…' + k.slice(-4) : '••••';
}

async function currentGemini() {
  const def = self.OPERA_EYE_GEMINI || {};
  const stored = (await chrome.storage.local.get('gemini')).gemini || {};
  return {
    apiKey: String(stored.apiKey || def.apiKey || '').trim(),
    model: String(stored.model || def.model || 'gemini-flash-latest').trim(),
    fromPopup: !!stored.apiKey
  };
}

async function refreshGemini() {
  const g = await currentGemini();
  gStateEl.textContent = 'Clé : ' + maskKey(g.apiKey) + (g.apiKey ? (g.fromPopup ? ' (popup)' : ' (gemini-config.js)') : '') +
    '\nModèle : ' + g.model;
  await rafraichirModeles(false);
}

/* ---------- Liste des modèles disponibles avec la clé ---------- */
const MODELS_URL = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000';
const MODELS_TTL_MS = 6 * 60 * 60 * 1000;
const MODELES_RECENTS_MAX = 12;

/* Familles inutilisables pour remplir un formulaire (audio, image, embeddings…). */
const FAMILLES_HORS_TEXTE = [
  'tts', 'image', 'embedding', 'live', 'transcribe', 'native-audio', 'lyria',
  'robotics', 'computer-use', 'deep-research', 'aqa', 'genie', 'decision', 'banana'
];

function estModeleTexte(id) {
  const bas = String(id || '').toLowerCase();
  return !FAMILLES_HORS_TEXTE.some(function (f) { return bas.indexOf(f) !== -1; });
}

/* Ordre par défaut : alias « -latest » d'abord, puis générations récentes. */
function rangModele(id) {
  if (/^gemini-(flash|flash-lite|pro)-latest$/.test(id)) {
    return /lite/.test(id) ? 98.9 : (/pro/.test(id) ? 99.1 : 99);
  }
  const m = /^gemini-(\d+(?:\.\d+)?)/.exec(id);
  let rang = m ? parseFloat(m[1]) : 0;
  if (/lite/.test(id)) rang -= 0.05;
  if (/preview/.test(id)) rang -= 0.1;
  if (/customtools/.test(id)) rang -= 0.2;
  return rang;
}

async function listeModeles(apiKey, force) {
  if (!apiKey) return [];
  const queue = apiKey.slice(-6);
  const stored = await chrome.storage.local.get('geminiModelsCache');
  const cache = stored.geminiModelsCache;
  if (!force && cache && cache.keyTail === queue && Array.isArray(cache.models) &&
      (Date.now() - (cache.at || 0)) < MODELS_TTL_MS) {
    return cache.models;
  }
  const res = await fetch(MODELS_URL, { headers: { 'x-goog-api-key': apiKey }, cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  const models = (data.models || [])
    .filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') !== -1; })
    .map(function (m) {
      return {
        id: String(m.name || '').replace(/^models\//, ''),
        label: String(m.displayName || '').replace(/^Gemini\s+/, '')
      };
    })
    .filter(function (m) { return m.id && estModeleTexte(m.id); });
  await chrome.storage.local.set({ geminiModelsCache: { at: Date.now(), keyTail: queue, models: models } });
  return models;
}

/* Liste de secours si l'API ne répond pas (ou clé absente). */
const MODELES_SECOURS = [
  { id: 'gemini-flash-latest', label: 'Flash Latest' },
  { id: 'gemini-3.8-flash', label: '3.8 Flash' },
  { id: 'gemini-3.5-flash-lite', label: '3.5 Flash Lite' }
];
let derniersModeles = MODELES_SECOURS;

async function renduListeModeles(models, choisi) {
  const voulu = String(choisi || gModelEl.value || '').trim();
  const stored = await chrome.storage.local.get('geminiRecentModels');
  const recents = Array.isArray(stored.geminiRecentModels) ? stored.geminiRecentModels : [];
  const labels = {};
  models.forEach(function (m) { labels[m.id] = m.label; });

  const ordre = [];
  recents.forEach(function (id) { if (labels[id] !== undefined && ordre.indexOf(id) === -1) ordre.push(id); });
  models.map(function (m) { return m.id; })
    .filter(function (id) { return ordre.indexOf(id) === -1; })
    .sort(function (a, b) { return rangModele(b) - rangModele(a) || a.localeCompare(b); })
    .forEach(function (id) { ordre.push(id); });
  /* Un modèle enregistré hors liste (ancien nom, saisie libre) reste sélectionnable. */
  if (voulu && ordre.indexOf(voulu) === -1) ordre.push(voulu);

  gModelEl.textContent = '';
  ordre.forEach(function (id) {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = (labels[id] || id) + (recents.indexOf(id) !== -1 ? ' · récent' : '');
    gModelEl.appendChild(opt);
  });
  if (voulu) gModelEl.value = voulu;
  gModelsStateEl.textContent = ordre.length + ' modèle(s) disponible(s) avec cette clé, triés par usage récent.';
}

async function rafraichirModeles(force) {
  const g = await currentGemini();
  if (!g.apiKey) {
    derniersModeles = MODELES_SECOURS;
    await renduListeModeles(MODELES_SECOURS, g.model);
    gModelsStateEl.textContent = 'Aucune clé : liste par défaut.';
    return;
  }
  try {
    const models = await listeModeles(g.apiKey, force);
    derniersModeles = models.length ? models : MODELES_SECOURS;
    await renduListeModeles(derniersModeles, g.model);
  } catch (e) {
    derniersModeles = MODELES_SECOURS;
    await renduListeModeles(MODELES_SECOURS, g.model);
    gModelsStateEl.textContent = 'Liste indisponible (' + String((e && e.message) || e) + ') : modèles par défaut.';
  }
}

/* Historique local : le modèle utilisé remonte en tête de liste. */
async function noterModeleUtilise(id) {
  const model = String(id || '').trim();
  if (!model) return;
  const stored = await chrome.storage.local.get('geminiRecentModels');
  const list = Array.isArray(stored.geminiRecentModels) ? stored.geminiRecentModels : [];
  const next = [model].concat(list.filter(function (m) { return m !== model; })).slice(0, MODELES_RECENTS_MAX);
  await chrome.storage.local.set({ geminiRecentModels: next });
  await renduListeModeles(derniersModeles, model);
}


gSaveBtn.addEventListener('click', async function () {
  const g = await currentGemini();
  const key = gKeyEl.value.trim() || (g.fromPopup ? g.apiKey : '');
  const model = gModelEl.value.trim() || 'gemini-flash-latest';
  const toStore = { model: model };
  if (key) toStore.apiKey = key;
  await chrome.storage.local.set({ gemini: toStore });
  gKeyEl.value = '';
  await noterModeleUtilise(model);
  await refreshGemini();
});

gTestBtn.addEventListener('click', async function () {
  gTestBtn.disabled = true;
  gTestBtn.textContent = 'Test…';
  const typed = gKeyEl.value.trim();
  try {
    const r = await chrome.runtime.sendMessage({
      type: 'gemini-test',
      apiKey: typed || undefined,
      model: gModelEl.value.trim() || undefined
    });
    if (r && r.ok) {
      gStateEl.textContent = '✓ Gemini répond (' + r.result.model + ', ' + r.result.ms + ' ms)' +
        (typed ? '\nPense à cliquer Enregistrer.' : '');
      await noterModeleUtilise(r.result.model);
    } else {
      gStateEl.textContent = '✗ ' + ((r && r.error) || 'échec du test');
    }
  } catch (e) {
    gStateEl.textContent = '✗ ' + String((e && e.message) || e);
  }
  gTestBtn.disabled = false;
  gTestBtn.textContent = 'Tester';
});

refreshGemini();
refreshHealth();
loadMeta();
