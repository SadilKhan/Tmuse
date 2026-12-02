'use strict';
// Inline images inside panes: pulls sixel (DCS q) and iTerm2 (OSC 1337 File=) sequences out of a
// pane's output stream so tmuse can reserve cells for them and re-place them on the outer terminal.

const MAX_SEQ = 64 << 20;

class ImageScanner {
  constructor() { this.pend = ''; this.multipart = null; }
  // returns [{text}|{image}] in stream order
  feed(data) {
    let s = this.pend + data; this.pend = '';
    const outL = [];
    let i = 0, textStart = 0;
    while (i < s.length) {
      const e = s.indexOf('\x1b', i);
      if (e < 0) break;
      const n = s[e + 1];
      if (n === undefined) { this.pend = s.slice(e); s = s.slice(0, e); break; }
      if (n === 'P') { // DCS: is it sixel?  ESC P [params] q
        let j = e + 2;
        while (j < s.length && /[0-9;]/.test(s[j])) j++;
        if (j >= s.length) { this.pend = s.slice(e); s = s.slice(0, e); break; }
        if (s[j] !== 'q') { i = j; continue; }
        const end = s.indexOf('\x1b\\', j);
        if (end < 0) { if (s.length - e > MAX_SEQ) { i = s.length; break; } this.pend = s.slice(e); s = s.slice(0, e); break; }
        if (e > textStart) outL.push({ text: s.slice(textStart, e) });
        const seq = s.slice(e, end + 2);
        const px = sixelSize(s.slice(j + 1, end));
        outL.push({ image: { kind: 'sixel', seq, wPx: px.w, hPx: px.h } });
        i = textStart = end + 2;
        continue;
      }
      if (n === ']' && s.startsWith('\x1b]1337;', e)) {
        let end = -1, tl = 1;
        for (let k = e + 7; k < s.length; k++) {
          if (s[k] === '\x07') { end = k; tl = 1; break; }
          if (s[k] === '\x1b' && s[k + 1] === '\\') { end = k; tl = 2; break; }
          if (s[k] === '\x1b' && s[k + 1] === undefined) break;
        }
        if (end < 0) { if (s.length - e > MAX_SEQ) { i = s.length; break; } this.pend = s.slice(e); s = s.slice(0, e); break; }
        const body = s.slice(e + 7, end);
        const kind = /^(File|MultipartFile|FilePart|FileEnd)\b/.exec(body);
        if (!kind) { i = end + tl; continue; }
        if (e > textStart) outL.push({ text: s.slice(textStart, e) });
        i = textStart = end + tl;
        const img = this.iterm(kind[1], body);
        if (img) outL.push({ image: img });
        continue;
      }
      i = e + 1;
    }
    if (textStart < s.length) outL.push({ text: s.slice(textStart) });
    return outL;
  }
  iterm(kind, body) {
    if (kind === 'MultipartFile') { this.multipart = { args: body.slice('MultipartFile='.length), data: '' }; return null; }
    if (kind === 'FilePart') { if (this.multipart) this.multipart.data += body.slice('FilePart='.length); return null; }
    let args, b64;
    if (kind === 'FileEnd') { if (!this.multipart) return null; args = this.multipart.args; b64 = this.multipart.data; this.multipart = null; }
    else { const c = body.indexOf(':'); if (c < 0) return null; args = body.slice('File='.length, c); b64 = body.slice(c + 1); }
    const a = {};
    for (const kv of args.split(';')) { const q = kv.indexOf('='); if (q > 0) a[kv.slice(0, q)] = kv.slice(q + 1); }
    if (a.inline !== '1') return null; // downloads aren't shown
    let px = { w: 0, h: 0 };
    try { px = imageSize(Buffer.from(b64.slice(0, 1 << 22), 'base64')); } catch {}
    return { kind: 'iterm', seq: `\x1b]1337;File=${args}:${b64}\x07`, wPx: px.w, hPx: px.h, wSpec: a.width, hSpec: a.height, keepAspect: a.preserveAspectRatio !== '0' };
  }
}

function sixelSize(data) {
  const m = /^"(\d+);(\d+);(\d+);(\d+)/.exec(data);
  if (m && +m[3] > 0 && +m[4] > 0) return { w: +m[3], h: +m[4] };
  let x = 0, w = 0, bands = 1, i = 0;
  while (i < data.length) {
    const c = data[i];
    if (c === '!') { const r = /^!(\d+)(.)/.exec(data.slice(i, i + 12)); if (r) { x += +r[1]; i += r[0].length; if (x > w) w = x; continue; } }
    if (c === '#' || c === '"') { i++; while (i < data.length && /[0-9;]/.test(data[i])) i++; continue; }
    if (c === '$') x = 0;
    else if (c === '-') { x = 0; bands++; }
    else if (c >= '?' && c <= '~') { x++; if (x > w) w = x; }
    i++;
  }
  return { w, h: bands * 6 };
}

function imageSize(b) {
  if (b.length > 24 && b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; // PNG
  if (b.length > 10 && b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) { // JPEG: find SOFn
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const mk = b[i + 1], ln = b.readUInt16BE(i + 2);
      if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      i += 2 + ln;
    }
  }
  if (b.length > 30 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const f = b.toString('latin1', 12, 16);
    if (f === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (f === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (f === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
  }
  return { w: 0, h: 0 };
}

// cells an image occupies, given the outer terminal's cell size and the pane width
function cellsFor(img, cell, maxCols) {
  const spec = (v, px, cellPx, total) => {
    if (!v || v === 'auto') return null;
    if (/px$/.test(v)) return Math.ceil(parseInt(v, 10) / cellPx);
    if (/%$/.test(v)) return Math.max(1, Math.floor(total * parseFloat(v) / 100));
    return parseInt(v, 10) || null;
  };
  let cols = spec(img.wSpec, img.wPx, cell.w, maxCols), rows = spec(img.hSpec, img.hPx, cell.h, 1000);
  const wPx = img.wPx || cell.w * 20, hPx = img.hPx || cell.h * 10;
  if (cols == null && rows == null) { cols = Math.ceil(wPx / cell.w); rows = Math.ceil(hPx / cell.h); }
  else if (cols == null) cols = img.keepAspect !== false ? Math.ceil(rows * cell.h * wPx / hPx / cell.w) : Math.ceil(wPx / cell.w);
  else if (rows == null) rows = img.keepAspect !== false ? Math.ceil(cols * cell.w * hPx / wPx / cell.h) : Math.ceil(hPx / cell.h);
  if (cols > maxCols && img.kind === 'iterm') { rows = Math.max(1, Math.ceil(rows * maxCols / cols)); cols = maxCols; }
  return { cols: Math.max(1, cols), rows: Math.max(1, rows) };
}

module.exports = { ImageScanner, sixelSize, imageSize, cellsFor };
