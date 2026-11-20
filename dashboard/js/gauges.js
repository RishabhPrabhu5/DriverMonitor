/* ─────────────────────────────────────────────────────────────
   SVG analog gauges (speedometer, fuel) with a smoothed needle,
   a glowing progress arc that follows the needle, and a soft
   bloom filter. Pure DOM/SVG — no dependencies.
   ───────────────────────────────────────────────────────────── */
(function (global) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function el(name, attrs, parent) {
    const e = document.createElementNS(NS, name);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  // angle: 0° = 12 o'clock, clockwise positive
  function polar(cx, cy, r, deg) {
    const a = (deg - 90) * Math.PI / 180;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  }
  function arcPath(cx, cy, r, a0, a1) {
    if (a1 - a0 < 0.01) a1 = a0 + 0.01;
    const [x0, y0] = polar(cx, cy, r, a0);
    const [x1, y1] = polar(cx, cy, r, a1);
    const large = (a1 - a0) > 180 ? 1 : 0;
    return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const lerp = (a, b, t) => a + (b - a) * t;
  function mixHex(a, b, t) {
    const pa = [1, 3, 5].map(i => parseInt(a.slice(i, i + 2), 16));
    const pb = [1, 3, 5].map(i => parseInt(b.slice(i, i + 2), 16));
    return '#' + pa.map((v, i) => Math.round(lerp(v, pb[i], t)).toString(16).padStart(2, '0')).join('');
  }
  const DISPLAY = "'Rajdhani', system-ui, sans-serif";
  const MONO = "'JetBrains Mono', ui-monospace, Menlo, monospace";

  class Gauge {
    constructor(svg, opts) {
      this.svg = svg;
      this.o = Object.assign({
        min: 0, max: 100,
        startAngle: -135, endAngle: 135,
        majorStep: 20, minorStep: 10,
        label: '', unit: '',
        zones: [],                 // [{from, to, color}]
        tickLabels: null,          // {value: 'text'} override
        format: v => String(Math.round(v)),
        subtext: null,             // fn(value) → string
        needleLength: 108,
        accent: '#58c4ff',
        hot: '#e3b341',            // arc colour as the needle nears max
        hotFrom: 0.6,              // fraction of range where arc starts blending to hot
      }, opts);
      this.value = this.o.min;
      this.display = this.o.min;
      this.build();
    }

    angleFor(v) {
      const { min, max, startAngle, endAngle } = this.o;
      const t = (clamp(v, min, max) - min) / (max - min);
      return startAngle + t * (endAngle - startAngle);
    }

    build() {
      const o = this.o, svg = this.svg, id = svg.id;
      const S = 300, cx = 150, cy = 150, r = 120;
      svg.setAttribute('viewBox', `0 0 ${S} ${S}`);
      svg.innerHTML = '';

      const defs = el('defs', {}, svg);
      const face = el('radialGradient', { id: `face-${id}` }, defs);
      el('stop', { offset: '0%', 'stop-color': '#16202c' }, face);
      el('stop', { offset: '80%', 'stop-color': '#0d131b' }, face);
      el('stop', { offset: '100%', 'stop-color': '#070a0e' }, face);
      const bezel = el('linearGradient', { id: `bezel-${id}`, x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
      el('stop', { offset: '0%', 'stop-color': '#3a4a5e' }, bezel);
      el('stop', { offset: '100%', 'stop-color': '#121a24' }, bezel);
      const glow = el('filter', { id: `glow-${id}`, x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
      el('feGaussianBlur', { stdDeviation: 3, result: 'b' }, glow);
      const m = el('feMerge', {}, glow);
      el('feMergeNode', { in: 'b' }, m); el('feMergeNode', { in: 'SourceGraphic' }, m);

      // bezel + face
      el('circle', { cx, cy, r: 147, fill: `url(#bezel-${id})` }, svg);
      el('circle', { cx, cy, r: 142, fill: '#05080c' }, svg);
      el('circle', { cx, cy, r: 138, fill: `url(#face-${id})` }, svg);
      el('circle', { cx, cy, r: 132, fill: 'none', stroke: 'rgba(255,255,255,.04)', 'stroke-width': 1 }, svg);

      // track
      el('path', { d: arcPath(cx, cy, r, o.startAngle, o.endAngle), fill: 'none', stroke: '#1e2a38', 'stroke-width': 6, 'stroke-linecap': 'round' }, svg);
      // progress arc (follows needle)
      this.arc = el('path', { d: arcPath(cx, cy, r, o.startAngle, o.startAngle), fill: 'none', stroke: o.accent, 'stroke-width': 6, 'stroke-linecap': 'round', filter: `url(#glow-${id})`, opacity: .95 }, svg);

      // zones (thin coloured arcs just outside the track)
      for (const z of o.zones) {
        el('path', {
          d: arcPath(cx, cy, r + 10, this.angleFor(z.from), this.angleFor(z.to)),
          fill: 'none', stroke: z.color, 'stroke-width': 3, 'stroke-linecap': 'round', opacity: .85,
        }, svg);
      }

      // ticks
      const ticks = el('g', { stroke: '#9fb0c3', 'stroke-linecap': 'round' }, svg);
      const labels = el('g', { fill: '#e6edf3', 'font-size': 17, 'font-weight': 600, 'text-anchor': 'middle', 'dominant-baseline': 'middle', style: `font-family:${DISPLAY}` }, svg);
      const step = o.minorStep || o.majorStep;
      for (let v = o.min; v <= o.max + 1e-9; v += step) {
        const isMajor = Math.abs(((v - o.min) / o.majorStep) - Math.round((v - o.min) / o.majorStep)) < 1e-6;
        const a = this.angleFor(v);
        const [x0, y0] = polar(cx, cy, isMajor ? r - 16 : r - 9, a);
        const [x1, y1] = polar(cx, cy, r - 5, a);
        el('line', { x1: x0, y1: y0, x2: x1, y2: y1, 'stroke-width': isMajor ? 2.5 : 1.2, opacity: isMajor ? 1 : .5 }, ticks);
        if (isMajor) {
          const [lx, ly] = polar(cx, cy, r - 34, a);
          const txt = o.tickLabels ? (o.tickLabels[v] ?? '') : String(Math.round(v));
          const t = el('text', { x: lx, y: ly }, labels);
          t.textContent = txt;
        }
      }

      // readout
      this.readout = el('text', { x: cx, y: cy + 46, 'text-anchor': 'middle', fill: '#f4f8fc', 'font-size': 46, 'font-weight': 700, style: `font-family:${DISPLAY}; letter-spacing:1px` }, svg);
      this.readout.textContent = o.format(this.value);
      const unit = el('text', { x: cx, y: cy + 68, 'text-anchor': 'middle', fill: '#9fb0c3', 'font-size': 12, 'letter-spacing': 3, style: `font-family:${MONO}` }, svg);
      unit.textContent = o.unit;
      this.sub = el('text', { x: cx, y: cy + 92, 'text-anchor': 'middle', fill: '#6b7b8f', 'font-size': 11, 'letter-spacing': 1.5, style: `font-family:${MONO}` }, svg);
      const lbl = el('text', { x: cx, y: cy - 44, 'text-anchor': 'middle', fill: '#6b7b8f', 'font-size': 12, 'letter-spacing': 4, style: `font-family:${DISPLAY}; font-weight:600` }, svg);
      lbl.textContent = o.label;

      // needle
      this.needle = el('g', { transform: `translate(${cx} ${cy}) rotate(${this.angleFor(this.value)})`, filter: `url(#glow-${id})` }, svg);
      el('path', { d: `M -3 16 L 0 -${o.needleLength} L 3 16 Z`, fill: o.accent, stroke: '#dff4ff', 'stroke-width': .4 }, this.needle);
      el('circle', { cx: 0, cy: 0, r: 10, fill: '#0b1119', stroke: o.accent, 'stroke-width': 2 }, this.needle);
      el('circle', { cx: 0, cy: 0, r: 3.5, fill: o.accent }, this.needle);
      // glass highlight
      el('ellipse', { cx: cx - 30, cy: cy - 70, rx: 90, ry: 40, fill: 'rgba(255,255,255,.025)' }, svg);
    }

    set(v) { this.value = clamp(v, this.o.min, this.o.max); }

    /** advance the smoothed needle; dt in ms */
    tick(dt) {
      const k = 1 - Math.exp(-dt / 120);         // ~120 ms time constant
      this.display += (this.value - this.display) * k;
      if (Math.abs(this.value - this.display) < 0.05) this.display = this.value;
      const a = this.angleFor(this.display);
      this.needle.setAttribute('transform', `translate(150 150) rotate(${a.toFixed(2)})`);
      this.arc.setAttribute('d', arcPath(150, 150, 120, this.o.startAngle, a));
      const frac = (this.display - this.o.min) / (this.o.max - this.o.min);
      const heat = clamp((frac - this.o.hotFrom) / (1 - this.o.hotFrom), 0, 1);
      this.arc.setAttribute('stroke', mixHex(this.o.accent, this.o.hot, heat));
      this.readout.textContent = this.o.format(this.display);
      if (this.o.subtext) this.sub.textContent = this.o.subtext(this.display);
    }
  }

  global.DM = global.DM || {};
  global.DM.Gauge = Gauge;
})(window);
