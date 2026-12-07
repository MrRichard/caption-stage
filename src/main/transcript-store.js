// Single source of truth for the captions of the current session.
// Windows never own transcript state; they render what this store broadcasts.
const { EventEmitter } = require('events');

let counter = 0;
const newId = () => `seg_${Date.now().toString(36)}_${(counter++).toString(36)}`;

/**
 * @typedef {Object} Segment
 * @property {string} id
 * @property {number} seq          order within the session
 * @property {string|null} speaker engine speaker label ("1", "2"...) or an override
 * @property {string} text         final text (empty while live)
 * @property {string} interim      provisional text while status === 'live'
 * @property {'live'|'final'} status
 * @property {number} createdAt    wall clock ms
 * @property {number} finalizedAt
 * @property {boolean} edited
 * @property {boolean} hidden      hidden from the stage display
 * @property {{entityId:string,start:number,end:number}[]} mentions
 * @property {{id:string,start:number,end:number,heard:string,entityId:string,term:string,score:number}[]} suggestions
 * @property {{from:string,to:string,entityId:string,reason:string}[]} corrections
 */

class TranscriptStore extends EventEmitter {
  constructor() {
    super();
    /** @type {Map<string, Segment>} */
    this.segments = new Map();
    this.order = [];
    this.liveId = null;
  }

  reset() {
    this.segments.clear();
    this.order = [];
    this.liveId = null;
    this.emit('reset');
  }

  _create(speaker) {
    const seg = {
      id: newId(),
      seq: this.order.length,
      speaker: speaker ?? null,
      text: '',
      interim: '',
      status: 'live',
      createdAt: Date.now(),
      finalizedAt: 0,
      edited: false,
      hidden: false,
      mentions: [],
      suggestions: [],
      corrections: [],
    };
    this.segments.set(seg.id, seg);
    this.order.push(seg.id);
    return seg;
  }

  /** Provisional text for the utterance in progress. */
  updateLive(text, speaker, stable = '') {
    let seg = this.liveId && this.segments.get(this.liveId);
    if (!seg) {
      seg = this._create(speaker);
      this.liveId = seg.id;
    }
    seg.interim = text;
    seg.interimStable = text.startsWith(stable) ? stable : '';
    if (speaker != null) seg.speaker = speaker;
    this.emit('upsert', seg);
    return seg;
  }

  /** Lock in an utterance. `enrich` may add mentions/corrections before broadcast. */
  finalize(text, speaker, enrich) {
    let seg = this.liveId && this.segments.get(this.liveId);
    if (!seg) seg = this._create(speaker);
    this.liveId = null;
    seg.status = 'final';
    seg.text = text.trim();
    seg.interim = '';
    seg.interimStable = '';
    seg.finalizedAt = Date.now();
    if (speaker != null) seg.speaker = speaker;
    if (!seg.text) {
      this.remove(seg.id);
      return null;
    }
    if (enrich) enrich(seg);
    this.emit('upsert', seg);
    this.emit('final', seg);
    return seg;
  }

  /** Drop a live segment that never produced final text (e.g. noise). */
  abandonLive() {
    if (this.liveId) this.remove(this.liveId);
    this.liveId = null;
  }

  get(id) { return this.segments.get(id); }

  patch(id, partial) {
    const seg = this.segments.get(id);
    if (!seg) return null;
    Object.assign(seg, partial);
    this.emit('upsert', seg);
    return seg;
  }

  remove(id) {
    if (!this.segments.delete(id)) return;
    this.order = this.order.filter((x) => x !== id);
    if (this.liveId === id) this.liveId = null;
    this.emit('remove', id);
  }

  list(limit = Infinity) {
    const ids = limit === Infinity ? this.order : this.order.slice(-limit);
    return ids.map((id) => this.segments.get(id));
  }
}

module.exports = { TranscriptStore };
