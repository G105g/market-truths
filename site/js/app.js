/* Market Truths shell: navigation, routing, live updates, snapshot download, Windows-program hooks. */
'use strict';

(function (MT) {
  const { h, svg, fmt } = MT;
  const app = MT.app = {};

  const NAV = [
    { id: 'overview', label: 'Overview', icon: 'home', tab: true, pages: [['overview', 'Overview']] },
    { id: 'indices', label: 'Indices', icon: 'candles', tab: true, pages: [['indices', 'S&P 500, Dow, Nasdaq']] },
    { id: 'yields', label: 'Yields', icon: 'pct', tab: true, pages: [['yields', 'Treasury yields']] },
    { id: 'credit', label: 'Credit', icon: 'credit', tab: true, pages: [['credit', 'Credit markets']] },
    { id: 'calendar', label: 'Calendar', icon: 'cal', tab: true, pages: [['calendar', 'Key dates'], ['earnings', 'Earnings'], ['events', 'All events']] },
    { id: 'economy', label: 'Economy', icon: 'bank', pages: [['fed', 'Fed and rates'], ['inflation', 'Inflation'], ['jobs', 'Jobs and growth']] },
    { id: 'markets', label: 'Markets', icon: 'chart', pages: [['odds', 'Odds and month radar'], ['ai', 'AI ecosystem'], ['memory', 'Memory and chips'], ['sentiment', 'Sentiment'], ['lens', '150-year lens']] },
    { id: 'news', label: 'News', icon: 'news', tab: true, pages: [['news', 'News']] },
    { id: 'more', label: 'More', icon: 'more', pages: [['reports', 'Weekly reports'], ['sources', 'Sources and method'], ['about', 'Install and share']] },
  ];
  // on a phone the bottom bar holds the sections marked tab; More opens a page listing every section
  const MENU = { id: 'menu', label: 'More', icon: 'more', pages: [['menu', 'All sections']] };
  app.nav = NAV;
  const PAGE_PILLAR = { fed: ['fed'], yields: ['fed'], inflation: ['inflation', 'energy'], jobs: ['jobs'], credit: ['credit', 'banks'], ai: ['ai'], memory: ['semis'], sentiment: ['volatility'], lens: ['valuation'] };
  const ICONS = {
    home: 'M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9',
    bank: 'M3 9.5 12 4l9 5.5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20.5h18',
    chart: 'M4 4v16h16M8 15l3.5-4 3 2.5L20 7',
    news: 'M5 4h12v16H6a1 1 0 0 1-1-1zM17 8h2v11a1 1 0 0 1-1 1M8 8h6M8 12h6M8 16h4',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
    candles: 'M7 3v3M7 18v3M5 6h4v12H5zM17 5v4M17 15v4M15 9h4v6h-4z',
    credit: 'M3 6.5h18v11H3zM3 10.5h18M6.5 14.5h4',
    cal: 'M4 6h16v14H4zM4 10.5h16M8.5 3.5v4M15.5 3.5v4M8 14h2M14 14h2M8 17h2',
    pct: 'M19 5 5 19M7 4.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5zM17 14.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 1 0 0-5z',
    refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
    share: 'M12 15V3M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6',
    download: 'M12 3v12M7 10l5 5 5-5M5 21h14',
  };
  const icon = (name, w = 2) => svg('svg', { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': name === 'more' ? 3.2 : w, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' },
    svg('path', { d: ICONS[name] }));
  const logo = () => svg('svg', { width: 30, height: 30, viewBox: '0 0 32 32', 'aria-hidden': 'true' },
    svg('rect', { width: 32, height: 32, rx: 7, fill: '#ffffff', 'fill-opacity': '0.1' }),
    svg('rect', { x: 7, y: 17, width: 4, height: 8, rx: 1, fill: '#fff' }), svg('rect', { x: 14, y: 11, width: 4, height: 14, rx: 1, fill: '#fff' }),
    svg('rect', { x: 21, y: 14, width: 4, height: 11, rx: 1, fill: '#fff' }), svg('path', { d: 'M5 9.5 27 6', stroke: '#f47230', 'stroke-width': 2.4, 'stroke-linecap': 'round' }));
  const groupOf = (page) => page === 'menu' ? MENU : NAV.find((g) => g.pages.some((p) => p[0] === page)) || NAV[0];
  const titleOf = (page) => (groupOf(page).pages.find((p) => p[0] === page) || [null, 'Overview'])[1];

  let els = {};
  let current = null;

  /* ------------------------------------------------------------ theme */
  app.setTheme = function (v) {
    try { if (v === 'auto') localStorage.removeItem('mt-theme'); else localStorage.setItem('mt-theme', v); } catch (e) { /* file:// */ }
    if (v === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = v;
  };
  try { const t = localStorage.getItem('mt-theme'); if (t) document.documentElement.dataset.theme = t; } catch (e) { /* ignore */ }

  /* ------------------------------------------------------------ shell */
  function buildShell() {
    els.status = h('div', { class: 'status', role: 'status' });
    els.top = h('header', { class: 'topbar' },
      h('a', { class: 'brand', href: '#/overview', 'aria-label': 'Market Truths home' }, logo(), h('b', null, 'Market Truths'), h('span', null, 'no-AI market monitor')),
      h('div', { class: 'grow' }), els.status,
      MT.embedded ? null : h('button', { class: 'iconbtn', type: 'button', title: 'Check for new data', 'aria-label': 'Check for new data', onclick: () => app.checkNow(true) }, icon('refresh')),
      MT.embedded ? null : h('a', { class: 'iconbtn wide-only', href: '#/about' }, icon('share'), 'Install and share'));
    els.side = h('nav', { class: 'sidebar', 'aria-label': 'Pages' });
    els.sub = h('nav', { class: 'subtabs', 'aria-label': 'Pages in this section' });
    els.page = h('div', { class: 'page', id: 'page' });
    els.tabs = h('nav', { class: 'tabbar', 'aria-label': 'Sections' });
    const main = h('main', { id: 'main' }, els.sub, els.page);
    document.body.append(els.top, h('div', { class: 'shell' }, els.side, main), els.tabs);
  }

  function drawNav() {
    const sc = MT.state.latest?.score;
    const lvl = (page) => {
      const keys = PAGE_PILLAR[page];
      if (!sc || !keys) return null;
      const ps = sc.pillars.filter((p) => keys.includes(p.key) && p.score != null);
      if (!ps.length) return null;
      const top = ps.sort((a, b) => b.score - a.score)[0];
      const node = MT.level(top.level, '');
      node.setAttribute('title', `${top.title}: ${top.score} (${top.level})`);
      node.append(h('span', { class: 'sr-only' }, `${top.level}`));
      return node;
    };
    MT.clear(els.side);
    for (const g of NAV) {
      if (g.id !== 'overview') els.side.append(h('div', { class: 'group' }, g.label));
      for (const [id, label] of g.pages) {
        els.side.append(h('a', { href: '#/' + id, 'aria-current': id === current ? 'page' : null }, label, lvl(id)));
      }
    }
    const m = MT.state.latest?.meta;
    if (m) els.side.append(h('div', { class: 'foot' }, `Version ${m.version}`, h('br'), 'Not investment advice.'));
    MT.clear(els.tabs);
    const tabs = NAV.filter((g) => g.tab);
    els.tabs.style.setProperty('--tabs', tabs.length + 1);
    const cg = groupOf(current);
    for (const g of tabs) {
      els.tabs.append(h('a', { href: '#/' + (g.id === cg.id ? g.pages[0][0] : (app.lastIn[g.id] || g.pages[0][0])), 'aria-current': g.id === cg.id ? 'true' : null }, icon(g.icon), g.label));
    }
    els.tabs.append(h('a', { href: '#/menu', 'aria-current': cg.tab ? null : 'true' }, icon('more'), 'More'));
    MT.clear(els.sub);
    if (cg.pages.length > 1) for (const [id, label] of cg.pages) els.sub.append(h('a', { href: '#/' + id, 'aria-current': id === current ? 'page' : null }, label));
  }
  app.lastIn = {};

  // How late new data may be before the dot turns amber: the program checks its own clock; GitHub often
  // starts scheduled runs some minutes late, so the cloud copy (phone app) gets more room.
  const paceText = (m) => m <= 1 ? 'every minute' : m < 60 ? `every ${Math.round(m)} minutes` : m === 60 ? 'every hour' : `every ${Math.round(m / 60)} hours`;
  function drawStatus() {
    const d = MT.state.latest;
    if (!d) return;
    MT.clear(els.status);
    const m = d.meta;
    const ageMin = (Date.now() - Date.parse(m.built)) / 60000;
    const next = m.next_min || m.pace_min || 60;
    const late = !MT.embedded && ageMin > next + (m.runner === 'program' ? 5 : m.runner === 'cloud' ? 40 : 20);
    const down = (d.health.sources || []).filter((s) => !s.ok).map((s) => s.source);
    const badChecks = (d.health.checks || []).filter((c) => !c.ok).map((c) => c.check);
    const cls = ageMin > 8 * 60 ? 'bad' : (late || down.length || badChecks.length) ? 'warn' : '';
    const why = ageMin > 8 * 60 ? 'Data is more than 8 hours old'
      : late ? `No new data since ${fmt.et(m.built)}; the next update was due about ${Math.round(next)} min after it`
      : down.length ? `Not answering, so the last good copy is shown: ${down.join(', ')}. See Sources.`
      : badChecks.length ? `Cross-check failed: ${badChecks.join('; ')}. See Sources.`
      : MT.embedded ? 'Saved copy' : `Data is current; the next update is due about ${Math.round(next)} min after this one`;
    els.status.append(h('span', { class: 'dot ' + cls, title: why, 'aria-hidden': 'true' }),
      h('span', null, (MT.embedded ? 'Snapshot ' : 'Updated ') + fmt.et(d.meta.built)),
      h('span', { class: 'when-long' }, ` · ${fmt.ago(d.meta.built)}`),
      h('span', { class: 'sr-only' }, '. ' + why));
  }

  /* ------------------------------------------------------------ routing */
  async function route(keepScroll, quiet) {
    const name = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'overview';
    const page = MT.pages[name] ? name : 'overview';
    const changed = page !== current;
    const prevPage = current;
    current = page;
    app.lastIn[groupOf(page).id] = page;
    drawNav();
    document.title = page === 'overview' ? 'Market Truths' : `${titleOf(page)} · Market Truths`;
    if (!quiet) els.page.classList.add('fading');
    const frag = h('div');
    const used = MT.needed = new Set();
    try {
      await MT.pages[page](frag);
      inUse = used;
    } catch (e) {
      console.error(e);
      if (quiet) return; // keep the page on screen; the next update tries again
      MT.clear(frag).append(errorView('This page could not load.', e));
    }
    if (current !== page) return; // the reader moved on while this was loading
    if (quiet && busy()) { app.quietRender(); return; } // the reader started using the page meanwhile: wait
    const keep = quiet ? viewState() : null;
    els.page.replaceChildren(...frag.childNodes);
    if (keep) restoreView(keep);
    els.page.classList.remove('fading');
    if (changed && !keepScroll) {
      window.scrollTo(0, 0);
      // After a page change, move focus to the new heading for keyboard and screen-reader users. Not on the
      // first load, and never to the tall page block: a window regaining focus scrolls the focused element
      // into view, which would jump the page to its middle.
      const head = els.page.querySelector('h1');
      if (prevPage && head) { head.setAttribute('tabindex', '-1'); head.focus({ preventScroll: true }); }
    }
  }
  app.rerender = () => { const y = window.scrollY; route(true).then(() => window.scrollTo(0, y)); };

  function errorView(msg, e) {
    return h('div', { class: 'card', style: { marginTop: '20px' } }, h('h2', null, msg),
      h('p', { class: 'small muted' }, String(e && e.message || e || '')),
      h('p', { class: 'small' }, navigator.onLine === false ? 'You appear to be offline. The app will show the last data it saved once it has loaded once.' : 'Please try again in a minute.'),
      h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Try again'));
  }

  /* ------------------------------------------------------------ live updates */
  async function loadLatest(bust) {
    MT.state.latest = await MT.load('latest', { bust: bust || String(Math.floor(Date.now() / 60000)) });
  }

  // New data arrives quietly: the page is redrawn in place once the reader pauses (no click, key, scroll or
  // pointer movement for a few seconds, no menu or text box in use), keeping the scroll position, open
  // sections and sideways-scrolled tables. Only files whose fingerprint changed are fetched again.
  const DATASETS = ['charts_macro', 'charts_markets', 'news', 'odds', 'yields', 'lens', 'indexes', 'calendar'];
  let inUse = new Set(); // files the page on screen asked for
  let lastInput = 0, pointerIsDown = false, quietTimer = null, quietPending = false;
  const touched = () => { lastInput = Date.now(); };
  for (const ev of ['pointermove', 'wheel', 'keydown', 'touchstart', 'scroll', 'input', 'focusin']) document.addEventListener(ev, touched, { capture: true, passive: true });
  document.addEventListener('pointerdown', () => { pointerIsDown = true; touched(); }, { capture: true, passive: true });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { pointerIsDown = false; touched(); }, { capture: true, passive: true });
  function busy() {
    if (pointerIsDown || Date.now() - lastInput < 4000 || document.hidden) return true;
    if (document.querySelector('dialog[open]')) return true;
    const a = document.activeElement;
    return !!(a && els.page.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
  }
  function viewState() {
    return { open: [...els.page.querySelectorAll('details')].map((d) => [d.open, d.querySelector('summary')?.textContent || '']),
      sx: [...els.page.querySelectorAll('.tbl-wrap, .chips, .seg.scroll, details.data .tbl-wrap')].map((e) => [e.scrollLeft, e.scrollTop]) };
  }
  function restoreView(v) {
    const dets = [...els.page.querySelectorAll('details')];
    if (dets.length === v.open.length) dets.forEach((d, i) => { if (v.open[i][0]) d.open = true; });
    else { const want = new Set(v.open.filter((x) => x[0]).map((x) => x[1])); dets.forEach((d) => { if (want.has(d.querySelector('summary')?.textContent || '')) d.open = true; }); }
    const sx = [...els.page.querySelectorAll('.tbl-wrap, .chips, .seg.scroll, details.data .tbl-wrap')];
    if (sx.length === v.sx.length) sx.forEach((e, i) => { e.scrollLeft = v.sx[i][0]; e.scrollTop = v.sx[i][1]; });
  }
  app.quietRender = function () {
    quietPending = true;
    if (quietTimer) return;
    const attempt = () => {
      quietTimer = null;
      if (!quietPending) return;
      if (busy()) { quietTimer = setTimeout(attempt, 1500); return; }
      quietPending = false;
      const y = window.scrollY;
      route(true, true).then(() => { if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y); });
    };
    attempt();
  };

  app.checkNow = async function (manual) {
    if (MT.embedded) return;
    try {
      const v = await MT.load('version', { bust: String(Date.now()) });
      if (v.built !== MT.state.latest?.meta?.built) {
        const before = MT.state.latest?.meta?.files;
        await loadLatest(v.built);
        const after = MT.state.latest?.meta?.files;
        const changed = DATASETS.filter((n) => MT.state[n] && (!before || !after || before[n] !== after[n]));
        // Files the page on screen uses are fetched now and swapped in whole, so the page never sees a gap;
        // the others are dropped and fetched again only when a page needs them.
        const fresh = {};
        await Promise.all(changed.filter((n) => inUse.has(n)).map((n) => MT.load(n, { bust: after?.[n] || v.built })
          .then((x) => { fresh[n] = x; }, () => {})));
        for (const n of changed) MT.state[n] = fresh[n] || null;
        drawStatus();
        app.quietRender();
        if (manual) MT.toast(`New data: ${fmt.et(v.built)}`);
      } else if (manual) {
        MT.toast(`Up to date (built ${fmt.et(v.built)}, ${fmt.ago(v.built)})`);
      }
    } catch (e) {
      if (manual) MT.toast('Could not reach the data. Showing the last copy.');
    }
  };

  /* ------------------------------------------------------------ snapshot: one HTML file with data inside */
  app.snapshot = async function () {
    if (MT.embedded) { MT.toast('This is already a snapshot file.'); return; }
    MT.toast('Building the snapshot…');
    try {
      await MT.need('charts_macro', 'charts_markets', 'news');
      for (const n of ['odds', 'lens', 'yields', 'indexes', 'calendar']) { try { await MT.need(n); } catch (e) { /* snapshot without that page */ } }
      const files = ['css/app.css', 'js/core.js', 'js/charts.js', 'js/pages.js', 'js/app.js'];
      const [css, ...js] = await Promise.all(files.map((f) => fetch(f, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(f); return r.text(); })));
      const S = MT.state;
      const data = { latest: S.latest, charts_macro: S.charts_macro, charts_markets: S.charts_markets, news: S.news, odds: S.odds, lens: S.lens, yields: S.yields, indexes: S.indexes };
      const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(new RegExp('[\\u2028\\u2029]', 'g'), (c) => (c.charCodeAt(0) === 0x2028 ? '\\u2028' : '\\u2029'));
      const safe = (s) => s.replace(/<\/script/gi, '<\\/script');
      const stamp = `${S.latest.meta.today_et} ${fmt.et(S.latest.meta.built)}`;
      const html = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">' +
        `<title>Market Truths snapshot, ${stamp}</title><meta name="color-scheme" content="light dark">` +
        `<style>${css.replace(/<\/style/gi, '<\\/style')}</style></head><body>` +
        `<script>window.MT_EMBED=${json};</script>` + js.map((s) => `<script>${safe(s)}</script>`).join('') + '</body></html>';
      const name = `Market-Truths-${S.latest.meta.today_et}-${S.latest.meta.built.slice(11, 16).replace(':', '')}UTC.html`;
      if (MT.isProgram && window.pywebview?.api?.save_file) {
        const where = await window.pywebview.api.save_file(name, html);
        MT.toast(where ? `Saved to ${where}` : 'Not saved');
        return;
      }
      const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
      const a = h('a', { download: name });
      a.href = url;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      MT.toast('Snapshot downloaded');
    } catch (e) {
      console.error(e);
      MT.toast('Could not build the snapshot: ' + (e.message || e));
    }
  };

  /* ------------------------------------------------------------ Windows program hooks (pywebview) */
  app.programRefresh = async function () {
    if (!window.pywebview?.api) return;
    MT.toast('Fetching fresh data…');
    try {
      const r = await window.pywebview.api.refresh_now();
      MT.toast(r && r.ok ? 'Data refreshed' : `Refresh failed: ${(r && r.error) || 'unknown error'}`);
      await app.checkNow(false);
    } catch (e) { MT.toast('Refresh failed'); }
  };
  app.programSettings = async function () {
    const api = window.pywebview?.api;
    if (!api) return;
    const s = await api.get_settings();
    const contact = h('input', { class: 'search', type: 'text', value: s.sec_contact || '', placeholder: 'Your name or email (optional)', 'aria-label': 'SEC contact' });
    const every = h('select', { class: 'search', 'aria-label': 'Refresh pace while US markets are open' },
      (s.choices || [1, 2, 5, 15, 30, 60]).map((m) => h('option', { value: String(m), selected: m === Number(s.refresh_every) ? true : null },
        (m === 1 ? 'Every minute' : `Every ${m} minutes`) + (m === 1 ? ' (recommended)' : ''))));
    const dlg = h('dialog', { class: 'card', style: { maxWidth: '520px', border: '1px solid var(--border)' } },
      h('h2', null, 'Settings'),
      h('p', { class: 'small' }, 'Refresh while US stock markets are open (9:30 a.m. to 4 p.m. ET)'), every,
      h('p', { class: 'small muted', style: { marginTop: '6px' } }, 'Each refresh fetches new prices and Treasury yields. News is fetched about every 4 minutes and official data around its release times. Outside market hours the program refreshes at most every 5 minutes on weekdays from 4 a.m. to 8 p.m. ET and every 15 minutes at night, at weekends and on market holidays' + (s.every_now ? ` (right now: ${paceText(s.every_now)}).` : '.')),
      h('p', { class: 'small', style: { marginTop: '14px' } }, 'SEC filings watch: EDGAR asks automated readers for a contact. It is sent only to sec.gov, in the request header, and stored only on this PC. Leave blank to keep the filings watch off.'),
      contact,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '16px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          await api.set_settings({ sec_contact: contact.value.trim(), refresh_every: Number(every.value) });
          dlg.close(); MT.toast('Settings saved');
        } }, 'Save')));
    document.body.append(dlg);
    dlg.addEventListener('close', () => dlg.remove());
    dlg.showModal();
  };
  async function programUpdateBanner() {
    const api = window.pywebview?.api;
    if (!api?.check_update) return;
    try {
      const u = await api.check_update();
      if (u && u.newer) {
        const bar = h('div', { class: 'note', style: { margin: '0 0 14px' } }, `Version ${u.latest} of Market Truths is available (you have ${u.current}). `,
          h('a', { href: u.url }, 'Download the update'), '.');
        els.page.before(bar);
      }
    } catch (e) { /* offline is fine */ }
  }

  /* ------------------------------------------------------------ start */
  async function start() {
    buildShell();
    els.page.append(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), 'Loading the latest data…'));
    try {
      await loadLatest();
    } catch (e) {
      els.page.replaceChildren(errorView('The data could not be loaded.', e));
      return;
    }
    drawStatus();
    window.addEventListener('hashchange', () => route(false));
    await route(false);
    setInterval(drawStatus, 20000);
    if (!MT.embedded) {
      // The program writes new data to this PC as often as every minute; the website gets it from GitHub about every
      // 5 minutes while markets are open. A check costs one tiny file (version.json).
      setInterval(() => { if (!document.hidden) app.checkNow(false); }, MT.isProgram ? 15000 : 60000);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) app.checkNow(false); });
    }
    if (MT.isProgram) {
      window.addEventListener('pywebviewready', programUpdateBanner);
      if (window.pywebview?.api) programUpdateBanner();
    } else if (!MT.embedded && 'serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})(window.MT);
