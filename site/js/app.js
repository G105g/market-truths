/* Market Truths shell: navigation, routing, live updates, snapshot download, Windows-program hooks. */
'use strict';

(function (MT) {
  const { h, svg, fmt } = MT;
  const app = MT.app = {};

  const NAV = [
    { id: 'overview', label: 'Overview', icon: 'home', pages: [['overview', 'Overview']] },
    { id: 'economy', label: 'Economy', icon: 'bank', pages: [['fed', 'Fed and rates'], ['inflation', 'Inflation'], ['jobs', 'Jobs and growth'], ['credit', 'Credit and banks']] },
    { id: 'markets', label: 'Markets', icon: 'chart', pages: [['odds', 'Odds and month radar'], ['ai', 'AI ecosystem'], ['memory', 'Memory and chips'], ['sentiment', 'Sentiment'], ['lens', '100-year lens']] },
    { id: 'news', label: 'News', icon: 'news', pages: [['news', 'News'], ['calendar', 'Calendar']] },
    { id: 'more', label: 'More', icon: 'more', pages: [['reports', 'Weekly reports'], ['sources', 'Sources and method'], ['about', 'Install and share']] },
  ];
  const PAGE_PILLAR = { fed: ['fed'], inflation: ['inflation', 'energy'], jobs: ['jobs'], credit: ['credit', 'banks'], ai: ['ai'], memory: ['semis'], sentiment: ['volatility'], lens: ['valuation'] };
  const ICONS = {
    home: 'M3 10.5 12 3l9 7.5M5 9v11h5v-6h4v6h5V9',
    bank: 'M3 9.5 12 4l9 5.5M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20.5h18',
    chart: 'M4 4v16h16M8 15l3.5-4 3 2.5L20 7',
    news: 'M5 4h12v16H6a1 1 0 0 1-1-1zM17 8h2v11a1 1 0 0 1-1 1M8 8h6M8 12h6M8 16h4',
    more: 'M5 12h.01M12 12h.01M19 12h.01',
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
  const groupOf = (page) => NAV.find((g) => g.pages.some((p) => p[0] === page)) || NAV[0];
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
    const cg = groupOf(current);
    for (const g of NAV) {
      els.tabs.append(h('a', { href: '#/' + (g.id === cg.id ? g.pages[0][0] : (app.lastIn[g.id] || g.pages[0][0])), 'aria-current': g.id === cg.id ? 'true' : null }, icon(g.icon), g.label));
    }
    MT.clear(els.sub);
    if (cg.pages.length > 1) for (const [id, label] of cg.pages) els.sub.append(h('a', { href: '#/' + id, 'aria-current': id === current ? 'page' : null }, label));
  }
  app.lastIn = {};

  function drawStatus() {
    const d = MT.state.latest;
    if (!d) return;
    MT.clear(els.status);
    const ageMin = (Date.now() - Date.parse(d.meta.built)) / 60000;
    const failed = d.health.failed > 0 || d.health.checks.some((c) => !c.ok);
    const cls = ageMin > 8 * 60 ? 'bad' : (ageMin > 150 || failed) ? 'warn' : '';
    const why = ageMin > 8 * 60 ? 'Data is more than 8 hours old' : failed ? 'Some sources or checks failed; see Sources' : 'Data is current';
    els.status.append(h('span', { class: 'dot ' + cls, title: why, 'aria-hidden': 'true' }),
      h('span', null, (MT.embedded ? 'Snapshot ' : 'Updated ') + fmt.et(d.meta.built)),
      h('span', { class: 'when-long' }, ` · ${fmt.ago(d.meta.built)}`),
      h('span', { class: 'sr-only' }, '. ' + why));
  }

  /* ------------------------------------------------------------ routing */
  async function route(keepScroll) {
    const name = (location.hash.replace(/^#\/?/, '').split('?')[0]) || 'overview';
    const page = MT.pages[name] ? name : 'overview';
    const changed = page !== current;
    const prevPage = current;
    current = page;
    app.lastIn[groupOf(page).id] = page;
    drawNav();
    document.title = page === 'overview' ? 'Market Truths' : `${titleOf(page)} · Market Truths`;
    els.page.classList.add('fading');
    const frag = h('div');
    try {
      await MT.pages[page](frag);
    } catch (e) {
      console.error(e);
      MT.clear(frag).append(errorView('This page could not load.', e));
    }
    if (current !== page) return; // the reader moved on while this was loading
    els.page.replaceChildren(...frag.childNodes);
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
  app.checkNow = async function (manual) {
    if (MT.embedded) return;
    try {
      const v = await MT.load('version', { bust: String(Date.now()) });
      if (v.built !== MT.state.latest?.meta?.built) {
        await loadLatest(v.built);
        MT.state.charts_macro = MT.state.charts_markets = MT.state.news = MT.state.odds = null;
        drawStatus();
        app.rerender();
        MT.toast(`New data: ${fmt.et(v.built)}`);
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
      try { await MT.need('odds'); } catch (e) { /* snapshot without the odds page */ }
      const files = ['css/app.css', 'js/core.js', 'js/charts.js', 'js/pages.js', 'js/app.js'];
      const [css, ...js] = await Promise.all(files.map((f) => fetch(f, { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(f); return r.text(); })));
      const S = MT.state;
      const data = { latest: S.latest, charts_macro: S.charts_macro, charts_markets: S.charts_markets, news: S.news, odds: S.odds };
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
    const every = h('select', { class: 'search', 'aria-label': 'Refresh interval' },
      [30, 60, 120, 240].map((m) => h('option', { value: String(m), selected: m === s.refresh_minutes ? true : null }, `Every ${m} minutes`)));
    const dlg = h('dialog', { class: 'card', style: { maxWidth: '520px', border: '1px solid var(--border)' } },
      h('h2', null, 'Settings'),
      h('p', { class: 'small' }, 'Refresh'), every,
      h('p', { class: 'small', style: { marginTop: '14px' } }, 'SEC filings watch: EDGAR asks automated readers for a contact. It is sent only to sec.gov, in the request header, and stored only on this PC. Leave blank to keep the filings watch off.'),
      contact,
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '16px', justifyContent: 'flex-end' } },
        h('button', { class: 'btn', type: 'button', onclick: () => dlg.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'button', onclick: async () => {
          await api.set_settings({ sec_contact: contact.value.trim(), refresh_minutes: Number(every.value) });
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
    setInterval(drawStatus, 60000);
    if (!MT.embedded) {
      setInterval(() => app.checkNow(false), 5 * 60000);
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
