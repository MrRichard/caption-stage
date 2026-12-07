// Mind-map screen.
//  - Shows the region you're currently in (e.g. Mars: Awastore, the pub, the people there).
//  - The most recently mentioned person glows for a few minutes ("spotlight").
//  - Discussed things in *other* regions that connect to what's on screen get a
//    note at the screen edge with a line to it ("Hora - sister of Joanna - Fewlia Base · Jupiter").
//  - With no current location yet, everything discussed is shown.
// Data comes from the main process; this window only lays it out and animates it.
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const cs = window.cs || demoBridge();
  const svg = document.getElementById('map');
  const gEdges = document.getElementById('edges');
  const gLabels = document.getElementById('edge-labels');
  const gNodes = document.getElementById('nodes');
  const noteLines = document.getElementById('note-lines');
  const notesBox = document.getElementById('notes');

  const RECENT_MS = 45000;
  const NOTE_W = 270;
  const NOTE_MARGIN = 24;

  const nodes = new Map();   // on-screen nodes (simulated)
  let edges = [];            // edges between on-screen nodes
  let notes = [];            // { id, el, links:[{from, label}], ... }
  let lastGraph = { nodes: [], edges: [], hinted: [], hintEdges: [], current: null };
  let types = {};
  let saved = {};
  let opts = { showHinted: false, highlightMinutes: 5, floatingMinutes: 10 };
  let alpha = 0;
  let running = false;
  let view = null;
  let dirtyPositions = false;
  let spotlightId = null;

  const svgEl = (tag, attrs = {}) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const div = (cls, text) => Object.assign(document.createElement('div'), { className: cls, textContent: text || '' });
  const radius = (n) => (n.hinted ? 12 : 16 + 7 * Math.sqrt(n.count || 1) + (n.isPlace ? 10 : 0));

  // ------------------------------------------------------------ what goes where
  function partition(graph) {
    const focus = graph.current?.region || null;
    const now = Date.now();
    const byId = new Map(graph.nodes.map((n) => [n.id, n]));
    const on = new Set();
    for (const n of graph.nodes) if (!focus || n.region === focus) on.add(n.id);
    // Things with no place (concepts, groups, items): on screen if recent or tied to what's on screen.
    for (const n of graph.nodes) {
      if (n.region || on.has(n.id)) continue;
      const recent = now - (n.lastSeen || 0) < opts.floatingMinutes * 60000;
      const tied = graph.edges.some((e) => (e.from === n.id && on.has(e.to)) || (e.to === n.id && on.has(e.from)));
      if (recent || tied) on.add(n.id);
    }
    // Off-screen things connected to on-screen things become edge notes.
    const noteMap = new Map();
    for (const e of graph.edges) {
      const inside = on.has(e.from) ? e.from : on.has(e.to) ? e.to : null;
      const outside = inside === e.from ? e.to : e.from;
      if (!inside || on.has(outside) || !byId.has(outside)) continue;
      if (!noteMap.has(outside)) noteMap.set(outside, { ...byId.get(outside), links: [] });
      const fromName = byId.get(e.from).name, toName = byId.get(e.to).name;
      const label = e.label ? `${fromName} — ${e.label} ${toName}` : `mentioned with ${byId.get(inside).name}`;
      noteMap.get(outside).links.push({ from: inside, label, kind: e.kind });
    }
    return { focus, on, notes: [...noteMap.values()] };
  }

  function pickSpotlight(graph) {
    const limit = opts.highlightMinutes * 60000;
    const now = Date.now();
    const best = graph.nodes
      .filter((n) => n.spotlight && now - (n.lastSeen || 0) < limit)
      .sort((a, b) => b.lastSeen - a.lastSeen)[0];
    return best?.id || null;
  }

  // ------------------------------------------------------------ graph -> scene
  function apply(graph, { mentioned = [] } = {}) {
    lastGraph = graph;
    const part = partition(graph);
    const want = new Map();
    for (const n of graph.nodes) if (part.on.has(n.id)) want.set(n.id, { ...n, hinted: false });
    if (opts.showHinted) {
      for (const h of graph.hinted || []) {
        if (!want.has(h.id) && (!part.focus || h.region === part.focus)) want.set(h.id, { ...h, name: '?', hinted: true, count: 0 });
      }
    }

    for (const [id, n] of nodes) {
      if (!want.has(id)) { n.el.remove(); nodes.delete(id); }
    }

    const allEdges = [...graph.edges, ...(opts.showHinted ? graph.hintEdges || [] : [])];
    for (const [id, d] of want) {
      let n = nodes.get(id);
      if (!n) {
        n = { ...d, vx: 0, vy: 0 };
        place(n, allEdges);
        n.el = makeNode();
        nodes.set(id, n);
        gNodes.append(n.el);
        requestAnimationFrame(() => requestAnimationFrame(() => n.el.classList.remove('entering')));
      } else {
        Object.assign(n, d);
      }
      updateNode(n);
    }

    edges = allEdges.filter((e) => nodes.has(e.from) && nodes.has(e.to));
    buildEdges();
    buildNotes(part.notes);

    for (const id of mentioned) {
      const n = nodes.get(id);
      if (!n) continue;
      n.el.classList.remove('pulse');
      void n.el.getBoundingClientRect();
      n.el.classList.add('pulse');
    }
    const hot = new Set(mentioned);
    for (const e of edges) e.el.classList.toggle('hot', hot.has(e.from) && hot.has(e.to));
    setTimeout(() => edges.forEach((e) => e.el.classList.remove('hot')), 4000);

    const here = document.getElementById('here');
    here.replaceChildren();
    if (graph.current) here.append('You are here', Object.assign(document.createElement('b'), { textContent: graph.current.name }));

    document.body.classList.toggle('has-nodes', nodes.size > 0);
    renderLegend();
    refreshTimed();
    kick(0.9);
  }

  function place(n, allEdges) {
    if (saved[n.id]) { n.x = saved[n.id].x; n.y = saved[n.id].y; return; }
    const link = allEdges.find((e) => (e.from === n.id && nodes.has(e.to)) || (e.to === n.id && nodes.has(e.from)));
    const anchor = link && nodes.get(link.from === n.id ? link.to : link.from);
    const a = Math.random() * Math.PI * 2;
    if (anchor) {
      n.x = anchor.x + Math.cos(a) * 90;
      n.y = anchor.y + Math.sin(a) * 90;
    } else {
      let cx = 0, cy = 0;
      for (const m of nodes.values()) { cx += m.x; cy += m.y; }
      const k = nodes.size || 1;
      n.x = cx / k + Math.cos(a) * 260;
      n.y = cy / k + Math.sin(a) * 260;
    }
  }

  function makeNode() {
    const g = svgEl('g', { class: 'node entering' });
    g.append(
      svgEl('circle', { class: 'halo' }),
      svgEl('circle', { class: 'ring' }),
      svgEl('circle', { class: 'body' }),
      svgEl('text', { class: 'label' }),
      svgEl('text', { class: 'pin' }),
    );
    return g;
  }

  function updateNode(n) {
    const r = radius(n);
    const [halo, ring, body, label, pin] = n.el.children;
    n.el.setAttribute('class', `node type-${n.type}${n.isPlace ? ' is-place' : ''}${n.hinted ? ' hinted' : ''}`);
    n.el.classList.toggle('here', lastGraph.current?.id === n.id);
    n.el.style.color = n.color || '#9fb0c8';
    halo.setAttribute('r', r * 2.6);
    ring.setAttribute('r', r);
    body.setAttribute('r', r);
    body.setAttribute('fill', n.color || '#9fb0c8');
    body.setAttribute('fill-opacity', '0.9');
    body.setAttribute('stroke', '#ffffff');
    body.setAttribute('stroke-opacity', '0.35');
    label.textContent = n.name;
    label.setAttribute('y', r + 28);
    pin.textContent = 'YOU ARE HERE';
    pin.setAttribute('y', -r - 14);
  }

  function buildEdges() {
    gEdges.replaceChildren();
    gLabels.replaceChildren();
    for (const e of edges) {
      e.el = svgEl('line', { class: `edge ${e.kind === 'co-mention' ? 'co' : e.kind === 'hint' ? 'hint' : ''}` });
      if (e.kind === 'co-mention') e.el.setAttribute('stroke-width', Math.min(5, 1.5 + Math.log2(e.weight || 1)));
      gEdges.append(e.el);
      if (e.label) {
        e.labelEl = svgEl('text', { class: 'edge-label' });
        e.labelEl.textContent = e.label;
        gLabels.append(e.labelEl);
      }
    }
  }

  function buildNotes(list) {
    const keep = new Set(list.map((n) => n.id));
    for (const n of notes) if (!keep.has(n.id)) { n.el.remove(); n.line?.remove(); }
    const old = new Map(notes.map((n) => [n.id, n]));
    notes = list.map((n) => {
      const prev = old.get(n.id);
      const el = prev?.el || div('note entering');
      el.replaceChildren(
        div('n-name', n.name),
        ...n.links.slice(0, 2).map((l) => div('n-rel', l.label)),
        div('n-where', [n.homeName, n.regionName].filter((x, i, a) => x && a.indexOf(x) === i).join(' · ')),
      );
      el.style.setProperty('--c', n.color || '#9fb0c8');
      if (!prev) {
        notesBox.append(el);
        requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('entering')));
      }
      return { ...n, el, lines: prev?.lines || [] };
    });
    layoutNotes();
  }

  /** Stack notes on the right edge, then the left, grouped by region. */
  function layoutNotes() {
    const W = window.innerWidth, H = window.innerHeight;
    const sorted = [...notes].sort((a, b) => (a.regionName || '').localeCompare(b.regionName || '') || a.name.localeCompare(b.name));
    const cols = { right: [], left: [] };
    sorted.forEach((n, i) => (i % 2 === 0 || cols.left.length >= cols.right.length ? cols.right : cols.left).push(n));
    for (const [side, list] of Object.entries(cols)) {
      const heights = list.map((n) => n.el.offsetHeight || 90);
      const total = heights.reduce((a, b) => a + b, 0) + (list.length - 1) * 14;
      let y = Math.max(70, (H - total) / 2);
      list.forEach((n, i) => {
        n.side = side;
        n.x = side === 'right' ? W - NOTE_W - NOTE_MARGIN : NOTE_MARGIN;
        n.y = y;
        n.h = heights[i];
        n.el.style.left = `${n.x}px`;
        n.el.style.top = `${n.y}px`;
        y += heights[i] + 14;
      });
    }
  }

  function renderLegend() {
    const present = new Set([...nodes.values()].filter((n) => !n.hinted).map((n) => n.type));
    const legend = document.getElementById('legend');
    legend.replaceChildren(...[...present].map((t) => {
      const s = document.createElement('span');
      s.textContent = types[t]?.label || t;
      s.style.setProperty('--c', types[t]?.color || '#9fb0c8');
      return s;
    }));
  }

  /** Time-based looks: recent glow and the person spotlight. */
  function refreshTimed() {
    const now = Date.now();
    spotlightId = pickSpotlight(lastGraph);
    for (const n of nodes.values()) {
      n.el.classList.toggle('recent', !n.hinted && now - (n.lastSeen || 0) < RECENT_MS);
      n.el.classList.toggle('spotlight', n.id === spotlightId);
    }
    for (const n of notes) n.el.classList.toggle('spot', n.id === spotlightId);
    if (!running) draw();
  }

  // ------------------------------------------------------------ physics
  function kick(a) {
    alpha = Math.max(alpha, a);
    if (!running) { running = true; requestAnimationFrame(tick); }
  }

  function step() {
    const list = [...nodes.values()];
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        let dx = b.x - a.x, dy = b.y - a.y;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; d2 = 1; }
        const d = Math.sqrt(d2);
        const minD = radius(a) + radius(b) + 70;
        let f = 26000 / d2;
        if (d < minD) f += (minD - d) * 0.5;
        const fx = (dx / d) * f, fy = (dy / d) * f;
        a.vx -= fx; a.vy -= fy;
        b.vx += fx; b.vy += fy;
      }
    }
    for (const e of edges) {
      const a = nodes.get(e.from), b = nodes.get(e.to);
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const rest = (e.kind === 'co-mention' ? 260 : e.kind === 'hint' ? 150 : 190) + radius(a) + radius(b);
      const k = e.kind === 'co-mention' ? 0.006 : 0.03;
      const f = (d - rest) * k;
      const fx = (dx / d) * f, fy = (dy / d) * f;
      a.vx += fx; a.vy += fy;
      b.vx -= fx; b.vy -= fy;
    }
    for (const n of list) {
      n.vx -= n.x * 0.01;
      n.vy -= n.y * 0.014;
      n.vx *= 0.55; n.vy *= 0.55;
      n.x += n.vx * alpha;
      n.y += n.vy * alpha;
    }
  }

  /** Fit on-screen nodes into the space between the note columns, leaning toward "here". */
  function fitView() {
    const W = svg.clientWidth || 1, H = svg.clientHeight || 1;
    const mL = notes.some((n) => n.side === 'left') ? NOTE_W + NOTE_MARGIN * 2 : 0;
    const mR = notes.some((n) => n.side === 'right') ? NOTE_W + NOTE_MARGIN * 2 : 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of nodes.values()) {
      const r = radius(n);
      const lw = (n.name || '').length * 8 + 20;
      x0 = Math.min(x0, n.x - Math.max(r, lw)); x1 = Math.max(x1, n.x + Math.max(r, lw));
      y0 = Math.min(y0, n.y - r * 2 - 20); y1 = Math.max(y1, n.y + r + 50);
    }
    if (!isFinite(x0)) { x0 = -400; x1 = 400; y0 = -250; y1 = 250; }
    const pad = 70;
    const bw = Math.max(600, x1 - x0 + pad * 2), bh = Math.max(400, y1 - y0 + pad * 2);
    const usable = Math.max(200, W - mL - mR);
    const s = Math.max(bw / usable, bh / H);
    let cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const here = lastGraph.current && nodes.get(lastGraph.current.id);
    if (here) { cx += (here.x - cx) * 0.25; cy += (here.y - cy) * 0.25; }
    const target = { x: cx - (mL + usable / 2) * s, y: cy - (H / 2) * s, w: W * s, h: H * s };
    if (!view) view = target;
    for (const key of ['x', 'y', 'w', 'h']) view[key] += (target[key] - view[key]) * 0.06;
    svg.setAttribute('viewBox', `${view.x} ${view.y} ${view.w} ${view.h}`);
    return Math.abs(target.w - view.w) + Math.abs(target.x - view.x) + Math.abs(target.y - view.y);
  }

  const toScreen = (n) => {
    const W = svg.clientWidth || 1, H = svg.clientHeight || 1;
    return { x: ((n.x - view.x) / view.w) * W, y: ((n.y - view.y) / view.h) * H };
  };

  function draw() {
    for (const n of nodes.values()) n.el.setAttribute('transform', `translate(${n.x.toFixed(1)},${n.y.toFixed(1)})`);
    for (const e of edges) {
      const a = nodes.get(e.from), b = nodes.get(e.to);
      e.el.setAttribute('x1', a.x); e.el.setAttribute('y1', a.y);
      e.el.setAttribute('x2', b.x); e.el.setAttribute('y2', b.y);
      if (e.labelEl) {
        e.labelEl.setAttribute('x', (a.x + b.x) / 2);
        e.labelEl.setAttribute('y', (a.y + b.y) / 2 - 6);
      }
    }
    // Curved dashed lines from on-screen nodes out to the notes.
    if (!view) return;
    noteLines.replaceChildren();
    for (const note of notes) {
      for (const l of note.links) {
        const n = nodes.get(l.from);
        if (!n) continue;
        const p = toScreen(n);
        const tx = note.side === 'right' ? note.x : note.x + NOTE_W;
        const ty = note.y + note.h / 2;
        const mx = (p.x + tx) / 2;
        const path = svgEl('path', { d: `M ${p.x} ${p.y} C ${mx} ${p.y}, ${mx} ${ty}, ${tx} ${ty}` });
        if (note.id === spotlightId || l.from === spotlightId) path.setAttribute('class', 'spot');
        noteLines.append(path);
      }
    }
  }

  function tick() {
    if (alpha > 0.01) {
      step();
      alpha *= 0.99;
      dirtyPositions = true;
    }
    const moving = fitView();
    draw();
    if (alpha > 0.01 || moving > 1) requestAnimationFrame(tick);
    else {
      running = false;
      savePositions();
    }
  }

  function savePositions() {
    if (!dirtyPositions) return;
    dirtyPositions = false;
    const out = {};
    for (const n of nodes.values()) if (!n.hinted) out[n.id] = { x: Math.round(n.x), y: Math.round(n.y) };
    saved = { ...saved, ...out };
    cs.send('map:positions', out);
  }

  // ------------------------------------------------------------ wiring
  const applyOpts = (s) => {
    opts = { ...opts, ...s };
    if (s.types) types = s.types;
  };
  cs.on('world:change', (ch) => {
    if (ch.reset) saved = {};
    apply(ch.graph, { mentioned: ch.mentioned || [] });
  });
  cs.on('map:settings', (s) => { applyOpts(s); apply(lastGraph); });
  cs.on('map:relayout', () => {
    saved = {};
    for (const n of nodes.values()) { n.x = (Math.random() - 0.5) * 600; n.y = (Math.random() - 0.5) * 400; }
    kick(1);
  });

  cs.invoke('map:init').then((init) => {
    saved = init.positions || {};
    types = init.types || {};
    applyOpts(init.settings || {});
    apply(init.graph);
  });
  setInterval(refreshTimed, 5000);
  window.addEventListener('resize', () => { layoutNotes(); kick(0.05); });

  // ------------------------------------------------------------ browser preview demo
  function demoBridge() {
    const handlers = {};
    const emit = (ch, d) => (handlers[ch] || []).forEach((f) => f(d));
    const T = {
      place: { color: '#ffd166', label: 'Places' }, person: { color: '#4cc9f0', label: 'People' },
      concept: { color: '#ff6b6b', label: 'Concepts' }, group: { color: '#c77dff', label: 'Groups' },
    };
    // id: [name, type, parentOrLocation, relations]
    const E = {
      mars: ['Mars', 'place'], awastore: ['Awastore', 'place', 'mars'], pub: ['Right and Honorable', 'place', 'awastore'],
      jupiter: ['Jupiter', 'place'], fewlia: ['Fewlia Base', 'place', 'jupiter'],
      joanna: ['Joanna', 'person', 'pub', [['hora', 'sister of']]], hora: ['Hora', 'person', 'fewlia'],
      tithe: ['Drift Tithe', 'concept', null, [['fewlia', 'collected at']]],
      concord: ['Red Concord', 'group', null, [['awastore', 'controls'], ['hora', 'employs']]],
    };
    const chain = (id) => { const out = []; let c = E[id][1] === 'place' ? id : E[id][2]; while (c) { out.push(c); c = E[c][2]; } return out; };
    const seen = {};
    let current = null;
    const graph = () => {
      const nodes = Object.keys(seen).map((id) => {
        const ch = chain(id);
        const isPlace = E[id][1] === 'place';
        return { id, name: E[id][0], type: E[id][1], color: T[E[id][1]].color, count: seen[id].count, lastSeen: seen[id].last,
          isPlace, spotlight: E[id][1] === 'person', region: ch[ch.length - 1] || null,
          regionName: ch.length ? E[ch[ch.length - 1]][0] : null, homeName: (isPlace ? ch[1] : ch[0]) ? E[isPlace ? ch[1] : ch[0]][0] : null };
      });
      const edges = [];
      for (const id of Object.keys(seen)) {
        const up = E[id][2];
        if (up && seen[up]) edges.push({ from: id, to: up, label: E[id][1] === 'place' ? 'in' : 'at', kind: 'defined' });
        for (const [to, label] of E[id][3] || []) if (seen[to]) edges.push({ from: id, to, label, kind: 'defined' });
      }
      const cur = current && { id: current, name: E[current][0], region: chain(current).slice(-1)[0] };
      return { nodes, edges, hinted: [], hintEdges: [], current: cur };
    };
    const script = [
      [['mars', 'awastore'], 'awastore'], [['pub'], 'pub'], [['joanna'], null], [['hora', 'fewlia', 'jupiter'], null],
      [['concord', 'hora'], null], [['tithe'], null], [['joanna'], null],
    ];
    let i = 0;
    setInterval(() => {
      if (i >= script.length) return;
      const [ids, move] = script[i++];
      for (const id of ids) seen[id] = { count: (seen[id]?.count || 0) + 1, last: Date.now() };
      if (move) current = move;
      emit('world:change', { graph: graph(), mentioned: ids });
    }, 1500);
    return {
      on: (ch, f) => { (handlers[ch] = handlers[ch] || []).push(f); },
      send: () => {},
      invoke: () => Promise.resolve({ graph: graph(), types: T, positions: {}, settings: { showHinted: false, highlightMinutes: 5, floatingMinutes: 10 } }),
    };
  }
})();
