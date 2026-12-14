/* Opera Eye - fusion des schemas de plusieurs cadres (iframes) d'une meme page. */
(() => {
  if (globalThis.__oeFrames) return;

  function sameOrigin(url, topUrl) {
    try {
      const a = new URL(url);
      const b = new URL(topUrl);
      if (a.protocol === 'file:' && b.protocol === 'file:') return true;
      return a.origin === b.origin;
    } catch (e) {
      return false;
    }
  }

  /* Choisit les cadres a lire : le cadre principal, les iframes de meme origine, et les
     cadres imbriques about:blank / srcdoc / blob: dont le parent est lu (H5P ecrit son
     contenu dans un about:blank a l'interieur de embed.php). frames = webNavigation.getAllFrames. */
  function selectFrames(frames, topUrl, opts) {
    const crossOrigin = !!(opts && opts.crossOrigin);
    const all = (frames || []).filter(function (f) { return f && f.frameId !== 0; });
    const ok = new Set([0]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const f of all) {
        if (ok.has(f.frameId)) continue;
        const url = f.url || '';
        let accept = false;
        if (url === '' || /^about:(blank|srcdoc)/i.test(url)) accept = ok.has(f.parentFrameId);
        else if (/^blob:/i.test(url)) accept = sameOrigin(url.slice(5), topUrl);
        else if (/^(data|javascript):/i.test(url)) accept = false;
        else accept = sameOrigin(url, topUrl) || (crossOrigin && /^https?:/i.test(url));
        if (accept) { ok.add(f.frameId); changed = true; }
      }
    }
    const accepted = [{ frameId: 0, url: topUrl }].concat(all.filter(function (f) { return ok.has(f.frameId); })
      .map(function (f) { return { frameId: f.frameId, url: f.url, crossOrigin: /^https?:/i.test(f.url || '') && !sameOrigin(f.url, topUrl) }; }));
    const skipped = all.filter(function (f) { return !ok.has(f.frameId); }).map(function (f) {
      const url = f.url || '';
      let reason = 'autre origine';
      if (/^(data|javascript):/i.test(url)) reason = 'data/javascript';
      else if (url === '' || /^about:/i.test(url)) reason = 'dans un cadre ignoré';
      return { frameId: f.frameId, url: url, reason: reason };
    });
    return { accepted: accepted, skipped: skipped };
  }

  /* parts: [{ frameId, data: schema }]. Les identifiants deviennent f<frameId>-oe-1. */
  function merge(parts) {
    const fieldIds = new Set();
    const choiceIds = new Set();
    const refs = new Map();
    const tokens = {};
    const fields = [];
    const choices = [];
    const frameIds = [];

    (parts || []).forEach(function (part) {
      if (!part || part.frameId == null || !part.data) return;
      const frameId = part.frameId;
      const d = part.data;
      const prefix = 'f' + frameId + '-';
      frameIds.push(frameId);
      tokens[frameId] = d.pageToken || '';

      (d.fields || []).forEach(function (f) {
        const id = prefix + f.id;
        refs.set(id, { frameId: frameId, id: f.id });
        fieldIds.add(id);
        fields.push(Object.assign({}, f, { id: id }));
      });

      (d.choices || []).forEach(function (c) {
        const id = prefix + c.id;
        refs.set(id, { frameId: frameId, id: c.id });
        choiceIds.add(id);
        const copy = Object.assign({}, c, { id: id });
        copy.options = (c.options || []).map(function (o) {
          const oid = prefix + o.id;
          refs.set(oid, { frameId: frameId, id: o.id });
          choiceIds.add(oid);
          return Object.assign({}, o, { id: oid });
        });
        choices.push(copy);
      });
    });

    return {
      fields: fields,
      choices: choices,
      refs: refs,
      tokens: tokens,
      frameIds: frameIds,
      fieldIds: fieldIds,
      choiceIds: choiceIds
    };
  }

  /* Empreinte globale : un jeton par cadre, pour detecter tout changement. */
  function pageToken(merged) {
    return (merged.frameIds || []).map(function (id) {
      return id + ':' + (merged.tokens[id] || '');
    }).join('|');
  }

  /* Repartit les actions IA par cadre et retire le prefixe. */
  function splitActions(merged, actions) {
    const byFrame = new Map();
    const unknown = [];
    (actions || []).forEach(function (a) {
      const ref = merged.refs.get(String(a && a.target));
      if (!ref) { unknown.push(a); return; }
      if (!byFrame.has(ref.frameId)) byFrame.set(ref.frameId, []);
      byFrame.get(ref.frameId).push(Object.assign({}, a, { target: ref.id }));
    });
    return { byFrame: byFrame, unknown: unknown };
  }

  globalThis.__oeFrames = {
    sameOrigin: sameOrigin,
    selectFrames: selectFrames,
    merge: merge,
    pageToken: pageToken,
    splitActions: splitActions
  };
})();
