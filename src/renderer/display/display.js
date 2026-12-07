// Stage display renderer. Holds no truth of its own: it mirrors segments pushed
// from the main process and decides only how they look.
(function () {
  const MAX_CARDS = 14;
  const AGE_SECONDS = 25;          // an untouched caption ages one step this often
  const NEWEST_MAX_HEIGHT = 0.55;  // newest card may use this share of the screen
  const MIN_FIT = 0.42;

  const body = document.body;
  const stack = document.getElementById('stack');
  const segs = new Map();
  const cards = new Map();         // segment id -> { el, key }
  let cfg = { display: {}, speakers: {}, types: {}, entityTypes: {}, clearedAt: 0 };
  let raf = 0;

  // In the browser preview (no Electron) run a tiny self-demo so the look can be judged.
  const cs = window.cs || demoBridge();

  function applySettings(p) {
    cfg = { ...cfg, ...p };
    const d = cfg.display || {};
    document.documentElement.style.setProperty('--font-scale', d.fontScale || 1);
    body.classList.toggle('blackout', !!d.blackout);
    body.classList.toggle('tilt', !!d.tilt);
    body.classList.toggle('no-speakers', d.showSpeakers === false);
    body.classList.toggle('no-interim', d.showInterim === false);
    body.classList.toggle('no-highlight', d.highlight === false);
    for (const c of cards.values()) c.key = ''; // force re-render
    schedule();
  }

  function schedule() {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(render);
  }

  function visibleSegments() {
    return [...segs.values()]
      .filter((s) => !s.hidden)
      .filter((s) => (s.status === 'live' ? s.interim : s.text))
      .filter((s) => s.status === 'live' || s.finalizedAt >= cfg.clearedAt)
      .sort((a, b) => a.seq - b.seq)
      .slice(-MAX_CARDS);
  }

  function fillCard(el, seg, showWho) {
    el.replaceChildren();
    if (showWho) {
      const who = document.createElement('span');
      who.className = 'who';
      const sp = cfg.speakers[seg.speaker];
      who.textContent = sp?.name || (seg.speaker ? `Speaker ${seg.speaker}` : '');
      if (sp?.color) who.style.setProperty('--speaker', sp.color);
      el.append(who);
    }
    const text = document.createElement('span');
    text.className = 'text';
    if (seg.status === 'live') {
      const stable = seg.interimStable || '';
      text.textContent = stable;
      const pending = document.createElement('span');
      pending.className = 'interim';
      pending.textContent = (stable ? ' ' : '') + seg.interim.slice(stable.length).trim();
      text.append(pending);
    } else {
      window.CSRender.renderText(text, seg.text, seg.mentions, {
        types: cfg.types, entityTypes: cfg.entityTypes, highlight: cfg.display.highlight !== false,
      });
    }
    el.append(text);
  }

  function fit(el) {
    // Shrink a long statement until it fits its share of the screen.
    const max = window.innerHeight * NEWEST_MAX_HEIGHT;
    const prev = el.style.transition;
    el.style.transition = 'none';
    let f = 1;
    el.style.setProperty('--fit', f);
    while (el.scrollHeight > max && f > MIN_FIT) {
      f = Math.max(MIN_FIT, f * 0.9);
      el.style.setProperty('--fit', f.toFixed(3));
    }
    void el.offsetHeight;
    el.style.transition = prev;
    el.dataset.fit = f.toFixed(3);
  }

  function render() {
    const vis = visibleSegments();
    const keep = new Set(vis.map((s) => s.id));

    // FLIP step 1: remember where existing cards are.
    const first = new Map();
    for (const [id, c] of cards) first.set(id, c.el.getBoundingClientRect().top);

    for (const [id, c] of cards) {
      if (!keep.has(id)) { c.el.remove(); cards.delete(id); }
    }

    const now = Date.now();
    let prevSpeaker;
    vis.forEach((seg, i) => {
      let c = cards.get(seg.id);
      const isNew = !c;
      if (!c) {
        const el = document.createElement('div');
        el.className = 'card entering';
        c = { el, key: '' };
        cards.set(seg.id, c);
      }
      const showWho = !!seg.speaker && seg.speaker !== prevSpeaker;
      prevSpeaker = seg.speaker;
      const key = [seg.status, seg.text, seg.interim, seg.speaker, showWho, JSON.stringify(seg.mentions)].join('\u0001');
      if (key !== c.key) {
        fillCard(c.el, seg, showWho);
        c.key = key;
      }
      c.el.classList.toggle('live', seg.status === 'live');

      const posAge = vis.length - 1 - i;
      const timeAge = seg.status === 'live' ? 0 : Math.floor((now - seg.finalizedAt) / 1000 / AGE_SECONDS);
      c.el.dataset.age = String(Math.min(4, Math.max(posAge, timeAge)));

      stack.append(c.el); // keeps DOM order == caption order
      if (isNew) requestAnimationFrame(() => requestAnimationFrame(() => c.el.classList.remove('entering')));
    });

    const newest = vis[vis.length - 1];
    if (newest) fit(cards.get(newest.id).el);

    // FLIP step 2: animate everything that moved from where it was.
    for (const [id, c] of cards) {
      const before = first.get(id);
      if (before == null) continue;
      const dy = before - c.el.getBoundingClientRect().top;
      if (Math.abs(dy) < 1) continue;
      c.el.style.transition = 'none';
      c.el.style.transform = `translateY(${dy}px)`;
      void c.el.offsetHeight;
      c.el.style.transition = '';
      c.el.style.transform = '';
    }
  }

  // ---- wiring
  cs.on('seg:upsert', (seg) => { segs.set(seg.id, seg); schedule(); });
  cs.on('seg:remove', (id) => { segs.delete(id); schedule(); });
  cs.on('seg:reset', () => { segs.clear(); schedule(); });
  cs.on('display:settings', applySettings);
  cs.on('gate:state', (st) => body.classList.toggle('recording', !!st.open));

  cs.invoke('display:init').then((p) => {
    for (const s of p.segments || []) segs.set(s.id, s);
    applySettings(p);
  });

  setInterval(schedule, 2000); // time-based ageing
  window.addEventListener('resize', () => { for (const c of cards.values()) c.key = ''; schedule(); });

  // ---- standalone preview (opened as a plain file, no Electron)
  function demoBridge() {
    const handlers = {};
    const emit = (ch, d) => (handlers[ch] || []).forEach((f) => f(d));
    const lines = [
      ['1', 'Welcome back everyone. Last time, the crew had just docked at Olympus Station.', [['Olympus Station', 'olympus-station']]],
      ['2', 'Wait, is Kael Varn still waiting for us at the bar?', [['Kael Varn', 'kael-varn']]],
      ['1', 'He is. He slides a datapad across the table and says the Thessaly Shard is somewhere in the Phobos Yard.', [['Thessaly Shard', 'shard'], ['Phobos Yard', 'phobos']]],
      ['2', 'Then we head out before the Red Concord gets there first.', [['Red Concord', 'concord']]],
      ['1', 'As you leave the docks, the red dust of Mars hangs in the air like smoke. Every warning light on the console blinks at once, and the navigation computer starts reading out coordinates nobody asked for.', [['Mars', 'mars']]],
    ];
    let seq = 0;
    setTimeout(function speak(n = 0) {
      const [speaker, text, ms] = lines[n % lines.length];
      const id = 'demo' + seq;
      const words = text.split(' ');
      let w = 0;
      const t = setInterval(() => {
        w++;
        const said = words.slice(0, w).join(' ');
        if (w < words.length) {
          emit('seg:upsert', { id, seq, speaker, status: 'live', interim: said, interimStable: words.slice(0, Math.max(0, w - 2)).join(' '), text: '' });
        } else {
          clearInterval(t);
          emit('seg:upsert', { id, seq, speaker, status: 'final', text, interim: '', finalizedAt: Date.now(),
            mentions: ms.map(([phrase, entityId]) => ({ start: text.indexOf(phrase), end: text.indexOf(phrase) + phrase.length, entityId })) });
          seq++;
          setTimeout(() => speak(n + 1), 900);
        }
      }, 160);
    }, 300);
    return {
      on: (ch, f) => { (handlers[ch] = handlers[ch] || []).push(f); },
      invoke: () => Promise.resolve({
        segments: [],
        display: { fontScale: 1, showSpeakers: true, showInterim: true, highlight: true },
        speakers: { 1: { name: 'Game Master', color: '#ffffff' }, 2: { name: 'Player', color: '#a0e7ff' } },
        types: { character: { color: '#ffd166' }, location: { color: '#4cc9f0' }, item: { color: '#80ed99' }, faction: { color: '#ff6b6b' } },
        entityTypes: { 'olympus-station': 'location', 'kael-varn': 'character', shard: 'item', phobos: 'location', concord: 'faction', mars: 'location' },
        clearedAt: 0,
      }),
    };
  }
})();
