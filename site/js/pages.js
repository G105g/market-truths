/* Market Truths pages. Every sentence is filled in from the numbers by fixed templates (no AI). */
'use strict';

(function (MT) {
  const { h, fmt } = MT;
  const L = () => MT.state.latest;
  const ser = (id) => (L().series || {})[id];
  const mk = (sym) => (L().markets || {})[sym];
  const P = MT.pages = {};

  /* ------------------------------------------------------------ shared building blocks */
  function pageHead(title, dek, ...extra) {
    const m = L().meta;
    return h('div', { class: 'phead' },
      h('div', { class: 'titles' }, h('h1', null, title), dek ? h('p', { class: 'dek' }, dek) : null),
      h('div', { class: 'asof' }, `Built ${fmt.mdy(m.today_et)}, ${fmt.et(m.built)}`), ...extra);
  }

  function rangeRow(key, options, dflt, rerender) {
    const cur = MT.state.range[key] || dflt;
    return h('div', { class: 'filters', role: 'group', 'aria-label': 'Time range for the charts below' },
      h('span', { class: 'small muted' }, 'Range'),
      h('div', { class: 'seg' }, options.map(([label, val]) => h('button', {
        type: 'button', 'aria-pressed': String(val === cur),
        onclick: () => { MT.state.range[key] = val; rerender(); },
      }, label))));
  }
  const getRange = (key, dflt) => MT.state.range[key] || dflt;

  function lastYears(rows, years) {
    if (!rows || !rows.length || !years) return rows || [];
    const end = MT.day(rows[rows.length - 1][0]);
    const cut = new Date(end.getTime() - years * 365.25 * 86400000).toISOString().slice(0, 10);
    return rows.filter((r) => r[0] >= cut);
  }
  const fredRows = (id, years) => lastYears((MT.state.charts_macro?.fred || {})[id] || [], years);
  const mktRows = (sym, years) => lastYears((MT.state.charts_markets?.m || {})[sym] || [], years);

  /** Index several price series to 100 at their first shared date inside the window. */
  function rebase(list, years) {
    const rows = list.map((x) => ({ ...x, rows: lastYears(x.rows, years) })).filter((x) => x.rows.length > 1);
    if (!rows.length) return [];
    const start = rows.map((x) => x.rows[0][0]).sort().pop();
    return rows.map((x) => {
      const r = x.rows.filter((p) => p[0] >= start);
      const base = r[0][1];
      return { ...x, rows: r.map((p) => [p[0], p[1] / base * 100]) };
    });
  }

  function chartCard(title, sub, chart, foot) {
    return h('section', { class: 'card' }, h('header', null, h('h2', null, title), sub ? h('div', { class: 'sub' }, sub) : null), chart, foot || null);
  }
  const fredFoot = (...ids) => MT.source('Source: FRED, Federal Reserve Bank of St. Louis (',
    ids.map((id, i) => [i ? ', ' : '', MT.link(id, `https://fred.stlouisfed.org/series/${id}`)]), ').');
  const yahooFoot = () => MT.source('Prices: Yahoo Finance daily closes; baskets are equal-weight and rebalanced daily.');

  function seriesLine(ids, opts = {}) {
    const years = opts.years;
    const series = ids.map((x, i) => {
      const id = typeof x === 'string' ? x : x.id;
      const s = ser(id) || { name: id };
      return { name: x.name || s.name, short: x.short, rows: fredRows(id, years).map((r) => [r[0], r[1] * (x.mult || 1)]), slot: i + 1 };
    });
    return MT.chart.line({ series, ...opts });
  }

  /* series value as display text */
  function sval(s, v = s?.value) {
    if (!s || v == null) return 'n/a';
    if (s.kind === 'change') return fmt.s(v, 0) + 'k';
    if (s.kind === 'index') return fmt.pct(v, 1);
    return fmt.unit(v, s.unit, s.dp ?? 2);
  }
  function sinceText(s) {
    const x = s?.since;
    if (!x) return null;
    const when = x.since ? fmt.period(x.since, s.freq) : 'records began (' + fmt.my(x.since_start) + ')';
    return `${x.kind === 'highest' ? 'Highest' : 'Lowest'} since ${when}`;
  }
  function sparkFor(id, n = 40) {
    const rows = (MT.state.charts_macro?.fred || {})[id] || [];
    const s = ser(id);
    const take = s?.freq === 'D' ? 260 : s?.freq === 'W' ? 104 : s?.freq === 'Q' ? 20 : 36;
    const r = rows.slice(-take);
    const step = Math.max(1, Math.floor(r.length / n));
    return MT.chart.spark(r.filter((_, i) => i % step === 0 || i === r.length - 1).map((x) => x[1]));
  }

  /** One row per FRED series: latest, change, 1-year change, 10-year percentile, trend. */
  function seriesTable(ids, opts = {}) {
    const rows = ids.map(ser).filter(Boolean);
    const cols = [
      { label: 'Measure', render: (s) => h('div', { class: 'name' }, s.name,
        h('small', null, [`${s.freq === 'M' || s.freq === 'Q' ? '' : 'As of '}${fmt.period(s.date, s.freq)}`,
          s.kind === 'index' ? ' · 12-month change' : s.kind === 'change' ? ' · monthly change' : '',
          sinceText(s) ? ' · ' + sinceText(s) : '', s.stale ? ' · late' : ''].join(''))) },
      { label: opts.latestLabel || 'Latest', render: (s) => h('strong', null, sval(s)), sort: (s) => s.value },
    ];
    if (opts.inflation) {
      cols.push({ label: 'Month before', render: (s) => sval(s, s.prev), hideSm: true });
      cols.push({ label: '3-mo annualized', render: (s) => s.ann3 != null ? fmt.pct(s.ann3, 1) : '–', sort: (s) => s.ann3 });
      cols.push({ label: '6-mo annualized', render: (s) => s.ann6 != null ? fmt.pct(s.ann6, 1) : '–', sort: (s) => s.ann6, hideSm: true });
    } else {
      cols.push({ label: 'Change', render: (s) => s.kind === 'change' ? (s.avg3 != null ? `3-mo avg ${fmt.s(s.avg3, 0)}k` : 'n/a')
        : s.kind === 'index' ? (s.prev != null ? fmt.sunit(s.value - s.prev, 'pt', 1) : 'n/a') : fmt.sunit(s.chg, s.unit, s.dp ?? 2) });
      cols.push({ label: '1-yr change', render: (s) => s.chg_1y != null ? fmt.sunit(s.chg_1y, s.unit, s.dp ?? 2) : '–', hideSm: true });
    }
    cols.push({ label: '10-yr percentile', render: (s) => MT.pctBar(s.pct10), sort: (s) => s.pct10 });
    cols.push({ label: 'Trend', render: (s) => sparkFor(s.id), hideSm: true });
    cols.push({ label: 'Source', render: (s) => MT.link(s.id, s.url), hideSm: true });
    return MT.table(cols, rows, { caption: opts.caption });
  }

  /** Gain still needed to get back to the 3-year peak, and the bounce off the lowest close since that peak. */
  const atPeak = (m) => m.to_peak == null || m.to_peak < 0.5;
  const regain = (m) => m.to_peak == null ? '–' : atPeak(m) ? 'At peak' : '+' + fmt.n(m.to_peak, 0) + '%';
  const offLow = (m) => m.up_from_low == null || atPeak(m) ? '–'
    : h('span', null, m.up_from_low < 0.5 ? 'At low' : fmt.spct(m.up_from_low, 0), h('small', { class: 'muted' }, ' ' + fmt.md(m.low_date)));

  /** One row per market symbol. */
  function marketTable(syms, opts = {}) {
    const rows = syms.map(mk).filter(Boolean);
    const since = (m) => m.y2 != null ? m.y2 : (m.base_kind === 'listing' && m.base ? (m.price / m.base - 1) * 100 : null);
    const cols = [
      { label: 'Name', render: (m) => h('div', { class: 'name' }, m.name, h('small', null, `${m.sym} · ${fmt.md(m.date)}`)), sort: (m) => m.name },
      { label: 'Price', render: (m) => fmt.price(m.price, m.currency), sort: (m) => m.price },
      { label: 'Day', render: (m) => MT.delta(m.day), sort: (m) => m.day },
      { label: '1 mo', render: (m) => MT.delta(m.m1, 0), sort: (m) => m.m1, hideSm: true },
      { label: 'YTD', render: (m) => MT.delta(m.ytd, 0), sort: (m) => m.ytd },
      { label: '1 yr', render: (m) => MT.delta(m.y1, 0), sort: (m) => m.y1 },
      { label: '2 yr', render: (m) => m.y2 != null ? MT.delta(m.y2, 0) : (since(m) != null ? h('span', null, MT.delta(since(m), 0), h('small', { class: 'muted' }, ' since listing')) : '–'), sort: since },
      { label: 'From 3-yr peak', render: (m) => h('span', null, fmt.spct(m.off_peak, 0), h('small', { class: 'muted' }, ' ' + fmt.my(m.peak_date))), sort: (m) => m.off_peak },
      { label: 'To regain peak', render: regain, sort: (m) => m.to_peak },
      { label: 'Up from low', render: offLow, sort: (m) => atPeak(m) ? null : m.up_from_low },
      { label: '200-day avg', render: (m) => m.above200 == null ? '–' : (m.above200 ? 'Above' : 'Below'), hideSm: true },
      { label: '2-yr trend', render: (m) => MT.chart.spark((m.path || []).slice(-104)), hideSm: true },
    ];
    return MT.table(cols, rows, { sortIdx: opts.sortIdx ?? null, caption: opts.caption });
  }

  function tile(t, page) {
    const meta = [t.src ? 'Source: ' + t.src : null, t.period ? t.period + ' data' : t.date ? fmt.md(t.date) : null].filter(Boolean).join(' · ');
    const el = h(page ? 'a' : 'div', { class: 'tile', href: page ? '#/' + page : null },
      h('div', { class: 'lab' }, t.label), h('div', { class: 'val' }, t.value ?? 'n/a'),
      t.sub ? h('div', { class: 'sub' }, t.sub) : null,
      h('div', { class: 'meta' }, meta, t.stale ? h('span', { class: 'badge' }, 'Late') : null));
    if (page) el.removeAttribute('target');
    return el;
  }
  const TILE_PAGE = { fedrange: 'fed', PCEPILFE: 'inflation', CPILFESL3: 'inflation', PAYEMS: 'jobs', UNRATE: 'jobs', '^TNX': 'fed',
    BAMLH0A0HYM2: 'credit', '^VIX': 'sentiment', '^GSPC': 'sentiment', '^IXIC': 'ai', '^SOX': 'memory', 'BZ=F': 'inflation',
    'DX-Y.NYB': 'inflation', 'BTC-USD': 'sentiment', failures: 'credit', tone: 'news' };
  const PILLAR_PAGE = { fed: 'fed', inflation: 'inflation', jobs: 'jobs', credit: 'credit', banks: 'credit', ai: 'ai', semis: 'memory',
    volatility: 'sentiment', valuation: 'lens', energy: 'inflation' };

  /** quick stat tile built from a series or market */
  function stile(label, value, sub, meta, page) { return tile({ label, value, sub, src: meta }, page); }
  function mtile(sym, label) {
    const m = mk(sym);
    if (!m) return null;
    return tile({ label: label || m.name, value: fmt.price(m.price, m.currency),
      sub: `${fmt.spct(m.day, 1)} today · ${fmt.spct(m.off_peak, 0)} from ${fmt.mdy(m.peak_date)} peak`, src: 'Yahoo Finance', date: m.date });
  }
  function ftile(id, label, page) {
    const s = ser(id);
    if (!s || s.missing) return null;
    const sub = s.kind === 'change' ? `3-month average ${fmt.s(s.avg3, 0)}k`
      : s.kind === 'index' ? (s.value == null ? s.value_note : `${fmt.my(s.prev_date)}: ${sval(s, s.prev)}`)
        : `${fmt.sunit(s.chg, s.unit, s.dp ?? 2)} vs ${fmt.period(s.prev_date, s.freq)} · ${fmt.ord(s.pct10)} pctile`;
    return tile({ label: label || s.name, value: sval(s), sub, src: 'FRED', period: s.freq === 'M' || s.freq === 'Q' ? fmt.period(s.date, s.freq) : null,
      date: s.date, stale: s.stale }, page);
  }

  /* ------------------------------------------------------------ Overview */
  function scoreboard() {
    const sc = L().score;
    const pills = sc.pillars.slice().sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    const lvlOf = (x) => (sc.levels.find((l) => x >= l.min) || {}).name;
    const ov = h('div', { class: 'overall' },
      h('div', { class: 'small muted' }, 'Overall headwinds score'),
      h('div', { class: 'big' }, String(sc.overall), h('small', null, ' / 100')),
      MT.level(lvlOf(sc.overall)),
      h('div', { class: 'small' }, `Four weeks ago: ${sc.overall_4w} (${sc.overall - sc.overall_4w >= 0 ? '+' : '−'}${Math.abs(sc.overall - sc.overall_4w)})`),
      h('div', { class: 'counts' }, ['Severe', 'Elevated', 'Watch', 'Calm'].map((k) => h('span', null, `${sc.counts[k] || 0} ${k.toLowerCase()}`))),
      h('p', { class: 'tiny muted', style: { marginTop: '6px' } }, 'Each pillar averages fixed rules (0 = no pressure, 100 = extreme). The same rules run on the data as it stood 28 days earlier. Tap a pillar for its parts.'));
    const list = h('div', { class: 'pillars' }, pills.map((p) => {
      const wrap = h('div', { class: 'pillar' });
      const tr = p.trend === 'worse' ? '▲ worse' : p.trend === 'better' ? '▼ better' : '– steady';
      const btn = h('button', { type: 'button', 'aria-expanded': 'false' },
        h('span', { class: 'pname' }, h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'), p.title),
        h('span', { class: 'meter-wrap' }, h('span', { class: 'val' }, p.score ?? 'n/a'),
          h('span', { class: 'meter', role: 'img', 'aria-label': `${p.score} of 100; four weeks ago ${p.score_4w}` },
            h('b', { 'data-l': p.level, style: { width: (p.score || 0) + '%' } }), p.score_4w != null ? h('i', { style: { left: p.score_4w + '%' } }) : null)),
        MT.level(p.level),
        h('span', { class: 'trend' }, `${tr} (4 wk: ${p.score_4w ?? 'n/a'})`));
      const det = h('div', { class: 'detail', hidden: true },
        h('table', { class: 'comp' }, h('thead', null, h('tr', null, h('th', null, 'Part'), h('th', { class: 'r' }, 'Reading'), h('th', { class: 'r' }, 'Score'), h('th', { class: 'r' }, '4 wk ago'), h('th', null, 'Rule'))),
          h('tbody', null, p.components.map((c) => h('tr', null, h('td', null, c.label), h('td', { class: 'r nowrap' }, c.text ?? 'n/a'),
            h('td', { class: 'r' }, c.score ?? 'n/a'), h('td', { class: 'r' }, c.score_4w ?? 'n/a'), h('td', { class: 'muted' }, c.rule))))),
        h('div', { class: 'tiny muted', style: { marginTop: '6px' } }, `${p.coverage} parts available. `, MT.link('Open the ' + p.title + ' page ›', '#/' + (PILLAR_PAGE[p.key] || 'overview'))));
      btn.addEventListener('click', () => {
        const open = det.hidden;
        det.hidden = !open; btn.setAttribute('aria-expanded', String(open));
        wrap.toggleAttribute('open', open);
      });
      wrap.append(btn, det);
      return wrap;
    }));
    return h('section', { class: 'card scorecard', 'aria-label': 'Headwinds scoreboard' }, h('div', { class: 'score-hero' }, ov, list));
  }

  function changesCard() {
    const ch = L().changes_24h || {};
    const rel = L().releases_25h || [];
    const body = h('div', { class: 'stack-gap' });
    if (rel.length) {
      body.append(h('div', null, h('h3', null, 'New official data in the last 25 hours'),
        h('div', { class: 'list' }, rel.map((r) => {
          const s = ser(r.id) || r;
          return h('div', null, h('strong', null, s.name), ': ', sval(s, r.value), r.prev != null ? h('span', { class: 'muted' }, ` (prior ${sval(s, r.prev)})`) : null,
            h('div', { class: 'tiny muted' }, `${fmt.period(r.date, s.freq)} data · first seen ${fmt.ago(r.seen)}`));
        }))));
    } else {
      const now = Date.now();
      const sched = (L().calendar || []).filter((e) => e.utc && Date.parse(e.utc) <= now && Date.parse(e.utc) > now - 25 * 3600000);
      body.append(sched.length ? h('div', null, h('h3', null, 'Scheduled releases in the last 25 hours'), h('div', { class: 'list' }, sched.map(eventRow)))
        : h('p', { class: 'small muted' }, 'No official releases in the last 25 hours.'));
    }
    if (!ch.available) {
      const all = Object.values(L().markets || {}).filter((m) => m.day != null);
      const lastDay = all.map((m) => m.date).sort().pop();
      const moves = all.filter((m) => m.date === lastDay).sort((a, b) => Math.abs(b.day) - Math.abs(a.day)).slice(0, 8);
      body.append(h('div', null, h('h3', null, `Biggest moves on ${fmt.wd(lastDay)} ${fmt.md(lastDay)}`),
        MT.table([{ label: 'Market', render: (m) => h('div', { class: 'name' }, m.name, h('small', null, m.sym)) },
          { label: 'Day', render: (m) => MT.delta(m.day, 1) }, { label: 'Price', render: (m) => fmt.price(m.price, m.currency) }], moves, { stack: false })));
    }
    if (ch.available) {
      const moves = ch.markets.slice(0, 8);
      body.append(h('div', null, h('h3', null, `Biggest market moves since ${fmt.et(ch.since)} ${fmt.md(ch.since)}`),
        MT.table([{ label: 'Market', render: (m) => h('div', { class: 'name' }, m.name, h('small', null, m.sym)) },
          { label: 'Change', render: (m) => MT.delta(m.chg, 1) }, { label: 'Price', render: (m) => fmt.price(m.price) }], moves, { stack: false })));
      if (ch.pillars.length) {
        body.append(h('p', { class: 'small' }, 'Scoreboard moves: ' + ch.pillars.map((p) => `${p.title} ${p.from} → ${p.to}`).join('; ') + '.'));
      }
    }
    return MT.card('What changed', 'Official data releases and the biggest market moves.', body);
  }

  function upcoming(n = 6) {
    const now = Date.now();
    const ev = (L().calendar || []).filter((e) => (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) > now).slice(0, n);
    return MT.card('Coming up', 'Release times are US Eastern.', h('div', { class: 'list' }, ev.map(eventRow)),
      MT.source(MT.link('Full calendar ›', '#/calendar')));
  }

  function eventRow(e) {
    const todayEt = fmt.etDate();
    const days = Math.round((MT.day(e.date) - MT.day(todayEt)) / 86400000);
    const past = e.utc ? Date.parse(e.utc) < Date.now() : days < 0;
    const cd = past ? 'Released' : e.utc ? fmt.until(e.utc) : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`;
    const local = e.utc && fmt.local(e.utc) !== fmt.et(e.utc).replace(' ET', '') ? `${fmt.local(e.utc)} your time` : null;
    const imp = ['', 'Minor', 'Notable', 'Major'][e.importance] + ' event';
    return h('div', { class: 'ev' + (past ? ' past' : '') },
      h('div', { class: 'when' }, `${fmt.wd(e.date)} ${fmt.md(e.date)}`, h('small', null, e.time_et ? fmt.et(e.utc) : 'All day')),
      h('div', { class: 'what' }, e.title, h('span', { class: 'imp', 'data-i': e.importance, title: imp, role: 'img', 'aria-label': imp }, h('i'), h('i'), h('i')),
        h('small', null, [e.source, local].filter(Boolean).join(' · '), e.url ? [' · ', MT.link('details', e.url)] : null)),
      h('div', { class: 'cd' }, cd));
  }

  function storyRow(c, full) {
    const more = c.n_outlets - 1;
    const toneTxt = c.tone <= -0.25 ? 'Negative' : c.tone >= 0.25 ? 'Positive' : 'Mixed or neutral';
    const el = h('div', { class: 'story' },
      h('h3', null, h('a', { href: c.link }, c.title)),
      h('div', { class: 'meta' },
        h('span', null, c.outlet + (more > 0 ? ` + ${more} more outlet${more > 1 ? 's' : ''}` : '')),
        h('span', null, fmt.ago(c.last)),
        h('span', { class: 'tone' }, 'Tone: ', h('b', null, toneTxt)),
        c.topics.map((t) => h('span', { class: 'topic' }, t))));
    if (full && c.items && c.items.length > 1) {
      el.append(h('details', null, h('summary', null, `How ${c.n_outlets} outlets headlined it`),
        h('ul', null, c.items.map((it) => h('li', null, h('a', { href: it.link }, it.title), ' ', h('span', { class: 'o' }, `${it.outlet}, ${fmt.ago(it.time)}`))))));
    }
    return el;
  }

  P.overview = async function (root) {
    const d = L();
    try { await MT.need('odds'); } catch (e) { /* the odds card is skipped when its file is missing */ }
    const tiles = h('div', { class: 'tiles' }, d.tiles.map((t) => tile(t, TILE_PAGE[t.key])));
    root.append(
      pageHead('Market Truths', 'Where the headwinds stand today, scored by fixed public rules from official data, market prices and many news outlets. No AI writes anything on these pages.'),
      scoreboard(),
      h('h2', { class: 'section-title' }, 'Key figures'), tiles,
      h('div', { style: { marginTop: '14px' } }, oddsCard()),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } }, changesCard(), upcoming()),
      h('div', { style: { marginTop: '14px' } }, MT.card('Most-covered stories, last 48 hours',
        `Stories ranked by how many separate outlets carry them, weighted to the most recent. ${d.tone.now.headlines.toLocaleString()} headlines in the last 24 hours.`,
        h('div', { class: 'list' }, d.top_stories.slice(0, 6).map((c) => storyRow(c, false))), MT.source(MT.link('All stories ›', '#/news')))),
      footNote());
  };

  function footNote() {
    return h('p', { class: 'foot-note' }, 'Not investment advice. Figures come from public sources listed on the Sources page; each figure shows its date. ',
      'Market prices can be delayed. The app’s code was written with Claude, an AI model made by Anthropic; Anthropic (ANT) appears in the AI tables under the same rules as every other company.');
  }

  /* ------------------------------------------------------------ Odds from history (counts, not a model) */
  const pc0 = (v) => v == null ? 'n/a' : fmt.n(v, 0) + '%';
  const WIN = { 1: '1 month', 3: '3 months', 6: '6 months', 12: '12 months' };
  const LEAN_TXT = { up: 'Leans up', down: 'Leans down', even: 'Toss-up' };
  const LEAN_ICON = { up: '▲', down: '▼', even: '◆' };
  const oddsOk = (o) => o && o.windows && o.radar && o.available !== false;

  /** Two bars on a 0-100% scale: after the matches (blue) and in all months since 1928 (gray). */
  function compareBars(mv, av, what) {
    const row = (k, v, cls) => h('div', null, h('span', { class: 'k' }, k),
      h('span', { class: 'bar' }, h('b', { class: cls, style: { width: Math.max(1, Math.min(100, v ?? 0)) + '%' } })), h('span', { class: 'v' }, pc0(v)));
    return h('div', { class: 'cmp', role: 'img', 'aria-label': `${what}: ${pc0(mv)} after the matches, ${pc0(av)} after all months since 1928` },
      row('Matches', mv, 'm'), row('Since 1928', av, 'a'));
  }
  const oddsTile = (label, mv, av, sub) => h('div', { class: 'tile otile' }, h('div', { class: 'lab' }, label), h('div', { class: 'val' }, pc0(mv)),
    compareBars(mv, av, label), sub ? h('div', { class: 'sub' }, sub) : null);

  function radarCellText(c) {
    return c.lean === 'down' ? `${fmt.n(100 - c.p_up, 0)}% down` : `${fmt.n(c.p_up, 0)}% up`;
  }
  function radarDetail(c, i) {
    const hs = c.hist || {}, ms = c.match || {};
    return h('div', null,
      h('strong', null, `${c.label}${i === 0 ? ', rest of the month' : ''}: ${LEAN_TXT[c.lean].toLowerCase()}, ${pc0(c.p_up)} odds of ending higher`),
      h('ul', { class: 'small' },
        h('li', null, `Since 1928: higher in ${hs.up} of ${hs.n} years (${pc0(hs.p_up)}); average ${fmt.spct(hs.avg, 1)}, median ${fmt.spct(hs.median, 1)}.`),
        h('li', null, `In the year after each of the ${ms.n} matches: higher ${ms.up} times (${pc0(ms.p_up)}); average ${fmt.spct(ms.avg, 1)}.`),
        h('li', null, `Odds of a 5% dip at some point in the month: ${pc0(c.p_dip5)}.`),
        i === 0 && c.mtd != null ? h('li', null, `So far this month: ${fmt.spct(c.mtd, 1)} since the ${fmt.mdy(c.mtd_from)} close.`) : null));
  }
  /** Month radar: one cell per month, tinted on a blue (up) to red (down) scale around a gray toss-up, with an arrow and words. */
  function radarGrid(radar, opts = {}) {
    const detail = opts.mini ? null : h('div', { class: 'rdetail', 'aria-live': 'polite' }, h('span', { class: 'muted small' }, 'Tap a month for its numbers.'));
    const cells = radar.map((c, i) => {
      const t = Math.min(1, Math.abs((c.p_up ?? 50) - 50) / 20);
      const el = h(opts.mini ? 'a' : 'button', {
        class: 'rcell', 'data-lean': c.lean, style: { '--t': t.toFixed(2) }, type: opts.mini ? null : 'button', href: opts.mini ? '#/odds' : null,
        'aria-label': `${c.label}${i === 0 ? ', rest of the month' : ''}: ${LEAN_TXT[c.lean]}, ${pc0(c.p_up)} odds of ending higher`,
      },
        h('span', { class: 'm' }, c.short), h('span', { class: 'y' }, i === 0 ? 'rest of month' : c.month.slice(0, 4)),
        h('span', { class: 'p' }, h('span', { class: 'ic', 'aria-hidden': 'true' }, LEAN_ICON[c.lean]), radarCellText(c)),
        opts.mini ? null : h('span', { class: 'l' }, LEAN_TXT[c.lean]));
      if (!opts.mini) {
        el.setAttribute('aria-pressed', 'false');
        el.addEventListener('click', () => {
          for (const b of el.parentNode.children) b.setAttribute('aria-pressed', String(b === el));
          MT.clear(detail);
          detail.append(radarDetail(c, i));
        });
      }
      return el;
    });
    return h('div', null, h('div', { class: 'radar' + (opts.mini ? ' mini' : ''), role: opts.mini ? null : 'group', 'aria-label': 'Month radar' }, cells), detail);
  }

  function oddsCard() {
    const o = MT.state.odds;
    if (!oddsOk(o)) return null;
    const w6 = o.windows.find((w) => w.months === 6), w12 = o.windows.find((w) => w.months === 12);
    if (!w6 || !w12) return null;
    const stat = (label, mv, av) => h('div', { class: 'ostat' }, h('div', { class: 'lab' }, label), h('div', { class: 'val' }, pc0(mv)), compareBars(mv, av, label));
    return MT.card('Odds from history',
      `What the S&P 500 did next after the ${o.k} past months most like today, next to all months since 1928. Counts of past cases, not a forecast.`,
      h('div', { class: 'ostats' },
        stat('Higher 6 months later', w6.match.p_up, w6.all.p_up),
        stat('Another 10% drop within 6 months', w6.match.p_drop10, w6.all.p_drop10),
        stat('New record within 12 months', w12.match.p_high, w12.all.p_high),
        stat('Bear market within 12 months', w12.match.p_bear, w12.all.p_bear)),
      h('h3', { class: 'radar-title' }, 'Month radar: odds each month ends higher'),
      radarGrid(o.radar, { mini: true }),
      MT.source(MT.link('Odds, month radar and the 30 matches ›', '#/odds')));
  }

  function measureText(r) {
    if (r.key === 'vol') return fmt.n(r.value, 1) + '%';
    if (r.key === 'credit') return fmt.n(r.value, 2) + ' pt';
    return r.unit === '%' ? fmt.spct(r.value, r.dp) : fmt.sunit(r.value, 'pt', r.dp);
  }

  P.odds = async function (root) {
    try { await MT.need('odds'); } catch (e) { /* shown below as unavailable */ }
    const o = MT.state.odds;
    root.append(pageHead('Odds from history', 'What the S&P 500 did next when the market looked like it does today, counted from past data by fixed rules. History, not a forecast, and not investment advice.'));
    if (!oddsOk(o)) {
      root.append(MT.card('Not available yet', null, h('p', null, 'The long price history has not loaded yet. It appears after the next successful update.')), footNote());
      return;
    }
    const sel = MT.state.range.odds || 6;
    const w = o.windows.find((x) => x.months === sel) || o.windows[0];
    const m = w.match, a = w.all;
    const seg = h('div', { class: 'filters', role: 'group', 'aria-label': 'How far ahead to look' }, h('span', { class: 'small muted' }, 'Looking ahead'),
      h('div', { class: 'seg' }, o.windows.map((x) => h('button', {
        type: 'button', 'aria-pressed': String(x.months === w.months),
        onclick: () => { MT.state.range.odds = x.months; MT.app.rerender(); },
      }, WIN[x.months]))));
    const lede = `Over the next ${WIN[w.months]}, the S&P 500 ended higher after ${pc0(m.p_up)} of the ${m.n} closest matches, against ${pc0(a.p_up)} of all months since 1928. ` +
      `It fell another 10% or more at some point after ${pc0(m.p_drop10)} of them (${pc0(a.p_drop10)} for all months) and rallied 10% or more after ${pc0(m.p_rally10)} (${pc0(a.p_rally10)}).`;
    const fan = o.fan;
    const toRecord = (o.record / o.price - 1) * 100;

    root.append(
      h('p', { class: 'lede' }, lede),
      seg,
      h('div', { class: 'tiles odds-tiles' },
        oddsTile(`Higher ${WIN[w.months]} from now`, m.p_up, a.p_up, `Median ${fmt.spct(m.median, 1)}; middle half ${fmt.spct(m.q25, 0)} to ${fmt.spct(m.q75, 0)}`),
        oddsTile('Another 10% drop along the way', m.p_drop10, a.p_drop10, `Typical deepest dip ${fmt.spct(m.dip_median, 1)}; the worst tenth ${fmt.spct(m.dip_q10, 0)} or lower`),
        oddsTile('A 10% rally along the way', m.p_rally10, a.p_rally10, `Typical best gain ${fmt.spct(m.rally_median, 1)}`),
        oddsTile('A new record high', m.p_high, a.p_high, `Record ${fmt.n(o.record, 0)} on ${fmt.mdy(o.record_day)}, ${fmt.spct(toRecord, 1)} from here`),
        oddsTile('A bear market', m.p_bear, a.p_bear, `A close 20% below the record: ${fmt.n(o.record * 0.8, 0)} or lower`)),
      h('p', { class: 'small muted', style: { marginTop: '8px' } },
        `Based on ${m.n} matches. With this few cases, a ${pc0(m.p_up)} reading has a 90% range of about ${pc0(m.p_up_lo)} to ${pc0(m.p_up_hi)}, so gaps under about 15 points can be chance.`),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } },
        chartCard('What the matches did next', `S&P 500 change over the 12 months after each of the ${o.k} matches.`,
          MT.chart.fan({ cats: fan.cats, p10: fan.p10, p25: fan.p25, p50: fan.p50, p75: fan.p75, p90: fan.p90, paths: fan.paths,
            medianName: 'Median of the matches', pathName: 'Each match', label: 'Range of S&P 500 changes after the closest past matches' }),
          MT.source('Source: S&P 500 daily closes from Yahoo Finance; measured from each match’s month-end close.')),
        MT.card('Today’s setup', 'The seven measures used to find the matches, and where today ranks among every month-end since 1955 (0 = lowest, 100 = highest).',
          MT.table([
            { label: 'Measure', render: (r) => h('div', { class: 'name' }, r.label, h('small', null, 'As of ' + fmt.mdy(r.asof))) },
            { label: 'Today', render: (r) => h('strong', null, measureText(r)), sort: (r) => r.value },
            { label: 'Rank since 1955', render: (r) => MT.pctBar(r.pct), sort: (r) => r.pct },
          ], o.now, { caption: 'Today’s measures' }))),
      h('div', { style: { marginTop: '14px' } }, MT.card('Month radar: the next 12 months',
        'The odds each month ends higher than it starts: half its record since 1928, half what that month did in the year after the matches. Blue leans up, red leans down, gray is a toss-up.',
        radarGrid(o.radar),
        (() => {
          const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
          det.append(MT.table([
            { label: 'Month', render: (c) => h('div', { class: 'name' }, c.label, h('small', null, c.rest_from ? 'rest of the month' : '')) },
            { label: 'Odds higher', render: (c) => h('strong', null, pc0(c.p_up)), sort: (c) => c.p_up },
            { label: 'Since 1928', render: (c) => `${pc0(c.hist?.p_up)} of ${c.hist?.n}`, sort: (c) => c.hist?.p_up },
            { label: 'After matches', render: (c) => `${pc0(c.match?.p_up)} of ${c.match?.n}`, sort: (c) => c.match?.p_up },
            { label: 'Average move since 1928', render: (c) => fmt.spct(c.hist?.avg, 1), sort: (c) => c.hist?.avg },
            { label: '5% dip odds', render: (c) => pc0(c.p_dip5), sort: (c) => c.p_dip5 },
            { label: 'Lean', render: (c) => LEAN_TXT[c.lean] },
          ], o.radar, { caption: 'Month radar numbers' }));
          return det;
        })())),
      h('div', { style: { marginTop: '14px' } }, MT.card(`The ${o.k} closest matches`,
        'Past month-ends most like today on the seven measures, closest first, and what the S&P 500 did next.',
        MT.table([
          { label: 'Month', render: (x) => h('div', { class: 'name' }, x.label, h('small', null, `#${x.rank} closest`)), sort: (x) => -x.rank },
          { label: 'Below high', render: (x) => fmt.spct(x.measures.dd, 1), sort: (x) => x.measures.dd },
          { label: '12-mo change', render: (x) => fmt.spct(x.measures.mom12, 0), sort: (x) => x.measures.mom12, hideSm: true },
          { label: 'Fed, 6 mo', render: (x) => fmt.sunit(x.measures.fed6, 'pt', 2), sort: (x) => x.measures.fed6, hideSm: true },
          { label: '10y − 3m', render: (x) => fmt.sunit(x.measures.curve, 'pt', 2), sort: (x) => x.measures.curve, hideSm: true },
          { label: '6 mo later', render: (x) => MT.delta(x.r6, 1), sort: (x) => x.r6 },
          { label: '12 mo later', render: (x) => MT.delta(x.r12, 1), sort: (x) => x.r12 },
          { label: 'Deepest dip in 12 mo', render: (x) => fmt.spct(x.dip12, 1), sort: (x) => x.dip12 },
          { label: 'Bear market in 12 mo', render: (x) => x.bear12 ? 'Yes' : 'No', hideSm: true },
        ], o.matches.map((x, i) => ({ ...x, rank: i + 1 })), { caption: 'Closest past matches' }))),
      h('div', { style: { marginTop: '14px' } }, MT.card('How this is counted', null, h('ul', { class: 'method' },
        h('li', null, `Every month-end from ${fmt.my(o.pool.from + '-01')} to ${fmt.my(o.pool.to + '-01')} (${o.pool.months.toLocaleString()} in all) is described by the seven measures in “Today’s setup”. Each measure is put in standard units, and the ${o.k} month-ends closest to today, with every measure weighted equally, are the matches. Matches are at least ${o.sep_months} months apart, so one episode cannot fill the list.`),
        h('li', null, `“Since 1928” counts the same outcomes after every month-end since ${fmt.mdy(o.first_day)}.`),
        h('li', null, '“Along the way” means at any daily close inside the window, measured from the starting close. A bear market means a close 20% or more below the record high of the time.'),
        h('li', null, 'Month radar: each month’s odds are an even blend of how often that calendar month rose since 1928 and how often it rose in the year after each match. The current month counts only what is left of it, from today’s date to its last close. 55% or more leans up, 45% or less leans down, and anything between is a toss-up.'),
        h('li', null, `Data: S&P 500 daily closes from Yahoo Finance since ${fmt.mdy(o.first_day)}; the fed funds rate, 10-year and 3-month Treasury yields and Moody’s Baa and Aaa corporate bond yields from FRED, monthly. Today’s Fed and yield-curve readings use the daily target range and the daily 10-year minus 3-month spread.`),
        h('li', null, 'Limits: 30 cases is a small sample. Valuation is not one of the measures, and no past month had stocks as large relative to the economy as today. History rhymes; it does not repeat.'),
        h('li', null, 'No AI and no fitted model: these are counts of what happened. Not investment advice.')))),
      footNote());
  };

  /* ------------------------------------------------------------ Fed & rates */
  P.fed = async function (root) {
    await MT.need('charts_macro');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const d = L();
    const next = (d.calendar || []).find((e) => e.kind === 'fed' && Date.parse(e.utc) > Date.now());
    const lastMoveTile = d.tiles.find((t) => t.key === 'fedrange');
    const fiscal = d.fiscal || {};
    root.append(pageHead('Fed and interest rates', 'Where policy rates sit, what Treasury yields are doing, and the size of the Fed’s balance sheet.'),
      h('div', { class: 'tiles' },
        tile(lastMoveTile),
        next ? stile('Next Fed decision', `${fmt.wd(next.date)} ${fmt.md(next.date)}`, `${fmt.et(next.utc)} · ${fmt.until(next.utc) || ''}`, 'Federal Reserve') : null,
        ftile('EFFR', 'Effective fed funds rate'), ftile('SOFR', 'Overnight financing rate (SOFR)'),
        ftile('DGS2', '2-year Treasury yield'), ftile('DGS10', '10-year Treasury yield'), ftile('DGS30', '30-year Treasury yield'),
        ftile('MORTGAGE30US', '30-year mortgage rate')),
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('Policy rate and Treasury yields', 'Percent. The policy line is the top of the Fed’s target range.',
          seriesLine([{ id: 'DFEDTARU', name: 'Fed funds target, upper', short: 'Fed' }, { id: 'DGS2', name: '2-year', short: '2y' },
            { id: 'DGS10', name: '10-year', short: '10y' }, { id: 'DGS30', name: '30-year', short: '30y' }],
          { years: yrs, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Fed funds target and Treasury yields' }),
          fredFoot('DFEDTARU', 'DGS2', 'DGS10', 'DGS30')),
        curveCard(),
        chartCard('Yield-curve spreads', 'Percentage points. Below zero means the curve is inverted, which has preceded past recessions.',
          seriesLine([{ id: 'T10Y2Y', name: '10-year minus 2-year', short: '10y−2y' }, { id: 'T10Y3M', name: '10-year minus 3-month', short: '10y−3m' }],
            { years: yrs, zero: true, fmt: (v) => fmt.n(v, 2) + ' pt', axisFmt: (v, dp) => fmt.n(v, dp), label: 'Yield curve spreads' }),
          fredFoot('T10Y2Y', 'T10Y3M')),
        chartCard('Real yield and term premium', 'Percent. The real yield strips out expected inflation; the term premium is the extra pay for holding long bonds (New York Fed model).',
          seriesLine([{ id: 'DFII10', name: '10-year real yield', short: 'Real' }, { id: 'THREEFYTP10', name: '10-year term premium', short: 'Premium' }],
            { years: yrs, zero: true, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Real yield and term premium' }),
          fredFoot('DFII10', 'THREEFYTP10')),
        chartCard('Fed balance sheet and bank reserves', 'Trillions of dollars. Reverse repo is cash parked at the Fed overnight.',
          seriesLine([{ id: 'WALCL', name: 'Fed total assets', short: 'Assets' }, { id: 'WRESBAL', name: 'Bank reserves', short: 'Reserves' },
            { id: 'RRPONTSYD', name: 'Reverse repo', short: 'RRP', mult: 0.001 }],
          { years: yrs, zero: true, fmt: (v) => '$' + fmt.n(v, 2) + 'T', axisFmt: (v, dp) => '$' + fmt.n(v, dp) + 'T', label: 'Fed balance sheet' }),
          fredFoot('WALCL', 'WRESBAL', 'RRPONTSYD')),
        MT.card('Federal debt', 'From the US Treasury and FRED.',
          h('dl', { class: 'kv' },
            h('dt', null, 'Total public debt'), h('dd', null, h('strong', null, fiscal.debt ? fmt.big(fiscal.debt[1]) : 'n/a'), fiscal.debt ? h('span', { class: 'muted' }, ` on ${fmt.mdy(fiscal.debt[0])}`) : null),
            h('dt', null, 'Average interest rate on the debt'), h('dd', null, h('strong', null, fiscal.avg_rate ? fmt.pct(fiscal.avg_rate[1], 3) : 'n/a'), fiscal.avg_rate ? h('span', { class: 'muted' }, ` in ${fmt.my(fiscal.avg_rate[0])}`) : null),
            h('dt', null, 'Debt as a share of GDP'), h('dd', null, h('strong', null, sval(ser('GFDEGDQ188S'))), h('span', { class: 'muted' }, ` in ${fmt.q(ser('GFDEGDQ188S')?.date)}`)),
            h('dt', null, 'Federal interest payments'), h('dd', null, h('strong', null, sval(ser('A091RC1Q027SBEA'))), h('span', { class: 'muted' }, ` vs a year earlier, ${fmt.q(ser('A091RC1Q027SBEA')?.date)}`))),
          MT.source('Sources: ', MT.link('Treasury Fiscal Data', 'https://fiscaldata.treasury.gov/'), ', FRED (', MT.link('GFDEGDQ188S', ser('GFDEGDQ188S')?.url), ', ', MT.link('A091RC1Q027SBEA', ser('A091RC1Q027SBEA')?.url), ').'))),
      h('h2', { class: 'section-title' }, 'Every rate we track'),
      MT.card(null, null, seriesTable(['DFEDTARU', 'DFEDTARL', 'EFFR', 'IORB', 'SOFR', 'DGS3MO', 'DGS2', 'DGS5', 'DGS10', 'DGS30', 'T10Y2Y', 'T10Y3M',
        'DFII10', 'THREEFYTP10', 'MORTGAGE30US', 'WALCL', 'WRESBAL', 'RRPONTSYD', 'M2SL'], { caption: 'Rates and Fed measures' })),
      footNote());
  };

  function curveCard() {
    const curves = L().curves || [];
    if (!curves.length) return MT.card('Treasury yield curve', null, h('div', { class: 'empty' }, 'Curve data unavailable.'));
    const cats = Object.keys(curves[0].y);
    const series = curves.map((c, i) => ({ name: `${c.label} (${fmt.md(c.date)})`, short: ['Now', '1m', '1y'][i], rows: cats.filter((k) => c.y[k] != null).map((k) => [k, c.y[k]]), slot: i + 1 }));
    return chartCard('Treasury yield curve', 'Percent, by maturity: now, a month ago and a year ago.',
      MT.chart.line({ series, cats, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Treasury yield curve by maturity' }),
      MT.source('Source: ', MT.link('US Treasury daily par yield curve', 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve'), '.'));
  }

  /* ------------------------------------------------------------ Inflation */
  P.inflation = async function (root) {
    await MT.need('charts_macro');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const cpi = ser('CPILFESL');
    root.append(pageHead('Inflation', 'Headline and core prices, the "sticky" parts that move slowly, and what markets and households expect next.'),
      h('div', { class: 'tiles' },
        ftile('PCEPILFE', 'Core PCE, 12-month'), ftile('PCEPI', 'Headline PCE, 12-month'),
        tile(L().tiles.find((t) => t.key === 'CPILFESL3')),
        ftile('STICKCPIM159SFRBATL', 'Sticky-price CPI, 12-month'), ftile('MEDCPIM094SFRBCLE', 'Median CPI, 12-month'),
        ftile('T5YIFR', '5-year inflation, 5 years ahead'), ftile('MICH', 'Consumers’ 1-year expectation'), mtile('BZ=F', 'Brent crude')),
      cpi && cpi.value == null ? h('div', { class: 'note warn', style: { marginTop: '14px' } },
        'The 12-month CPI rate is not shown for the latest month because the matching month a year earlier was never published (the October 2025 government shutdown). The 3- and 6-month annualized rates do not need that month.') : null,
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('Headline and core inflation', '12-month percent change. The Fed’s goal is 2% on the PCE measure. Gaps are months with no official data.',
          seriesLine([{ id: 'PCEPILFE', name: 'Core PCE', short: 'Core PCE' }, { id: 'PCEPI', name: 'PCE', short: 'PCE' },
            { id: 'CPILFESL', name: 'Core CPI', short: 'Core CPI' }, { id: 'CPIAUCSL', name: 'CPI', short: 'CPI' }],
          { years: yrs, refs: [{ y: 2, label: '2% goal' }], fmt: (v) => fmt.pct(v, 1), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Headline and core inflation' }),
          fredFoot('PCEPILFE', 'PCEPI', 'CPILFESL', 'CPIAUCSL')),
        chartCard('Underlying ("sticky") inflation', '12-month percent change. These measures ignore the most volatile prices.',
          seriesLine([{ id: 'STICKCPIM159SFRBATL', name: 'Sticky-price CPI (Atlanta Fed)', short: 'Sticky' },
            { id: 'CORESTICKM159SFRBATL', name: 'Core sticky CPI', short: 'Core sticky' },
            { id: 'MEDCPIM094SFRBCLE', name: 'Median CPI (Cleveland Fed)', short: 'Median' },
            { id: 'PCETRIM12M159SFRBDAL', name: 'Trimmed-mean PCE (Dallas Fed)', short: 'Trimmed' }],
          { years: yrs, refs: [{ y: 2, label: '2%' }], fmt: (v) => fmt.pct(v, 1), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Underlying inflation' }),
          fredFoot('STICKCPIM159SFRBATL', 'CORESTICKM159SFRBATL', 'MEDCPIM094SFRBCLE', 'PCETRIM12M159SFRBDAL')),
        chartCard('What markets and households expect', 'Percent per year. Breakevens come from Treasury bond prices; the survey is the University of Michigan’s.',
          seriesLine([{ id: 'T5YIE', name: '5-year breakeven', short: '5y' }, { id: 'T10YIE', name: '10-year breakeven', short: '10y' },
            { id: 'T5YIFR', name: '5 years ahead, 5-year', short: '5y5y' }, { id: 'MICH', name: 'Consumers, next 12 months', short: 'Survey' }],
          { years: yrs, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Inflation expectations' }),
          fredFoot('T5YIE', 'T10YIE', 'T5YIFR', 'MICH')),
        h('div', { class: 'grid' },
          chartCard('Brent crude oil', 'Dollars per barrel (EIA spot price).', seriesLine([{ id: 'DCOILBRENTEU', name: 'Brent' }],
            { years: yrs, fmt: (v) => '$' + fmt.n(v, 2), axisFmt: (v, dp) => '$' + fmt.n(v, dp), height: 170, label: 'Brent crude oil price' }), fredFoot('DCOILBRENTEU')),
          chartCard('Trade-weighted dollar', 'Index (Fed broad dollar index).', seriesLine([{ id: 'DTWEXBGS', name: 'Dollar index' }],
            { years: yrs, fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), height: 170, label: 'Trade-weighted dollar index' }), fredFoot('DTWEXBGS')))),
      h('h2', { class: 'section-title' }, 'Every inflation measure we track'),
      MT.card(null, 'The 12-month rate, plus how fast prices rose over the last 3 and 6 months at an annual pace.',
        seriesTable(['PCEPILFE', 'PCEPI', 'CPILFESL', 'CPIAUCSL', 'STICKCPIM159SFRBATL', 'CORESTICKM159SFRBATL', 'MEDCPIM094SFRBCLE', 'TRMMEANCPIM094SFRBCLE',
          'PCETRIM12M159SFRBDAL', 'CES0500000003', 'T5YIE', 'T10YIE', 'T5YIFR', 'EXPINF1YR', 'MICH'], { inflation: true, caption: 'Inflation measures' })),
      footNote());
  };

  /* ------------------------------------------------------------ Jobs & growth */
  P.jobs = async function (root) {
    await MT.need('charts_macro');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const pay = ((MT.state.charts_macro.fred || {}).PAYEMS || []).slice(-36);
    root.append(pageHead('Jobs and growth', 'Hiring, layoffs, unemployment and the pace of the economy.'),
      h('div', { class: 'tiles' }, ftile('PAYEMS', 'Payrolls, last month'), ftile('UNRATE', 'Unemployment rate'), ftile('U6RATE', 'Broad unemployment (U-6)'),
        ftile('ICSA', 'Initial jobless claims'), ftile('CCSA', 'Continuing claims'), ftile('JTSJOL', 'Job openings'),
        ftile('SAHMREALTIME', 'Sahm recession indicator'), ftile('GDPNOW', 'GDPNow estimate')),
      h('div', { style: { height: '14px' } }),
      MT.card('Monthly change in payrolls', 'Thousands of jobs, last 36 months, as revised.',
        MT.chart.columns({ rows: pay, fmt: (v) => fmt.s(v, 0) + 'k', name: 'Jobs added', label: 'Monthly change in nonfarm payrolls' }), fredFoot('PAYEMS')),
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('Unemployment', 'Percent of the labor force. U-6 adds part-timers who want more work and people who stopped looking.',
          seriesLine([{ id: 'UNRATE', name: 'Unemployment rate', short: 'U-3' }, { id: 'U6RATE', name: 'Broad unemployment (U-6)', short: 'U-6' }],
            { years: yrs, fmt: (v) => fmt.pct(v, 1), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Unemployment rates' }), fredFoot('UNRATE', 'U6RATE')),
        chartCard('Who is working', 'Percent. Participation counts everyone 16 and over; prime-age covers ages 25 to 54.',
          seriesLine([{ id: 'CIVPART', name: 'Labor force participation', short: 'Participation' }, { id: 'LNS12300060', name: 'Prime-age employment rate', short: 'Prime-age' }],
            { years: yrs, fmt: (v) => fmt.pct(v, 1), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Participation and prime-age employment' }), fredFoot('CIVPART', 'LNS12300060')),
        chartCard('Initial jobless claims', 'Thousands per week, seasonally adjusted.', seriesLine([{ id: 'ICSA', name: 'Initial claims' }],
          { years: yrs, fmt: (v) => fmt.n(v, 0) + 'k', axisFmt: (v, dp) => fmt.n(v, dp) + 'k', height: 190, label: 'Initial jobless claims' }), fredFoot('ICSA')),
        chartCard('Continuing claims', 'Millions of people receiving benefits.', seriesLine([{ id: 'CCSA', name: 'Continuing claims' }],
          { years: yrs, fmt: (v) => fmt.n(v, 2) + 'M', axisFmt: (v, dp) => fmt.n(v, dp) + 'M', height: 190, label: 'Continuing jobless claims' }), fredFoot('CCSA')),
        chartCard('Economic growth', 'Real GDP, percent change at an annual rate; GDPNow is the Atlanta Fed’s running estimate for the current quarter.',
          seriesLine([{ id: 'A191RL1Q225SBEA', name: 'Real GDP growth', short: 'GDP' }, { id: 'GDPNOW', name: 'GDPNow', short: 'Now' }],
            { years: yrs, zero: true, fmt: (v) => fmt.pct(v, 1), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Real GDP growth and GDPNow' }), fredFoot('A191RL1Q225SBEA', 'GDPNOW')),
        chartCard('Consumer sentiment', 'University of Michigan index (1966 = 100).', seriesLine([{ id: 'UMCSENT', name: 'Sentiment' }],
          { years: yrs, fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), label: 'Consumer sentiment' }), fredFoot('UMCSENT'))),
      h('h2', { class: 'section-title' }, 'Every jobs and growth measure we track'),
      MT.card(null, null, seriesTable(['PAYEMS', 'UNRATE', 'U6RATE', 'CIVPART', 'LNS12300060', 'ICSA', 'CCSA', 'JTSJOL', 'CES0500000003', 'SAHMREALTIME',
        'A191RL1Q225SBEA', 'GDPNOW', 'INDPRO', 'RSAFS', 'UMCSENT'], { caption: 'Jobs and growth measures' })),
      footNote());
  };

  /* ------------------------------------------------------------ Credit & banks */
  P.credit = async function (root) {
    await MT.need('charts_macro', 'charts_markets');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const d = L();
    const thisYear = d.failures.filter((f) => f.closed.slice(0, 4) === d.meta.today_et.slice(0, 4));
    const pc = d.baskets.privcredit || {};
    const kre = mk('KRE');
    root.append(pageHead('Credit and banks', 'What lenders charge risky borrowers, how many loans are going bad, bank failures, and private credit.'),
      h('div', { class: 'tiles' }, ftile('BAMLH0A0HYM2', 'High-yield bond spread'), ftile('BAMLH0A3HYC', 'CCC bond spread'), ftile('BAMLC0A0CM', 'Investment-grade spread'),
        ftile('DRCCLACBS', 'Credit-card delinquency'), ftile('DRCRELEXFACBS', 'Commercial real estate delinquency'),
        tile(d.tiles.find((t) => t.key === 'failures')),
        kre ? stile('Regional bank stocks (KRE)', fmt.spct(kre.off_peak, 0), `from ${fmt.mdy(kre.peak_date)} peak · ${fmt.spct(kre.day, 1)} today`, 'Yahoo Finance') : null,
        stile('Private-credit stocks', fmt.spct(pc.dd, 0), `basket of 10 managers and lenders, from ${fmt.mdy(pc.peak)} peak`, 'Yahoo Finance')),
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('Corporate bond spreads', 'Percentage points of extra yield over Treasuries (ICE BofA indexes). Wider means lenders see more risk.',
          seriesLine([{ id: 'BAMLH0A3HYC', name: 'CCC and lower', short: 'CCC' }, { id: 'BAMLH0A0HYM2', name: 'High yield', short: 'HY' }, { id: 'BAMLC0A0CM', name: 'Investment grade', short: 'IG' }],
            { years: yrs, zero: true, fmt: (v) => fmt.n(v, 2) + ' pt', axisFmt: (v, dp) => fmt.n(v, dp), label: 'Corporate bond spreads' }), fredFoot('BAMLH0A3HYC', 'BAMLH0A0HYM2', 'BAMLC0A0CM')),
        chartCard('Loans going bad at US banks', 'Delinquency rate, percent of loans, quarterly.',
          seriesLine([{ id: 'DRCCLACBS', name: 'Credit cards', short: 'Cards' }, { id: 'DRCRELEXFACBS', name: 'Commercial real estate', short: 'CRE' },
            { id: 'DRBLACBS', name: 'Business loans', short: 'Business' }, { id: 'DRSFRMACBS', name: 'Home mortgages', short: 'Mortgage' }],
          { years: Math.max(yrs, 5), zero: true, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Delinquency rates' }), fredFoot('DRCCLACBS', 'DRCRELEXFACBS', 'DRBLACBS', 'DRSFRMACBS')),
        chartCard('Financial stress indexes', 'Zero means normal conditions; above zero means tighter or more stressed markets.',
          seriesLine([{ id: 'STLFSI4', name: 'St. Louis Fed stress index', short: 'St. Louis' }, { id: 'NFCI', name: 'Chicago Fed conditions index', short: 'Chicago' }],
            { years: yrs, zero: true, fmt: (v) => fmt.n(v, 2), axisFmt: (v, dp) => fmt.n(v, dp), label: 'Financial stress indexes' }), fredFoot('STLFSI4', 'NFCI')),
        chartCard('Bank and private-credit stocks', 'Indexed to 100 at the start of the window. Private credit is an equal-weight basket of 10 lenders and managers.',
          MT.chart.line({ series: rebase([{ name: 'Regional banks (KRE)', short: 'KRE', rows: mktRows('KRE') }, { name: 'Private credit basket', short: 'Priv. credit', rows: (MT.state.charts_markets.baskets || {}).privcredit || [] },
            { name: 'S&P 500', short: 'S&P', rows: mktRows('^GSPC') }], Math.min(yrs, 3)).map((x, i) => ({ ...x, slot: i + 1 })),
          fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), refs: [{ y: 100, label: 'Start' }], label: 'Bank and private credit stocks indexed' }), yahooFoot())),
      h('h2', { class: 'section-title' }, 'Bank failures'),
      MT.card(`${thisYear.length} US bank failure${thisYear.length === 1 ? '' : 's'} in ${d.meta.today_et.slice(0, 4)}`,
        'From the FDIC failed-bank list. Size and estimated cost to the deposit insurance fund appear once the FDIC publishes them, usually weeks later.',
        MT.table([
          { label: 'Bank', render: (f) => h('div', { class: 'name' }, f.bank, h('small', null, `${f.city}, ${f.state}`)) },
          { label: 'Closed', render: (f) => fmt.mdy(f.closed), sort: (f) => f.closed },
          { label: 'Total assets', render: (f) => f.assets_k != null ? fmt.big(f.assets_k * 1000) : 'pending', sort: (f) => f.assets_k },
          { label: 'Deposits', render: (f) => f.deposits_k != null ? fmt.big(f.deposits_k * 1000) : 'pending', hideSm: true },
          { label: 'Est. cost to FDIC', render: (f) => f.cost_k != null ? fmt.big(f.cost_k * 1000) : 'pending', sort: (f) => f.cost_k },
          { label: 'Acquired by', render: (f) => f.acquirer, cls: 'l wrap', hideSm: true },
        ], d.failures, { caption: 'US bank failures, last three years' }),
        MT.source('Source: ', MT.link('FDIC failed bank list', 'https://www.fdic.gov/bank-failures/failed-bank-list'), ' and ', MT.link('BankFind', 'https://banks.data.fdic.gov/'), '.')),
      h('h2', { class: 'section-title' }, 'Bank, credit and private-credit markets'),
      MT.card(null, null, marketTable(['KRE', 'KBE', 'XLF', 'HYG', 'JNK', 'BKLN', 'LQD', 'BIZD', 'ARCC', 'OBDC', 'BXSL', 'FSK', 'APO', 'ARES', 'BX', 'KKR', 'OWL'])),
      h('h2', { class: 'section-title' }, 'Every credit measure we track'),
      MT.card(null, null, seriesTable(['BAMLH0A0HYM2', 'BAMLC0A0CM', 'BAMLH0A3HYC', 'DRCCLACBS', 'DRSFRMACBS', 'DRCRELEXFACBS', 'DRBLACBS', 'DRTSCILM', 'TDSP',
        'STLFSI4', 'NFCI', 'DPSACBW027SBOG'], { caption: 'Credit measures' })),
      footNote());
  };

  /* ------------------------------------------------------------ AI ecosystem */
  const AI_WIDE = ['NVDA', 'MSFT', 'GOOGL', 'AMZN', 'META', 'ORCL', 'AVGO', 'AMD', 'TSM', 'ASML', 'ARM', 'SMCI', 'CRWV', 'NBIS', 'PLTR', 'VRT', 'CEG', 'ANT', 'SPCX', '9984.T'];
  P.ai = async function (root) {
    await MT.need('charts_markets');
    const re = () => MT.app.rerender();
    const yrs = getRange('mkt', 3);
    const d = L();
    const ai = d.baskets.ai || {};
    const names = AI_WIDE.map(mk).filter(Boolean);
    const off30 = names.filter((m) => (m.off_peak ?? 0) <= -30).length;
    root.append(pageHead('AI ecosystem', 'Chipmakers, cloud giants, AI-cloud lenders and new listings, measured the same way, Anthropic (ANT) included.'),
      h('div', { class: 'tiles' },
        stile('AI leaders basket', fmt.spct(ai.dd, 0), `from its ${fmt.mdy(ai.peak)} peak (10 largest AI names, equal weight)`, 'Yahoo Finance'),
        stile('AI names 30%+ below their peak', `${off30} of ${names.length}`, 'peak = highest close in the last 3 years', 'Yahoo Finance'),
        mtile('NVDA'), mtile('CRWV'), mtile('ORCL'), mtile('ANT')),
      h('div', { style: { height: '14px' } }),
      rangeRow('mkt', [['6M', 0.5], ['1Y', 1], ['3Y', 3]], 3, re),
      h('div', { class: 'grid cols-2' },
        chartCard('AI leaders vs the S&P 500', 'Indexed to 100 at the start of the window. The basket holds Nvidia, Microsoft, Alphabet, Amazon, Meta, Oracle, Broadcom, AMD, TSMC and ASML in equal weights.',
          MT.chart.line({ series: rebase([{ name: 'AI leaders basket', short: 'AI', rows: (MT.state.charts_markets.baskets || {}).ai || [] },
            { name: 'S&P 500', short: 'S&P', rows: mktRows('^GSPC') }, { name: 'Nasdaq Composite', short: 'Nasdaq', rows: mktRows('^IXIC') }], yrs).map((x, i) => ({ ...x, slot: i + 1 })),
          fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), refs: [{ y: 100, label: 'Start' }], label: 'AI basket vs S&P 500 indexed' }), yahooFoot()),
        filingsCard()),
      h('h2', { class: 'section-title' }, 'Every AI name we track'),
      MT.card(null, 'Click a column to sort. "From 3-yr peak" compares today’s price with the highest close in the last three years (or since listing).', marketTable(AI_WIDE, { caption: 'AI ecosystem stocks' })),
      h('div', { class: 'note', style: { marginTop: '14px' } }, 'Disclosure: this app was built with Claude, an AI model made by Anthropic. Anthropic trades as ANT and is shown with exactly the same calculations as every other company. The app itself uses no AI.'),
      footNote());
  };

  function filingsCard() {
    const f = L().filings || {};
    const manual = (L().calendar || []).filter((e) => /10-Q|10-K|filing/i.test(e.title));
    if (!f.enabled) {
      return MT.card('Filings watch', 'Late 10-Q/10-K notices and red-flag 8-K filings from SEC EDGAR.',
        h('p', { class: 'small' }, 'The automatic SEC check is off. SEC EDGAR asks every automated reader for a contact name or email, and none has been set. The owner can add one in the program’s settings or as a GitHub secret.'),
        manual.length ? h('div', null, h('h3', null, 'Filing dates entered by hand'), h('div', { class: 'list' }, manual.map(eventRow))) : null,
        MT.source(MT.link('Search EDGAR', 'https://www.sec.gov/edgar/search/')));
    }
    return MT.card('Filings watch', `${f.companies} companies checked on SEC EDGAR; ${f.late} with a late-filing notice in the last 120 days.`,
      f.flags.length ? h('div', { class: 'list' }, f.flags.slice(0, 12).map((x) => h('div', null, h('strong', null, `${x.ticker}: ${x.form}`), ` ${x.text}. `,
        h('span', { class: 'muted small' }, fmt.mdy(x.date)), ' ', x.url ? MT.link('filing', x.url) : null))) : h('p', { class: 'small' }, 'No late filings or red-flag 8-Ks found.'),
      MT.source('Source: ', MT.link('SEC EDGAR', 'https://www.sec.gov/edgar/search/'), '.'));
  }

  /* ------------------------------------------------------------ Memory & chips */
  const MEMORY = ['MU', 'SNDK', 'WDC', 'STX', '000660.KS', '005930.KS', '285A.T'];
  P.memory = async function (root) {
    await MT.need('charts_markets');
    const re = () => MT.app.rerender();
    const yrs = getRange('mkt', 3);
    const d = L();
    const mem = d.baskets.memory || {};
    const rows = MEMORY.map(mk).filter(Boolean);
    const since = (m) => m.y2 != null ? m.y2 : (m.base ? (m.price / m.base - 1) * 100 : null);
    // each column has its own scale so gains and falls are both readable; zero is marked in every bar
    const span = (f) => [Math.min(0, ...rows.map((m) => f(m) ?? 0)), Math.max(0, ...rows.map((m) => f(m) ?? 0))];
    const s1 = span((m) => m.y1), s2 = span(since), sT = span((m) => m.to_peak), sL = span((m) => m.up_from_low);
    root.append(pageHead('Memory and chips', 'How far memory makers have run over one and two years, and how far they have fallen from their peaks.'),
      h('div', { class: 'tiles' },
        stile('Memory basket', fmt.spct(mem.dd, 0), `from its ${fmt.mdy(mem.peak)} peak (7 makers, equal weight)`, 'Yahoo Finance'),
        mtile('MU'), mtile('000660.KS', 'SK Hynix'), mtile('005930.KS', 'Samsung Electronics'), mtile('SNDK'), mtile('^SOX', 'Chip index (SOX)')),
      h('div', { style: { height: '14px' } }),
      MT.card('Up big, then breaking', 'Percent change over 1 and 2 years (or since listing), the fall from each stock’s 3-year peak, the gain it needs to get back there, and its bounce off the lowest close since the peak. Prices in local currency.',
        MT.table([
          { label: 'Company', render: (m) => h('div', { class: 'name' }, m.name, h('small', null, `${m.sym} · ${fmt.price(m.price, m.currency)}`)) },
          { label: '1 year', render: (m) => MT.hbar(m.y1, s1[0], s1[1]), sort: (m) => m.y1 },
          { label: '2 years*', render: (m) => MT.hbar(since(m), s2[0], s2[1]), sort: since },
          { label: 'From 3-yr peak', render: (m) => h('span', null, MT.hbar(m.off_peak, -100, 0), h('small', { class: 'muted', style: { display: 'block' } }, 'peak ' + fmt.mdy(m.peak_date))), sort: (m) => m.off_peak },
          { label: 'To regain peak', render: (m) => atPeak(m) ? 'At peak' : MT.hbar(m.to_peak, 0, sT[1], 'neu'), sort: (m) => m.to_peak },
          { label: 'Up from low', render: (m) => atPeak(m) ? '–' : h('span', null, MT.hbar(m.up_from_low, 0, sL[1]), h('small', { class: 'muted', style: { display: 'block' } }, 'low ' + fmt.mdy(m.low_date))), sort: (m) => m.up_from_low },
        ], rows, { caption: 'Memory stocks: gains and drawdowns' }),
        MT.source('* Since listing for companies listed less than two years ago (SanDisk Feb 2025, Kioxia Dec 2024). Source: Yahoo Finance daily closes.')),
      h('div', { style: { height: '14px' } }),
      rangeRow('mkt', [['6M', 0.5], ['1Y', 1], ['3Y', 3]], 3, re),
      chartCard('Memory makers vs chip stocks and AI leaders', 'Indexed to 100 at the start of the window.',
        MT.chart.line({ series: rebase([{ name: 'Memory basket', short: 'Memory', rows: (MT.state.charts_markets.baskets || {}).memory || [] },
          { name: 'Chip index (SOX)', short: 'SOX', rows: mktRows('^SOX') }, { name: 'AI leaders basket', short: 'AI', rows: (MT.state.charts_markets.baskets || {}).ai || [] }], yrs)
          .map((x, i) => ({ ...x, slot: i + 1 })), fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), refs: [{ y: 100, label: 'Start' }], label: 'Memory basket vs SOX indexed' }), yahooFoot()),
      h('h2', { class: 'section-title' }, 'Memory and chip stocks'),
      MT.card(null, null, marketTable([...MEMORY, '^SOX', 'SMH', 'NVDA', 'AMD', 'TSM', 'AVGO', 'ASML'], { caption: 'Memory and chip stocks' })),
      footNote());
  };

  /* ------------------------------------------------------------ Sentiment & positioning */
  P.sentiment = async function (root) {
    await MT.need('charts_macro', 'charts_markets');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const d = L();
    const v = d.vol || {};
    const cb = MT.state.charts_macro.cboe || {};
    const cftc = MT.state.charts_macro.cftc || {};
    const spx = d.cftc.find((c) => c.code === '13874A');
    root.append(pageHead('Sentiment and positioning', 'Measured fear and hedging, how many stocks are in uptrends, headline tone, and how big traders are positioned.'),
      h('div', { class: 'tiles' },
        v.VIX ? stile('VIX (expected S&P swings)', fmt.n(v.VIX.value, 2), `${fmt.ord(v.VIX.pct10)} percentile of 10 years · ${fmt.s(v.VIX.chg, 2)} on the day`, 'Cboe') : null,
        v.ratio ? stile('VIX / 3-month VIX', fmt.n(v.ratio.value, 2), v.ratio.value >= 1 ? 'Above 1: near-term fear exceeds longer-term (stress sign)' : 'Below 1: the normal shape', 'Cboe') : null,
        v.VVIX ? stile('VVIX (volatility of the VIX)', fmt.n(v.VVIX.value, 1), `${fmt.ord(v.VVIX.pct10)} percentile of 10 years`, 'Cboe') : null,
        v.SKEW ? stile('SKEW (crash hedging)', fmt.n(v.SKEW.value, 1), `${fmt.ord(v.SKEW.pct10)} percentile of 10 years`, 'Cboe') : null,
        stile('Markets above their 200-day average', fmt.pct(d.breadth200, 0), 'share of the stocks and funds this app tracks', 'Yahoo Finance'),
        tile(d.tiles.find((t) => t.key === 'tone'), 'news')),
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('VIX and 3-month VIX', 'Index points. When the 30-day VIX rises above the 3-month version, traders are paying up for near-term protection.',
          MT.chart.line({ series: [{ name: 'VIX (30-day)', short: 'VIX', rows: lastYears(cb.VIX, yrs) }, { name: 'VIX3M (3-month)', short: 'VIX3M', rows: lastYears(cb.VIX3M, yrs) }],
            fmt: (x) => fmt.n(x, 2), axisFmt: (x, dp) => fmt.n(x, dp), label: 'VIX and VIX3M' }),
          MT.source('Source: ', MT.link('Cboe historical index data', 'https://www.cboe.com/tradable_products/vix/vix_historical_data/'), '.')),
        chartCard('Headline tone by day', 'Net share of headlines leaning positive minus negative, by finance word lists (not AI).',
          MT.chart.columns({ rows: (d.tone.days || []).map((x) => [x.date, x.net]), fmt: (x) => fmt.s(x, 0), name: 'Net tone', label: 'Headline tone by day', height: 190 }),
          MT.source(`${(d.tone.days || []).reduce((a, x) => a + x.headlines, 0).toLocaleString()} headlines over 8 days. Method on the Sources page.`)),
        spx ? chartCard('Who is long S&P 500 futures', 'Net position as a percent of open interest (CFTC Traders in Financial Futures). Leveraged funds are mostly hedge funds.',
          MT.chart.line({ series: [{ name: 'Asset managers', short: 'Managers', rows: lastYears(cftc['13874A']?.am, yrs) }, { name: 'Leveraged funds', short: 'Lev. funds', rows: lastYears(cftc['13874A']?.lev, yrs) }],
            zero: true, fmt: (x) => fmt.s(x, 1) + '%', axisFmt: (x, dp) => fmt.n(x, dp) + '%', label: 'CFTC positioning in S&P 500 e-mini futures' }),
          MT.source('Source: ', MT.link('CFTC Commitments of Traders', 'https://www.cftc.gov/MarketReports/CommitmentsofTraders/index.htm'), `, as of ${fmt.mdy(spx.date)}.`)) : null,
        MT.card('Futures positioning', 'Net long (+) or short (−) as a percent of open interest, with its rank over 3 years.',
          MT.table([
            { label: 'Contract', render: (c) => h('div', { class: 'name' }, c.name, h('small', null, 'as of ' + fmt.md(c.date))) },
            { label: 'Asset managers', render: (c) => fmt.s(c.am_net, 1) + '%', sort: (c) => c.am_net },
            { label: 'Rank (3 yr)', render: (c) => MT.pctBar(c.am_pct), sort: (c) => c.am_pct },
            { label: 'Leveraged funds', render: (c) => fmt.s(c.lev_net, 1) + '%', sort: (c) => c.lev_net },
            { label: 'Rank (3 yr) ', render: (c) => MT.pctBar(c.lev_pct), sort: (c) => c.lev_pct },
          ], d.cftc, { caption: 'CFTC futures positioning' }))),
      h('h2', { class: 'section-title' }, 'Sectors and world markets'),
      MT.card(null, 'Sorted by one-month change.', marketTable(['^GSPC', '^IXIC', '^DJI', '^RUT', 'XLK', 'XLC', 'XLY', 'XLF', 'XLI', 'XLV', 'XLP', 'XLE', 'XLU', 'XLB', 'XLRE', 'IWM',
        '^KS11', '^N225', '^HSI', '^STOXX50E', '^FTSE', 'GC=F', 'BTC-USD', 'ETH-USD', 'TLT'], { sortIdx: 3 })),
      footNote());
  };

  /* ------------------------------------------------------------ 100-year lens */
  P.lens = async function (root) {
    await MT.need('charts_macro');
    const d = L();
    const eg = d.equity_gdp;
    root.append(pageHead('The 100-year lens', 'The late 1920s next to today: what rhymes, what does not, and what has changed since. Live rows update with the data.'),
      MT.card('1929 then, today now', null,
        MT.table([
          { label: 'Theme', render: (r) => r.theme },
          { label: 'Late 1920s', render: (r) => r.then, cls: 'l wrap' },
          { label: 'Today', render: (r) => h('span', null, r.now, r.live ? h('span', { class: 'live', title: 'Updates with the data' }, 'live') : null), cls: 'l wrap' },
        ], d.lens, { cls: 'lens', caption: '1920s compared with today' })),
      h('div', { style: { height: '14px' } }),
      eg ? chartCard('US stock-market value as a share of GDP', `Market value of US nonfinancial corporate equities divided by GDP, percent, quarterly since 1951. Latest ${fmt.n(eg.value, 0)}% (${fmt.q(eg.date)}).`,
        MT.chart.line({ series: [{ name: 'Equities / GDP', rows: MT.state.charts_macro.equity_gdp || [] }], fmt: (v) => fmt.n(v, 0) + '%', axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Corporate equities as a share of GDP' }),
        MT.source('Source: Federal Reserve Z.1 Financial Accounts via FRED (', MT.link('NCBEILQ027S', 'https://fred.stlouisfed.org/series/NCBEILQ027S'), ', ',
          MT.link('GDP', 'https://fred.stlouisfed.org/series/GDP'), '). This ratio has no 1929 equivalent; the series starts in 1951.')) : null,
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } },
        MT.card('What is different now', null, h('ul', { class: 'steps' },
          h('li', null, 'Deposit insurance (FDIC, 1933): bank runs on small savers are rare; 2026 failures paid depositors in full.'),
          h('li', null, 'A Fed that lends in a crisis, and no gold standard tying its hands.'),
          h('li', null, 'Disclosure rules and the SEC (1934), plus exchange circuit breakers.'),
          h('li', null, 'Margin of 50% (Regulation T) versus as little as 10% in 1929.'),
          h('li', null, 'Today’s largest companies earn real profits; many 1920s trusts did not.'))),
        MT.card('What rhymes', null, h('ul', { class: 'steps' },
          h('li', null, 'Valuations near historic extremes, concentrated in a new technology.'),
          h('li', null, 'Leverage stacked inside structures (then investment trusts; now private credit, special-purpose vehicles and vendor financing).'),
          h('li', null, 'A flood of new shares from record listings.'),
          h('li', null, 'A central bank raising rates into a peak, and high tariffs.'),
          h('li', null, 'Valuations can stay extreme for years: 1996 to 2000 is the reminder.')))),
      footNote());
  };

  /* ------------------------------------------------------------ News */
  const TOPICS = ['Fed', 'Inflation', 'Jobs', 'Rates', 'Credit', 'Banks', 'AI', 'Memory and chips', 'Energy', 'Geopolitics', 'IPOs and supply', 'Earnings', 'Housing', 'Crypto'];
  P.news = async function (root) {
    await MT.need('news');
    const N = MT.state.news;
    const st = MT.state.newsUi || (MT.state.newsUi = { topic: null, q: '', sort: 'covered', shown: 40 });
    const list = h('div', { class: 'list' });
    const count = h('p', { class: 'small muted' });
    function draw() {
      MT.clear(list);
      const q = st.q.trim().toLowerCase();
      let cl = N.clusters.filter((c) => (!st.topic || c.topics.includes(st.topic)) &&
        (!q || c.title.toLowerCase().includes(q) || c.outlets.some((o) => o.toLowerCase().includes(q)) || c.items.some((it) => it.title.toLowerCase().includes(q))));
      if (st.sort === 'latest') cl = cl.slice().sort((a, b) => b.last.localeCompare(a.last));
      count.textContent = `${cl.length} stor${cl.length === 1 ? 'y' : 'ies'}${st.topic ? ' about ' + st.topic : ''}${q ? ` matching “${st.q}”` : ''}.`;
      cl.slice(0, st.shown).forEach((c) => list.append(storyRow(c, true)));
      if (cl.length > st.shown) list.append(h('div', null, h('button', { class: 'btn', type: 'button', onclick: () => { st.shown += 40; draw(); } }, `Show more (${cl.length - st.shown} left)`)));
      if (!cl.length) list.append(h('div', { class: 'empty' }, 'No stories match.'));
    }
    const chips = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter stories by topic' },
      [null, ...TOPICS].map((t) => {
        const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.topic === t) }, t || 'All topics');
        b.addEventListener('click', () => { st.topic = t; st.shown = 40; chips.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
        return b;
      }));
    const search = h('input', { class: 'search', type: 'search', placeholder: 'Search headlines or outlets', 'aria-label': 'Search headlines or outlets', value: st.q });
    search.addEventListener('input', () => { st.q = search.value; st.shown = 40; draw(); });
    const sortSeg = h('div', { class: 'seg' }, [['Most covered', 'covered'], ['Latest', 'latest']].map(([l, v]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(st.sort === v) }, l);
      b.addEventListener('click', () => { st.sort = v; sortSeg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
      return b;
    }));
    const tn = N.tone.now;
    root.append(pageHead('News from many outlets', `The same story from different outlets is grouped together, so you can see how widely it is covered and how each outlet framed it. ${N.outlets.length} outlets, ${N.headlines_48h.toLocaleString()} headlines in the last 48 hours.`),
      h('div', { class: 'tiles', style: { marginBottom: '14px' } },
        stile('Headline tone, 24 hours', fmt.s(tn.net, 0), `${fmt.n(tn.neg_share, 0)}% lean negative, ${fmt.n(tn.pos_share, 0)}% positive, of ${tn.headlines.toLocaleString()}`, 'Finance word lists'),
        stile('Outlets heard from', String(N.outlets.length), 'wires, financial press, official sources, specialists, international', 'RSS and Google News')),
      h('div', { class: 'filters' }, search, sortSeg), chips, count,
      MT.card(null, null, list),
      h('p', { class: 'foot-note' }, 'Headlines link to the outlet (Google News links pass through Google first). The app stores only headlines, links and times, never article text. ',
        'Grouping and tone use fixed word rules described on the Sources page; they can misjudge sarcasm, quotes and unusual wording.'));
    draw();
  };

  /* ------------------------------------------------------------ Calendar */
  P.calendar = async function (root) {
    const ev = L().calendar || [];
    const st = MT.state.calUi || (MT.state.calUi = { major: false });
    const now = Date.now();
    const box = h('div');
    function draw() {
      MT.clear(box);
      const list = ev.filter((e) => !st.major || e.importance >= 3);
      const isPast = (e) => (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) < now;
      const fut = list.filter((e) => !isPast(e)), past = list.filter(isPast).reverse();
      const groups = h('div', { class: 'list' });
      let lastDay = null;
      const today = fmt.etDate();
      const tomorrow = fmt.etDate(new Date(Date.now() + 86400000).toISOString());
      for (const e of fut) {
        if (e.date !== lastDay) {
          lastDay = e.date;
          groups.append(h('div', { class: 'daygroup' }, e.date === today ? 'Today' : e.date === tomorrow ? 'Tomorrow' : `${fmt.wd(e.date)}, ${fmt.mdy(e.date)}`));
        }
        groups.append(eventRow(e));
      }
      box.append(MT.card('Coming up', `${fut.length} events in the next four months.`, fut.length ? groups : h('div', { class: 'empty' }, 'Nothing scheduled.')),
        h('div', { style: { height: '14px' } }),
        MT.card('Recently released', 'The last ten days.', past.length ? h('div', { class: 'list' }, past.map(eventRow)) : h('div', { class: 'empty' }, 'Nothing in the last ten days.')));
    }
    const seg = h('div', { class: 'seg' }, [['All releases', false], ['Major only', true]].map(([l, v]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(st.major === v) }, l);
      b.addEventListener('click', () => { st.major = v; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
      return b;
    }));
    root.append(pageHead('Calendar', 'Fed decisions, official data releases and company events. Times are US Eastern; your local time is shown when it differs.'),
      h('div', { class: 'filters' }, seg), box,
      h('p', { class: 'foot-note' }, `Sources: Federal Reserve FOMC calendar, BEA release calendar, BLS release schedules (checked by hand ${'on ' + (ev.find((e) => e.source === 'BLS')?.note || '').replace('Schedule checked ', '')}; BLS blocks automated readers), Labor Department claims schedule rule, and company events entered by hand.`));
    draw();
  };

  /* ------------------------------------------------------------ Weekly reports */
  P.reports = async function (root) {
    root.append(pageHead('Weekly reports', 'A "Week in Review" built every Saturday morning from the same data and rules. No AI writes it.'));
    // The phone app finds reports next to itself; the Windows program reads them from the published site.
    let idx = null;
    let base = new URL('reports/', location.href).href;
    try { idx = await MT.load('index', { base: 'reports/' }); } catch (e) {
      base = (L().meta.pages_url || '') + 'reports/';
      try { idx = await MT.load('index', { base }); } catch (e2) { idx = null; }
    }
    const at = (f) => new URL(f, base).href;
    const items = (idx && idx.reports) || [];
    root.append(MT.card('Archive', items.length ? `${items.length} weekly report${items.length > 1 ? 's' : ''}.` : null,
      items.length ? h('div', { class: 'list' }, items.map((r) => h('div', null, h('strong', null, r.title), h('div', { class: 'small' },
        MT.link('Read online', at(r.html)), r.pdf ? [' · ', MT.link('Download PDF', at(r.pdf))] : null, h('span', { class: 'muted' }, ` · built ${fmt.mdy(r.built)}`)))))
        : h('div', { class: 'empty' }, 'The first weekly report is published on the first Saturday after the app goes live, at about 9:00 a.m. Eastern.')));
  };

  /* ------------------------------------------------------------ Sources & method */
  // Names the news feeds that did not answer, e.g. "Bloomberg (2), Business Insider".
  function lateFeeds(feeds) {
    const late = Object.values(feeds || {}).filter((f) => f.stale);
    if (!late.length) return '';
    const by = {};
    late.forEach((f) => { const o = f.outlet || 'a feed'; by[o] = (by[o] || 0) + 1; });
    const names = Object.entries(by).map(([o, n]) => (n > 1 ? `${o} (${n})` : o)).join(', ');
    return late.length === 1 ? `1 feed did not answer and shows its last copy: ${names}.` : `${late.length} feeds did not answer and show their last copy: ${names}.`;
  }

  P.sources = async function (root) {
    const d = L();
    const hl = d.health;
    const okChecks = hl.checks.filter((c) => c.ok).length;
    root.append(pageHead('Sources and method', 'Where every number comes from, whether each source answered on the last run, and the rules behind every score.'),
      h('div', { class: 'tiles' },
        stile('Sources answering', `${hl.ok} of ${hl.ok + hl.failed}`, hl.failed ? 'Failed sources keep their last good copy, marked late' : hl.partial ? 'Some parts of a source did not answer; they keep their last good copy' : 'All sources answered on the last run', 'Health check'),
        stile('Cross-checks passing', `${okChecks} of ${hl.checks.length}`, 'The same number from two sources must agree', 'Health check'),
        stile('Last build', fmt.et(d.meta.built), `${fmt.mdy(d.meta.today_et)} · took ${d.meta.seconds} s`, 'Engine v' + d.meta.version)),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } },
        MT.card('Data sources', 'Status on the last run. "Cached" means the copy was fresh enough not to ask again.',
          MT.table([
            { label: 'Source', render: (s) => h('div', { class: 'name' }, s.source, h('small', null, s.parts > 1 ? `${s.parts - s.failed_parts} of ${s.parts} parts OK` : '')) },
            { label: 'Status', render: (s) => h('span', { class: 'nowrap' }, s.partial ? h('span', { class: 'part-mark', 'aria-hidden': 'true' }, '~') : s.ok ? h('span', { class: 'ok-mark', 'aria-hidden': 'true' }, '✓') : h('span', { class: 'bad-mark', 'aria-hidden': 'true' }, '!'), ' ', s.partial ? 'Partly' : s.ok ? 'OK' : 'Failed') },
            { label: 'Fetched', render: (s) => s.fetched ? fmt.ago(s.fetched) : 'never' },
            { label: 'Detail', render: (s) => (s.partial && s.source === 'News feeds' && lateFeeds(hl.feeds)) || s.detail || '', cls: 'l wrap', hideSm: !(hl.failed || hl.partial) },
          ], hl.sources, { caption: 'Source status' })),
        MT.card('Cross-checks', 'Automatic checks that catch a bad feed before it reaches you.',
          h('ul', { class: 'checks' }, hl.checks.map((c) => h('li', null, c.ok ? h('span', { class: 'ok-mark', 'aria-hidden': 'true' }, '✓') : h('span', { class: 'bad-mark', 'aria-hidden': 'true' }, '!'),
            h('div', null, h('strong', null, c.check), h('span', { class: 'sr-only' }, c.ok ? ' passed' : ' failed'), h('div', { class: 'muted tiny' }, c.detail))))))),
      h('h2', { class: 'section-title' }, 'How the numbers are made'),
      h('div', { class: 'grid cols-2' },
        MT.card('Economic data', null, h('ul', { class: 'steps small' },
          h('li', null, 'Official series come from FRED (St. Louis Fed), which republishes BLS, BEA, Federal Reserve and Treasury data. The Fed, New York Fed, Treasury, FDIC, CFTC and Cboe are read directly.'),
          h('li', null, '12-month rates compare a month with the same month a year earlier; if that month was never published, the rate is left blank rather than guessed.'),
          h('li', null, '3- and 6-month annualized rates compound the recent change to a yearly pace.'),
          h('li', null, 'Percentiles rank the latest reading against every reading in the last 10 years (50th = typical, 99th = near the top).'),
          h('li', null, 'A series is marked late when its newest value is older than its normal release cycle allows.'))),
        MT.card('Markets', null, h('ul', { class: 'steps small' },
          h('li', null, 'Daily closes and the latest price come from Yahoo Finance; prices can be delayed by 15 minutes or more.'),
          h('li', null, '"From 3-yr peak" compares the latest price with the highest close in the last three years (or since listing).'),
          h('li', null, 'Baskets are equal-weight averages of each member’s price indexed to 100.'),
          h('li', null, 'Breadth is the share of tracked stocks and funds trading above their 200-day average.'))),
        MT.card('Headwinds scoreboard', null, h('ul', { class: 'steps small' },
          h('li', null, 'Ten pillars; each averages its parts. A part scores 0 to 100 from its 10-year percentile or from fixed bands shown next to it on the Overview page.'),
          h('li', null, 'Levels: Severe 75+, Elevated 60–74, Watch 40–59, Calm under 40.'),
          h('li', null, 'The same rules run on the data as it stood 28 days earlier; a move of 5 points or more is shown as worse or better.'))),
        MT.card('News', null, h('ul', { class: 'steps small' },
          h('li', null, `Headlines from ${Object.keys(hl.feeds || {}).length} feeds: wires, financial press, official sources, specialist and international outlets, plus Google News topic searches.`),
          h('li', null, 'The same story is grouped when headlines share at least three key words including a rare one, and the shared words make up most of the shorter headline.'),
          h('li', null, 'Tone counts finance-specific negative and positive words (in the spirit of the Loughran-McDonald lists). It measures wording, not truth.'),
          h('li', null, 'Only headlines, links and times are stored.')))),
      MT.card('Feeds', null, MT.table([
        { label: 'Feed', render: (r) => r[0] },
        { label: 'Status', render: (r) => r[1].ok ? (r[1].stale ? 'Using last copy' : 'OK') : 'Failed' },
        { label: 'Headlines', render: (r) => String(r[1].items ?? 0), sort: (r) => r[1].items },
      ], Object.entries(hl.feeds || {}), { caption: 'News feeds' })),
      footNote());
  };

  /* ------------------------------------------------------------ About: install, share, download */
  P.about = async function (root) {
    const d = L();
    const pages = d.meta.pages_url;
    const theme = localStorage.getItem('mt-theme') || 'auto';
    const seg = h('div', { class: 'seg' }, [['Device', 'auto'], ['Light', 'light'], ['Dark', 'dark']].map(([l, v]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(theme === v) }, l);
      b.addEventListener('click', () => { MT.app.setTheme(v); seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); });
      return b;
    }));
    const prog = MT.isProgram && window.pywebview;
    root.append(pageHead('Install and share', 'Use Market Truths on your phone, on other computers, or as a file you can send.'),
      h('div', { class: 'grid cols-2' },
        MT.card('On your phone', 'Works on iPhone and Android, and keeps the last data for offline use.',
          h('ol', { class: 'steps' },
            h('li', null, 'Open ', MT.link(pages, pages), ' on the phone.'),
            h('li', null, 'iPhone (Safari): tap Share, then Add to Home Screen.'),
            h('li', null, 'Android (Chrome): tap the ⋮ menu, then Install app or Add to Home screen.')),
          h('div', { style: { display: 'flex', gap: '16px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' } },
            h('img', { class: 'qr', src: 'icons/qr.svg', alt: 'QR code that opens the phone app' }),
            h('p', { class: 'small muted', style: { maxWidth: '260px' } }, 'Point the phone camera at this code to open the app.'))),
        MT.card('On a Windows PC', 'A full program that fetches its own data every hour, even when this website is down.',
          h('p', { class: 'small' }, 'Download the installer (or the portable ZIP) from the releases page, run it and pick Market Truths from the Start menu. Windows may warn that the publisher is unknown because the program is not code-signed: choose More info, then Run anyway.'),
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('a', { class: 'btn primary', href: (d.meta.repo_url || '') + '/releases/latest' }, 'Download for Windows'),
            h('a', { class: 'btn', href: d.meta.repo_url }, 'Source code')),
          prog ? h('div', { style: { marginTop: '12px', display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('button', { class: 'btn', type: 'button', onclick: () => MT.app.programRefresh() }, 'Refresh data now'),
            h('button', { class: 'btn', type: 'button', onclick: () => MT.app.programSettings() }, 'Settings')) : null),
        MT.card('Send a copy', 'A single file with today’s data built in. It opens in any browser, on any device, with no internet needed.',
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('button', { class: 'btn primary', type: 'button', onclick: () => MT.app.snapshot() }, 'Download snapshot'),
            navigator.share && !MT.embedded ? h('button', { class: 'btn', type: 'button', onclick: () => navigator.share({ title: 'Market Truths', url: pages }).catch(() => {}) }, 'Share link') : null,
            h('button', { class: 'btn', type: 'button', onclick: () => navigator.clipboard?.writeText(pages).then(() => MT.toast('Link copied')) }, 'Copy link'))),
        MT.card('Appearance', null, h('div', { class: 'filters' }, h('span', { class: 'small muted' }, 'Theme'), seg)),
        MT.card('Privacy', null, h('p', { class: 'small' }, 'No accounts, no cookies, no tracking and no ads. The phone app downloads only its own data files. The Windows program contacts only the public data sources listed on the Sources page, using a plain program name, and sends nothing about you.')),
        MT.card('About', null, h('dl', { class: 'kv small' },
          h('dt', null, 'Version'), h('dd', null, d.meta.version),
          h('dt', null, 'Data built'), h('dd', null, `${fmt.mdy(d.meta.today_et)}, ${fmt.et(d.meta.built)}`),
          h('dt', null, 'Made with'), h('dd', null, 'Python and plain JavaScript; code written with Claude (Anthropic). The app uses no AI.'),
          h('dt', null, 'Not advice'), h('dd', null, 'For information only. Not investment advice.')))),
      footNote());
  };
})(window.MT);
