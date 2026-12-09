/* Market Truths core: data loading, formatting and small DOM helpers. No libraries, no trackers. */
'use strict';

window.MT = window.MT || {};
(function (MT) {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const MINUS = '−';
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  MT.state = { latest: null, charts_macro: null, charts_markets: null, news: null, odds: null, lens: null, yields: null, reports: null, range: {} };
  MT.embedded = window.MT_EMBED || null;
  MT.isProgram = new URLSearchParams(location.search).has('app');

  /* ------------------------------------------------------------ DOM */
  function safeUrl(u) {
    if (u == null) return null;
    const s = String(u).trim();
    if (/^https?:\/\//i.test(s) || /^(#|\.\/|data\/|reports\/|mailto:)/i.test(s)) return s;
    return null;
  }
  MT.safeUrl = safeUrl;

  /** h('div', {class: 'x', onclick: fn}, 'text', child, [children]) - text always goes in as text nodes. */
  function h(tag, attrs, ...kids) {
    const svg = tag.startsWith('svg:');
    const el = svg ? document.createElementNS(SVGNS, tag.slice(4)) : document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.setAttribute('class', v);
        else if (k === 'text') el.textContent = v;
        else if (k === 'style' && typeof v === 'object') {
          for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, sv); else el.style[sk] = sv; }
        }
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (k === 'href') {
          const u = safeUrl(v);
          if (u) {
            el.setAttribute('href', u);
            if (/^https?:/i.test(u) && !svg) { el.setAttribute('target', '_blank'); el.setAttribute('rel', 'noopener noreferrer'); }
          }
        } else el.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const k of kids.flat(Infinity)) {
      if (k == null || k === false || k === '') continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return el;
  }
  MT.h = h;
  MT.svg = (tag, attrs, ...kids) => h('svg:' + tag, attrs, ...kids);
  MT.clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };

  /* ------------------------------------------------------------ numbers */
  const fmt = {};
  fmt.n = (v, dp = 1) => {
    if (v == null || !isFinite(v)) return 'n/a';
    return Number(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }).replace('-', MINUS);
  };
  fmt.s = (v, dp = 1) => (v == null || !isFinite(v)) ? 'n/a' : (v > 0 ? '+' : v < 0 ? '' : '') + fmt.n(v, dp);
  fmt.pct = (v, dp = 1) => (v == null || !isFinite(v)) ? 'n/a' : fmt.n(v, dp) + '%';
  fmt.spct = (v, dp = 1) => (v == null || !isFinite(v)) ? 'n/a' : fmt.s(v, dp) + '%';
  fmt.price = (v, cur) => {
    if (v == null || !isFinite(v)) return 'n/a';
    const sym = { USD: '$', KRW: '₩', JPY: '¥', EUR: '€', GBP: '£', HKD: 'HK$' }[cur] ?? '';
    const dp = Math.abs(v) >= 1000 ? 0 : Math.abs(v) >= 1 ? 2 : 4;
    return sym + fmt.n(v, dp);
  };
  fmt.big = (v) => {
    if (v == null || !isFinite(v)) return 'n/a';
    const a = Math.abs(v);
    if (a >= 1e12) return '$' + fmt.n(v / 1e12, 2) + 'T';
    if (a >= 1e9) return '$' + fmt.n(v / 1e9, 1) + 'B';
    if (a >= 1e6) return '$' + fmt.n(v / 1e6, 1) + 'M';
    return '$' + fmt.n(v, 0);
  };
  fmt.ord = (v) => {
    if (v == null || !isFinite(v)) return 'n/a';
    const n = Math.round(v), t = n % 100;
    return n + ((t >= 11 && t <= 13) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th');
  };
  /** A series value with its unit: 4.0%, 3.55 pt, $6.6T, 181k */
  fmt.unit = (v, unit, dp = 1) => {
    if (v == null || !isFinite(v)) return 'n/a';
    if (unit === '%') return fmt.n(v, dp) + '%';
    if (unit === 'pt') return fmt.n(v, dp) + ' pt';
    if (unit === '$T') return '$' + fmt.n(v, dp) + 'T';
    if (unit === '$B') return '$' + fmt.n(v, dp) + 'B';
    if (unit === '$') return '$' + fmt.n(v, dp);
    if (unit === 'k') return fmt.n(v, dp) + 'k';
    if (unit === 'M') return fmt.n(v, dp) + 'M';
    return fmt.n(v, dp);
  };
  fmt.sunit = (v, unit, dp = 1) => (v == null || !isFinite(v)) ? 'n/a' : (v > 0 ? '+' : '') + fmt.unit(v, unit === '%' ? 'pt' : unit, dp);

  /* ------------------------------------------------------------ dates */
  const day = (s) => new Date(String(s).slice(0, 10) + 'T00:00:00Z');
  fmt.md = (s) => { if (!s) return ''; const d = day(s); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}`; };
  fmt.mdy = (s) => { if (!s) return ''; const d = day(s); return `${MON[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}`; };
  fmt.my = (s) => { if (!s) return ''; const d = day(s); return `${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  fmt.q = (s) => { if (!s) return ''; const d = day(s); return `Q${Math.floor(d.getUTCMonth() / 3) + 1} ${d.getUTCFullYear()}`; };
  fmt.period = (s, freq) => freq === 'Q' ? fmt.q(s) : freq === 'M' ? fmt.my(s) : fmt.mdy(s);
  fmt.wd = (s) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day(s).getUTCDay()];
  const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  const etDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  const localFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
  fmt.et = (iso) => iso ? etFmt.format(new Date(iso)) + ' ET' : '';
  fmt.etDate = (iso) => etDay.format(iso ? new Date(iso) : new Date());
  fmt.local = (iso) => iso ? localFmt.format(new Date(iso)) : '';
  fmt.ago = (iso) => {
    if (!iso) return '';
    const m = (Date.now() - new Date(iso).getTime()) / 60000;
    if (m < 1) return 'just now';
    if (m < 60) return `${Math.round(m)} min ago`;
    if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
    return `${Math.round(m / 1440)} days ago`;
  };
  fmt.until = (iso) => {
    const m = (new Date(iso).getTime() - Date.now()) / 60000;
    if (m <= 0) return null;
    if (m < 60) return `in ${Math.round(m)} min`;
    if (m < 6 * 60) return `in ${Math.floor(m / 60)} h ${Math.round(m % 60)} min`;
    if (m < 36 * 60) return `in ${Math.round(m / 60)} h`;
    return `in ${Math.round(m / 1440)} days`;
  };
  MT.fmt = fmt;
  MT.day = day;
  MT.MON = MON;

  /* ------------------------------------------------------------ data */
  MT.load = async function (name, opts = {}) {
    if (MT.embedded && MT.embedded[name]) return MT.embedded[name];
    const bust = opts.bust ? `?v=${encodeURIComponent(opts.bust)}` : '';
    const base = opts.base || 'data/';
    const r = await fetch(base + name + '.json' + bust, { cache: 'no-cache' });
    if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
    return r.json();
  };
  MT.need = async function (...names) {
    const meta = MT.state.latest?.meta || {};
    if (MT.needed) names.forEach((n) => MT.needed.add(n)); // which files the page on screen uses
    // each file is asked for by its fingerprint, so an unchanged file is answered from the browser's cache
    await Promise.all(names.filter((n) => !MT.state[n]).map(async (n) => { MT.state[n] = await MT.load(n, { bust: meta.files?.[n] || meta.built }); }));
  };

  /* ------------------------------------------------------------ small components shared by pages */
  MT.level = (name, text) => h('span', { class: 'lvl', 'data-l': name || 'Calm' },
    h('span', { class: 'bars', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'), h('i')), text ?? name ?? 'n/a');

  MT.delta = (v, dp = 1, unit = '%') => {
    if (v == null || !isFinite(v)) return h('span', { class: 'muted' }, 'n/a');
    const cls = v > 0 ? 'up' : v < 0 ? 'down' : 'muted';
    const arrow = v > 0 ? '▲ ' : v < 0 ? '▼ ' : '';
    return h('span', { class: cls + ' nowrap' }, arrow + (unit === '%' ? fmt.spct(v, dp) : fmt.s(v, dp) + unit));
  };

  MT.pctBar = (p) => {
    if (p == null) return h('span', { class: 'muted' }, 'n/a');
    const bar = h('span', { class: 'pct-bar', 'aria-hidden': 'true' }, h('b', { style: { width: Math.max(2, Math.min(100, p)) + '%' } }));
    return h('span', { class: 'pct-cell' }, bar, fmt.ord(p));
  };

  /** Inline diverging bar for a percent change; blue right of zero, red left. */
  /** Number plus a small bar on its own scale. cls 'neu' draws a neutral bar for distances that are neither good nor bad. */
  MT.hbar = (v, lo, hi, cls) => {
    if (v == null || !isFinite(v)) return h('span', { class: 'muted' }, 'n/a');
    const span = hi - lo || 1, z = (0 - lo) / span * 100, x = (v - lo) / span * 100;
    const b = v >= 0 ? h('b', { class: cls || 'pos', style: { left: z + '%', width: Math.max(1, x - z) + '%' } })
      : h('b', { class: cls || 'neg', style: { left: x + '%', width: Math.max(1, z - x) + '%' } });
    return h('span', { class: 'hbar' }, h('span', { class: 'num' }, fmt.spct(v, 0)),
      h('span', { class: 'track', 'aria-hidden': 'true' }, b, h('span', { class: 'zero', style: { left: z + '%' } })));
  };

  MT.card = (title, sub, ...body) => h('section', { class: 'card' },
    (title || sub) ? h('header', null, title ? h('h2', null, title) : null, sub ? h('div', { class: 'sub' }, sub) : null) : null, ...body);

  MT.source = (...parts) => h('div', { class: 'foot' }, ...parts);
  MT.link = (text, url) => h('a', { href: url }, text);

  MT.toast = (msg) => {
    let t = document.querySelector('.toast');
    if (!t) { t = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(t); }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(MT._toastTimer);
    MT._toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
  };

  /** Table with sortable headers; columns: {label, key?, cls?, render(row) -> node|text, sort(row) -> value, hideSm?} */
  MT.table = function (cols, rows, opts = {}) {
    const wrap = h('div', { class: 'tbl-wrap' + (opts.stack === false ? '' : ' stackable') });
    let sortIdx = opts.sortIdx ?? null, dir = opts.sortDir ?? -1;
    function draw() {
      MT.clear(wrap);
      let data = rows.slice();
      if (sortIdx != null && cols[sortIdx].sort) {
        const f = cols[sortIdx].sort;
        data.sort((a, b) => {
          const x = f(a), y = f(b);
          if (x == null && y == null) return 0;
          if (x == null) return 1;
          if (y == null) return -1;
          return (x < y ? -1 : x > y ? 1 : 0) * dir;
        });
      }
      const thead = h('thead', null, h('tr', null, cols.map((c, i) => {
        const th = h('th', { class: [c.cls, c.sort ? 'sortable' : null].filter(Boolean).join(' ') || null, scope: 'col' }, c.label);
        if (c.sort) {
          th.setAttribute('tabindex', '0');
          if (i === sortIdx) th.setAttribute('aria-sort', dir < 0 ? 'descending' : 'ascending');
          const go = () => { if (sortIdx === i) dir = -dir; else { sortIdx = i; dir = -1; } draw(); };
          th.addEventListener('click', go);
          th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
        }
        return th;
      })));
      const tbody = h('tbody', null, data.map((r) => h('tr', null, cols.map((c) => {
        const v = c.render ? c.render(r) : r[c.key];
        return h('td', { class: [c.cls, c.hideSm ? 'hide-sm' : null].filter(Boolean).join(' ') || null, 'data-label': c.label }, v);
      }))));
      wrap.append(h('table', { class: 'tbl' + (opts.cls ? ' ' + opts.cls : '') }, opts.caption ? h('caption', { class: 'sr-only' }, opts.caption) : null, thead, tbody));
    }
    draw();
    return wrap;
  };
})(window.MT);
