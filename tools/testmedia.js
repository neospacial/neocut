// Dev only (tools/check.mjs injects this into the page): makes a test MP4 (frame-number bars, audio bursts) and analyzes an MP4.
window.__gen = async function ({ w = 640, h = 360, fps = 30, secs = 3, bursts = [0.5, 1.5, 2.5], rot = 0, audio = true } = {}) {
  const N = Math.round(secs * fps);
  const cv = new OffscreenCanvas(w, h), g = cv.getContext('2d');
  const vs = new Mp4.Sink(); let avcC = null;
  const enc = new VideoEncoder({ output: (c, m) => { if (m && m.decoderConfig && m.decoderConfig.description) avcC = new Uint8Array(m.decoderConfig.description); vs.add(c.byteLength, d => c.copyTo(d), { pts: Math.round(c.timestamp * fps / 1e6) * 1000, dur: 1000, key: c.type === 'key' }); }, error: e => { throw e; } });
  enc.configure({ codec: 'avc1.42e01f', width: w, height: h, framerate: fps, bitrate: 3e6, avc: { format: 'avc' } });
  for (let n = 0; n < N; n++) {
    g.fillStyle = '#808080'; g.fillRect(0, 0, w, h);
    for (let b = 0; b < 7; b++) { g.fillStyle = (n >> b) & 1 ? '#fff' : '#000'; g.fillRect(b * w / 7, 0, w / 7, h * 0.6); }
    g.fillStyle = '#f00'; g.fillRect(0, h * 0.8, w * 0.25, h * 0.2);      // orientation mark: red bottom-left
    const f = new VideoFrame(cv, { timestamp: Math.round(n * 1e6 / fps), duration: Math.round(1e6 / fps) });
    enc.encode(f, { keyFrame: n % fps === 0 }); f.close();
  }
  await enc.flush(); enc.close();
  const tracks = [{ kind: 'video', entry: 'avc1', timescale: fps * 1000, width: w, height: h, rotation: rot, config: avcC, samples: vs.samples, data: vs.blob() }];
  if (audio) {
    const R = 48000, L = Math.round(secs * R), pcm = new Float32Array(L * 2);
    for (const b of bursts) { const s0 = Math.round(b * R); for (let i = 0; i < 480 && s0 + i < L; i++) { const v = 0.8 * Math.sin(2 * Math.PI * 1000 * i / R); pcm[s0 + i] = v; pcm[L + s0 + i] = v; } }
    const as = new Mp4.Sink(); let desc = null;
    const ae = new AudioEncoder({ output: (c, m) => { if (m && m.decoderConfig && m.decoderConfig.description) desc = new Uint8Array(m.decoderConfig.description); as.add(c.byteLength, d => c.copyTo(d), { pts: Math.round(c.timestamp * R / 1e6), dur: Math.round(c.duration * R / 1e6) || 960, key: true }); }, error: e => { throw e; } });
    ae.configure({ codec: 'opus', sampleRate: R, numberOfChannels: 2, bitrate: 128000 });
    for (let i = 0; i < L; i += 960) {
      const n = Math.min(960, L - i), d = new Float32Array(n * 2); d.set(pcm.subarray(i, i + n)); d.set(pcm.subarray(L + i, L + i + n), n);
      const ad = new AudioData({ format: 'f32-planar', sampleRate: R, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round(i * 1e6 / R), data: d });
      ae.encode(ad); ad.close();
    }
    await ae.flush(); ae.close();
    tracks.push({ kind: 'audio', entry: 'Opus', timescale: R, sampleRate: R, channels: 2, config: desc, samples: as.samples, data: as.blob() });
  }
  return new File([Mp4.mux(tracks)], 'code.mp4', { type: 'video/mp4' });
};
// Decode an MP4 blob: per video frame { ts, code, red } and audio burst onset times.
window.__analyze = async function (blob) {
  const d = await Mp4.demux(blob);
  const out = { video: null, audio: null, frames: [], bursts: [] };
  const v = d.video;
  if (v) {
    out.video = { codec: v.codec, n: v.n, w: v.width, h: v.height, ts: v.timescale };
    const cfg = { codec: v.codec, codedWidth: v.width, codedHeight: v.height, description: v.description };
    const cv = new OffscreenCanvas(v.width, v.height), g = cv.getContext('2d', { willReadFrequently: true });
    const frames = [];
    const dec = new VideoDecoder({ output: f => { g.drawImage(f, 0, 0); const px = (x, y) => g.getImageData(Math.floor(x), Math.floor(y), 1, 1).data;
      let code = 0; for (let b = 0; b < 7; b++) if (px((b + 0.5) * v.width / 7, v.height * 0.3)[0] > 128) code |= 1 << b;
      const r = px(v.width * 0.1, v.height * 0.9); frames.push({ ts: f.timestamp / 1e6, code, red: r[0] > 150 && r[1] < 90, px: [...px(v.width / 2, v.height / 2)].slice(0, 3) }); f.close(); }, error: e => { out.err = String(e); } });
    dec.configure(cfg);
    for (let i = 0; i < v.n; i++) dec.decode(new EncodedVideoChunk({ type: v.key[i] ? 'key' : 'delta', timestamp: Math.round(Mp4.pts(v, i) * 1e6), data: new Uint8Array(await blob.slice(v.offset[i], v.offset[i] + v.size[i]).arrayBuffer()) }));
    await dec.flush(); dec.close();
    out.frames = frames.sort((a, b) => a.ts - b.ts);
  }
  const a = d.audio;
  if (a) {
    out.audio = { codec: a.codec, n: a.n, rate: a.sampleRate, ch: a.channels, mediaTime: a.mediaTime, delay: a.delay };
    // Decode through the browser's own pipeline (decodeAudioData honours the edit list like a player).
    const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await blob.arrayBuffer());
    const x = buf.getChannelData(0); let last = -1;
    for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.3 && (last < 0 || i - last > 4800)) { out.bursts.push(i / buf.sampleRate); last = i; } else if (Math.abs(x[i]) > 0.3) last = i;
    out.audioDur = buf.duration;
    // Also through AudioDecoder at the demuxed timestamps (the app's own path).
    const m = { blob, derived: {}, id: 'x' };
    const ab = await Codec.audioRange(m, 0, 1e9, new OfflineAudioContext(2, 1, 48000), new Map());
    const y = ab.buffer.getChannelData(0); last = -1; out.bursts2 = [];
    for (let i = 0; i < y.length; i++) if (Math.abs(y[i]) > 0.3 && (last < 0 || i - last > 4800)) { out.bursts2.push(ab.start + i / ab.buffer.sampleRate); last = i; } else if (Math.abs(y[i]) > 0.3) last = i;
  }
  return out;
};
