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

  /** Ticks for a log scale: 1-2-5 (or 1-3, or powers of ten) times powers of ten; plain ticks when the range is narrow. */
  function logTicks(lo, hi, want) {
    if (hi / lo < 4) {
      const nt = niceTicks(lo, hi, want);
      return { ticks: nt.ticks.filter((t) => t >= lo && t <= hi), step: nt.step };
    }
    const make = (ms) => {
      const r = [];
      for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
        for (const m of ms) { const v = +(m * Math.pow(10, e)).toPrecision(6); if (v >= lo && v <= hi) r.push(v); }
      }
      return r;
    };
    for (const ms of [[1, 2, 5], [1, 3], [1]]) { const r = make(ms); if (r.length <= want + 2) return { ticks: r, step: Math.min(...r) }; }
    const r = make([1]), k = Math.ceil(r.length / (want + 1));
    const t = r.filter((_, i) => i % k === 0);
    return { ticks: t, step: Math.min(...t) };
  }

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
   * cfg: {series:[{name, short?, rows:[[date|cat, value]], slot?}], fmt(v), axisFmt?(v), height?, refs?:[{y, label}], marks?:[{x, y, label}],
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
      // marked points (e.g. past peaks), each with a short label above it
      let lastLab = -Infinity;
      for (const mk of (cfg.marks || []).slice().sort((a, b) => String(a.x).localeCompare(String(b.x)))) {
        const mx = cat ? cfg.cats.indexOf(mk.x) : ms(mk.x);
        if (mx == null || !isFinite(mx) || (cat && mx < 0)) continue;
        const px = X(mx), py = Y(mk.y);
        g.append(svg('circle', { class: 'mark', cx: px, cy: py, r: 3.5 }));
        if (mk.label && px - lastLab >= textW(mk.label) + 8) {
          g.append(svg('text', { class: 'marklab', x: Math.min(Math.max(px, left + 14), left + pw - 14), y: py - 9, 'text-anchor': 'middle' }, mk.label));
          lastLab = px;
        }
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

  /* ------------------------------------------------------------ candles with an overview strip */
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const etFmtParts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', hourCycle: 'h23' });
  function etParts(t) {
    const o = {};
    for (const p of etFmtParts.formatToParts(new Date(t))) o[p.type] = p.value;
    const y = +o.year, mo = +o.month - 1, d = +o.day;
    return { y, mo, d, h: (+o.hour) % 24, mi: +o.minute, wd: WD[new Date(Date.UTC(y, mo, d)).getUTCDay()] };
  }
  function utcParts(t) {
    const d = new Date(t);
    return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(), h: 0, mi: 0, wd: WD[d.getUTCDay()] };
  }

  /** Decode the engine's compact columns: day or minute gaps, close changes and offsets, in 1/s of a point
   *  (s is 1000 for yields, 100 for index points). */
  MT.decodeBars = function (enc) {
    if (!enc) return [];
    const intraday = enc.m0 != null, k = enc.s || 1000;
    const gaps = intraday ? enc.dm : enc.dt;
    let m = intraday ? enc.m0 : Date.parse(enc.d0 + 'T00:00:00Z') / 60000, c = 0;
    const out = new Array(gaps.length);
    for (let i = 0; i < gaps.length; i++) {
      m += intraday ? gaps[i] : gaps[i] * 1440;
      c += enc.c[i];
      out[i] = { t: m * 60000, o: (c + enc.o[i]) / k, h: (c + enc.h[i]) / k, l: (c + enc.l[i]) / k, c: c / k };
    }
    return out;
  };

  function regroup(bars, keyOf) {
    const out = [];
    let last = null;
    for (const b of bars) {
      const k = keyOf(b.t);
      if (out.length && k === last) {
        const x = out[out.length - 1];
        if (b.h > x.h) x.h = b.h;
        if (b.l < x.l) x.l = b.l;
        x.c = b.c;
      } else { out.push({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }); last = k; }
    }
    return out;
  }
  const etDayKey = (t) => { const p = etParts(t); return p.y * 400 + p.mo * 32 + p.d; };
  function chunk(bars, k) {
    const out = [];
    let run = 0, day = null;
    for (const b of bars) {
      const dk = etDayKey(b.t);
      if (out.length && run < k && dk === day) {
        const x = out[out.length - 1];
        if (b.h > x.h) x.h = b.h;
        if (b.l < x.l) x.l = b.l;
        x.c = b.c; run++;
      } else { out.push({ ...b }); run = 1; day = dk; }
    }
    return out;
  }
  const minutesLabel = (mins) => mins % 60 === 0 ? (mins === 60 ? 'Hourly' : `${mins / 60}-hour`) : `${mins}-minute`;
  const TIERS = [
    { key: 'i5', mins: 5, intraday: true }, { key: 'i30', mins: 30, intraday: true },
    { key: 'd', name: 'Daily', len: DAY }, { key: 'w', name: 'Weekly', len: 7 * DAY }, { key: 'm', name: 'Monthly', len: 31 * DAY },
    { key: 'q', name: 'Quarterly', len: 92 * DAY }, { key: 'y', name: 'Yearly', len: 366 * DAY },
  ];
  function lowerBound(a, t) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < t) lo = m + 1; else hi = m; } return lo; }

  /** Decoded tiers plus quarterly and yearly candles built from the monthly ones, and the overall time span. */
  MT.prepTiers = function (enc) {
    const T = {};
    for (const d of TIERS.slice(0, 5)) T[d.key] = MT.decodeBars(enc[d.key]);
    if (T.m.length) {
      T.q = regroup(T.m, (t) => { const d = new Date(t); return d.getUTCFullYear() * 4 + Math.floor(d.getUTCMonth() / 3); });
      T.y = regroup(T.m, (t) => new Date(t).getUTCFullYear());
    }
    const present = TIERS.filter((d) => T[d.key] && T[d.key].length);
    T.start = present.length ? Math.min(...present.map((d) => T[d.key][0].t)) : 0;
    T.end = present.length ? Math.max(...present.map((d) => { const a = T[d.key]; return a[a.length - 1].t + (d.intraday ? d.mins * 60000 : DAY); })) : 0;
    return T;
  };
  const toMs = (v) => typeof v === 'number' ? v : Date.parse(String(v).slice(0, 10) + 'T00:00:00Z');
  const msGaps = (gaps) => (gaps || []).map(([a, b]) => [toMs(a), toMs(b)]);
  const overlaps = (gaps, t0, t1) => (gaps || []).some(([a, b]) => a < t1 && b > t0);

  /** The finest set of candles that covers the window without crowding it. With `only`, that tier or nothing. */
  function pickBars(T, t0, t1, maxBars, gaps, only) {
    for (const def of TIERS) {
      if (only && def.key !== only.key) continue;
      const all = T[def.key];
      if (!all || all.length < 1) continue;
      if ((def.key === 'd' || def.key === 'w') && overlaps(gaps, t0, t1)) continue;   // the daily record has a hole here
      const len = def.intraday ? def.mins * 60000 : def.len;
      // a tier that starts well inside the window would show only part of it; intraday tiers get a night's slack,
      // since a window that starts at midnight has no trading until the morning
      const slack = def.intraday ? 20 * 3600000 : len;
      if (!only && all[0].t > t0 + slack && all[0].t > T.start + len) continue;
      const i0 = lowerBound(all, t0 - (def.intraday ? 0 : len * 0.5)), i1 = lowerBound(all, t1);
      let bars = all.slice(i0, i1);
      if (bars.length < (only ? 1 : 2)) continue;
      let name = def.name, k = 1;
      if (def.intraday) {
        k = only ? only.k : Math.max(1, Math.ceil(bars.length / maxBars));
        if (k > 1) bars = chunk(bars, k);
        name = minutesLabel(def.mins * k);
      } else if (!only && bars.length > maxBars) continue;
      return { bars, def, name, k, prev: i0 > 0 ? all[i0 - 1] : null };
    }
    if (only) return null;
    return { bars: T.y || [], def: TIERS[TIERS.length - 1], name: 'Yearly', k: 1, prev: null };
  }

  function barLabel(b, def) {
    if (def.intraday) {
      const p = etParts(b.t);
      const h12 = p.h % 12 || 12;
      return `${p.wd} ${MT.MON[p.mo]} ${p.d}, ${h12}:${String(p.mi).padStart(2, '0')} ${p.h < 12 ? 'a.m.' : 'p.m.'} ET`;
    }
    const iso = new Date(b.t).toISOString().slice(0, 10);
    if (def.key === 'd') return `${fmt.wd(iso)} ${fmt.mdy(iso)}`;
    if (def.key === 'w') return `Week of ${fmt.mdy(iso)}`;
    if (def.key === 'm') return fmt.my(iso);
    if (def.key === 'q') return fmt.q(iso);
    return String(new Date(b.t).getUTCFullYear());
  }

  /**
   * Axis labels at the most important boundaries: years, then months, days and hours while every boundary of that kind
   * still fits with at least minGap between labels. Round years and quarter months are placed first.
   */
  function boundaryTicks(bars, def, X, minGap) {
    const parts = bars.map((b) => def.intraday ? etParts(b.t) : utcParts(b.t));
    const span = bars.length ? bars[bars.length - 1].t - bars[0].t : 0;
    const textOf = (lvl, p) => {
      if (lvl >= 4 || (lvl === 0.5 && span > 400 * DAY)) return String(p.y);
      if (lvl >= 3 || (lvl === 0.5 && span > 40 * DAY)) return MT.MON[p.mo];
      if (lvl >= 2 || (lvl === 0.5 && (!def.intraday || span > 1.2 * DAY))) return def.intraday && span > 1.2 * DAY ? `${p.wd} ${p.d}` : `${MT.MON[p.mo]} ${p.d}`;
      return `${p.h % 12 || 12}${p.h < 12 ? ' a.m.' : ' p.m.'}`;
    };
    const round = (lvl, p) => lvl >= 4 ? (p.y % 100 === 0 ? 0.5 : p.y % 50 === 0 ? 0.4 : p.y % 10 === 0 ? 0.3 : p.y % 5 === 0 ? 0.2 : p.y % 2 === 0 ? 0.1 : 0)
      : lvl >= 3 ? (p.mo % 3 === 0 ? 0.1 : 0) : 0;
    const cands = [];
    parts.forEach((p, i) => {
      let lvl;
      if (i === 0) lvl = 0.5;
      else { const q = parts[i - 1]; lvl = p.y !== q.y ? 4 : p.mo !== q.mo ? 3 : p.d !== q.d ? 2 : p.h !== q.h ? 1 : 0; }
      if (lvl > 0) { const text = textOf(lvl, p); cands.push({ i, lvl, text, w: textW(text), x: X(i), score: Math.floor(lvl) + round(lvl, p) }); }
    });
    const chosen = [];
    const fits = (c) => chosen.every((o) => Math.abs(o.x - c.x) >= (o.w + c.w) / 2 + minGap);
    // the first candle is labeled at the level its text belongs to, when there is room; it never blocks finer levels
    const first = cands.find((c) => c.lvl === 0.5);
    if (first) first.score = first.as = /^\d{4}$/.test(first.text) ? 4 : MT.MON.includes(first.text) ? 3 : /\.m\.$/.test(first.text) ? 1 : 2;
    for (const lv of [4, 3, 2, 1]) {
      let rejected = false;
      for (const c of cands.filter((x) => x.lvl === lv || (x === first && first.as === lv)).sort((a, b) => b.score - a.score || a.i - b.i)) {
        if (fits(c)) chosen.push(c); else if (c !== first) rejected = true;
      }
      if (rejected) break;
    }
    return chosen.sort((a, b) => a.i - b.i).map((c) => ({ i: c.i, text: c.text }));
  }

  /** The stretch of history a date falls in ([from, until, text, short]); the most specific one wins. */
  function eraAt(eras, t) {
    if (!eras) return null;
    const d = new Date(t).toISOString().slice(0, 10);
    let best = null;
    for (const e of eras) if (e[0] <= d && d < e[1] && (!best || e[0] > best[0])) best = e;
    return best;
  }

  /** Overview strip: the whole history as a thin line, with the window as a box you can drag, resize or move by keyboard. */
  function makeNav(nav, o) {
    // o: {line: [{t, c}], start, end, win (array, shared), minSpan(t), clamp(a, b), changed(final), log?}
    let NX = null, NXinv = null, drag = null, svgEl = null;
    function draw() {
      const W = nav.clientWidth;
      if (!W || !o.line.length) return;
      const H = 66, pad = 2, lh = 48, win = o.win;
      const span = o.end - o.start || 1;
      NX = (t) => pad + (t - o.start) / span * (W - 2 * pad);
      NXinv = (x) => o.start + (x - pad) / (W - 2 * pad) * span;
      let lo = Infinity, hi = -Infinity;
      for (const b of o.line) { if (b.c < lo) lo = b.c; if (b.c > hi) hi = b.c; }
      const lg = o.log && lo > 0, f = (v) => (lg ? Math.log(v) : v);
      const NY = (v) => 5 + (f(hi) - f(v)) / ((f(hi) - f(lo)) || 1) * (lh - 8);
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      const pts = o.line.map((b) => `${NX(b.t).toFixed(1)},${NY(b.c).toFixed(1)}`);
      g.append(svg('path', { class: 'navarea', d: `M${NX(o.line[0].t).toFixed(1)},${lh}L${pts.join('L')}L${NX(o.line[o.line.length - 1].t).toFixed(1)},${lh}Z` }));
      g.append(svg('path', { class: 'navline', d: 'M' + pts.join('L') }));
      g.append(svg('line', { class: 'axisline', x1: 0, x2: W, y1: lh + 0.5, y2: lh + 0.5 }));
      const y0 = new Date(o.start).getUTCFullYear(), y1 = new Date(o.end).getUTCFullYear();
      const every = [1, 2, 5, 10, 20, 25, 50].find((s) => (y1 - y0) / s <= Math.max(2, Math.floor(W / 64))) || 50;
      for (let y = Math.ceil(y0 / every) * every; y <= y1; y += every) {
        const x = NX(Date.UTC(y, 0, 1));
        if (x < 14 || x > W - 14) continue;
        g.append(svg('line', { class: 'axisline', x1: Math.round(x) + 0.5, x2: Math.round(x) + 0.5, y1: lh, y2: lh + 3 }));
        g.append(svg('text', { x, y: H - 3, 'text-anchor': 'middle' }, String(y)));
      }
      let x0 = NX(win[0]), x1 = NX(win[1]);
      if (x1 - x0 < 6) { const m = (x0 + x1) / 2; x0 = Math.max(0, m - 3); x1 = Math.min(W, x0 + 6); }
      // everything outside the window is dimmed, so the part on the chart above stands out
      g.append(svg('rect', { class: 'navmask', x: 0, y: 0, width: Math.max(0, x0), height: lh }));
      g.append(svg('rect', { class: 'navmask', x: x1, y: 0, width: Math.max(0, W - x1), height: lh }));
      g.append(svg('rect', { class: 'navwin', x: x0, y: 0.5, width: Math.max(6, x1 - x0), height: lh - 1, rx: 2 }));
      for (const x of [x0, x1]) {
        g.append(svg('rect', { class: 'navhandle', x: x - 5, y: lh / 2 - 12, width: 10, height: 24, rx: 3 }));
        g.append(svg('path', { class: 'navgrip', d: `M${(x - 1.5).toFixed(1)},${lh / 2 - 6}v12M${(x + 1.5).toFixed(1)},${lh / 2 - 6}v12` }));
      }
      if (svgEl) svgEl.replaceWith(g); else nav.append(g);
      svgEl = g;
      nav.setAttribute('aria-valuetext', `${new Date(win[0]).toISOString().slice(0, 10)} to ${new Date(win[1]).toISOString().slice(0, 10)}`);
    }
    const set = (a, b, final) => { const c = o.clamp(a, b); o.win[0] = c[0]; o.win[1] = c[1]; o.changed(final); };
    nav.addEventListener('pointerdown', (e) => {
      if (!NX) return;
      const win = o.win, px = e.clientX - nav.getBoundingClientRect().left;
      const x0 = NX(win[0]), x1 = NX(win[1]);
      let kind = Math.abs(px - x0) <= 12 && x1 - x0 > 20 ? 'l' : Math.abs(px - x1) <= 12 ? 'r' : (px > x0 && px < x1) ? 'pan' : 'jump';
      if (kind === 'jump') {
        const span = win[1] - win[0], t = NXinv(px);
        set(t - span / 2, t + span / 2, false);
        kind = 'pan';
      }
      drag = { kind, x: px, w: o.win.slice() };
      nav.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    nav.addEventListener('pointermove', (e) => {
      if (!drag || !NX) return;
      const px = e.clientX - nav.getBoundingClientRect().left;
      const dt = NXinv(px) - NXinv(drag.x), w = drag.w;
      if (drag.kind === 'pan') set(w[0] + dt, w[1] + dt, false);
      else if (drag.kind === 'l') { const a = Math.max(o.start, Math.min(w[0] + dt, w[1] - o.minSpan(w[0] + dt))); o.win[0] = a; o.changed(false); }
      else { const b = Math.min(o.end, Math.max(w[1] + dt, o.win[0] + o.minSpan(o.win[0]))); o.win[1] = b; o.changed(false); }
    });
    const endDrag = () => { if (drag) { drag = null; o.changed(true); } };
    nav.addEventListener('pointerup', endDrag);
    nav.addEventListener('pointercancel', endDrag);
    nav.addEventListener('keydown', (e) => {
      const win = o.win, span = win[1] - win[0], k = e.key;
      const zoom = (f) => { const c = (win[0] + win[1]) / 2, s = Math.max(span * f, o.minSpan(c)); set(c - s / 2, c + s / 2, true); };
      if (k === 'ArrowLeft' || k === 'ArrowRight') { e.preventDefault(); const d = span * 0.1 * (k === 'ArrowLeft' ? -1 : 1); set(win[0] + d, win[1] + d, true); }
      else if (k === '+' || k === '=') { e.preventDefault(); zoom(0.7); }
      else if (k === '-' || k === '_') { e.preventDefault(); zoom(1 / 0.7); }
      else if (k === 'Home') { e.preventDefault(); set(o.start, o.start + span, true); }
      else if (k === 'End') { e.preventDefault(); set(o.end - span, o.end, true); }
    });
    return { draw };
  }

  /**
   * Zoom out and zoom in buttons. A window that ends at the latest data keeps the latest data in view; otherwise the
   * zoom is around the middle of the window. o: {win, clamp, minSpan, end, changed()}
   */
  function zoomButtons(o) {
    const go = (f) => {
      const w = o.win, span = w[1] - w[0], c = (w[0] + w[1]) / 2;
      const s = Math.max(span * f, o.minSpan(c));
      const atEnd = o.end - w[1] < span * 0.02;
      const n = atEnd ? o.clamp(o.end - s, o.end) : o.clamp(c - s / 2, c + s / 2);
      if (n[0] === w[0] && n[1] === w[1]) return;
      w[0] = n[0]; w[1] = n[1];
      o.changed();
    };
    return h('div', { class: 'zoombtns', role: 'group', 'aria-label': 'Zoom' },
      h('button', { type: 'button', class: 'zb', title: 'Zoom out: show more time', 'aria-label': 'Zoom out', onclick: () => go(1 / 0.6) }, '\u2212'),
      h('button', { type: 'button', class: 'zb', title: 'Zoom in: show less time', 'aria-label': 'Zoom in', onclick: () => go(0.6) }, '+'));
  }

  function clampTo(start, end) {
    return (a, b) => {
      const span = Math.min(b - a, end - start);
      if (a < start) { a = start; b = a + span; }
      if (b > end) { b = end; a = b - span; }
      return [Math.max(start, a), b];
    };
  }

  /**
   * Move through history on the chart itself: drag it sideways (mouse, pen or finger), scroll sideways (a trackpad,
   * or Shift with the mouse wheel), and zoom with Ctrl and the wheel or a trackpad pinch. An up-and-down wheel still
   * scrolls the page, an up-and-down swipe still scrolls on a phone, and a tap still shows the hover box.
   * o: {win (shared array), clamp(a, b), minSpan(t), plot() -> {left, pw} or null, timeAt(px), changed(final), dragging(on)}
   */
  function addPan(box, o) {
    let drag = null, wheelT = 0;
    const set = (a, b) => {
      const c = o.clamp(a, b);
      if (c[0] === o.win[0] && c[1] === o.win[1]) return;
      o.win[0] = c[0]; o.win[1] = c[1];
      o.changed(false);
    };
    box.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !o.plot()) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, w: o.win.slice(), moved: false };
    });
    box.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      if (!drag.moved) {
        // a few pixels of slack, and mostly sideways, so a tap or a page scroll is not taken for a drag
        if (Math.abs(dx) < 6 || Math.abs(dx) < Math.abs(e.clientY - drag.y)) return;
        drag.moved = true;
        try { box.setPointerCapture(e.pointerId); } catch (err) { /* the pointer is already gone */ }
        box.classList.add('panning');
        o.dragging(true);
      }
      const p = o.plot();
      if (!p) return;
      const dt = -dx / p.pw * (drag.w[1] - drag.w[0]);   // dragging to the right goes back in time
      set(drag.w[0] + dt, drag.w[1] + dt);
    });
    const end = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const moved = drag.moved;
      drag = null;
      box.classList.remove('panning');
      if (moved) { o.dragging(false); o.changed(true); }
    };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
    box.addEventListener('wheel', (e) => {
      const p = o.plot();
      if (!p) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? p.pw : 1;   // lines or pages, in pixels
      let dx = e.deltaX * unit, dy = e.deltaY * unit;
      const span = o.win[1] - o.win[0];
      if (e.ctrlKey) {
        // zoom around the point under the pointer; wheel toward you (or pinch in) shows more years
        e.preventDefault();
        const px = e.clientX - box.getBoundingClientRect().left;
        const t = o.timeAt(px), r = Math.max(0, Math.min(1, (t - o.win[0]) / (span || 1)));
        const ns = Math.max(Math.min(span, o.minSpan(t)), span * Math.exp(Math.max(-0.5, Math.min(0.5, dy * 0.002))));
        set(t - r * ns, t - r * ns + ns);
      } else {
        if (e.shiftKey && !dx) { dx = dy; dy = 0; }
        if (Math.abs(dx) <= Math.abs(dy)) return;
        e.preventDefault();
        const dt = dx / p.pw * span;
        set(o.win[0] + dt, o.win[1] + dt);
      }
      clearTimeout(wheelT);
      wheelT = setTimeout(() => o.changed(true), 300);
    }, { passive: false });
  }

  /**
   * One yield as candlesticks (or a close line) over a time window, with the overview strip below.
   * cfg: {tiers (encoded), name, fmt(v), axisFmt(v, dp), window: [t0, t1], mode: 'candles'|'line', eras?, gaps?: [[ms, ms]],
   *       onWindow?([t0, t1]), height?, change?(close, prevClose) -> text, scale?: 'lin'|'log'|'auto', onScale?(isLog),
   *       upText?, downText?}
   * scale 'auto' uses a log scale when the window spans more than 15 years, so early history is not flattened.
   */
  MT.chart.candles = function (cfg) {
    const T = MT.prepTiers(cfg.tiers);
    const gaps = msGaps(cfg.gaps);
    const navLine = T.m.length ? T.m : T.w.length ? T.w : T.d;
    const dailyStart = T.d.length ? T.d[0].t : Infinity;
    const vfmt = cfg.fmt || ((v) => fmt.n(v, 2) + '%');
    const afmt = cfg.axisFmt || ((v, dp) => fmt.n(v, dp) + '%');
    const clamp = clampTo(T.start, T.end);
    const win = clamp(...(cfg.window || [T.start, T.end]));
    let mode = cfg.mode || 'candles', scale = cfg.scale || 'lin', wasLog = null;

    const wrap = h('div', { class: 'chartwrap candles' });
    const info = h('div', { class: 'cinfo', 'aria-live': 'polite' });
    const box = h('div', { class: 'chart', tabindex: '0', role: 'img' });
    const tip = h('div', { class: 'tip', hidden: true });
    box.append(tip);
    const nav = h('div', { class: 'cnav', tabindex: '0', role: 'group', 'aria-label': 'Overview of the whole history. Drag the box or its edges, or use the arrow keys to move it and plus or minus to zoom.' });

    let cur = null, state = null, idx = -1, svgEl = null, raf = 0;
    const minSpan = (a) => (a >= dailyStart ? 14 : 182) * DAY;
    const N = makeNav(nav, { line: navLine, start: T.start, end: T.end, win, minSpan, clamp, log: scale !== 'lin',
      changed: (final) => { soon(); if (final && cfg.onWindow) cfg.onWindow(win.slice()); } });
    const zb = zoomButtons({ win, clamp, minSpan, end: T.end, changed: () => { idx = -1; soon(); if (cfg.onWindow) cfg.onWindow(win.slice()); } });
    wrap.append(h('div', { class: 'chead' }, info, zb), box, nav);

    function render() {
      const W = box.clientWidth;
      if (!W) return;
      const H = cfg.height || (W < 520 ? 250 : W < 900 ? 320 : 380);
      const top = 10, bottom = 24, right = Math.max(62, textW(vfmt(T.d.length ? T.d[T.d.length - 1].c : 0), 12) + 18);
      const maxBars = Math.max(16, Math.floor((W - 110) / (mode === 'line' ? 0.5 : 3.2)));
      cur = pickBars(T, win[0], win[1], maxBars, gaps);
      const bars = cur.bars, n = bars.length;
      if (!n) {
        const g0 = svg('svg', { viewBox: `0 0 ${W} 60`, height: 60, 'aria-hidden': 'true' }, svg('text', { x: W / 2, y: 34, 'text-anchor': 'middle' }, 'No data in this window.'));
        if (svgEl) svgEl.replaceWith(g0); else box.prepend(g0);
        svgEl = g0; state = null; cur = null; info.textContent = '';
        N.draw();
        return;
      }
      let lo = Infinity, hi = -Infinity;
      for (const b of bars) {
        const a = mode === 'line' ? b.c : b.l, z = mode === 'line' ? b.c : b.h;
        if (a < lo) lo = a;
        if (z > hi) hi = z;
      }
      const isLog = lo > 0 && (scale === 'log' || (scale === 'auto' && win[1] - win[0] > 15 * 365.25 * DAY));
      if (isLog !== wasLog) { wasLog = isLog; if (cfg.onScale) cfg.onScale(isLog); }
      let nt, Y;
      if (isLog) {
        const L0 = Math.log(lo), L1 = Math.log(hi), lp = (L1 - L0) * 0.05 || 0.01;
        const a = L0 - lp, b = L1 + lp;
        nt = logTicks(Math.exp(a), Math.exp(b), H < 260 ? 4 : 6);
        Y = (v) => top + (b - Math.log(Math.max(v, 1e-9))) / (b - a) * (H - top - bottom);
      } else {
        const pad = (hi - lo) * 0.06 || 0.05;
        // padding never pushes the axis below zero when every value is at or above it
        nt = niceTicks(lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad, H < 260 ? 4 : 5);
        Y = (v) => top + (nt.hi - v) / (nt.hi - nt.lo) * (H - top - bottom);
      }
      const dp = nt.step >= 1 ? 0 : nt.step >= 0.1 ? 1 : 2;
      const left = Math.max(...nt.ticks.map((t) => textW(afmt(t, dp)))) + 10;
      const pw = Math.max(60, W - left - right), ph = H - top - bottom;
      const slot = pw / n;
      const X = (i) => left + (i + 0.5) * slot;
      state = { X, Y, left, pw, top, ph, slot, n };

      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      for (const t of nt.ticks) {
        const y = Math.round(Y(t)) + 0.5;
        g.append(svg('line', { class: 'gridline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, afmt(t, dp)));
      }
      g.append(svg('line', { class: 'axisline', x1: left, x2: left + pw, y1: top + ph + 0.5, y2: top + ph + 0.5 }));
      for (const tk of boundaryTicks(bars, cur.def, X, 18)) {
        const x = Math.round(X(tk.i)) + 0.5;
        g.append(svg('line', { class: 'axisline', x1: x, x2: x, y1: top + ph, y2: top + ph + 4 }));
        g.append(svg('text', { x, y: H - 6, 'text-anchor': tk.i === 0 ? 'start' : 'middle' }, tk.text));
      }
      if (mode === 'line') {
        g.append(svg('path', { class: 'series c1', d: bars.map((b, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(b.c).toFixed(1)}`).join('') }));
      } else {
        const bw = Math.max(1, Math.min(13, slot * 0.66));
        let wu = '', wd = '', bu = '', bd = '', fl = '';
        bars.forEach((b, i) => {
          const x = Math.round(X(i)) + 0.5;
          const yh = Y(b.h), yl = Y(b.l), yo = Y(b.o), yc = Y(b.c);
          const up = b.c > b.o, flat = Math.abs(yc - yo) < 1;
          if (yl - yh >= 1) { const wick = `M${x},${yh.toFixed(1)}V${yl.toFixed(1)}`; if (up) wu += wick; else wd += wick; }
          const x0 = Math.round(X(i) - bw / 2) + 0.5;
          if (flat) fl += `M${x0 - 0.5},${Math.round(yc) + 0.5}h${Math.max(2, Math.round(bw))}`;
          else {
            const yT = Math.round(Math.min(yo, yc)) + 0.5, ht = Math.max(1, Math.round(Math.abs(yc - yo)));
            const w = Math.max(1, Math.round(bw) - 1);
            const rect = `M${x0},${yT}h${w}v${ht}h${-w}Z`;
            if (up) bu += rect; else bd += rect;
          }
        });
        g.append(svg('path', { class: 'wick up', d: wu }), svg('path', { class: 'wick dn', d: wd }),
          svg('path', { class: 'body up', d: bu }), svg('path', { class: 'body dn', d: bd }), svg('path', { class: 'body flat', d: fl }));
      }
      const lb = bars[n - 1], ly = Y(lb.c);
      g.append(svg('line', { class: 'lastline', x1: left, x2: left + pw, y1: Math.round(ly) + 0.5, y2: Math.round(ly) + 0.5 }));
      const lt = vfmt(lb.c);
      g.append(svg('rect', { class: 'lastbox', x: left + pw + 4, y: ly - 9, width: textW(lt, 12) + 10, height: 18, rx: 4 }));
      g.append(svg('text', { class: 'lasttext', x: left + pw + 9, y: ly + 4 }, lt));
      const xh = svg('line', { class: 'xhair', y1: top, y2: top + ph, x1: -10, x2: -10, visibility: 'hidden' });
      g.append(xh, svg('rect', { class: 'hit', x: left, y: top, width: pw, height: ph }));
      state.xh = xh;
      if (svgEl) svgEl.replaceWith(g); else box.prepend(g);
      svgEl = g;
      const first = barLabel(bars[0], cur.def), last = barLabel(lb, cur.def);
      info.textContent = `${cur.name} ${mode === 'line' ? 'closes' : 'candles'} · ${first} to ${last} · ${n.toLocaleString()} ${mode === 'line' ? 'points' : 'candles'}${isLog ? ' · log scale' : ''}`;
      box.setAttribute('aria-label', `${cfg.name}: ${cur.name.toLowerCase()} ${mode === 'line' ? 'closes' : 'candles'} from ${first} to ${last}. Latest ${lt}. Use the arrow keys to read each one.`);
      if (idx >= 0) show(Math.min(idx, n - 1)); else hideTip();
      N.draw();
      if (det.open) fillTable();
    }

    function show(i) {
      if (!state || !cur) return;
      idx = Math.max(0, Math.min(state.n - 1, i));
      const b = cur.bars[idx];
      const px = state.X(idx);
      state.xh.setAttribute('x1', px); state.xh.setAttribute('x2', px); state.xh.setAttribute('visibility', 'visible');
      const prev = idx > 0 ? cur.bars[idx - 1] : cur.prev;
      const ch = prev ? (b.c - prev.c) * 100 : null;
      const chText = !prev ? null : cfg.change ? cfg.change(b.c, prev.c) : `${ch > 0 ? '+' : ch < 0 ? '−' : ''}${fmt.n(Math.abs(ch), 1)} bp`;
      MT.clear(tip);
      tip.append(h('div', { class: 't' }, barLabel(b, cur.def)));
      const row = (k, v) => h('div', { class: 'row' }, h('span', { class: 'n k' }, k), h('strong', null, v));
      if (mode === 'line') tip.append(row('Close', vfmt(b.c)));
      else tip.append(row('Open', vfmt(b.o)), row('High', vfmt(b.h)), row('Low', vfmt(b.l)), row('Close', vfmt(b.c)));
      if (chText) tip.append(row('Change', chText));
      const era = eraAt(cfg.eras, b.t);
      if (era) tip.append(h('div', { class: 'era' }, era[3] || era[2]));
      tip.hidden = false;
      const tw = tip.offsetWidth, bw = box.clientWidth;
      let tx = px + 12;
      if (tx + tw > bw) tx = px - tw - 12;
      tip.style.left = Math.max(0, tx) + 'px';
      tip.style.top = '4px';
    }
    function hideTip() {
      idx = -1; tip.hidden = true;
      if (state && state.xh) state.xh.setAttribute('visibility', 'hidden');
    }
    let panning = false;
    function fromPointer(e) {
      if (!state || panning) return;
      const px = e.clientX - box.getBoundingClientRect().left;
      if (px < state.left - 6 || px > state.left + state.pw + 6) { hideTip(); return; }
      show(Math.floor((px - state.left) / state.slot));
    }
    // registered before the hover box, so a drag hides the box instead of moving it
    addPan(box, { win, clamp, minSpan,
      plot: () => (state && cur ? state : null),
      timeAt: (px) => cur.bars[Math.max(0, Math.min(state.n - 1, Math.floor((px - state.left) / state.slot)))].t,
      changed: (final) => { soon(); if (final && cfg.onWindow) cfg.onWindow(win.slice()); },
      dragging: (on) => { panning = on; if (on) hideTip(); } });
    box.addEventListener('pointermove', fromPointer);
    box.addEventListener('pointerdown', fromPointer);
    box.addEventListener('pointerleave', hideTip);
    box.addEventListener('pointercancel', hideTip);
    box.addEventListener('blur', hideTip);
    box.addEventListener('keydown', (e) => {
      if (!state) return;
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home' || k === 'End') {
        e.preventDefault();
        const c0 = idx < 0 ? state.n - 1 : idx;
        show(k === 'Home' ? 0 : k === 'End' ? state.n - 1 : c0 + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (k === 'Escape') hideTip();
    });
    function soon() { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); }
    new ResizeObserver(soon).observe(box);

    const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
    function fillTable() {
      for (const el of Array.from(det.children)) if (el.tagName !== 'SUMMARY') el.remove();
      if (!cur) return;
      const rows = cur.bars.slice(-60).reverse();
      const cols = [{ label: cur.def.intraday ? 'Time (ET)' : 'Period', render: (b) => barLabel(b, cur.def) }];
      if (mode !== 'line') cols.push({ label: 'Open', render: (b) => vfmt(b.o) }, { label: 'High', render: (b) => vfmt(b.h) }, { label: 'Low', render: (b) => vfmt(b.l) });
      cols.push({ label: 'Close', render: (b) => vfmt(b.c) });
      det.append(MT.table(cols, rows, { stack: false, caption: `${cfg.name}, ${cur.name.toLowerCase()}` }),
        cur.bars.length > 60 ? h('p', { class: 'small muted' }, `The latest 60 of ${cur.bars.length.toLocaleString()} shown.`) : null);
    }
    det.addEventListener('toggle', () => { if (det.open) fillTable(); });
    wrap.append(det);

    return {
      el: wrap,
      setWindow(a, b) { const c = clamp(a, b); win[0] = c[0]; win[1] = c[1]; idx = -1; soon(); },
      setMode(m) { mode = m; idx = -1; soon(); },
      setScale(sc) { scale = sc; idx = -1; soon(); },
      extent: () => [T.start, T.end],
    };
  };

  /**
   * Several yields together as lines on one axis, over the same window, with the overview strip.
   * cfg: {series: [{key, name, short, slot, dash?, tiers (encoded), gaps?}], window, onWindow?, fmt, axisFmt, height?}
   * The longest record sets the spacing; the others follow it point for point.
   */
  MT.chart.compare = function (cfg) {
    const S = cfg.series.map((s) => ({ ...s, gaps: msGaps(s.gaps), T: MT.prepTiers(s.tiers) })).filter((s) => s.T.end > 0);
    const wrap = h('div', { class: 'chartwrap candles' });
    if (!S.length) { wrap.append(h('div', { class: 'empty' }, 'No data.')); return { el: wrap, setWindow() {}, extent: () => [0, 0] }; }
    const start = Math.min(...S.map((s) => s.T.start)), end = Math.max(...S.map((s) => s.T.end));
    const longest = S.slice().sort((a, b) => a.T.start - b.T.start)[0];
    const vfmt = cfg.fmt || ((v) => fmt.n(v, 2) + '%');
    const afmt = cfg.axisFmt || ((v, dp) => fmt.n(v, dp) + '%');
    const clamp = clampTo(start, end);
    const win = clamp(...(cfg.window || [start, end]));
    const legend = h('div', { class: 'legend' });
    const info = h('div', { class: 'cinfo', 'aria-live': 'polite' });
    const box = h('div', { class: 'chart', tabindex: '0', role: 'img' });
    const tip = h('div', { class: 'tip', hidden: true });
    box.append(tip);
    const nav = h('div', { class: 'cnav', tabindex: '0', role: 'group', 'aria-label': 'Overview of the whole history. Drag the box or its edges, or use the arrow keys to move it and plus or minus to zoom.' });
    let state = null, idx = -1, svgEl = null, raf = 0, lines = [], times = [], def = null;
    const dailyStart = Math.max(...S.map((s) => s.T.d.length ? s.T.d[0].t : Infinity).filter(isFinite), 0) || Infinity;
    const minSpan = (a) => (a >= dailyStart ? 14 : 182) * DAY;
    const N = makeNav(nav, { line: longest.T.m, start, end, win, minSpan, clamp,
      changed: (final) => { soon(); if (final && cfg.onWindow) cfg.onWindow(win.slice()); } });
    const zb = zoomButtons({ win, clamp, minSpan, end, changed: () => { idx = -1; soon(); if (cfg.onWindow) cfg.onWindow(win.slice()); } });
    wrap.append(legend, h('div', { class: 'chead' }, info, zb), box, nav);
    const keyEl = (s) => h('i', { class: `key c${s.slot}${s.dash ? ' dash' : ''}`, 'aria-hidden': 'true' });

    function render() {
      const W = box.clientWidth;
      if (!W) return;
      const H = cfg.height || (W < 520 ? 250 : W < 900 ? 320 : 380);
      const maxBars = Math.max(30, Math.floor((W - 120) * 1.5));
      // the longest record that has data here sets the spacing
      let pick = null;
      for (const s of S.slice().sort((a, b) => a.T.start - b.T.start)) {
        const p = pickBars(s.T, win[0], win[1], maxBars, s.gaps);
        if (p && p.bars.length >= 2) { pick = p; break; }
      }
      lines = S.map((s) => {
        let p = pick && pickBars(s.T, win[0], win[1], maxBars, s.gaps, { key: pick.def.key, k: pick.k });
        if (!p && pick && (pick.def.key === 'd' || pick.def.key === 'w')) p = pickBars(s.T, win[0], win[1], maxBars, null, { key: 'm', k: 1 });
        return { s, bars: p ? p.bars : [] };
      });
      MT.clear(legend);
      for (const l of lines) legend.append(h('span', null, keyEl(l.s), l.s.name, l.bars.length ? null : h('em', { class: 'muted' }, pick && pick.def.intraday ? ' (no intraday data)' : ' (no data here)')));
      const drawn = lines.filter((l) => l.bars.length);
      if (!pick || !drawn.length) {
        const g0 = svg('svg', { viewBox: `0 0 ${W} 60`, height: 60, 'aria-hidden': 'true' }, svg('text', { x: W / 2, y: 34, 'text-anchor': 'middle' }, 'No data in this window.'));
        if (svgEl) svgEl.replaceWith(g0); else box.prepend(g0);
        svgEl = g0; state = null; info.textContent = '';
        N.draw();
        return;
      }
      def = pick.def;
      const unit = def.intraday ? def.mins * 60000 * pick.k : def.len;
      for (const l of drawn) l.tol = 1.6 * Math.max(unit, l.bars.length > 1 ? medianGap(l.bars.map((b) => b.t)) : 0);
      times = Array.from(new Set(drawn.flatMap((l) => l.bars.map((b) => b.t)))).sort((a, b) => a - b);
      const at = new Map(times.map((t, i) => [t, i]));
      let lo = Infinity, hi = -Infinity;
      for (const l of drawn) for (const b of l.bars) { if (b.c < lo) lo = b.c; if (b.c > hi) hi = b.c; }
      const pad = (hi - lo) * 0.06 || 0.05;
      // padding never pushes the axis below zero when every value is at or above it
      const nt = niceTicks(lo >= 0 ? Math.max(0, lo - pad) : lo - pad, hi + pad, H < 260 ? 4 : 5);
      const dp = nt.step >= 1 ? 0 : nt.step >= 0.1 ? 1 : 2;
      const ends = drawn.map((l) => ({ l, text: `${l.s.short} ${vfmt(l.bars[l.bars.length - 1].c)}` }));
      const left = Math.max(...nt.ticks.map((t) => textW(afmt(t, dp)))) + 10;
      const right = Math.min(150, Math.max(...ends.map((e) => textW(e.text, 12))) + 30);
      const top = 10, bottom = 24;
      const pw = Math.max(60, W - left - right), ph = H - top - bottom;
      const n = times.length, slot = pw / n;
      const X = (i) => left + (i + 0.5) * slot;
      const Y = (v) => top + (nt.hi - v) / (nt.hi - nt.lo) * ph;
      state = { X, Y, left, pw, top, ph, slot, n };
      const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, height: H, 'aria-hidden': 'true', focusable: 'false' });
      for (const t of nt.ticks) {
        const y = Math.round(Y(t)) + 0.5;
        g.append(svg('line', { class: 'gridline', x1: left, x2: left + pw, y1: y, y2: y }));
        g.append(svg('text', { x: left - 8, y: y + 4, 'text-anchor': 'end' }, afmt(t, dp)));
      }
      g.append(svg('line', { class: 'axisline', x1: left, x2: left + pw, y1: top + ph + 0.5, y2: top + ph + 0.5 }));
      for (const tk of boundaryTicks(times.map((t) => ({ t })), def, X, 18)) {
        const x = Math.round(X(tk.i)) + 0.5;
        g.append(svg('line', { class: 'axisline', x1: x, x2: x, y1: top + ph, y2: top + ph + 4 }));
        g.append(svg('text', { x, y: H - 6, 'text-anchor': tk.i === 0 ? 'start' : 'middle' }, tk.text));
      }
      for (const l of drawn) {
        g.append(svg('path', { class: `series c${l.s.slot}${l.s.dash ? ' dash' : ''}`, d: l.bars.map((b, i) => `${i ? 'L' : 'M'}${X(at.get(b.t)).toFixed(1)},${Y(b.c).toFixed(1)}`).join('') }));
      }
      // end labels in text ink beside a short key in the series color, nudged apart
      const lab = ends.map((e) => ({ ...e, y0: Y(e.l.bars[e.l.bars.length - 1].c), x0: X(at.get(e.l.bars[e.l.bars.length - 1].t)) })).sort((a, b) => a.y0 - b.y0);
      let last = -Infinity;
      for (const l of lab) { l.y = Math.max(l.y0, last + 15); last = l.y; }
      const over = last - (top + ph);
      if (over > 0) for (const l of lab) l.y -= over;
      for (let i = lab.length - 2; i >= 0; i--) lab[i].y = Math.min(lab[i].y, lab[i + 1].y - 15);
      for (const l of lab) {
        const lx = left + pw + 8;
        g.append(svg('circle', { class: `c${l.l.s.slot} ring`, cx: l.x0, cy: l.y0, r: 3.5 }));
        if (Math.abs(l.y - l.y0) > 2 || l.x0 < left + pw - 2) g.append(svg('path', { class: 'leader', d: `M${l.x0 + 4},${l.y0}L${lx - 3},${l.y}` }));
        g.append(svg('text', { class: 'end', x: lx, y: l.y + 4 }, l.text));
      }
      const xh = svg('line', { class: 'xhair', y1: top, y2: top + ph, x1: -10, x2: -10, visibility: 'hidden' });
      g.append(xh, svg('rect', { class: 'hit', x: left, y: top, width: pw, height: ph }));
      state.xh = xh;
      if (svgEl) svgEl.replaceWith(g); else box.prepend(g);
      svgEl = g;
      const first = barLabel({ t: times[0] }, def), lastL = barLabel({ t: times[n - 1] }, def);
      const name = def.intraday ? minutesLabel(def.mins * pick.k) : def.name;
      info.textContent = `${name} closes · ${first} to ${lastL}`;
      box.setAttribute('aria-label', `${drawn.map((l) => l.s.name).join(', ')}: ${name.toLowerCase()} closes from ${first} to ${lastL}. ` +
        drawn.map((l) => `${l.s.name} latest ${vfmt(l.bars[l.bars.length - 1].c)}`).join('; ') + '. Use the arrow keys to read each point.');
      if (idx >= 0) show(Math.min(idx, n - 1)); else hideTip();
      N.draw();
      if (det.open) fillTable();
    }
    function valueAt(l, t) {
      const i = lowerBound(l.bars, t + 1) - 1;
      return i >= 0 && t - l.bars[i].t <= l.tol ? l.bars[i].c : null;
    }
    function show(i) {
      if (!state) return;
      idx = Math.max(0, Math.min(state.n - 1, i));
      const t = times[idx], px = state.X(idx);
      state.xh.setAttribute('x1', px); state.xh.setAttribute('x2', px); state.xh.setAttribute('visibility', 'visible');
      MT.clear(tip);
      tip.append(h('div', { class: 't' }, barLabel({ t }, def)));
      for (const l of lines) {
        if (!l.bars.length) continue;
        const v = valueAt(l, t);
        tip.append(h('div', { class: 'row' }, keyEl(l.s), h('strong', null, v == null ? 'n/a' : vfmt(v)), h('span', { class: 'n' }, l.s.name)));
      }
      tip.hidden = false;
      const tw = tip.offsetWidth, bw = box.clientWidth;
      let tx = px + 12;
      if (tx + tw > bw) tx = px - tw - 12;
      tip.style.left = Math.max(0, tx) + 'px';
      tip.style.top = '4px';
    }
    function hideTip() { idx = -1; tip.hidden = true; if (state && state.xh) state.xh.setAttribute('visibility', 'hidden'); }
    let panning = false;
    function fromPointer(e) {
      if (!state || panning) return;
      const px = e.clientX - box.getBoundingClientRect().left;
      if (px < state.left - 6 || px > state.left + state.pw + 6) { hideTip(); return; }
      show(Math.floor((px - state.left) / state.slot));
    }
    addPan(box, { win, clamp, minSpan,
      plot: () => state,
      timeAt: (px) => times[Math.max(0, Math.min(state.n - 1, Math.floor((px - state.left) / state.slot)))],
      changed: (final) => { soon(); if (final && cfg.onWindow) cfg.onWindow(win.slice()); },
      dragging: (on) => { panning = on; if (on) hideTip(); } });
    box.addEventListener('pointermove', fromPointer);
    box.addEventListener('pointerdown', fromPointer);
    box.addEventListener('pointerleave', hideTip);
    box.addEventListener('pointercancel', hideTip);
    box.addEventListener('blur', hideTip);
    box.addEventListener('keydown', (e) => {
      if (!state) return;
      const k = e.key;
      if (k === 'ArrowLeft' || k === 'ArrowRight' || k === 'Home' || k === 'End') {
        e.preventDefault();
        const c0 = idx < 0 ? state.n - 1 : idx;
        show(k === 'Home' ? 0 : k === 'End' ? state.n - 1 : c0 + (k === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 10 : 1));
      } else if (k === 'Escape') hideTip();
    });
    function soon() { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); }
    new ResizeObserver(soon).observe(box);
    const det = h('details', { class: 'data' }, h('summary', null, 'Show the numbers'));
    function fillTable() {
      for (const el of Array.from(det.children)) if (el.tagName !== 'SUMMARY') el.remove();
      if (!times.length) return;
      const rows = times.slice(-60).reverse();
      const cols = [{ label: def.intraday ? 'Time (ET)' : 'Period', render: (t) => barLabel({ t }, def) }]
        .concat(lines.filter((l) => l.bars.length).map((l) => ({ label: l.s.short, render: (t) => { const v = valueAt(l, t); return v == null ? '' : vfmt(v); } })));
      det.append(MT.table(cols, rows, { stack: false, caption: 'Yields together' }),
        times.length > 60 ? h('p', { class: 'small muted' }, `The latest 60 of ${times.length.toLocaleString()} shown.`) : null);
    }
    det.addEventListener('toggle', () => { if (det.open) fillTable(); });
    wrap.append(det);
    return {
      el: wrap,
      setWindow(a, b) { const c = clamp(a, b); win[0] = c[0]; win[1] = c[1]; idx = -1; soon(); },
      extent: () => [start, end],
    };
  };
})(window.MT);
