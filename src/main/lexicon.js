// The reference bank of specialty words (names, places, quests, lingo).
//
// Three layers of help, from strongest to weakest:
//   1. Engine vocabulary: every name/alias is sent to the speech engine up front,
//      so it usually spells them right in the first place.
//   2. sounds_like: known mishearings you list are replaced automatically.
//   3. Fuzzy matching: near-misses ("Fobos", "Marz") are compared by spelling and
//      sound. Very close ones can auto-correct; the rest become one-click
//      suggestions on the operator screen.
// Recognised names become "mentions": highlighted on screen and fed to the world map.
const fs = require('fs');
const path = require('path');
const { similarity, normalize } = require('./fuzzy');

const COMMON_WORDS = new Set(`a an and are as at be but by for from had has have he her his i if in into is it its
me my no not of on or our she so that the their them then there they this to was we were what when where which
who will with you your yes yeah okay ok right well just like really very about over again also more some any
can could would should do did does done go going get got make made take took see saw say said know think`.split(/\s+/));

// Words that signal the table actually moved somewhere ("you arrive at Awastore"),
// as opposed to a place mentioned in passing ("you met her on Fewlia Base").
const DEFAULT_MOVEMENT_WORDS = [
  'arrive at', 'arrive in', 'arrive on', 'arrived at', 'arrived in', 'arrived on', 'arriving at', 'arriving in',
  'land on', 'land at', 'landed on', 'landed at', 'enter', 'entered', 'inside', 'step into', 'walk into', 'walked into',
  'head to', 'head for', 'headed to', 'heading to', 'heading for', 'go to', 'went to', 'travel to', 'travelled to', 'traveled to',
  'dock at', 'docked at', 'reach', 'reached', 'make your way to', 'made your way to', 'make our way to', 'made our way to',
  'welcome to', 'back in', 'back at', 'back on', 'we are at', 'we are in', 'we are on', "we're at", "we're in", "we're on",
  'you are at', 'you are in', 'you are on', "you're at", "you're in", "you're on", 'meanwhile in', 'meanwhile at', 'meanwhile on',
];

const DEFAULT_TYPE_COLORS = ['#ffd166', '#4cc9f0', '#c77dff', '#ff6b6b', '#80ed99', '#f4a261'];

// Types that count as places (map structure, "current location") and as people
// (spotlighted on the map) unless a type says otherwise with place:/spotlight:.
const PLACE_TYPES = new Set(['place', 'location', 'region', 'planet', 'moon', 'world', 'city', 'town', 'community', 'building', 'base', 'station', 'ship']);
const PERSON_TYPES = new Set(['person', 'people', 'character', 'npc', 'pc', 'player']);

/** "id" or {id|to, label} -> {id, label} */
const ref = (v) => {
  if (!v) return { id: null, label: '' };
  if (typeof v === 'object') return { id: String(v.id || v.to || ''), label: String(v.label || v.type || '') || '' };
  return { id: String(v), label: '' };
};

/** links:/relations: as a list [{to, label|type}] or a map {sister_of: hora, works_for: [a, b]} */
function relationsOf(e) {
  const out = [];
  for (const src of [e.links, e.relations]) {
    if (!src) continue;
    if (Array.isArray(src)) {
      for (const l of src) if (l && (l.to || l.id)) out.push({ to: String(l.to || l.id), label: String(l.label || l.type || l.relation || '').replace(/_/g, ' ') });
    } else if (typeof src === 'object') {
      for (const [k, v] of Object.entries(src)) for (const to of [].concat(v)) out.push({ to: String(to), label: k.replace(/_/g, ' ') });
    }
  }
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const phraseRe = (phrase) =>
  new RegExp(`(?<![\\p{L}\\p{N}])${phrase.trim().split(/\s+/).map(escapeRe).join('[\\s-]+')}(?![\\p{L}\\p{N}])`, 'giu');
const list = (v) => (Array.isArray(v) ? v : v ? String(v).split(/[;|]/) : []).map((s) => String(s).trim()).filter(Boolean);

// ---------- loading ----------

function parseCsv(text) {
  const rows = [];
  let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((x) => x.trim()));
  const keys = header.map((h) => h.trim().toLowerCase());
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').trim()])));
}

function loadRaw(file) {
  const text = fs.readFileSync(file, 'utf8');
  if (/\.csv$/i.test(file)) {
    const entities = parseCsv(text).map((r) => ({
      ...r,
      links: list(r.links).map((l) => {
        const [to, label] = l.split(':');
        return { to: to.trim(), label: (label || '').trim() };
      }),
    }));
    return { entities };
  }
  const yaml = require('js-yaml'); // lazy so CSV-only use (and tests) need no YAML package
  return yaml.load(text) || {};
}

