// Reading Shelter: words, quotes and books from what you read.
// Plain ES module, no build step. Data lives in localStorage and syncs to Supabase when connected.

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nowISO = () => new Date().toISOString();
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const slug = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const ls = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast('Storage is full on this device'); } },
};

function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2600);
}

// ---------- seeded randomness, torn paper, barcode ----------
function hash(str) { let h = 2166136261; for (const c of String(str)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }
function rng(seed) { let s = hash(seed) || 1; return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 100000) / 100000; }; }

// A jagged polygon that hugs the box edges, in px offsets so it scales with any size.
function tear(seed, depth = 7) {
  const r = rng(seed), pts = [];
  const side = (n, f) => { for (let i = 0; i <= n; i++) pts.push(f(i / n, r() * depth)); };
  side(9, (t, j) => `calc(${(t * 100).toFixed(1)}% + ${(r() * 4 - 2).toFixed(1)}px) ${j.toFixed(1)}px`);
  side(7, (t, j) => `calc(100% - ${j.toFixed(1)}px) calc(${(t * 100).toFixed(1)}% + ${(r() * 4 - 2).toFixed(1)}px)`);
  side(9, (t, j) => `calc(${(100 - t * 100).toFixed(1)}% + ${(r() * 4 - 2).toFixed(1)}px) calc(100% - ${j.toFixed(1)}px)`);
  side(7, (t, j) => `${j.toFixed(1)}px calc(${(100 - t * 100).toFixed(1)}% + ${(r() * 4 - 2).toFixed(1)}px)`);
  return `polygon(${pts.join(',')})`;
}
const tearStyle = (seed, d) => `--tear:${tear(seed, d)}`;
function applyTears(root = document) {
  for (const el of $$('.torn,.torn-box,.empty', root)) if (!el.style.getPropertyValue('--tear')) el.style.setProperty('--tear', tear(el.id || el.textContent.slice(0, 20)));
}

function barcode(seed) {
  const r = rng('bc' + seed); let x = 0, bars = '';
  while (x < 104) { const w = 1 + Math.floor(r() * 3); if (r() > 0.4) bars += `<rect x="${x}" y="0" width="${w}" height="24"/>`; x += w + 1; }
  const digits = String(hash(seed)).padStart(10, '0').slice(0, 10) + String(hash(seed + 'x')).slice(0, 3);
  return `<svg class="barcode" viewBox="0 0 110 34" aria-hidden="true"><rect width="110" height="34" fill="#fff"/><g fill="#111" transform="translate(3,2)">${bars}</g><text x="55" y="33" font-size="7" text-anchor="middle" font-family="monospace" fill="#111">${digits}</text></svg>`;
}

// ---------- store ----------
// Every record: { id, kind: 'word'|'quote'|'book'|'prefs', data, updated_at, deleted }
const store = {
  items: ls.get('items', {}),
  dirty: new Set(ls.get('dirty', [])),
  save() { ls.set('items', this.items); ls.set('dirty', [...this.dirty]); },
  list(kind) { return Object.values(this.items).filter(i => i.kind === kind && !i.deleted).map(i => ({ id: i.id, ...i.data })); },
  get(id) { const i = this.items[id]; return i && !i.deleted ? { id, ...i.data } : null; },
  put(kind, data, id = data.id || uid()) {
    const { id: _, ...rest } = data;
    this.items[id] = { id, kind, data: rest, updated_at: nowISO(), deleted: false };
    this.dirty.add(id); this.save(); sync.soon(); return id;
  },
  del(id) { const i = this.items[id]; if (!i) return; i.deleted = true; i.updated_at = nowISO(); this.dirty.add(id); this.save(); sync.soon(); },
  merge(rows) {
    let changed = false;
    for (const r of rows) {
      const l = this.items[r.id];
      if (!l || r.updated_at > l.updated_at) { this.items[r.id] = { id: r.id, kind: r.kind, data: r.data, updated_at: r.updated_at, deleted: r.deleted }; this.dirty.delete(r.id); changed = true; }
    }
    if (changed) this.save(); return changed;
  },
};
const prefs = () => store.get('prefs') || { currentBook: null, dailyCount: 10, dailyMix: 'both' };
const setPrefs = p => store.put('prefs', { ...prefs(), ...p }, 'prefs');

// ---------- sync (Supabase) ----------
const getCfg = () => ls.get('supa', null) || (window.SHELTER_CONFIG?.supabaseUrl ? { url: window.SHELTER_CONFIG.supabaseUrl, key: window.SHELTER_CONFIG.supabaseKey } : null);
const SUPA_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
const sync = {
  sb: null, user: null, timer: null, busy: false,
  dot(s) { $('#syncDot').className = 'sync-dot ' + (s || ''); },
  async init() {
    const cfg = getCfg();
    this.renderSettings();
    if (!cfg) return;
    try {
      const { createClient } = await import(SUPA_URL);
      this.sb = createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true } });
      const { data } = await this.sb.auth.getSession();
      this.user = data.session?.user || null;
      this.sb.auth.onAuthStateChange((_e, s) => { this.user = s?.user || null; this.renderSettings(); });
      this.renderSettings();
      if (this.user) this.run();
    } catch (e) { console.error(e); this.dot('err'); }
  },
  soon() { clearTimeout(this.timer); this.timer = setTimeout(() => this.run(), 1200); },
  async run() {
    if (!this.sb || !this.user || this.busy || !navigator.onLine) return;
    this.busy = true; this.dot('busy');
    try {
      const ids = [...store.dirty];
      for (let i = 0; i < ids.length; i += 200) {
        const rows = ids.slice(i, i + 200).map(id => store.items[id]).filter(Boolean)
          .map(r => ({ id: r.id, kind: r.kind, data: r.data, updated_at: r.updated_at, deleted: r.deleted, user_id: this.user.id }));
        const { error } = await this.sb.from('items').upsert(rows);
        if (error) throw error;
        rows.forEach(r => { if (store.items[r.id]?.updated_at === r.updated_at) store.dirty.delete(r.id); });
      }
      store.save();
      const since = ls.get('pulledAt', '1970-01-01T00:00:00Z');
      let from = 0, latest = since, got = [];
      for (;;) {
        const { data, error } = await this.sb.from('items').select('*').gt('updated_at', since).order('updated_at').range(from, from + 999);
        if (error) throw error;
        got = got.concat(data); if (data.length) latest = data[data.length - 1].updated_at;
        if (data.length < 1000) break; from += 1000;
      }
      if (store.merge(got)) render();
      processInbox();
      ls.set('pulledAt', latest);
      this.dot('ok');
    } catch (e) { console.error(e); this.dot('err'); toast('Sync failed: ' + (e.message || e)); }
    this.busy = false;
  },
  renderSettings() {
    const cfg = getCfg();
    $('#cfgUrl').value = cfg?.url || ''; $('#cfgKey').value = cfg?.key || '';
    $('#cfgForm').hidden = !!(cfg && this.user);
    $('#authForm').hidden = !cfg || !!this.user;
    $('#signedIn').hidden = !this.user;
    $('#syncState').textContent = this.user ? `Signed in as ${this.user.email}. Your words, quotes and books sync to every device you sign in on.`
      : cfg ? 'Connected to Supabase. Sign in, or create your account on the first device.' : 'Not connected. Your data is saved on this device only.';
    if (!this.user) this.dot('');
  },
};

