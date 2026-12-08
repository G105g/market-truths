/* Market Truths charts: small SVG line, column and sparkline charts with a crosshair tooltip,
   keyboard support and a data-table twin. One y-axis per chart, thin marks, recessive grid. */
'use strict';

(function (MT) {
  const { h, svg, fmt } = MT;
  const DAY = 86400000;
  MT.chart = {};

  function niceTicks(lo, hi, n) {
    if (!isFinite(lo) || !isFinite(hi)) return { ticks: [0, 1], lo: 0, hi: 1 };
    if (lo === hi) { const d = Math.abs(lo) * 0.1 || 1; lo -= d; hi += d; }
    const step0 = (hi - lo) / Math.max(2, n);
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const e = step0 / mag;
    const step = (e >= 7.5 ? 10 : e >= 3.5 ? 5 : e >= 1.5 ? 2 : 1) * mag;
    const a = Math.floor(lo / step + 1e-9) * step, b = Math.ceil(hi / step - 1e-9) * step;
    const ticks = [];
    for (let v = a; v <= b + step / 2; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : +v.toPrecision(12));
    return { ticks, lo: a, hi: b, step };
  }
  MT.chart.niceTicks = niceTicks;

  const ms = (d) => Date.parse(String(d).slice(0, 10) + 'T00:00:00Z');
  const textW = (s, px = 11) => String(s).length * px * 0.58;

  function medianGap(xs) {
    if (xs.length < 3) return DAY * 30;
    const g = [];
    for (let i = Math.max(1, xs.length - 60); i < xs.length; i++) g.push(xs[i] - xs[i - 1]);
    g.sort((a, b) => a - b);
    return g[Math.floor(g.length / 2)] || DAY;
  }
  function freqOf(gap) { return gap <= 4 * DAY ? 'D' : gap <= 10 * DAY ? 'W' : gap <= 45 * DAY ? 'M' : 'Q'; }
  function dateLabel(x, f) {
    const iso = new Date(x).toISOString().slice(0, 10);
    return f === 'Q' ? fmt.q(iso) : f === 'M' ? fmt.my(iso) : fmt.mdy(iso);
  }
  /** last index with xs[i] <= x (binary search) */
  function atOrBefore(xs, x) {
    let lo = 0, hi = xs.length - 1, ans = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (xs[m] <= x) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans;
  }
  function nearest(xs, x) {
    const i = atOrBefore(xs, x);
    if (i < 0) return 0;
    if (i >= xs.length - 1) return xs.length - 1;
    return (x - xs[i] <= xs[i + 1] - x) ? i : i + 1;
  }

  function timeTicks(x0, x1, maxTicks) {
    const steps = [1, 3, 6, 12, 24, 60, 120, 240];
    const months = (x1 - x0) / (DAY * 30.44);
    const step = steps.find((s) => months / s <= maxTicks) || 240;
    const d0 = new Date(x0), out = [];
    let y = d0.getUTCFullYear(), m = d0.getUTCMonth();
    m = Math.ceil(m / Math.min(step, 12)) * Math.min(step, 12);
    if (step >= 12) { y = Math.ceil((y + (d0.getUTCMonth() > 0 || d0.getUTCDate() > 1 ? 1 : 0)) / (step / 12)) * (step / 12); m = 0; }
    for (let guard = 0; guard < 400; guard++) {
      while (m >= 12) { m -= 12; y += 1; }
      const t = Date.UTC(y, m, 1);
      if (t > x1) break;
      if (t >= x0) out.push({ x: t, label: (step >= 12 || m === 0) ? String(y) : MT.MON[m] });
      m += step;
    }
    return out;
  }

  /**
   * Line chart.
   * cfg: {series:[{name, short?, rows:[[date|cat, value]], slot?}], fmt(v), axisFmt?(v), height?, refs?:[{y, label}],
   *       zero?:bool, step?:bool, cats?:[labels] (categorical x), label (for screen readers), table?:bool}
   */
  MT.chart.line = function (cfg) {
    const wrap = h('div', { class: 'chartwrap' });
    const many = cfg.series.length > 1;
    if (many) {
      wrap.append(h('div', { class: 'legend' }, cfg.series.map((s, i) =>
        h('span', null, h('i', { class: `key c${s.slot || i + 1}`, 'aria-hidden': 'true' }), s.name))));
    }
    const box = h('div', { class: 'chart', tabindex: '0', role: 'img', 'aria-label': cfg.label || cfg.series.map((s) => s.name).join(', ') });
    const tip = h('div', { class: 'tip', hidden: true });
    box.append(tip);
    wrap.append(box);
    const vfmt = cfg.fmt || ((v) => fmt.n(v, 2));
    const afmt = cfg.axisFmt || vfmt;
    const cat = Array.isArray(cfg.cats);

    const S = cfg.series.map((s, i) => {
      const pts = s.rows.filter((r) => r && r[1] != null && isFinite(r[1]));
      const xs = pts.map((r) => cat ? cfg.cats.indexOf(r[0]) : ms(r[0]));
      return { ...s, slot: s.slot || i + 1, xs, ys: pts.map((r) => r[1]), gap: cat ? 1 : medianGap(xs) };
    }).filter((s) => s.xs.length);
    if (!S.length) { box.append(h('div', { class: 'empty' }, 'No data available.')); return wrap; }
    const allX = Array.from(new Set(S.flatMap((s) => s.xs))).sort((a, b) => a - b);
    const minGap = Math.min(...S.map((s) => s.gap));
    const freq = cat ? null : freqOf(minGap);

    let state = null, idx = -1, svgEl = null;

    function valueAt(s, x) {
      const i = atOrBefore(s.xs, x);
      if (i < 0) return null;
      if (!cat && x - s.xs[i] > s.gap * 1.6) return null;
      if (cat && s.xs[i] !== x) return null;
      return { i, x: s.xs[i], y: s.ys[i] };
    }

    function render() {
      const W = box.clientWidth;
      if (!W) return;
      const H = cfg.height || (W < 520 ? 210 : 250);
      let lo = Infinity, hi = -Infinity;
      for (const s of S) for (const y of s.ys) { if (y < lo) lo = y; if (y > hi) hi = y; }
      for (const r of cfg.refs || []) { lo = Math.min(lo, r.y); hi = Math.max(hi, r.y); }
      if (cfg.zero) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      const pad = (hi - lo) * 0.06 || Math.abs(hi) * 0.05 || 1;
      // padding never pushes the axis across zero when the data stays on one side of it
      const lo2 = lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi2 = hi <= 0 ? Math.min(0, hi + pad) : hi + pad;
      const nt = niceTicks(lo2, hi2, H < 230 ? 4 : 5);
      const dp = nt.step >= 1 ? 0 : nt.step >= 0.1 ? 1 : 2;
      const tick = (t) => afmt(t, dp);
      const ends = S.map((s) => ({ s, text: (s.short ? s.short + ' ' : '') + vfmt(s.ys[s.ys.length - 1]) }));
      const left = Math.max(...nt.ticks.map((t) => textW(tick(t)))) + 10;
      const right = Math.min(150, Math.max(...ends.map((e) => textW(e.text, 12))) + 22);
      const top = 10, bottom = 24;
      const pw = Math.max(60, W - left - right), ph = H - top - bottom;
      const x0 = cat ? 0 : allX[0], x1 = cat ? cfg.cats.length - 1 : allX[allX.length - 1];
      const X = (x) => left + (x1 === x0 ? pw / 2 : (x - x0) / (x1 - x0) * pw);
      const Y = (y) => top + (nt.hi - y) / (nt.hi - nt.lo) * ph;
      state = { X, Y, left, top, pw, ph, W, H };

      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      for (const t of nt.ticks) {
        const y = Math.round(Y(t)) + 0.5;
        g.append(svg('line', { class: t === 0 ? 'axisline' : 'gridline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, tick(t)));
      }
      if (!nt.ticks.includes(0)) g.append(svg('line', { class: 'axisline', x1: left, x2: left + pw, y1: top + ph + 0.5, y2: top + ph + 0.5 }));
      // x ticks
      if (cat) {
        const every = Math.ceil(cfg.cats.length / Math.max(2, Math.floor(pw / 46)));
        cfg.cats.forEach((c, i) => {
          if (i % every && i !== cfg.cats.length - 1) return;
          g.append(svg('text', { x: X(i), y: H - 6, 'text-anchor': 'middle' }, c));
        });
      } else {
        for (const t of timeTicks(x0, x1, Math.max(2, Math.floor(pw / 46)))) {
          g.append(svg('line', { class: 'axisline', x1: Math.round(X(t.x)) + 0.5, x2: Math.round(X(t.x)) + 0.5, y1: top + ph, y2: top + ph + 4 }));
          g.append(svg('text', { x: X(t.x), y: H - 6, 'text-anchor': 'middle' }, t.label));
        }
      }
      for (const r of cfg.refs || []) {
        const y = Math.round(Y(r.y)) + 0.5;
        g.append(svg('line', { class: 'refline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left + 6, y: y - 5 }, r.label));
      }
      // lines (broken where data is missing)
      for (const s of S) {
        let d = '', prevX = null;
        s.xs.forEach((x, i) => {
          const px = X(x).toFixed(1), py = Y(s.ys[i]).toFixed(1);
          const brk = prevX == null || (!cat && x - prevX > s.gap * 2.5);
          if (brk) d += `M${px},${py}`;
          else if (cfg.step) d += `H${px}V${py}`;
          else d += `L${px},${py}`;
          prevX = x;
        });
        g.append(svg('path', { class: `series c${s.slot}`, d }));
      }
      // end labels with leader lines when nudged apart
      const lab = ends.map((e) => ({ ...e, y0: Y(e.s.ys[e.s.ys.length - 1]), x0: X(e.s.xs[e.s.xs.length - 1]) }))
        .sort((a, b) => a.y0 - b.y0);
      let last = -Infinity;
      for (const l of lab) { l.y = Math.max(l.y0, last + 15); last = l.y; }
      const over = last - (top + ph);
      if (over > 0) for (const l of lab) l.y -= over;
      for (let i = lab.length - 2; i >= 0; i--) lab[i].y = Math.min(lab[i].y, lab[i + 1].y - 15);
      for (const l of lab) {
        const lx = left + pw + 8;
        g.append(svg('circle', { class: `c${l.s.slot} ring`, cx: l.x0, cy: l.y0, r: 3.5 }));
        if (Math.abs(l.y - l.y0) > 2 || l.x0 < left + pw - 2) g.append(svg('path', { class: 'leader', d: `M${l.x0 + 4},${l.y0}L${lx - 3},${l.y}` }));
        g.append(svg('text', { class: 'end', x: lx, y: l.y + 4 }, l.text));
      }
      const xh = svg('line', { class: 'xhair', y1: top, y2: top + ph, x1: -10, x2: -10, visibility: 'hidden' });
      const dots = S.map((s) => svg('circle', { class: `c${s.slot} ring`, r: 4, cx: -10, cy: -10, visibility: 'hidden' }));
      g.append(xh, ...dots);
      const hit = svg('rect', { class: 'hit', x: left, y: top, width: pw, height: ph });
      g.append(hit);
      state.xh = xh; state.dots = dots;
      if (svgEl) svgEl.replaceWith(g); else box.prepend(g);
      svgEl = g;
      if (idx >= 0) show(idx);
    }

    function show(i) {
      if (!state) return;
      idx = Math.max(0, Math.min(allX.length - 1, i));
      const x = allX[idx], px = state.X(x);
      state.xh.setAttribute('x1', px); state.xh.setAttribute('x2', px); state.xh.setAttribute('visibility', 'visible');
      MT.clear(tip);
      tip.append(h('div', { class: 't' }, cat ? cfg.cats[x] : dateLabel(x, freq)));
      const rows = [];
      S.forEach((s, k) => {
        const v = valueAt(s, x);
        const dot = state.dots[k];
        if (!v) { dot.setAttribute('visibility', 'hidden'); return; }
        dot.setAttribute('cx', state.X(v.x)); dot.setAttribute('cy', state.Y(v.y)); dot.setAttribute('visibility', 'visible');
        rows.push({ s, v });
      });
      rows.sort((a, b) => b.v.y - a.v.y);
      for (const r of rows) {
        tip.append(h('div', { class: 'row' }, h('i', { class: `key c${r.s.slot}` }), h('strong', null, vfmt(r.v.y)),
          (many || cfg.nameInTip) ? h('span', { class: 'n' }, r.s.name) : null,
          (!cat && r.v.x !== x && r.s.gap > minGap * 1.5) ? h('span', { class: 'n' }, '(' + dateLabel(r.v.x, freqOf(r.s.gap)) + ')') : null));
      }
      tip.hidden = false;
      const tw = tip.offsetWidth, bw = box.clientWidth;
      let tx = px + 12;
      if (tx + tw > bw) tx = px - tw - 12;
      tip.style.left = Math.max(0, tx) + 'px';
      tip.style.top = '4px';
    }
    function hide() {
      idx = -1; tip.hidden = true;
      if (!state) return;
      state.xh.setAttribute('visibility', 'hidden');
      state.dots.forEach((d) => d.setAttribute('visibility', 'hidden'));
    }
    function fromPointer(e) {
      if (!state) return;
      const r = box.getBoundingClientRect();
      const px = e.clientX - r.left;
      if (px < state.left - 8 || px > state.left + state.pw + 8) { hide(); return; }
      const xv = cat ? Math.round((px - state.left) / state.pw * (cfg.cats.length - 1))
        : allX[0] + (px - state.left) / state.pw * (allX[allX.length - 1] - allX[0]);
      show(nearest(allX, xv));
    }
    box.addEventListener('pointermove', fromPointer);
    box.addEventListener('pointerdown', fromPointer);
    box.addEventListener('pointerleave', hide);
    box.addEventListener('pointercancel', hide);
    box.addEventListener('blur', hide);
    box.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home' || k === 'End') {
        e.preventDefault();
        const cur = idx < 0 ? allX.length - 1 : idx;
        show(k === 'Home' ? 0 : k === 'End' ? allX.length - 1 : cur + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (k === 'Escape') hide();
    });
    const ro = new ResizeObserver(() => { cancelAnimationFrame(box._raf); box._raf = requestAnimationFrame(render); });
    ro.observe(box);

    if (cfg.table !== false) {
      const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
      det.addEventListener('toggle', () => {
        if (!det.open || det.dataset.built) return;
        det.dataset.built = '1';
        const xsDesc = allX.slice(-60).reverse();
        const cols = [{ label: cat ? 'Maturity' : 'Date', render: (x) => cat ? cfg.cats[x] : dateLabel(x, freq) }]
          .concat(S.map((s) => ({ label: s.name, render: (x) => { const v = valueAt(s, x); return v ? vfmt(v.y) : '–'; } })));
        det.append(MT.table(cols, cat ? allX : xsDesc, { stack: false, caption: cfg.label }));
      });
      wrap.append(det);
    }
    return wrap;
  };

  /** Columns from a zero baseline (for monthly changes). cfg: {rows:[[date, value]], fmt, label, height?} */
  MT.chart.columns = function (cfg) {
    const wrap = h('div', { class: 'chartwrap' });
    const box = h('div', { class: 'chart', tabindex: '0', role: 'img', 'aria-label': cfg.label });
    const tip = h('div', { class: 'tip', hidden: true });
    box.append(tip);
    wrap.append(box);
    const rows = cfg.rows.filter((r) => r[1] != null);
    const vfmt = cfg.fmt || ((v) => fmt.n(v, 0));
    let svgEl = null, bars = [], sel = -1;
    function render() {
      const W = box.clientWidth;
      if (!W || !rows.length) return;
      const H = cfg.height || (W < 520 ? 200 : 230);
      let lo = Math.min(0, ...rows.map((r) => r[1])), hi = Math.max(0, ...rows.map((r) => r[1]));
      const nt = niceTicks(lo, hi + (hi - lo) * 0.08, 4);
      const left = Math.max(...nt.ticks.map((t) => textW(vfmt(t)))) + 10, right = 8, top = 18, bottom = 24;
      const pw = W - left - right, ph = H - top - bottom;
      const Y = (y) => top + (nt.hi - y) / (nt.hi - nt.lo) * ph;
      const slot = pw / rows.length, bw = Math.min(24, Math.max(2, slot * 0.72));
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      for (const t of nt.ticks) {
        const y = Math.round(Y(t)) + 0.5;
        g.append(svg('line', { class: t === 0 ? 'axisline' : 'gridline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, vfmt(t)));
      }
      const y0 = Y(0);
      bars = rows.map((r, i) => {
        const cx = left + slot * i + slot / 2, x = cx - bw / 2, y = Y(r[1]);
        const hgt = Math.abs(y - y0), rad = Math.min(4, hgt, bw / 2);
        let d;
        if (r[1] >= 0) d = `M${x},${y0}V${y + rad}Q${x},${y} ${x + rad},${y}H${x + bw - rad}Q${x + bw},${y} ${x + bw},${y + rad}V${y0}Z`;
        else d = `M${x},${y0}V${y - rad}Q${x},${y} ${x + rad},${y}H${x + bw - rad}Q${x + bw},${y} ${x + bw},${y - rad}V${y0}Z`;
        const p = svg('path', { class: r[1] >= 0 ? 'bar-pos' : 'bar-neg', d });
        g.append(p);
        return { p, cx, y, r };
      });
      const d0 = MT.day(rows[0][0]);
      const every = Math.ceil(rows.length / Math.max(2, Math.floor(pw / 48)));
      rows.forEach((r, i) => {
        const d = MT.day(r[0]);
        if ((i % every) && i !== rows.length - 1) return;
        const label = d.getUTCMonth() === 0 || i === 0 ? String(d.getUTCFullYear()) : MT.MON[d.getUTCMonth()];
        g.append(svg('text', { x: bars[i].cx, y: H - 6, 'text-anchor': 'middle' }, i === rows.length - 1 ? MT.MON[d.getUTCMonth()] : label));
      });
      void d0;
      const lastB = bars[bars.length - 1];
      g.append(svg('text', { class: 'end', x: lastB.cx, y: lastB.r[1] >= 0 ? lastB.y - 5 : lastB.y + 14, 'text-anchor': 'middle' }, vfmt(lastB.r[1])));
      bars.forEach((b, i) => {
        const hitEl = svg('rect', { class: 'hit', x: left + slot * i, y: top, width: slot, height: ph });
        hitEl.addEventListener('pointerenter', () => show(i));
        hitEl.addEventListener('pointerdown', () => show(i));
        g.append(hitEl);
      });
      if (svgEl) svgEl.replaceWith(g); else box.prepend(g);
      svgEl = g;
      if (sel >= 0) show(sel);
    }
    function show(i) {
      bars.forEach((b) => b.p.classList.remove('bar-hover'));
      sel = Math.max(0, Math.min(bars.length - 1, i));
      const b = bars[sel];
      b.p.classList.add('bar-hover');
      MT.clear(tip);
      tip.append(h('div', { class: 't' }, fmt.my(b.r[0])), h('div', { class: 'row' }, h('strong', null, vfmt(b.r[1])), h('span', { class: 'n' }, cfg.name || '')));
      tip.hidden = false;
      const tw = tip.offsetWidth;
      let tx = b.cx + 14;
      if (tx + tw > box.clientWidth) tx = b.cx - tw - 14;
      tip.style.left = Math.max(0, tx) + 'px';
      tip.style.top = '4px';
    }
    function hide() { sel = -1; tip.hidden = true; bars.forEach((b) => b.p.classList.remove('bar-hover')); }
    box.addEventListener('pointerleave', hide);
    box.addEventListener('blur', hide);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); show((sel < 0 ? bars.length - 1 : sel) + (e.key === 'ArrowLeft' ? -1 : 1)); }
      else if (e.key === 'Escape') hide();
    });
    new ResizeObserver(() => { cancelAnimationFrame(box._raf); box._raf = requestAnimationFrame(render); }).observe(box);
    const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
    det.addEventListener('toggle', () => {
      if (!det.open || det.dataset.built) return;
      det.dataset.built = '1';
      det.append(MT.table([{ label: 'Month', render: (r) => fmt.my(r[0]) }, { label: cfg.name || 'Value', render: (r) => vfmt(r[1]) }],
        rows.slice().reverse(), { stack: false }));
    });
    wrap.append(det);
    return wrap;
  };

  /**
   * Fan of outcomes by step: a median line over a middle-half band and a lighter middle-80% band,
   * with each case as a thin gray line underneath (clipped to the bands' range so outliers cannot flatten the chart).
   * cfg: {cats:[labels], p10, p25, p50, p75, p90:[values], paths?:[[values]], fmt?(v), axisFmt?(v, dp), label,
   *       medianName?, pathName?, height?}
   */
  let fanSeq = 0;
  MT.chart.fan = function (cfg) {
    const wrap = h('div', { class: 'chartwrap' });
    wrap.append(h('div', { class: 'legend' },
      h('span', null, h('i', { class: 'key c1', 'aria-hidden': 'true' }), cfg.medianName || 'Median'),
      h('span', null, h('i', { class: 'key box band1', 'aria-hidden': 'true' }), 'Middle half'),
      h('span', null, h('i', { class: 'key box band2', 'aria-hidden': 'true' }), 'Middle 80%'),
      cfg.paths ? h('span', null, h('i', { class: 'key path', 'aria-hidden': 'true' }), cfg.pathName || 'Each case') : null));
    const box = h('div', { class: 'chart', tabindex: '0', role: 'img', 'aria-label': cfg.label });
    const tip = h('div', { class: 'tip', hidden: true });
    box.append(tip);
    wrap.append(box);
    const n = cfg.cats.length;
    const vfmt = cfg.fmt || ((v) => fmt.spct(v, 1));
    const afmt = cfg.axisFmt || ((v, dp) => fmt.spct(v, dp));
    const clipId = 'fanclip' + (++fanSeq);
    let state = null, idx = -1, svgEl = null;
    const line = (vals, X, Y) => vals.map((v, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('');
    const area = (a, b, X, Y) => line(a, X, Y) + b.map((v, i) => [i, v]).reverse().map(([i, v]) => `L${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join('') + 'Z';

    function render() {
      const W = box.clientWidth;
      if (!W) return;
      const H = cfg.height || (W < 520 ? 230 : 270);
      const vals = cfg.p10.concat(cfg.p90, [0]).filter((v) => v != null);
      const lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo) * 0.06 || 1;
      const nt = niceTicks(lo - pad, hi + pad, H < 250 ? 4 : 5);
      const dp = nt.step >= 1 ? 0 : 1;
      const tick = (t) => afmt(t, dp);
      const last = cfg.p50[n - 1];
      const left = Math.max(...nt.ticks.map((t) => textW(tick(t)))) + 10;
      const right = Math.min(90, textW(vfmt(last), 12) + 22), top = 10, bottom = 24;
      const pw = Math.max(60, W - left - right), ph = H - top - bottom;
      const X = (i) => left + i / (n - 1) * pw;
      const Y = (y) => top + (nt.hi - y) / (nt.hi - nt.lo) * ph;
      state = { X, Y, left, pw, top, ph };
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      g.append(svg('defs', null, svg('clipPath', { id: clipId }, svg('rect', { x: left, y: top, width: pw, height: ph }))));
      for (const t of nt.ticks) {
        const y = Math.round(Y(t)) + 0.5;
        g.append(svg('line', { class: 'gridline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, tick(t)));
      }
      const every = Math.ceil(n / Math.max(2, Math.floor(pw / 46)));
      cfg.cats.forEach((c, i) => {
        if (i % every && i !== n - 1) return;
        g.append(svg('text', { x: X(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle' }, c));
      });
      const clip = svg('g', { 'clip-path': `url(#${clipId})` });
      for (const p of cfg.paths || []) clip.append(svg('path', { class: 'fanpath', d: line(p, X, Y) }));
      clip.append(svg('path', { class: 'band2', d: area(cfg.p10, cfg.p90, X, Y) }));
      clip.append(svg('path', { class: 'band1', d: area(cfg.p25, cfg.p75, X, Y) }));
      g.append(clip);
      const y0 = Math.round(Y(0)) + 0.5;
      g.append(svg('line', { class: 'axisline', x1: left, x2: left + pw, y1: y0, y2: y0 }));
      g.append(svg('path', { class: 'series c1', d: line(cfg.p50, X, Y) }));
      g.append(svg('circle', { class: 'c1 ring', cx: X(n - 1), cy: Y(last), r: 3.5 }));
      g.append(svg('text', { class: 'end', x: X(n - 1) + 8, y: Y(last) + 4 }, vfmt(last)));
      const xh = svg('line', { class: 'xhair', y1: top, y2: top + ph, x1: -10, x2: -10, visibility: 'hidden' });
      const dot = svg('circle', { class: 'c1 ring', r: 4, cx: -10, cy: -10, visibility: 'hidden' });
      g.append(xh, dot, svg('rect', { class: 'hit', x: left, y: top, width: pw, height: ph }));
      state.xh = xh; state.dot = dot;
      if (svgEl) svgEl.replaceWith(g); else box.prepend(g);
      svgEl = g;
      if (idx >= 0) show(idx);
    }

    function show(i) {
      if (!state) return;
      idx = Math.max(0, Math.min(n - 1, i));
      const px = state.X(idx);
      state.xh.setAttribute('x1', px); state.xh.setAttribute('x2', px); state.xh.setAttribute('visibility', 'visible');
      state.dot.setAttribute('cx', px); state.dot.setAttribute('cy', state.Y(cfg.p50[idx])); state.dot.setAttribute('visibility', 'visible');
      MT.clear(tip);
      tip.append(h('div', { class: 't' }, cfg.cats[idx]),
        h('div', { class: 'row' }, h('i', { class: 'key c1' }), h('strong', null, vfmt(cfg.p50[idx])), h('span', { class: 'n' }, 'median')),
        h('div', { class: 'row' }, h('i', { class: 'key box band1' }), h('strong', null, `${vfmt(cfg.p25[idx])} to ${vfmt(cfg.p75[idx])}`), h('span', { class: 'n' }, 'middle half')),
        h('div', { class: 'row' }, h('i', { class: 'key box band2' }), h('strong', null, `${vfmt(cfg.p10[idx])} to ${vfmt(cfg.p90[idx])}`), h('span', { class: 'n' }, 'middle 80%')));
      tip.hidden = false;
      const tw = tip.offsetWidth, bw = box.clientWidth;
      let tx = px + 12;
      if (tx + tw > bw) tx = px - tw - 12;
      tip.style.left = Math.max(0, tx) + 'px';
      tip.style.top = '4px';
    }
    function hide() {
      idx = -1; tip.hidden = true;
      if (!state) return;
      state.xh.setAttribute('visibility', 'hidden');
      state.dot.setAttribute('visibility', 'hidden');
    }
    function fromPointer(e) {
      if (!state) return;
      const px = e.clientX - box.getBoundingClientRect().left;
      if (px < state.left - 8 || px > state.left + state.pw + 8) { hide(); return; }
      show(Math.round((px - state.left) / state.pw * (n - 1)));
    }
    box.addEventListener('pointermove', fromPointer);
    box.addEventListener('pointerdown', fromPointer);
    box.addEventListener('pointerleave', hide);
    box.addEventListener('pointercancel', hide);
    box.addEventListener('blur', hide);
    box.addEventListener('keydown', (e) => {
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home' || k === 'End') {
        e.preventDefault();
        const cur = idx < 0 ? n - 1 : idx;
        show(k === 'Home' ? 0 : k === 'End' ? n - 1 : cur + (k === 'ArrowLeft' ? -1 : 1));
      } else if (k === 'Escape') hide();
    });
    new ResizeObserver(() => { cancelAnimationFrame(box._raf); box._raf = requestAnimationFrame(render); }).observe(box);

    const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
    det.addEventListener('toggle', () => {
      if (!det.open || det.dataset.built) return;
      det.dataset.built = '1';
      const cols = [{ label: 'When', render: (i) => cfg.cats[i] }].concat(
        [['p10', 'Low 10%'], ['p25', 'Low quarter'], ['p50', 'Median'], ['p75', 'High quarter'], ['p90', 'High 10%']]
          .map(([key, label]) => ({ label, render: (i) => vfmt(cfg[key][i]) })));
      det.append(MT.table(cols, cfg.cats.map((_, i) => i), { stack: false, caption: cfg.label }));
    });
    wrap.append(det);
    return wrap;
  };

  /** Tiny trend line; the last point is marked. */
  MT.chart.spark = function (values, w = 96, hgt = 26) {
    const v = (values || []).filter((x) => x != null && isFinite(x));
    if (v.length < 2) return h('span', { class: 'muted' }, '');
    const lo = Math.min(...v), hi = Math.max(...v), span = hi - lo || 1;
    const X = (i) => 2 + i / (v.length - 1) * (w - 6), Y = (y) => 3 + (hi - y) / span * (hgt - 6);
    const d = v.map((y, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join('');
    return svg('svg', { class: 'spark', width: w, height: hgt, viewBox: `0 0 ${w} ${hgt}`, 'aria-hidden': 'true' },
      svg('path', { d }), svg('circle', { cx: X(v.length - 1), cy: Y(v[v.length - 1]), r: 2.5 }));
  };
})(window.MT);