function slug(s) {
  return normalize(s).replace(/ /g, '-');
}

class Lexicon {
  constructor() {
    this.file = null;
    this.entities = [];
    this.byId = new Map();
    this.types = {};
    this.contextText = '';
    this.ignored = new Set(); // "heard|entityId" pairs the operator dismissed
  }

  load(file) {
    const raw = loadRaw(file);
    this.file = file;
    this.contextText = String(raw.context || '').trim();
    const words = [...DEFAULT_MOVEMENT_WORDS, ...list(raw.movement_words)];
    this.movementRe = new RegExp('\\b(?:' + words.map(escapeRe).join('|') + ')\\b[^.!?]{0,30}$', 'i');
    this.entities = (raw.entities || []).filter((e) => e && e.name).map((e) => ({
      id: String(e.id || slug(e.name)),
      name: String(e.name).trim(),
      type: String(e.type || 'thing').trim(),
      aliases: list(e.aliases),
      soundsLike: list(e.sounds_like ?? e.soundsLike),
      location: ref(e.location).id,
      locationLabel: ref(e.location).label,
      parent: ref(e.parent).id,
      parentLabel: ref(e.parent).label,
      links: relationsOf(e),
      notes: e.notes ? String(e.notes) : '',
    }));
    this.byId = new Map(this.entities.map((e) => [e.id, e]));

    this.types = {};
    const typeNames = new Set([...Object.keys(raw.types || {}), ...this.entities.map((e) => e.type)]);
    [...typeNames].forEach((t, i) => {
      const def = (raw.types || {})[t] || {};
      this.types[t] = {
        color: def.color || DEFAULT_TYPE_COLORS[i % DEFAULT_TYPE_COLORS.length],
        label: def.label || t,
        place: def.place ?? PLACE_TYPES.has(t.toLowerCase()),
        spotlight: def.spotlight ?? PERSON_TYPES.has(t.toLowerCase()),
      };
    });

    // Every surface form we recognise exactly, longest first so "Kael Varn" beats "Kael".
    this.surfaces = [];
    for (const e of this.entities) {
      for (const s of [e.name, ...e.aliases]) this.surfaces.push({ surface: s, entityId: e.id, words: s.split(/\s+/).length });
    }
    this.surfaces.sort((a, b) => b.surface.length - a.surface.length);
    // Several entities may share a name ("Hora" the executive and "Hora" the dog):
    // one matcher per spelling, carrying every entity it could mean.
    const groups = new Map();
    for (const s of this.surfaces) {
      const key = normalize(s.surface);
      if (!groups.has(key)) groups.set(key, { surface: s.surface, entityIds: [], re: phraseRe(s.surface) });
      const g = groups.get(key);
      if (!g.entityIds.includes(s.entityId)) g.entityIds.push(s.entityId);
    }
    this.exactRes = [...groups.values()];
    this.soundsLikeRes = this.entities.flatMap((e) => e.soundsLike.map((h) => ({ heard: h, entityId: e.id, to: e.name, re: phraseRe(h) })));
    return this;
  }

  /** Vocabulary list for the speech engine. */
  terms() {
    return [...new Set(this.surfaces.map((s) => s.surface))];
  }

  summary() {
    return {
      file: this.file ? path.basename(this.file) : null,
      count: this.entities.length,
      types: this.types,
      entities: this.entities.map(({ id, name, type }) => ({
        id, name, type,
        place: this.isPlace(id),
        where: this.placeChain(id).filter((p) => p !== id).map((p) => this.byId.get(p).name).join(' · '),
      })),
    };
  }

  // ---------- places ----------

  isPlace(id) {
    const e = this.byId.get(id);
    return !!(e && this.types[e.type]?.place);
  }

  /** Where something is: [nearest place, its parent, ... , region root]. */
  placeChain(id) {
    const e = this.byId.get(id);
    if (!e) return [];
    const chain = [];
    let cur = this.isPlace(id) ? id : e.location;
    while (cur && this.byId.has(cur) && !chain.includes(cur)) {
      chain.push(cur);
      cur = this.byId.get(cur).parent;
    }
    return chain;
  }

  /** Top-level place (e.g. a planet) an entity belongs to, or null. */
  regionOf(id) {
    const c = this.placeChain(id);
    return c.length ? c[c.length - 1] : null;
  }

  /** The place this utterance says we moved to, if any ("...you arrive at Awastore"). */
  arrivalPlace(text, mentions) {
    for (const m of [...mentions].reverse()) {
      if (this.isPlace(m.entityId) && this.movementRe.test(text.slice(Math.max(0, m.start - 60), m.start))) return m.entityId;
    }
    return null;
  }