// ---------- books ----------
let grBooks = [], grMeta = {};
async function loadGoodreads() {
  try {
    const r = await fetch('data/books.json', { cache: 'no-cache' });
    grMeta = await r.json();
    ls.set('grBooks', grMeta);
  } catch { grMeta = ls.get('grBooks', { books: [] }); }
  grBooks = grMeta.books || [];
}
const fmtDate = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
function grNote() {
  const csv = store.get('grcsv'), live = grMeta.live_at;
  const parts = [];
  if (live) parts.push(`Goodreads last read automatically on ${fmtDate(live)}.`);
  const csvAt = [csv?.imported_at, grMeta.csv_at].filter(Boolean).sort().pop();
  if (csvAt) parts.push(`Last Goodreads export imported on ${fmtDate(csvAt)}.`);
  if (!live) parts.push('To add new Goodreads books, export your library again and tap Import Goodreads CSV.');
  return parts.join(' ');
}
// Goodreads books come from books.json (sync job) or an in-app CSV import, whichever is newer.
// Books added or edited in the app sit on top of both.
function allBooks() {
  const map = new Map();
  const csv = store.get('grcsv');
  const fileAt = grMeta.live_at || grMeta.csv_at || '';
  const covers = new Map(grBooks.map(b => [b.id, b.cover]));
  const base = csv && csv.imported_at > fileAt ? csv.books.map(b => ({ ...b, cover: covers.get(b.id) || b.cover })) : grBooks;
  for (const b of base) map.set(b.id, { ...b, source: 'goodreads' });
  for (const b of store.list('book')) {
    const merged = { ...(map.get(b.id) || {}) };
    for (const [k, v] of Object.entries(b)) if (v !== undefined && v !== null && v !== '') merged[k] = v;
    map.set(b.id, merged);
  }
  return [...map.values()].filter(b => !b.hidden && b.title);
}
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
    else f += c;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h.replace(/^\ufeff/, '').trim(), (r[i] || '').trim()])));
}
function importGoodreadsCSV(text) {
  const clean = v => String(v || '').replace(/^=?"?|"$/g, '').trim();
  const rows = parseCSV(text);
  if (!rows.length || !('Book Id' in rows[0])) { toast('That is not a Goodreads library export'); return; }
  const books = rows.filter(r => clean(r['Book Id'])).map(r => {
    const isbn = clean(r['ISBN13']) || clean(r['ISBN']);
    return {
      id: 'gr-' + clean(r['Book Id']), gr_id: clean(r['Book Id']), title: clean(r['Title']).replace(/\s*\([^()]*#\d[^()]*\)$/, ''),
      author: clean(r['Author']), isbn, shelf: clean(r['Exclusive Shelf']) || 'to-read', rating: clean(r['My Rating']),
      read_at: clean(r['Date Read']).replace(/\//g, '-'), added_at: clean(r['Date Added']).replace(/\//g, '-'),
      cover: isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg` : '',
    };
  });
  store.put('grcsv', { imported_at: nowISO(), books }, 'grcsv');
  const by = s => books.filter(b => b.shelf === s).length;
  toast(`Imported ${books.length} books: ${by('currently-reading')} reading, ${by('to-read')} want to read, ${by('read')} read`);
  render();
}
const bookById = id => allBooks().find(b => b.id === id) || null;
function bookOptions(sel, withAll) {
  const when = b => String(b.read_at || b.added_at || b.started || '');
  const rank = b => b.shelf === 'currently-reading' ? 0 : b.shelf === 'read' ? 1 : 2;
  const bs = allBooks().sort((a, b) => rank(a) - rank(b) || when(b).localeCompare(when(a)) || a.title.localeCompare(b.title));
  return (withAll ? `<option value="">All books</option>` : `<option value="">No book</option>`) +
    bs.map(b => `<option value="${esc(b.id)}" ${b.id === sel ? 'selected' : ''}>${esc(b.title)}</option>`).join('');
}

// ---------- covers: halftone cutouts ----------
const htCache = new Map();
// A colour fragment of a cover, for the collage pieces. crop = [x, y, w, h] as fractions.
function halftone(src, crop = [0, 0, 1, 1]) {
  const key = src + crop.join();
  if (htCache.has(key)) return htCache.get(key);
  const p = new Promise((res, rej) => {
    const img = new Image(); img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const sx = crop[0] * img.naturalWidth, sy = crop[1] * img.naturalHeight, sw = crop[2] * img.naturalWidth, sh = crop[3] * img.naturalHeight;
        const W = 320, H = Math.round(W * sh / sw);
        const c = document.createElement('canvas'); c.width = W; c.height = H;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.filter = 'saturate(1.25) contrast(1.08)'; x.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
        res(c.toDataURL('image/jpeg', .85));
      } catch (e) { rej(e); }
    };
    img.onerror = rej; img.src = src;
  });
  htCache.set(key, p); return p;
}
// Book lists show the real cover, untouched.
function coverHTML(book) {
  if (!book?.cover) return `<div class="cover ph"><span>${esc(book?.title || 'Untitled')}</span></div>`;
  return `<div class="cover"><img class="real" src="${esc(book.cover)}" alt="Cover of ${esc(book.title)}" loading="lazy"></div>`;
}
function hydrateCovers(root = document) {
  for (const img of $$('img.real:not([data-ok])', root)) {
    img.dataset.ok = 1;
    img.addEventListener('error', () => { const c = img.parentNode; c.classList.add('ph'); c.innerHTML = `<span>${esc(img.alt.replace('Cover of ', ''))}</span>`; }, { once: true });
  }
  for (const img of $$('img.ht:not([src])', root)) {
    const crop = (img.dataset.crop || '0,0,1,1').split(',').map(Number);
    halftone(img.dataset.src, crop).then(u => { img.src = u; }).catch(() => { img.classList.add('raw'); img.src = img.dataset.src; });
  }
}

// ---------- collage posters, cut from the covers of books you've read ----------
function cutShape(r) {
  // Irregular scissor-cut outline, as polygon percentages.
  const pts = [], n = 11;
  for (let i = 0; i < n; i++) {
    const t = i / n, side = Math.floor(t * 4), f = (t * 4) % 1, j = 2 + r() * 13;
    const [x, y] = side === 0 ? [f * 100, j] : side === 1 ? [100 - j, f * 100] : side === 2 ? [100 - f * 100, 100 - j] : [j, 100 - f * 100];
    pts.push(`${x.toFixed(1)}% ${y.toFixed(1)}%`);
  }
  return `polygon(${pts.join(',')})`;
}
function collageSources() {
  const withCover = allBooks().filter(b => b.cover);
  const read = withCover.filter(b => b.shelf === 'read');
  return read.length >= 3 ? read : withCover;
}
const SLOTS = [[54, -4, 34], [76, 30, 30], [2, 44, 28], [40, 52, 30], [80, -8, 22], [24, 2, 22]];
function posterHTML(titleLines, seed, kind) {
  const r = rng('poster' + seed + new Date().toDateString());
  const books = collageSources().map(b => [r(), b]).sort((x, y) => x[0] - y[0]).map(x => x[1]);
  const n = kind === 'tall' ? 5 : kind === 'short' ? 3 : 4;
  const pieces = [];
  for (let i = 0; i < n && books.length; i++) {
    const b = books[i % books.length];
    const [l, t, w] = SLOTS[i];
    const cw = .4 + r() * .35, ch = .3 + r() * .3;
    const crop = [r() * (1 - cw), r() * (1 - ch), cw, ch].map(v => v.toFixed(3)).join();
    const shape = cutShape(r);
    pieces.push(`<div class="piece" style="left:${(l + r() * 6 - 3).toFixed(1)}%;top:${(t + r() * 10 - 5).toFixed(1)}%;width:${(w + r() * 6).toFixed(1)}%;transform:rotate(${(r() * 24 - 12).toFixed(1)}deg)">
      <div class="scrap" style="clip-path:${shape}"><img class="ht" data-src="${esc(b.cover)}" data-crop="${crop}" alt="" style="clip-path:${shape}"></div></div>`);
  }
  const words = store.list('word');
  const sticker = words.length ? words[Math.floor(r() * words.length)].word : ['read', 'shh', 'page 1', 'dog-eared'][Math.floor(r() * 4)];
  const strips = titleLines.map((line, i) => `<span class="strip" style="${tearStyle(seed + line, 5)};transform:rotate(${(r() * 6 - 3).toFixed(1)}deg);margin-left:${(i * (8 + r() * 10)).toFixed(0)}px">${esc(line)}</span>`).join('');
  return `<div class="pieces" aria-hidden="true">${pieces.join('')}</div>
    <h1 class="strips">${strips}</h1>
    <span class="sticker" style="transform:rotate(${(r() * 20 - 10).toFixed(0)}deg)" aria-hidden="true">*${esc(sticker)}*</span>
    ${kind === 'tall' ? `<p class="poster-date">${esc(new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))}</p>` : ''}
    <div class="poster-bc" aria-hidden="true">${barcode(seed)}</div>`;
}
function renderPoster(view) {
  const el = $(`#v-${view} .poster`); if (!el) return;
  const kind = el.classList.contains('tall') ? 'tall' : el.classList.contains('short') ? 'short' : '';
  el.innerHTML = posterHTML(el.dataset.title.split('|'), el.dataset.seed, kind);
  hydrateCovers(el);
}

// ---------- dictionary ----------
const dictCache = ls.get('dictCache3', {});
async function lookup(word) {
  const key = word.toLowerCase().trim();
  if (dictCache[key]) return dictCache[key];
  const gt = fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&hl=en&dt=t&dt=bd&dj=1&q=${encodeURIComponent(key)}`).then(r => r.ok ? r.json() : null).catch(() => null);
  const fd = fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`).then(r => r.ok ? r.json() : null).catch(() => null);
  let [g, f] = await Promise.all([gt, fd]);
  const out = { word: key, ipaUK: '', ipaUS: '', ipa: '', main: '', groups: [], senses: {}, definition_en: '', audio: '' };
  if (Array.isArray(f) && f[0]) {
    const ph = f.flatMap(e => e.phonetics || []);
    out.ipaUK = ph.find(p => /-uk\./.test(p.audio || '') && p.text)?.text || '';
    out.ipaUS = ph.find(p => /-us\./.test(p.audio || '') && p.text)?.text || '';
    out.ipa = f[0].phonetic || ph.find(p => p.text)?.text || out.ipaUS || out.ipaUK;
    out.audio = ph.find(p => p.audio)?.audio || '';
    out.definition_en = f[0].meanings?.[0]?.definitions?.[0]?.definition || '';
    // English senses per part of speech, to tell the Vietnamese meanings apart.
    const senses = {};
    for (const en of f) for (const m of en.meanings || []) {
      const list = senses[m.partOfSpeech] ||= [];
      for (const d of m.definitions || []) if (list.length < 3) list.push({ d: d.definition, ex: d.example || '' });
    }
    out.senses = senses;
    out.word = f[0].word || key;
  }
  if (g) {
    out.main = (g.sentences || []).map(s => s.trans || '').join('').trim();
    out.groups = (g.dict || []).map(d => ({ pos: d.pos, terms: (d.entry || []).slice(0, 12).map(e => ({ vi: e.word, en: (e.reverse_translation || []).slice(0, 4).join(', ') })) }));
  } else {
    const m = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(key)}&langpair=en|vi`).then(r => r.json()).catch(() => null);
    out.main = m?.responseData?.translatedText || '';
  }
  // Every sense: English definition + example, from Free Dictionary, or Wiktionary when that has nothing.
  let full = [];
  if (Array.isArray(f)) for (const en of f) for (const m of en.meanings || []) for (const d of m.definitions || [])
    full.push({ pos: m.partOfSpeech, en: d.definition, ex: d.example || '' });
  if (full.length < 2) {
    const w = await fetch(`https://en.wiktionary.org/api/rest_v1/page/definition/${encodeURIComponent(key)}`).then(r => r.ok ? r.json() : null).catch(() => null);
    const strip = h => String(h || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    const wk = (w?.en || []).flatMap(p => (p.definitions || []).map(d => ({ pos: (p.partOfSpeech || '').toLowerCase(), en: strip(d.definition), ex: strip((d.examples || [])[0] || (d.parsedExamples || [])[0]?.example) })));
    if (wk.length > full.length) full = wk.filter(x => x.en);
  }
  // Keep it readable: at most 5 senses per part of speech, 14 in all, most common part of speech first.
  const perPos = {};
  full = full.filter(x => x.en && (perPos[x.pos] = (perPos[x.pos] || 0) + 1) <= 5).slice(0, 14);
  if (full.length) {
    const vi = await translateLines(full.map(x => x.en));
    full.forEach((x, i) => { x.vi = vi[i] || ''; });
  }
  out.full = full;
  if (!out.main && !out.groups.length && !out.ipa && !full.length) throw new Error('No result');
  dictCache[key] = out;
  const keys = Object.keys(dictCache); if (keys.length > 400) delete dictCache[keys[0]];
  ls.set('dictCache3', dictCache);
  return out;
}
function speak(word, audio) {
  if (audio) { new Audio(audio).play().catch(() => speak(word)); return; }
  if (!('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(word); u.lang = 'en-US'; speechSynthesis.cancel(); speechSynthesis.speak(u);
}

let sugAbort, sugIdx = -1;
async function suggest(q) {
  const ul = $('#suggest');
  if (!q.trim()) { ul.innerHTML = ''; return; }
  sugAbort?.abort(); sugAbort = new AbortController();
  const saved = store.list('word').filter(w => w.word.toLowerCase().startsWith(q.toLowerCase())).slice(0, 3);
  let list = [];
  try { list = await fetch(`https://api.datamuse.com/sug?s=${encodeURIComponent(q)}&max=8`, { signal: sugAbort.signal }).then(r => r.json()); } catch (e) { if (e.name === 'AbortError') return; }
  const seen = new Set();
  const rows = [...saved.map(w => ({ w: w.word, note: w.meaning_vi })), ...list.map(s => ({ w: s.word, note: dictCache[s.word]?.main || '' }))]
    .filter(r => !seen.has(r.w.toLowerCase()) && seen.add(r.w.toLowerCase())).slice(0, 8);
  sugIdx = -1;
  ul.innerHTML = rows.map(r => `<li><button type="button" data-w="${esc(r.w)}"><span>${esc(r.w)}</span><small>${esc(r.note)}</small></button></li>`).join('');
}

// Up to 3 meaning lines: one per part of speech (Google lists the most common first),
// each with its top Vietnamese words. A word with one part of speech is split into lines by sense.
const POS_VI = { noun: 'n', verb: 'v', adjective: 'adj', adverb: 'adv', preposition: 'prep', pronoun: 'pron', conjunction: 'conj', interjection: 'interj', abbreviation: 'abbr', phrase: 'phr' };
function senseLines(groups, main) {
  groups = (groups || []).filter(g => g.terms?.length);
  if (!groups.length) return main ? [{ pos: '', vi: main }] : [];
  if (groups.length >= 2) return groups.slice(0, 3).map(g => ({ pos: POS_VI[g.pos] || g.pos, vi: g.terms.slice(0, 4).map(t => t.vi).join(', ') }));
  // One part of speech: cluster its words by the English sense they translate back to.
  const g = groups[0], clusters = [];
  for (const t of g.terms) {
    const key = (t.en || '').split(',')[0].trim().toLowerCase();
    const c = clusters.find(c => key && c.keys.has(key)) || clusters[clusters.push({ keys: new Set(), vi: [] }) - 1];
    (t.en || '').split(',').map(x => x.trim().toLowerCase()).filter(Boolean).forEach(k => c.keys.add(k));
    if (c.vi.length < 4) c.vi.push(t.vi);
  }
  return clusters.slice(0, 3).map(c => ({ pos: POS_VI[g.pos] || g.pos, vi: c.vi.join(', ') }));
}
const meaningText = lines => lines.map(l => (l.pos ? `(${l.pos}) ` : '') + l.vi).join(' · ');
const wordLines = w => w.senses_saved?.length ? w.senses_saved.map(x => ({ pos: x.pos, vi: x.vi })) : w.meanings?.length ? senseLines(w.meanings, w.meaning_main) : (w.meaning_vi ? [{ pos: '', vi: w.meaning_vi }] : []);

async function translateLines(lines) {
  const text = lines.map((l, i) => `${i + 1}. ${l}`).join('\n');
  const one = await translateVi(text);
  const parts = one.split(/\n+/).map(x => x.replace(/^\s*\d+\s*[.)]\s*/, '').trim()).filter(Boolean);
  if (parts.length === lines.length) return parts;
  return Promise.all(lines.map(l => translateVi(l)));   // numbering got lost: translate one by one
}
async function translateVi(text) {
  const j = await fetch(`https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=vi&dt=t&dj=1&q=${encodeURIComponent(text)}`).then(r => r.ok ? r.json() : null).catch(() => null);
  if (j) return (j.sentences || []).map(x => x.trans || '').join('').trim();
  const m = await fetch(`https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=en|vi`).then(r => r.json()).catch(() => null);
  return m?.responseData?.translatedText || '';
}
async function showEntry(word) {
  word = word.trim(); if (!word) return;
  $('#dictInput').value = word; $('#suggest').innerHTML = '';
  const box = $('#dictResult'); box.innerHTML = `<p class="loading">Looking up “${esc(word)}”…</p>`;
  let e;
  try { e = await lookup(word); } catch {
    box.innerHTML = `<div class="entry" style="${tearStyle('nf' + word)}"><p>No result for “${esc(word)}”. Check the spelling, or you may be offline.</p></div>`; return;
  }
  const hist = ls.get('history', []).filter(h => h !== e.word); hist.unshift(e.word); ls.set('history', hist.slice(0, 30));
  const p = prefs();
  const existing = store.list('word').find(w => w.word.toLowerCase() === e.word.toLowerCase());
  const ipas = [e.ipaUK && `<span><b>UK</b>${esc(e.ipaUK)}</span>`, e.ipaUS && `<span><b>US</b>${esc(e.ipaUS)}</span>`].filter(Boolean);
  if (!ipas.length && e.ipa) ipas.push(`<span>${esc(e.ipa)}</span>`);
  const full = e.full || [];
  const savedKeys = new Set((existing?.senses_saved || []).map(x => x.en));
  const isOn = (x, i) => savedKeys.size ? savedKeys.has(x.en) : i === 0;
  const byPos = [];
  full.forEach((x, i) => { let g = byPos.find(g => g.pos === x.pos); if (!g) byPos.push(g = { pos: x.pos, items: [] }); g.items.push({ ...x, i }); });
  const quick = senseLines(e.groups, e.main);
  box.innerHTML = `<article class="entry" style="${tearStyle('en' + e.word)}">
    <div class="hd"><h2 class="w">${esc(e.word)}</h2><button class="icon-btn" id="say" aria-label="Pronounce"><svg><use href="#i-speak"/></svg></button></div>
    <div class="ipas">${ipas.join('') || '<span>No IPA found</span>'}</div>
    ${quick.length ? `<p class="quick">${quick.map(l => `${l.pos ? `<b class="pos-tag">${esc(l.pos)}</b>` : ''}${esc(l.vi)}`).join('<br>')}</p>` : ''}
    ${full.length ? `<p class="sub hint">All ${full.length} meanings are below. Tap the ones that fit your book, then save.</p>
    ${byPos.map(g => `<div class="pos"><h3>${esc(g.pos || 'meaning')}</h3>${g.items.map(x => `
      <button type="button" class="sense-card${isOn(x, x.i) ? ' on' : ''}" data-i="${x.i}" aria-pressed="${isOn(x, x.i)}">
        <span class="tick" aria-hidden="true"></span>
        <span class="vi">${esc(x.vi || x.en)}</span>
        <span class="en">${esc(x.en)}</span>
        ${x.ex ? `<span class="exm">“${esc(x.ex)}”</span>` : ''}
      </button>`).join('')}</div>`).join('')}` : '<p class="sub hint">No detailed meanings found for this word. Paste the sentence from your book below to see how it reads there.</p>'}
    <form class="save-bar" id="saveForm">
      <label class="full">Sentence from the book (optional)<textarea id="saveEx" rows="2" placeholder="Paste the sentence where you met this word">${esc(existing?.example || '')}</textarea></label>
      <div class="ctx-row"><button type="button" class="btn ghost small" id="ctxBtn">Translate this sentence</button><p class="ctx" id="ctxOut">${esc(existing?.example_vi || '')}</p></div>
      <select id="saveBook" aria-label="Book">${bookOptions(existing?.book || p.currentBook)}</select>
      <button class="btn" type="submit">${existing ? 'Update saved word' : 'Save word'}</button>
    </form>
  </article>`;
  box.querySelectorAll('.sense-card').forEach(c => c.onclick = () => { c.classList.toggle('on'); c.setAttribute('aria-pressed', c.classList.contains('on')); });
  const lines = quick;
  $('#say').onclick = () => speak(e.word, e.audio);
  $('#ctxBtn').onclick = async () => {
    const sent = $('#saveEx').value.trim(); if (!sent) { toast('Paste the sentence first'); return; }
    $('#ctxOut').textContent = 'Translating…';
    $('#ctxOut').textContent = await translateVi(sent) || 'Could not translate. Are you online?';
  };
  $('#saveForm').onsubmit = ev => {
    ev.preventDefault();
    const book = $('#saveBook').value || null;
    const chosen = [...box.querySelectorAll('.sense-card.on')].map(c => full[+c.dataset.i]).filter(Boolean)
      .map(x => ({ pos: POS_VI[x.pos] || x.pos, vi: x.vi || x.en, en: x.en, ex: x.ex }));
    const meaning = chosen.length ? chosen.map(x => (x.pos ? `(${x.pos}) ` : '') + x.vi).join(' · ') : (meaningText(lines) || e.main || '');
    const ctx = $('#ctxOut').textContent.trim();
    store.put('word', {
      ...(existing || {}), id: undefined, word: e.word, ipa: e.ipaUK || e.ipa || e.ipaUS, ipa_us: e.ipaUS, pos: e.groups.map(g => g.pos).join(', '),
      meaning_vi: meaning, meaning_main: e.main, meanings: e.groups, senses_saved: chosen, definition_en: e.definition_en,
      example: $('#saveEx').value.trim(), example_vi: ctx && !/^(Translating|Could not)/.test(ctx) ? ctx : (existing?.example_vi || ''),
      book, added: existing?.added || nowISO(),
    }, existing?.id);
    if (book) setPrefs({ currentBook: book });
    toast(existing ? 'Word updated' : `Saved “${e.word}”${book ? ' to ' + (bookById(book)?.title || 'book') : ''}`);
    showEntry(e.word);
  };
  renderHistory();
}
function renderHistory() {
  const h = ls.get('history', []);
  $('#dictHistory').innerHTML = h.length && !$('#dictResult').innerHTML ? `<div class="hist"><h2>Recent searches</h2><div class="chips">${h.slice(0, 16).map(w => `<button class="chip" data-w="${esc(w)}">${esc(w)}</button>`).join('')}</div></div>` : '';
}

// ---------- explain a passage (Claude, through the Supabase "explain" function) ----------
async function explainPassage(text, bookId) {
  if (!sync.sb || !sync.user) throw new Error('Sign in first (Settings), so the app can use Explain.');
  const b = bookById(bookId);
  const { data, error } = await sync.sb.functions.invoke('explain', { body: { text, book: b?.title || '', author: b?.author || '' } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch {}
    throw new Error(msg);
  }
  return { gist: data.gist, terms: data.terms || [], context: data.context, why: data.why, note: data.note, at: nowISO() };
}
const paras = t => String(t || '').split(/\n+/).filter(Boolean).map(x => `<p>${esc(x)}</p>`).join('');
function explainHTML(x) {
  return `<div class="explain">
    ${x.note ? `<p class="ex-note">${esc(x.note)}</p>` : ''}
    ${x.gist ? `<h3>Ý chính</h3>${paras(x.gist)}` : ''}
    ${x.terms?.length ? `<h3>Các khái niệm</h3><dl>${x.terms.map(t => `<dt>${esc(t.term)}</dt><dd>${paras(t.explain)}</dd>`).join('')}</dl>` : ''}
    ${x.context ? `<h3>Bối cảnh</h3>${paras(x.context)}` : ''}
    ${x.why ? `<h3>Vì sao quan trọng</h3>${paras(x.why)}` : ''}
  </div>`;
}
function renderExplainView() {
  const sel = $('#exBook').value || prefs().currentBook || '';
  $('#exBook').innerHTML = bookOptions(sel);
  const pending = ls.get('explainDraft', null);
  if (pending && !$('#exText').value) $('#exText').value = pending;
}
async function runExplainView() {
  const text = $('#exText').value.trim(), bookId = $('#exBook').value || null, out = $('#exOut');
  if (!text) { toast('Paste a passage first'); return; }
  ls.set('explainDraft', text);
  $('#exGo').disabled = true;
  out.innerHTML = `<p class="loading">Explaining… (about 10–20 seconds)</p>`;
  try {
    const x = await explainPassage(text, bookId);
    out.innerHTML = `<article class="entry" style="${tearStyle('ex' + text.length)}">${explainHTML(x)}
      <div class="row"><button class="btn" id="exSave">Save as quote with this explanation</button></div></article>`;
    applyTears(out);
    $('#exSave').onclick = () => {
      store.put('quote', { text, book: bookId, page: '', note: '', explain: x, added: nowISO() });
      if (bookId) setPrefs({ currentBook: bookId });
      ls.set('explainDraft', null); toast('Saved to Quotes'); $('#exSave').disabled = true;
    };
  } catch (e) { out.innerHTML = `<p class="loading">${esc(e.message || e)}</p>`; }
  $('#exGo').disabled = false;
}

// ---------- OCR ----------
let tess;
async function ocr(src, status, whole = false) {
  status('Reading the page… (first time downloads about 10 MB)');
  if (!tess) {
    await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'; s.onload = res; s.onerror = rej; document.head.append(s); });
    tess = await window.Tesseract.createWorker('eng', 1, { logger: m => m.status === 'recognizing text' && status(`Reading the page… ${Math.round(m.progress * 100)}%`) });
  }
  // src is the cropped canvas. Scale so the text is big enough but not huge.
  const long = Math.max(src.width, src.height), sc = Math.min(2400 / long, Math.max(1, 1600 / src.width));
  const c = document.createElement('canvas'); c.width = Math.round(src.width * sc); c.height = Math.round(src.height * sc);
  const x = c.getContext('2d'); x.filter = 'grayscale(1) contrast(1.3)'; x.drawImage(src, 0, 0, c.width, c.height);
  // A cropped passage is read as one block, line by line (mode 6). A whole photo may hold two pages,
  // so it uses automatic layout (mode 3) and the lines are then put back in column order.
  await tess.setParameters({ tessedit_pageseg_mode: whole ? '3' : '6' });
  const { data } = await tess.recognize(c);
  return linesToText(data);
}
// Split lines into columns: lines whose horizontal spans overlap belong to the same column.
function columnsOf(lines) {
  const parent = lines.map((_, i) => i), find = i => parent[i] === i ? i : (parent[i] = find(parent[i]));
  for (let i = 0; i < lines.length; i++) for (let j = i + 1; j < lines.length; j++) {
    const a = lines[i].bbox, b = lines[j].bbox, ov = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    if (ov > 0.3 * Math.min(a.x1 - a.x0, b.x1 - b.x0)) parent[find(i)] = find(j);
  }
  const cols = {};
  lines.forEach((l, i) => (cols[find(i)] ||= []).push(l));
  return Object.values(cols).sort((a, b) => Math.min(...a.map(l => l.bbox.x0)) - Math.min(...b.map(l => l.bbox.x0)));
}
// Rebuild the text from Tesseract's lines, sorted by where they sit on the page.
function linesToText(data) {
  let lines = (data.lines || []).filter(l => l.text.trim() && (l.confidence ?? 100) > 20);
  if (!lines.length) return cleanOcr(data.text || '');
  // Page numbers and stray marks would glue columns together, so they are left out.
  lines = lines.filter(l => !/^\W*\d{0,4}\W*$/.test(l.text.trim()));
  return columnsOf(lines).map(rowsToText).filter(Boolean).join('\n\n');
}
function rowsToText(lines) {
  const mid = l => (l.bbox.y0 + l.bbox.y1) / 2;
  lines = lines.slice().sort((a, b) => mid(a) - mid(b) || a.bbox.x0 - b.bbox.x0);
  // Lines on the same row (Tesseract sometimes splits one line in two) are joined left to right.
  const rows = [];
  for (const l of lines) {
    const r = rows[rows.length - 1], h = l.bbox.y1 - l.bbox.y0;
    if (r && Math.abs(mid(l) - r.mid) < h * 0.4) { r.parts.push(l); r.parts.sort((a, b) => a.bbox.x0 - b.bbox.x0); }
    else rows.push({ mid: mid(l), h, parts: [l] });
  }
  const hs = rows.map(r => r.h).sort((a, b) => a - b), lh = hs[Math.floor(hs.length / 2)] || 20;
  let out = '', prevBottom = null;
  for (const r of rows) {
    const text = r.parts.map(l => l.text.trim()).join(' ');
    const top = Math.min(...r.parts.map(l => l.bbox.y0));
    if (out) out += prevBottom !== null && top - prevBottom > lh * 0.9 ? '\n\n' : '\n';   // a big gap starts a new paragraph
    out += text; prevBottom = Math.max(...r.parts.map(l => l.bbox.y1));
  }
  return cleanOcr(out);
}
const cleanOcr = t => t.replace(/-\n(\w)/g, '$1').replace(/([^\n])\n(?!\n)/g, '$1 ').replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n\n').trim();

// Crop step: show the photo with a box she can drag and resize, then hand back a canvas of the box.
async function cropPhoto(file, root) {
  let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const box = $('#qCrop', root); box.hidden = false;
  const stage = $('.crop-stage', box), img = $('canvas', stage), sel = $('.crop-sel', stage);
  let r = { x: .06, y: .06, w: .88, h: .88 };   // fractions of the image
  const draw = () => {
    const maxW = stage.parentElement.clientWidth - 28, maxH = Math.min(window.innerHeight * .55, 520);
    const k = Math.min(maxW / bmp.width, maxH / bmp.height);
    img.width = Math.round(bmp.width * k); img.height = Math.round(bmp.height * k);
    stage.style.width = img.width + 'px'; stage.style.height = img.height + 'px';
    img.getContext('2d').drawImage(bmp, 0, 0, img.width, img.height); place();
  };
  const place = () => Object.assign(sel.style, { left: r.x * 100 + '%', top: r.y * 100 + '%', width: r.w * 100 + '%', height: r.h * 100 + '%' });
  draw();
  let drag = null;
  stage.onpointerdown = e => {
    const b = stage.getBoundingClientRect(), px = (e.clientX - b.left) / b.width, py = (e.clientY - b.top) / b.height;
    const mode = e.target.dataset.h || (e.target === sel ? 'move' : 'new');
    drag = { mode, px, py, r0: { ...r } };
    if (mode === 'new') { r = { x: px, y: py, w: 0, h: 0 }; drag = { mode: 'br', px, py, r0: { ...r } }; }
    stage.setPointerCapture(e.pointerId); e.preventDefault();
  };
  stage.onpointermove = e => {
    if (!drag) return;
    const b = stage.getBoundingClientRect(), cl = v => Math.max(0, Math.min(1, v));
    const px = cl((e.clientX - b.left) / b.width), py = cl((e.clientY - b.top) / b.height), dx = px - drag.px, dy = py - drag.py, o = drag.r0;
    let x0 = o.x, y0 = o.y, x1 = o.x + o.w, y1 = o.y + o.h;
    if (drag.mode === 'move') { const mx = Math.max(-x0, Math.min(1 - x1, dx)), my = Math.max(-y0, Math.min(1 - y1, dy)); x0 += mx; x1 += mx; y0 += my; y1 += my; }
    else { if (drag.mode.includes('l')) x0 = o.x + dx; if (drag.mode.includes('r')) x1 = o.x + o.w + dx; if (drag.mode.includes('t')) y0 = o.y + dy; if (drag.mode.includes('b')) y1 = o.y + o.h + dy; }
    r = { x: cl(Math.min(x0, x1)), y: cl(Math.min(y0, y1)), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) }; place();
  };
  stage.onpointerup = stage.onpointercancel = () => { drag = null; };
  $('#cropRot', box).onclick = async () => {
    const c = document.createElement('canvas'); c.width = bmp.height; c.height = bmp.width;
    const x = c.getContext('2d'); x.translate(c.width, 0); x.rotate(Math.PI / 2); x.drawImage(bmp, 0, 0);
    bmp = await createImageBitmap(c); r = { x: 1 - r.y - r.h, y: r.x, w: r.h, h: r.w }; draw();
  };
  return new Promise(res => {
    const done = whole => {
      box.hidden = true;
      const q = whole || r.w < .02 || r.h < .02 ? { x: 0, y: 0, w: 1, h: 1 } : r;
      const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(q.w * bmp.width)); c.height = Math.max(1, Math.round(q.h * bmp.height));
      c.getContext('2d').drawImage(bmp, q.x * bmp.width, q.y * bmp.height, c.width, c.height, 0, 0, c.width, c.height);
      c.whole = q.w > .97 && q.h > .97; res(c);
    };
    $('#cropOk', box).onclick = () => done(false);
    $('#cropAll', box).onclick = () => done(true);
    $('#cropCancel', box).onclick = () => { box.hidden = true; res(null); };
  });
}

// ---------- sheets ----------
const sheet = $('#sheet');
function openSheet(html, onMount) {
  $('#sheetBody').innerHTML = html; applyTears($('#sheetBody'));
  sheet.showModal(); onMount?.($('#sheetBody'));
  $$('[data-close]', sheet).forEach(b => b.onclick = () => sheet.close());
}
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close(); });

function quoteSheet(q = {}) {
  const p = prefs();
  openSheet(`<div class="hd"><h2>${q.id ? 'Edit quote' : 'New quote'}</h2><button class="icon-btn" data-close aria-label="Close"><svg><use href="#i-x"/></svg></button></div>
    <div class="row">
      <label class="btn file-btn"><svg><use href="#i-cam"/></svg> Take photo<input type="file" accept="image/*" capture="environment" id="qCam" hidden></label>
      <label class="btn ghost file-btn">From photos<input type="file" accept="image/*" id="qPick" hidden></label>
    </div>
    <div class="crop" id="qCrop" hidden>
      <p class="sub">Drag the box over the passage you want. Drag the corners to resize.</p>
      <div class="crop-wrap"><div class="crop-stage"><canvas></canvas><div class="crop-sel"><i data-h="tl"></i><i data-h="tr"></i><i data-h="bl"></i><i data-h="br"></i></div></div></div>
      <div class="row"><button type="button" class="btn" id="cropOk">Read this part</button><button type="button" class="btn ghost" id="cropAll">Whole photo</button><button type="button" class="btn ghost small" id="cropRot">Rotate</button><button type="button" class="btn ghost small" id="cropCancel">Cancel</button></div>
    </div>
    <img id="qPrev" class="ocr-prev" hidden alt="The part of the page being read">
    <p class="ocr-status" id="qStatus" hidden></p>
    <label>Quote <small>(delete the lines you don't want)</small><textarea id="qText" required>${esc(q.text || '')}</textarea></label>
    <label>Book<select id="qBook">${bookOptions(q.book ?? p.currentBook)}</select></label>
    <label>Page<input id="qPage" inputmode="numeric" value="${esc(q.page || '')}"></label>
    <label>Your note<input id="qNote" value="${esc(q.note || '')}"></label>
    <div id="qExplain">${q.explain ? explainHTML(q.explain) : ''}</div>
    <div class="row"><button class="btn" id="qSave">Save quote</button><button class="btn ghost" id="qExplainBtn">${q.explain ? 'Explain again' : 'Explain this'}</button>${q.id ? '<button class="btn ghost danger" id="qDel">Delete</button>' : ''}</div>`, root => {
    let explained = q.explain || null;
    $('#qExplainBtn', root).onclick = async () => {
      const text = $('#qText', root).value.trim(); if (!text) { toast('The quote is empty'); return; }
      const btn = $('#qExplainBtn', root), box = $('#qExplain', root);
      btn.disabled = true; box.innerHTML = '<p class="loading">Explaining… (about 10–20 seconds)</p>';
      try {
        explained = await explainPassage(text, $('#qBook', root).value || null);
        box.innerHTML = explainHTML(explained);
        if (q.id) { store.put('quote', { ...store.get(q.id), id: undefined, explain: explained }, q.id); toast('Explanation saved with the quote'); }
      } catch (e) { box.innerHTML = `<p class="loading">${esc(e.message || e)}</p>`; }
      btn.disabled = false;
    };
    const onFile = async ev => {
      const f = ev.target.files[0]; ev.target.value = ''; if (!f) return;
      const st = $('#qStatus', root), prev = $('#qPrev', root);
      prev.hidden = true; st.hidden = true;
      const part = await cropPhoto(f, root).catch(e => { console.error(e); return null; });
      if (!part) return;
      prev.src = part.toDataURL('image/jpeg', .8); prev.hidden = false;
      st.hidden = false;
      try {
        const text = await ocr(part, m => st.textContent = m, part.whole);
        const ta = $('#qText', root); ta.value = ta.value ? ta.value + '\n\n' + text : text;
        st.textContent = 'Done. Trim the text to the part you want.'; ta.focus();
      } catch (e) { console.error(e); st.textContent = 'Could not read the photo. Check your connection, or type the quote.'; }
    };
    $('#qCam', root).onchange = onFile; $('#qPick', root).onchange = onFile;
    $('#qSave', root).onclick = () => {
      const text = $('#qText', root).value.trim(); if (!text) { toast('The quote is empty'); return; }
      const book = $('#qBook', root).value || null;
      store.put('quote', { ...q, id: undefined, text, book, page: $('#qPage', root).value.trim(), note: $('#qNote', root).value.trim(), explain: explained || undefined, added: q.added || nowISO() }, q.id);
      if (book) setPrefs({ currentBook: book });
      sheet.close(); toast('Quote saved'); render();
    };
    $('#qDel', root) && ($('#qDel', root).onclick = () => { store.del(q.id); sheet.close(); toast('Quote deleted'); render(); });
  });
}

function wordSheet(w) {
  openSheet(`<div class="hd"><h2>${esc(w.word)}</h2><button class="icon-btn" data-close aria-label="Close"><svg><use href="#i-x"/></svg></button></div>
    <label>Vietnamese meaning<input id="wM" value="${esc(w.meaning_vi || '')}"></label>
    <label>IPA<input id="wI" value="${esc(w.ipa || '')}"></label>
    <label>Sentence from the book<textarea id="wE" style="min-height:90px">${esc(w.example || '')}</textarea></label>
    <label>Book<select id="wB">${bookOptions(w.book)}</select></label>
    <div class="row"><button class="btn" id="wSave">Save</button><button class="btn ghost" id="wLook">Open in dictionary</button><button class="btn ghost danger" id="wDel">Delete</button></div>`, root => {
    $('#wSave', root).onclick = () => { store.put('word', { ...w, id: undefined, meaning_vi: $('#wM', root).value.trim(), ipa: $('#wI', root).value.trim(), example: $('#wE', root).value.trim(), book: $('#wB', root).value || null }, w.id); sheet.close(); toast('Saved'); render(); };
    $('#wLook', root).onclick = () => { sheet.close(); location.hash = 'dictionary'; showEntry(w.word); };
    $('#wDel', root).onclick = () => { store.del(w.id); sheet.close(); toast('Word deleted'); render(); };
  });
}

// ---------- finding covers ----------
function isbn10(i) {
  i = String(i || '').replace(/[^0-9X]/gi, '');
  if (i.length === 10) return i;
  if (i.length !== 13 || !i.startsWith('978')) return '';
  const core = i.slice(3, 12); let sum = 0;
  for (let k = 0; k < 9; k++) sum += (10 - k) * +core[k];
  const c = (11 - (sum % 11)) % 11;
  return core + (c === 10 ? 'X' : String(c));
}
function imageWorks(url) {
  return new Promise(res => {
    if (!url) return res(false);
    const im = new Image(); const t = setTimeout(() => res(false), 8000);
    im.onload = () => { clearTimeout(t); res(im.naturalWidth > 40 && im.naturalHeight > 60); };
    im.onerror = () => { clearTimeout(t); res(false); };
    im.src = url;
  });
}
async function coverCandidates({ title, author, isbn }) {
  const out = [];
  const gb = u => fetch(u).then(r => r.ok ? r.json() : {}).catch(() => ({})).then(j => (j.items || []).map(v => v.volumeInfo?.imageLinks?.thumbnail).filter(Boolean).map(t => t.replace('http:', 'https:').replace('&edge=curl', '') + '&fife=w800'));
  if (isbn) {
    out.push(`https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg?default=false`);
    out.push(...await gb(`https://www.googleapis.com/books/v1/volumes?q=isbn:${isbn}&maxResults=2`));
  }
  const lastName = String(author || '').split(/[ ,]+/).filter(Boolean).pop() || '';
  out.push(...await gb(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(`intitle:"${title}"` + (lastName ? ` inauthor:${lastName}` : ''))}&maxResults=4`));
  const ol = await fetch(`https://openlibrary.org/search.json?title=${encodeURIComponent(title)}${author ? '&author=' + encodeURIComponent(author) : ''}&limit=5&fields=cover_i`).then(r => r.ok ? r.json() : {}).catch(() => ({}));
  out.push(...(ol.docs || []).filter(d => d.cover_i).map(d => `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg`));
  out.push(...await gb(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(title + ' ' + (author || ''))}&maxResults=4`));
  const i10 = isbn10(isbn);
  if (i10) out.push(`https://images-na.ssl-images-amazon.com/images/P/${i10}.01.LZZZZZZZ.jpg`);
  return [...new Set(out)];
}
async function findCover(book) {
  for (const u of await coverCandidates(book)) if (await imageWorks(u)) return u;
  return '';
}
// Look for covers of books that have none, a few at a time, in the background.
let coverHunt = false;
async function fillMissingCovers() {
  if (coverHunt || !navigator.onLine) return; coverHunt = true;
  const miss = ls.get('coverMiss', {}), week = 7 * 864e5;
  const todo = allBooks().filter(b => !b.cover && !(miss[b.id] > Date.now() - week)).slice(0, 8);
  for (const b of todo) {
    const url = await findCover(b);
    if (url) { const local = store.get(b.id) || {}; delete local.id; store.put('book', { ...local, cover: url }, b.id); }
    else miss[b.id] = Date.now();
  }
  ls.set('coverMiss', miss); coverHunt = false;
  if (todo.length && view === 'books') renderBooks();
}

async function searchBooks(q) {
  const norm = v => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, ' ').trim();
  const gb = fetch(`https://www.googleapis.com/books/v1/volumes?q=${encodeURIComponent(q)}&maxResults=12&printType=books`)
    .then(r => r.ok ? r.json() : { items: [] }).catch(() => ({ items: [] }))
    .then(j => (j.items || []).map(v => {
      const i = v.volumeInfo || {}, img = i.imageLinks || {};
      const ids = i.industryIdentifiers || [];
      return { src: 'gb', key: v.id, isbn: (ids.find(x => x.type === 'ISBN_13') || ids[0] || {}).identifier || '', title: i.title + (i.subtitle && i.title.length < 30 ? ': ' + i.subtitle : ''), author: (i.authors || []).join(', '), year: (i.publishedDate || '').slice(0, 4),
        thumb: (img.thumbnail || img.smallThumbnail || '').replace('http:', 'https:').replace('&edge=curl', ''),
        cover: (img.thumbnail || '').replace('http:', 'https:').replace('&edge=curl', '')+ (img.thumbnail ? '&fife=w800' : '') };
    }));
  const ol = fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=12&fields=key,title,author_name,first_publish_year,cover_i,isbn`)
    .then(r => r.ok ? r.json() : { docs: [] }).catch(() => ({ docs: [] }))
    .then(j => (j.docs || []).map(d => ({ src: 'ol', key: d.key, isbn: (d.isbn || [])[0] || '', title: d.title, author: (d.author_name || []).slice(0, 2).join(', '), year: d.first_publish_year ? String(d.first_publish_year) : '',
      thumb: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : '', cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : '' })));
  const [g, o] = await Promise.all([gb, ol]);
  // Merge both sources. Same title and author count as one book; keep the one with a cover and the earliest year.
  const map = new Map();
  for (const r of [...g, ...o]) {
    if (!r.title) continue;
    const k = norm(r.title) + '|' + norm(r.author).split(' ').slice(-1)[0];
    const prev = map.get(k);
    if (!prev) { map.set(k, r); continue; }
    if (!prev.cover && r.cover) { prev.cover = r.cover; prev.thumb = r.thumb; }
    if (r.year && (!prev.year || r.year < prev.year)) prev.year = r.year;
  }
  const qn = norm(q);
  return [...map.values()].sort((x, y) => (norm(y.title).includes(qn) - norm(x.title).includes(qn)) || (!!y.cover - !!x.cover)).slice(0, 15);
}
async function photoToDataURL(file, maxW = 600) {
  const bmp = await createImageBitmap(file), sc = Math.min(1, maxW / bmp.width), c = document.createElement('canvas');
  c.width = Math.round(bmp.width * sc); c.height = Math.round(bmp.height * sc); c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', .82);
}
function bookSheet() {
  const shelfSel = id => `<select id="${id}"><option value="currently-reading">Reading</option><option value="to-read">Want to read</option><option value="read">Read</option></select>`;
  openSheet(`<div class="hd"><h2>Add a book</h2><button class="icon-btn" data-close aria-label="Close"><svg><use href="#i-x"/></svg></button></div>
    <div class="seg" role="tablist"><button type="button" data-mode="search" aria-selected="true">Search</button><button type="button" data-mode="manual" aria-selected="false">Add by hand</button></div>
    <div id="mSearch">
      <form id="bSearch" class="row"><input id="bQ" placeholder="Title or author, English or Vietnamese" style="flex:1 1 200px" required><button class="btn">Search</button></form>
      <label>Shelf ${shelfSel('bShelf')}</label>
      <ul class="results" id="bRes"></ul>
    </div>
    <form id="mManual" hidden>
      <label>Title<input id="bT" required></label>
      <label>Author<input id="bA"></label>
      <label>Year published<input id="bY" inputmode="numeric" maxlength="4"></label>
      <label>Shelf ${shelfSel('bShelfM')}</label>
      <div class="row"><label class="btn ghost file-btn"><svg><use href="#i-cam"/></svg> Cover photo<input type="file" accept="image/*" id="bC" hidden></label><img id="bCPrev" class="cover-prev" hidden alt="Cover preview"></div>
      <div class="row"><button class="btn" type="submit">Add this book</button></div>
    </form>`, root => {
    const setMode = m => { $$('.seg button', root).forEach(b => b.setAttribute('aria-selected', b.dataset.mode === m)); $('#mSearch', root).hidden = m !== 'search'; $('#mManual', root).hidden = m !== 'manual'; };
    $$('.seg button', root).forEach(b => b.onclick = () => setMode(b.dataset.mode));
    let coverData = '';
    $('#bC', root).onchange = async e => { const f = e.target.files[0]; if (!f) return; coverData = await photoToDataURL(f); const im = $('#bCPrev', root); im.src = coverData; im.hidden = false; };
    $('#mManual', root).onsubmit = ev => {
      ev.preventDefault();
      const title = $('#bT', root).value.trim(); if (!title) return;
      const dup = existingBook(title, $('#bA', root).value.trim());
      if (dup) { sheet.close(); toast(`“${dup.title}” is already on your shelf`); location.hash = 'book/' + encodeURIComponent(dup.id); return; }
      const id = 'my-' + slug(title).slice(0, 40) + '-' + Date.now().toString(36);
      store.put('book', { title, author: $('#bA', root).value.trim(), year: $('#bY', root).value.trim(), cover: coverData, shelf: $('#bShelfM', root).value, added_at: nowISO() }, id);
      sheet.close(); toast('Book added'); location.hash = 'book/' + encodeURIComponent(id);
    };
    $('#bSearch', root).onsubmit = async ev => {
      ev.preventDefault(); const q = $('#bQ', root).value.trim(); if (!q) return;
      const ul = $('#bRes', root); ul.innerHTML = '<li class="muted">Searching Google Books and Open Library…</li>';
      const items = await searchBooks(q);
      if (!items.length) {
        ul.innerHTML = `<li class="muted">No books found${navigator.onLine ? '' : ' (you are offline)'}. Try fewer words, or <button type="button" class="linkish" id="toManual">add it by hand</button>.</li>`;
        $('#toManual', root).onclick = () => { setMode('manual'); $('#bT', root).value = q; };
        return;
      }
      ul.innerHTML = items.map((b, i) => `<li class="res"><button type="button" data-i="${i}">${b.thumb ? `<img src="${esc(b.thumb)}" alt="" loading="lazy">` : '<span class="noimg">Finding cover…</span>'}<span><b>${esc(b.title)}</b><br><small>${esc(b.author || 'Unknown author')}${b.year ? ' · ' + esc(b.year) : ''}</small></span></button>
        <label class="own-cover">Use my own cover photo<input type="file" accept="image/*" data-i="${i}" hidden></label></li>`).join('')
        + `<li class="muted">Not here? <button type="button" class="linkish" id="toManual">Add it by hand</button></li>`;
      $('#toManual', root).onclick = () => { setMode('manual'); $('#bT', root).value = q; };
      const add = (b, cover) => {
        const dup = existingBook(b.title, b.author);
        if (dup) { sheet.close(); toast(`“${dup.title}” is already on your shelf`); location.hash = 'book/' + encodeURIComponent(dup.id); return; }
        const id = (b.src === 'gb' ? 'gb-' : 'ol-') + String(b.key).replace(/[^A-Za-z0-9_-]/g, '');
        store.put('book', { title: b.title, author: b.author, year: b.year, isbn: b.isbn, cover: cover || b.cover || b.thumb || '', shelf: $('#bShelf', root).value, added_at: nowISO() }, id);
        sheet.close(); toast(`Added “${b.title}”`); render();
        if (!cover && !b.cover && !b.thumb) fillMissingCovers();
      };
      $$('#bRes button[data-i]', root).forEach(btn => btn.onclick = () => add(items[btn.dataset.i]));
      $$('#bRes input[type=file]', root).forEach(inp => inp.onchange = async e => { const f = e.target.files[0]; if (f) add(items[inp.dataset.i], await photoToDataURL(f)); });
      // Look up covers for results that came back without one.
      items.forEach(async (b, i) => {
        if (b.thumb) return;
        const url = await findCover(b);
        const slot = $(`#bRes button[data-i="${i}"] .noimg`, root); if (!slot) return;
        if (url) { b.cover = b.thumb = url; slot.outerHTML = `<img src="${esc(url)}" alt="">`; }
        else slot.textContent = 'No cover';
      });
    };
  });
}

