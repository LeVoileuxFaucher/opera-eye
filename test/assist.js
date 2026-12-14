/* Opera Eye - moteur d'assistance (injecte a la demande, lecture/ecriture de formulaire) */
(() => {
  if (globalThis.__oeAssist) return;

  const SENSITIVE = /(password|mot de passe|passwd|carte|card|cvv|cvc|\bnas\b|ssn|assurance sociale|social insurance|securite sociale|security code|code de securite|captcha|turnstile)/i;

  const norm = (s) => (s == null ? '' : String(s))
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const st = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const own = r.width > 0 && r.height > 0 && st.display !== 'none' && st.visibility !== 'hidden';
    if (own) return parseFloat(st.opacity || '1') > 0;
    /* Entree masquee (display:none, taille nulle) mais etiquette visible : H5P,
       cases et radios stylises par le site. */
    const lab = (el.labels && el.labels[0]) ||
      (el.closest ? el.closest('label, .h5p-alternative-container, [role="radio"], [role="checkbox"]') : null);
    if (!lab || !lab.isConnected) return false;
    const lr = lab.getBoundingClientRect();
    const lst = getComputedStyle(lab);
    return lr.width > 0 && lr.height > 0 && lst.display !== 'none' && lst.visibility !== 'hidden';
  }

  /* Options ARIA (role=radio / role=checkbox) des composants custom, dont H5P. */
  function isAriaOption(el) {
    if (!el.closest) return false;
    if (el.closest('[role="radiogroup"]')) return true;
    const bag = norm((el.className || '') + ' ' + (el.parentElement && el.parentElement.className || ''));
    return /(option|alternative|choice|answer|reponse|choix)/.test(bag);
  }

  function isSensitive(el) {
    const ac = (el.getAttribute('autocomplete') || '').toLowerCase();
    if (ac.indexOf('cc-') === 0 || ac === 'current-password' || ac === 'new-password') return true;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || type === 'file' || type === 'hidden') return true;
    const bag = [
      el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('placeholder'),
      el.getAttribute('aria-label'), el.getAttribute('aria-labelledby')
    ].filter(Boolean).join(' ');
    return SENSITIVE.test(bag);
  }

  function labelFor(el) {
    const parts = [];
    const push = (v) => { if (v && typeof v === 'string') parts.push(v.trim()); };
    push(el.getAttribute('aria-label'));
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      lb.split(/\s+/).forEach((id) => {
        const n = byId(el, id);
        if (n) push(n.innerText || n.textContent);
      });
    }
    if (el.labels) {
      for (let i = 0; i < el.labels.length; i++) push(el.labels[i].innerText || el.labels[i].textContent);
    }
    const wrap = el.closest ? el.closest('label') : null;
    if (wrap) push(wrap.innerText || wrap.textContent);
    push(el.getAttribute('placeholder'));
    push(el.getAttribute('title'));
    push(el.getAttribute('autocomplete'));
    push(el.getAttribute('name'));
    push(el.getAttribute('id'));
    return parts.join(' | ');
  }

  function questionFor(el) {
    const fs = el.closest ? el.closest('fieldset') : null;
    if (fs) {
      const lg = fs.querySelector('legend');
      if (lg && (lg.innerText || lg.textContent)) return (lg.innerText || lg.textContent).trim().slice(0, 500);
    }
    /* Composants riches (H5P, questionnaires) : titre / enonce explicite. */
    const known = el.closest ? el.closest('.h5p-question, [data-question], [role="group"], fieldset') : null;
    if (known) {
      const intro = known.querySelector('.h5p-question-introduction, .h5p-question-title, .h5p-question-title-inner, legend, h2, h3, h4, .question, .enonce');
      if (intro) {
        const t = (intro.innerText || intro.textContent || '').trim();
        if (t.length > 3) return t.slice(0, 500);
      }
    }
    const group = el.closest ? el.closest('[role="radiogroup"], [role="group"]') : null;
    if (group) {
      const lab = group.getAttribute('aria-label');
      if (lab) return lab.slice(0, 500);
      const lid = group.getAttribute('aria-labelledby');
      if (lid) {
        const n = byId(el, lid);
        if (n) return (n.innerText || n.textContent || '').trim().slice(0, 500);
      }
    }
    let node = el.parentElement;
    for (let depth = 0; node && depth < 6; depth++) {
      const direct = Array.from(node.children).filter((c) => c !== el && !c.querySelector('input,select,textarea'));
      for (const c of direct) {
        const t = (c.innerText || c.textContent || '').trim();
        if (t.length > 3 && t.length < 400) return t;
      }
      node = node.parentElement;
    }
    return '';
  }

  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return 'h' + h.toString(16);
  }

  /* Champs de recherche / navigation : jamais des formulaires a completer. */
  function looksLikeSearch(el, type) {
    if (type === 'search') return true;
    if ((el.getAttribute('role') || '').toLowerCase() === 'searchbox') return true;
    const hint = norm([
      el.getAttribute('placeholder'), el.getAttribute('aria-label'),
      el.getAttribute('id'), el.getAttribute('name')
    ].filter(Boolean).join(' '));
    return /(recherche|search|searchbox|searchinput)/.test(hint);
  }

  function isNavigationControl(el) {
    const f = el.form;
    if (f) {
      const action = (f.getAttribute('action') || '') + ' ' + (f.getAttribute('id') || '');
      if (/(\/search\/|\/jumpto\.php|jump|login|logout|search)/i.test(action)) return true;
    }
    const bag = norm([el.getAttribute('id'), el.getAttribute('name')].filter(Boolean).join(' '));
    return /(^| )(jump|jumpto|searchbox)( |$)/.test(bag);
  }

  /* ---------- Parcours profond (shadow DOM ouverts) et utilitaires ---------- */
  function deepAll(selector, root, out, depth) {
    root = root || document;
    out = out || [];
    depth = depth || 0;
    if (depth > 8) return out;
    try {
      const list = root.querySelectorAll(selector);
      for (let i = 0; i < list.length; i++) out.push(list[i]);
    } catch (e) { }
    let all = [];
    try { all = root.querySelectorAll('*'); } catch (e) { }
    for (let i = 0; i < all.length && i < 30000; i++) {
      const sr = all[i].shadowRoot;
      if (sr) deepAll(selector, sr, out, depth + 1);
    }
    return out;
  }

  /* getElementById dans la meme racine (document ou shadow root) que l'element. */
  function byId(el, id) {
    try {
      const r = el.getRootNode ? el.getRootNode() : null;
      const n = r && r.getElementById ? r.getElementById(id) : null;
      if (n) return n;
    } catch (e) { }
    return document.getElementById(id);
  }

  function txt(n) {
    return (n ? String(n.innerText || n.textContent || '') : '').replace(/\s+/g, ' ').trim();
  }

  function isCE(el) {
    if (!el) return false;
    if (el.isContentEditable) return true;
    try {
      if (el.ownerDocument && el.ownerDocument.designMode === 'on' && el === el.ownerDocument.body) return true;
    } catch (e) { }
    if (!el.hasAttribute || !el.hasAttribute('contenteditable')) return false;
    const v = (el.getAttribute('contenteditable') || '').toLowerCase();
    return v === '' || v === 'true' || v === 'plaintext-only';
  }

  function isComboLike(el) {
    const role = (el.getAttribute('role') || '').toLowerCase();
    const ac = (el.getAttribute('aria-autocomplete') || '').toLowerCase();
    return role === 'combobox' || ac === 'list' || ac === 'both' || (el.getAttribute('aria-haspopup') || '').toLowerCase() === 'listbox';
  }

  function canTypeInto(el) {
    if (isCE(el)) return true;
    return (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && !el.readOnly;
  }

  /* Texte libre juste apres une case / un radio (sans balise label). */
  function adjacentText(el) {
    let out = '';
    let n = el.nextSibling;
    for (let i = 0; n && i < 6 && out.length < 200; i++, n = n.nextSibling) {
      if (n.nodeType === 3) out += n.data;
      else if (n.nodeType === 1) {
        if (/^(BR|INPUT|SELECT|TEXTAREA|P|DIV|UL|OL|TABLE|FIELDSET|HR|LABEL)$/.test(n.tagName)) break;
        out += ' ' + (n.textContent || '');
      }
    }
    return out.replace(/\s+/g, ' ').trim().slice(0, 200);
  }

  /* Tableaux et matrices (echelles de Likert) : intitule de ligne et de colonne. */
  function cellInfo(el) {
    const cell = el.closest ? el.closest('td, th') : null;
    const table = cell && cell.closest ? cell.closest('table') : null;
    if (!cell || !table || !cell.parentElement) return null;
    const row = cell.parentElement;
    const idx = cell.cellIndex;
    let column = '';
    const headRow = (table.tHead && table.tHead.rows && table.tHead.rows[0]) || (table.rows && table.rows[0] !== row ? table.rows[0] : null);
    if (headRow && headRow !== row && headRow.cells && headRow.cells[idx]) column = txt(headRow.cells[idx]);
    let rowLabel = '';
    const cells = Array.prototype.slice.call(row.cells || []);
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i];
      if (c === cell) break;
      if (!c.querySelector('input, select, textarea')) {
        const t = txt(c);
        if (t) { rowLabel = t; break; }
      }
    }
    if (!rowLabel && !column) return null;
    let caption = '';
    try { caption = txt(table.caption); } catch (e) { }
    return { row: rowLabel.slice(0, 300), column: column.slice(0, 200), caption: caption.slice(0, 200) };
  }

  function hasRealLabel(el) {
    if (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('title') || el.getAttribute('placeholder')) return true;
    if (el.labels && el.labels.length) return true;
    return !!(el.closest && el.closest('label'));
  }

  /* Phrase autour d'un champ sans etiquette (texte a trous) : le champ devient [___]. */
  function blankContext(el) {
    let node = el.parentElement;
    for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
      const t = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length < 8) continue;
      if (t.length > 900) break;
      try {
        const sel = 'input, textarea, select, [contenteditable]';
        const controls = node.querySelectorAll(sel);
        const idx = Array.prototype.indexOf.call(controls, el);
        const clone = node.cloneNode(true);
        const cc = clone.querySelectorAll(sel);
        const doc = clone.ownerDocument;
        if (idx >= 0 && cc[idx]) cc[idx].replaceWith(doc.createTextNode(' [___] '));
        Array.prototype.forEach.call(clone.querySelectorAll('select'), (s) => s.replaceWith(doc.createTextNode(' [liste] ')));
        Array.prototype.forEach.call(clone.querySelectorAll('script, style'), (s) => s.remove());
        return (clone.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400);
      } catch (e) { return t.slice(0, 400); }
    }
    return '';
  }

  function hintFor(el) {
    const d = el.getAttribute('aria-describedby');
    if (!d) return '';
    const parts = [];
    d.split(/\s+/).forEach((id) => { const n = byId(el, id); if (n) parts.push(txt(n)); });
    return parts.join(' ').slice(0, 250);
  }

  function groupFor(el) {
    const fs = el.closest ? el.closest('fieldset') : null;
    if (fs) {
      const lg = fs.querySelector('legend');
      const t = txt(lg);
      if (t) return t.slice(0, 300);
    }
    const g = el.closest ? el.closest('[role="group"], [role="radiogroup"]') : null;
    if (g) {
      const lab = g.getAttribute('aria-label');
      if (lab) return lab.slice(0, 300);
      const lid = g.getAttribute('aria-labelledby');
      if (lid) { const n = byId(g, lid); if (n) return txt(n).slice(0, 300); }
    }
    return '';
  }

  /* Format attendu par chaque type d'input (les navigateurs rejettent le reste). */
  function normalizeForType(type, value) {
    const v = String(value == null ? '' : value).trim();
    const pad = (s) => String(s).padStart(2, '0');
    let m;
    if (type === 'date') {
      m = /^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(v);
      if (m) return m[1] + '-' + pad(m[2]) + '-' + pad(m[3]);
      m = /^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})$/.exec(v);
      if (m) return m[3] + '-' + pad(m[2]) + '-' + pad(m[1]);
    } else if (type === 'datetime-local') {
      m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{1,2})[:hH](\d{2})/.exec(v);
      if (m) return m[1] + '-' + m[2] + '-' + m[3] + 'T' + pad(m[4]) + ':' + m[5];
    } else if (type === 'time') {
      m = /^(\d{1,2})\s*[:hH]\s*(\d{2})/.exec(v);
      if (m) return pad(m[1]) + ':' + m[2];
    } else if (type === 'month') {
      m = /^(\d{4})-(\d{1,2})/.exec(v);
      if (m) return m[1] + '-' + pad(m[2]);
    } else if (type === 'number' || type === 'range') {
      let n = v.replace(/\s/g, '');
      if (/,/.test(n) && /\./.test(n)) n = n.replace(/,/g, '');
      else n = n.replace(',', '.');
      return n.replace(/[^0-9.\-]/g, '');
    }
    return v;
  }

  /* Ecrit du texte dans un editeur riche (ProseMirror, Quill, TinyMCE, Draft...) comme le ferait le clavier. */
  function setEditableText(el, value) {
    const doc = el.ownerDocument;
    const text = String(value == null ? '' : value);
    try {
      el.focus();
      const sel = doc.getSelection && doc.getSelection();
      if (sel && typeof doc.execCommand === 'function') {
        const range = doc.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
        doc.execCommand('delete');
        const lines = text.split(/\r?\n/);
        lines.forEach((ln, i) => {
          if (i > 0) doc.execCommand('insertParagraph');
          if (ln) doc.execCommand('insertText', false, ln);
        });
        const got = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const want = text.replace(/\s+/g, ' ').trim();
        if (want && got.indexOf(want.slice(0, 20)) !== -1) return;
      }
    } catch (e) { }
    el.textContent = text;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setNativeValue(el, value) {
    if (isCE(el)) { setEditableText(el, value); return; }
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
  }

  function snapshot(el, kind, oldValue) {
    if (!globalThis.__oeUndo) globalThis.__oeUndo = [];
    globalThis.__oeUndo.push({ el: el, kind: kind, old: oldValue, style: el.getAttribute('style') });
  }

  function snapshotRadio(el) {
    if (!globalThis.__oeUndo) globalThis.__oeUndo = [];
    let oldEl = null;
    try {
      if (el.name) {
        const root = el.form || document;
        const group = root.querySelectorAll('input[type="radio"]');
        for (let i = 0; i < group.length; i++) {
          const r = group[i];
          if (r.name === el.name && r.checked) { oldEl = r; break; }
        }
      }
    } catch (e) { }
    globalThis.__oeUndo.push({ el: el, kind: 'radio', oldEl: oldEl, style: el.getAttribute('style') });
  }

  function snapshotAria(el) {
    if (!globalThis.__oeUndo) globalThis.__oeUndo = [];
    const role = (el.getAttribute('role') || '').toLowerCase();
    const was = el.getAttribute('aria-checked') === 'true';
    let oldEl = null;
    if (role === 'radio') {
      /* Radio : on retient l'option precedemment choisie dans le meme groupe. */
      try {
        const group = (el.closest && el.closest('[role="radiogroup"]')) || el.parentElement;
        if (group) {
          const opts = group.querySelectorAll('[role="radio"]');
          for (let i = 0; i < opts.length; i++) {
            if (opts[i] !== el && opts[i].getAttribute('aria-checked') === 'true') { oldEl = opts[i]; break; }
          }
        }
      } catch (e) { }
    }
    globalThis.__oeUndo.push({ el: el, kind: 'aria', role: role, was: was, oldEl: oldEl, style: el.getAttribute('style') });
  }

  function highlight(el) {
    el.setAttribute('data-oe-filled', '1');
    el.style.outline = '2px solid #22c55e';
    el.style.outlineOffset = '1px';
  }

  /* Garde-fou : bloque tout clic sur lien / bouton / envoi pendant le remplissage. */
  function installGuard() {
    const onClick = (e) => {
      const allow = globalThis.__oeAllowEl;
      const t = e.target;
      if (allow && t && (t === allow || (allow.contains && allow.contains(t)))) {
        globalThis.__oeAllowEl = null;
        return;
      }
      const danger = t && t.closest ? t.closest('a[href], button, [type="submit"], [type="image"], [formaction], [download], [target]') : null;
      if (danger) {
        e.preventDefault();
        e.stopImmediatePropagation();
        e.stopPropagation();
        if (globalThis.__oeBlocked) globalThis.__oeBlocked.push(danger.tagName.toLowerCase());
      }
    };
    const onSubmit = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
    return function remove() {
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('submit', onSubmit, true);
    };
  }

  function withGuard(fn) {
    const off = installGuard();
    try { fn(); } finally { off(); }
  }

  /* ---------- Capture ---------- */
  const CONTROL_SELECTOR = 'input, textarea, select, [contenteditable], [role="radio"], [role="checkbox"], [role="switch"], [role="combobox"]';
  const SKIP_TYPES = ['hidden', 'password', 'file', 'submit', 'button', 'reset', 'image', 'color'];
  const MAX_CONTROLS = 400;

  function capture(opts) {
    opts = opts || {};
    let seq = 0;
    const nextId = () => 'oe-' + (++seq);
    const fields = [];
    const choices = [];
    const radioGroups = {};
    const ariaGroups = new Map();
    const map = new Map();
    globalThis.__oeMap = map;
    const put = (obj, key, val) => { if (val !== undefined && val !== null && val !== '' && val !== false) obj[key] = val; };

    const nodes = deepAll(CONTROL_SELECTOR);
    try { if (document.designMode === 'on' && document.body) nodes.push(document.body); } catch (e) { }

    for (let i = 0; i < nodes.length && fields.length + choices.length < MAX_CONTROLS; i++) {
      const el = nodes[i];
      const tag = el.tagName.toLowerCase();
      const inputLike = tag === 'input' || tag === 'textarea' || tag === 'select';
      const ariaRole = inputLike ? '' : (el.getAttribute('role') || '').toLowerCase();
      const ce = !inputLike && isCE(el);
      if (!inputLike && !ce && ['radio', 'checkbox', 'switch', 'combobox'].indexOf(ariaRole) === -1) continue;
      if (ce && el.parentElement && el.parentElement.closest && isCE(el.parentElement.closest('[contenteditable]'))) continue;
      if (!isVisible(el) || isSensitive(el)) continue;
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;

      const type = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase()
        : tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea' : 'text';
      if (SKIP_TYPES.indexOf(type) !== -1) continue;
      if (looksLikeSearch(el, type)) continue;
      if (isNavigationControl(el)) continue;
      const comboLike = isComboLike(el);
      if ((el.readOnly || el.getAttribute('aria-readonly') === 'true') && !comboLike) continue;

      /* Options ARIA : radios, cases et interrupteurs faits maison (H5P, Google Forms...). */
      if (ariaRole === 'radio' || ariaRole === 'checkbox' || ariaRole === 'switch') {
        if (el.querySelector && el.querySelector('input[type="radio"], input[type="checkbox"]')) continue; /* l'entree native est lue a part */
        const name = (el.getAttribute('aria-label') || txt(el)).slice(0, 200);
        if (!name) continue;
        const checked = el.getAttribute('aria-checked') === 'true';
        const ci = cellInfo(el);
        if (ariaRole !== 'radio') {
          const cid = nextId();
          map.set(cid, el);
          const ch = { id: cid, kind: 'checkbox', question: name.slice(0, 300), checked: checked };
          if (ariaRole === 'switch') ch.switch = true;
          put(ch, 'group', groupFor(el));
          if (ci) ch.cell = ci;
          choices.push(ch);
          continue;
        }
        const group = (el.closest && el.closest('[role="radiogroup"]')) || el.parentElement;
        let g = ariaGroups.get(group);
        let optId;
        if (!g) {
          const gid = nextId();
          map.set(gid, el);
          g = {
            id: gid,
            kind: 'radio',
            question: ((group && group.getAttribute && group.getAttribute('aria-label')) || (ci && ci.row) || questionFor(el) || name).slice(0, 500),
            multiple: false,
            options: []
          };
          if (ci && ci.caption) g.group = ci.caption;
          ariaGroups.set(group, g);
          choices.push(g);
          optId = gid;
        } else {
          optId = 'opt-' + g.id + '-' + g.options.length;
          map.set(optId, el);
        }
        g.options.push({
          id: optId,
          label: name,
          value: el.getAttribute('data-value') || name,
          checked: checked
        });
        continue;
      }

      /* Liste deroulante personnalisee (role=combobox sans entree interne). */
      if (ariaRole === 'combobox') {
        if (el.querySelector && el.querySelector('input, textarea, select')) continue; /* l'entree interne est lue a part */
        const id = nextId();
        map.set(id, el);
        const f = {
          id: id, tag: tag, type: 'combobox', combo: true,
          label: labelFor(el).slice(0, 400),
          required: !!(el.getAttribute('aria-required') === 'true'),
          value: txt(el).slice(0, 200)
        };
        put(f, 'hint', hintFor(el));
        put(f, 'group', groupFor(el));
        fields.push(f);
        continue;
      }

      if (type === 'radio') {
        const name = el.getAttribute('name') || ('__oe_radio_' + i);
        const ci = cellInfo(el);
        const optLabel = (el.labels && el.labels[0] ? txt(el.labels[0]) : '') ||
          el.getAttribute('aria-label') || adjacentText(el) || (ci && ci.column) || el.value || '';
        let optId;
        const key = (el.form ? 'f' + Array.prototype.indexOf.call(document.forms, el.form) : 'n') + '|' + name;
        if (!radioGroups[key]) {
          const id = nextId();
          map.set(id, el);
          radioGroups[key] = {
            id: id,
            kind: 'radio',
            question: (ci && ci.row) || questionFor(el) || labelFor(el),
            multiple: false,
            options: []
          };
          put(radioGroups[key], 'required', !!el.required);
          if (ci && ci.caption) radioGroups[key].group = ci.caption;
          else put(radioGroups[key], 'group', groupFor(el));
          choices.push(radioGroups[key]);
          optId = id;
        } else {
          optId = 'opt-' + radioGroups[key].id + '-' + radioGroups[key].options.length;
          map.set(optId, el);
        }
        radioGroups[key].options.push({
          id: optId,
          label: String(optLabel).trim().slice(0, 200),
          value: el.value,
          checked: !!el.checked
        });
        continue;
      }

      const id = nextId();
      map.set(id, el);
      const ci = cellInfo(el);

      if (type === 'checkbox') {
        const own = (el.labels && el.labels[0] ? txt(el.labels[0]) : '') || el.getAttribute('aria-label') || adjacentText(el);
        const ch = {
          id: id,
          kind: 'checkbox',
          question: (own || (ci && ci.row) || labelFor(el)).trim().slice(0, 300),
          checked: !!el.checked
        };
        put(ch, 'required', !!el.required);
        put(ch, 'group', groupFor(el) || (ci && ci.caption) || '');
        if (ci) ch.cell = ci;
        choices.push(ch);
        continue;
      }

      const field = {
        id: id,
        tag: tag,
        type: type,
        label: labelFor(el).slice(0, 400),
        placeholder: (el.getAttribute('placeholder') || '').slice(0, 200),
        autocomplete: (el.getAttribute('autocomplete') || '').slice(0, 100),
        name: (el.getAttribute('name') || '').slice(0, 120),
        required: !!el.required || el.getAttribute('aria-required') === 'true',
        maxlength: el.getAttribute('maxlength') ? Number(el.getAttribute('maxlength')) : null,
        value: (ce ? txt(el) : (el.value || '')).slice(0, 500)
      };
      if (ce) field.editor = true;
      if (comboLike) field.combo = true;
      ['min', 'max', 'step', 'pattern', 'inputmode'].forEach((a) => put(field, a, el.getAttribute(a)));
      put(field, 'hint', hintFor(el));
      put(field, 'group', groupFor(el));
      if (ci) field.cell = ci;
      if (!hasRealLabel(el) && !ci) put(field, 'context', blankContext(el));
      if (ce && el === document.body && !field.context) {
        try { const fe = window.frameElement; if (fe) field.label = (fe.getAttribute('title') || fe.getAttribute('aria-label') || fe.id || fe.name || field.label || '').slice(0, 400); } catch (e) { }
      }
      if (tag === 'select') {
        field.optionCount = el.options.length;
        field.options = Array.from(el.options).slice(0, 300).map((o) => ({ value: o.value, label: (o.text || '').trim().slice(0, 200) }));
        if (el.multiple) {
          field.multiple = true;
          field.selected = Array.from(el.selectedOptions || []).map((o) => (o.text || '').trim().slice(0, 100));
          field.value = field.selected.join(', ');
        }
      } else if (el.list && el.list.options) {
        try { field.suggestions = Array.from(el.list.options).slice(0, 30).map((o) => (o.value || o.text || '').slice(0, 100)); } catch (e) { }
      }
      fields.push(field);
    }

    /* Champs encore vides a la fin : sert au compteur « a remplir a la main ». */
    const emptyFields = fields.filter((f) => !f.value && f.type !== 'range').length;
    const emptyChoices = choices.filter((c) => c.kind === 'radio' && !(c.options || []).some((o) => o.checked)).length;

    const token = hash(location.href + '|' + fields.map((f) => f.id).join(',') + '|' + choices.map((c) => c.id).join(','));
    globalThis.__oePageToken = token;
    if (!opts.keepUndo) globalThis.__oeUndo = [];
    globalThis.__oeBlocked = [];

    return {
      url: location.href,
      title: document.title,
      lang: document.documentElement.getAttribute('lang') || 'fr',
      pageToken: token,
      text: ((document.body && document.body.innerText) || (document.body && document.body.textContent) || '').slice(0, 4000),
      fields: fields,
      choices: choices,
      empty: emptyFields + emptyChoices
    };
  }

  /* ---------- Remplissage deterministe (sans IA) ---------- */
  function resolveValue(profile, label, ctx) {
    const n = norm(label);
    const id = profile.identity || {};
    const ct = profile.contact || {};
    const ad = profile.address || {};

    if (/(courriel|e-?mail)/.test(n)) return ct.email || null;
    if (/(telephone|phone|cellulaire|mobile|\btel\b)/.test(n)) return ct.phone || null;
    if (/(date de naissance|birth ?date|\bdob\b|naissance)/.test(n)) return id.birthDate || null;
    if (/(code postal|postal code|\bzip\b)/.test(n)) return ad.postalCode || null;
    if (/(province|\betat\b|\bstate\b|region)/.test(n)) return ad.province || null;
    if (/(ville|\bcity\b|town|municipalite)/.test(n)) return ad.city || null;
    if (/(\bpays\b|\bcountry\b)/.test(n)) return ad.country || null;
    if (/(adresse|address|street|\brue\b)/.test(n)) return ad.street || null;
    if (/(prenom|first name|given name|forename|\bfname\b)/.test(n)) return id.firstName || null;
    if (/(nom de famille|last name|surname|family name|\blname\b)/.test(n)) return id.lastName || null;
    if (/(nom complet|full name|nom et prenom)/.test(n)) return id.fullName || null;
    if (/(sexe|genre|\bgender\b)/.test(n)) return id.sex || null;
    if (/(citoyennete|nationalite|citizenship)/.test(n)) return id.citizenship || null;
    if (/(langue|language)/.test(n)) return 'Français';
    if (/(^|[^a-z0-9])nom([^a-z0-9]|$)/.test(n)) {
      return ctx.hasFirstName ? (id.lastName || null) : (id.fullName || null);
    }
    return null;
  }

  function pickOption(select, value) {
    const target = norm(value);
    if (!target) return null;
    const opts = Array.from(select.options);
    let hit = opts.find((o) => norm(o.value) === target);
    if (!hit) hit = opts.find((o) => norm(o.text) === target);
    if (!hit) hit = opts.find((o) => norm(o.text).indexOf(target) !== -1 || target.indexOf(norm(o.text)) !== -1);
    if (!hit && target === 'quebec') hit = opts.find((o) => /^(qc|quebec)$/.test(norm(o.value)) || /quebec/.test(norm(o.text)));
    return hit || null;
  }

  function pickAffirmative(options) {
    const wants = ['oui', 'yes', 'disponible', 'available', 'd accord', 'ok'];
    for (const o of options) {
      if (wants.indexOf(norm(o.label || o.value || '')) !== -1) return o;
    }
    for (const o of options) {
      if (/^(oui|yes)\b/.test(norm(o.label || o.value || ''))) return o;
    }
    return null;
  }

  /* Choisit une option a partir de la consigne libre de l'utilisateur. */
  function optionFromInstruction(question, options, instr) {
    if (!instr) return null;
    const q = norm(question);
    if (/(conditions|consent|j.?accepte|terms|privacy|confidentialite|politique|signature|declaration|attestation)/.test(q)) return null;

    for (const o of options) {
      const t = norm(o.label || o.value || '');
      if (t.length < 2) continue;
      const safe = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp('(^|[^a-z0-9])' + safe + '([^a-z0-9]|$)').test(instr)) return o;
    }

    if (/(disponib|available|dispo)/.test(q) &&
        /(disponib|available|dispo|mardi|mercredi|jeudi|vendredi|lundi|samedi|dimanche)/.test(instr)) {
      return pickAffirmative(options);
    }
    return null;
  }

  /* Reponses types du profil pour les champs libres. */
  function resolveText(profile, label) {
    const n = norm(label);
    const a = profile.answers || {};
    const pick = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
    if (/(pourquoi|motivation|why)/.test(n)) return pick(a.motivation);
    if (/(experience|parcours|background)/.test(n)) return pick(a.experience);
    if (/(presentation|presente.toi|parle de (toi|vous)|about you|qui es.tu)/.test(n)) return pick(a.presentation);
    if (/(disponibilite|availability|quand|dates?)/.test(n)) return pick(a.availability);
    if (/(force|qualite|atout|strength)/.test(n)) return pick(a.strengths);
    return null;
  }

  function chooseInGroup(group, value) {
    const target = norm(value);
    if (!target) return null;
    const map = globalThis.__oeMap;
    for (const o of group.options) {
      const node = map && map.get(o.id);
      if (!node || !node.isConnected) continue;
      const t = norm(o.label || o.value || '');
      if (t === target || (t && (t.indexOf(target) !== -1 || target.indexOf(t) !== -1))) return node;
    }
    return null;
  }

  function autofill(profile, instruction, keepUndo) {
    const followUp = !!keepUndo; /* tour suivant : on ne retouche pas ce qui est deja choisi */
    const schema = capture({ keepUndo: followUp });
    const instr = norm(instruction || '');
    if (!profile) return { schema: schema, applied: [], unresolved: schema.fields.map((f) => f.id) };

    const ctx = {
      hasFirstName: schema.fields.some((f) => /(prenom|first name|given name)/.test(norm(f.label)))
    };

    const applied = [];
    const unresolved = [];

    withGuard(() => {
      for (const f of schema.fields) {
        const el = globalThis.__oeMap.get(f.id);
        if (!el) { unresolved.push(f.id); continue; }
        if (f.value) continue; // ne pas ecraser une saisie existante
        if (f.type === 'combobox' || f.multiple) { unresolved.push(f.id); continue; } // listes multiples et personnalisees : a l'IA

        let value = resolveValue(profile, f.label + ' ' + f.placeholder + ' ' + f.autocomplete + ' ' + f.name, ctx);
        if (!value && (f.tag === 'textarea' || f.tag === 'div' || f.tag === 'span')) {
          value = resolveText(profile, f.label + ' ' + f.placeholder + ' ' + f.name);
        }
        if (!value) { unresolved.push(f.id); continue; }

        if (f.tag === 'select') {
          const opt = pickOption(el, value);
          if (!opt) { unresolved.push(f.id); continue; }
          snapshot(el, 'select', el.value);
          el.value = opt.value;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          highlight(el);
          applied.push(f.id);
          continue;
        }

        let out = normalizeForType(f.type, value);
        if (f.maxlength && out.length > f.maxlength) out = out.slice(0, f.maxlength);

        if (isCE(el)) snapshot(el, 'html', el.innerHTML);
        else snapshot(el, 'value', el.value);
        setNativeValue(el, out);
        highlight(el);
        applied.push(f.id);
      }

      for (const c of schema.choices) {
        if (c.kind === 'radio') {
          if (followUp && (c.options || []).some((o) => o.checked)) continue;
          const q = norm(c.question);
          let desired = null;
          try {
            if (/(sexe|genre|gender)/.test(q)) desired = profile.identity.sex;
            else if (/(citoyennete|nationalite)/.test(q)) desired = 'Oui';
            else if (/(marital|conjugal|relation)/.test(q)) desired = profile.status && profile.status.maritalStatus;
            else if (/(province|etat|state)/.test(q)) desired = profile.address.province;
            else if (/(pays|country)/.test(q)) desired = profile.address.country;
            else if (/(langue|language)/.test(q)) desired = 'Français';
          } catch (e) { }

          let node = null;
          if (desired) node = chooseInGroup(c, desired);
          if (!node) {
            const opt = optionFromInstruction(c.question, c.options || [], instr);
            if (opt) node = globalThis.__oeMap.get(opt.id);
          }
          if (!node || !node.isConnected) continue;

          snapshotRadio(node);
          node.click();
          highlight(node);
          applied.push(c.id);
        }
      }
    });

    return {
      schema: schema,
      applied: applied,
      unresolved: unresolved,
      blocked: globalThis.__oeBlocked || []
    };
  }

  /* ---------- Application des actions IA ---------- */
  function applyActions(payload) {
    const actions = (payload && payload.actions) || [];
    if (!globalThis.__oePageToken || globalThis.__oePageToken !== payload.pageToken) {
      return { ok: false, error: 'page changed', applied: [], skipped: actions.map((a) => ({ target: a.target, reason: 'page changed' })) };
    }
    const applied = [];
    const skipped = [];
    const combos = [];

    withGuard(() => {
      for (const raw of actions) {
        const a = Object.assign({}, raw);
        try {
          const el = globalThis.__oeMap && globalThis.__oeMap.get(String(a.target));
          if (!el) { skipped.push({ target: a.target, reason: 'introuvable' }); continue; }
          if (isSensitive(el)) { skipped.push({ target: a.target, reason: 'champ sensible' }); continue; }
          const tagUp = el.tagName;
          const inputType = tagUp === 'INPUT' ? (el.getAttribute('type') || 'text').toLowerCase() : '';

          /* Tolerance aux confusions frequentes du modele. */
          if (a.type === 'setValue' && tagUp === 'SELECT') a.type = 'selectOption';
          if (a.type === 'choose' && inputType === 'checkbox') { a.type = 'setChecked'; a.checked = true; }

          if (a.type === 'setValue' || a.type === 'setContentEditable') {
            if (inputType === 'radio' || inputType === 'checkbox') { skipped.push({ target: a.target, reason: 'champ non textuel' }); continue; }
            let v = normalizeForType(inputType, a.value);
            const max = el.getAttribute && el.getAttribute('maxlength');
            if (max && v.length > Number(max)) v = v.slice(0, Number(max));
            if (isComboLike(el) && !canTypeInto(el)) { combos.push({ id: a.target, value: v, typed: false }); continue; }
            if (isCE(el)) snapshot(el, 'html', el.innerHTML);
            else snapshot(el, 'value', el.value);
            setNativeValue(el, v);
            if (inputType && v !== '' && el.value === '' && ['date', 'datetime-local', 'time', 'month', 'week', 'number', 'range', 'email', 'url'].indexOf(inputType) !== -1) {
              skipped.push({ target: a.target, reason: 'format refusé par le champ (' + inputType + ')' });
              continue;
            }
            highlight(el);
            if (isComboLike(el)) combos.push({ id: a.target, value: v, typed: true });
            applied.push(a.target);
          } else if (a.type === 'selectOption') {
            if (tagUp !== 'SELECT') {
              if (isComboLike(el)) { combos.push({ id: a.target, value: String(a.label != null ? a.label : a.value), typed: false }); continue; }
              skipped.push({ target: a.target, reason: 'pas une liste' });
              continue;
            }
            if (el.multiple) {
              const wanted = [].concat(Array.isArray(a.labels) ? a.labels : [], a.label != null ? [a.label] : [], a.value != null ? [a.value] : []);
              const chosen = wanted.map((w) => pickOption(el, w)).filter(Boolean);
              if (!chosen.length) { skipped.push({ target: a.target, reason: 'option introuvable' }); continue; }
              snapshot(el, 'multiselect', Array.from(el.options).map((o) => o.selected));
              Array.from(el.options).forEach((o) => { o.selected = chosen.indexOf(o) !== -1; });
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              highlight(el);
              applied.push(a.target);
              continue;
            }
            const opt = pickOption(el, a.label != null ? a.label : a.value);
            if (!opt) { skipped.push({ target: a.target, reason: 'option introuvable' }); continue; }
            snapshot(el, 'select', el.value);
            el.value = opt.value;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            highlight(el);
            applied.push(a.target);
          } else if (a.type === 'setChecked') {
            const want = !!a.checked;
            const inputTag = tagUp === 'INPUT';
            if (!inputTag && el.hasAttribute && el.hasAttribute('aria-checked')) {
              const cur = el.getAttribute('aria-checked') === 'true';
              if (cur === want) { applied.push(a.target); continue; }
              snapshotAria(el);
              globalThis.__oeAllowEl = el;
              try { el.click(); } finally { globalThis.__oeAllowEl = null; }
              highlight(el);
              applied.push(a.target);
              continue;
            }
            if (el.checked === want) { applied.push(a.target); continue; }
            if (inputTag && inputType === 'radio') snapshotRadio(el);
            else snapshot(el, 'checked', el.checked);
            globalThis.__oeAllowEl = el;
            try { el.click(); } finally { globalThis.__oeAllowEl = null; }
            highlight(el);
            applied.push(a.target);
          } else if (a.type === 'choose') {
            const role = (el.getAttribute('role') || '').toLowerCase();
            const isRadio = inputType === 'radio';
            if (!isRadio && ['radio', 'option', 'checkbox', 'switch', 'tab'].indexOf(role) === -1) {
              skipped.push({ target: a.target, reason: 'choix non sur' });
              continue;
            }
            if (isRadio) snapshotRadio(el);
            else if (role === 'radio' || role === 'checkbox') snapshotAria(el);
            else snapshot(el, 'checked', el.checked);
            globalThis.__oeAllowEl = el;
            try { el.click(); } finally { globalThis.__oeAllowEl = null; }
            highlight(el);
            applied.push(a.target);
          } else {
            skipped.push({ target: a.target, reason: 'type interdit' });
          }
        } catch (e) {
          skipped.push({ target: a.target, reason: String((e && e.message) || e) });
        }
      }
    });

    return { ok: true, applied: applied, skipped: skipped, combos: combos };
  }

  /* ---------- Listes a suggestions (autocompletion, react-select, MUI...) ---------- */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function visibleBox(n) {
    if (!n || !n.isConnected) return false;
    const r = n.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findSuggestionOptions(el) {
    let opts = [];
    const ids = (el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || '').split(/\s+/).filter(Boolean);
    ids.forEach((id) => {
      const lb = byId(el, id);
      if (lb) opts = opts.concat(Array.prototype.slice.call(lb.querySelectorAll('[role="option"], li, .pac-item')));
    });
    if (!opts.length) {
      const scope = (el.closest && el.closest('[class*="select"], [class*="combo"], [class*="autocomplete"], [class*="dropdown"]')) ||
        (el.parentElement && el.parentElement.parentElement) || document;
      opts = Array.prototype.slice.call(scope.querySelectorAll('[role="option"]'));
    }
    if (!opts.length) {
      opts = deepAll('[role="listbox"] [role="option"], ul[role="listbox"] > li, .pac-item, [class*="option"][role]');
    }
    return opts.filter(visibleBox);
  }

  function bestSuggestion(opts, wanted) {
    const want = norm(wanted);
    if (!want) return null;
    let hit = opts.find((o) => norm(txt(o)) === want);
    if (!hit) hit = opts.find((o) => norm(txt(o)).indexOf(want) === 0);
    if (!hit) hit = opts.find((o) => norm(txt(o)).indexOf(want) !== -1);
    if (!hit) hit = opts.find((o) => { const t = norm(txt(o)); return t.length >= 3 && want.indexOf(t) !== -1; });
    return hit || null;
  }

  async function pickSuggestions(payload) {
    const list = (payload && payload.combos) || [];
    const picked = [];
    const failed = [];
    const map = globalThis.__oeMap;
    const off = installGuard();
    try {
      for (const c of list) {
        const el = map && map.get(String(c.id));
        if (!el || !el.isConnected) { failed.push(c.id); continue; }
        let opt = null;
        for (let attempt = 0; attempt < 8 && !opt; attempt++) {
          const opts = findSuggestionOptions(el);
          if (!opts.length && (attempt === 1 || (!c.typed && attempt === 0))) {
            /* Rien d'affiche : on ouvre la liste (clic sur le champ lui-meme). */
            globalThis.__oeAllowEl = el;
            try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })); el.click(); } catch (e) { }
            globalThis.__oeAllowEl = null;
          }
          opt = bestSuggestion(opts, c.value);
          if (!opt) await sleep(250);
        }
        if (!opt) { failed.push(c.id); continue; }
        try {
          opt.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          opt.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          globalThis.__oeAllowEl = opt;
          opt.click();
        } finally { globalThis.__oeAllowEl = null; }
        highlight(el);
        picked.push(c.id);
      }
    } finally { off(); }
    return { picked: picked, failed: failed };
  }

  /* ---------- Annulation ---------- */
  function undo() {
    const stack = globalThis.__oeUndo || [];
    withGuard(() => {
      for (let i = stack.length - 1; i >= 0; i--) {
        const item = stack[i];
        const el = item.el;
        if (!el || !el.isConnected) continue;
        try {
          if (item.kind === 'value') setNativeValue(el, item.old);
          else if (item.kind === 'html') {
            el.innerHTML = item.old;
            el.dispatchEvent(new Event('input', { bubbles: true }));
          } else if (item.kind === 'multiselect') {
            Array.from(el.options).forEach((o, i) => { o.selected = !!item.old[i]; });
            el.dispatchEvent(new Event('change', { bubbles: true }));
          }
          else if (item.kind === 'select') {
            el.value = item.old;
            el.dispatchEvent(new Event('change', { bubbles: true }));
          } else if (item.kind === 'checked') {
            if (el.checked !== item.old) el.click();
          } else if (item.kind === 'aria') {
            if (item.role === 'radio') {
              if (item.oldEl && item.oldEl.isConnected) item.oldEl.click();
              else if (el.getAttribute('aria-checked') === 'true') el.click();
            } else if ((el.getAttribute('aria-checked') === 'true') !== item.was) {
              el.click(); /* case / interrupteur : on remet l'etat d'origine */
            }
          } else if (item.kind === 'radio') {
            if (item.oldEl && item.oldEl.isConnected) {
              item.oldEl.checked = true;
              item.oldEl.dispatchEvent(new Event('change', { bubbles: true }));
            } else if (el.checked) {
              el.checked = false;
              el.dispatchEvent(new Event('change', { bubbles: true }));
            }
          }
          if (item.style == null) el.removeAttribute('style');
          else el.setAttribute('style', item.style);
          el.removeAttribute('data-oe-filled');
        } catch (e) { }
      }
    });
    globalThis.__oeUndo = [];
    return { ok: true, restored: stack.length };
  }

  /* ---------- Notification dans la page (shadow DOM isole) ---------- */
  function toast(info) {
    try {
      const old = document.getElementById('__oe_toast_host');
      if (old) old.remove();
    } catch (e) { }

    const host = document.createElement('div');
    host.id = '__oe_toast_host';
    host.style.cssText = 'position:fixed;z-index:2147483647;right:16px;bottom:16px;pointer-events:auto;';
    const root = host.attachShadow({ mode: 'closed' });
    const box = document.createElement('div');
    box.style.cssText = 'font:13px/1.45 Segoe UI,sans-serif;background:#1c1b22;color:#e7e7ee;border:1px solid #3f3e4d;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.45);padding:12px 14px;max-width:320px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:600;margin-bottom:6px;color:#7cf0a4;';
    title.textContent = 'Opera Eye — remplissage';
    const body = document.createElement('div');
    body.style.cssText = 'margin-bottom:10px;white-space:pre-wrap;color:#d8d8e2;';
    const counts = (info && info.counts) || {};
    const bits = [];
    if (counts.fields) bits.push(counts.fields + ' champ' + (counts.fields > 1 ? 's' : '') + ' rempli' + (counts.fields > 1 ? 's' : ''));
    if (counts.choices) bits.push(counts.choices + ' choix');
    body.textContent = (bits.length ? bits.join(', ') : 'Aucun champ rempli') +
      '\nVérifie, puis clique toi-même sur Continuer / Envoyer.' +
      (info && info.notes ? '\n' + info.notes : '');
    const row = document.createElement('div');
    row.style.cssText = 'display:flex;gap:8px;justify-content:flex-end;';
    const mk = (label, bg, fn) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'font:12px Segoe UI,sans-serif;border-radius:6px;padding:5px 10px;cursor:pointer;border:1px solid #3f3e4d;color:#e7e7ee;background:' + bg + ';';
      b.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        fn();
      });
      return b;
    };
    const undoBtn = mk('Annuler', '#2b2a33', function () {
      undo();
      body.textContent = 'Remplissage annulé.';
      undoBtn.disabled = true;
      undoBtn.style.opacity = '0.5';
    });
    const closeBtn = mk('Fermer', '#4b3fd6', function () { host.remove(); });
    row.appendChild(undoBtn);
    row.appendChild(closeBtn);
    box.appendChild(title);
    box.appendChild(body);
    box.appendChild(row);
    root.appendChild(box);
    (document.body || document.documentElement).appendChild(host);
  }

  globalThis.__oeAssist = {
    capture: capture,
    autofill: autofill,
    applyActions: applyActions,
    pickSuggestions: pickSuggestions,
    undo: undo,
    toast: toast
  };
})();