  /** Picks which entity a shared name means. main.js replaces this with a smarter one. */
  resolve(candidates) { return candidates[0]; }

  ignore(heard, entityId) { this.ignored.add(`${normalize(heard)}|${entityId}`); }

  // ---------- matching ----------

  /**
   * Analyse a final utterance.
   * @returns {{text:string, mentions:Array, suggestions:Array, corrections:Array}}
   */
  process(input, { autoThreshold = 0.92, suggestThreshold = 0.74 } = {}) {
    let text = input;
    const corrections = [];

    // 1. Known mishearings -> canonical name.
    for (const s of this.soundsLikeRes) {
      text = text.replace(s.re, (m) => {
        corrections.push({ from: m, to: s.to, entityId: s.entityId, reason: 'sounds_like' });
        return s.to;
      });
    }

    // 2. Near-misses that are close enough to fix without asking.
    if (autoThreshold < 1) {
      const autos = this.fuzzy(text, this.findMentions(text), autoThreshold)
        .filter((c) => !COMMON_WORDS.has(normalize(c.heard)))
        .sort((a, b) => b.start - a.start);
      for (const c of autos) {
        text = text.slice(0, c.start) + c.term + text.slice(c.end);
        corrections.push({ from: c.heard, to: c.term, entityId: c.entityId, reason: 'fuzzy' });
      }
    }

    // 3. Exact mentions (with canonical capitalisation).
    const found = this.findMentions(text);
    let out = '';
    let cursor = 0;
    const mentions = [];
    for (const m of found) {
      out += text.slice(cursor, m.start);
      const start = out.length;
      out += m.surface;
      mentions.push({ entityId: m.entityId, start, end: out.length, ...(m.candidates.length > 1 ? { candidates: m.candidates } : {}) });
      cursor = m.end;
    }
    out += text.slice(cursor);

    // 4. Weaker near-misses become suggestions for the operator.
    const suggestions = this.fuzzy(out, mentions, suggestThreshold)
      .filter((c) => c.score < autoThreshold || COMMON_WORDS.has(normalize(c.heard)))
      .map((c, i) => ({ id: `sg_${Date.now().toString(36)}_${i}`, ...c }));

    return { text: out, mentions, suggestions, corrections };
  }

  /** Non-overlapping exact matches of any name/alias, in text order. */
  findMentions(text) {
    const taken = [];
    const overlaps = (s, e) => taken.some((t) => s < t.end && e > t.start);
    for (const { surface, entityIds, re } of this.exactRes) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text))) {
        const start = m.index, end = m.index + m[0].length;
        if (!overlaps(start, end)) {
          taken.push({ start, end, entityId: entityIds.length > 1 ? this.resolve(entityIds) : entityIds[0], candidates: entityIds, surface });
        }
      }
    }
    return taken.sort((a, b) => a.start - b.start);
  }

  /** Candidate word windows that look like a lexicon term but aren't an exact match. */
  fuzzy(text, covered, threshold) {
    const words = [...text.matchAll(/[\p{L}\p{N}'’-]+/gu)].map((m) => ({ w: m[0], start: m.index, end: m.index + m[0].length }));
    const isCovered = (s, e) => covered.some((c) => s < c.end && e > c.start);
    const candidates = [];

    for (let i = 0; i < words.length; i++) {
      for (let n = 1; n <= 3 && i + n <= words.length; n++) {
        const win = words.slice(i, i + n);
        const start = win[0].start, end = win[n - 1].end;
        if (isCovered(start, end)) continue;
        const gap = text.slice(start, end);
        if (/[.,!?;:]/.test(gap.slice(win[0].w.length, gap.length - win[n - 1].w.length))) continue; // crosses punctuation
        if (win.every((x) => COMMON_WORDS.has(x.w.toLowerCase()))) continue;

        let best = null;
        for (const s of this.surfaces) {
          if (Math.abs(s.words - n) > 1) continue;
          if (normalize(s.surface).replace(/ /g, '').length < 4) continue;
          if (this.ignored.has(`${normalize(gap)}|${s.entityId}`)) continue;
          const score = similarity(gap, s.surface);
          if (score >= threshold && score < 1 && (!best || score > best.score)) {
            best = { start, end, heard: gap, term: s.surface, entityId: s.entityId, score: +score.toFixed(3) };
          }
        }
        if (best) candidates.push(best);
      }
    }

    // Keep the best non-overlapping candidates.
    candidates.sort((a, b) => b.score - a.score || (b.end - b.start) - (a.end - a.start));
    const chosen = [];
    for (const c of candidates) {
      if (!chosen.some((x) => c.start < x.end && c.end > x.start)) chosen.push(c);
    }
    return chosen.sort((a, b) => a.start - b.start);
  }
}

module.exports = { Lexicon, parseCsv };
