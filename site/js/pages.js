/* Market Truths pages. Every sentence is filled in from the numbers by fixed templates (no AI). */
'use strict';

(function (MT) {
  const { h, fmt } = MT;
  const L = () => MT.state.latest;
  const ser = (id) => (L().series || {})[id];
  const mk = (sym) => (L().markets || {})[sym];
  const FED_CAL = 'https://www.federalreserve.gov/newsevents/calendar.htm';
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
      return { name: x.name || s.name, short: x.short, rows: fredRows(id, years).map((r) => [r[0], r[1] * (x.mult || 1)]), slot: x.slot || i + 1 };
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
    cols.push({ label: '10-yr percentile', render: (s) => pyTxt(s) ? h('span', { class: 'nowrap', title: `This source keeps about ${Math.round(s.pct_years)} years of history` },
      MT.pctBar(s.pct10), h('small', { class: 'muted' }, ` ${Math.round(s.pct_years)} yrs`)) : MT.pctBar(s.pct10), sort: (s) => s.pct10 });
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
    if (opts.earn) cols.splice(3, 0, { label: 'Next report', render: (m) => nextReport(m.sym), sort: (m) => earnFor(m.sym)?.next || null, hideSm: true });
    return MT.table(cols, rows, { sortIdx: opts.sortIdx ?? null, caption: opts.caption });
  }

  function tile(t, page) {
    const meta = [t.src ? 'Source: ' + t.src : null, t.period ? t.period + ' data' : t.date ? fmt.md(t.date) : null].filter(Boolean).join(' · ');
    const ext = !page && t.href;  // a tile may link out, e.g. to the Fed's calendar
    const el = h(page || ext ? 'a' : 'div', { class: 'tile', href: page ? '#/' + page : ext ? t.href : null, target: ext ? '_blank' : null, rel: ext ? 'noopener' : null },
      h('div', { class: 'lab' }, t.label), h('div', { class: 'val' }, t.value ?? 'n/a'),
      t.sub ? h('div', { class: 'sub' }, t.sub) : null,
      h('div', { class: 'meta' }, meta, t.stale ? h('span', { class: 'badge' }, 'Late') : null));
    if (page) el.removeAttribute('target');
    return el;
  }
  const TILE_PAGE = { fedrange: 'fed', PCEPILFE: 'inflation', CPILFESL3: 'inflation', PAYEMS: 'jobs', UNRATE: 'jobs', '^TNX': 'yields?t=10Y',
    BAMLH0A0HYM2: 'credit', '^VIX': 'sentiment', '^GSPC': 'indices?i=SPX', '^IXIC': 'indices?i=IXIC', '^DJI': 'indices?i=DJI', '^SOX': 'memory', 'BZ=F': 'inflation',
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
  // some sources keep less than 10 years (FRED holds about three years of the ICE bond spreads): say so
  const pyTxt = (s) => s && s.pct_years && s.pct_years < 9.5 ? ` of ${Math.max(1, Math.round(s.pct_years))} yrs` : '';
  function ftile(id, label, page) {
    const s = ser(id);
    if (!s || s.missing) return null;
    const sub = s.kind === 'change' ? `3-month average ${fmt.s(s.avg3, 0)}k`
      : s.kind === 'index' ? (s.value == null ? s.value_note : `${fmt.my(s.prev_date)}: ${sval(s, s.prev)}`)
        : `${fmt.sunit(s.chg, s.unit, s.dp ?? 2)} vs ${fmt.period(s.prev_date, s.freq)} · ${fmt.ord(s.pct10)} pctile${pyTxt(s)}`;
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
    const ev = (L().calendar || []).filter((e) => e.importance >= 2 && (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) > now).slice(0, n);
    return MT.card('Coming up', 'Notable and major events only. Release times are US Eastern.', h('div', { class: 'list' }, ev.map(eventRow)),
      MT.source(MT.link('Full calendar ›', '#/calendar'), ' · ', MT.link('Earnings ›', '#/earnings')));
  }

  function eventRow(e) {
    const todayEt = fmt.etDate();
    const days = Math.round((MT.day(e.date) - MT.day(todayEt)) / 86400000);
    const past = e.utc ? Date.parse(e.utc) < Date.now() : days < 0;
    const cd = past ? (e.kind === 'earnings' ? 'Passed' : 'Released') : e.utc ? fmt.until(e.utc) : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`;
    const local = e.utc && fmt.local(e.utc) !== fmt.et(e.utc).replace(' ET', '') ? `${fmt.local(e.utc)} your time` : null;
    const imp = ['', 'Minor', 'Notable', 'Major'][e.importance] + ' event';
    return h('div', { class: 'ev' + (past ? ' past' : '') },
      h('div', { class: 'when' }, `${fmt.wd(e.date)} ${fmt.md(e.date)}`, h('small', null, e.time_et && e.utc ? fmt.et(e.utc) : (e.when_text || 'All day'))),
      h('div', { class: 'what' }, e.title, e.est ? h('span', { class: 'badge est', title: e.note || 'Estimated date' }, 'Est.') : null,
        h('span', { class: 'imp', 'data-i': e.importance, title: imp, role: 'img', 'aria-label': imp }, h('i'), h('i'), h('i')),
        h('small', null, [e.source, local, e.est ? e.note : null].filter(Boolean).join(' · '), e.url ? [' · ', MT.link(e.source === 'Federal Reserve' ? 'Fed calendar' : 'details', e.url)] : null)),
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
  const WIN = { 1: '1 month', 3: '3 months', 6: '6 months', 12: '12 months', 36: '3 years' };
  const WIN_SHORT = { 1: '1 mo', 3: '3 mo', 6: '6 mo', 12: '12 mo', 36: '3 yr' };
  const LEAN_TXT = { up: 'Leans up', down: 'Leans down', even: 'Toss-up' };
  const LEAN_ICON = { up: '▲', down: '▼', even: '◆' };
  const oddsOk = (o) => o && o.windows && o.radar && o.available !== false;
  const downOf = (x) => !x ? null : x.p_down != null ? x.p_down : x.p_up != null ? 100 - x.p_up : null;
  const pts = (v) => v == null ? 'n/a' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.n(Math.abs(v), 0)} pts`;

  /** Two bars on a 0-100% scale: after the matches (blue) and in all months since 1928 (gray). */
  function compareBars(mv, av, what) {
    const row = (k, v, cls) => h('div', null, h('span', { class: 'k' }, k),
      h('span', { class: 'bar' }, h('b', { class: cls, style: { width: Math.max(1, Math.min(100, v ?? 0)) + '%' } })), h('span', { class: 'v' }, pc0(v)));
    return h('div', { class: 'cmp', role: 'img', 'aria-label': `${what}: ${pc0(mv)} after the matches, ${pc0(av)} after all months since 1928` },
      row('Matches', mv, 'm'), row('Since 1928', av, 'a'));
  }
  const oddsTile = (label, mv, av, sub) => h('div', { class: 'tile otile' }, h('div', { class: 'lab' }, label), h('div', { class: 'val' }, pc0(mv)),
    compareBars(mv, av, label), sub ? h('div', { class: 'sub' }, sub) : null);

  /**
   * Both sides of the coin in one bar: red is the share of cases that ended lower, blue the share that ended higher.
   * The solid line marks a coin flip (50/50); the dotted line marks where all months since 1928 split.
   */
  function splitRow(label, m, a) {
    const up = m.p_up ?? 0, dn = downOf(m) ?? 0, tot = up + dn || 1;
    const wDn = dn / tot * 100;
    const aUp = a ? a.p_up ?? 0 : null, aDn = a ? downOf(a) ?? 0 : null;
    const aCut = a ? aDn / ((aUp + aDn) || 1) * 100 : null;
    return h('div', { class: 'srow', role: 'img',
      'aria-label': `${label}: lower after ${pc0(dn)} and higher after ${pc0(up)} of ${m.n} past cases` + (a ? `; all months since 1928: ${pc0(aDn)} lower, ${pc0(aUp)} higher` : '') },
    h('div', { class: 'h' }, label),
    h('div', { class: 'vals' },
      h('span', null, h('span', { class: 'ic dn', 'aria-hidden': 'true' }, '▼'), ' ', h('strong', null, pc0(dn)), ' lower'),
      h('span', null, h('strong', null, pc0(up)), ' higher ', h('span', { class: 'ic up', 'aria-hidden': 'true' }, '▲'))),
    h('div', { class: 'strack', 'aria-hidden': 'true' },
      h('div', { class: 'sbar' }, h('b', { class: 'dn', style: { width: wDn + '%' } }), h('b', { class: 'up', style: { width: (100 - wDn) + '%' } })),
      h('i', { class: 'mid' }),
      aCut != null ? h('i', { class: 'all', style: { left: `calc(${aCut}% - 1px)` } }) : null),
    a ? h('div', { class: 'avals' }, `All months since 1928: ${pc0(aDn)} lower, ${pc0(aUp)} higher`) : null);
  }
  function splitKey() {
    return h('div', { class: 'skey', 'aria-hidden': 'true' },
      h('span', null, h('i', { class: 'sw dn' }), 'Ended lower'), h('span', null, h('i', { class: 'sw up' }), 'Ended higher'),
      h('span', null, h('i', { class: 'ln' }), '50/50, a coin flip'), h('span', null, h('i', { class: 'dl' }), 'Where all months since 1928 split'));
  }
  const splits = (o) => h('div', { class: 'splits' }, o.windows.map((w) => splitRow(`Next ${WIN[w.months]}`, w.match, w.all)));

  /* the stories in the news, each tested against every month since 1928 */
  const NARR_LEAN = { for: ['▲', 'Leans up'], against: ['▼', 'Leans down'], none: ['◆', 'No clear lean'], few: ['', 'Too few cases'] };
  const leanEl = (l) => h('span', { class: 'lean', 'data-l': l || 'none' },
    (NARR_LEAN[l] || NARR_LEAN.none)[0] ? h('span', { class: 'ic', 'aria-hidden': 'true' }, (NARR_LEAN[l] || NARR_LEAN.none)[0]) : null, (NARR_LEAN[l] || NARR_LEAN.none)[1]);
  const narrBy = (o) => Object.fromEntries((o.narratives || []).map((n) => [n.key, n]));
  /** The horizon (of those listed) where a story's edge over all months is largest. */
  function strongest(n, hs) {
    return hs.map(String).reduce((b, k) => Math.abs(n.h[k]?.edge ?? 0) > Math.abs(n.h[b]?.edge ?? 0) ? k : b, String(hs[0]));
  }
  function storyLine(n, hs) {
    const k = strongest(n, hs), x = n.h[k];
    const allUp = x.p_up - x.edge;
    return h('li', null, h('strong', null, n.title), n.now?.text ? h('span', { class: 'muted' }, ` (now: ${n.now.text})`) : null, '. ',
      `In past months like this the S&P 500 was higher ${WIN[k]} later ${pc0(x.p_up)} of the time and lower ${pc0(x.p_down)}, against ${pc0(allUp)} higher for all months (${pts(x.edge)}).`);
  }

  /** Stocks as a share of GDP: the latest reading, what followed past peaks, and how a record reading has done as a signal. */
  function eqgdpFacts() {
    const E = MT.state.lens?.eqgdp, n = MT.state.odds ? narrBy(MT.state.odds).eqgdp_record : null;
    if (!E || !E.peaks || !E.peaks.length) return null;
    const drops = E.peaks.map((p) => p.spx_drop).sort((a, b) => a - b);
    const recent = E.peaks.filter((p) => p.ratio_drop <= -30).slice(-3).map((p) => `${p.label.slice(-4)}: ${fmt.spct(p.spx_drop, 0)}`);
    const x12 = n?.h?.['12'];
    return {
      E, n, x12, lo: drops[0], hi: drops[drops.length - 1],
      bear: `Stocks are worth ${fmt.n(E.now, 0)}% of GDP (${E.now_label})${E.is_record ? ', the highest on record' : `; the record is ${fmt.n(E.record, 0)}%`}. ` +
        `After the ${E.peaks.length} past peaks in this ratio, the S&P 500 fell a median ${fmt.spct(E.median_drop, 0)} within three years (${recent.join('; ')}).`,
      bull: x12 ? `A record share of GDP has not timed the top on its own: after past months at or near a record, the S&P 500 was higher 12 months later ${pc0(x12.p_up)} of the time, against ${pc0(x12.p_up - x12.edge)} for all months, because records often came years before the final peak (1996–1999, 2020–2021).` : null,
    };
  }

  function sideCard(o, which, full) {
    const s = (o.sides || {})[which];
    if (!s) return null;
    const bear = which === 'bear';
    const by = narrBy(o);
    const stories = (s.narratives || []).filter((x) => by[x.key]);
    const eg = eqgdpFacts();
    const head = h('div', null,
      h('div', { class: 'big' }, `${s.n} of ${s.of}`),
      h('div', { class: 'small muted' }, `matches ended ${bear ? 'lower' : 'higher'} 12 months later`));
    const facts = h('ul', null,
      h('li', null, `Median 12-month change among them: ${fmt.spct(s.median12, 1)}; typical ${bear ? 'deepest dip' : 'best gain'} along the way ${fmt.spct(bear ? s.dip_median : s.rally_median, 1)}.`),
      s.extreme ? h('li', null, `${bear ? 'Worst' : 'Best'}: ${s.extreme.label}, ${fmt.spct(s.extreme.r12, 1)} over the next 12 months.`) : null,
      full ? h('li', { class: 'small muted' }, `The months: ${s.months.join(', ')}.`) : null);
    const storyList = stories.length
      ? h('div', null, h('h3', null, `Stories true today that leaned ${bear ? 'down' : 'up'}`),
        h('ul', null, stories.map((x) => full ? storyLine(by[x.key], x.h) : h('li', null, by[x.key].title, h('span', { class: 'muted' }, ` (${x.h.map((k) => WIN_SHORT[k]).join(', ')})`)))))
      : h('p', { class: 'small muted' }, `No story true today leaned ${bear ? 'down' : 'up'} by 5 points or more.`);
    const extra = eg && (bear ? eg.bear : eg.bull) ? h('p', { class: 'small', style: { marginTop: '12px' } }, h('strong', null, 'Stocks against the size of the economy. '), bear ? eg.bear : eg.bull) : null;
    return h('section', { class: `card side ${which}` },
      h('header', null, h('h2', null, h('span', { class: 'ic', 'aria-hidden': 'true' }, bear ? '▼' : '▲'), bear ? 'The bear case' : 'The bull case')),
      head, facts, storyList, extra);
  }

  function narrTable(list) {
    const hs = ['1', '3', '12', '36'];
    const cell = (n, k) => {
      const x = n.h[k];
      if (!x || !x.n) return h('span', { class: 'muted' }, 'n/a');
      return h('div', null, h('span', { class: 'nowrap' }, h('span', { class: 'ic up', 'aria-hidden': 'true' }, '▲'), ` ${pc0(x.p_up)} `,
        h('span', { class: 'ic dn', 'aria-hidden': 'true' }, '▼'), ` ${pc0(x.p_down)}`),
      h('small', { class: 'muted', style: { display: 'block' } }, `${pts(x.edge)} vs all`));
    };
    return MT.table([
      { label: 'Story', cls: 'l wrap', render: (n) => h('div', { class: 'ntitle' }, n.title, h('small', null, n.rule),
        n.episodes?.length ? h('details', null, h('summary', { class: 'small' }, `When it was true (${n.n_episodes} stretch${n.n_episodes === 1 ? '' : 'es'})`),
          h('p', { class: 'small muted' }, n.episodes.join('; ') + (n.n_episodes > n.episodes.length ? '; …' : '') + '.')) : null) },
      { label: 'Today', cls: 'l wrap', render: (n) => h('div', null, h('span', { class: 'onoff' + (n.now?.on ? ' on' : '') }, n.now?.on ? 'True now' : n.now ? 'Not now' : 'No reading'),
        n.now?.text ? h('small', { class: 'muted', style: { display: 'block' } }, n.now.text) : null), sort: (n) => n.now?.on ? 1 : 0 },
      ...hs.map((k) => ({ label: `${WIN_SHORT[k]} later`, render: (n) => cell(n, k), sort: (n) => n.h[k]?.edge, hideSm: k === '3' || k === '36' })),
      { label: 'Lean (12 mo)', render: (n) => leanEl(n.lean), sort: (n) => n.h['12']?.edge },
      { label: 'Cases', render: (n) => h('div', null, `${n.months.toLocaleString()} months`, h('small', { class: 'muted', style: { display: 'block' } }, `since ${n.since.slice(0, 4)}`)), sort: (n) => n.months, hideSm: true },
    ], list, { caption: 'Stories tested against history', cls: 'narr' });
  }

  function radarCellText(c) {
    return c.lean === 'down' ? `${fmt.n(downOf(c), 0)}% down` : `${fmt.n(c.p_up, 0)}% up`;
  }
  function radarDetail(c, i) {
    const hs = c.hist || {}, ms = c.match || {};
    return h('div', null,
      h('strong', null, `${c.label}${i === 0 ? ', rest of the month' : ''}: ${LEAN_TXT[c.lean].toLowerCase()}, ${pc0(c.p_up)} odds of ending higher and ${pc0(downOf(c))} of ending lower`),
      h('ul', { class: 'small' },
        h('li', null, `Since 1928: higher in ${hs.up} of ${hs.n} years (${pc0(hs.p_up)}), lower in ${hs.down ?? hs.n - hs.up}; average ${fmt.spct(hs.avg, 1)}, median ${fmt.spct(hs.median, 1)}.`),
        h('li', null, `In the year after each of the ${ms.n} matches: higher ${ms.up} times, lower ${ms.down ?? ms.n - ms.up} (${pc0(ms.p_up)} higher); average ${fmt.spct(ms.avg, 1)}.`),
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
        'aria-label': `${c.label}${i === 0 ? ', rest of the month' : ''}: ${LEAN_TXT[c.lean]}, ${pc0(c.p_up)} odds of ending higher, ${pc0(downOf(c))} lower`,
      },
      h('span', { class: 'm' }, c.short), h('span', { class: 'y' }, i === 0 ? 'rest of month' : c.month.slice(0, 4)),
      h('span', { class: 'p' }, h('span', { class: 'ic', 'aria-hidden': 'true' }, LEAN_ICON[c.lean]), radarCellText(c)),
      opts.mini ? null : h('span', { class: 'l' }, c.lean === 'down' ? `${pc0(c.p_up)} up` : `${pc0(downOf(c))} down`));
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
    if (!oddsOk(o) || !o.windows.length) return null;
    const by = narrBy(o);
    const mini = (which) => {
      const s = (o.sides || {})[which];
      if (!s) return null;
      const bear = which === 'bear';
      const names = (s.narratives || []).map((x) => by[x.key]?.title).filter(Boolean);
      return h('div', { class: `side mini ${which}` },
        h('div', { class: 'st' }, h('span', { class: 'ic', 'aria-hidden': 'true' }, bear ? '▼ ' : '▲ '), bear ? 'Bear case' : 'Bull case'),
        h('p', { class: 'small' }, `${s.n} of ${s.of} matches were ${bear ? 'lower' : 'higher'} 12 months later (median ${fmt.spct(s.median12, 1)}; ${bear ? 'worst' : 'best'} ${s.extreme ? `${s.extreme.label}, ${fmt.spct(s.extreme.r12, 0)}` : 'n/a'}). `,
          names.length ? `Stories true today that leaned ${bear ? 'down' : 'up'}: ${names.slice(0, 3).join('; ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}.` : ''));
    };
    return MT.card('Odds from history: higher or lower',
      `What the S&P 500 did next after the ${o.k} past months most like today, next to all months since 1928. Counts of past cases, not a forecast.`,
      splits(o), splitKey(),
      h('div', { class: 'sides', style: { marginTop: '14px' } }, mini('bear'), mini('bull')),
      h('h3', { class: 'radar-title' }, 'Month radar: odds each month ends higher or lower'),
      radarGrid(o.radar, { mini: true }),
      MT.source(MT.link('Both cases, the stories tested since 1928, and the 30 matches ›', '#/odds')));
  }

  function measureText(r) {
    if (r.key === 'vol') return fmt.n(r.value, 1) + '%';
    if (r.key === 'credit') return fmt.n(r.value, 2) + ' pt';
    return r.unit === '%' ? fmt.spct(r.value, r.dp) : fmt.sunit(r.value, 'pt', r.dp);
  }

  P.odds = async function (root) {
    try { await MT.need('odds'); } catch (e) { /* shown below as unavailable */ }
    try { await MT.need('lens'); } catch (e) { /* the stocks-to-GDP notes are left out without it */ }
    const o = MT.state.odds;
    root.append(pageHead('Odds from history', 'Both sides of the coin: how often the S&P 500 ended higher or lower after past months like today, and what the stories in the news were followed by in the past. Counts of what happened, not a forecast, and not investment advice.'));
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
    const lede = `Over the next ${WIN[w.months]}, the S&P 500 ended lower after ${pc0(downOf(m))} of the ${m.n} closest matches and higher after ${pc0(m.p_up)}; across all months since 1928 it ended lower ${pc0(downOf(a))} of the time and higher ${pc0(a.p_up)}. ` +
      `Along the way it fell another 10% or more after ${pc0(m.p_drop10)} of the matches (${pc0(a.p_drop10)} for all months) and rallied 10% or more after ${pc0(m.p_rally10)} (${pc0(a.p_rally10)}).`;
    const fan = o.fan;
    const toRecord = (o.record / o.price - 1) * 100;
    const stories = (o.narratives || []).slice();
    const on = stories.filter((n) => n.now?.on), off = stories.filter((n) => !n.now?.on);
    // stories with enough cases first, strongest 12-month gap first; thin samples last
    const order = (n) => (n.few ? 1000 : 0) - Math.abs(n.h['12']?.edge ?? 0);
    on.sort((x, y) => order(x) - order(y));
    off.sort((x, y) => order(x) - order(y));
    const offDet = h('details', { class: 'data' }, h('summary', null, `${off.length} stories that are not true today`), narrTable(off));

    root.append(
      h('p', { class: 'lede' }, lede),
      MT.card('Higher or lower', `What the S&P 500 did after the ${o.k} past month-ends most like today, by how far ahead you look.`, splits(o), splitKey(),
        h('p', { class: 'small muted', style: { marginTop: '10px' } }, `With ${m.n} cases, a split can differ from the all-months line by about 15 points through chance alone.`)),
      h('div', { class: 'sides', style: { marginTop: '14px' } }, sideCard(o, 'bear', true), sideCard(o, 'bull', true)),
      h('div', { style: { marginTop: '14px' } }, MT.card('Stories in the news, tested since 1928',
        `Each story is a fixed rule checked at every month-end since 1928 (or since its data begin). For the months it was true: how often the S&P 500 was higher (▲) or lower (▼) later, and the gap against all months. A gap of ${fmt.n(o.lean_pts ?? 5, 0)} points or more at 12 months counts as a lean.`,
        on.length ? narrTable(on) : h('p', { class: 'small' }, 'None of the stories is true today.'), off.length ? offDet : null,
        o.all36 ? h('p', { class: 'small muted', style: { marginTop: '8px' } }, `For reference, all months: higher 3 years later ${pc0(o.all36.p_up)} of the time, lower ${pc0(o.all36.p_down)}; median change ${fmt.spct(o.all36.median, 0)}.`) : null)),
      h('h2', { class: 'section-title' }, 'The closest matches, looking ahead'),
      seg,
      h('div', { class: 'tiles odds-tiles' },
        oddsTile(`Higher ${WIN[w.months]} from now`, m.p_up, a.p_up, `Median change ${fmt.spct(m.median, 1)}`),
        oddsTile(`Lower ${WIN[w.months]} from now`, downOf(m), downOf(a), `Middle half of outcomes ${fmt.spct(m.q25, 0)} to ${fmt.spct(m.q75, 0)}`),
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
        'The odds each month ends higher or lower than it starts: half its record since 1928, half what that month did in the year after the matches. Blue leans up, red leans down, gray is a toss-up.',
        radarGrid(o.radar),
        (() => {
          const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
          det.append(MT.table([
            { label: 'Month', render: (c) => h('div', { class: 'name' }, c.label, h('small', null, c.rest_from ? 'rest of the month' : '')) },
            { label: 'Odds higher', render: (c) => h('strong', null, pc0(c.p_up)), sort: (c) => c.p_up },
            { label: 'Odds lower', render: (c) => h('strong', null, pc0(downOf(c))), sort: (c) => downOf(c) },
            { label: 'Since 1928', render: (c) => `${pc0(c.hist?.p_up)} of ${c.hist?.n} higher`, sort: (c) => c.hist?.p_up },
            { label: 'After matches', render: (c) => `${pc0(c.match?.p_up)} of ${c.match?.n} higher`, sort: (c) => c.match?.p_up },
            { label: 'Average move since 1928', render: (c) => fmt.spct(c.hist?.avg, 1), sort: (c) => c.hist?.avg, hideSm: true },
            { label: '5% dip odds', render: (c) => pc0(c.p_dip5), sort: (c) => c.p_dip5, hideSm: true },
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
          { label: '1 mo later', render: (x) => MT.delta(x.r1, 1), sort: (x) => x.r1, hideSm: true },
          { label: '3 mo later', render: (x) => MT.delta(x.r3, 1), sort: (x) => x.r3, hideSm: true },
          { label: '6 mo later', render: (x) => MT.delta(x.r6, 1), sort: (x) => x.r6 },
          { label: '12 mo later', render: (x) => MT.delta(x.r12, 1), sort: (x) => x.r12 },
          { label: 'Deepest dip in 12 mo', render: (x) => fmt.spct(x.dip12, 1), sort: (x) => x.dip12 },
          { label: 'Bear market in 12 mo', render: (x) => x.bear12 ? 'Yes' : 'No', hideSm: true },
        ], o.matches.map((x, i) => ({ ...x, rank: i + 1 })), { caption: 'Closest past matches' }))),
      h('div', { style: { marginTop: '14px' } }, MT.card('How this is counted', null, h('ul', { class: 'method' },
        h('li', null, `Every month-end from ${fmt.my(o.pool.from + '-01')} to ${fmt.my(o.pool.to + '-01')} (${o.pool.months.toLocaleString()} in all) is described by the seven measures in “Today’s setup”. Each measure is put in standard units, and the ${o.k} month-ends closest to today, with every measure weighted equally, are the matches. Matches are at least ${o.sep_months} months apart, so one episode cannot fill the list.`),
        h('li', null, `“Since 1928” and “all months” count the same outcomes after every month-end since ${fmt.mdy(o.first_day)}. Higher and lower are measured from one month-end close to the close the given number of months later; the two can add up to a little under 100% when the index ended exactly flat.`),
        h('li', null, 'Bear and bull cases split the matches by whether the S&P 500 was lower or higher 12 months later. The stories listed under each are the ones true today that, in the past, leaned that way by 5 points or more at one of the horizons shown.'),
        h('li', null, `Stories: each is a fixed rule, shown under its title, using data as it stood at each month-end (monthly figures count from the month after they cover; quarterly ones from about ten weeks after the quarter). A story with fewer than 5 separate stretches or 24 twelve-month cases is marked “too few cases”. Months next to each other overlap, so the cases are less independent than the counts suggest.`),
        h('li', null, 'Stocks against GDP: past peaks in the ratio are picked with hindsight (the highest quarter within two years either side, followed by a fall of 20% or more in the ratio), so they show what followed a peak, not how to spot one at the time. The 150-year lens page lists them.'),
        h('li', null, '“Along the way” means at any daily close inside the window, measured from the starting close. A bear market means a close 20% or more below the record high of the time.'),
        h('li', null, 'Month radar: each month’s odds are an even blend of how often that calendar month rose since 1928 and how often it rose in the year after each match. The current month counts only what is left of it, from today’s date to its last close. 55% or more leans up, 45% or less leans down, and anything between is a toss-up.'),
        h('li', null, `Data: S&P 500 daily closes from Yahoo Finance since ${fmt.mdy(o.first_day)}; the fed funds rate, Treasury yields, Moody’s Baa and Aaa corporate bond yields, payrolls, unemployment, consumer prices, oil, jobless claims and the Fed’s Z.1 equity values from FRED; valuation (CAPE), earnings and the long-term rate from Robert Shiller’s data (Yale); the Nasdaq Composite from Yahoo Finance.`),
        h('li', null, 'Limits: valuation is not one of the seven matching measures; it enters through the stories (CAPE above 30, stocks at a record share of GDP, the Fed hiking with high valuations) and on the 150-year lens page. Thirty matches is a small sample. History rhymes; it does not repeat.'),
        h('li', null, 'No AI and no fitted model: these are counts of what happened. Not investment advice.')))),
      footNote());
  };

  /* ------------------------------------------------------------ Fed & rates */
  P.fed = async function (root) {
    await MT.need('charts_macro');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const d = L();
    const next = (d.calendar || []).find((e) => (e.decision || /^Fed rate decision/.test(e.title)) && Date.parse(e.utc) > Date.now());
    const lastMoveTile = d.tiles.find((t) => t.key === 'fedrange');
    const fiscal = d.fiscal || {};
    root.append(pageHead('Fed and interest rates', 'Where policy rates sit, what Treasury yields are doing, and the size of the Fed’s balance sheet.'),
      h('div', { class: 'tiles' },
        tile(lastMoveTile),
        next ? tile({ label: 'Next Fed decision', value: `${fmt.wd(next.date)} ${fmt.md(next.date)}`,
          sub: `${fmt.et(next.utc)} · ${fmt.until(next.utc) || ''}${/projections/.test(next.title) ? ' · with new projections' : ''}`, src: 'Federal Reserve calendar', href: FED_CAL }) : null,
        ftile('EFFR', 'Effective fed funds rate'), ftile('SOFR', 'Overnight financing rate (SOFR)'),
        ftile('DGS2', '2-year Treasury yield', 'yields?t=2Y'), ftile('DGS10', '10-year Treasury yield', 'yields?t=10Y'), ftile('DGS30', '30-year Treasury yield', 'yields?t=30Y'),
        ftile('MORTGAGE30US', '30-year mortgage rate')),
      h('div', { style: { height: '14px' } }),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        fedRatesCard(yrs),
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

  /* The policy rate and three Treasury yields: one at a time, or all four together. Each keeps its color either way. */
  const FED_LINES = [
    { key: 'fed', id: 'DFEDTARU', label: 'Fed funds', name: 'Fed funds target, upper', short: 'Fed', slot: 1,
      title: 'Fed funds target rate', sub: 'Percent. The top of the target range the Fed sets at its meetings.' },
    { key: '2Y', id: 'DGS2', label: '2-year', name: '2-year', short: '2y', slot: 2, title: '2-year Treasury yield', sub: 'Percent, at the close.' },
    { key: '10Y', id: 'DGS10', label: '10-year', name: '10-year', short: '10y', slot: 3, title: '10-year Treasury yield', sub: 'Percent, at the close.' },
    { key: '30Y', id: 'DGS30', label: '30-year', name: '30-year', short: '30y', slot: 4, title: '30-year Treasury yield', sub: 'Percent, at the close.' },
  ];
  function fedRatesCard(yrs) {
    const card = h('section', { class: 'card' });
    function draw() {
      const pick = MT.state.fedLine || '10Y';
      const one = FED_LINES.find((x) => x.key === pick);
      const shown = one ? [one] : FED_LINES;
      // chips wrap on a narrow card, and each shows the color its line keeps
      const pickers = [...FED_LINES.map((x) => [x.label, x.key, x]), ['All four', 'all', null]].map(([label, k, x]) => h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(k === pick), onclick: () => { MT.state.fedLine = k; draw(); } },
      x ? h('i', { class: `key c${x.slot}`, 'aria-hidden': 'true' }) : null, label));
      const deep = one && one.key !== 'fed'
        ? MT.link(`The ${one.label} over 100 years, or its full record if shorter, as candlesticks ›`, `#/yields?t=${one.key}&r=100Y`)
        : MT.link('Each Treasury yield on its own, over its full record, as candlesticks ›', '#/yields');
      MT.clear(card);
      card.append(
        h('header', null, h('h2', null, one ? one.title : 'Policy rate and Treasury yields'),
          h('div', { class: 'sub' }, one ? one.sub : 'Percent. The policy line is the top of the Fed’s target range.')),
        h('div', { class: 'ctrlrow', role: 'group', 'aria-label': 'Which rate to chart' }, h('span', { class: 'lbl' }, 'Show'), ...pickers),
        seriesLine(shown.map((x) => ({ id: x.id, name: x.name, short: x.short, slot: x.slot })),
          { years: yrs, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: one ? one.title : 'Fed funds target and Treasury yields' }),
        h('div', null, fredFoot(...shown.map((x) => x.id)), MT.source(deep)));
    }
    draw();
    return card;
  }

  function curveCard() {
    const curves = L().curves || [];
    if (!curves.length) return MT.card('Treasury yield curve', null, h('div', { class: 'empty' }, 'Curve data unavailable.'));
    const cats = Object.keys(curves[0].y);
    const series = curves.map((c, i) => ({ name: `${c.label} (${fmt.md(c.date)})`, short: ['Now', '1m', '1y'][i], rows: cats.filter((k) => c.y[k] != null).map((k) => [k, c.y[k]]), slot: i + 1 }));
    return chartCard('Treasury yield curve', 'Percent, by maturity: now, a month ago and a year ago.',
      MT.chart.line({ series, cats, fmt: (v) => fmt.pct(v, 2), axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Treasury yield curve by maturity' }),
      MT.source('Source: ', MT.link('US Treasury daily par yield curve', 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve'), '.'));
  }

  /* ------------------------------------------------------------ Treasury yields */
  // Fixed color and line style per yield, so a yield looks the same whichever others are shown with it (at most four at once).
  const YSTYLE = { '3M': [1, false], '2Y': [2, false], '5Y': [4, true], '10Y': [3, false], '20Y': [1, true], '30Y': [4, false] };
  const YNAME = { '3M': '3-month', '2Y': '2-year', '5Y': '5-year', '10Y': '10-year', '20Y': '20-year', '30Y': '30-year' };
  const YEAR_MS = 365.25 * 86400000;
  const YRANGES = [['1D', 'd1'], ['5D', 'd5'], ['1M', 1 / 12], ['6M', 0.5], ['YTD', 'ytd'], ['1Y', 1], ['5Y', 5], ['10Y', 10], ['20Y', 20], ['50Y', 50], ['100Y', 100], ['All', 'all']];
  const YMAX = 4;
  const bpTxt = (v, dp = 1) => v == null || !isFinite(v) ? 'n/a' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.n(Math.abs(v), dp)} bp`;
  const hasIntraday = (t) => !!(t && t.i5 && t.i5.c && t.i5.c.length);

  function yWindow(r, ext, q) {
    const [start, end] = ext;
    if (r === 'all') return [start, end];
    if (r === 'ytd') return [Date.UTC(new Date(end - 86400000).getUTCFullYear(), 0, 1), end];
    if (r === 'd1') return [q && q.session ? Date.parse(q.session + 'T04:00:00Z') : end - 86400000, end];
    if (r === 'd5') return [end - 7 * 86400000, end];
    return [end - r * YEAR_MS, end];
  }
  function yRangeOk(r, ext, intraday) {
    if (r === 'd1' || r === 'd5') return intraday;
    if (typeof r !== 'number') return true;
    return ext[1] - ext[0] >= r * YEAR_MS * 0.8;
  }
  const yearOf = (d) => d === '9999-12-31' ? 'today' : d.slice(0, 4);

  P.yields = async function (root) {
    try { await MT.need('yields'); } catch (e) { /* shown below as unavailable */ }
    const Y = MT.state.yields;
    root.append(pageHead('Treasury yields', 'Live yields first. Pick one to chart it on its own, from today back as far as its record goes: to 1871 for the 10-, 20- and 30-year.'));
    if (!Y || Y.available === false || !Y.tenors) {
      root.append(MT.card('Not available yet', null, h('p', null, 'Yield history has not loaded yet. It appears after the next successful update.')), curveCard(), footNote());
      return;
    }
    const order = (Y.order || Object.keys(Y.tenors)).filter((k) => Y.tenors[k]);
    const st = MT.state.yieldsUi || (MT.state.yieldsUi = { view: '10Y', set: ['2Y', '10Y', '20Y', '30Y'], range: 1, mode: 'candles', win: null });
    // a link can open one yield at a range (#/yields?t=10Y&r=100Y); it applies once, then the address goes back to plain
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    if (qs.has('t') || qs.has('r')) {
      const t = qs.get('t'), r = (qs.get('r') || '').toUpperCase();
      if (t && (t === 'together' || Y.tenors[t])) st.view = t;
      const rr = YRANGES.find(([l]) => l.toUpperCase() === r);
      if (rr) st.range = rr[1];
      else if (st.range == null) st.range = 1;
      st.win = null;
      history.replaceState(null, '', location.pathname + location.search + '#/yields');
    }
    if (st.view !== 'together' && !Y.tenors[st.view]) st.view = order.includes('10Y') ? '10Y' : order[0];
    st.set = order.filter((k) => st.set.includes(k)).slice(0, YMAX);
    if (!st.set.length) st.set = order.slice(0, Math.min(YMAX, order.length));

    const tiles = h('div', { class: 'tiles ytiles', role: 'group', 'aria-label': 'Live yields. Choose one to chart it on its own.' });
    const viewSeg = h('div', { class: 'seg scroll', role: 'group', 'aria-label': 'Which yield to chart' });
    const rangeSeg = h('div', { class: 'seg scroll', role: 'group', 'aria-label': 'Zoom: how much time to show' });
    const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Chart style' });
    const chips = h('div', { class: 'filters', role: 'group', 'aria-label': `Yields to show together, up to ${YMAX}` });
    const head = h('header'), chartBox = h('div'), notes = h('div', { class: 'eranote' });
    const chartCardEl = h('section', { class: 'card', style: { marginTop: '14px' } }, head,
      h('div', { class: 'ctrlrow' }, viewSeg),
      h('div', { class: 'ctrlrow' }, h('span', { class: 'lbl' }, 'Zoom'), rangeSeg, modeSeg),
      chips, chartBox,
      h('details', { class: 'data' }, h('summary', null, 'Where these numbers come from'), notes));
    let chart = null;
    const today = fmt.etDate();
    const qOf = (k) => (Y.tenors[k] || {}).q || {};

    function drawTiles() {
      MT.clear(tiles);
      for (const k of order) {
        const t = Y.tenors[k], q = t.q || {};
        const live = hasIntraday(t);
        const dayTxt = q.session === today ? 'today' : `on ${fmt.md(q.session)}`;
        const b = h('button', { type: 'button', class: 'tile', 'aria-pressed': String(st.view === k) },
          h('div', { class: 'lab' }, YNAME[k] || k),
          h('div', { class: 'val' }, q.last != null ? fmt.n(q.last, 2) + '%' : 'n/a'),
          h('div', { class: 'sub' }, `${bpTxt(q.chg_bp)} ${dayTxt} · 1 yr ${bpTxt(q.y1_bp, 0)}`),
          h('div', { class: 'meta' }, live ? `Cboe, ${q.time ? fmt.et(q.time) : fmt.md(q.session)}` : `Treasury close, ${fmt.md(q.session)}`));
        b.addEventListener('click', () => { st.view = k; drawAll(); chartCardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
        tiles.append(b);
      }
    }
    function drawViewSeg() {
      MT.clear(viewSeg);
      for (const k of [...order, 'together']) {
        const b = h('button', { type: 'button', 'aria-pressed': String(st.view === k) }, k === 'together' ? 'Together' : YNAME[k]);
        b.addEventListener('click', () => { st.view = k; drawAll(); });
        viewSeg.append(b);
      }
    }
    function drawModeSeg() {
      MT.clear(modeSeg);
      if (st.view === 'together') return;
      for (const [l, v] of [['Candles', 'candles'], ['Line', 'line']]) {
        const b = h('button', { type: 'button', 'aria-pressed': String(st.mode === v) }, l);
        b.addEventListener('click', () => {
          st.mode = v;
          for (const x of modeSeg.children) x.setAttribute('aria-pressed', String(x === b));
          if (chart && chart.setMode) chart.setMode(v);
          drawHead();
        });
        modeSeg.append(b);
      }
    }
    function drawChips() {
      MT.clear(chips);
      if (st.view !== 'together') { chips.hidden = true; return; }
      chips.hidden = false;
      chips.append(h('span', { class: 'small muted' }, `Show together, up to ${YMAX}`));
      for (const k of order) {
        const on = st.set.includes(k), full = !on && st.set.length >= YMAX;
        const [slot, dash] = YSTYLE[k] || [1, false];
        const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(on), disabled: full,
          title: full ? `Up to ${YMAX} at once, so each line stays easy to tell apart. Turn one off first.` : null },
        h('i', { class: `key c${slot}${dash ? ' dash' : ''}`, 'aria-hidden': 'true' }), YNAME[k]);
        b.addEventListener('click', () => {
          if (on && st.set.length === 1) { MT.toast('Keep at least one yield on.'); return; }
          st.set = order.filter((x) => (x === k ? !on : st.set.includes(x)));
          drawAll();
        });
        chips.append(b);
      }
    }
    function drawHead() {
      MT.clear(head);
      if (st.view === 'together') {
        head.append(h('h2', null, 'Yields together'),
          h('div', { class: 'sub' }, 'Percent, closing yields as lines; the 5-year and 20-year are dashed. Drag the chart, or the strip under it, to move through time.'));
      } else {
        head.append(h('h2', null, `${YNAME[st.view]} Treasury yield`),
          h('div', { class: 'sub' }, `Percent. ${st.mode === 'line' ? 'Closing yields as a line.' : 'Each candle runs from the first yield of its period to the last; the wick shows the high and low.'} Drag the chart, or the strip under it, to move through time.`),
          st.mode === 'line' ? '' : h('div', { class: 'legend', style: { marginTop: '6px' } },
            h('span', null, h('i', { class: 'key cup', 'aria-hidden': 'true' }), 'Yield rose (hollow blue)'),
            h('span', null, h('i', { class: 'key cdn', 'aria-hidden': 'true' }), 'Yield fell (filled red)')));
      }
    }
    function drawRange(ext, intraday) {
      MT.clear(rangeSeg);
      for (const [label, r] of YRANGES) {
        const ok = yRangeOk(r, ext, intraday);
        const b = h('button', { type: 'button', 'aria-pressed': String(st.range === r), disabled: !ok,
          title: ok ? null : (r === 'd1' || r === 'd5') ? 'No intraday data for this yield: one close a day' : 'Longer than this yield’s history' }, label);
        b.addEventListener('click', () => {
          st.range = r; st.win = null;
          for (const x of rangeSeg.children) x.setAttribute('aria-pressed', String(x === b));
          const w = yWindow(r, chart.extent(), qFor());
          chart.setWindow(w[0], w[1]);
        });
        rangeSeg.append(b);
      }
    }
    const qFor = () => st.view === 'together' ? qOf(st.set.find((k) => hasIntraday(Y.tenors[k])) || st.set[0]) : qOf(st.view);
    function drawNotes() {
      MT.clear(notes);
      const list = st.view === 'together' ? st.set : [st.view];
      for (const k of list) {
        const t = Y.tenors[k];
        const eras = (t.eras || []).slice().sort((a, b) => a[0].localeCompare(b[0]));
        if (st.view === 'together') notes.append(h('div', null, h('b', null, `${YNAME[k]}: `), `from ${fmt.my(t.first)}. ${t.source}.`));
        else {
          for (const e of eras) notes.append(h('div', null, h('b', null, `${yearOf(e[0])}–${yearOf(e[1])}: `), e[2] + '.'));
          notes.append(h('div', null, h('b', null, 'Latest: '), `${t.source}${t.ohlc_from ? `; opens, highs and lows from ${fmt.mdy(t.ohlc_from)}` : ''}.`));
        }
      }
    }
    function makeChart() {
      MT.clear(chartBox);
      const fmtY = (v) => fmt.n(v, 2) + '%', axY = (v, dp) => fmt.n(v, dp) + '%';
      const onWindow = (w) => { st.win = w; st.range = null; for (const x of rangeSeg.children) x.setAttribute('aria-pressed', 'false'); };
      let intraday;
      if (st.view === 'together') {
        const series = st.set.map((k) => ({ key: k, name: YNAME[k], short: k, slot: YSTYLE[k][0], dash: YSTYLE[k][1], tiers: Y.tenors[k], gaps: Y.tenors[k].gaps }));
        chart = MT.chart.compare({ series, fmt: fmtY, axisFmt: axY, onWindow });
        intraday = st.set.some((k) => hasIntraday(Y.tenors[k]));
      } else {
        const t = Y.tenors[st.view];
        chart = MT.chart.candles({ tiers: t, name: `${YNAME[st.view]} Treasury yield`, fmt: fmtY, axisFmt: axY, mode: st.mode, eras: t.eras, gaps: t.gaps, onWindow });
        intraday = hasIntraday(t);
      }
      chartBox.append(chart.el);
      const ext = chart.extent();
      if (st.range != null && !yRangeOk(st.range, ext, intraday)) st.range = 'all';
      const w = st.range == null && st.win ? st.win : yWindow(st.range ?? 1, ext, qFor());
      chart.setWindow(w[0], w[1]);
      drawRange(ext, intraday);
    }
    function drawAll() {
      drawTiles(); drawViewSeg(); drawModeSeg(); drawChips(); drawHead(); makeChart(); drawNotes();
    }

    // record highs and lows: the highest high and lowest low of any month in each record
    function recordsCard() {
      const rows = order.map((k) => {
        const m = MT.decodeBars(Y.tenors[k].m);
        if (!m.length) return null;
        let hi = m[0], lo = m[0];
        for (const b of m) { if (b.h > hi.h) hi = b; if (b.l < lo.l) lo = b; }
        return { k, now: qOf(k).last, hi, lo, first: Y.tenors[k].first };
      }).filter(Boolean);
      const day0 = (t) => new Date(t).toISOString().slice(0, 10);
      return MT.card('Record highs and lows', 'The highest and lowest yield in each record, by month, beside the latest yield.',
        MT.table([
          { label: 'Yield', render: (r) => h('div', { class: 'name' }, YNAME[r.k], h('small', null, `since ${String(r.first).slice(0, 4)}`)) },
          { label: 'Latest', render: (r) => h('strong', null, r.now != null ? fmt.n(r.now, 2) + '%' : 'n/a'), sort: (r) => r.now },
          { label: 'Highest', render: (r) => h('div', { class: 'name tight' }, fmt.n(r.hi.h, 2) + '%', h('small', null, fmt.my(day0(r.hi.t)))), sort: (r) => r.hi.h },
          { label: 'Lowest', render: (r) => h('div', { class: 'name tight' }, fmt.n(r.lo.l, 2) + '%', h('small', null, fmt.my(day0(r.lo.t)))), sort: (r) => r.lo.l },
        ], rows, { caption: 'Record highs and lows of Treasury yields' }),
        MT.source('Before 1953 the long-term records have one figure a year, so their highs and lows are yearly.'));
    }

    const A = Y.auctions || { upcoming: [], recent: [] };
    const aCols = (done) => [
      { label: 'Date', render: (x) => h('div', { class: 'name tight' }, `${fmt.wd(x.date)} ${fmt.md(x.date)}`, !done && x.time_et ? h('small', null, x.time_et + ' ET') : null), sort: (x) => x.date },
      // the amount rides under the security's name so the table fits a half-width card
      { label: 'Security', render: (x) => h('div', { class: 'name' }, x.title, h('small', null, [x.amount ? '$' + fmt.n(x.amount / 1e9, 0) + 'B' : null, x.term].filter(Boolean).join(' · '))), cls: 'l wrap' },
      ...(done ? [
        { label: 'High yield', render: (x) => x.high_yield != null ? fmt.n(x.high_yield, 3) + '%' : 'n/a', sort: (x) => x.high_yield },
        { label: 'Bid-to-cover', render: (x) => x.bid_to_cover != null ? fmt.n(x.bid_to_cover, 2) + '×' : 'n/a', sort: (x) => x.bid_to_cover },
      ] : []),
    ];
    const auctions = MT.card('Treasury auctions', `${A.upcoming.length ? A.upcoming.length + ' notes and bonds for sale in the next few days' : 'No notes or bonds scheduled in the next few days'}. A higher bid-to-cover means more bids for each dollar sold.`,
      h('details', { class: 'data' }, h('summary', null, 'Show coming auctions and recent results'),
        A.upcoming.length ? h('div', null, h('h3', null, 'Coming up'), MT.table(aCols(false), A.upcoming, { caption: 'Upcoming Treasury auctions' })) : null,
        A.recent.length ? h('div', { style: { marginTop: '10px' } }, h('h3', null, 'Recent results'), MT.table(aCols(true), A.recent.slice(0, 8), { caption: 'Recent Treasury auction results' })) : null),
      MT.source('Source: ', MT.link('TreasuryDirect auction data', 'https://www.treasurydirect.gov/auctions/upcoming/'), '. Bills are left out.'));
    const about = MT.card('About the data', null, h('details', { class: 'data' }, h('summary', null, 'How the yield charts are built and how to move through them'),
      h('ul', { class: 'method' },
        h('li', null, 'Live yields: Cboe’s 13-week, 5-, 10- and 30-year yield indexes (^IRX, ^FVX, ^TNX, ^TYX) via Yahoo Finance, delayed, with 5-minute candles for the latest session and 30-minute candles for the last five. The 2- and 20-year come from the US Treasury’s daily par yield curve and FRED (DGS2, DGS20): one close a day, no intraday.'),
        h('li', null, 'Older history: monthly averages from FRED (TB3MS from 1934, GS5, GS10 and GS20 from 1953, and the long-term Treasury composite LTGOVTBD from 1925), and before that Robert Shiller’s long-term government bond rate back to 1871, which has one figure a year before 1953 with the months between filled in on a straight line. No 20- or 30-year yield series exists before 1925, so the 20- and 30-year use that long-term rate for 1871 to 1925. Hover a candle to see which source it comes from.'),
        h('li', null, 'Where only closing yields exist (before late 1993 for the Cboe indexes, and always for the 2- and 20-year), a daily candle runs from one close to the next and has no wicks; weekly and longer candles span the highest and lowest close.'),
        h('li', null, 'The Treasury published no 20-year yield from 1987 to September 1993; that stretch uses the long-term composite and is marked in the hover box.'),
        h('li', null, 'The 13-week bill index (^IRX) is quoted on a discount basis, so it reads a little below the Treasury’s 3-month par yield. Each Cboe index is checked against the Treasury curve on every update (Sources page).'),
        h('li', null, 'To move through history, drag the chart sideways (swipe on a phone) or drag the strip under it; drag the strip’s edges, or use − and +, to zoom. On a computer, Shift with the mouse wheel moves the chart and Ctrl with the wheel zooms.'),
        h('li', null, `The together view shows up to ${YMAX} yields at once and keeps each one’s color and line style fixed.`)),
      MT.source('Sources: ', MT.link('Cboe', 'https://www.cboe.com/us/indices/'), ', ', MT.link('US Treasury', 'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve'), ', FRED (',
        ['DGS2', 'DGS20', 'TB3MS', 'GS5', 'GS10', 'GS20', 'LTGOVTBD'].map((id, i) => [i ? ', ' : '', MT.link(id, `https://fred.stlouisfed.org/series/${id}`)]), '), ',
        MT.link('Robert Shiller’s data', 'http://www.econ.yale.edu/~shiller/data.htm'), '.')));

    root.append(tiles, chartCardEl,
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } }, curveCard(), recordsCard()),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } }, auctions, about),
      footNote());
    drawAll();
  };

  /* ------------------------------------------------------------ Stock indices */
  const INAME = { SPX: 'S&P 500', DJI: 'Dow Jones', IXIC: 'Nasdaq Composite', NDX: 'Nasdaq-100' };
  const IALSO = { SPX: '^GSPC', DJI: 'DJI · DJIA', IXIC: '^IXIC', NDX: '^NDX' };
  const pctTxt = (v, dp = 2) => v == null || !isFinite(v) ? 'n/a' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.n(Math.abs(v), dp)}%`;
  const ptsTxt = (v, dp = 2) => v == null || !isFinite(v) ? 'n/a' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.n(Math.abs(v), dp)}`;
  const spanTxt = (n) => n == null ? '' : n < 24 ? `${n} month${n === 1 ? '' : 's'}` : `${fmt.n(n / 12, 1)} years`;

  P.indices = async function (root) {
    try { await MT.need('indexes'); } catch (e) { /* shown below as unavailable */ }
    const X = MT.state.indexes;
    root.append(pageHead('Stock indices', 'The S&P 500, the Dow and the Nasdaq, live, and each one back to its first day: the Dow to May 26, 1896, the Nasdaq Composite to February 5, 1971, and the S&P 500 with the indexes before it to 1871.'));
    if (!X || X.available === false || !X.indexes) {
      root.append(MT.card('Not available yet', null, h('p', null, 'Index history has not loaded yet. It appears after the next successful update.')), footNote());
      return;
    }
    const order = (X.order || Object.keys(X.indexes)).filter((k) => X.indexes[k]);
    const st = MT.state.indexUi || (MT.state.indexUi = { view: 'SPX', range: 'all', mode: 'line', scale: 'auto', win: null });
    // a link can open one index at a range (#/indices?i=DJI&r=ALL); it applies once, then the address goes back to plain
    const qs = new URLSearchParams(location.hash.split('?')[1] || '');
    if (qs.has('i') || qs.has('r')) {
      const i = (qs.get('i') || '').toUpperCase(), r = (qs.get('r') || '').toUpperCase();
      if (X.indexes[i]) st.view = i;
      const rr = YRANGES.find(([l]) => l.toUpperCase() === r);
      if (rr) st.range = rr[1];
      st.win = null;
      history.replaceState(null, '', location.pathname + location.search + '#/indices');
    }
    if (!X.indexes[st.view]) st.view = order[0];
    const today = fmt.etDate();
    const qOf = (k) => X.indexes[k].q || {};

    const tiles = h('div', { class: 'tiles ytiles', role: 'group', 'aria-label': 'Live index levels. Choose one to chart it.' });
    const viewSeg = h('div', { class: 'seg scroll', role: 'group', 'aria-label': 'Which index to chart' });
    const rangeSeg = h('div', { class: 'seg scroll', role: 'group', 'aria-label': 'Zoom: how much time to show' });
    const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Chart style' });
    const scaleSeg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Price scale' });
    const head = h('header'), chartBox = h('div'), notes = h('div', { class: 'eranote' }), lower = h('div');
    const chartCardEl = h('section', { class: 'card', style: { marginTop: '14px' } }, head,
      h('div', { class: 'ctrlrow' }, viewSeg),
      h('div', { class: 'ctrlrow' }, h('span', { class: 'lbl' }, 'Zoom'), rangeSeg, modeSeg, scaleSeg),
      chartBox,
      h('details', { class: 'data' }, h('summary', null, 'Where these numbers come from'), notes));
    let chart = null, isLog = false;

    function drawTiles() {
      MT.clear(tiles);
      for (const k of order) {
        const t = X.indexes[k], q = t.q || {}, f = t.fut;
        const dayTxt = q.session === today ? 'today' : `on ${fmt.md(q.session)}`;
        const b = h('button', { type: 'button', class: 'tile', 'aria-pressed': String(st.view === k) },
          h('div', { class: 'lab' }, INAME[k] || t.name),
          h('div', { class: 'val' }, q.last != null ? fmt.n(q.last, 2) : 'n/a'),
          h('div', { class: 'sub' }, `${pctTxt(q.chg_pct)} (${ptsTxt(q.chg)}) ${dayTxt} · this year ${pctTxt(q.ytd, 1)}`),
          h('div', { class: 'meta' }, f && f.price != null
            ? `${f.symbol.replace('=F', '')} futures ${fmt.n(f.price, 2)} (${pctTxt(f.chg_pct)})${f.time ? ', ' + fmt.et(f.time) : ''}`
            : `${IALSO[k] || t.symbol}, ${q.time ? fmt.et(q.time) : fmt.md(q.session) + ' close'}`));
        b.addEventListener('click', () => { st.view = k; drawAll(); chartCardEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
        tiles.append(b);
      }
    }
    function drawViewSeg() {
      MT.clear(viewSeg);
      for (const k of order) {
        const b = h('button', { type: 'button', 'aria-pressed': String(st.view === k) }, INAME[k] || k);
        b.addEventListener('click', () => { st.view = k; drawAll(); });
        viewSeg.append(b);
      }
    }
    function drawModeSeg() {
      MT.clear(modeSeg);
      for (const [l, v] of [['Line', 'line'], ['Candles', 'candles']]) {
        const b = h('button', { type: 'button', 'aria-pressed': String(st.mode === v) }, l);
        b.addEventListener('click', () => {
          st.mode = v;
          for (const x of modeSeg.children) x.setAttribute('aria-pressed', String(x === b));
          if (chart) chart.setMode(v);
          drawHead();
        });
        modeSeg.append(b);
      }
    }
    function drawScaleSeg() {
      MT.clear(scaleSeg);
      for (const [l, v] of [['Linear', 'lin'], ['Log', 'log']]) {
        const on = st.scale === 'auto' ? (v === 'log') === isLog : st.scale === v;
        const b = h('button', { type: 'button', 'aria-pressed': String(on),
          title: v === 'log' ? 'Log scale: a 10% move looks the same size anywhere in history' : 'Linear scale: equal point moves look the same size' }, l);
        b.addEventListener('click', () => { st.scale = v; if (chart) chart.setScale(v); drawScaleSeg(); drawHead(); });
        scaleSeg.append(b);
      }
    }
    function drawHead() {
      MT.clear(head);
      const t = X.indexes[st.view];
      head.append(h('h2', null, t.name),
        h('div', { class: 'sub' }, `Index points${isLog ? ' on a log scale, where a 10% move looks the same size in any year' : ''}. ${st.mode === 'line' ? 'Closing levels as a line.' : 'Each candle runs from the first level of its period to the last; the wick shows the high and low.'} Drag the chart, or the strip under it, to move through time.`),
        st.mode === 'line' ? '' : h('div', { class: 'legend', style: { marginTop: '6px' } },
          h('span', null, h('i', { class: 'key cup', 'aria-hidden': 'true' }), 'Rose (hollow blue)'),
          h('span', null, h('i', { class: 'key cdn', 'aria-hidden': 'true' }), 'Fell (filled red)')));
    }
    function drawRange(ext, intraday) {
      MT.clear(rangeSeg);
      for (const [label, r] of YRANGES) {
        const ok = yRangeOk(r, ext, intraday);
        const b = h('button', { type: 'button', 'aria-pressed': String(st.range === r), disabled: !ok,
          title: ok ? null : (r === 'd1' || r === 'd5') ? 'No intraday data right now' : 'Longer than this index’s history' }, label);
        b.addEventListener('click', () => {
          st.range = r; st.win = null;
          for (const x of rangeSeg.children) x.setAttribute('aria-pressed', String(x === b));
          const w = yWindow(r, chart.extent(), qOf(st.view));
          chart.setWindow(w[0], w[1]);
        });
        rangeSeg.append(b);
      }
    }
    function drawNotes() {
      MT.clear(notes);
      const t = X.indexes[st.view];
      if (t.start_note) notes.append(h('div', null, h('b', null, 'Start: '), t.start_note));
      for (const e of (t.eras || []).slice().sort((a, b) => a[0].localeCompare(b[0]))) notes.append(h('div', null, h('b', null, `${yearOf(e[0])}–${yearOf(e[1])}: `), e[2] + '.'));
      notes.append(h('div', null, h('b', null, 'Latest: '), `${t.source}${t.ohlc_from ? `; opens, highs and lows from ${fmt.mdy(t.ohlc_from)}` : ''}. Levels are not adjusted for inflation and leave out dividends.`));
    }
    function makeChart() {
      MT.clear(chartBox);
      const t = X.indexes[st.view];
      const onWindow = (w) => { st.win = w; st.range = null; for (const x of rangeSeg.children) x.setAttribute('aria-pressed', 'false'); };
      chart = MT.chart.candles({ tiers: t, name: t.name, fmt: (v) => fmt.n(v, 2), axisFmt: (v, dp) => fmt.n(v, dp), mode: st.mode, scale: st.scale,
        eras: t.eras, gaps: t.gaps, onWindow, change: (c, p) => `${ptsTxt(c - p)} (${pctTxt((c / p - 1) * 100)})`,
        onScale: (lg) => { if (lg !== isLog) { isLog = lg; drawScaleSeg(); drawHead(); } } });
      chartBox.append(chart.el);
      const ext = chart.extent(), intraday = hasIntraday(t);
      if (st.range != null && !yRangeOk(st.range, ext, intraday)) st.range = 'all';
      const w = st.range == null && st.win ? st.win : yWindow(st.range ?? 'all', ext, qOf(st.view));
      chart.setWindow(w[0], w[1]);
      drawRange(ext, intraday);
    }
    function fallsCard(k) {
      const t = X.indexes[k], rows = (t.falls || []).slice().reverse();
      return MT.card('Falls of 20% or more from a record', `Each time the ${INAME[k]} closed 20% or more below its record close: the record, the lowest close before a new record, and when it got back. ${rows.length} since ${String(t.first).slice(0, 4)}.`,
        rows.length ? MT.table([
          { label: 'Record', render: (f) => h('div', { class: 'name tight' }, fmt.mdy(f.peak), h('small', null, fmt.n(f.peak_v, 2))), sort: (f) => f.peak },
          { label: 'Lowest', render: (f) => h('div', { class: 'name tight' }, fmt.mdy(f.low), h('small', null, `${fmt.n(f.low_v, 2)}, ${spanTxt(f.months_down)} later`)), sort: (f) => f.low },
          { label: 'Fall', render: (f) => h('strong', null, fmt.n(f.fall, 1) + '%'), sort: (f) => f.fall },
          { label: 'Back at record', render: (f) => f.back ? h('div', { class: 'name tight' }, fmt.mdy(f.back), h('small', null, `${spanTxt(f.months_back)} after the record`)) : h('span', { class: 'muted' }, 'Not yet'), sort: (f) => f.back || '9999' },
        ], rows, { caption: `Falls of 20% or more in the ${INAME[k]}` }) : h('p', { class: 'small muted' }, 'None in this record.'),
        MT.source(k === 'SPX' ? 'Before 1928 the record is monthly averages, so falls then are measured month to month. ' : '', 'Levels are not adjusted for inflation and leave out dividends.'));
    }
    function yearsCard(k) {
      const t = X.indexes[k], all = (t.years || []).slice().reverse();
      const yNow = Number(String(qOf(k).session || '').slice(0, 4));
      let showAll = false;
      const body = h('div');
      const draw = () => {
        MT.clear(body);
        body.append(MT.table([
          { label: 'Year', render: (r) => r[0] === yNow ? `${r[0]} so far` : String(r[0]), sort: (r) => r[0] },
          { label: 'Close', render: (r) => fmt.n(r[1], 2), sort: (r) => r[1] },
          { label: 'Change', render: (r) => pctTxt(r[2], 1), sort: (r) => r[2] },
        ], showAll ? all : all.slice(0, 20), { caption: `${INAME[k]} by year` }),
        all.length > 20 ? h('button', { type: 'button', class: 'btn', style: { marginTop: '8px' }, onclick: () => { showAll = !showAll; draw(); } },
          showAll ? 'Show the latest 20 years' : `Show all ${all.length} years`) : null);
      };
      draw();
      return MT.card(`${INAME[k]} year by year`, `The last close of each year and the change from the year before.${k === 'SPX' ? ' Before 1928, December averages.' : ''}`, body);
    }
    function drawLower() {
      MT.clear(lower);
      lower.append(h('div', { class: 'grid cols-2', style: { marginTop: '14px' } }, fallsCard(st.view), yearsCard(st.view)));
    }
    function drawAll() {
      drawTiles(); drawViewSeg(); drawModeSeg(); makeChart(); drawScaleSeg(); drawHead(); drawNotes(); drawLower();
    }
    const about = MT.card('About the data', null, h('details', { class: 'data' }, h('summary', null, 'Sources, how the records are joined, and how to move through the chart'),
      h('ul', { class: 'method' },
        h('li', null, 'Live levels: the S&P 500 (^GSPC), the Dow Jones Industrial Average (^DJI), the Nasdaq Composite (^IXIC) and the Nasdaq-100 (^NDX) from Yahoo Finance, delayed, with 5-minute candles for the latest session and 30-minute candles for the last five. Index futures (ES, YM, NQ) trade nearly around the clock, so they move before and after stock market hours.'),
        h('li', null, 'The Dow, the DJI, the DJIA and YM are one index: DJI is its ticker, DJIA its initials, and YM the futures contract on it.'),
        h('li', null, 'The Dow before 1992: daily closes from MeasuringWorth (Samuel H. Williamson, “Daily Closing Value of the Dow Jones Average, 1885 to Present”), used with credit for non-profit educational use. Before December 1914 its figures are scaled to join the 20-stock average of 1916, so the first published close, 40.94 on May 26, 1896, shows here as 31.58. The stock exchange was closed from July 31 to December 11, 1914.'),
        h('li', null, 'The S&P 500 before December 1927: monthly averages of daily closes from Robert Shiller’s data (Yale), which uses the Cowles Commission’s stock index before 1926. From 1928 to 1957 the daily figures are Standard & Poor’s 90-stock index; the 500-stock index began on March 4, 1957.'),
        h('li', null, 'Where only closing levels exist (the Dow before 1992, the S&P before 1962, the Nasdaq Composite before October 1984), a daily candle runs from one close to the next and has no wicks.'),
        h('li', null, 'On spans longer than 15 years the chart uses a log scale by itself, so a 10% move looks the same size in 1900 and today. Pick Linear or Log to choose yourself.'),
        h('li', null, 'To move through history, drag the chart sideways (swipe on a phone) or drag the strip under it; drag the strip’s edges, or use − and +, to zoom. On a computer, Shift with the mouse wheel moves the chart and Ctrl with the wheel zooms.')),
      MT.source('Sources: ', MT.link('Yahoo Finance', 'https://finance.yahoo.com/quote/%5EGSPC/'), ', ', MT.link('MeasuringWorth', 'https://www.measuringworth.com/DJA/'), ', ',
        MT.link('Robert Shiller’s data', 'http://www.econ.yale.edu/~shiller/data.htm'), '.')));
    root.append(tiles, chartCardEl, lower, h('div', { style: { marginTop: '14px' } }, about), footNote());
    drawAll();
  };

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
  // the names to watch, by kind of lender or borrower; each group says why it is on the list
  const CREDIT_WATCH = [
    ['Private-credit lenders (BDCs)', 'They lend to mid-size companies, mostly at floating rates. Their shares trade every day, so they often move before the loans are marked down.',
      ['ARCC', 'OBDC', 'BXSL', 'FSK', 'MAIN', 'GBDC', 'HTGC', 'BIZD']],
    ['Private-credit managers', 'The largest managers of private-credit funds. Their shares reflect fees, fund flows and investors’ appetite for private loans.',
      ['APO', 'ARES', 'BX', 'KKR', 'OWL']],
    ['Banks', 'The two largest US lenders, three regional banks whose loan troubles sent bank stocks lower in 2024 and 2025, and two bank-stock funds.',
      ['JPM', 'BAC', 'WAL', 'ZION', 'FLG', 'KRE', 'KBE']],
    ['Bond and loan funds', 'Funds holding high-yield bonds, investment-grade bonds and leveraged loans. Their prices fall when spreads widen or rates rise.',
      ['HYG', 'JNK', 'LQD', 'BKLN']],
    ['Big AI borrowers', 'Companies borrowing heavily, through bonds, loans and leases, to build AI data centers.',
      ['ORCL', 'CRWV', 'META']],
  ];
  const CREDIT_SYMS = new Set(CREDIT_WATCH.flatMap((g) => g[2]));
  const ptTxt = (v, dp = 2) => v == null ? 'n/a' : fmt.n(v, dp) + ' pt';
  const sptTxt = (v, dp = 2) => v == null ? 'n/a' : `${v > 0 ? '+' : v < 0 ? '−' : '±'}${fmt.n(Math.abs(v), dp)} pt`;
  const shareTxt = (k, n) => n ? `${k} (${Math.round((k / n) * 100)}%)` : 'n/a';
  const monTxt = (m) => fmt.my(m.length === 7 ? m + '-01' : m);

  // each measure lands on one side by a fixed rule; nothing is weighted or added up
  function creditSides(d, CH) {
    const strain = [], calm = [];
    const put = (isStrain, yes, no) => (isStrain ? strain : calm).push(isStrain ? yes : no);
    const yr = (id, label) => {
      const s = ser(id);
      if (!s || s.value == null || !s.chg_1y) return;
      const now = sval(s), was = sval(s, s.value - s.chg_1y);
      put(s.chg_1y > 0, `${label} rose to ${now} from ${was} a year earlier.`, `${label} fell to ${now} from ${was} a year earlier.`);
    };
    yr('BAMLH0A0HYM2', 'The high-yield bond spread');
    yr('BAMLH0A3HYC', 'The CCC bond spread');
    yr('BAMLC0A0CM', 'The investment-grade bond spread');
    const b = CH.baa10;
    if (b && b.now !== b.median) {
      const t = `The Baa–Treasury spread, ${ptTxt(b.now)} in ${monTxt(b.month)}, is ${b.now > b.median ? 'above' : 'below'} its median since ${b.first.slice(0, 4)} (${ptTxt(b.median)}).`;
      put(b.now > b.median, t, t);
    }
    const sl = ser('DRTSCILM');
    if (sl && sl.value) {
      put(sl.value > 0, `More banks tightened business-loan standards than eased them: net ${fmt.n(sl.value, 1)}% in the ${fmt.period(sl.date, 'Q')} Fed survey.`,
        `More banks eased business-loan standards than tightened them: net ${fmt.n(-sl.value, 1)}% in the ${fmt.period(sl.date, 'Q')} Fed survey.`);
    }
    yr('DRCCLACBS', 'Credit-card delinquency');
    yr('DRCRELEXFACBS', 'Commercial real estate delinquency');
    yr('DRBLACBS', 'Business-loan delinquency');
    const st = ser('STLFSI4');
    if (st && st.value) put(st.value > 0, `The St. Louis Fed stress index reads ${fmt.n(st.value, 2)}, above zero (zero is normal).`,
      `The St. Louis Fed stress index reads ${fmt.n(st.value, 2)}, below zero (zero is normal).`);
    const nf = ser('NFCI');
    if (nf && nf.value) put(nf.value > 0, `The Chicago Fed conditions index reads ${fmt.n(nf.value, 2)}: tighter than average (zero is average).`,
      `The Chicago Fed conditions index reads ${fmt.n(nf.value, 2)}: looser than average (zero is average).`);
    const y = Number(d.meta.today_et.slice(0, 4));
    const nNow = d.failures.filter((f) => f.closed.startsWith(String(y))).length, nPrev = d.failures.filter((f) => f.closed.startsWith(String(y - 1))).length;
    if (nNow !== nPrev) {
      const t = `${nNow} US bank failure${nNow === 1 ? '' : 's'} so far in ${y}, against ${nPrev} in all of ${y - 1}.`;
      put(nNow > nPrev, t, t);
    }
    const pc = d.baskets.privcredit;
    if (pc && pc.dd != null) put(pc.dd <= -20, `Private-credit stocks (a basket of 10) are ${fmt.n(-pc.dd, 0)}% below their ${fmt.mdy(pc.peak)} peak.`,
      `Private-credit stocks (a basket of 10) are within 20% of their ${fmt.mdy(pc.peak)} peak (${fmt.spct(pc.dd, 0)}).`);
    const kre = mk('KRE');
    if (kre && kre.off_peak != null) put(kre.off_peak <= -20, `Regional bank stocks (KRE) are ${fmt.n(-kre.off_peak, 0)}% below their ${fmt.mdy(kre.peak_date)} peak.`,
      `Regional bank stocks (KRE) are within 20% of their ${fmt.mdy(kre.peak_date)} peak (${fmt.spct(kre.off_peak, 0)}).`);
    return { strain, calm };
  }

  function sidesCard(d, CH) {
    const s = creditSides(d, CH);
    const col = (title, list) => h('div', null, h('h3', null, `${title} (${list.length})`),
      list.length ? h('ul', { class: 'method' }, list.map((x) => h('li', null, x))) : h('p', { class: 'small muted' }, 'None by these rules.'));
    return MT.card('Both sides', 'Each measure lands on one side by a fixed rule. Nothing is weighted or added up into a call.',
      h('div', { class: 'sides' }, col('Signs of strain', s.strain), col('Signs of calm', s.calm)),
      h('details', { class: 'data' }, h('summary', null, 'The rules'), h('ul', { class: 'method' },
        h('li', null, 'Bond spreads and delinquency rates: higher than a year earlier counts as strain; lower counts as calm.'),
        h('li', null, 'Baa minus the 10-year Treasury: above its median since 1953 is strain; below is calm.'),
        h('li', null, 'Fed bank lending survey: more banks tightening than easing is strain; more easing is calm.'),
        h('li', null, 'Stress indexes: above zero (tighter than normal) is strain; below zero is calm.'),
        h('li', null, 'Bank failures: more so far this year than in all of last year is strain; fewer is calm.'),
        h('li', null, 'Regional bank and private-credit stocks: 20% or more below their peak is strain; closer to it is calm.'))));
  }

  function followCard(CH) {
    const one = (o, label) => !o ? null : h('div', { class: 'histblock' },
      h('h3', null, label),
      h('p', { class: 'small' }, `${ptTxt(o.now)} in ${monTxt(o.month)} (monthly average), higher than ${fmt.n(o.pct, 0)}% of months since ${o.first.slice(0, 4)}. `
        + `Median ${ptTxt(o.median)}; highest ${ptTxt(o.high[1])} in ${monTxt(o.high[0])}; lowest ${ptTxt(o.low[1])} in ${monTxt(o.low[0])}. `
        + `Months counted: those within ${fmt.n(o.band, 2)} pt of ${ptTxt(o.now)}.`),
      MT.table([
        { label: 'Later', render: (a) => `${a.months} months`, cls: 'l' },
        { label: 'Months alike', render: (a) => h('div', { class: 'name tight' }, String(a.n), h('small', null, `${a.episodes} stretches`)) },
        { label: 'Wider', render: (a) => shareTxt(a.wider, a.n) },
        { label: 'Narrower', render: (a) => shareTxt(a.narrower, a.n) },
        { label: 'Middle change', render: (a) => sptTxt(a.median) },
        { label: '1 in 10 to 9 in 10', render: (a) => `${sptTxt(a.p10)} to ${sptTxt(a.p90)}`, hideSm: true },
        { label: 'Biggest widening', render: (a) => h('div', { class: 'name tight' }, sptTxt(a.widest[1]), h('small', null, `from ${monTxt(a.widest[0])}`)), hideSm: true },
      ], (o.after || []).filter((a) => a.n), { caption: `What followed months like the latest: ${label}` }));
    if (!CH.baa10 && !CH.baa_aaa) return MT.card('What followed similar spreads', null, h('div', { class: 'empty' }, 'The long spread history has not loaded yet.'));
    return MT.card('What followed similar spreads', 'Every past month whose spread was close to the latest one, and what the spread did 3 and 12 months later. Counts from history, not a forecast.',
      one(CH.baa10, `Baa corporate bonds minus the 10-year Treasury, since ${(CH.baa10 || {}).first?.slice(0, 4)}`),
      one(CH.baa_aaa, `Baa minus Aaa corporate bonds, since ${(CH.baa_aaa || {}).first?.slice(0, 4)}`),
      MT.source('Wider or narrower means a change of more than 0.05 pt. Neighboring months overlap, so the number of separate stretches is shown too. Source: FRED (Moody’s ',
        MT.link('BAA', 'https://fred.stlouisfed.org/series/BAA'), ' and ', MT.link('AAA', 'https://fred.stlouisfed.org/series/AAA'), ' corporate bond yields, ',
        MT.link('GS10', 'https://fred.stlouisfed.org/series/GS10'), ').'));
  }

  function creditSoonCard(d) {
    const now = Date.now();
    const isPast = (e) => (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) < now;
    const list = (d.calendar || []).filter((e) => !isPast(e) && (e.decision || /^Fed rate decision|SLOOS|SCOOS|^Beige Book|^Fed meeting minutes/.test(e.title)
      || (e.kind === 'earnings' && CREDIT_SYMS.has(e.sym)))).slice(0, 8);
    return MT.card('Coming up for credit', 'Fed decisions and minutes, the Fed’s bank lending surveys, and earnings of the names to watch.',
      list.length ? h('div', { class: 'list' }, list.map(eventRow)) : h('div', { class: 'empty' }, 'Nothing scheduled in the next four months.'),
      MT.source('Fed dates: ', MT.link('Federal Reserve calendar', FED_CAL), '.'));
  }

  function watchCard(d) {
    const flags = d.filings && d.filings.enabled ? (d.filings.flags || []) : [];
    const pointsOf = (m) => {
      const out = [];
      if (m.off_peak != null && m.off_peak <= -20) out.push(`${fmt.n(-m.off_peak, 0)}% below its peak`);
      if (m.m1 != null && m.m1 <= -10) out.push(`Down ${fmt.n(-m.m1, 0)}% in a month`);
      if (m.up_from_low != null && m.off_peak != null && m.off_peak <= -10 && m.up_from_low < 3) out.push('Near its low since the peak');
      if (m.above200 === false) out.push('Below its 200-day average');
      for (const x of flags) if (x.ticker === m.sym) out.push(`SEC ${x.form}, ${fmt.md(x.date)}`);
      return out;
    };
    const all = CREDIT_WATCH.flatMap((g) => g[2]).map(mk).filter(Boolean);
    const n20 = all.filter((m) => m.off_peak != null && m.off_peak <= -20).length;
    const n10 = all.filter((m) => m.m1 != null && m.m1 <= -10).length;
    const nb = all.filter((m) => m.above200 === false).length;
    const blocks = CREDIT_WATCH.map(([title, why, syms]) => {
      const rows = syms.map(mk).filter(Boolean).map((m) => ({ m, p: pointsOf(m) })).sort((a, b) => (a.m.off_peak ?? 0) - (b.m.off_peak ?? 0));
      if (!rows.length) return null;
      return h('div', { class: 'watchgroup' }, h('h3', null, title), h('p', { class: 'small muted' }, why),
        MT.table([
          { label: 'Name', render: (r) => h('div', { class: 'name' }, r.m.name, h('small', null, r.m.sym)), cls: 'l wrap' },
          { label: 'Price', render: (r) => fmt.price(r.m.price, r.m.currency), sort: (r) => r.m.price },
          { label: 'Today', render: (r) => fmt.spct(r.m.day, 1), sort: (r) => r.m.day },
          { label: '1 month', render: (r) => fmt.spct(r.m.m1, 1), sort: (r) => r.m.m1, hideSm: true },
          { label: 'From peak', render: (r) => h('div', { class: 'name tight' }, fmt.spct(r.m.off_peak, 0), h('small', null, fmt.mdy(r.m.peak_date))), sort: (r) => r.m.off_peak },
          { label: 'Watch points', render: (r) => r.p.length ? h('span', { class: 'tagrow' }, r.p.map((x) => h('span', { class: 'tag' }, x))) : h('span', { class: 'muted' }, 'None'),
            cls: 'l wrap', sort: (r) => r.p.length },
        ], rows, { caption: `Names to watch: ${title}` }));
    });
    return MT.card(null, `${all.length} names. ${n20} are 20% or more below their peak, ${n10} fell 10% or more in the past month, and ${nb} trade below their 200-day average. Watch points come from fixed rules; they are not ratings.`,
      ...blocks,
      MT.source('Prices: Yahoo Finance, delayed. ', flags.length || (d.filings && d.filings.enabled) ? ['Filings: ', MT.link('SEC EDGAR', 'https://www.sec.gov/edgar/search/'), '.'] : 'The SEC filings check is off, so late-filing notices are not shown.'));
  }

  P.credit = async function (root) {
    await MT.need('charts_macro', 'charts_markets');
    const re = () => MT.app.rerender();
    const yrs = getRange('macro', 5);
    const d = L();
    const CH = d.credit_hist || {};
    const CL = (MT.state.charts_macro || {}).credit_long || {};
    const thisYear = d.failures.filter((f) => f.closed.slice(0, 4) === d.meta.today_et.slice(0, 4));
    const pc = d.baskets.privcredit || {};
    const kre = mk('KRE');
    const b10 = CH.baa10;
    root.append(pageHead('Credit markets', 'What lenders charge, how many loans are going bad, bank failures, private credit, and the names to watch. Facts and history only: no forecast.'),
      h('div', { class: 'tiles' }, ftile('BAMLH0A0HYM2', 'High-yield bond spread'), ftile('BAMLH0A3HYC', 'CCC bond spread'), ftile('BAMLC0A0CM', 'Investment-grade spread'),
        b10 ? stile('Baa bonds minus 10-year Treasury', ptTxt(b10.now), `${monTxt(b10.month)} average · higher than ${fmt.n(b10.pct, 0)}% of months since ${b10.first.slice(0, 4)}`, 'FRED (Moody’s)') : null,
        ftile('DRTSCILM', 'Banks tightening loan standards'), ftile('DRCRELEXFACBS', 'Commercial real estate delinquency'),
        tile(d.tiles.find((t) => t.key === 'failures')),
        kre ? stile('Regional bank stocks (KRE)', fmt.spct(kre.off_peak, 0), `from ${fmt.mdy(kre.peak_date)} peak · ${fmt.spct(kre.day, 1)} today`, 'Yahoo Finance') : null,
        stile('Private-credit stocks', fmt.spct(pc.dd, 0), `basket of 10 managers and lenders, from ${fmt.mdy(pc.peak)} peak`, 'Yahoo Finance')),
      h('h2', { class: 'section-title' }, 'Outlook: what the data and history show'),
      h('p', { class: 'small muted', style: { marginTop: '-4px' } }, 'No one knows where credit goes next. Below: where each measure stands on either side, what followed similar spreads in the past, what banks report in the Fed’s survey, and what is scheduled.'),
      h('div', { class: 'grid cols-2' }, sidesCard(d, CH), creditSoonCard(d)),
      h('div', { class: 'grid cols-2', style: { marginTop: '14px' } }, followCard(CH),
        chartCard('Banks tightening business-loan standards', 'Net share of banks tightening standards on loans to large and mid-size companies, from the Fed’s quarterly Senior Loan Officer survey. Above zero: more banks tightening than easing.',
          seriesLine([{ id: 'DRTSCILM', name: 'Net share of banks tightening', short: 'Tightening' }],
            { years: 10, zero: true, fmt: (v) => fmt.n(v, 1) + '%', axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Banks tightening business-loan standards' }), fredFoot('DRTSCILM'))),
      h('h2', { class: 'section-title' }, 'Names to watch'),
      watchCard(d),
      h('h2', { class: 'section-title' }, 'Spreads, loans and stress'),
      rangeRow('macro', [['1Y', 1], ['5Y', 5], ['10Y', 10]], 5, re),
      h('div', { class: 'grid cols-2' },
        chartCard('Corporate bond spreads', 'Percentage points of extra yield over Treasuries (ICE BofA indexes). Wider means lenders see more risk. FRED keeps about three years of these.',
          seriesLine([{ id: 'BAMLH0A3HYC', name: 'CCC and lower', short: 'CCC' }, { id: 'BAMLH0A0HYM2', name: 'High yield', short: 'HY' }, { id: 'BAMLC0A0CM', name: 'Investment grade', short: 'IG' }],
            { years: yrs, zero: true, fmt: (v) => fmt.n(v, 2) + ' pt', axisFmt: (v, dp) => fmt.n(v, dp), label: 'Corporate bond spreads' }), fredFoot('BAMLH0A3HYC', 'BAMLH0A0HYM2', 'BAMLC0A0CM')),
        chartCard('Credit spreads since 1919', 'Monthly averages, percentage points. Baa minus Aaa is the gap between the lowest and highest investment grades; Baa minus the 10-year Treasury starts in 1953.',
          MT.chart.line({ series: [{ name: 'Baa minus 10-year Treasury', short: 'Baa−10Y', rows: CL.baa10 || [], slot: 1 }, { name: 'Baa minus Aaa', short: 'Baa−Aaa', rows: CL.baa_aaa || [], slot: 2 }],
            fmt: (v) => fmt.n(v, 2) + ' pt', axisFmt: (v, dp) => fmt.n(v, dp), zero: true, label: 'Corporate bond spreads since 1919' }),
          MT.source('Source: FRED (Moody’s ', MT.link('BAA', 'https://fred.stlouisfed.org/series/BAA'), ', ', MT.link('AAA', 'https://fred.stlouisfed.org/series/AAA'), ', ',
            MT.link('GS10', 'https://fred.stlouisfed.org/series/GS10'), ').')),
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
        'From the FDIC. Size and estimated cost to the deposit insurance fund appear once the FDIC publishes them, usually weeks later.',
        MT.table([
          { label: 'Bank', render: (f) => h('div', { class: 'name' }, f.bank, h('small', null, `${f.city}, ${f.state}`)) },
          { label: 'Closed', render: (f) => fmt.mdy(f.closed), sort: (f) => f.closed },
          { label: 'Total assets', render: (f) => f.assets_k != null ? fmt.big(f.assets_k * 1000) : 'pending', sort: (f) => f.assets_k },
          { label: 'Deposits', render: (f) => f.deposits_k != null ? fmt.big(f.deposits_k * 1000) : 'pending', hideSm: true },
          { label: 'Est. cost to FDIC', render: (f) => f.cost_k != null ? fmt.big(f.cost_k * 1000) : 'pending', sort: (f) => f.cost_k },
          { label: 'Acquired by', render: (f) => f.acquirer || h('span', { class: 'muted' }, 'n/a'), cls: 'l wrap', hideSm: true },
        ], d.failures, { caption: 'US bank failures, last three years' }),
        MT.source('Source: ', MT.link('FDIC BankFind', 'https://banks.data.fdic.gov/bankfind-suite/failures'), ' and the ', MT.link('failed bank list', 'https://www.fdic.gov/bank-failures/failed-bank-list'), '.')),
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
      MT.card(null, 'Click a column to sort. "From 3-yr peak" compares today’s price with the highest close in the last three years (or since listing).', marketTable(AI_WIDE, { caption: 'AI ecosystem stocks', earn: true })),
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
      MT.card(null, 'Next report dates marked “Est.” are estimates.', marketTable([...MEMORY, '^SOX', 'SMH', 'NVDA', 'AMD', 'TSM', 'AVGO', 'ASML'], { caption: 'Memory and chip stocks', earn: true })),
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

  /* ------------------------------------------------------------ 150-year lens */
  const SIGNED = new Set(['mom12', 'dd', 'earn', 'real', 'curve']);
  function lensVal(meas, v) {
    if (v == null || !isFinite(v)) return 'n/a';
    if (meas.unit === 'x') return fmt.n(v, meas.dp);
    if (meas.unit === 'pt') return `${v > 0 ? '+' : ''}${fmt.n(v, meas.dp)} pt`;
    return SIGNED.has(meas.key) ? fmt.spct(v, meas.dp) : fmt.pct(v, meas.dp);
  }
  const offTxt = (k) => k === 0 ? 'that month' : `${k > 0 ? '+' : '−'}${Math.abs(k)} mo`;
  const outTxt = (v) => v == null ? h('span', { class: 'muted' }, 'not yet') : MT.delta(v, 1);

  function lensSection(X) {
    const st = MT.state.lensUi || (MT.state.lensUi = { pick: null });
    const all = [...X.matches.map((m, i) => ({ ...m, kind: 'match', rank: i + 1 })), ...X.peaks.map((p) => ({ ...p, kind: 'peak' }))];
    if (!all.some((p) => p.month === st.pick)) st.pick = X.matches[0].month;
    const meas = [...X.measures, ...X.extras];
    const m0 = X.matches[0];
    const lower12 = X.matches.filter((m) => m.out.r12 != null && m.out.r12 < 0).length, known12 = X.matches.filter((m) => m.out.r12 != null).length;
    const lede = h('p', { class: 'lede' },
      `On five measures (valuation, the long-term interest rate, inflation, the S&P 500’s 12-month change and its distance from its record), the month most like ${X.label} since ${X.pool.from.slice(0, 4)} is ${m0.label}. `,
      `${known12 ? `Of the ${X.k} closest matches, ${lower12} ${lower12 === 1 ? 'was' : 'were'} lower 12 months later and ${known12 - lower12} higher` : ''}${known12 < X.k ? ` (${X.k - known12} too recent to know)` : ''}. `,
      `Valuation today ranks in the ${fmt.ord(X.pct.cape)} percentile of all months since ${X.pool.from.slice(0, 4)}.`);

    const chipsBox = h('div');
    const body = h('div');
    function chipRow(title, list) {
      return h('div', { style: { marginBottom: '8px' } }, h('div', { class: 'small muted', style: { marginBottom: '4px' } }, title),
        h('div', { class: 'chips', role: 'group', 'aria-label': title }, list.map((p) => {
          const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(st.pick === p.month) },
            p.kind === 'match' ? p.label : (p.title || p.label).replace(/^The /, ''), h('small', null, p.kind === 'match' ? `#${p.rank}` : p.label));
          b.addEventListener('click', () => { st.pick = p.month; drawChips(); drawBody(); });
          return b;
        })));
    }
    function drawChips() {
      MT.clear(chipsBox);
      chipsBox.append(chipRow(`Closest matches to ${X.label}, closest first`, all.filter((p) => p.kind === 'match')),
        chipRow('Famous market peaks, for comparison', all.filter((p) => p.kind === 'peak')));
    }
    function evList(list) {
      if (!list || !list.length) return h('p', { class: 'small muted' }, 'No listed events in this stretch.');
      return h('ul', { class: 'evlist' }, list.map((e) => h('li', null, h('span', { class: 'off' }, offTxt(e.offset)), h('span', null, h('strong', null, e.label + ': '), e.text))));
    }
    function drawBody() {
      MT.clear(body);
      const p = all.find((x) => x.month === st.pick) || all[0];
      const name = p.title ? `${p.label} (${p.title.replace(/^The /, 'the ')})` : p.label;
      const rows = meas.map((ms) => ({ ms, now: X.now[ms.key], then: p.values[ms.key], core: X.measures.includes(ms) }));
      const table = MT.table([
        { label: 'Measure', cls: 'l wrap', render: (r) => h('div', { class: 'name' }, r.ms.label, h('small', null, r.core ? 'used for matching' : 'for context')) },
        { label: X.label, render: (r) => h('strong', null, lensVal(r.ms, r.now)) },
        { label: p.label, render: (r) => h('strong', null, lensVal(r.ms, r.then)) },
        { label: 'Today’s rank', render: (r) => r.core && X.pct[r.ms.key] != null ? MT.pctBar(X.pct[r.ms.key]) : h('span', { class: 'muted' }, '–'), hideSm: true },
      ], rows, { stack: false, caption: `${X.label} compared with ${p.label}` });
      const O = p.out || {};
      const outs = h('div', { class: 'outs' }, [['1 month later', O.r1], ['3 months later', O.r3], ['12 months later', O.r12], ['3 years later', O.r36],
        ['Worst point within 3 years', O.worst36], ['Best point within 3 years', O.best36]].map(([l, v]) =>
        h('div', null, h('div', { class: 'lab' }, l), h('div', { class: 'val' }, v == null ? h('span', { class: 'muted' }, 'not yet') : fmt.spct(v, 1)))));
      const cats = Array.from({ length: 2 * X.win + 1 }, (_, i) => { const k = i - X.win; return k === 0 ? '0' : `${k > 0 ? '+' : '−'}${Math.abs(k)}`; });
      const series = [{ name: `${X.label} (to date)`, short: 'Today', rows: X.today_path.map((v, i) => [cats[i], v]).filter((r) => r[1] != null), slot: 1 },
        { name: p.label, short: p.label, rows: p.path.map((v, i) => [cats[i], v]).filter((r) => r[1] != null), slot: 2 }];
      body.append(
        h('div', { class: 'vs' },
          MT.card(`${X.label} next to ${name}`, p.kind === 'match' ? `Match #${p.rank} of ${X.k}; distance ${fmt.n(p.distance, 2)} (0 would be identical).` : `A famous peak, shown for comparison; distance from today ${fmt.n(p.distance, 2)}.`,
            table),
          MT.card(`What happened after ${p.label}`, 'S&P 500 price change from that month’s average level (dividends not included).', outs,
            h('h3', { style: { marginTop: '14px' } }, `Events around ${p.label}`), evList(p.events))),
        h('div', { class: 'vs', style: { marginTop: '14px' } },
          chartCard(`The path: ${p.label} and today`, `S&P 500, indexed to 100 at the month (0). Months before (−) and after (+). Today’s line stops at ${X.label}.`,
            MT.chart.line({ series, cats, fmt: (v) => fmt.n(v, 1), axisFmt: (v, dp) => fmt.n(v, dp), refs: [{ y: 100, label: 'At the month' }], label: `S&P 500 path around ${p.label} and today` }),
            MT.source('Source: Robert Shiller’s monthly S&P 500 data (Yale), with Yahoo Finance for the latest months.')),
          MT.card(`Events around ${X.label}`, 'The last two years.', evList(X.today_events))));
    }
    drawChips();
    drawBody();
    const periods = [{ month: X.month, label: X.label, title: 'Today', values: X.now, out: {}, kind: 'today' }, ...all];
    const SHORTL = { cape: 'CAPE', rate: 'Long rate', infl: 'Inflation', mom12: '12-mo change', dd: 'Below record' };
    const pcol = (key) => { const ms = meas.find((x) => x.key === key); return { label: SHORTL[key] || ms.label, render: (r) => lensVal(ms, r.values[key]), sort: (r) => r.values[key], hideSm: key !== 'cape' }; };
    return [lede, MT.card('Pick a period to compare', null, chipsBox), h('div', { style: { height: '14px' } }), body,
      h('div', { style: { marginTop: '14px' } }, MT.card('Every period side by side', 'Today, the closest matches and the famous peaks. Changes are the S&P 500’s price from that month.',
        MT.table([
          { label: 'Period', render: (r) => h('div', { class: 'name' }, r.label, h('small', null, r.kind === 'today' ? 'today' : r.kind === 'match' ? `match #${r.rank}` : r.title)) },
          pcol('cape'), pcol('rate'), pcol('infl'), pcol('mom12'), pcol('dd'),
          { label: '12 mo later', render: (r) => r.kind === 'today' ? '–' : outTxt(r.out.r12), sort: (r) => r.out.r12 },
          { label: '3 yr later', render: (r) => r.kind === 'today' ? '–' : outTxt(r.out.r36), sort: (r) => r.out.r36 },
          { label: 'Worst in 3 yr', render: (r) => r.kind === 'today' ? '–' : (r.out.worst36 == null ? h('span', { class: 'muted' }, 'not yet') : fmt.spct(r.out.worst36, 1)), sort: (r) => r.out.worst36, hideSm: true },
        ], periods, { caption: 'Periods compared' })))];
  }

  function eqgdpSection(eg) {
    const E = MT.state.lens?.eqgdp;
    // the yearly readings before 1951 are left off the line, which is quarterly from then on
    const rows = (MT.state.charts_macro?.equity_gdp || []).filter((r) => r[0] >= '1951');
    if (!eg || !rows.length) return null;
    const marks = (E?.peaks || []).map((p) => ({ x: p.quarter, y: p.ratio, label: p.label.slice(-4) }));
    const facts = eqgdpFacts();
    const chart = chartCard('US stock-market value as a share of GDP',
      `Market value of US nonfinancial corporate equities divided by GDP, percent, quarterly since 1951. Latest ${fmt.n(eg.value, 0)}% (${fmt.q(eg.date)}). Dots mark past peaks.`,
      MT.chart.line({ series: [{ name: 'Equities / GDP', rows }], marks, fmt: (v) => fmt.n(v, 0) + '%', axisFmt: (v, dp) => fmt.n(v, dp) + '%', label: 'Corporate equities as a share of GDP, with past peaks marked' }),
      MT.source('Source: Federal Reserve Z.1 Financial Accounts via FRED (', MT.link('NCBEILQ027S', 'https://fred.stlouisfed.org/series/NCBEILQ027S'), ', ',
        MT.link('GDP', 'https://fred.stlouisfed.org/series/GDP'), '). The ratio has no 1929 equivalent.'));
    if (!E || !E.peaks.length) return chart;
    return h('div', null, chart, h('div', { style: { height: '14px' } }),
      MT.card('Past peaks in stocks against GDP, and what followed',
        'Each peak is the highest quarter within two years either side and was followed by a fall of 20% or more in the ratio. Picked with hindsight: these show what followed a peak, not how to spot one at the time.',
        facts ? h('div', { class: 'sides', style: { marginBottom: '12px' } },
          h('div', { class: 'side mini bear' }, h('div', { class: 'st' }, h('span', { class: 'ic', 'aria-hidden': 'true' }, '▼ '), 'The bearish reading'), h('p', { class: 'small' }, facts.bear,
            ` The deepest fall ranged from ${fmt.spct(facts.hi, 0)} to ${fmt.spct(facts.lo, 0)}.`)),
          facts.bull ? h('div', { class: 'side mini bull' }, h('div', { class: 'st' }, h('span', { class: 'ic', 'aria-hidden': 'true' }, '▲ '), 'The other side'), h('p', { class: 'small' }, facts.bull)) : null) : null,
        MT.table([
          { label: 'Peak', render: (p) => h('div', { class: 'name' }, p.label, h('small', null, `${fmt.n(p.ratio, 0)}% of GDP`)), sort: (p) => p.quarter },
          { label: 'Ratio low', render: (p) => h('div', { class: 'name' }, `${fmt.n(p.low_ratio, 0)}%`, h('small', null, `${p.low_ratio_label}, ${fmt.spct(p.ratio_drop, 0)}`)), sort: (p) => p.ratio_drop },
          { label: 'S&P 500 deepest fall in 3 years', render: (p) => h('strong', null, fmt.spct(p.spx_drop, 1)), sort: (p) => p.spx_drop },
          { label: 'Low reached', render: (p) => `${fmt.mdy(p.spx_low_day)}, ${p.months_to_low} mo later`, sort: (p) => p.months_to_low, hideSm: true },
        ], E.peaks.slice().reverse(), { caption: 'Past peaks in stocks as a share of GDP' }),
        MT.source(`The S&P 500 fall is measured from the close at the end of the peak quarter to the lowest close in the next three years. Today: ${fmt.n(E.now, 0)}% (${E.now_label})${E.is_record ? ', a record' : ''}.`)));
  }

  P.lens = async function (root) {
    await MT.need('charts_macro');
    try { await MT.need('lens'); } catch (e) { /* the comparison is left out without it */ }
    try { await MT.need('odds'); } catch (e) { /* the record-share note is left out without it */ }
    const d = L();
    const X = MT.state.lens;
    root.append(pageHead('The 150-year lens', 'Today next to every month since 1871: the closest matches, the famous peaks, the events around them and what happened next. History rhymes; it does not repeat.'));
    if (X && X.available !== false && X.matches && X.matches.length) root.append(...lensSection(X));
    else root.append(MT.card('Comparison not available yet', null, h('p', null, 'The monthly history since 1871 has not loaded yet. It appears after the next successful update.')));
    root.append(h('h2', { class: 'section-title' }, 'Stocks against the size of the economy'), eqgdpSection(d.equity_gdp),
      h('h2', { class: 'section-title' }, '1929 then, today now'),
      MT.card(null, null,
        MT.table([
          { label: 'Theme', render: (r) => r.theme },
          { label: 'Late 1920s', render: (r) => r.then, cls: 'l wrap' },
          { label: 'Today', render: (r) => h('span', null, r.now, r.live ? h('span', { class: 'live', title: 'Updates with the data' }, 'live') : null), cls: 'l wrap' },
        ], d.lens, { cls: 'lens', caption: '1920s compared with today' })),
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
      X && X.matches ? h('div', { style: { marginTop: '14px' } }, MT.card('How the lens works', null, h('ul', { class: 'method' },
        h('li', null, `Data: Robert Shiller’s monthly S&P 500 prices, earnings, consumer prices and long-term interest rate since ${fmt.my(X.first_month + '-01')} (Yale), with FRED and Yahoo Finance for the latest months. Like Shiller’s data, S&P 500 readings use monthly average prices, so they differ a little from month-end closes.`),
        h('li', null, `Matching: the five measures are put in standard units over every month from ${fmt.my(X.pool.from + '-01')} to ${fmt.my(X.pool.to + '-01')} (${X.pool.months.toLocaleString()} months). The ${X.k} closest months to today are the matches, at least ${X.sep_months} months apart, leaving out the last ${X.recent_months} months.`),
        h('li', null, 'CAPE is the S&P 500’s price divided by the 10-year average of inflation-adjusted earnings. Inflation is the 12-month change in consumer prices. The extra measures are for context and do not affect the matching.'),
        h('li', null, 'Famous peaks are shown whether or not they are close to today. Events come from a fixed list of dated public events in the app’s reference data.'),
        h('li', null, 'Five matches is a very small sample, and every era had its own rules, money and markets. Not investment advice.')))) : null,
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
  /* ------------------------------------------------------------ calendar views: month, week and year */
  const CV_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const CV_WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  // four colors at most, so every pair stays apart for color-blind readers; the rest fold into "Other dates"
  const CV_CATS = [['fed', 'Fed'], ['co', 'Earnings and companies'], ['data', 'Economic data'], ['other', 'Other dates']];
  const CV_ORDER = { fed: 0, co: 1, data: 2, other: 3 };
  const cvAdd = (s, n) => { const t = new Date(s + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const cvDow = (s) => new Date(s + 'T12:00:00Z').getUTCDay();
  const cvIso = (y, m, dd) => `${y}-${String(m + 1).padStart(2, '0')}-${String(dd).padStart(2, '0')}`;
  const cvDays = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  const cvCat = (e) => e.kind === 'fed' ? 'fed' : ['earnings', 'filing', 'supply'].includes(e.kind) ? 'co' : e.kind === 'data' ? 'data' : 'other';
  const cvClosed = (e) => e.kind === 'market' && /^US stock market closed/.test(e.title);
  const cvEarly = (e) => e.kind === 'market' && /^Early close/.test(e.title);
  const CV_SHORT = [[/^Consumer Price Index/, 'CPI'], [/^Employment Situation/, 'Jobs report'], [/^PCE inflation/, 'PCE inflation'], [/^GDP/, 'GDP'],
    [/^Producer Price Index/, 'PPI'], [/^Job openings/, 'Job openings'], [/^Weekly jobless claims/, 'Jobless claims']];

  function cvLabel(e) {
    const t = e.title;
    if (e.kind === 'fed') {
      if (e.decision || /^Fed rate decision/.test(t)) return 'Fed decision';
      if (/^Fed meeting minutes/.test(t)) return 'Fed minutes';
      if (/^Beige Book/.test(t)) return 'Beige Book';
      const who = t.match(/^(Speech|Testimony|Discussion|Remarks)\b.*?([A-Z][A-Za-z'-]+)\s*$/);
      return who ? `Fed: ${who[2]} ${who[1].toLowerCase()}` : t;
    }
    if (e.kind === 'earnings' && e.sym) return /^[A-Z]{1,5}$/.test(e.sym) ? e.sym : t.replace(/ earnings.*$/, '');
    if (e.kind === 'market') return cvClosed(e) ? 'Market closed' : cvEarly(e) ? 'Closes 1 PM' : /^Quarterly/.test(t) ? 'Quarterly expiration' : 'Options expiration';
    if (e.kind === 'global') return `${e.source} decision`;
    if (e.kind === 'auction') return t.replace(/^Treasury auction:\s*/, '') + ' auction';
    const s = CV_SHORT.find(([re]) => re.test(t));
    return s ? s[1] : t.split(/, | \(/)[0];
  }
  function cvTime(e) {
    if (e.utc && e.time_et) return fmt.et(e.utc).replace(' ET', '');
    return e.when_text || 'All day';
  }
  const cvSort = (a, b) => (b.importance - a.importance) || (CV_ORDER[cvCat(a)] - CV_ORDER[cvCat(b)]) || String(a.utc || '9').localeCompare(String(b.utc || '9'));
  const cvAria = (ds, all, today) => `${fmt.wd(ds)}, ${fmt.mdy(ds)}${ds === today ? ', today' : ''}: ` +
    (all.length ? all.map((e) => e.title + (e.est ? ' (estimated date)' : '')).join('; ') : 'nothing on the calendar');
  const cvWeekTitle = (s, e) => s.slice(0, 4) !== e.slice(0, 4) ? `${fmt.mdy(s)} – ${fmt.mdy(e)}`
    : s.slice(5, 7) !== e.slice(5, 7) ? `${fmt.md(s)} – ${fmt.md(e)}, ${e.slice(0, 4)}` : `${fmt.md(s)} – ${+e.slice(8)}, ${e.slice(0, 4)}`;

  /** A calendar card with month, week and year views. getItems() returns the events to show (already filtered by the
   *  page's own choices); range is {from, to}, the dates the data covers. View and selected day are shared by pages. */
  function calView(getItems, range) {
    const st = MT.state.cv || (MT.state.cv = { view: 'month', cursor: null, sel: null });
    const box = h('section', { class: 'card cv', 'aria-label': 'Calendar' });
    const from = (range && range.from) || '0000-01-01', to = (range && range.to) || '9999-12-31';
    let today = fmt.etDate(), byDay = new Map();

    const pick = (ds) => { st.sel = ds; if (st.view !== 'year') st.cursor = ds; draw(true); };
    function dayParts(ds) {
      const all = byDay.get(ds) || [];
      return { all, closed: all.find(cvClosed), early: all.find(cvEarly), evs: all.filter((e) => !cvClosed(e) && !cvEarly(e)) };
    }
    const pill = (e) => h('span', { class: 'cv-ev', 'data-c': cvCat(e), 'data-est': e.est ? '1' : null }, cvLabel(e));
    const dots = (evs) => h('span', { class: 'cv-dots', 'aria-hidden': 'true' },
      [...new Set(evs.map(cvCat))].sort((a, b) => CV_ORDER[a] - CV_ORDER[b]).map((c) => h('i', { 'data-c': c })));

    function month(y, mi) {
      const first = cvIso(y, mi, 1), lead = cvDow(first);
      const cells = Math.ceil((lead + cvDays(y, mi)) / 7) * 7, start = cvAdd(first, -lead);
      const grid = h('div', { class: 'cv-month' }, CV_WD.map((w) => h('div', { class: 'cv-wd', 'aria-hidden': 'true' }, w)));
      for (let i = 0; i < cells; i++) {
        const ds = cvAdd(start, i), { all, closed, early, evs } = dayParts(ds), wd = cvDow(ds);
        const cls = ['cv-day', +ds.slice(5, 7) - 1 !== mi ? 'out' : '', ds === today ? 'today' : '', ds === st.sel ? 'sel' : '',
          wd === 0 || wd === 6 ? 'we' : '', closed ? 'closed' : '', ds < today ? 'past' : ''].filter(Boolean).join(' ');
        grid.append(h('button', { type: 'button', class: cls, 'data-ds': ds, 'aria-label': cvAria(ds, all, today), 'aria-pressed': String(ds === st.sel), onclick: () => pick(ds) },
          h('span', { class: 'cv-n' }, String(+ds.slice(8))),
          closed ? h('span', { class: 'cv-note' }, 'Market closed') : early ? h('span', { class: 'cv-note' }, 'Closes 1 PM') : null,
          evs.length ? h('span', { class: 'cv-evs' }, evs.slice(0, 3).map(pill), evs.length > 3 ? h('span', { class: 'cv-more' }, `+${evs.length - 3} more`) : null) : null,
          evs.length ? dots(evs) : null));
      }
      return grid;
    }
    function week(s) {
      const wrap = h('div', { class: 'cv-week' });
      for (let i = 0; i < 7; i++) {
        const ds = cvAdd(s, i), { all, closed, early, evs } = dayParts(ds);
        const cls = ['cv-wcol', ds === today ? 'today' : '', ds === st.sel ? 'sel' : '', i === 0 || i === 6 ? 'we' : '', closed ? 'closed' : ''].filter(Boolean).join(' ');
        wrap.append(h('div', { class: cls },
          h('button', { type: 'button', class: 'cv-whead', 'data-ds': ds, 'aria-label': cvAria(ds, all, today), 'aria-pressed': String(ds === st.sel), onclick: () => pick(ds) },
            h('span', { class: 'cv-wdn' }, CV_WD[i]), h('span', { class: 'cv-n' }, String(+ds.slice(8))),
            closed ? h('span', { class: 'cv-note' }, 'Market closed') : early ? h('span', { class: 'cv-note' }, 'Closes 1 PM') : null),
          evs.length ? h('ul', { class: 'cv-wlist' }, evs.map((e) => h('li', { class: 'cv-witem', 'data-c': cvCat(e), 'data-est': e.est ? '1' : null },
            h('span', { class: 'cv-t' }, cvTime(e)), h('span', { class: 'cv-l' }, e.title, e.est ? h('span', { class: 'badge est' }, 'Est.') : null))))
            : h('p', { class: 'cv-none' }, closed ? 'No trading' : 'Nothing scheduled')));
      }
      return wrap;
    }
    function year(y) {
      const wrap = h('div', { class: 'cv-year' });
      for (let mi = 0; mi < 12; mi++) {
        const first = cvIso(y, mi, 1), lead = cvDow(first), n = cvDays(y, mi);
        let count = 0;
        const g = h('div', { class: 'cv-mgrid' }, ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((w) => h('span', { class: 'cv-mwd', 'aria-hidden': 'true' }, w)));
        for (let i = 0; i < lead; i++) g.append(h('span', { 'aria-hidden': 'true' }));
        for (let dd = 1; dd <= n; dd++) {
          const ds = cvIso(y, mi, dd), { all, closed, evs } = dayParts(ds);
          count += evs.length;
          const cls = ['cv-md', ds === today ? 'today' : '', ds === st.sel ? 'sel' : '', closed ? 'closed' : '', evs.length ? 'has' : ''].filter(Boolean).join(' ');
          g.append(h('button', { type: 'button', class: cls, 'data-ds': ds, 'aria-label': cvAria(ds, all, today), 'aria-pressed': String(ds === st.sel), onclick: () => pick(ds) },
            h('span', null, String(dd)), evs.length ? dots(evs) : null));
        }
        wrap.append(h('div', { class: 'cv-mini' },
          h('button', { type: 'button', class: 'cv-mtitle', 'aria-label': `Open ${CV_MONTHS[mi]} ${y} as a month`, onclick: () => { st.view = 'month'; st.cursor = first; draw(); } },
            CV_MONTHS[mi], h('small', null, count ? `${count} date${count === 1 ? '' : 's'}` : '')), g));
      }
      return wrap;
    }

    function draw(refocus) {
      today = fmt.etDate();
      st.sel = st.sel || today;
      st.cursor = st.cursor || st.sel;
      const items = getItems();
      byDay = new Map();
      for (const e of items) { if (!byDay.has(e.date)) byDay.set(e.date, []); byDay.get(e.date).push(e); }
      for (const l of byDay.values()) l.sort(cvSort);
      const y = +st.cursor.slice(0, 4), mi = +st.cursor.slice(5, 7) - 1;
      let title, body, pStart, pEnd;
      if (st.view === 'year') { title = String(y); body = year(y); pStart = `${y}-01-01`; pEnd = `${y}-12-31`; }
      else if (st.view === 'week') { pStart = cvAdd(st.cursor, -cvDow(st.cursor)); pEnd = cvAdd(pStart, 6); title = cvWeekTitle(pStart, pEnd); body = week(pStart); }
      else { title = `${CV_MONTHS[mi]} ${y}`; body = month(y, mi); pStart = cvIso(y, mi, 1); pEnd = cvIso(y, mi, cvDays(y, mi)); }
      const step = (dir) => {
        if (st.view === 'year') st.cursor = cvIso(y + dir, 0, 1);
        else if (st.view === 'week') st.cursor = cvAdd(st.cursor, 7 * dir);
        else st.cursor = new Date(Date.UTC(y, mi + dir, 1)).toISOString().slice(0, 10);
        draw();
      };
      const unit = { month: 'month', week: 'week', year: 'year' }[st.view] || 'month';
      const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Calendar view' }, [['month', 'Month'], ['week', 'Week'], ['year', 'Year']].map(([v, l]) =>
        h('button', { type: 'button', 'aria-pressed': String(st.view === v), onclick: () => { st.view = v; st.cursor = st.sel; draw(); } }, l)));
      const nav = h('div', { class: 'cv-navs' },
        h('button', { type: 'button', class: 'btn cv-nav', 'aria-label': `Previous ${unit}`, disabled: pStart <= from, onclick: () => step(-1) }, '‹'),
        h('button', { type: 'button', class: 'btn cv-nav', onclick: () => { st.cursor = st.sel = today; draw(); } }, 'Today'),
        h('button', { type: 'button', class: 'btn cv-nav', 'aria-label': `Next ${unit}`, disabled: pEnd >= to, onclick: () => step(1) }, '›'));
      const shown = new Set();
      for (const [ds, l] of byDay) if (ds >= pStart && ds <= pEnd) l.forEach((e) => { if (!cvClosed(e) && !cvEarly(e)) shown.add(cvCat(e)); });
      const legend = h('div', { class: 'cv-legend' },
        CV_CATS.filter(([c]) => shown.has(c)).map(([c, l]) => h('span', { class: 'cv-key' }, h('i', { 'data-c': c }), l)),
        h('span', { class: 'cv-key' }, h('i', { class: 'est' }), 'Dashed: estimated date'),
        h('span', { class: 'cv-key' }, h('i', { class: 'closed' }), 'Striped: market closed'));
      const { all: dayEv } = dayParts(st.sel);
      const panel = h('div', { class: 'cv-daypanel', 'aria-live': 'polite' },
        h('h3', null, `${fmt.wd(st.sel)}, ${fmt.mdy(st.sel)}${st.sel === today ? ' · Today' : ''}`),
        dayEv.length ? h('div', { class: 'list' }, dayEv.map(eventRow)) : h('p', { class: 'small muted' }, 'Nothing on this day for what is chosen above.'));
      MT.clear(box).append(
        h('div', { class: 'cv-head' }, h('h2', { class: 'cv-title', 'aria-live': 'polite' }, title), nav, seg),
        legend, body,
        h('p', { class: 'cv-foot' }, `Pick a day to see its details. The calendar runs from ${fmt.mdy(from)} to ${fmt.mdy(to)}; months already past show the Fed, market holidays and reports on file, not every data release.`),
        panel);
      if (refocus) { const t = box.querySelector(`[data-ds="${st.sel}"]`); if (t) t.focus({ preventScroll: true }); }
    }
    return { el: box, draw };
  }

  const CAL_KINDS = [['All', null], ['Fed', ['fed']], ['Economic data', ['data']], ['Earnings and companies', ['earnings', 'filing', 'supply']],
    ['Treasury auctions', ['auction']], ['Other central banks', ['global']], ['Market hours and expirations', ['market']]];
  P.events = async function (root) {
    try { await MT.need('calendar'); } catch (e) { /* older data: the four-month list only */ }
    const yr = MT.state.calendar && Array.isArray(MT.state.calendar.events) ? MT.state.calendar : null;
    const ev = yr ? yr.events : (L().calendar || []);
    const st = MT.state.calUi || (MT.state.calUi = { major: false, kind: 0 });
    const now = Date.now();
    const today0 = fmt.etDate(), horizon = cvAdd(today0, 120), cutoff = cvAdd(today0, -10);
    const isPast = (e) => (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) < now;
    const box = h('div');
    const chosen = () => { const kinds = CAL_KINDS[st.kind][1]; return ev.filter((e) => (!st.major || e.importance >= 3) && (!kinds || kinds.includes(e.kind))); };
    const cv = calView(chosen, yr || {});
    function draw() {
      MT.clear(box);
      cv.draw();
      const list = chosen();
      const fut = list.filter((e) => !isPast(e) && e.date <= horizon), past = list.filter((e) => isPast(e) && e.date >= cutoff).reverse();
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
      box.append(MT.card('Coming up', `${fut.length} event${fut.length === 1 ? '' : 's'} in the next four months.`, fut.length ? groups : h('div', { class: 'empty' }, 'Nothing scheduled.')),
        h('div', { style: { height: '14px' } }),
        MT.card('Recently passed', 'The last ten days.', past.length ? h('div', { class: 'list' }, past.map(eventRow)) : h('div', { class: 'empty' }, 'Nothing in the last ten days.')));
    }
    const seg = h('div', { class: 'seg' }, [['All importance', false], ['Major only', true]].map(([l, v]) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(st.major === v) }, l);
      b.addEventListener('click', () => { st.major = v; seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
      return b;
    }));
    const count = (kinds) => ev.filter((e) => !isPast(e) && e.date <= horizon && (!kinds || kinds.includes(e.kind))).length;
    const chips = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter events by kind' },
      CAL_KINDS.map(([l, kinds], i) => {
        const n = count(kinds);
        const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.kind === i), disabled: !n && i !== st.kind }, l, h('small', null, String(n)));
        b.addEventListener('click', () => { st.kind = i; chips.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
        return b;
      }));
    root.append(pageHead('All events', 'Fed decisions and speeches, official data, Treasury auctions, other central banks, earnings and market dates. Times are US Eastern; your local time is shown when it differs.'),
      chips, h('div', { class: 'filters' }, seg), cv.el, h('div', { style: { height: '14px' } }), box,
      h('p', { class: 'foot-note' }, `Sources: Federal Reserve FOMC and events calendars, BEA release calendar, BLS release schedules (checked by hand ${'on ' + (ev.find((e) => e.source === 'BLS')?.note || '').replace('Schedule checked ', '')}; BLS blocks automated readers), the Labor Department’s jobless-claims schedule rule, TreasuryDirect’s auction schedule, the ECB, Bank of England and Bank of Japan meeting calendars, exchange rules for holidays and option expirations, and company investor-relations pages and SEC filing dates for earnings. Dates marked “Est.” are estimates and say how they were made.`));
    draw();
  };

  /* ------------------------------------------------------------ Key dates (Calendar section) */
  const MAG7 = ['AAPL', 'MSFT', 'GOOGL', 'AMZN', 'META', 'NVDA', 'TSLA'];
  const KD_KEY = 'mt-keydates';
  const KD_GROUPS = [['fed', 'Fed decisions and minutes'], ['fedtalk', 'Other Fed speeches'], ['mag7', 'Magnificent 7'], ['ai', 'AI'], ['memory', 'Memory'],
    ['mine', 'Your names'], ['data', 'Major economic data'], ['mkt', 'Market holidays']];
  const KD_TIMING = { after: 'After the close', before: 'Before the open', '': 'Time not set' };
  const KD_SYM = /^[A-Z0-9.^=-]{1,12}$/;

  function kdLoad() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(KD_KEY) || 'null'); } catch (e) { /* storage blocked: defaults */ }
    s = s && typeof s === 'object' ? s : {};
    return {
      on: Object.assign({ fed: true, fedtalk: false, mag7: true, ai: true, memory: true, mine: true, data: false, mkt: true }, s.on || {}),
      add: (Array.isArray(s.add) ? s.add : []).filter((x) => typeof x === 'string' && KD_SYM.test(x)).slice(0, 80),
      own: (Array.isArray(s.own) ? s.own : []).filter((x) => x && typeof x.sym === 'string' && KD_SYM.test(x.sym) && /^\d{4}-\d{2}-\d{2}$/.test(x.date || '')).slice(0, 80),
    };
  }
  const kdSave = (s) => { try { localStorage.setItem(KD_KEY, JSON.stringify(s)); } catch (e) { MT.toast('Could not save on this device.'); } };
  const kdGroupsOf = (r) => [MAG7.includes(r.sym) ? 'mag7' : null, (r.tags || []).includes('ai') ? 'ai' : null, (r.tags || []).includes('memory') ? 'memory' : null].filter(Boolean);
  const kdFedMain = (e) => e.decision || /^Fed rate decision|^Fed meeting minutes|^Beige Book/.test(e.title) || e.importance >= 3;

  P.calendar = async function (root) {
    const d = L();
    try { await MT.need('calendar'); } catch (e) { /* older data: the four-month list only */ }
    const yr = MT.state.calendar && Array.isArray(MT.state.calendar.events) ? MT.state.calendar : null;
    const cal = yr ? yr.events : (d.calendar || []);
    const earn = d.earnings || [];
    const tracked = new Map(earn.map((r) => [r.sym, r]));
    const st = kdLoad();
    const now = Date.now();
    const today = fmt.etDate();
    const cutoff = cvAdd(today, -10), horizon = cvAdd(today, 120);
    const isPast = (e) => (e.utc ? Date.parse(e.utc) : MT.day(e.date).getTime() + 86400000) < now;
    const chipsBox = h('div', { class: 'filters', role: 'group', 'aria-label': 'What to show' });
    const listBox = h('div'), mineBox = h('div');

    function items() {
      const out = [];
      for (const e of cal) {
        if (e.kind === 'fed') {
          if (kdFedMain(e) ? st.on.fed : st.on.fedtalk) out.push(e);
        } else if (e.kind === 'earnings' && e.sym) {
          const r = tracked.get(e.sym);
          if ((r && kdGroupsOf(r).some((g) => st.on[g])) || (st.on.mine && st.add.includes(e.sym))) out.push(e);
        } else if (e.kind === 'data') {
          if (st.on.data && e.importance >= 3) out.push(e);
        } else if (e.kind === 'market') {
          if (st.on.mkt && (cvClosed(e) || cvEarly(e))) out.push(e);
        }
      }
      if (st.on.mine) {
        for (const x of st.own) {
          out.push({ date: x.date, time_et: null, utc: null, title: `${x.sym} earnings (your entry)`, kind: 'earnings', importance: 2,
            source: 'Entered by you', url: null, note: null, when_text: KD_TIMING[x.timing || ''], est: false, sym: x.sym });
        }
      }
      return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.utc || '9').localeCompare(String(b.utc || '9')));
    }
    function drawChips() {
      MT.clear(chipsBox);
      for (const [g, label] of KD_GROUPS) {
        const b = h('button', { type: 'button', class: 'chip', 'aria-pressed': String(!!st.on[g]) }, label);
        b.addEventListener('click', () => { st.on[g] = !st.on[g]; kdSave(st); draw(); });
        chipsBox.append(b);
      }
    }
    function drawList() {
      MT.clear(listBox);
      const all = items();
      const fut = all.filter((e) => !isPast(e) && e.date <= horizon), past = all.filter((e) => isPast(e) && e.date >= cutoff).reverse();
      const groups = h('div', { class: 'list' });
      const tomorrow = fmt.etDate(new Date(Date.now() + 86400000).toISOString());
      let lastDay = null;
      for (const e of fut) {
        if (e.date !== lastDay) {
          lastDay = e.date;
          groups.append(h('div', { class: 'daygroup' }, e.date === today ? 'Today' : e.date === tomorrow ? 'Tomorrow' : `${fmt.wd(e.date)}, ${fmt.mdy(e.date)}`));
        }
        groups.append(eventRow(e));
      }
      listBox.append(MT.card('Coming up', `${fut.length} date${fut.length === 1 ? '' : 's'} in the next four months.`, fut.length ? groups : h('div', { class: 'empty' }, 'Nothing to show. Turn on a group above or add a name below.')),
        h('div', { style: { height: '14px' } }),
        MT.card('Recently passed', 'The last ten days.', past.length ? h('div', { class: 'list' }, past.map(eventRow)) : h('div', { class: 'empty' }, 'Nothing in the last ten days.')));
    }
    function drawMine() {
      MT.clear(mineBox);
      const input = h('input', { type: 'text', list: 'kd-tracked', placeholder: 'Ticker, e.g. JPM', 'aria-label': 'Ticker to add', maxlength: '12',
        autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
      const dl = h('datalist', { id: 'kd-tracked' }, earn.map((r) => h('option', { value: r.sym }, r.name)));
      const addBtn = h('button', { type: 'button', class: 'btn' }, 'Add');
      const extra = h('div', { class: 'kdform', hidden: true });
      const msg = h('p', { class: 'small', 'aria-live': 'polite' });
      const add = () => {
        const sym = input.value.trim().toUpperCase();
        if (!KD_SYM.test(sym)) { msg.textContent = 'Type a ticker, such as JPM.'; return; }
        if (tracked.has(sym)) {
          if (!st.add.includes(sym)) st.add.push(sym);
          st.on.mine = true;
          kdSave(st);
          draw();
          const r = tracked.get(sym);
          MT.toast(r.next ? `Added ${r.name}: next report ${fmt.md(r.next)}${r.basis !== 'confirmed' ? ' (estimate)' : ''}.` : `Added ${r.name}. It has no report date yet.`);
          return;
        }
        // not tracked: the reader supplies the date the company announced
        MT.clear(extra);
        const dIn = h('input', { type: 'date', 'aria-label': `Report date for ${sym}`, min: today });
        const tIn = h('select', { 'aria-label': 'Time of day' }, h('option', { value: '' }, 'Time not set'), h('option', { value: 'before' }, 'Before the open'), h('option', { value: 'after' }, 'After the close'));
        const ok = h('button', { type: 'button', class: 'btn' }, `Add ${sym}`);
        ok.addEventListener('click', () => {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(dIn.value)) { msg.textContent = 'Pick the report date first.'; return; }
          st.own = st.own.filter((x) => x.sym !== sym).concat({ sym, date: dIn.value, timing: tIn.value });
          st.on.mine = true;
          kdSave(st);
          draw();
          MT.toast(`Added ${sym} on ${fmt.md(dIn.value)}.`);
        });
        extra.append(dIn, tIn, ok);
        extra.hidden = false;
        msg.textContent = `${sym} is not on the tracked list, so its date is not looked up. Enter the date the company announced; its investor-relations page has it.`;
        dIn.focus();
      };
      addBtn.addEventListener('click', add);
      input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') add(); });
      const mine = [
        ...st.add.map((sym) => ({ sym, label: (tracked.get(sym) || {}).name || sym, kind: 'add' })),
        ...st.own.map((x) => ({ sym: x.sym, label: `${x.sym}, ${fmt.md(x.date)}`, kind: 'own' })),
      ];
      const chips = mine.length ? h('div', { class: 'filters' }, mine.map((x) => {
        const b = h('button', { type: 'button', class: 'chip', title: `Remove ${x.label}`, 'aria-label': `Remove ${x.label}` }, x.label, h('span', { class: 'x', 'aria-hidden': 'true' }, '×'));
        b.addEventListener('click', () => {
          if (x.kind === 'add') st.add = st.add.filter((s) => s !== x.sym); else st.own = st.own.filter((s) => s.sym !== x.sym);
          kdSave(st);
          draw();
        });
        return b;
      })) : h('p', { class: 'small muted' }, 'None yet.');
      const quick = earn.filter((r) => !kdGroupsOf(r).length && !st.add.includes(r.sym));
      mineBox.append(MT.card('Your names', 'Add any company. Tracked names get their date looked up; for any other, enter the date the company announced. Saved on this device only.',
        h('div', { class: 'kdform' }, input, dl, addBtn), extra, msg,
        h('h3', null, 'On your list'), chips,
        quick.length ? h('h3', null, 'Other tracked names') : null,
        quick.length ? h('div', { class: 'filters' }, quick.map((r) => {
          const b = h('button', { type: 'button', class: 'chip' }, `+ ${r.name}`);
          b.addEventListener('click', () => { st.add.push(r.sym); st.on.mine = true; kdSave(st); draw(); });
          return b;
        })) : null));
    }
    const cv = calView(items, yr || {});
    function draw() { drawChips(); cv.draw(); drawList(); drawMine(); }
    root.append(pageHead('Key dates', 'Fed decisions and the earnings of the biggest names: the Magnificent 7, AI and memory. Add your own names below. Times are US Eastern.'),
      chipsBox, cv.el, h('div', { style: { height: '14px' } }), listBox, h('div', { style: { marginTop: '14px' } }, mineBox),
      h('p', { class: 'foot-note' }, 'Fed dates come from the ', MT.link('Federal Reserve calendar', FED_CAL),
        '. Earnings dates a company has announced are marked as such; the rest are estimates labeled “Est.”. Data releases, auctions and other dates are under All events.'),
      footNote());
    draw();
  };

  /* ------------------------------------------------------------ All sections (the phone's More tab) */
  P.menu = async function (root) {
    const nav = MT.app.nav || [];
    const link = (g) => ([id, label]) => h('a', { href: '#/' + id }, g.pages.length > 1 && !g.tab ? label : g.pages.length > 1 ? `${g.label}: ${label}` : label);
    root.append(pageHead('All sections', 'The bar at the bottom holds the sections used most; everything else is here.'),
      h('div', { class: 'grid cols-2' }, nav.filter((g) => !g.tab).map((g) => MT.card(g.label, null, h('div', { class: 'menulist' }, g.pages.map(link(g)))))),
      h('div', { style: { marginTop: '14px' } }, MT.card('In the bar', null, h('div', { class: 'menulist' }, nav.filter((g) => g.tab).flatMap((g) => g.pages.map(link(g)))))),
      footNote());
  };

  /* ------------------------------------------------------------ Earnings */
  const ETAGS = [['All', null], ['Market leaders', 'leader'], ['AI', 'ai'], ['Memory', 'memory']];
  const ETIMING = { after: 'After the close', before: 'Before the open' };
  const EBASIS = { confirmed: 'Date announced by the company', last_year: 'Estimate: a year after the same report last year (SEC filing dates)', usual: 'Estimate: the company’s usual report week; not yet announced' };
  const earnFor = (sym) => (L().earnings || []).find((r) => r.sym === sym);
  function nextReport(sym) {
    const r = earnFor(sym);
    if (!r || !r.next) return h('span', { class: 'muted' }, '–');
    return h('span', { class: 'nowrap' }, fmt.md(r.next), r.basis !== 'confirmed' ? h('span', { class: 'badge est', title: EBASIS[r.basis] || 'Estimate' }, 'Est.') : null);
  }
  const mondayOf = (iso) => { const d = MT.day(iso); const k = (d.getUTCDay() + 6) % 7; return new Date(d.getTime() - k * 86400000).toISOString().slice(0, 10); };

  P.earnings = async function (root) {
    const rows = (L().earnings || []).slice().sort((a, b) => (a.next || '9999').localeCompare(b.next || '9999') || a.name.localeCompare(b.name));
    const st = MT.state.earnUi || (MT.state.earnUi = { tag: null });
    const box = h('div');
    const today = fmt.etDate();
    const thisMon = mondayOf(today);
    const nextMon = new Date(MT.day(thisMon).getTime() + 7 * 86400000).toISOString().slice(0, 10);
    const ms = (r) => r.mega ? h('span', { class: 'tag' }, 'Largest') : null;
    function row(r) {
      const days = r.next ? Math.round((MT.day(r.next) - MT.day(today)) / 86400000) : null;
      const cd = days == null ? '' : days < 0 ? 'Passed' : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `in ${days} days`;
      return h('div', { class: 'ev' + (days != null && days < 0 ? ' past' : '') },
        h('div', { class: 'when' }, r.next ? `${fmt.wd(r.next)} ${fmt.md(r.next)}` : 'Not set', h('small', null, ETIMING[r.timing] || 'Time not set')),
        h('div', { class: 'what' }, r.name, r.basis && r.basis !== 'confirmed' ? h('span', { class: 'badge est', title: EBASIS[r.basis] }, 'Est.') : null,
          h('small', null, h('span', { class: 'tagrow' }, h('span', { class: 'tag' }, r.sym), (r.tags || []).map((t) => h('span', { class: 'tag' }, (ETAGS.find((x) => x[1] === t) || [t])[0])), ms(r)),
            ' ', r.basis ? EBASIS[r.basis] : 'No report date yet', r.checked && r.basis === 'confirmed' ? ` (checked ${fmt.mdy(r.checked)})` : '',
            ' · ', MT.link(r.basis === 'confirmed' && r.source ? r.source : 'Investor relations', r.source_url || r.ir))),
        h('div', { class: 'cd' }, cd));
    }
    function draw() {
      MT.clear(box);
      const list = rows.filter((r) => !st.tag || (r.tags || []).includes(st.tag));
      const dated = list.filter((r) => r.next && r.next >= thisMon), undated = list.filter((r) => !r.next || r.next < thisMon);
      const groups = h('div', { class: 'list' });
      let lastWeek = null;
      for (const r of dated) {
        const wk = mondayOf(r.next);
        if (wk !== lastWeek) {
          lastWeek = wk;
          groups.append(h('div', { class: 'daygroup' }, wk === thisMon ? 'This week' : wk === nextMon ? 'Next week' : `Week of ${fmt.mdy(wk)}`));
        }
        groups.append(row(r));
      }
      const conf = dated.filter((r) => r.basis === 'confirmed').length;
      box.append(MT.card('Report dates', `${dated.length} compan${dated.length === 1 ? 'y' : 'ies'} with a date; ${conf} confirmed by the company, ${dated.length - conf} estimated.`,
        dated.length ? groups : h('div', { class: 'empty' }, 'No dates.')),
      undated.length ? h('div', { style: { marginTop: '14px' } }, MT.card('No report date yet', 'Recent listings and companies without a usable pattern of past report dates.',
        h('div', { class: 'list' }, undated.map(row)))) : null);
    }
    const chips = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filter companies' },
      ETAGS.map(([l, t]) => {
        const n = rows.filter((r) => !t || (r.tags || []).includes(t)).length;
        const b = h('button', { class: 'chip', type: 'button', 'aria-pressed': String(st.tag === t) }, l, h('small', null, String(n)));
        b.addEventListener('click', () => { st.tag = t; chips.querySelectorAll('.chip').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); draw(); });
        return b;
      }));
    root.append(pageHead('Earnings calendar', 'When the market leaders and the AI and memory companies report. Dates a company has announced are marked as such; every other date is an estimate and is labeled “Est.”.'),
      chips, box,
      h('p', { class: 'foot-note' }, 'After the close means after 4 p.m. US Eastern; before the open means before 9:30 a.m. Korean and Japanese companies report in their own time zones. Estimates come from the same report a year earlier (SEC filing dates) or from the company’s usual report week, and change to the announced date once it is entered. Dates also appear on the Calendar page.'),
      footNote());
    draw();
  };

  /* ------------------------------------------------------------ Weekly reports */
  P.reports = async function (root) {
    root.append(pageHead('Weekly reports', 'A “Week in Review” built from the same data by fixed rules, rebuilt every day, with a final copy kept each weekend. Facts only: what moved, what was released, what happened and what is scheduled. No forecasts, no bull or bear case, and no AI writes it.'));
    // the Windows program keeps its own reports next to its data; the phone app finds them next to itself
    const bases = ['data/reports/', 'reports/'];
    if (L().meta.pages_url) bases.push(L().meta.pages_url + 'reports/');
    let idx = null, base = null;
    for (const b of bases) {
      try { idx = await MT.load('index', { base: b, bust: String(Date.now()) }); base = new URL(b, location.href).href; break; } catch (e) { /* try the next place */ }
    }
    const at = (f) => new URL(f, base).href;
    const latest = idx && idx.latest;
    const items = (idx && idx.reports) || [];
    if (latest) {
      const frame = h('iframe', { class: 'report-frame', src: at(latest.html) + '?v=' + encodeURIComponent(latest.built), title: latest.title });
      // the report sits on the page at its full height (same site, so its height can be read)
      const fit = () => { try { const d = frame.contentDocument; if (d && d.body) frame.style.height = (d.documentElement.scrollHeight + 2) + 'px'; } catch (e) { /* keep the fixed height */ } };
      frame.addEventListener('load', () => { fit(); setTimeout(fit, 400); });
      new ResizeObserver(fit).observe(frame);
      root.append(MT.card(latest.so_far ? 'Latest report: the seven days to today' : 'Latest report: the week just ended',
        `${latest.title}. Built ${fmt.mdy(latest.built)}, ${fmt.et(latest.built)}; rebuilt every day.`,
        h('p', { class: 'small' }, MT.link('Open it in a full window', at(latest.html)), latest.pdf ? [' · ', MT.link('PDF to save or print', at(latest.pdf))] : null),
        frame));
    }
    root.append(h('div', { style: { marginTop: latest ? '14px' : '0' } }, MT.card('Archive', items.length ? `${items.length} final weekly report${items.length > 1 ? 's' : ''}, one for each week.` : null,
      items.length ? h('div', { class: 'list' }, items.map((r) => h('div', null, h('strong', null, r.title), h('div', { class: 'small' },
        MT.link('Read', at(r.html)), r.pdf ? [' · ', MT.link('PDF', at(r.pdf))] : null, h('span', { class: 'muted' }, ` · built ${fmt.mdy(r.built)}`)))))
        : h('div', { class: 'empty' }, latest ? 'Each weekend the report for the full week is kept here as that week’s final copy.'
          : 'The first report is built a minute or two after the next successful update. Then it is rebuilt every day.'))),
      footNote());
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
        stile('Last build', fmt.et(d.meta.built), `${fmt.mdy(d.meta.today_et)} · took ${d.meta.seconds} s` + (d.meta.next_min ? ` · next due about ${Math.round(d.meta.next_min)} min later` : ''), 'Engine v' + d.meta.version)),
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
          h('li', null, 'While US markets are open the Windows program asks for new prices and yields every minute (the pace is in its settings); the website gets new data about every 5 minutes, the shortest step GitHub’s scheduler allows. News is fetched about every 4 minutes, official data around its release times, history once or twice a day.'),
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
        MT.card('On your phone', 'Works on iPhone and Android, and keeps the last data for offline use. New data about every 5 minutes during the US market day, hourly at other times.',
          h('ol', { class: 'steps' },
            h('li', null, 'Open ', MT.link(pages, pages), ' on the phone.'),
            h('li', null, 'iPhone (Safari): tap Share, then Add to Home Screen.'),
            h('li', null, 'Android (Chrome): tap the ⋮ menu, then Install app or Add to Home screen.')),
          h('div', { style: { display: 'flex', gap: '16px', alignItems: 'center', marginTop: '10px', flexWrap: 'wrap' } },
            h('img', { class: 'qr', src: 'icons/qr.svg', alt: 'QR code that opens the phone app' }),
            h('p', { class: 'small muted', style: { maxWidth: '260px' } }, 'Point the phone camera at this code to open the app.'))),
        MT.card('On a Windows PC', 'A full program that fetches its own data, every minute while US markets are open, even when this website is down.',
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