// ---------- today ----------
function buildDeck(force) {
  const p = prefs(), today = new Date().toLocaleDateString('en-CA');
  let saved = ls.get('deck', null);
  const pool = [...(p.dailyMix !== 'quotes' ? store.list('word').map(w => ({ ...w, _k: 'w' })) : []), ...(p.dailyMix !== 'words' ? store.list('quote').map(q => ({ ...q, _k: 'q' })) : [])];
  if (!force && saved && saved.date === today && saved.mix === p.dailyMix && saved.n === +p.dailyCount) {
    const ids = saved.ids.filter(id => store.get(id));
    if (ids.length || !pool.length) return ids;
  }
  const seen = ls.get('seen', {}), r = rng(today + (force ? Math.random() : ''));
  // Weighted pick: items shown less often, and newer items, come up more.
  const scored = pool.map(i => { const age = (Date.now() - new Date(i.added || 0)) / 864e5; return { id: i.id, s: r() * (1 / (1 + (seen[i.id] || 0))) * (age < 14 ? 1.6 : 1) }; });
  const ids = scored.sort((a, b) => b.s - a.s).slice(0, +p.dailyCount).map(x => x.id);
  ids.forEach(id => seen[id] = (seen[id] || 0) + 1); ls.set('seen', seen);
  ls.set('deck', { date: today, ids, mix: p.dailyMix, n: +p.dailyCount });
  return ids;
}
function renderToday(force) {
  const ids = buildDeck(force), deck = $('#deck');
  if (!ids.length) {
    deck.innerHTML = `<div class="empty card" style="${tearStyle('empty')}"><div></div><div class="body"><h2>Nothing to review yet</h2><p>Look up a word in the Dictionary and save it, or add a quote with your camera. They will come back here at random, a few each day.</p><div class="row" style="justify-content:center"><a class="btn" href="#dictionary">Look up a word</a><a class="btn ghost" href="#quotes">Add a quote</a></div></div><div></div></div>`;
    $('#deckCount').textContent = ''; $('.deck-ctrl').hidden = true; return;
  }
  $('.deck-ctrl').hidden = false;
  deck.innerHTML = ids.map((id, n) => {
    const it = store.get(id), isW = store.items[id].kind === 'word', b = bookById(it.book);
    const src = b ? `<div class="src"><div><b>${esc(b.title)}</b><small>${esc(b.author || '')}</small></div></div>` : `<div class="src"><div><b>No book</b></div></div>`;
    const sh = cutShape(rng('cut' + id));
    const cut = b?.cover ? `<div class="piece in-card"><div class="scrap" style="clip-path:${sh}"><img class="ht" data-src="${esc(b.cover)}" data-crop="0,0,1,1" alt="" style="clip-path:${sh}"></div></div>` : '';
    const body = isW ? `<div class="body"><div class="word">${esc(it.word)}</div><div class="ipa">${esc(it.ipa || '')}</div><div class="meaning hidden" data-reveal tabindex="0" role="button" aria-label="Show meaning">${wordLines(it).map(l => `<span class="mline">${l.pos ? `<b class="pos-tag">${esc(l.pos)}</b>` : ''}${esc(l.vi)}</span>`).join('')}</div>${it.example ? `<div class="ex">${esc(it.example)}${it.example_vi ? `<span class="ex-vi">${esc(it.example_vi)}</span>` : ''}</div>` : ''}</div>`
      : `<div class="body"><p class="quote">${esc(it.text)}</p>${it.page ? `<small>${esc(pageLabel(it.page))}</small>` : ''}${it.note ? `<p class="ex">${esc(it.note)}</p>` : ''}</div>`;
    return `<article class="card ${isW ? 'w' : 'q'}" style="${tearStyle('card' + id, 9)}" data-n="${n}">
      <div class="tag">${isW ? 'new word' : 'quote'}</div>${body}
      <div class="foot">${src}${barcode(id)}</div>
      <div class="cut">${cut}</div></article>`;
  }).join('');
  hydrateCovers(deck); deckPos();
}
function deckPos() {
  if (view !== 'today') return;
  const deck = $('#deck'), n = deck.children.length;
  const i = Math.round(deck.scrollLeft / (deck.clientWidth + 16));
  $('#deckCount').textContent = n ? `${Math.min(i + 1, n)} / ${n}` : '';
  document.body.classList.toggle('quotes-bg', !!deck.children[i]?.classList.contains('q') && view === 'today');
}
const goCard = dir => { const deck = $('#deck'); deck.scrollBy({ left: dir * (deck.clientWidth + 16), behavior: 'smooth' }); };

