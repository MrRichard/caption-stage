// Compresses 16 kHz mono PCM into an Ogg/Opus stream, chunk by chunk.
// Raw PCM needs 256 kbps of upload; this needs about 1/8 of that, which is what
// keeps live captions live on slow Wi-Fi. libopus runs as WebAssembly, so there
// is nothing native to install.
const OpusScript = require('opusscript');

const RATE = 16000;
const FRAME = 320;                 // 20 ms
const FRAME_BYTES = FRAME * 2;
const GRANULE_PER_FRAME = 960;     // Ogg Opus always counts at 48 kHz

const CRC = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let r = i << 24;
  for (let j = 0; j < 8; j++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  CRC[i] = r >>> 0;
}
function crc32(buf) {
  let c = 0;
  for (const b of buf) c = ((c << 8) ^ CRC[((c >>> 24) ^ b) & 0xff]) >>> 0;
  return c;
}

class OggOpusStream {
  constructor({ bitrate = 24000 } = {}) {
    this.enc = new OpusScript(RATE, 1, OpusScript.Application.VOIP);
    this.enc.setBitrate(bitrate);
    this.serial = (Math.random() * 0xffffffff) >>> 0;
    this.page = 0;
    this.granule = 0;
    this.rest = Buffer.alloc(0);
    this.started = false;
  }

  _page(packets, flags = 0) {
    const lacing = [];
    for (const p of packets) {
      let n = p.length;
      for (; n >= 255; n -= 255) lacing.push(255);
      lacing.push(n);
    }
    const h = Buffer.alloc(27 + lacing.length);
    h.write('OggS', 0);
    h[5] = flags;
    h.writeBigUInt64LE(BigInt(this.granule), 6);
    h.writeUInt32LE(this.serial, 14);
    h.writeUInt32LE(this.page++, 18);
    h[26] = lacing.length;
    Buffer.from(lacing).copy(h, 27);
    const out = Buffer.concat([h, ...packets]);
    out.writeUInt32LE(crc32(out), 22);
    return out;
  }

  _headers() {
    const head = Buffer.alloc(19);
    head.write('OpusHead', 0);
    head[8] = 1;                    // version
    head[9] = 1;                    // channels
    head.writeUInt32LE(RATE, 12);   // original sample rate (informational)
    const vendor = Buffer.from('caption-stage');
    const tags = Buffer.alloc(8 + 4 + vendor.length + 4);
    tags.write('OpusTags', 0);
    tags.writeUInt32LE(vendor.length, 8);
    vendor.copy(tags, 12);
    return Buffer.concat([this._page([head], 2), this._page([tags])]);
  }

  /** PCM in, Ogg bytes out (empty until a full 20 ms frame has arrived). */
  encode(pcm) {
    const data = this.rest.length ? Buffer.concat([this.rest, pcm]) : pcm;
    const packets = [];
    let at = 0;
    for (; at + FRAME_BYTES <= data.length; at += FRAME_BYTES) {
      packets.push(Buffer.from(this.enc.encode(data.subarray(at, at + FRAME_BYTES), FRAME)));
    }
    this.rest = Buffer.from(data.subarray(at));
    if (!packets.length) return Buffer.alloc(0);
    const headers = this.started ? null : this._headers();
    this.started = true;
    this.granule += packets.length * GRANULE_PER_FRAME;
    const page = this._page(packets);
    return headers ? Buffer.concat([headers, page]) : page;
  }

  close() {
    if (this.enc) { this.enc.delete(); this.enc = null; }
  }
}

module.exports = { OggOpusStream };
