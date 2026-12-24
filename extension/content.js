// Nadir content script (isolated world, document_start, all frames).
// 1. Already dark  -> leave the page alone.
// 2. Has its own dark theme (prefers-color-scheme rules, or a dark class/attribute) -> switch that on.
// 3. Otherwise -> the Nadir model designs a dark palette for this page, applied by the page engine.
(() => {
  'use strict';
  if (window.__nadirContent) return;
  window.__nadirContent = true;

  const isTop = window === window.top;
  const HOST = location.hostname;
  const SKIP_FRAME = /(youtube(-nocookie)?\.com\/embed|player\.vimeo\.com|player\.twitch\.tv|open\.spotify\.com\/embed|w\.soundcloud\.com|google\.[a-z.]+\/maps|maps\.google|doubleclick\.net|googlesyndication|amazon-adsystem|taboola\.com|outbrain\.com|adnxs\.com|criteo|recaptcha|hcaptcha\.com|challenges\.cloudflare\.com|stripe\.com\/v3|js\.stripe\.com|paypal\.com\/sdk|accounts\.google\.com\/gsi)/i;
  if (!/^https?:$/.test(location.protocol)) return;
  if (!isTop && SKIP_FRAME.test(location.href)) return;
  if (document.contentType && !/html|xml/.test(document.contentType)) return;

  const THEME = {mode: 1, brightness: 100, contrast: 100, sepia: 0, grayscale: 0};
  const MODEL_VERSION = 9;
  const SITE_KEY = 'site:' + HOST;
  const DARK_THRESHOLD = (d) => (d.bgL < 0.45 && d.darkFrac > 0.6 && (d.textL === 0 || d.textL > 0.55)) ||
    // a page painted dark by a gradient on <html>/<body>, with no background colour of its own
    !!(d.g && d.g.bgL < 0.45 && d.g.darkFrac > 0.6 && (d.textL === 0 || d.textL > 0.55));
  let settings = null, site = null, map = null, drOn = false, treat = {}, svgTreat = {};
  const t0 = performance.now();
  const timing = {};
  const mark = (k) => { timing[k] = Math.round(performance.now() - t0); };
  // the files whose hosts the page does not tell its address: <meta name="referrer">, or the element's own attribute
  // (a policy sent as a response header cannot be read from here)
  function noReferrer(urls) {
    const own = new Map([...document.querySelectorAll('[referrerpolicy]')].map((e) => [e.currentSrc || e.src || e.href, e.referrerPolicy]));
    const meta = [...document.querySelectorAll('meta[name="referrer" i]')].pop();
    return urls.filter((u) => {
      if (!/^http/.test(u)) return false;
      const p = (own.get(u) || (meta && meta.content) || '').trim().toLowerCase();
      return p === 'no-referrer' || p === 'never' || (p === 'same-origin' && !u.startsWith(location.origin + '/'));
    });
  }
  const send = (m) => new Promise((res) => { try { chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; res(r); }); } catch (e) { res(null); } });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const frames = (n) => document.hidden ? sleep(Math.max(16, n * 16)) : new Promise((r) => {
    let done = false; const fin = () => { if (!done) { done = true; r(); } };
    const t = setTimeout(fin, Math.max(80, n * 40));
    const f = () => { if (done) return; if (--n <= 0) { clearTimeout(t); fin(); } else requestAnimationFrame(f); };
    requestAnimationFrame(f);
  });

  // ---------------- curtain (hides the light page on the first visit to a site) ----------------
  let curtain = null, curtainTimer = 0;
  function showCurtain() {
    if (!isTop || curtain) return;
    const host = document.createElement('nadir-curtain');
    const sh = host.attachShadow({mode: 'closed'});
    sh.innerHTML = '<style media="screen">:host{all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;background:#121316;transition:opacity .18s ease;opacity:1}</style>';
    (document.documentElement || document).appendChild(host);
    curtain = host;
    curtainTimer = setTimeout(hideCurtain, 2600); // never hide a page for long
  }
  function hideCurtain() {
    if (!curtain) return;
    const c = curtain; curtain = null; clearTimeout(curtainTimer);
    c.style.opacity = '0';
    setTimeout(() => c.remove(), 220);
  }

  // ---------------- page engine (Dark Reader dynamic engine, MIT) ----------------
  DarkReader.setFetchMethod(async (url) => {
    const r = await send({type: 'fetch', url, as: 'bytes', noReferrer: noReferrer([url])});
    if (!r || !r.ok) throw new Error('Nadir fetch failed ' + url);
    const bin = atob(r.b64 || ''); const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Response(u, {status: 200, headers: {'content-type': r.type || ''}});
  });
  let adoptedBefore = null;
  globalThis.__nadirMV3Proxy = true; // the engine's CSSOM proxy runs in the page world (registered by the background worker)
  function engineOn() {
    if (drOn) { DarkReader.refresh(THEME); return; }
    adoptedBefore = new Set(document.adoptedStyleSheets || []);
    DarkReader.enable(THEME);
    drOn = true;
  }
  function engineOff() { if (drOn) { DarkReader.disable(); drOn = false; } }
  const isEngineSheet = (sh) => { const n = sh.ownerNode; return !!(n && n.classList && n.classList.contains('darkreader') && !n.classList.contains('darkreader--sync')); };
  // run fn against the page's own (light) styles: engine sheets are disabled for one synchronous task, no paint in between
  function withLightStyles(fn) {
    if (!drOn) return fn();
    const els = [...document.querySelectorAll('style.darkreader')].filter((e) => e.sheet);
    const adopted = document.adoptedStyleSheets || [];
    const engineAdopted = adoptedBefore ? adopted.filter((s) => !adoptedBefore.has(s)) : [];
    els.forEach((e) => { e.sheet.disabled = true; });
    if (engineAdopted.length) document.adoptedStyleSheets = adopted.filter((s) => adoptedBefore.has(s));
    try { return fn(); } finally {
      els.forEach((e) => { if (e.sheet) e.sheet.disabled = false; });
      if (engineAdopted.length) document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...engineAdopted];
    }
  }

  // ---------------- images ----------------
  let imgStyle = null, imgObserver = null;
  function applyImages() {
    if (!imgStyle) {
      imgStyle = document.createElement('style');
      imgStyle.media = 'screen'; // never on paper
      imgStyle.className = 'nadir-images stylus'; // 'stylus' makes the engine leave these rules alone (it would darken the plate)
      imgStyle.textContent = Object.entries(NadirImageCSS).filter(([k]) => k !== 'dim' || settings.dimImages)
        .map(([k, v]) => `img[data-nadir-t="${k}"],svg[data-nadir-t="${k}"],image[data-nadir-t="${k}"],video[data-nadir-t="${k}"]{${v}}`).join('\n');
      (document.head || document.documentElement).appendChild(imgStyle);
    }
    const run = () => {
      for (const img of document.images) {
        const src = img.currentSrc || img.src;
        let t = treat[img.currentSrc] || treat[img.src];
        if (t && t.startsWith('adapt')) { // 'adapt:<fallback>': try adapting the logo, else the fallback treatment
          const fallback = t.split(':')[1] || 'keep';
          const a = adapted.get(src);
          if (a && a.id && !cspBlocksData) {
            if (img.getAttribute('data-nadir-a') !== a.id) img.setAttribute('data-nadir-a', a.id);
            t = 'keep';
          } else {
            if (!a) adaptOne(src).then(() => run());
            if (img.hasAttribute('data-nadir-a')) img.removeAttribute('data-nadir-a');
            // pending: as it is (the curtain covers the first paint); blocked by CSP: a white-backed logo is inverted
            t = cspBlocksData && a && a.id ? (fallback === 'keep' ? 'invert' : fallback) : (a === 'plain' || a === 'fail' ? fallback : 'keep');
          }
        } else if (img.hasAttribute('data-nadir-a')) img.removeAttribute('data-nadir-a');
        if (t === undefined && drOn && src && /^(https?|data):/.test(src)) queueLate(img, src);
        if (t === 'remove') t = 'keep';
        if (t === 'photo') t = settings.dimImages && img.width * img.height >= 40000 ? 'dim' : 'keep'; // the user's own comfort setting
        if (t && t !== 'keep') { if (img.getAttribute('data-nadir-t') !== t) img.setAttribute('data-nadir-t', t); }
        else if (img.hasAttribute('data-nadir-t')) img.removeAttribute('data-nadir-t');
      }
      if (Object.keys(svgTreat).length) {
        for (const svg of document.querySelectorAll('svg')) {
          const sig = svgSig(svg);
          let t = sig && svgTreat[sig];
          if (t && t !== 'keep' && !spriteNeedsTreat(svg, sig)) t = null;
          if (t && t !== 'keep') { if (svg.getAttribute('data-nadir-t') !== t) svg.setAttribute('data-nadir-t', t); }
          else if (svg.hasAttribute('data-nadir-t')) svg.removeAttribute('data-nadir-t');
        }
      }
    };
    run();
    if (!imgObserver) {
      document.addEventListener('load', (e) => { if (e.target && e.target.tagName === 'IMG' && !treat[e.target.currentSrc || e.target.src]) applyImages(); }, true);
      let pending = false;
      imgObserver = new MutationObserver(() => { if (!pending) { pending = true; requestAnimationFrame(() => { pending = false; run(); scheduleIcons(1500); }); } });
      imgObserver.observe(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'srcset']});
    }
  }
  // ---------------- the element head ----------------
  // Every image-like element (an <img>, a CSS background, one icon of a sprite sheet, a ::before/::after icon) is
  // measured and the model's element head decides how it is shown: keep, invert (hue-preserving), adapt (dark ink
  // turns light, brand colours stay, a white box goes) or remove (a light texture behind content). Decisions are keyed
  // by image URL (+ sprite crop) and remembered per site. The one fixed rule: anything the head itself recognises as a
  // photo or a person keeps its colours.
  let ctxVec = null, saveTimer = 0;
  const darkLab = (surf) => {
    const c = map && map.lookup('bg', surf[0], surf[1], surf[2], 1);
    const m = c && (/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(c) || /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(c));
    const rgb = m ? (m[0][0] === '#' ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [+m[1], +m[2], +m[3]]) : surf;
    return __nadirOklab(rgb);
  };
  const REMOVE_MIN = 0.72;
  const SCRIM_MIN = 0.45;
  // im: the element's record (image features f, place on the page), when known
  function decide(r, kind, im) {
    if (!r) return 'keep';
    const p = r.probs || [1, 0, 0, 0, 0];
    const f = im && im.f && im.f[26] ? im.f : null; // with pixel stats
    let t = r.t;
    // v4: bright hero photo / illustration / backdrop DIRECTLY under dark DOM text -> dusk scrim ('scrim')
    // Strictly requires darkTextOver(im, kind) so normal photos without overlaid dark text are NEVER dimmed!
    const isBrightHero = f && (f[29] >= 0.58 || (f[45] || 0) >= 0.72 || (f[46] || 0) >= 0.72) && f[27] <= 0.35 && f[3] >= 0.06;
    if (isBrightHero && (kind === 'img' || kind === 'bg') &&
        ((t === 'scrim' && (p[4] || 0) >= SCRIM_MIN) || ((r.role === 'photo' || r.role === 'illustration' || r.role === 'backdrop') && f[29] >= 0.70)) &&
        darkTextOver(im, kind)) {
      if (kind === 'bg' && (p[3] || 0) >= REMOVE_MIN) return 'remove';
      return 'scrim';
    }
    if ((r.role === 'photo' || r.role === 'avatar') && r.rp >= 0.5) return r.role === 'photo' ? 'photo' : 'keep'; // 'photo' = keep (dimmable on request)
    // drawn over a picture that is shown as it is (a title over a hero illustration, a logo on a photo): its real
    // surface does not change, so neither does the element
    if (t !== 'keep' && onShownImage(im)) return 'keep';
    // a surface that is light in the original and stays light in the dark design: the element is shown as designed.
    // Flipped (its dark ink made light) or removed, it would vanish against that surface
    if (t !== 'keep' && r.ulL >= 0.75 && r.udL >= 0.75) return 'keep';
    // only CSS backgrounds can go, and only when the head is sure: taking an image away is the costly mistake.
    if (t === 'remove' && (kind !== 'bg' || (p[3] || 0) < REMOVE_MIN)) {
      t = (p[2] || 0) > Math.max(p[0] || 0, p[1] || 0) ? 'adapt' : ((p[1] || 0) > (p[0] || 0) ? 'invert' : 'keep');
    }
    // if scrim didn't pass the bright-hero + darkTextOver check above, fall back cleanly to best of keep/invert/adapt
    if (t === 'scrim') {
      t = (p[2] || 0) > Math.max(p[0] || 0, p[1] || 0) ? 'adapt' : ((p[1] || 0) > (p[0] || 0) ? 'invert' : 'keep');
    }
    // light graphics on transparency over a surface that is dark in the original and stays dark were drawn for that
    // surface: flipped, they vanish into it.
    if ((t === 'invert' || t === 'adapt') && f && r.ulL < 0.5 && r.udL < 0.5 &&
        ((f[29] >= 0.5 && f[34] < 0.5) || (f[29] >= 0.9 && f[33] < 0.02))) return 'keep';
    // dark ink (neutral + chromatic navy/royal-blue/brown/forest wordmarks) OR white-box logo on a light surface that turns dark
    const hasDarkInk = f && (f[33] + (f[41] || 0)) >= 0.08;
    const hasWhiteBox = f && (f[42] || 0) >= 0.50 && f[27] < 0.12 && f[36] < 0.22;
    if (t === 'keep' && (kind === 'img' || kind === 'bg') && (r.role === 'logo' || r.role === 'icon' || r.role === 'text') && r.ulL >= 0.5 && r.udL < 0.4) {
      if (hasDarkInk && (p[2] || 0) >= 0.12 && f[32] < 0.03 && f[27] >= 0.2 && f[34] < 0.5) return 'adapt:keep';
      if (hasWhiteBox && (p[2] || 0) >= 0.25) return 'adapt:keep';
      if (hasDarkInk && ((p[2] || 0) + (p[1] || 0)) >= 0.45 && f[36] < 0.10) return (p[2] || 0) >= (p[1] || 0) ? 'adapt:invert' : 'invert';
    }
    if (t === 'adapt') return 'adapt:' + ((p[1] || 0) > (p[0] || 0) ? 'invert' : 'keep'); // the fallback when there is nothing to adapt
    return t;
  }
  // does dark text of the light design sit on this picture? (its element is found from its record; at most a few
  // large light pictures per page are asked)
  const textOverMemo = new Map();
  function darkTextOver(im, kind) {
    const key = kind + '|' + im.src + '|' + im.x + ',' + im.y;
    if (textOverMemo.has(key)) return textOverMemo.get(key);
    let res = false;
    try { res = drOn ? withLightStyles(() => findDarkTextOver(im, kind)) : findDarkTextOver(im, kind); } catch (e) { res = false; }
    textOverMemo.set(key, res);
    return res;
  }
  function findDarkTextOver(im, kind) {
    const x0 = im.x - scrollX, y0 = im.y - scrollY, x1 = x0 + im.w, y1 = y0 + im.h;
    const near = (b) => Math.abs(b.left - x0) < 4 && Math.abs(b.top - y0) < 4 && Math.abs(b.width - im.w) < 4;
    let el = null;
    if (kind === 'img') el = [...document.images].find((i) => (i.currentSrc || i.src) === im.src && near(i.getBoundingClientRect()));
    else {
      const cx = Math.min(innerWidth - 1, Math.max(0, x0 + im.w / 2)), cy = Math.min(innerHeight - 1, Math.max(0, y0 + Math.min(im.h / 2, 200)));
      const want = im.src.slice(0, 300);
      el = document.elementsFromPoint(cx, cy).find((e) => getComputedStyle(e).backgroundImage.includes(want));
    }
    if (!el) return false;
    // the text of the block the picture belongs to (a picture behind a hero's text is usually its sibling)
    let box = kind === 'img' ? el.parentElement : el;
    for (let i = 0; i < 4 && box && box.parentElement; i++) {
      const b = box.getBoundingClientRect();
      if (b.width >= im.w * 0.9 && b.height >= im.h * 0.9) break;
      box = box.parentElement;
    }
    if (!box) return false;
    const tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    let chars = 0, n = 0;
    for (let node = tw.nextNode(); node && n < 600; node = tw.nextNode(), n++) {
      const s = node.textContent.trim();
      if (s.length < 3 || !node.parentElement) continue;
      const b = node.parentElement.getBoundingClientRect();
      if (!b.width || !b.height) continue;
      const ix = Math.min(b.right, x1) - Math.max(b.left, x0), iy = Math.min(b.bottom, y1) - Math.max(b.top, y0);
      if (ix <= 0 || iy <= 0 || ix * iy < 0.5 * b.width * b.height) continue;
      const cs = getComputedStyle(node.parentElement);
      if (cs.visibility === 'hidden' || +cs.opacity < 0.2) continue;
      // text on its own surface (a pill, a card, a button) is not on the picture
      let own = false;
      for (let e = node.parentElement; e && e !== box && e !== el; e = e.parentElement) {
        const ec = getComputedStyle(e), bc = __nadirParseColor(ec.backgroundColor);
        if ((bc && bc[3] >= 0.5) || (ec.backgroundImage && ec.backgroundImage !== 'none')) { own = true; break; }
      }
      if (own) continue;
      const c = __nadirParseColor(cs.color); // lab(), oklch() and friends too
      if (c && c[3] > 0.5 && NadirMap.oklab(c[0], c[1], c[2])[0] < 0.5) chars += s.length;
      if (chars >= 15) return true;
    }
    return false;
  }
  // <img>s shown exactly as they are (opaque pictures), with their place on the page: an element drawn over one of
  // them sits on that picture, not on the page surface the analysis found beneath it
  const shownImgs = [];
  function noteShown(im, t) {
    if (!im || (im.kind !== 'img' && !(im.kind === 'bg' && im.w * im.h >= 12000)) || !(im.w * im.h >= 4000) || (t !== 'keep' && t !== 'photo' && t !== 'scrim') || !im.f || !im.f[26] || im.f[27] > 0.05) return;
    if (shownImgs.length < 400) shownImgs.push({im, x: im.x, y: im.y, w: im.w, h: im.h});
  }
  const imgEl = (rec) => [...document.images].find((i) => (i.currentSrc || i.src) === rec.src &&
    Math.abs(i.getBoundingClientRect().left + scrollX - rec.x) < 4 && Math.abs(i.getBoundingClientRect().top + scrollY - rec.y) < 4);
  function onShownImage(im) {
    if (!im || im.kind !== 'img' || !(im.w > 0) || !shownImgs.length) return false;
    const cx = im.x + im.w / 2, cy = im.y + im.h / 2, a = im.w * im.h;
    const s = shownImgs.find((s) => s.im !== im && s.w * s.h >= 4 * a && cx > s.x && cx < s.x + s.w && cy > s.y && cy < s.y + s.h);
    if (!s) return false;
    // ...and on nothing opaque of its own in between: a logo inside a popup or a card over the picture sits on that
    // popup's surface. Its containers up to the one it shares with the picture must all be see-through
    const A = imgEl(im), B = imgEl(s.im);
    if (!A || !B) return false;
    for (let e = A.parentElement; e && !e.contains(B); e = e.parentElement) {
      const cs = getComputedStyle(e), c = __nadirParseColor(cs.backgroundColor);
      if ((c && c[3] >= 0.5) || (cs.backgroundImage && cs.backgroundImage !== 'none')) return false;
    }
    return true;
  }
  const cropKey = (src, crop) => src + (crop ? '#nadir-crop=' + crop.join(',') : '');
  const strip = (rec) => { const o = Object.assign({}, rec); delete o.dims; delete o.key; return o; };
  async function classifyRecords(recs) {
    if (!recs.length || !ctxVec || !map) return recs.map(() => null);
    const res = await send({type: 'imgstats', budget: 6000, dims: recs[0].dims, images: recs.map(strip), noReferrer: noReferrer(recs.map((r) => r.src))});
    const items = [], idx = [];
    recs.forEach((rec, i) => {
      const r = Array.isArray(res) ? res[i] : null;
      if (!r || !r.thumb || !r.f) return;
      rec.f = r.f;
      items.push({f: r.f, thumb: r.thumb, thumb64: r.thumb64 || null, ul: rec.under, ud: darkLab(rec.surf)});
      idx.push(i);
    });
    const out = items.length ? await send({type: 'classify', items, ctx: ctxVec}) : null;
    const dec = recs.map(() => null);
    if (Array.isArray(out)) idx.forEach((i, k) => { dec[i] = out[k]; if (dec[i]) { dec[i].ulL = items[k].ul[0]; dec[i].udL = items[k].ud[0]; } });
    return dec;
  }
  // remembered per site, except per-session blob: URLs and long inline images (they are decided again when seen)
  const keepable = (k) => !k.startsWith('blob:') && k.length <= 600;
  function remember(found) {
    const keys = Object.keys(found).filter(keepable);
    if (!keys.length || !site || site.mode !== 'model') return;
    const tr = site.treat || (site.treat = {});
    for (const k of keys) tr[k] = found[k];
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveSite(site), 1500);
  }
  // late <img>s: loaded after the analysis, beyond its budget, or new on a revisit of a known site
  const lateAsked = new Set(), lateQueue = [];
  let lateTimer = 0;
  function queueLate(img, src) {
    if (lateAsked.has(src) || lateAsked.size >= 600 || !img.complete || !img.naturalWidth || img.width * img.height < 64) return;
    lateAsked.add(src);
    lateQueue.push([img, src]);
    if (!lateTimer) lateTimer = setTimeout(flushLate, 250);
  }
  // records of images met after the analysis are taken against the page's own (light) styles, like the analysis:
  // the head reads the light surface under each image, and the palette gives it the dark one
  async function flushLate() {
    const items = lateQueue.splice(0, 60);
    if (!items.length) { lateTimer = 0; return; }
    const batch = withLightStyles(() => items.map(([img, src]) => Object.assign(__nadirImageRecord(img, 'img', src), {key: src})));
    const dec = await classifyRecords(batch);
    const found = {};
    batch.forEach((rec, i) => { const t = decide(dec[i], 'img', rec); found[rec.key] = treat[rec.key] = t; noteShown(rec, t); });
    applyImages();
    remember(found);
    lateTimer = lateQueue.length ? setTimeout(flushLate, 50) : 0;
  }
  // CSS backgrounds the engine meets that the head has not seen: find an element that shows it, measure, decide
  const bgPending = new Map(), bgQueue = [];
  let bgTimer = 0;
  // a sprite sheet's icons were decided one by one (cut out as shown); the engine rewrites the sheet's CSS rule, so
  // it takes their majority: a thumbnail of a whole 10000-px sheet says little about any one icon
  function bgDecision(src) {
    const votes = {};
    const pre = src + '#nadir-crop=';
    for (const k in treat) if (k.startsWith(pre)) votes[treat[k]] = (votes[treat[k]] || 0) + 1;
    let best, n = 0;
    for (const t in votes) if (votes[t] > n) { best = t; n = votes[t]; }
    return best !== undefined ? best : treat[src];
  }
  function classifyBg(src, d) {
    if (bgPending.has(src)) return bgPending.get(src);
    const pr = new Promise((resolve) => {
      bgQueue.push({d, src, resolve});
      if (!bgTimer) bgTimer = setTimeout(flushBg, 60);
    });
    bgPending.set(src, pr);
    return pr;
  }
  function bgRecord({d, src}) {
    let el = null, ps = null;
    try {
      const m = /::?(before|after)/.exec(d.selector || ''); ps = m ? '::' + m[1] : null;
      const sel = (d.selector || '').replace(/::?(before|after)/g, ''); el = sel ? document.querySelector(sel) : null;
    } catch (e) { el = null; }
    if (el) {
      const r = el.getBoundingClientRect();
      let cs = getComputedStyle(el), box = null;
      if (ps) {
        // a ::before/::after background is drawn in the pseudo-element's own box (a 32-px checkmark), not in its
        // host's (the whole list item): measured as the host, an icon reads as a large backdrop
        const pcs = getComputedStyle(el, ps), w = parseFloat(pcs.width), h = parseFloat(pcs.height);
        if (w > 0 && h > 0 && (w < r.width - 1 || h < r.height - 1)) { cs = pcs; box = {left: r.left, top: r.top, width: w, height: h}; }
      }
      return __nadirImageRecord(el, 'bg', src, __nadirBgCrop(cs, box ? box.width : r.width, box ? box.height : r.height), box);
    }
    return Object.assign(__nadirImageRecord(document.body || document.documentElement, 'bg', src), {w: d.width || 24, h: d.height || 24, areaSum: (d.width || 24) * (d.height || 24), x: 0, y: 0, vx: 0, vy: 0});
  }
  async function flushBg() {
    const batch = bgQueue.splice(0, 60);
    bgTimer = bgQueue.length ? setTimeout(flushBg, 60) : 0;
    if (!batch.length) return;
    withLightStyles(() => batch.forEach((b) => { b.rec = bgRecord(b); }));
    const dec = await Promise.race([classifyRecords(batch.map((b) => b.rec)), sleep(4000).then(() => batch.map(() => null))]);
    const found = {};
    batch.forEach((b, i) => { const t = dec[i] ? decide(dec[i], 'bg', b.rec) : undefined; if (t) found[b.src] = treat[b.src] = t; b.resolve(t); });
    remember(found);
  }
  // what the engine should do with a background image
  // (null = no decision: the engine's own handling; 'keep' = shown exactly as it is)
  async function bgValue(t, src) {
    if (!t) return null;
    if (t === 'keep' || t === 'photo') return 'keep';
    if (t === 'remove') return 'none';
    if (t === 'scrim') return 'scrim';
    if (t === 'invert') return 'invert';
    if (t.startsWith('adapt')) {
      if (!adapted.has(src)) await adaptOne(src);
      const a = adapted.get(src);
      if (a && a.url && !cspBlocksData) return {url: a.url};
      return t.split(':')[1] === 'invert' ? 'invert' : 'keep';
    }
    return null;
  }

  // logos and flat graphics on their own white rectangle: the image itself is adapted (white -> transparent, dark
  // ink -> light, brand colours keep their hue) and shown through CSS `content`, so the page's DOM is never touched
  const adapted = new Map(); // src -> {id} | 'pending' | 'fail' | 'plain'
  let adaptStyle = null, adaptN = 0, cspBlocksData = false;
  document.addEventListener('securitypolicyviolation', (e) => {
    if (/^data/.test(e.blockedURI || '') && /img-src|default-src/.test(e.violatedDirective || '') && adaptStyle && !cspBlocksData) {
      cspBlocksData = true; // this site forbids data: images: fall back to a hue-preserving inversion
      if (imgObserver) applyImages();
    }
  });
  async function adaptOne(src) {
    adapted.set(src, 'pending');
    try {
      const r = await send({type: 'fetch', url: src, as: 'b64', noReferrer: noReferrer([src])});
      if (!r || !r.ok || !r.b64) { adapted.set(src, 'fail'); return; }
      const bin = atob(r.b64); const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      const url = await NadirAdaptImage(new Blob([u8], {type: (r.type || '').split(';')[0]}));
      if (!url) { adapted.set(src, 'plain'); return; } // no uniform white background after all: leave it as it is
      const id = String(++adaptN);
      if (!adaptStyle) {
        adaptStyle = document.createElement('style');
        adaptStyle.media = 'screen';
        adaptStyle.className = 'nadir-adapt stylus';
        (document.head || document.documentElement).appendChild(adaptStyle);
      }
      adaptStyle.appendChild(document.createTextNode(`img[data-nadir-a="${id}"]{content:url("${url}") !important}\n`));
      adapted.set(src, {id, url});
    } catch (e) { adapted.set(src, 'fail'); }
  }

  // inline SVGs that pull their artwork from an external sprite cannot be recoloured by CSS; they get a whole-image treatment
  function svgSig(svg) {
    const uses = [...svg.querySelectorAll('use')].map((u) => u.getAttribute('href') || u.getAttribute('xlink:href') || '').filter((h) => h && !h.startsWith('#'));
    if (!uses.length) return null;
    const r = svg.getBoundingClientRect();
    return uses.join('|') + '@' + Math.round(r.width) + 'x' + Math.round(r.height);
  }
  // ...unless the sprite's shapes paint with currentColor or inherit their fill: then the engine already recolours them
  // like text, and a whole-image treatment on top would flip them back. Each sprite is read once: 'fixed' (its own
  // colours), 'color' (currentColor) or 'inherit' (no paint of its own).
  const spriteModes = new Map(); // absolute href -> mode | 'pending'
  const FIXED_PAINT = /^(?!none\b|currentcolor\b|inherit\b|transparent\b|context-|url\()./i;
  function spriteMode(href) {
    let abs;
    try { abs = new URL(href, location.href).href; } catch (e) { return 'fixed'; }
    const m = spriteModes.get(abs);
    if (m) return m;
    spriteModes.set(abs, 'pending');
    const [url, id] = abs.split('#');
    send({type: 'fetch', url, as: 'text', noReferrer: noReferrer([url])}).then((r) => {
      let mode = 'fixed';
      try {
        const doc = r && r.ok && r.text ? new DOMParser().parseFromString(r.text, 'image/svg+xml') : null;
        const root = doc && (id ? doc.getElementById(id) : doc.documentElement);
        if (root) {
          const paints = [];
          for (const el of [root, ...root.querySelectorAll('*')]) {
            for (const p of ['fill', 'stroke']) {
              const v = el.getAttribute(p), s = el.style && el.style.getPropertyValue(p);
              if (v) paints.push(v.trim());
              if (s) paints.push(s.trim());
            }
          }
          for (const st of doc.querySelectorAll('style')) for (const mm of st.textContent.matchAll(/(?:fill|stroke)\s*:\s*([^;}]+)/gi)) paints.push(mm[1].trim());
          mode = paints.some((v) => FIXED_PAINT.test(v)) ? 'fixed' : paints.some((v) => /^currentcolor/i.test(v)) ? 'color' : 'inherit';
        }
      } catch (e) { mode = 'fixed'; }
      spriteModes.set(abs, mode);
      applyImages();
    });
    return 'pending';
  }
  function spriteNeedsTreat(svg, sig) {
    const modes = sig.split('@')[0].split('|').map(spriteMode);
    if (modes.includes('fixed')) return true;
    if (modes.includes('pending')) return false; // decided when the sprite has been read
    const cs = getComputedStyle(svg);
    const m = /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(modes.includes('color') ? cs.color : cs.fill);
    // the page's styles already made it light: nothing to do; still dark on the dark page: the decided treatment
    return !m || __nadirOklab([+m[1], +m[2], +m[3]])[0] < 0.5;
  }

  // The palette is predicted colour by colour, and now and then one stop of a light gradient stays light while the
  // others go dark: a pale hero wash becomes a glaring sweep under light text. The stops of one light gradient go
  // dark together; a stray light one takes the darkest stop's colour, as much darker as it was lighter, in its own hue.
  // stops: {r,g,b,a} | null per stop; cols: the modified colour strings (changed in place)
  const cssRgb = (c) => {
    let m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(c);
    if (m) return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
    m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(c);
    return m ? [+m[1], +m[2], +m[3]] : null;
  };
  function gradientFix(stops, cols) {
    const info = stops.map((c, k) => {
      if (!c || (c.a != null && c.a < 0.999) || typeof cols[k] !== 'string' || /rgba\([^)]*,\s*0?\.\d+\)/.test(cols[k])) return null;
      const out = cssRgb(cols[k]);
      return out ? {k, lin: NadirMap.oklab(c.r, c.g, c.b), Lout: NadirMap.oklab(out[0], out[1], out[2])[0], out} : null;
    }).filter((x) => x && x.lin[0] > 0.8);
    if (info.length < 2) return;
    const dark = info.filter((x) => x.Lout < 0.45);
    if (!dark.length || dark.length === info.length) return;
    const ref = dark.reduce((m, x) => (x.Lout < m.Lout ? x : m));
    for (const x of info) {
      if (x.Lout < 0.6) continue;
      const L = Math.max(0.08, Math.min(0.42, ref.Lout + (ref.lin[0] - x.lin[0]) * 0.6));
      const rgb = NadirMap.toRgb(L, x.lin[1] * 0.6, x.lin[2] * 0.6);
      cols[x.k] = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    }
  }

  // ---------------- applying a learned mapping ----------------
  function applyMapping(entry) {
    map = new NadirMap(entry.tokens, entry.colors, {keep: new Set(entry.keep || [])});
    window.__nadirColorHook = (role, r, g, b, a) => map.lookup(role, r, g, b, a);
    window.__nadirFillSide = (r, g, b, a) => map.fillSide(r, g, b, a);
    window.__nadirGradientFix = gradientFix;
    treat = entry.treat || {}; svgTreat = entry.svg || {}; ctxVec = entry.ctx || null;
    window.__nadirBgImageHook = (src, d) => {
      const t = bgDecision(src);
      if (t !== undefined) return bgValue(t, src);
      if (!ctxVec) return null; // a mapping from before the element head: leave unknown backgrounds alone
      return classifyBg(src, d).then((t2) => bgValue(t2, src));
    };
    engineOn();
    applyImages();
    scheduleIcons(400);
  }

  // ---------------- CSS icons ----------------
  // Icons drawn by CSS instead of <img>: (1) a mask shape painted with a background colour: that colour is ink,
  // so it gets the text mapping, not the surface one; (2) an image inserted with `content: url(...)` in ::before /
  // ::after: measured like any image, and dark ink on transparency is inverted.
  let iconStyle = null, iconTimer = 0, iconRuns = 0, iconN = 0;
  const iconRules = new Map(); // key -> css rule text
  const contentStats = new Map(); // url -> treatment | 'pending'
  function scheduleIcons(ms) {
    if (iconTimer || iconRuns > 40 || !drOn || !map) return;
    iconTimer = setTimeout(() => { iconTimer = 0; iconRuns++; try { scanIcons(); } catch (e) {} }, ms);
  }
  const maskOf = (cs) => { const m = cs.maskImage || cs.webkitMaskImage || ''; return m && m !== 'none' && !/^linear-gradient/.test(m); };
  const urlOf = (c) => { const m = /^url\(\s*["']?([^"')]+)["']?\s*\)/.exec(c || ''); return m ? m[1] : null; };
  function markOf(el) { let k = el.getAttribute('data-nadir-icon'); if (!k) { k = String(++iconN); el.setAttribute('data-nadir-icon', k); } return k; }
  const sel = (k, ps) => `[data-nadir-icon="${k}"][data-nadir-icon="${k}"][data-nadir-icon="${k}"]${ps || ''}`;
  function scanIcons() {
    const masks = [], contents = [], cssBars = [], cssChevrons = [];
    const all = document.body ? document.body.getElementsByTagName('*') : [];
    for (let i = 0; i < all.length && i < 8000; i++) {
      const el = all[i];
      if (el.hasAttribute('data-nadir-icon')) continue;
      // icon-sized: the element itself, or a sprite sheet clipped by an icon-sized parent
      let r = el.getBoundingClientRect(), crop = null, host = null;
      if ((r.width > 72 || r.height > 72) && el.parentElement) {
        const pr = el.parentElement.getBoundingClientRect();
        if (pr.width <= 72 && pr.height <= 72 && pr.width >= 4 && pr.height >= 4 && getComputedStyle(el.parentElement).overflow !== 'visible') {
          crop = [Math.round(pr.x - r.x), Math.round(pr.y - r.y), Math.round(pr.width), Math.round(pr.height), 0, 0];
          r = pr; host = el.parentElement.childElementCount === 1 ? el.parentElement : null;
        }
      }
      if (r.width > 400 || r.height > 160 || (r.width < 1 && r.height < 1 && el.childElementCount === 0 && !el.firstChild)) continue;
      const cs = getComputedStyle(el);
      if (maskOf(cs)) masks.push([el, '']); // a mask can be a whole wordmark, not just an icon
      // v3: CSS-drawn hamburger bars (thin empty dark bars inside buttons/headers/nav)
      if (el.childElementCount === 0 && !el.textContent.trim() && r.width >= 10 && r.width <= 42 && r.height >= 1 && r.height <= 5 &&
          el.closest && el.closest('button, a, header, nav, [role="button"]')) {
        cssBars.push([el, '']);
      }
      // v3: CSS border-triangle (including 4-border triangles with 3 transparent sides) or rotated 2-side border chevron
      if (el.childElementCount === 0 && !el.textContent.trim() && r.width <= 20 && r.height <= 20 && r.width >= 3 && r.height >= 3) {
        const painted = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => {
          const bw = parseFloat(cs['border' + s + 'Width']) || 0;
          const bc = cs['border' + s + 'Color'] || '';
          return bw > 0 && !/rgba\([^)]*,\s*0\s*\)|transparent/i.test(bc);
        }).length;
        if (painted >= 1 && painted <= 2 && ((cs.width === '0px' && cs.height === '0px') || (painted === 2 && cs.transform && cs.transform !== 'none'))) {
          cssChevrons.push([el, '']);
        }
      }
      if (r.width > 72 || r.height > 72) continue;
      for (const ps of ['::before', '::after']) {
        const p = getComputedStyle(el, ps);
        if (p.content === 'none' || p.content === 'normal') continue;
        if (maskOf(p)) masks.push([el, ps]);
        const u = urlOf(p.content);
        if (u) { const src = new URL(u, location.href).href; contents.push([el, ps, cropKey(src, crop), host, src, crop, r]); }
        // v3: pseudo-element hamburger bar or chevron
        const pw = parseFloat(p.width) || 0, ph = parseFloat(p.height) || 0;
        if ((p.content === '""' || p.content === "''") && pw >= 10 && pw <= 42 && ph >= 1 && ph <= 5 && el.closest && el.closest('button, a, header, nav, [role="button"]')) {
          cssBars.push([el, ps]);
        }
        if ((p.content === '""' || p.content === "''") && pw <= 18 && ph <= 18) {
          const painted = ['Top', 'Right', 'Bottom', 'Left'].filter((s) => {
            const bw = parseFloat(p['border' + s + 'Width']) || 0;
            const bc = p['border' + s + 'Color'] || '';
            return bw > 0 && !/rgba\([^)]*,\s*0\s*\)|transparent/i.test(bc);
          }).length;
          if (painted >= 1 && painted <= 2 && ((pw === 0 && ph === 0) || (painted === 2 && p.transform && p.transform !== 'none'))) {
            cssChevrons.push([el, ps]);
          }
        }
      }
    }
    if (masks.length || cssBars.length || cssChevrons.length) {
      // read original light-mode ink colours once with engine sheets disabled
      const snap = withLightStyles(() => ({
        masks: masks.map(([el, ps]) => getComputedStyle(el, ps || null).backgroundColor),
        bars: cssBars.map(([el, ps]) => getComputedStyle(el, ps || null).backgroundColor),
        chevs: cssChevrons.map(([el, ps]) => {
          const s = getComputedStyle(el, ps || null);
          return ['Top', 'Right', 'Bottom', 'Left'].map((side) => [side, parseFloat(s['border' + side + 'Width']) || 0, s['border' + side + 'Color']]);
        }),
      }));
      const parseRgba = (str) => {
        const c = /rgba?\(([^)]+)\)/.exec(str || '');
        if (!c) return null;
        const [r, g, b, a = 1] = c[1].split(/[ ,/]+/).filter(Boolean).map(Number);
        return a > 0.05 ? [r, g, b, a] : null;
      };
      masks.forEach(([el, ps], i) => {
        const rgba = parseRgba(snap.masks[i]);
        if (!rgba) return;
        const out = map.lookup('text', ...rgba);
        if (!out) return;
        const k = markOf(el);
        iconRules.set(k + ps, `${sel(k, ps)}{background-color:${out} !important}`);
      });
      cssBars.forEach(([el, ps], i) => {
        const rgba = parseRgba(snap.bars[i]);
        if (!rgba || __nadirOklab(rgba)[0] >= 0.55) return;
        // Only flip when final rendered dark parent surface is actually dark (L < 0.5)
        let pL = 0.18;
        for (let e = el.parentElement; e && e.nodeType === 1; e = e.parentElement) {
          const pc = parseRgba(getComputedStyle(e).backgroundColor);
          if (pc && pc[3] >= 0.6) { pL = __nadirOklab(pc)[0]; break; }
        }
        if (pL >= 0.5) return;
        const out = map.lookup('text', ...rgba);
        if (!out) return;
        const k = markOf(el);
        iconRules.set(k + ps + ':bar', `${sel(k, ps)}{background-color:${out} !important}`);
      });
      cssChevrons.forEach(([el, ps], i) => {
        const decls = [];
        for (const [side, bw, col] of snap.chevs[i]) {
          if (bw <= 0) continue;
          const rgba = parseRgba(col);
          if (!rgba || __nadirOklab(rgba)[0] >= 0.55) continue;
          const out = map.lookup('text', ...rgba);
          if (out) decls.push(`border-${side.toLowerCase()}-color:${out} !important`);
        }
        if (!decls.length) return;
        const k = markOf(el);
        iconRules.set(k + ps + ':chev', `${sel(k, ps)}{${decls.join(';')}}`);
      });
    }
    // v3/v4: context-aware elevation & affordance guard; defer rendered DOM rescue so async Dark Reader styles settle first
    scanAffordances();
    scheduleRescue();
    const need = [];
    for (const c of contents) {
      const [el, , key, , src, crop, box] = c;
      markOf(el);
      if (treat[key] === undefined && !contentStats.has(key)) { contentStats.set(key, 'pending'); need.push(c); }
      contentRule(c);
    }
    if (need.length) {
      const recs = withLightStyles(() => need.slice(0, 80).map(([el, , , , src, crop, box]) => __nadirImageRecord(el, 'pseudo', src, crop, box)));
      measureContent(recs, contents);
    }
    writeIconRules();
  }
  async function measureContent(recs, contents) {
    const dec = await classifyRecords(recs);
    const found = {};
    recs.forEach((rec, i) => {
      const key = cropKey(rec.src, rec.cropPx);
      const t = decide(dec[i], 'pseudo', rec);
      contentStats.set(key, t); found[key] = t;
    });
    remember(found);
    contents.forEach(contentRule);
    writeIconRules();
  }
  // a treated content icon: the filter goes on the pseudo-element, or for a sprite sheet on its icon-sized clipping
  // box (Chrome does not paint filters on some huge sprite layers, e.g. Google Docs' toolbar). Adapting a sprite
  // cut-out is not possible in CSS: dark-ink icons get the hue-preserving inversion instead.
  function contentRule([el, ps, key, host]) {
    let t = treat[key] !== undefined ? treat[key] : contentStats.get(key);
    if (t && t.startsWith('adapt')) t = 'invert';
    if (!t || t === 'pending' || t === 'keep' || !NadirImageCSS[t]) return;
    if (host) { const k = markOf(host); iconRules.set(k, `${sel(k, '')}{${NadirImageCSS[t]}}`); }
    else { const k = el.getAttribute('data-nadir-icon'); iconRules.set(k + ps, `${sel(k, ps)}{${NadirImageCSS[t]}}`); }
  }
  function writeIconRules() {
    if (!iconRules.size) return;
    if (!iconStyle) {
      iconStyle = document.createElement('style');
      iconStyle.media = 'screen';
      iconStyle.className = 'nadir-icons stylus'; // the engine leaves 'stylus' sheets alone
      (document.head || document.documentElement).appendChild(iconStyle);
    }
    iconStyle.textContent = [...iconRules.values()].join('\n');
  }
  function scanAffordances() {
    if (!document.body || !drOn) return;
    const parseRgb = (s) => {
      const m = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)(?:[ ,/]+([\d.]+))?/.exec(s || '');
      return m ? [+m[1], +m[2], +m[3], m[4] != null ? +m[4] : 1] : null;
    };
    const effDarkBg = (el) => {
      for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
        const c = parseRgb(getComputedStyle(e).backgroundColor);
        if (c && c[3] >= 0.7) return c;
      }
      return [18, 19, 22, 1];
    };
    const targets = document.querySelectorAll('dialog, [role="dialog"], [aria-modal="true"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea, select, button');
    let processed = 0;
    for (const el of targets) {
      if (el.hasAttribute('data-nadir-aff')) continue;
      if (++processed > 150) break;
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.height < 18) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity < 0.2) continue;
      const bg = parseRgb(cs.backgroundColor);
      if (!bg || bg[3] < 0.7) continue;
      const pbg = effDarkBg(el.parentElement);
      const lab = NadirMap.oklab(bg[0], bg[1], bg[2]);
      const plab = NadirMap.oklab(pbg[0], pbg[1], pbg[2]);
      if (lab[0] > 0.36 || Math.abs(lab[0] - plab[0]) >= 0.025) { el.setAttribute('data-nadir-aff', '0'); continue; }
      // Check ALL four painted border sides so bottom-only/left-only borders are respected
      let bvis = false;
      for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
        if ((parseFloat(cs['border' + side + 'Width']) || 0) <= 0) continue;
        const bc = parseRgb(cs['border' + side + 'Color']);
        if (bc && bc[3] >= 0.15 && Math.abs(NadirMap.oklab(bc[0], bc[1], bc[2])[0] - plab[0]) >= 0.07) { bvis = true; break; }
      }
      if (bvis) { el.setAttribute('data-nadir-aff', '0'); continue; }
      const isModal = el.tagName === 'DIALOG' || el.getAttribute('role') === 'dialog' || el.getAttribute('aria-modal') === 'true';
      const lift = isModal ? 0.055 : 0.04;
      const newL = Math.min(0.42, plab[0] + lift);
      if (Math.abs(newL - plab[0]) < 0.03) { el.setAttribute('data-nadir-aff', '0'); continue; }
      const rgb = NadirMap.toRgb(newL, lab[1], lab[2]);
      el.setAttribute('data-nadir-aff', '1');
      const k = markOf(el);
      iconRules.set(k + ':aff', `${sel(k, '')}{background-color:rgb(${rgb[0]},${rgb[1]},${rgb[2]}) !important;border-color:rgba(255,255,255,${isModal ? '0.16' : '0.20'}) !important}`);
    }
  }
  // v4: post-settle rendered DOM safety pass — catches the 2 edge cases global CSS color mapping misses
  // AFTER Dark Reader's async stylesheets have finished painting (never racing async header/button rules!):
  // (1) glaring un-darkened large white/pastel non-media blocks (oklch/lab/color-mix/CSS-var/JS-injected inline backgrounds),
  // (2) bright full-bleed hero <video> behind light DOM text -> apply tasteful dusk scrim (sampling video frame brightness when readable).
  let rescTimer = null, rescScrollBound = false;
  function scheduleRescue(delay) {
    if (rescTimer) clearTimeout(rescTimer);
    rescTimer = setTimeout(() => { rescTimer = null; rescueRenderedDOM(); writeIconRules(); }, delay != null ? delay : 450);
    if (!rescScrollBound) {
      rescScrollBound = true;
      addEventListener('scroll', () => { if (drOn && !rescTimer) scheduleRescue(300); }, {passive: true});
    }
  }
  function videoAvgL(vid) {
    try {
      if (!vid.videoWidth || !vid.videoHeight) return -1;
      const c = document.createElement('canvas'); c.width = 16; c.height = 16;
      const g = c.getContext('2d', {willReadFrequently: true});
      g.drawImage(vid, 0, 0, 16, 16);
      const d = g.getImageData(0, 0, 16, 16).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += NadirMap.oklab(d[i], d[i + 1], d[i + 2])[0];
      return sum / (d.length / 4);
    } catch (e) { return -1; }
  }
  function rescueRenderedDOM() {
    if (!document.body || !drOn || !map) return;
    const parseCol = (s) => __nadirParseColor ? __nadirParseColor(s) : null;
    // Pass A: large glaring white/pastel non-media containers (e.g. Tailwind lab()/oklch() mockups & pastel blocks missed by stylesheet lookup)
    const blocks = document.querySelectorAll('div, section, article, aside, main, figure');
    let checked = 0, fixed = 0;
    for (const el of blocks) {
      if (checked > 260 || fixed > 25) break;
      if (el.hasAttribute('data-nadir-resc')) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 150 || r.height < 75 || r.width * r.height < 24000) continue;
      if (r.bottom < -150 || r.top > innerHeight * 2.2) continue;
      checked++;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || +cs.opacity < 0.25) continue;
      if (cs.backgroundImage && cs.backgroundImage !== 'none') continue;
      const bg = parseCol(cs.backgroundColor);
      if (!bg || bg[3] < 0.82) continue;
      const lab = NadirMap.oklab(bg[0], bg[1], bg[2]);
      // Strictly glaring white / off-white / bright pastel surfaces (never touch saturated brand banners or mid-tones)
      const C = Math.hypot(lab[1], lab[2]);
      if (lab[0] < 0.84 || C >= 0.14) { el.setAttribute('data-nadir-resc', '0'); continue; }
      // Skip elements whose area is mainly a media/canvas/iframe surface
      const mediaChild = el.querySelector('canvas, video, iframe');
      if (mediaChild) {
        const mr = mediaChild.getBoundingClientRect();
        if (mr.width * mr.height >= 0.45 * r.width * r.height) { el.setAttribute('data-nadir-resc', '0'); continue; }
      }
      const mapped = map.lookup('bg', bg[0], bg[1], bg[2], bg[3]);
      let darkCss = mapped;
      if (mapped) {
        const mc = parseCol(mapped);
        if (mc && NadirMap.oklab(mc[0], mc[1], mc[2])[0] > 0.45) darkCss = null;
      }
      if (!darkCss) {
        const drgb = NadirMap.toRgb(0.18, lab[1] * 0.35, lab[2] * 0.35);
        darkCss = `rgb(${drgb[0]}, ${drgb[1]}, ${drgb[2]})`;
      }
      el.setAttribute('data-nadir-resc', '1');
      const k = markOf(el);
      const elFg = parseCol(cs.color);
      const liftSelf = elFg && elFg[3] > 0.35 && NadirMap.oklab(elFg[0], elFg[1], elFg[2])[0] < 0.56;
      iconRules.set(k + ':rescbg', `${sel(k, '')}{background-color:${darkCss} !important${liftSelf ? ';color:#e6e9f0 !important' : ''}}`);
      // Lift dark text inside this newly-darkened container so headings/body stay crisp!
      let lifted = 0;
      for (const ch of el.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, a, li, td, th, label, button, div')) {
        if (lifted >= 60) break;
        if (ch.hasAttribute('data-nadir-rtxt') || ch.childElementCount > 4) continue;
        if (!(ch.textContent || '').trim()) continue;
        const ccs = getComputedStyle(ch);
        if (ccs.visibility === 'hidden' || +ccs.opacity < 0.25) continue;
        // Skip descendants inside an un-rescued opaque colored pill/button
        let hasOwnBg = false;
        for (let a = ch; a && a !== el; a = a.parentElement) {
          if (a.getAttribute('data-nadir-resc') === '1') break;
          const abc = parseCol(getComputedStyle(a).backgroundColor);
          if (abc && abc[3] >= 0.7 && NadirMap.oklab(abc[0], abc[1], abc[2])[0] > 0.55) { hasOwnBg = true; break; }
        }
        if (hasOwnBg) continue;
        const cfg = parseCol(ccs.color);
        if (!cfg || cfg[3] < 0.35) continue;
        const cfgL = NadirMap.oklab(cfg[0], cfg[1], cfg[2])[0];
        if (cfgL < 0.56) {
          let lightCss = map.lookup('text', cfg[0], cfg[1], cfg[2], cfg[3]);
          if (lightCss) {
            const lc = parseCol(lightCss);
            if (!lc || NadirMap.oklab(lc[0], lc[1], lc[2])[0] < 0.68) lightCss = null;
          }
          if (!lightCss) lightCss = cfgL < 0.35 ? '#eef0f5' : '#b8beca';
          ch.setAttribute('data-nadir-rtxt', '1');
          const ck = markOf(ch);
          iconRules.set(ck + ':resctxt', `${sel(ck, '')}{color:${lightCss} !important}`);
          lifted++;
        }
      }
      fixed++;
    }
    // Pass C: bright full-bleed hero <video> behind light DOM text -> apply tasteful dusk scrim
    for (const vid of document.querySelectorAll('video')) {
      if (vid.hasAttribute('data-nadir-t')) continue;
      const r = vid.getBoundingClientRect();
      if (r.width * r.height < 80000 || r.top > innerHeight || r.bottom < 0) continue;
      const avgL = videoAvgL(vid);
      if (avgL >= 0 && avgL < 0.52) continue; // already a dark video — leave untouched!
      // Check if visible light DOM text overlaps this hero video without its own opaque dark backing
      let hasLightText = false;
      const cand = document.querySelectorAll('h1, h2, h3, p, a, span');
      let seen = 0;
      for (const e of cand) {
        if (seen > 180) break;
        if (e.childElementCount > 3) continue;
        const s = (e.textContent || '').trim();
        if (s.length < 10) continue;
        const er = e.getBoundingClientRect();
        if (!er.width || !er.height) continue;
        const ix = Math.min(er.right, r.right) - Math.max(er.left, r.left);
        const iy = Math.min(er.bottom, r.bottom) - Math.max(er.top, r.top);
        if (ix <= 0 || iy <= 0 || ix * iy < 0.5 * er.width * er.height) continue;
        seen++;
        const ecs = getComputedStyle(e);
        if (ecs.visibility === 'hidden' || +ecs.opacity < 0.25) continue;
        // Skip text inside its own opaque card/button (stop at lowest common ancestor containing vid!)
        let own = false;
        for (let a = e; a && a !== document.body; a = a.parentElement) {
          if (a.contains(vid)) break;
          const abc = parseCol(getComputedStyle(a).backgroundColor);
          if (abc && abc[3] >= 0.6) { own = true; break; }
        }
        if (own) continue;
        const fc = parseCol(ecs.color);
        if (fc && fc[3] > 0.4 && NadirMap.oklab(fc[0], fc[1], fc[2])[0] > 0.65) { hasLightText = true; break; }
      }
      if (hasLightText) {
        vid.setAttribute('data-nadir-t', 'scrim');
        // If video is very bright (avgL > 0.72), strengthen scrim slightly so white hero text is razor crisp
        if (avgL > 0.72) {
          const k = markOf(vid);
          iconRules.set(k + ':vscrim', `${sel(k, '')}{filter:brightness(0.42) contrast(1.08) saturate(0.95) !important}`);
        }
      }
    }
  }
  function ensureImgStyle() {
    if (imgStyle) return;
    imgStyle = document.createElement('style');
    imgStyle.media = 'screen';
    imgStyle.className = 'nadir-images stylus';
    imgStyle.textContent = Object.entries(NadirImageCSS).filter(([k]) => k !== 'dim' || settings.dimImages)
      .map(([k, v]) => `img[data-nadir-t="${k}"],svg[data-nadir-t="${k}"],image[data-nadir-t="${k}"],video[data-nadir-t="${k}"]{${v}}`).join('\n');
    (document.head || document.documentElement).appendChild(imgStyle);
  }
  // Lightweight hero-video scrim rescue even for native dark themes whose unfinished .dark class traps white text on bright daytime sky <video>s
  function rescueNativeHeroVideos() {
    const parseCol = (s) => __nadirParseColor ? __nadirParseColor(s) : null;
    const run = () => {
      let touched = false;
      for (const vid of document.querySelectorAll('video')) {
        if (vid.hasAttribute('data-nadir-t')) continue;
        const r = vid.getBoundingClientRect();
        if (r.width * r.height < 80000 || r.top > innerHeight || r.bottom < 0) continue;
        const avgL = videoAvgL(vid);
        if (avgL < 0.65) continue;
        let hasLightText = false;
        for (const e of document.querySelectorAll('h1, h2, h3, p, a, span')) {
          if (e.childElementCount > 3) continue;
          const s = (e.textContent || '').trim();
          if (s.length < 10) continue;
          const er = e.getBoundingClientRect();
          if (!er.width || !er.height) continue;
          const ix = Math.min(er.right, r.right) - Math.max(er.left, r.left);
          const iy = Math.min(er.bottom, r.bottom) - Math.max(er.top, r.top);
          if (ix <= 0 || iy <= 0 || ix * iy < 0.5 * er.width * er.height) continue;
          const ecs = getComputedStyle(e);
          if (ecs.visibility === 'hidden' || +ecs.opacity < 0.25) continue;
          let own = false;
          for (let a = e; a && a !== document.body; a = a.parentElement) {
            if (a.contains(vid)) break;
            const abc = parseCol(getComputedStyle(a).backgroundColor);
            if (abc && abc[3] >= 0.6) { own = true; break; }
          }
          if (own) continue;
          const fc = parseCol(ecs.color);
          if (fc && fc[3] > 0.4 && NadirMap.oklab(fc[0], fc[1], fc[2])[0] > 0.68) { hasLightText = true; break; }
        }
        if (hasLightText) {
          ensureImgStyle();
          vid.setAttribute('data-nadir-t', 'scrim');
          if (avgL > 0.72) {
            const k = markOf(vid);
            iconRules.set(k + ':vscrim', `${sel(k, '')}{filter:brightness(0.42) contrast(1.08) saturate(0.95) !important}`);
          }
          touched = true;
        }
      }
      if (touched) writeIconRules();
    };
    setTimeout(run, 350);
    setTimeout(run, 1200);
  }

  // ---------------- site's own dark theme ----------------
  const DARK_Q = /\(\s*prefers-color-scheme\s*:\s*dark\s*\)/gi, LIGHT_Q = /\(\s*prefers-color-scheme\s*:\s*light\s*\)/gi;
  // overflow-block is "scroll" on a screen and "paged" on paper: a page prints with its light rules
  const flipMedia = (t) => t.replace(DARK_Q, '(overflow-block: scroll)').replace(LIGHT_Q, '(overflow-block: paged)');
  const native = {
    on: false, undo: [], observer: null,
    flipRules(rules) {
      for (const rule of rules) {
        if (rule.media && rule.media.mediaText && /prefers-color-scheme/i.test(rule.media.mediaText)) {
          const old = rule.media.mediaText;
          try { rule.media.mediaText = flipMedia(old); this.undo.push(() => { try { rule.media.mediaText = old; } catch (e) {} }); } catch (e) {}
        }
        if (rule.cssRules) this.flipRules(rule.cssRules);
      }
    },
    async processSheetOwner(node) {
      if (node.__nadirNative) return;
      node.__nadirNative = true;
      const m = node.getAttribute && node.getAttribute('media');
      if (m && /prefers-color-scheme/i.test(m)) { node.setAttribute('media', flipMedia(m)); this.undo.push(() => node.setAttribute('media', m)); }
      const sh = node.sheet;
      if (!sh) return;
      let rules = null;
      try { rules = sh.cssRules; } catch (e) { rules = null; }
      if (rules) { this.flipRules(rules); return; }
      // cross-origin stylesheet: fetch its text, flip the queries, put the copy in its place
      if (node.tagName === 'LINK' && node.href) {
        const r = await send({type: 'fetch', url: node.href, as: 'text', noReferrer: noReferrer([node.href])});
        if (!r || !r.ok || !/prefers-color-scheme/i.test(r.text || '')) return;
        const base = node.href;
        const css = flipMedia(r.text).replace(/url\(\s*(['"]?)(?!data:|https?:|\/\/|#)([^'")]+)\1\s*\)/g, (_, q, u) => { try { return `url("${new URL(u, base).href}")`; } catch (e) { return _; } });
        const st = document.createElement('style');
        st.className = 'nadir-native'; st.textContent = css;
        node.after(st);
        const oldMedia = node.getAttribute('media');
        node.setAttribute('media', 'not all');
        this.undo.push(() => { st.remove(); if (oldMedia === null) node.removeAttribute('media'); else node.setAttribute('media', oldMedia); });
      }
    },
    apply() {
      if (this.on) return;
      this.on = true;
      document.documentElement.setAttribute('data-nadir-mm', 'on');
      const scan = () => {
        for (const n of document.querySelectorAll('link[rel~="stylesheet"], style')) if (!n.classList.contains('darkreader') && !n.classList.contains('nadir-native')) this.processSheetOwner(n);
        for (const s of document.querySelectorAll('picture source[media]')) {
          const m = s.getAttribute('media');
          if (/prefers-color-scheme/i.test(m) && !s.__nadirNative) { s.__nadirNative = true; s.setAttribute('media', flipMedia(m)); this.undo.push(() => s.setAttribute('media', m)); }
        }
        for (const sh of document.adoptedStyleSheets || []) { try { this.flipRules(sh.cssRules); } catch (e) {} }
      };
      scan();
      const cs = getComputedStyle(document.documentElement).colorScheme || '';
      const meta = document.querySelector('meta[name="color-scheme"]');
      if (/dark/.test(cs) || (meta && /dark/.test(meta.content))) {
        const st = document.createElement('style');
        st.media = 'screen'; // on <html> itself it would also give a printed page a black canvas
        st.className = 'nadir-native'; st.textContent = ':root:root:root{color-scheme:dark !important}';
        (document.head || document.documentElement).appendChild(st);
        this.undo.push(() => st.remove());
      }
      this.observer = new MutationObserver((muts) => {
        for (const m of muts) for (const n of m.addedNodes) {
          if (n.nodeType === 1 && (n.tagName === 'LINK' || n.tagName === 'STYLE')) {
            if (n.tagName === 'LINK' && !n.sheet) n.addEventListener('load', () => this.processSheetOwner(n), {once: true});
            else this.processSheetOwner(n);
          }
        }
      });
      this.observer.observe(document.documentElement, {subtree: true, childList: true});
    },
    revert() {
      if (!this.on) return;
      this.on = false;
      if (this.observer) this.observer.disconnect();
      for (const u of this.undo.reverse()) u();
      this.undo = [];
      for (const n of document.querySelectorAll('link,style')) delete n.__nadirNative;
    },
  };
  const toggle = {
    undo: [],
    apply(sel) {
      const m = sel.match(/^(html|body|:root)?(.*)$/);
      const rest = m[2];
      const targets = [document.documentElement, document.body].filter(Boolean);
      const cm = rest.match(/^\.([\w-]+)$/);
      const am = rest.match(/^\[([\w-]+)(?:[~|^*$]?=\s*["']?([\w-]+)["']?)?\s*(?:i\s*)?\]$/);
      if (cm) { for (const t of targets) if (!t.classList.contains(cm[1])) { t.classList.add(cm[1]); this.undo.push(() => t.classList.remove(cm[1])); } return true; }
      if (am) { for (const t of targets) { const old = t.getAttribute(am[1]); t.setAttribute(am[1], am[2] || 'dark'); this.undo.push(() => old === null ? t.removeAttribute(am[1]) : t.setAttribute(am[1], old)); } return true; }
      return false;
    },
    revert() { for (const u of this.undo.reverse()) u(); this.undo = []; },
  };

  // ---------------- analysis ----------------
  // __nadirExtract walks the DOM synchronously before its first await, so the engine is paused only for that walk
  function extractNow(extra) {
    let pr;
    withLightStyles(() => {
      pr = __nadirExtract({describe: false, thumbs: false, markSvg: true, maxImages: 120, srcMax: 4e6, sheetFilter: (sh) => !isEngineSheet(sh), extraSheets: extra || []});
    });
    return pr;
  }
  async function crossOriginSheets() {
    const out = [];
    const jobs = [];
    for (const sh of document.styleSheets) {
      if (isEngineSheet(sh)) continue;
      try { void sh.cssRules; continue; } catch (e) {}
      if (!sh.href) continue;
      jobs.push(send({type: 'fetch', url: sh.href, as: 'text', noReferrer: noReferrer([sh.href])}).then((r) => {
        if (!r || !r.ok) return;
        try { const s = new CSSStyleSheet(); s.replaceSync(r.text.replace(/@import[^;]+;/g, '')); out.push(s); } catch (e) {}
      }));
    }
    await Promise.race([Promise.all(jobs), sleep(700)]);
    return out;
  }
  async function stylesReady(maxMs) {
    if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, {once: true}));
    const deadline = performance.now() + maxMs;
    while (performance.now() < deadline) {
      const pending = [...document.querySelectorAll('link[rel~="stylesheet"]')].some((l) => !l.sheet && !l.disabled && (!l.media || l.media === 'all' || matchMedia(l.media).matches));
      if (!pending) break;
      await sleep(50);
    }
    await frames(2);
  }

  async function imageStats(page) {
    if (!page.images.length) return;
    // the screenshot must show the light page: never while the engine is active (revisits reuse cached decisions)
    const wantShot = isTop && !drOn && !document.hidden && page.images.some((im) =>
      (im.kind === 'svg' && im.useExt && im.vy >= 0 && im.vy + im.h <= innerHeight) ||
      (im.w * im.h >= 40000 && im.darkTextOver && im.vy < innerHeight && im.vy + im.h > 0)
    );
    let restore = null;
    if (wantShot && curtain) { curtain.style.transition = 'none'; curtain.style.opacity = '0'; await frames(2); restore = () => { if (curtain) { curtain.style.opacity = '1'; curtain.style.transition = ''; } }; }
    const pr = send({type: 'imgstats', images: page.images, noReferrer: noReferrer(page.images.map((im) => im.src)), wantShot, dims: {vw: page.vw, vh: page.vh, docH: page.docH}, dpr: devicePixelRatio});
    if (restore) { setTimeout(restore, 40); }
    const res = await pr;
    if (res && Array.isArray(res)) res.forEach((r, i) => Object.assign(page.images[i], r));
  }

  async function runModel(page, merge) {
    await imageStats(page);
    mark('imgstats');
    const slim = {vw: page.vw, vh: page.vh, docH: page.docH, darkness: page.darkness, canvasDark: page.canvasDark, stats: page.stats,
      tokens: page.tokens, rel: page.rel, images: page.images.map((im) => ({f: im.f, thumb: im.thumb, thumb64: im.thumb64 || null, ctx64: im.ctx64 || null, underTok: im.underTok, w: im.w, h: im.h, kind: im.kind, src: im.src}))};
    const res = await send({type: 'infer', page: slim});
    if (!res || res.error) throw new Error('inference failed: ' + (res && res.error));
    const entry = {mode: 'model', v: MODEL_VERSION, t: Date.now(), tokens: page.tokens.slice(0, 256).map((t) => ({role: t.role, rgba: t.rgba})),
      colors: res.colors, keep: res.keep, treat: {}, svg: {}, ctx: res.ctx, ms: res.ms, elemMs: res.elemMs};
    // the element head's decision for every measured image; the rest is measured and decided when the page shows it.
    // Pictures shown as they are go first: what is drawn over them is decided knowing that
    const els = res.elements || [];
    page.images.forEach((im, j) => { if (els[j] && im.kind === 'img') noteShown(im, decide(els[j], im.kind, im)); });
    page.images.forEach((im, j) => {
      const r = els[j];
      if (!r) return;
      const t = decide(r, im.kind, im);
      if (im.kind === 'svg') {
        if (im.useExt) { const el = document.querySelector(`[data-nadir-svg="${im.src}"]`); const sig = el && svgSig(el); if (sig) entry.svg[sig] = t.startsWith('adapt') ? 'invert' : t; }
        return;
      }
      entry.treat[cropKey(im.src, im.cropPx)] = t;
    });
    if (merge && site && site.mode === 'model') {
      // keep what earlier pages of this site taught us; this page's own answers win
      const seen = new Set(entry.tokens.map((t) => t.role + ':' + t.rgba.join(',')));
      const keepIdx = new Set(site.keep || []);
      site.tokens.forEach((t, i) => {
        if (entry.tokens.length >= 700) return;
        const k = t.role + ':' + t.rgba.join(',');
        if (seen.has(k)) return;
        if (keepIdx.has(i)) entry.keep.push(entry.tokens.length);
        entry.tokens.push(t); entry.colors.push(site.colors[i]);
      });
      entry.treat = Object.assign({}, site.treat, entry.treat);
      entry.svg = Object.assign({}, site.svg, entry.svg);
    }
    return entry;
  }

  function coverage(page, entry) {
    const known = new Set(entry.tokens.map((t) => t.role + ':' + t.rgba.join(',')));
    let tot = 0, hit = 0;
    for (const t of page.tokens) {
      const w = Math.exp(t.f[10] * 10) + 20 * t.f[19];
      tot += w; if (known.has(t.role + ':' + t.rgba.join(','))) hit += w;
    }
    return tot ? hit / tot : 1;
  }

  async function saveSite(entry) {
    site = entry;
    if (!isTop || chrome.extension.inIncognitoContext) return; // nothing about an incognito visit is stored
    // per-session blob: URLs and long inline images are used on this page but not stored
    const stored = entry.treat ? Object.assign({}, entry, {treat: Object.fromEntries(Object.entries(entry.treat).filter(([k]) => keepable(k)))}) : entry;
    await chrome.storage.local.set({[SITE_KEY]: stored});
  }
  function report(mode, extra) {
    if (isTop) send({type: 'status', status: Object.assign({mode, host: HOST, ms: Math.round(performance.now() - t0), timing}, extra || {})});
  }

  async function fresh(force) {
    await stylesReady(1200);
    mark('styles');
    const extra = await crossOriginSheets();
    mark('xsheets');
    let page = await extractNow(extra);
    mark('extract');
    if (DARK_THRESHOLD(page.darkness)) { await saveSite({mode: 'dark', t: Date.now()}); hideCurtain(); return report('dark'); }
    const sc = page.scheme;
    const forceModel = settings.forceModel.includes(HOST);
    let touched = false;
    if (!forceModel && (sc.darkMediaColorDecls >= 6 || sc.darkLinks > 0 || (sc.metaColorScheme && /dark/.test(sc.metaColorScheme)))) {
      touched = true;
      native.apply();
      await sleep(350); await frames(2);
      const p2 = await extractNow();
      if (DARK_THRESHOLD(p2.darkness)) { await saveSite({mode: 'native', t: Date.now()}); hideCurtain(); return report('native'); }
      native.revert();
      await frames(1);
    }
    if (!forceModel) {
      for (const [sel, n] of (sc.darkSelectors || []).slice(0, 3)) {
        if (n < 8 || !toggle.apply(sel)) continue;
        touched = true;
        await sleep(350); await frames(2);
        const p3 = await extractNow();
        if (DARK_THRESHOLD(p3.darkness)) { await saveSite({mode: 'class', sel, t: Date.now()}); hideCurtain(); rescueNativeHeroVideos(); return report('native', {sel}); }
        toggle.revert();
        await frames(1);
      }
    }
    if (touched) { page = await extractNow(extra); mark('extract2'); }
    const entry = await runModel(page, false);
    mark('model');
    applyMapping(entry);
    await frames(2);
    mark('applied');
    hideCurtain();
    await saveSite(entry);
    report('model', {infer: entry.ms, tokens: entry.tokens.length});
  }

  async function revisitModel() {
    applyMapping(site);   // instant: no flash on known sites
    hideCurtain();
    await stylesReady(2500);
    await sleep(300);
    const extra = await crossOriginSheets();
    const page = await extractNow(extra);
    const cov = coverage(page, site);
    if (cov < 0.92 || site.v !== MODEL_VERSION) {
      const entry = await runModel(page, site.v === MODEL_VERSION);
      applyMapping(entry);
      await saveSite(entry);
      return report('model', {infer: entry.ms, coverage: +cov.toFixed(2), tokens: entry.tokens.length});
    }
    report('model', {cached: true, coverage: +cov.toFixed(2)});
  }

  async function main() {
    if (isTop) showCurtain();
    const st = await chrome.storage.local.get(['settings', SITE_KEY]);
    settings = Object.assign({enabled: true, disabledHosts: [], forceModel: [], curtain: true, dimImages: false, iframes: true}, st.settings || {});
    site = st[SITE_KEY] || null;
    if (!settings.enabled || settings.disabledHosts.includes(HOST) || (!isTop && !settings.iframes)) {
      if (document.documentElement) document.documentElement.setAttribute('data-nadir-mm', 'off');
      hideCurtain(); return report('off');
    }
    if (!isTop) {
      // small frames (buttons, trackers) are not worth a model run
      await stylesReady(1500);
      if (innerWidth * innerHeight < 300 * 150) return;
      site = null; // frames are analysed fresh; their host cache belongs to their own top-level visits
    }
    if (site && site.mode !== 'model' && site.mode !== 'dark' && settings.forceModel.includes(HOST)) site = null;
    try {
      if (site && site.mode === 'model') return await revisitModel();
      if (site && site.mode === 'native') {
        native.apply(); hideCurtain();
        await stylesReady(2500); await sleep(400);
        const p = await extractNow();
        if (!DARK_THRESHOLD(p.darkness)) { native.revert(); site = null; return await fresh(); }
        return report('native');
      }
      if (site && site.mode === 'class') {
        if (document.documentElement) toggle.apply(site.sel);
        if (!document.body) await new Promise((r) => document.addEventListener('DOMContentLoaded', r, {once: true}));
        toggle.revert(); toggle.apply(site.sel); hideCurtain();
        await stylesReady(2500); await sleep(300);
        const p = await extractNow();
        if (!DARK_THRESHOLD(p.darkness)) { toggle.revert(); site = null; return await fresh(); }
        rescueNativeHeroVideos();
        return report('native', {sel: site.sel});
      }
      if (site && site.mode === 'dark') {
        hideCurtain();
        await stylesReady(2500);
        const p = await extractNow();
        if (DARK_THRESHOLD(p.darkness)) return report('dark');
        site = null;
      }
      if (!settings.curtain) hideCurtain();
      await fresh();
    } catch (e) {
      hideCurtain();
      report('error', {error: String(e && e.message || e).slice(0, 200)});
    }
  }

  // popup -> page commands
  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg.type === 'nadir:reanalyze' && isTop) {
      engineOff(); native.revert(); toggle.revert();
      chrome.storage.local.remove(SITE_KEY).then(() => location.reload());
      reply(true);
    }
    return false;
  });

  main();
})();