// ---------- lists ----------
function renderWords() {
  const sel = $('#wordsBook').value, f = normT($('#wordsFilter').value);
  $('#wordsBook').innerHTML = bookOptions(sel, true);
  const ws = store.list('word').filter(w => (!sel || w.book === sel) && (!f || normT(w.word + ' ' + (w.meaning_vi || '') + ' ' + (w.example || '')).includes(f))).sort((a, b) => (b.added || '').localeCompare(a.added || ''));
  $('#wordsList').innerHTML = ws.map(w => `<div class="item" data-id="${esc(w.id)}" style="${tearStyle('w' + w.id, 5)}" tabindex="0"><span class="w">${esc(w.word)}</span><small>${esc(w.ipa || '')}</small><span class="m">${wordLines(w).map(l => `<span class="mline">${l.pos ? `<b class="pos-tag">${esc(l.pos)}</b>` : ''}${esc(l.vi)}</span>`).join('')}</span><small>${esc(bookById(w.book)?.title || '')}</small></div>`).join('')
    || `<div class="empty" style="${tearStyle('ew')}"><h2>No words yet</h2><p>Words you save from the Dictionary show up here.</p></div>`;
}
function renderQuotes() {
  const sel = $('#quotesBook').value;
  $('#quotesBook').innerHTML = bookOptions(sel, true);
  const f = normT($('#quotesFilter').value);
  const qs = store.list('quote').filter(q => (!sel || q.book === sel) && (!f || normT(q.text + ' ' + (bookById(q.book)?.title || '') + ' ' + (bookById(q.book)?.author || '') + ' ' + (q.note || '')).includes(f))).sort((a, b) => (b.added || '').localeCompare(a.added || ''));
  $('#quotesList').innerHTML = qs.map(q => `<div class="item" data-id="${esc(q.id)}" style="${tearStyle('q' + q.id, 5)}" tabindex="0"><span class="qt">${esc(q.text)}</span><small>${esc(bookById(q.book)?.title || '')}${q.page ? ' · ' + esc(pageLabel(q.page)) : ''}${q.explain ? '<span class="ex-badge">explained</span>' : ''}</small></div>`).join('')
    || (f ? `<p class="sub">No quotes match that search.</p>` : '') || `<div class="empty" style="${tearStyle('eq')}"><h2>No quotes yet</h2><p>Tap Add quote and take a photo of the page. The text is pulled out for you.</p></div>`;
}
let shelf = ls.get('shelf', 'currently-reading');
function renderBooks() {
  $$('#shelfSeg button').forEach(b => b.setAttribute('aria-selected', b.dataset.shelf === shelf));
  const cur = prefs().currentBook;
  const f = normT($('#booksFilter').value);
  const bs = allBooks().filter(b => f ? normT(b.title + ' ' + (b.author || '')).includes(f) : (b.shelf || 'currently-reading') === shelf).sort((a, b) => (b.read_at || b.added_at || '').localeCompare(a.read_at || a.added_at || ''));
  $('#shelfSeg').classList.toggle('dim', !!f);
  const dups = duplicateGroups();
  $('#dupBar').hidden = !dups.length;
  $('#dupBar span').textContent = dups.length ? `${dups.length} book${dups.length > 1 ? 's are' : ' is'} on your shelf twice (${dups.map(g => g[0].title).slice(0, 3).join(', ')}${dups.length > 3 ? '…' : ''}).` : '';
  $('#booksGrid').innerHTML = bs.map(b => `<button class="bk" data-id="${esc(b.id)}">${coverHTML(b)}<b>${esc(b.title)}</b><small>${esc(b.author || '')}</small>${b.id === cur ? '<br><span class="cur">current book</span>' : ''}</button>`).join('')
    || `<p class="sub" style="grid-column:1/-1">${f ? 'No books match that search.' : 'No books on this shelf.'}</p>`;
  $('#grNote').textContent = grNote();
  setTimeout(fillMissingCovers, 400);
  hydrateCovers($('#booksGrid'));
}
function renderBook(id) {
  const b = bookById(id), el = $('#v-book');
  if (!b) { el.innerHTML = '<p class="sub">Book not found.</p>'; return; }
  const ws = store.list('word').filter(w => w.book === id), qs = store.list('quote').filter(q => q.book === id);
  const isCur = prefs().currentBook === id;
  el.innerHTML = `<div class="book-hero">${coverHTML(b)}<div><h1>${esc(b.title)}</h1><p class="sub">${esc(b.author || '')}${b.year ? ' · ' + esc(b.year) : ''}</p>
    <div class="row"><button class="btn ghost" id="setCur" ${isCur ? 'disabled' : ''}>${isCur ? 'Current book' : 'Set as current book'}</button>
    <label class="btn ghost file-btn small">Change cover<input type="file" accept="image/*" id="bCover" hidden></label>
    <select id="bShelf2" aria-label="Shelf"><option value="currently-reading">Reading</option><option value="to-read">Want to read</option><option value="read">Read</option></select>
    <button class="btn ghost small danger" id="bDelete">Delete book</button></div></div></div>
    <h2 class="book-section">Words (${ws.length})</h2><div class="cards">${ws.map(w => `<div class="item" data-wid="${esc(w.id)}" style="${tearStyle('bw' + w.id, 5)}"><span class="w">${esc(w.word)}</span><span class="m">${esc(w.meaning_vi || '')}</span></div>`).join('') || '<p class="sub">No words from this book yet.</p>'}</div>
    <h2 class="book-section">Quotes (${qs.length})</h2><div class="cards">${qs.map(q => `<div class="item" data-qid="${esc(q.id)}" style="${tearStyle('bq' + q.id, 5)}"><span class="qt">${esc(q.text)}</span></div>`).join('') || '<p class="sub">No quotes from this book yet.</p>'}</div>`;
  $('#bShelf2').value = b.shelf || 'currently-reading';
  hydrateCovers(el);
  const local = () => store.get(id) || {};
  $('#setCur').onclick = () => { setPrefs({ currentBook: id }); toast('Current book set'); renderBook(id); };
  $('#bShelf2').onchange = e => { store.put('book', { ...b, ...local(), id: undefined, source: undefined, shelf: e.target.value }, id); toast('Shelf changed'); };
  $('#bCover').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const bmp = await createImageBitmap(f), sc = Math.min(1, 600 / bmp.width), c = document.createElement('canvas');
    c.width = bmp.width * sc; c.height = bmp.height * sc; c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    store.put('book', { ...b, ...local(), id: undefined, source: undefined, cover: c.toDataURL('image/jpeg', .82) }, id); renderBook(id);
  };
  $('#bDelete').onclick = () => deleteBookSheet(b, ws, qs);
  $$('[data-wid]', el).forEach(n => n.onclick = () => wordSheet(store.get(n.dataset.wid)));
  $$('[data-qid]', el).forEach(n => n.onclick = () => quoteSheet(store.get(n.dataset.qid)));
}

