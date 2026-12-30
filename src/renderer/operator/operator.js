// Operator window: microphone capture, record controls, live transcript editing.
(function () {
  const cs = window.cs || previewBridge();
  const $ = (id) => document.getElementById(id);
  const el = (tag, props = {}, ...kids) => {
    const n = Object.assign(document.createElement(tag), props);
    n.append(...kids.filter((k) => k != null));
    return n;
  };

  const state = {
    settings: null,
    lexicon: { types: {}, entities: [] },
    segs: new Map(),
    rows: new Map(),
    world: { nodes: [], edges: [], hinted: [] },
    gate: { ptt: false, locked: false, open: false },
    speakerOverride: null,
    editing: null,
  };

  // ------------------------------------------------------------ toast
  let toastTimer;
  function toast(text, level = 'info') {
    const t = $('toast');
    t.textContent = text;
    t.className = `toast show ${level}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = 'toast'), 3200);
  }

  // ------------------------------------------------------------ microphone
  let audio = null;
  async function startMic(deviceId) {
    if (audio) {
      audio.stream.getTracks().forEach((t) => t.stop());
      audio.ctx.close();
      audio = null;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId && deviceId !== 'default' ? { exact: deviceId } : undefined,
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const ctx = new AudioContext({ sampleRate: 16000 });
      await ctx.audioWorklet.addModule('audio-worklet.js');
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'pcm-chunker');
      const mute = ctx.createGain();
      mute.gain.value = 0;
      src.connect(node).connect(mute).connect(ctx.destination); // keeps the graph pulling
      node.port.onmessage = ({ data }) => {
        cs.send('audio:chunk', data.pcm);
        $('meter-bar').style.width = `${Math.min(100, Math.round(data.peak * 140))}%`;
      };
      audio = { stream, ctx };
      await listMics(deviceId);
    } catch (err) {
      toast(`Microphone unavailable: ${err.message}`, 'error');
    }
  }

  async function listMics(selected) {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput');
    const sel = $('mic');
    sel.replaceChildren(...devices.map((d) => el('option', { value: d.deviceId, textContent: d.label || 'Microphone' })));
    sel.value = selected || 'default';
  }

  // ------------------------------------------------------------ recording gate
  const setPtt = (down) => {
    if (down === state.gate.ptt) return;
    state.gate.ptt = down; // optimistic so key repeat doesn't re-send
    cs.invoke('gate:ptt', down);
  };
  const toggleLock = () => cs.invoke('gate:lock', !state.gate.locked);

  function renderGate() {
    const g = state.gate;
    $('ptt').classList.toggle('active', g.ptt);
    $('lock').classList.toggle('on', g.locked);
    $('lock').textContent = g.locked ? 'Locked open (click to stop)' : 'Lock open';
    const rs = $('rec-state');
    rs.textContent = g.open ? (g.locked ? 'Recording - locked open' : 'Recording - push to talk') : 'Not recording';
    rs.classList.toggle('live', g.open);
  }

  // ------------------------------------------------------------ transcript
  const speakerLabel = (k) => state.settings?.speakers?.[k]?.name || (k ? `Speaker ${k}` : 'Unknown');
  const entityTypes = () => Object.fromEntries(state.lexicon.entities.map((e) => [e.id, e.type]));
  const entityName = (id) => state.lexicon.entities.find((e) => e.id === id)?.name || id;

  function renderSegText(node, seg) {
    if (seg.status === 'live') {
      node.textContent = seg.interim;
      return;
    }
    const types = state.lexicon.types;
    const et = entityTypes();
    const ranges = [
      ...(seg.mentions || []).map((m) => ({ ...m, kind: 'kw' })),
      ...(seg.suggestions || []).map((s) => ({ ...s, kind: 'sg' })),
    ].sort((a, b) => a.start - b.start);
    node.replaceChildren();
    let cur = 0;
    for (const r of ranges) {
      if (r.start < cur) continue;
      node.append(seg.text.slice(cur, r.start));
      const part = seg.text.slice(r.start, r.end);
      if (r.kind === 'kw') {
        const s = el('span', { className: 'kw', textContent: part, title: entityName(r.entityId) });
        const c = types[et[r.entityId]]?.color;
        if (c) s.style.setProperty('--kw', c);
        node.append(s);
      } else {
        node.append(el('mark', { className: 'sg', textContent: part, title: `Maybe "${r.term}"?` }));
      }
      cur = r.end;
    }
    node.append(seg.text.slice(cur));
  }

  function speakerSelect(seg) {
    const sel = el('select', { title: 'Who said this' });
    const keys = new Set(Object.keys(state.settings.speakers));
    if (seg.speaker) keys.add(seg.speaker);
    sel.append(el('option', { value: '', textContent: 'Unknown' }));
    for (const k of keys) sel.append(el('option', { value: k, textContent: speakerLabel(k) }));
    sel.value = seg.speaker || '';
    sel.onchange = () => cs.invoke('seg:speaker', { id: seg.id, speaker: sel.value || null });
    return sel;
  }

  function buildRow(seg) {
    const row = el('div', { className: 'seg' });
    row.dataset.id = seg.id;
    row.classList.toggle('live', seg.status === 'live');
    row.classList.toggle('hidden-on-stage', !!seg.hidden);

    const text = el('div', { className: 'seg-text' });
    renderSegText(text, seg);
    if (seg.status === 'final') text.onclick = () => startEdit(seg.id);

    const actions = el('div', { className: 'seg-actions' });
    if (seg.status === 'final') {
      actions.append(
        el('button', { textContent: seg.hidden ? 'Show' : 'Hide', title: 'Hide/show on the stage display', onclick: () => cs.invoke('seg:hide', { id: seg.id, hidden: !seg.hidden }) }),
        el('button', { textContent: 'Delete', onclick: () => cs.invoke('seg:delete', { id: seg.id }) }),
      );
    }

    const meta = el('div', { className: 'seg-meta' });
    for (const s of seg.suggestions || []) {
      meta.append(el('span', { className: 'chip suggest' },
        `"${s.heard}" → `, el('b', { textContent: s.term }),
        el('button', { className: 'yes', textContent: 'Fix', onclick: () => cs.invoke('seg:accept', { id: seg.id, suggestionId: s.id }) }),
        el('button', { textContent: 'Ignore', onclick: () => cs.invoke('seg:dismiss', { id: seg.id, suggestionId: s.id }) }),
      ));
    }
    for (const m of (seg.mentions || []).filter((x) => x.candidates)) {
      const sel = el('select', { title: 'This name matches more than one entry' });
      for (const id of m.candidates) {
        const ent = state.lexicon.entities.find((e) => e.id === id);
        sel.append(el('option', { value: id, textContent: ent ? `${ent.name}${ent.where ? ` (${ent.where})` : ''}` : id }));
      }
      sel.value = m.entityId;
      sel.onchange = () => cs.invoke('seg:resolve', { id: seg.id, start: m.start, entityId: sel.value });
      meta.append(el('span', { className: 'chip which' }, `"${seg.text.slice(m.start, m.end)}" is `, sel));
    }
    for (const c of seg.corrections || []) {
      meta.append(el('span', { className: 'chip note', textContent: `auto-fixed "${c.from}" → ${c.to}` }));
    }

    row.append(el('div', { className: 'seg-speaker' }, speakerSelect(seg)), text, actions);
    if (meta.childNodes.length) row.append(meta);

    if (state.editing === seg.id) {
      const ta = el('textarea', { value: seg.text });
      const box = el('div', { className: 'seg-edit' }, ta);
      text.replaceWith(box);
      const finish = (save) => {
        state.editing = null;
        if (save && ta.value !== seg.text) cs.invoke('seg:edit', { id: seg.id, text: ta.value });
        else upsertRow(seg);
      };
      ta.onkeydown = (e) => {
        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finish(true); }
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        e.stopPropagation();
      };
      ta.onblur = () => state.editing === seg.id && finish(true);
      requestAnimationFrame(() => { ta.focus(); ta.select(); });
    }
    return row;
  }

  function startEdit(id) {
    state.editing = id;
    upsertRow(state.segs.get(id));
  }

  const nearBottom = () => {
    const t = $('transcript');
    return t.scrollHeight - t.scrollTop - t.clientHeight < 80;
  };

  function upsertRow(seg) {
    const t = $('transcript');
    const stick = nearBottom();
    if (state.editing === seg.id && state.rows.has(seg.id) && seg.status === 'final' && state.rows.get(seg.id).querySelector('textarea')) {
      return; // don't clobber an edit in progress
    }
    const row = buildRow(seg);
    const old = state.rows.get(seg.id);
    if (old) old.replaceWith(row);
    else {
      // insert in seq order (almost always at the end)
      const after = [...state.rows.values()].find((r) => state.segs.get(r.dataset.id)?.seq > seg.seq);
      t.insertBefore(row, after || null);
    }
    state.rows.set(seg.id, row);
    if (stick) t.scrollTop = t.scrollHeight;
    else if (!old) $('jump').classList.remove('hidden');
  }

  function removeRow(id) {
    state.rows.get(id)?.remove();
    state.rows.delete(id);
    state.segs.delete(id);
  }

  function rerenderAll() {
    for (const seg of state.segs.values()) upsertRow(seg);
  }

  // ------------------------------------------------------------ side panels
  function renderSpeakers() {
    const sp = state.settings.speakers;
    const box = $('speaker-buttons');
    const btn = (key, label) => {
      const b = el('button', { textContent: label, onclick: () => cs.invoke('speaker:override', key) });
      b.classList.toggle('on', (state.speakerOverride || null) === key);
      return b;
    };
    box.replaceChildren(btn(null, 'Auto'), ...Object.keys(sp).map((k) => btn(k, sp[k].name)));

    const edit = $('speaker-edit');
    edit.replaceChildren();
    for (const [k, v] of Object.entries(sp)) {
      const name = el('input', { type: 'text', value: v.name });
      const color = el('input', { type: 'color', value: v.color || '#ffffff' });
      const save = () => cs.invoke('settings:patch', { speakers: { [k]: { name: name.value, color: color.value } } }).then((s) => {
        state.settings = s;
        renderSpeakers();
        rerenderAll();
      });
      name.onchange = save;
      color.onchange = save;
      edit.append(el('span', { className: 'muted', textContent: k }), name, color);
    }
  }

  function renderDisplayPanel() {
    const d = state.settings.display;
    $('font-scale').value = d.fontScale;
    $('opt-speakers').checked = d.showSpeakers;
    $('opt-interim').checked = d.showInterim;
    $('opt-highlight').checked = d.highlight;
    $('opt-tilt').checked = d.tilt;
    $('blackout').classList.toggle('on', !!d.blackout);
    $('opt-fullscreen').checked = state.settings.displayFullscreen;
  }

  function renderDisplays(list) {
    const opts = () => list.map((d) => el('option', { value: d.id, textContent: `Screen ${d.label}` }));
    $('display-select').replaceChildren(...opts());
    if (state.settings.displayId) $('display-select').value = state.settings.displayId;
    $('map-screen').replaceChildren(...opts());
    if (state.settings.map.displayId) $('map-screen').value = state.settings.map.displayId;
  }

  function renderMapPanel() {
    const m = state.settings.map;
    $('map-enabled').checked = m.enabled;
    $('map-layout').value = m.layout;
    $('map-split').value = m.splitRatio;
    $('map-hinted').checked = m.showHinted;
    $('map-split-row').classList.toggle('hidden', m.layout !== 'split');
    $('map-screen-row').classList.toggle('hidden', m.layout !== 'separate');
    $('opt-fullscreen').disabled = m.enabled && m.layout === 'split';
  }

  const patchMap = (partial) =>
    cs.invoke('settings:patch', { map: partial }).then((s) => { state.settings = s; renderMapPanel(); });

  const patchDisplay = (partial) =>
    cs.invoke('settings:patch', { display: partial }).then((s) => { state.settings = s; renderDisplayPanel(); });

  function renderLexicon() {
    const l = state.lexicon;
    $('lex-count').textContent = `(${l.count || 0})`;
    $('lex-file').textContent = l.file || 'no file';
  }

  function renderMapState() {
    const g = state.world;
    const places = state.lexicon.entities.filter((e) => e.place && g.nodes.some((n) => n.id === e.id));
    const sel = $('map-here');
    const cur = g.current;
    sel.replaceChildren(
      el('option', { value: '', textContent: `Auto${cur && !cur.pinned ? ` - ${cur.name}` : ''}` }),
      ...places.map((p) => el('option', { value: p.id, textContent: `${p.name}${p.where ? ` (${p.where})` : ''}` })),
    );
    sel.value = cur?.pinned ? cur.id : '';

    // Connections worth a second look: inferred ones, and ones reaching another region.
    const byId = new Map(g.nodes.map((n) => [n.id, n]));
    const list = g.edges.filter((e) => e.kind === 'co-mention' || (byId.get(e.from)?.region || null) !== (byId.get(e.to)?.region || null));
    $('conn-count').textContent = `(${list.length})`;
    $('connections').replaceChildren(...(list.length ? list.map((e) => el('div', { className: 'conn' },
      el('span', { className: 'what', textContent: `${byId.get(e.from)?.name} ↔ ${byId.get(e.to)?.name}` }),
      el('span', { className: 'kind', textContent: e.kind === 'co-mention' ? 'said together' : e.label || 'linked' }),
      el('button', { textContent: '✕', title: 'Not a real connection - hide it', onclick: () => cs.invoke('world:reject', { from: e.from, to: e.to }) }),
    )) : [el('div', { className: 'muted small', textContent: 'None yet.' })]));
    $('conn-restore').classList.toggle('hidden', !g.rejectedCount);
    $('conn-restore').textContent = `Restore removed (${g.rejectedCount || 0})`;
  }

  function renderWorld(fresh = []) {
    renderMapState();
    const g = state.world;
    $('world-count').textContent = `(${g.nodes.length})`;
    const byType = {};
    for (const n of g.nodes) (byType[n.type] = byType[n.type] || []).push(n);
    const box = $('world');
    box.replaceChildren();
    if (!g.nodes.length) box.append(el('div', { className: 'muted small', textContent: 'Nothing yet - names from your lexicon appear here as they come up.' }));
    for (const [type, nodes] of Object.entries(byType)) {
      const ents = el('div', { className: 'ents' });
      nodes.sort((a, b) => b.lastSeen - a.lastSeen).forEach((n) => {
        const e = el('span', { className: 'ent', textContent: n.name, title: `mentioned ${n.count}×` });
        e.style.setProperty('--c', n.color || '#888');
        if (fresh.includes(n.id)) e.classList.add('fresh');
        ents.append(e);
      });
      box.append(el('div', { className: 'world-group' }, el('h3', { textContent: state.lexicon.types[type]?.label || type }), ents));
    }
  }

  function renderHealth(h) {
    $('health').className = `health ${h.level}`;
    $('health-text').textContent = h.level === 'off' ? '' : h.text;
    $('health').title = `Connection to the caption service: ${h.text || 'not connected'}`;
  }
  cs.on('engine:health', renderHealth);

  function renderEngine(st) {
    const pill = $('engine-status');
    pill.textContent = st.detail ? `${st.state}: ${st.detail}` : st.state;
    pill.title = pill.textContent;
    pill.className = `pill ${st.state}`;
    if (st.name) $('engine').value = st.name;
  }

  // ------------------------------------------------------------ api keys
  const KEY_ENGINES = [['soniox', 'Soniox'], ['deepgram', 'Deepgram']];
  function renderKeys(status) {
    if (status.portable) {
      $('keys-note').textContent = 'Running from a drive: keys are kept in the .env file on the drive (not encrypted), so they travel with it. Use a key you can revoke.';
    }
    $('keys').replaceChildren(...KEY_ENGINES.map(([id, label]) => {
      const input = el('input', { type: 'password', placeholder: status[id] ? '•••••••• (replace)' : 'paste API key', autocomplete: 'off' });
      const save = el('button', { textContent: 'Save', onclick: async () => {
        if (!input.value.trim()) return;
        try {
          renderKeys(await cs.invoke('engine:setKey', { engine: id, key: input.value }));
          toast(`${label} key saved`);
        } catch (err) { toast(err.message, 'error'); }
      } });
      const st = { env: 'Using key from .env', saved: 'Key saved ✓', drive: 'Key on this drive ✓' }[status[id]] || 'No key yet';
      const state = el('span', { className: `state${status[id] ? ' ok' : ''}`, textContent: st });
      if (status[id] === 'saved' || status[id] === 'drive') {
        state.append(' · ', el('a', { href: '#', textContent: 'remove', onclick: async (e) => {
          e.preventDefault();
          if (confirm(`Remove the saved ${label} key from ${status.portable ? 'this drive' : 'this computer'}?`)) renderKeys(await cs.invoke('engine:setKey', { engine: id, key: '' }));
        } }));
      }
      return el('div', { className: 'key-row' }, el('span', { textContent: label }), input, save, state);
    }));
  }

  // ------------------------------------------------------------ offline engine setup
  const whisperUi = {};
  async function renderWhisperSetup() {
    const st = await cs.invoke('engine:whisperStatus');
    const box = $('whisper-setup');
    whisperUi.bar = null;
    if (st.installed) {
      const name = st.model.split(/[\\/]/).pop().replace(/^ggml-|\.bin$/g, '');
      box.replaceChildren(el('span', { className: 'state ok', textContent: `Installed ✓ (model ${name})` }),
        el('p', { className: 'muted small', textContent: 'Used automatically if the cloud engine drops out.' }));
      return;
    }
    if (st.build?.error) {
      box.replaceChildren(el('p', { className: 'muted small', textContent: st.build.error }));
      return;
    }
    const model = el('select', {}, ...st.models.map((m) =>
      el('option', { value: m.id, textContent: `${m.id} (${m.size})`, selected: m.id === st.defaultModel })));
    const bar = el('progress', { max: 1, value: 0, className: 'hidden' });
    const msg = el('p', { className: 'muted small',
      textContent: `Not installed. Needed for the no-internet fallback. Downloads the server (${st.build.note}, ${st.build.size}) plus a model.` });
    const go = el('button', { textContent: 'Download offline engine', onclick: async () => {
      go.disabled = model.disabled = true;
      bar.classList.remove('hidden');
      const r = await cs.invoke('engine:whisperSetup', { model: model.value });
      if (r.ok) { toast('Offline engine installed'); renderWhisperSetup(); return; }
      toast(r.error, 'error');
      msg.textContent = r.error;
      go.disabled = model.disabled = false;
      bar.classList.add('hidden');
    } });
    box.replaceChildren(msg, el('div', { className: 'row' }, model, go), bar);
    Object.assign(whisperUi, { bar, msg });
  }
  cs.on('engine:whisperProgress', (p) => {
    if (!whisperUi.bar) return;
    if (p.message) { whisperUi.msg.textContent = p.message; return; }
    whisperUi.bar.max = p.total || 1;
    whisperUi.bar.value = p.done;
    const mb = (n) => (n / 1048576).toFixed(0);
    whisperUi.msg.textContent = `${p.label}: ${mb(p.done)}${p.total ? ` / ${mb(p.total)}` : ''} MB`;
  });

  let failoverFrom = null;
  function showFailover(f) {
    failoverFrom = f?.from || null;
    $('failover').classList.toggle('hidden', !failoverFrom);
    if (!failoverFrom) return;
    const label = (state.engines || []).find((e) => e.id === f.from)?.label || f.from;
    $('failover-text').textContent = `On local Whisper (${label} failed)`;
    $('failover').title = f.reason || '';
    $('failover-retry').textContent = `Retry ${f.from}`;
    toast(`Cloud captions failed (${f.reason || 'unknown'}). Using local Whisper.`, 'error');
  }
  $('failover-retry').onclick = () => {
    if (failoverFrom) cs.invoke('engine:switch', failoverFrom);
    showFailover(null);
  };

  // ------------------------------------------------------------ keyboard
  const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;

  window.addEventListener('keydown', (e) => {
    if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) setPtt(true); return; }
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (k === 'l') toggleLock();
    else if (k === 'c') cs.invoke('display:clear');
    else if (k === 'b') patchDisplay({ blackout: !state.settings.display.blackout });
    else if (k === 'e') {
      const last = [...state.segs.values()].filter((s) => s.status === 'final').sort((a, b) => b.seq - a.seq)[0];
      if (last) { e.preventDefault(); startEdit(last.id); }
    } else if (/^[0-9]$/.test(k)) {
      const keys = Object.keys(state.settings.speakers);
      cs.invoke('speaker:override', k === '0' ? null : keys[Number(k) - 1] ?? null);
    }
  });
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') setPtt(false); });
  window.addEventListener('blur', () => setPtt(false)); // never get stuck recording

  // ------------------------------------------------------------ controls
  const ptt = $('ptt');
  ptt.addEventListener('pointerdown', (e) => { ptt.setPointerCapture(e.pointerId); setPtt(true); });
  ptt.addEventListener('pointerup', () => setPtt(false));
  ptt.addEventListener('pointercancel', () => setPtt(false));
  $('lock').onclick = toggleLock;

  $('engine').onchange = (e) => cs.invoke('engine:switch', e.target.value);
  $('mic').onchange = (e) => {
    cs.invoke('settings:patch', { micDeviceId: e.target.value });
    startMic(e.target.value);
  };
  $('new-session').onclick = async () => {
    if (!confirm('Start a new session? The current one stays saved in the log.')) return;
    state.segs.clear();
    for (const id of [...state.rows.keys()]) removeRow(id);
    const id = await cs.invoke('session:new');
    $('session-id').textContent = `Session ${id}`;
  };
  $('jump').onclick = () => { const t = $('transcript'); t.scrollTop = t.scrollHeight; $('jump').classList.add('hidden'); };
  $('transcript').addEventListener('scroll', () => nearBottom() && $('jump').classList.add('hidden'));

  $('clear').onclick = () => cs.invoke('display:clear');
  $('blackout').onclick = () => patchDisplay({ blackout: !state.settings.display.blackout });
  $('show-display').onclick = () => cs.invoke('display:show');
  $('font-scale').oninput = (e) => patchDisplay({ fontScale: Number(e.target.value) });
  $('opt-speakers').onchange = (e) => patchDisplay({ showSpeakers: e.target.checked });
  $('opt-interim').onchange = (e) => patchDisplay({ showInterim: e.target.checked });
  $('opt-highlight').onchange = (e) => patchDisplay({ highlight: e.target.checked });
  $('opt-tilt').onchange = (e) => patchDisplay({ tilt: e.target.checked });
  $('display-select').onchange = (e) => cs.invoke('display:move', Number(e.target.value));
  $('opt-fullscreen').onchange = (e) => cs.invoke('display:fullscreen', e.target.checked);

  $('map-enabled').onchange = (e) => patchMap({ enabled: e.target.checked });
  $('map-layout').onchange = (e) => patchMap({ layout: e.target.value });
  $('map-split').onchange = (e) => patchMap({ splitRatio: Number(e.target.value) });
  $('map-screen').onchange = (e) => patchMap({ displayId: Number(e.target.value) });
  $('map-hinted').onchange = (e) => patchMap({ showHinted: e.target.checked });
  $('map-relayout').onclick = () => cs.invoke('map:relayout');
  $('map-here').onchange = (e) => cs.invoke('world:location', e.target.value || null);
  $('conn-restore').onclick = () => cs.invoke('world:restore');

  $('lex-open').onclick = () => cs.invoke('lexicon:open');
  $('lex-reload').onclick = () => cs.invoke('lexicon:reload').then((l) => { state.lexicon = l; renderLexicon(); toast('Lexicon reloaded'); });

  $('world-reset').onclick = async () => {
    if (!confirm('Forget everything the map has seen so far? This clears data/world.json and cannot be undone. Session logs are kept.')) return;
    state.world = await cs.invoke('world:reset');
    renderWorld();
  };
  $('export').onclick = () => cs.invoke('sessions:export').then((f) => toast(`Saved ${f}`));
  $('sessions-folder').onclick = () => cs.invoke('sessions:folder');

  // ------------------------------------------------------------ events from main
  cs.on('seg:upsert', (seg) => { state.segs.set(seg.id, seg); upsertRow(seg); });
  cs.on('seg:remove', removeRow);
  cs.on('seg:reset', () => { for (const id of [...state.rows.keys()]) removeRow(id); });
  cs.on('gate:state', (g) => { state.gate = g; renderGate(); });
  cs.on('engine:status', renderEngine);
  cs.on('engine:failover', showFailover);
  cs.on('speaker:override', (k) => { state.speakerOverride = k; renderSpeakers(); });
  cs.on('lexicon:loaded', (l) => { state.lexicon = l; renderLexicon(); rerenderAll(); });
  cs.on('world:change', (ch) => { state.world = ch.graph; renderWorld(ch.newlyRevealed || []); });
  cs.on('display:list', renderDisplays);
  cs.on('display:settings', (p) => { if (state.settings) { state.settings.display = p.display; renderDisplayPanel(); } });
  cs.on('app:toast', (t) => toast(t.text, t.level));

  // ------------------------------------------------------------ boot
  cs.invoke('app:init').then((init) => {
    state.settings = init.settings;
    state.lexicon = init.lexicon;
    state.world = init.world;
    state.gate = init.gate;
    state.speakerOverride = init.speakerOverride;
    state.engines = init.engines;
    $('engine').replaceChildren(...init.engines.map((e) => el('option', { value: e.id, textContent: e.label })));
    renderEngine(init.engine);
    if (init.health) renderHealth(init.health);
    if (init.failedOverFrom) showFailover({ from: init.failedOverFrom });
    cs.invoke('engine:keys').then((k) => k && renderKeys(k));
    renderWhisperSetup();
    $('session-id').textContent = `Session ${init.sessionId}`;
    renderGate();
    renderSpeakers();
    renderDisplayPanel();
    renderMapPanel();
    renderDisplays(init.displays);
    renderLexicon();
    renderWorld();
    for (const s of init.segments) { state.segs.set(s.id, s); upsertRow(s); }
    if (window.cs) startMic(init.settings.micDeviceId);
  });

  // ------------------------------------------------------------ browser preview stub
  function previewBridge() {
    const segs = [
      { id: 'a', seq: 0, speaker: '1', status: 'final', text: 'Welcome back everyone. Last time, the crew had just docked at Olympus Station.',
        mentions: [{ entityId: 'olympus-station', start: 62, end: 77 }], suggestions: [], corrections: [] },
      { id: 'b', seq: 1, speaker: '2', status: 'final', text: 'Wait, is Kael Varn still waiting for us at the bar?',
        mentions: [{ entityId: 'kael-varn', start: 9, end: 18 }], suggestions: [], corrections: [{ from: 'kale varn', to: 'Kael Varn' }] },
      { id: 'c', seq: 2, speaker: '1', status: 'final', text: 'As you leave the docks, the red dust of Marz hangs in the air like smoke.',
        mentions: [], suggestions: [{ id: 's1', start: 40, end: 44, heard: 'Marz', term: 'Mars', entityId: 'mars', score: 0.86 }], corrections: [] },
      { id: 'd', seq: 3, speaker: '2', status: 'live', interim: 'Is Ysolde still in', text: '' },
    ];
    const types = { character: { color: '#ffd166', label: 'Character' }, location: { color: '#4cc9f0', label: 'Location' } };
    return {
      on: () => {}, send: () => {},
      invoke: (ch) => Promise.resolve(ch !== 'app:init' ? null : {
        settings: { speakers: { 1: { name: 'Game Master', color: '#ffffff' }, 2: { name: 'Player', color: '#a0e7ff' } },
          display: { fontScale: 1, showSpeakers: true, showInterim: true, highlight: true, tilt: false, blackout: false }, displayFullscreen: true,
          map: { enabled: true, layout: 'split', splitRatio: 0.5, showHinted: false, displayId: null } },
        engines: [{ id: 'soniox', label: 'Soniox (stt-rt-v6)' }, { id: 'mock', label: 'Mock (scripted demo)' }],
        engine: { name: 'soniox', state: 'open', detail: 'stt-rt-v6' },
        lexicon: { file: 'lexicon.yaml', count: 8, types, entities: [{ id: 'olympus-station', name: 'Olympus Station', type: 'location' }, { id: 'kael-varn', name: 'Kael Varn', type: 'character' }, { id: 'mars', name: 'Mars', type: 'location' }] },
        world: { edges: [], current: null, nodes: [{ id: 'olympus-station', name: 'Olympus Station', type: 'location', color: '#4cc9f0', count: 3, lastSeen: 2 }, { id: 'kael-varn', name: 'Kael Varn', type: 'character', color: '#ffd166', count: 1, lastSeen: 1 }] },
        gate: { ptt: false, locked: true, open: true }, speakerOverride: null,
        segments: segs, sessionId: '2026-12-06_19-30-00', displays: [{ id: 1, label: '1: 1920x1080 (main)' }, { id: 2, label: '2: 3840x2160' }],
      }),
    };
  }
})();
