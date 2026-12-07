// Persistent "what has been discussed" memory that the mind map is drawn from.
// It survives across sessions (data/world.json). The lexicon defines what *can*
// appear and how things relate; this file records what *has* appeared, where
// the table currently "is", and any connections the GM has removed.
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

const pairKey = (a, b) => [a, b].sort().join('|');

class WorldState extends EventEmitter {
  constructor(dataDir) {
    super();
    this.file = path.join(dataDir, 'world.json');
    this.data = this.blank();
    try { this.data = { ...this.data, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) }; } catch { /* new world */ }
    this.saveTimer = null;
  }

  blank() {
    return { entities: {}, coMentions: {}, rejected: [], location: { id: null, pinned: false, at: 0 } };
  }

  /**
   * Record that these entities were mentioned together in one utterance.
   * `arrivedAt` (a place the utterance says we moved to) becomes the current
   * location unless the GM pinned one. With no location yet, the first place
   * mentioned is used.
   */
  record(entityIds, sessionId, lexicon, arrivedAt = null) {
    const ids = [...new Set(entityIds)];
    if (!ids.length) return [];
    const now = Date.now();
    const newlyRevealed = [];
    for (const id of ids) {
      let e = this.data.entities[id];
      if (!e) {
        e = this.data.entities[id] = { firstSeen: now, firstSession: sessionId, count: 0, sessions: [] };
        newlyRevealed.push(id);
      }
      e.count++;
      e.lastSeen = now;
      if (!e.sessions.includes(sessionId)) e.sessions.push(sessionId);
    }
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const key = pairKey(ids[i], ids[j]);
        this.data.coMentions[key] = (this.data.coMentions[key] || 0) + 1;
      }
    }
    let moved = false;
    if (lexicon && !this.data.location.pinned) {
      const place = arrivedAt || (!this.data.location.id ? ids.find((id) => lexicon.isPlace(id)) : null);
      if (place && place !== this.data.location.id) {
        this.data.location = { id: place, pinned: false, at: now };
        moved = true;
      }
    }
    this.scheduleSave();
    this.emit('change', { newlyRevealed, mentioned: ids, moved });
    return newlyRevealed;
  }

  /** GM sets "we are here" (pinned) or hands it back to auto (id = null). */
  setLocation(id) {
    this.data.location = id ? { id, pinned: true, at: Date.now() } : { ...this.data.location, pinned: false };
    this.scheduleSave();
    this.emit('change', { moved: true });
  }

  /** GM says a connection isn't real; it stays hidden until restored. */
  reject(a, b) {
    const k = pairKey(a, b);
    if (!this.data.rejected.includes(k)) this.data.rejected.push(k);
    this.scheduleSave();
    this.emit('change', {});
  }

  restoreRejected() {
    this.data.rejected = [];
    this.scheduleSave();
    this.emit('change', {});
  }

  reset() {
    this.data = this.blank();
    this.scheduleSave();
    this.emit('change', { reset: true });
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 500);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }

  /**
   * Graph for the mind map. Only discussed entities are nodes.
   *  - Structure: each thing links to the nearest *discussed* place above it
   *    (pub -> Awastore -> Mars), skipping places nobody has mentioned yet.
   *  - Relations from the lexicon appear once both ends were discussed.
   *  - "co-mention" links join names said in the same breath (inferred; the GM can remove them).
   *  - Each node carries its region (top-level place) so the map can keep the
   *    current region on screen and send distant links to edge notes.
   */
  graph(lexicon) {
    const seen = this.data.entities;
    const rejected = new Set(this.data.rejected);
    const nodes = [];
    const edges = [];
    const hinted = new Set();
    const addEdge = (e) => {
      if (rejected.has(pairKey(e.from, e.to))) return;
      if (edges.some((x) => pairKey(x.from, x.to) === pairKey(e.from, e.to))) return;
      edges.push(e);
    };
    const nameOf = (id) => lexicon.byId.get(id)?.name || id;

    for (const [id, s] of Object.entries(seen)) {
      const e = lexicon.byId.get(id);
      if (!e) continue;
      const chain = lexicon.placeChain(id);
      const isPlace = lexicon.isPlace(id);
      const region = chain.length ? chain[chain.length - 1] : null;
      const home = isPlace ? chain[1] : chain[0];
      nodes.push({
        id, name: e.name, type: e.type, color: lexicon.types[e.type]?.color,
        count: s.count, lastSeen: s.lastSeen,
        isPlace, spotlight: !!lexicon.types[e.type]?.spotlight,
        region, regionName: region ? nameOf(region) : null,
        homeName: home ? nameOf(home) : null,
      });

      // Structure: nearest discussed place up the chain.
      const above = isPlace ? chain.slice(1) : chain;
      const near = above.find((p) => seen[p]);
      if (near) {
        const label = isPlace ? (e.parentLabel || 'in') : (e.locationLabel || 'at');
        addEdge({ from: id, to: near, label: near === above[0] ? label : `${label} (via …)`, kind: 'defined' });
      } else if (above[0]) hinted.add(above[0]);

      for (const r of e.links) {
        if (seen[r.to]) addEdge({ from: id, to: r.to, label: r.label, kind: 'defined' });
        else if (lexicon.byId.has(r.to)) hinted.add(r.to);
      }
    }
    for (const [key, n] of Object.entries(this.data.coMentions)) {
      const [a, b] = key.split('|');
      // Skip inferred links that the place structure already shows (Hora ~ Jupiter).
      if (lexicon.placeChain(a).includes(b) || lexicon.placeChain(b).includes(a)) continue;
      if (seen[a] && seen[b]) addEdge({ from: a, to: b, label: '', kind: 'co-mention', weight: n });
    }

    const hintedNodes = [...hinted].filter((id) => !seen[id]).map((id) => {
      const e = lexicon.byId.get(id);
      return { id, type: e.type, color: lexicon.types[e.type]?.color, region: lexicon.regionOf(id) };
    });
    const hintEdges = [];
    for (const n of nodes) {
      const e = lexicon.byId.get(n.id);
      for (const to of [e.location, e.parent, ...e.links.map((l) => l.to)]) {
        if (to && hinted.has(to) && !seen[to]) hintEdges.push({ from: n.id, to, kind: 'hint' });
      }
    }

    const loc = this.data.location;
    const current = loc.id && lexicon.byId.has(loc.id)
      ? { id: loc.id, name: nameOf(loc.id), pinned: loc.pinned, region: lexicon.regionOf(loc.id) }
      : null;
    return { nodes, edges, hinted: hintedNodes, hintEdges, current, rejectedCount: rejected.size };
  }
}

module.exports = { WorldState, pairKey };