function deleteBookSheet(b, ws, qs) {
  const n = ws.length + qs.length;
  const others = bookOptions('', false).replace('<option value="">No book</option>', '').split('</option>').filter(o => o.trim() && !o.includes(`value="${esc(b.id)}"`)).map(o => o + '</option>').join('');
  openSheet(`<div class="hd"><h2>Delete this book?</h2><button class="icon-btn" data-close aria-label="Close"><svg><use href="#i-x"/></svg></button></div>
    <p><b>${esc(b.title)}</b>${b.author ? ' · ' + esc(b.author) : ''}</p>
    ${n ? `<p>It has ${ws.length} word${ws.length === 1 ? '' : 's'} and ${qs.length} quote${qs.length === 1 ? '' : 's'}. What should happen to them?</p>
    <label>Words and quotes<select id="dMove"><option value="__keep">Keep them, with no book</option><optgroup label="Move them to">${others}</optgroup><option value="__delete">Delete them too</option></select></label>` : '<p>It has no words or quotes.</p>'}
    <p class="sub" style="color:var(--muted)">This is removed on all your devices.${b.id.startsWith('gr-') ? ' A Goodreads CSV import will not bring it back.' : ''}</p>
    <div class="row"><button class="btn danger-fill" id="dGo">Delete book</button><button class="btn ghost" data-close>Cancel</button></div>`, root => {
    $$('[data-close]', root).forEach(x => x.onclick = () => sheet.close());
    $('#dGo', root).onclick = () => {
      const to = $('#dMove', root)?.value || '__keep';
      for (const [kind, list] of [['word', ws], ['quote', qs]]) for (const it of list) {
        if (to === '__delete') store.del(it.id);
        else store.put(kind, { ...it, id: undefined, book: to === '__keep' ? null : to }, it.id);
      }
      if (prefs().currentBook === b.id) setPrefs({ currentBook: to.startsWith('__') ? null : to });
      // Goodreads books come from the shelf file, so they are hidden; books added here are deleted.
      const fromFile = grBooks.some(x => x.id === b.id) || (store.get('grcsv')?.books || []).some(x => x.id === b.id);
      if (fromFile) { const local = store.get(b.id) || {}; delete local.id; store.put('book', { ...local, title: b.title, hidden: true }, b.id); }
      else store.del(b.id);
      sheet.close(); toast(`Deleted “${b.title}”`); location.hash = 'books';
    };
  });
}

