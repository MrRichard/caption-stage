// How well is the cloud keeping up? Pure functions, so they can be tested.
//
// "Lag" is how far behind the connection is: the round trip of a ping that has
// to wait its turn behind queued audio. A slow upload shows up here within a
// couple of seconds, even while Soniox is still trickling out old words.
const SLOW_MS = 1000;
const BAD_MS = 3000;

/** The connection light: { level: off | good | slow | bad, lagMs, text } */
function connectionHealth({ engineName, state, lagMs = null, sending = false }) {
  if (engineName === 'whisper') return { level: 'off', lagMs: null, text: 'Offline engine, no connection needed' };
  if (engineName === 'mock') return { level: 'off', lagMs: null, text: 'Demo engine, no connection needed' };
  if (state === 'error') return { level: 'bad', lagMs: null, text: 'Connection failed' };
  if (state === 'connecting') return { level: 'slow', lagMs: null, text: 'Connecting' };
  if (state !== 'open') {
    return sending
      ? { level: 'bad', lagMs: null, text: 'Connection lost, reconnecting' }
      : { level: 'off', lagMs: null, text: 'Not connected (connects when you talk)' };
  }
  if (lagMs == null) return { level: 'good', lagMs: null, text: 'Connected' };
  const shown = lagMs < 1000 ? `${Math.round(lagMs)} ms` : `${(lagMs / 1000).toFixed(1)} s`;
  if (lagMs < SLOW_MS) return { level: 'good', lagMs, text: `Good (${shown})` };
  if (lagMs < BAD_MS) return { level: 'slow', lagMs, text: `Slow (${shown})` };
  return { level: 'bad', lagMs, text: `Behind by ${shown}` };
}

/** Why the watchdog should switch to the fallback engine, or null if it shouldn't. */
function failureReason({ engine, detail, stallSeconds, sending, now = Date.now() }) {
  const limit = stallSeconds * 1000;
  // After you release the button, captions may still be stuck in the upload queue.
  const waiting = !!engine && engine.unconfirmedBytes > 0;
  if (!sending && !(waiting && engine.isOpen)) return null;
  if (!engine) return detail || 'engine unavailable';
  if (engine.state === 'error') return detail || 'error';
  if (engine.state === 'connecting' && now - engine.stateSince > limit) return 'could not connect';
  if (!engine.isOpen) return null;
  const lag = engine.lagMs(now);
  if (lag != null && lag > limit) return `connection ${Math.round(lag / 1000)}s behind`;
  if (sending && engine.lastSentAt - engine.lastHeardAt > limit) return `no reply for ${stallSeconds}s`;
  return null;
}

module.exports = { connectionHealth, failureReason, SLOW_MS, BAD_MS };
