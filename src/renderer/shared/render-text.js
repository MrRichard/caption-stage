// Shared by both windows: build caption text as DOM nodes with entity highlights.
// Uses textContent only (never innerHTML) so transcript text can't inject markup.
(function () {
  function renderText(el, text, mentions, opts) {
    const { types = {}, entityTypes = {}, highlight = true } = opts || {};
    el.replaceChildren();
    let cursor = 0;
    const sorted = highlight ? [...(mentions || [])].sort((a, b) => a.start - b.start) : [];
    for (const m of sorted) {
      if (m.start < cursor || m.end > text.length) continue;
      if (m.start > cursor) el.append(document.createTextNode(text.slice(cursor, m.start)));
      const span = document.createElement('span');
      span.className = 'kw';
      const type = entityTypes[m.entityId];
      span.dataset.type = type || '';
      span.dataset.entity = m.entityId;
      if (types[type]?.color) span.style.setProperty('--kw', types[type].color);
      span.textContent = text.slice(m.start, m.end);
      el.append(span);
      cursor = m.end;
    }
    if (cursor < text.length) el.append(document.createTextNode(text.slice(cursor)));
  }

  window.CSRender = { renderText };
})();
