// Runs inside the page, before its player starts, and only when "Match subtitles to the speech" is on.
// Players load sound well ahead of the picture. This keeps a copy of that sound, and can play the copy silently
// in a second, hidden element that runs ahead of the video. Protected (encrypted) sound does not play there.
(() => {
  if (!window.MediaSource || window.__liveSubtitlesHook) return;
  Object.defineProperty(window, '__liveSubtitlesHook', { value: true });

  const LIMIT = 12e6; // bytes of sound to keep for each video
  const sources = new WeakMap(); // MediaSource -> tracks
  const buffers = new WeakMap(); // SourceBuffer -> track
  const urls = new Map();        // blob URL -> WeakRef(MediaSource)
  const { addSourceBuffer } = MediaSource.prototype;
  const { appendBuffer, abort, changeType } = SourceBuffer.prototype;
  const { createObjectURL, revokeObjectURL } = URL;

  const startsWith = (data, bytes, at = 0) => bytes.every((b, i) => data[at + i] === b);
  const text = (s) => [...s].map((c) => c.charCodeAt(0));
  const isHeader = (d) => startsWith(d, [0x1a, 0x45, 0xdf, 0xa3]) || startsWith(d, text('ftyp'), 4);
  const isStart = (d) => isHeader(d) || startsWith(d, [0x1f, 0x43, 0xb6, 0x75]) || ['moof', 'styp', 'sidx'].some((name) => startsWith(d, text(name), 4));

  function record(track, step) {
    track.log.push(step);
    track.size += step.data?.length ?? 0;
    // Forget the oldest sound, whole pieces at a time, but keep the headers.
    while (track.size > LIMIT) {
      let i = track.log.findIndex((s) => s.data && !isHeader(s.data));
      if (i < 0 || i > track.log.length - 3) break;
      do { track.size -= track.log[i].data?.length ?? 0; track.log.splice(i, 1); }
      while (i < track.log.length - 1 && !(track.log[i].data && isStart(track.log[i].data)));
    }
    track.follower?.(step);
  }

  MediaSource.prototype.addSourceBuffer = function (type) {
    const buffer = addSourceBuffer.apply(this, arguments);
    if (/^audio\//i.test(type)) {
      const track = { type, log: [], size: 0 };
      buffers.set(buffer, track);
      sources.set(this, [...(sources.get(this) ?? []), track]);
    }
    return buffer;
  };
  SourceBuffer.prototype.appendBuffer = function (data) {
    const track = buffers.get(this);
    if (!track) return appendBuffer.apply(this, arguments);
    const copy = new Uint8Array(ArrayBuffer.isView(data) ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) : data.slice(0));
    const step = { data: copy, offset: this.timestampOffset, from: this.appendWindowStart, to: this.appendWindowEnd };
    const result = appendBuffer.apply(this, arguments);
    record(track, step);
    return result;
  };
  SourceBuffer.prototype.abort = function () {
    const track = buffers.get(this);
    const result = abort.apply(this, arguments);
    if (track) record(track, { abort: true });
    return result;
  };
  if (changeType) SourceBuffer.prototype.changeType = function (type) {
    const track = buffers.get(this);
    const result = changeType.apply(this, arguments);
    if (track) record(track, { type });
    return result;
  };
  URL.createObjectURL = function (object) {
    const url = createObjectURL.apply(this, arguments);
    if (object instanceof MediaSource) urls.set(url, new WeakRef(object));
    return url;
  };

  const sourceOf = (video) => (video.srcObject instanceof MediaSource ? video.srcObject : urls.get(video.src)?.deref());
  const trackOf = (video) => sources.get(sourceOf(video))?.findLast((track) => track.log.length);
  function find() {
    let best = null, size = 0;
    for (const video of document.querySelectorAll('video')) {
      const r = video.getBoundingClientRect();
      if (r.width * r.height > size && trackOf(video)) { best = video; size = r.width * r.height; }
    }
    return { video: best, size };
  }

  let ahead; // the hidden copy
  let track;
  function close() {
    if (track) track.follower = null;
    ahead?.pause();
    ahead?.removeAttribute('src');
    ahead?.remove();
    ahead = track = null;
    document.querySelector('video[data-live-subtitles]')?.removeAttribute('data-live-subtitles');
  }
  function open() {
    close();
    const { video } = find();
    if (!video) return;
    track = trackOf(video);
    ahead = document.createElement('audio');
    ahead.dataset.liveSubtitles = 'ahead';
    ahead.hidden = true;
    video.dataset.liveSubtitles = 'video';
    const media = new MediaSource();
    const url = createObjectURL.call(URL, media);
    const element = ahead;
    ahead.src = url;
    document.documentElement.append(ahead);
    const steps = [...track.log];
    track.follower = (step) => { steps.push(step); pump?.(); };
    let pump;
    media.addEventListener('sourceopen', () => {
      revokeObjectURL.call(URL, url);
      const buffer = addSourceBuffer.call(media, track.type);
      pump = () => {
        if (buffer.updating || media.readyState !== 'open' || element !== ahead) return;
        const step = steps[0];
        if (!step) return;
        try {
          if (step.type) changeType.call(buffer, step.type);
          else if (step.abort) abort.call(buffer);
          else {
            if (buffer.timestampOffset !== step.offset) buffer.timestampOffset = step.offset;
            buffer.appendWindowStart = 0;
            buffer.appendWindowEnd = step.to;
            buffer.appendWindowStart = step.from;
            appendBuffer.call(buffer, step.data);
          }
          steps.shift();
          if (!step.data) pump();
        } catch (e) {
          if (e.name !== 'QuotaExceededError') { element.dispatchEvent(new Event('error')); return; }
          // Full: make room behind the playing position, or wait for it to move on.
          const { buffered } = buffer;
          const until = element.currentTime - 5;
          if (buffered.length && buffered.start(0) < until) buffer.remove(0, until);
          else setTimeout(pump, 1000);
        }
      };
      buffer.addEventListener('updateend', pump);
      pump();
    }, { once: true });
  }

  document.addEventListener('live-subtitles:look', () => {
    document.dispatchEvent(new CustomEvent('live-subtitles:found', { detail: String(Math.round(find().size)) }));
  });
  document.addEventListener('live-subtitles:open', open);
  document.addEventListener('live-subtitles:close', close);
})();