// ---------- highlights from Apple Books, Kindle and My Clippings.txt ----------
const pageLabel = pg => /^loc/i.test(pg) ? pg : 'p. ' + pg;
const normT = v => String(v || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
function parseShared(raw) {
  let t = String(raw || '').replace(/\r/g, '').trim(), title = '', author = '', source = '';
  t = t.replace(/\n*\s*(This material may be protected by copyright\.?|Tài liệu này có thể được bảo vệ bản quyền\.?)\s*$/i, '');
  // Apple Books, one-line form: Excerpt From: Author. “Title.” Apple Books. https://books.apple.com/...
  let m1 = t.match(/\n*\s*(?:Excerpt From|Trích đoạn từ|Trích từ|Trích dẫn từ|Đoạn trích từ)\s*:\s*([^\n]*?)\.?\s*["“]([^"”\n]+?)\.?["”]\.?[^\n]*(?:\n[\s\S]*)?$/i);
  if (m1) { author = m1[1]; title = m1[2]; t = t.slice(0, m1.index); source = 'Apple Books'; }
  // Apple Books: the quote, then "Excerpt From", the title and the author on their own lines.
  let m = title ? null : t.match(/\n+\s*(?:Excerpt From|Trích đoạn từ|Trích từ|Trích dẫn từ|Đoạn trích từ)[:\s]*\n?([^\n]+)\n([^\n]+)[\s\S]*$/i);
  if (m) { title = m[1]; author = m[2]; t = t.slice(0, m.index); source = 'Apple Books'; }
  // Kindle app: the quote, then "Title by Author" (sometimes "from ..." and a read.amazon link).
  if (!title) {
    const noLink = t.replace(/\n+\s*https?:\/\/\S+\s*$/, '');
    m = noLink.match(/\n+\s*(?:from\s+)?["“]?([^\n"”]+?)["”]?\s+(?:by|của)\s+([^\n]+?)\s*(?:\(?via Kindle\)?)?\s*$/i);
    if (m) { title = m[1]; author = m[2]; t = noLink.slice(0, m.index); source = 'Kindle'; }    if (!m) {
      m = noLink.match(/["”]\s*[—–-]?\s*from\s+["“]?(.+?)["”]?\s+by\s+([^\n]+?)\s*$/i);
      if (m) { title = m[1]; author = m[2]; t = noLink.slice(0, m.index + 1); source = 'Kindle'; }
    }
  }
  if (!title) {
    m = t.match(/\n+\s*([^\n]+?)\.\s+([^\n]+?)\s*\((?:Kindle Locations?|Kindle Location|Location|Page|p\.)[^)]*\)\.?[^\n]*$/i);
    if (m) { author = m[1].split(',').length === 2 ? m[1].split(',').reverse().map(x => x.trim()).join(' ') : m[1]; title = m[2]; t = t.slice(0, m.index); source = 'Kindle'; }
  }
  t = t.replace(/\n+\s*https?:\/\/\S+\s*$/, '').trim().replace(/^["“”']+|["“”']+$/g, '').trim();
  return { text: t, title: title.trim(), author: author.trim().replace(/[.;]$/, ''), source };
}
function bookFor(title, author) {
  if (!title) return null;
  const same = existingBook(title, author); if (same) return same.id;
  const nt = normT(title), books = allBooks();
  const hit = books.find(b => normT(b.title) === nt) || books.find(b => { const bt = normT(b.title); return bt.length > 3 && (bt.startsWith(nt) || nt.startsWith(bt)); });
  if (hit) return hit.id;
  const words = nt.split(' ').filter(w => w.length > 2), na = normT(author).split(' ').pop();
  const fuzzy = words.length && books.find(b => { const bt = normT(b.title); const share = words.filter(w => bt.includes(w)).length / words.length; return share >= .75 && (!na || normT(b.author).includes(na)); });
  if (fuzzy) return fuzzy.id;
  const id = 'my-' + slug(title).slice(0, 40) + '-' + Date.now().toString(36);
  store.put('book', { title, author, shelf: 'currently-reading', added_at: nowISO() }, id);
  return id;
}
// Quotes saved by the iPhone Shortcut arrive raw; file them under the right book.
function processInbox() {
  let n = 0;
  for (const q of store.list('quote').filter(q => q.raw)) {
    const p = parseShared(q.text);
    store.put('quote', { ...q, id: undefined, raw: undefined, raw_text: q.text, text: p.text || q.text, book: q.book || bookFor(p.title, p.author) || prefs().currentBook || null, source: p.source || 'Shortcut', added: q.added || nowISO() }, q.id);
    n++;
  }
  // Quotes saved before a format was understood still hold the source line: try again.
  for (const q of store.list('quote').filter(q => q.source === 'Shortcut' && !q.refiled)) {
    const p = parseShared(q.raw_text || q.text);
    if (!p.title) continue;
    store.put('quote', { ...q, id: undefined, refiled: true, raw_text: q.raw_text || q.text, text: p.text, book: bookFor(p.title, p.author), source: p.source }, q.id);
    n++;
  }
  if (n) { toast(`${n} new highlight${n > 1 ? 's' : ''} added to Quotes`); if (view === 'quotes' || view === 'today') render(); setTimeout(fillMissingCovers, 1500); }
}
// Same book = same title (ignoring subtitle, series and accents) and, when both are known, same author surname.
const titleKey = t => normT(String(t || '').split(/[:(]/)[0]);
const surname = a => normT(String(a || '').split(',')[0]).split(' ').filter(Boolean).pop() || '';
function sameBook(a, b) {
  if (!a?.title || !b?.title || titleKey(a.title) !== titleKey(b.title)) return false;
  const sa = surname(a.author), sb = surname(b.author);
  return !sa || !sb || sa === sb || normT(a.author).includes(sb) || normT(b.author).includes(sa);
}
const existingBook = (title, author) => allBooks().find(b => sameBook(b, { title, author }));
function duplicateGroups() {
  const groups = [], seen = new Set(), books = allBooks();
  for (const b of books) {
    if (seen.has(b.id)) continue;
    const g = books.filter(x => !seen.has(x.id) && sameBook(b, x));
    g.forEach(x => seen.add(x.id));
    if (g.length > 1) groups.push(g);
  }
  return groups;
}
function mergeDuplicates() {
  let merged = 0;
  for (const g of duplicateGroups()) {
    // Keep the Goodreads copy if there is one, else the one with a cover, else the oldest.
    const keep = [...g].sort((a, b) => (b.id.startsWith('gr-') - a.id.startsWith('gr-')) || (!!b.cover - !!a.cover) || String(a.added_at || '').localeCompare(String(b.added_at || '')))[0];
    const patch = {};
    for (const d of g) if (d.id !== keep.id) {
      for (const k of ['cover', 'author', 'year', 'isbn']) if (!keep[k] && !patch[k] && d[k]) patch[k] = d[k];
      for (const kind of ['word', 'quote']) for (const it of store.list(kind).filter(x => x.book === d.id)) store.put(kind, { ...it, id: undefined, book: keep.id }, it.id);
      if (prefs().currentBook === d.id) setPrefs({ currentBook: keep.id });
      const local = store.get(d.id) || {}; delete local.id;
      store.put('book', { ...local, title: d.title, hidden: true }, d.id);
      merged++;
    }
    if (Object.keys(patch).length) { const local = store.get(keep.id) || {}; delete local.id; store.put('book', { ...local, ...patch }, keep.id); }
  }
  toast(merged ? `Merged ${merged} duplicate book${merged > 1 ? 's' : ''}` : 'No duplicates found'); render();
}

function importClippings(text) {
  const have = new Set(store.list('quote').map(q => normT(q.text)));
  let added = 0, skipped = 0;
  for (const block of text.replace(/﻿/g, '').replace(/\r/g, '').split(/^=+\s*$/m)) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    if (lines.length < 3) continue;
    const meta = lines[1];
    if (/bookmark|dấu trang/i.test(meta) || /^-\s*(your note|ghi chú)/i.test(meta)) continue;
    const quote = lines.slice(2).join(' ').trim();
    if (!quote) continue;
    if (have.has(normT(quote))) { skipped++; continue; }
    const tm = lines[0].match(/^(.*?)\s*\(([^()]*)\)\s*$/);
    const title = (tm ? tm[1] : lines[0]).trim(), author = tm ? tm[2].trim() : '';
    const page = (meta.match(/(?:page|trang)\s+([\w-]+)/i) || [])[1] || '';
    const loc = (meta.match(/(?:location|vị trí)\s+([\d-]+)/i) || [])[1] || '';
    const when = (meta.match(/\|\s*(?:Added on|Đã thêm vào)\s+(.+)$/i) || [])[1];
    const d = when ? new Date(when) : null;
    store.put('quote', { text: quote, book: bookFor(title, author), page: page || (loc ? 'loc ' + loc : ''), source: 'Kindle', added: d && !isNaN(d) ? d.toISOString() : nowISO() });
    have.add(normT(quote)); added++;
  }
  toast(added ? `Imported ${added} highlights${skipped ? `, ${skipped} already saved` : ''}` : skipped ? 'All of these highlights are already saved' : 'No highlights found in that file');
  render(); setTimeout(fillMissingCovers, 1500);
}
const randToken = () => [...crypto.getRandomValues(new Uint8Array(24))].map(b => b.toString(16).padStart(2, '0')).join('');
function renderShortcutPanel() {
  const box = $('#scValues'); if (!box) return;
  const tok = prefs().inboxToken, cfg = getCfg();
  $('#scMake').hidden = !!tok;
  box.hidden = !tok;
  if (!tok || !cfg) return;
  const vals = [['URL', `${cfg.url}/rest/v1/rpc/save_quote`], ['apikey', cfg.key], ['p_token', tok]];
  box.innerHTML = vals.map(([k, v]) => `<div class="kv"><span>${esc(k)}</span><code>${esc(v.length > 46 ? v.slice(0, 22) + '…' + v.slice(-12) : v)}</code><button class="btn ghost small" data-copy="${esc(v)}">Copy</button></div>`).join('');
}

// ---------- import / export ----------
function importData(j) {
  let n = 0;
  if (j.items) { store.merge(Object.values(j.items).map(i => ({ ...i, updated_at: nowISO() }))); Object.keys(j.items).forEach(id => store.dirty.add(id)); store.save(); n = Object.keys(j.items).length; }
  else {
    for (const b of j.books || []) { store.put('book', { title: b.title, author: b.author, shelf: 'currently-reading', added_at: b.started || nowISO() }, 'old-' + (b.id || slug(b.title))); n++; }
    for (const w of j.words || []) { store.put('word', { ...w, book: w.book ? 'old-' + w.book : null }); n++; }
    for (const q of j.quotes || []) { store.put('quote', { ...q, book: q.book ? 'old-' + q.book : null }); n++; }
    if (j.currentBook) setPrefs({ currentBook: 'old-' + j.currentBook });
  }
  sync.soon(); toast(`Imported ${n} items`); render();
}

// ---------- routing ----------
let view = 'today';
function render() {
  const h = location.hash.slice(1) || 'today';
  const [v, arg] = h.split('/');
  view = ['today', 'dictionary', 'explain', 'words', 'quotes', 'books', 'settings', 'book'].includes(v) ? v : 'today';
  $$('.view').forEach(s => s.classList.toggle('on', s.id === 'v-' + view));
  $$('.tabs a').forEach(a => a.toggleAttribute('aria-current', a.dataset.v === view || (view === 'book' && a.dataset.v === 'books') || (view === 'explain' && a.dataset.v === 'dictionary')));
  $$('.tabs a[aria-current]').forEach(a => a.setAttribute('aria-current', 'page'));
  document.body.classList.remove('quotes-bg');
  renderPoster(view);
  if (view === 'today') renderToday();
  if (view === 'dictionary') { renderHistory(); }
  if (view === 'explain') renderExplainView();
  if (view === 'words') renderWords();
  if (view === 'quotes') { renderQuotes(); document.body.classList.add('quotes-bg'); }
  if (view === 'books') renderBooks();
  if (view === 'book') renderBook(decodeURIComponent(arg || ''));
  if (view === 'settings') { renderShortcutPanel(); const p = prefs(); $('#dailyCount').value = p.dailyCount; $('#dailyMix').value = p.dailyMix; sync.renderSettings(); }
  applyTears();
}
window.addEventListener('hashchange', () => { render(); scrollTo(0, 0); });

// ---------- events ----------
{
  $('#nextCard').onclick = () => goCard(1);
  $('#prevCard').onclick = () => goCard(-1);
  $('#moreCards').onclick = () => { renderToday(true); $('#deck').scrollTo(0, 0); };
  $('#deck').addEventListener('scroll', () => requestAnimationFrame(deckPos), { passive: true });
  $('#deck').addEventListener('keydown', e => { if (e.key === 'ArrowRight') goCard(1); if (e.key === 'ArrowLeft') goCard(-1); });
  $('#deck').addEventListener('click', e => { const m = e.target.closest('[data-reveal]'); if (m) m.classList.remove('hidden'); });

  let t;
  $('#dictInput').addEventListener('input', e => { clearTimeout(t); t = setTimeout(() => suggest(e.target.value), 160); if (!e.target.value) { $('#dictResult').innerHTML = ''; renderHistory(); } });
  $('#dictInput').addEventListener('keydown', e => {
    const bs = $$('#suggest button'); if (!bs.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sugIdx = (sugIdx + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length; bs.forEach((b, i) => b.classList.toggle('act', i === sugIdx)); }
    if (e.key === 'Enter' && sugIdx >= 0) { e.preventDefault(); showEntry(bs[sugIdx].dataset.w); }
  });
  $('#dictForm').onsubmit = e => { e.preventDefault(); $('#dictInput').blur(); showEntry($('#dictInput').value); };
  $('#dictClear').onclick = () => { $('#dictInput').value = ''; $('#suggest').innerHTML = ''; $('#dictResult').innerHTML = ''; renderHistory(); $('#dictInput').focus(); };
  $('#suggest').addEventListener('click', e => { const b = e.target.closest('button'); if (b) showEntry(b.dataset.w); });
  $('#dictHistory').addEventListener('click', e => { const b = e.target.closest('[data-w]'); if (b) showEntry(b.dataset.w); });

  $('#exGo').onclick = runExplainView;
  $('#exClear').onclick = () => { $('#exText').value = ''; $('#exOut').innerHTML = ''; ls.set('explainDraft', null); $('#exText').focus(); };
  $('#wordsBook').onchange = renderWords; $('#wordsFilter').oninput = renderWords;
  $('#wordsList').addEventListener('click', e => { const i = e.target.closest('[data-id]'); if (i) wordSheet(store.get(i.dataset.id)); });
  $('#quotesBook').onchange = renderQuotes;
  $('#quotesFilter').oninput = renderQuotes;
  $('#booksFilter').oninput = renderBooks;
  $('#mergeDups').onclick = mergeDuplicates;
  $('#quotesList').addEventListener('click', e => { const i = e.target.closest('[data-id]'); if (i) quoteSheet(store.get(i.dataset.id)); });
  $('#addQuote').onclick = () => quoteSheet();
  $('#addBook').onclick = () => bookSheet();
  $('#grCsv').onchange = async e => { const f = e.target.files[0]; if (f) importGoodreadsCSV(await f.text()); e.target.value = ''; };
  $('#shelfSeg').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; shelf = b.dataset.shelf; ls.set('shelf', shelf); renderBooks(); });
  $('#booksGrid').addEventListener('click', e => { const b = e.target.closest('[data-id]'); if (b) location.hash = 'book/' + encodeURIComponent(b.dataset.id); });

  $('#dailyCount').onchange = e => { setPrefs({ dailyCount: +e.target.value }); toast('Saved'); };
  $('#dailyMix').onchange = e => { setPrefs({ dailyMix: e.target.value }); toast('Saved'); };
  $('#cfgForm').onsubmit = e => { e.preventDefault(); ls.set('supa', { url: $('#cfgUrl').value.trim().replace(/\/$/, ''), key: $('#cfgKey').value.trim() }); sync.init(); toast('Connection saved'); };
  $('#authForm').onsubmit = async e => {
    e.preventDefault(); const mode = e.submitter?.dataset.mode || 'in';
    const email = $('#authEmail').value.trim(), password = $('#authPass').value;
    if (!sync.sb) { toast('Save the connection first'); return; }
    const { data, error } = mode === 'up' ? await sync.sb.auth.signUp({ email, password }) : await sync.sb.auth.signInWithPassword({ email, password });
    if (error) { toast(error.message); return; }
    if (mode === 'up' && !data.session) { toast('Check your email to confirm, then sign in'); return; }
    sync.user = data.user; Object.keys(store.items).forEach(id => store.dirty.add(id)); store.save();
    sync.renderSettings(); ls.set('pulledAt', '1970-01-01T00:00:00Z'); sync.run(); toast('Signed in');
  };
  $('#syncNow').onclick = () => sync.run();
  $('#scMake').onclick = async () => {
    if (!sync.user) { $('#scNote').textContent = 'Sign in above first.'; return; }
    const token = randToken();
    const { error } = await sync.sb.from('inbox_tokens').insert({ token });
    if (error) { $('#scNote').textContent = 'Could not make the link: ' + error.message; return; }
    setPrefs({ inboxToken: token }); renderShortcutPanel(); $('#scNote').textContent = 'Done. Copy the three values into the Shortcut.';
  };
  $('#scValues').addEventListener('click', async e => {
    const b = e.target.closest('[data-copy]'); if (!b) return;
    try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = 'Copied'; setTimeout(() => b.textContent = 'Copy', 1500); } catch { $('#importText').value = b.dataset.copy; toast('Copy blocked: the value is in the box under Your data'); }
  });
  $('#clipFile2').onchange = async e => { const f = e.target.files[0]; if (f) importClippings(await f.text()); e.target.value = ''; };
  $('#clipFile').onchange = async e => { const f = e.target.files[0]; if (f) importClippings(await f.text()); e.target.value = ''; };
  $('#copyWidget').onclick = async () => {
    const email = sync.user?.email;
    if (!email) { $('#widgetNote').textContent = 'Sign in above first, so the widget knows which account to read.'; return; }
    try {
      const code = (await fetch('widget/reading-shelter-widget.js', { cache: 'no-cache' }).then(r => r.text())).replace('you@example.com', email);
      try { await navigator.clipboard.writeText(code); $('#widgetNote').textContent = 'Copied. Now open Scriptable and paste it into a new script.'; }
      catch { $('#importText').value = code; $('#widgetNote').textContent = 'Copy was blocked. The script is in the box under Your data: select all and copy it.'; }
    } catch { $('#widgetNote').textContent = 'Could not load the widget script. Are you online?'; }
  };
  $('#signOut').onclick = async () => { await sync.sb?.auth.signOut(); sync.user = null; sync.renderSettings(); };
  $('#copyExport').onclick = async () => { try { await navigator.clipboard.writeText(JSON.stringify({ items: store.items }, null, 1)); toast('Backup copied'); } catch { $('#importText').value = JSON.stringify({ items: store.items }); toast('Copy the text in the box below'); } };
  $('#importFile').onchange = async e => { const f = e.target.files[0]; if (!f) return; try { importData(JSON.parse(await f.text())); } catch { toast('That file is not valid JSON'); } };
  $('#importPaste').onclick = () => { try { importData(JSON.parse($('#importText').value)); $('#importText').value = ''; } catch { toast('That text is not valid JSON'); } };

  window.addEventListener('focus', () => sync.run());
  window.addEventListener('online', () => sync.run());
  setInterval(() => sync.run(), 60000);
  addEventListener('resize', () => deckPos());
}

// ---------- start ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  // When a new version is deployed, the new service worker takes over and the page reloads once.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; location.reload(); } });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => { reg.update(); document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); }); });
}
await loadGoodreads();
processInbox();
render();
sync.init();
