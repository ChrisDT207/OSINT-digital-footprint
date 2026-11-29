'use strict';
/* Small force-directed graph on a canvas: identifiers (circles) and the
   accounts they led to (rounded squares). Pan, zoom, drag, hover, click. */

(function () {
  const TYPE_COLOR = { username: '#60a5fa', email: '#2dd4bf', phone: '#f472b6', name: '#c4b5fd', discord: '#818cf8', domain: '#fbbf24' };
  const TONE_COLOR = { high: '#34d399', medium: '#60a5fa', low: '#fbbf24', verylow: '#f87171' };

  class ForceGraph {
    constructor(canvas, { onSelect } = {}) {
      this.c = canvas;
      this.ctx = canvas.getContext('2d');
      this.onSelect = onSelect;
      this.nodes = [];
      this.links = [];
      this.byId = new Map();
      this.view = { x: 0, y: 0, k: 1 };
      this.alpha = 1;
      this.hover = null;
      this.selected = null;
      this.minConfidence = 0;
      this.tip = null;
      this._raf = null;
      this._bind();
      this.resize();
    }

    _bind() {
      const c = this.c;
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(c.parentElement);
      let drag = null;
      const pt = (e) => {
        const r = c.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
      };
      const world = (p) => ({ x: (p.x - this.view.x) / this.view.k, y: (p.y - this.view.y) / this.view.k });
      c.addEventListener('mousedown', (e) => {
        const p = pt(e);
        const n = this.pick(world(p));
        drag = n ? { node: n, moved: false } : { pan: true, sx: p.x, sy: p.y, vx: this.view.x, vy: this.view.y, moved: false };
        c.classList.add('dragging');
      });
      this._onMove = (e) => {
        if (!this.c.isConnected) return;
        const p = pt(e);
        if (drag) {
          drag.moved = true;
          if (drag.node) {
            const w = world(p);
            drag.node.x = w.x;
            drag.node.y = w.y;
            drag.node.fixed = true;
            this.kick(0.3);
          } else {
            this.view.x = drag.vx + (p.x - drag.sx);
            this.view.y = drag.vy + (p.y - drag.sy);
            this.draw();
          }
          return;
        }
        if (e.target !== c) return;
        const n = this.pick(world(p));
        if (n !== this.hover) {
          this.hover = n;
          this.draw();
        }
        this._tip(n, p);
      };
      this._onUp = () => {
        if (!drag) return;
        if (drag.node && !drag.moved) this.select(drag.node);
        else if (drag.pan && !drag.moved) this.select(null);
        if (drag.node) drag.node.fixed = false;
        drag = null;
        c.classList.remove('dragging');
      };
      window.addEventListener('mousemove', this._onMove);
      window.addEventListener('mouseup', this._onUp);
      c.addEventListener('mouseleave', () => {
        this.hover = null;
        this._tip(null);
        this.draw();
      });
      c.addEventListener(
        'wheel',
        (e) => {
          e.preventDefault();
          const p = pt(e);
          const k = Math.max(0.2, Math.min(4, this.view.k * Math.exp(-e.deltaY * 0.0015)));
          this.view.x = p.x - ((p.x - this.view.x) * k) / this.view.k;
          this.view.y = p.y - ((p.y - this.view.y) * k) / this.view.k;
          this.view.k = k;
          this.draw();
        },
        { passive: false }
      );
    }

    _tip(n, p) {
      if (!this.tip) return;
      if (!n) {
        this.tip.hidden = true;
        return;
      }
      this.tip.hidden = false;
      this.tip.innerHTML = U.html`<b>${n.label}</b><div class="muted">${n.sub}</div>`.toString();
      this.tip.style.left = Math.min(p.x + 14, this.w - 290) + 'px';
      this.tip.style.top = p.y + 14 + 'px';
    }

    resize() {
      const r = this.c.parentElement.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = r.width;
      this.h = r.height;
      this.c.width = Math.max(1, r.width * dpr);
      this.c.height = Math.max(1, r.height * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!this._centered && r.width) {
        this.view.x = r.width / 2;
        this.view.y = r.height / 2;
        this._centered = true;
      }
      this.draw();
    }

    setData(snap) {
      const keep = new Map(this.nodes.map((n) => [n.id, n]));
      const nodes = [];
      for (const e of snap.entities) {
        if (e.status === 'skipped' && e.depth > 0) continue;
        nodes.push({ id: e.id, kind: 'entity', type: e.type, label: e.value, sub: `${e.type} · ${e.depth === 0 ? 'seed' : `confidence ${Math.round(e.confidence)}%`}`, r: e.depth === 0 ? 13 : 8, color: TYPE_COLOR[e.type] || '#999', seed: e.depth === 0, data: e });
      }
      for (const a of snap.accounts) {
        if (a.confidence < this.minConfidence) continue;
        nodes.push({ id: a.id, kind: 'account', label: `${a.site}${a.username ? ' · ' + a.username : ''}`, sub: `${a.confidence}% confidence · ${a.paths.map((p) => p.method).join(', ')}`, r: 5 + (a.confidence / 100) * 4, color: TONE_COLOR[a.band ? a.band.tone : 'low'], conf: a.confidence, data: a });
      }
      const ids = new Set(nodes.map((n) => n.id));
      for (const n of nodes) {
        const old = keep.get(n.id);
        if (old) {
          n.x = old.x;
          n.y = old.y;
          n.vx = old.vx;
          n.vy = old.vy;
        }
      }
      this.byId = new Map(nodes.map((n) => [n.id, n]));
      const links = snap.edges.filter((l) => ids.has(l.from) && ids.has(l.to)).map((l) => ({ s: this.byId.get(l.from), t: this.byId.get(l.to), label: l.label }));
      // place new nodes next to a neighbour so the layout grows smoothly
      for (const n of nodes) {
        if (n.x != null) continue;
        const l = links.find((x) => x.t === n && x.s.x != null) || links.find((x) => x.s === n && x.t.x != null);
        const base = l ? (l.t === n ? l.s : l.t) : { x: 0, y: 0 };
        const a = Math.random() * Math.PI * 2;
        n.x = base.x + Math.cos(a) * 40;
        n.y = base.y + Math.sin(a) * 40;
        n.vx = n.vy = 0;
      }
      const changed = nodes.length !== this.nodes.length || links.length !== this.links.length;
      this.nodes = nodes;
      this.links = links;
      if (this.selected) this.selected = this.byId.get(this.selected.id) || null;
      if (changed) this.kick(0.8);
      else this.draw();
    }

    kick(a = 0.5) {
      this.alpha = Math.max(this.alpha, a);
      if (!this._raf) this._raf = requestAnimationFrame(() => this.tick());
    }

    tick() {
      this._raf = null;
      const N = this.nodes;
      const alpha = this.alpha;
      // repulsion
      for (let i = 0; i < N.length; i++) {
        const a = N[i];
        for (let j = i + 1; j < N.length; j++) {
          const b = N[j];
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          let d2 = dx * dx + dy * dy;
          if (d2 < 0.01) {
            dx = Math.random() - 0.5;
            dy = Math.random() - 0.5;
            d2 = 0.5;
          }
          if (d2 > 250000) continue;
          const f = ((a.kind === 'entity' && b.kind === 'entity' ? 2600 : 900) * alpha) / d2;
          const d = Math.sqrt(d2);
          const fx = (dx / d) * f;
          const fy = (dy / d) * f;
          a.vx -= fx;
          a.vy -= fy;
          b.vx += fx;
          b.vy += fy;
        }
      }
      // springs
      for (const l of this.links) {
        const dx = l.t.x - l.s.x;
        const dy = l.t.y - l.s.y;
        const d = Math.sqrt(dx * dx + dy * dy) || 1;
        const target = l.s.kind === 'entity' && l.t.kind === 'entity' ? 120 : 62;
        const f = (d - target) * 0.04 * alpha;
        const fx = (dx / d) * f;
        const fy = (dy / d) * f;
        l.s.vx += fx;
        l.s.vy += fy;
        l.t.vx -= fx;
        l.t.vy -= fy;
      }
      for (const n of N) {
        n.vx -= n.x * 0.004 * alpha;
        n.vy -= n.y * 0.004 * alpha;
        if (n.seed) {
          n.vx -= n.x * 0.05;
          n.vy -= n.y * 0.05;
        }
        if (n.fixed) {
          n.vx = n.vy = 0;
          continue;
        }
        n.vx *= 0.82;
        n.vy *= 0.82;
        n.x += Math.max(-30, Math.min(30, n.vx));
        n.y += Math.max(-30, Math.min(30, n.vy));
      }
      this.alpha *= 0.985;
      this.draw();
      if (this.alpha > 0.02) this._raf = requestAnimationFrame(() => this.tick());
    }

    pick(w) {
      for (let i = this.nodes.length - 1; i >= 0; i--) {
        const n = this.nodes[i];
        const dx = n.x - w.x;
        const dy = n.y - w.y;
        const r = n.r + 4 / this.view.k;
        if (dx * dx + dy * dy <= r * r) return n;
      }
      return null;
    }

    select(n) {
      this.selected = n;
      this.draw();
      if (this.onSelect) this.onSelect(n);
    }

    fit() {
      if (!this.nodes.length) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const n of this.nodes) {
        x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x); y1 = Math.max(y1, n.y);
      }
      const k = Math.max(0.2, Math.min(2, 0.85 * Math.min(this.w / (x1 - x0 + 80), this.h / (y1 - y0 + 80))));
      this.view.k = k;
      this.view.x = this.w / 2 - ((x0 + x1) / 2) * k;
      this.view.y = this.h / 2 - ((y0 + y1) / 2) * k;
      this.draw();
    }

    draw() {
      const g = this.ctx;
      g.clearRect(0, 0, this.w, this.h);
      g.save();
      g.translate(this.view.x, this.view.y);
      g.scale(this.view.k, this.view.k);
      const focus = this.hover || this.selected;
      const near = new Set();
      if (focus) {
        near.add(focus);
        for (const l of this.links) if (l.s === focus || l.t === focus) near.add(l.s).add(l.t);
      }
      // edges
      for (const l of this.links) {
        const on = focus && (l.s === focus || l.t === focus);
        g.strokeStyle = on ? 'rgba(45,212,191,0.75)' : focus ? 'rgba(120,135,160,0.08)' : 'rgba(120,135,160,0.22)';
        g.lineWidth = (on ? 1.6 : 1) / this.view.k;
        g.beginPath();
        g.moveTo(l.s.x, l.s.y);
        g.lineTo(l.t.x, l.t.y);
        g.stroke();
      }
      // nodes
      for (const n of this.nodes) {
        const dim = focus && !near.has(n);
        g.globalAlpha = dim ? 0.25 : 1;
        g.fillStyle = n.color;
        if (n.kind === 'entity') {
          g.beginPath();
          g.arc(n.x, n.y, n.r, 0, Math.PI * 2);
          g.fill();
          if (n.seed) {
            g.strokeStyle = 'rgba(255,255,255,0.85)';
            g.lineWidth = 2.5 / this.view.k;
            g.stroke();
          }
        } else {
          const s = n.r * 1.7;
          roundRect(g, n.x - s / 2, n.y - s / 2, s, s, 3);
          g.fill();
        }
        if (n === this.selected) {
          g.strokeStyle = '#fff';
          g.lineWidth = 2 / this.view.k;
          g.beginPath();
          g.arc(n.x, n.y, n.r + 5, 0, Math.PI * 2);
          g.stroke();
        }
      }
      // labels
      g.globalAlpha = 1;
      g.textAlign = 'center';
      g.textBaseline = 'top';
      const fs = 11 / Math.max(0.6, this.view.k);
      g.font = `${fs}px "Segoe UI", system-ui, sans-serif`;
      for (const n of this.nodes) {
        const show = n.kind === 'entity' || near.has(n) || this.view.k > 1.4 || (n.conf >= 75 && this.view.k > 0.8);
        if (!show || (focus && !near.has(n) && n.kind !== 'entity')) continue;
        const text = n.label.length > 34 ? n.label.slice(0, 33) + '…' : n.label;
        g.fillStyle = focus && !near.has(n) ? 'rgba(185,195,210,0.3)' : n.kind === 'entity' ? '#e7ecf3' : '#b9c3d2';
        g.fillText(text, n.x, n.y + n.r + 4);
      }
      g.restore();
    }

    destroy() {
      if (this._raf) cancelAnimationFrame(this._raf);
      this._ro.disconnect();
      window.removeEventListener('mousemove', this._onMove);
      window.removeEventListener('mouseup', this._onUp);
    }
  }

  function roundRect(g, x, y, w, h, r) {
    g.beginPath();
    g.moveTo(x + r, y);
    g.arcTo(x + w, y, x + w, y + h, r);
    g.arcTo(x + w, y + h, x, y + h, r);
    g.arcTo(x, y + h, x, y, r);
    g.arcTo(x, y, x + w, y, r);
    g.closePath();
  }

  window.ForceGraph = ForceGraph;
  window.GRAPH_COLORS = { TYPE_COLOR, TONE_COLOR };
})();
