#!/usr/bin/env node
// Renders real tmuse screens to SVG for the README:  node scripts/screenshot.js
// Drives tmuse in a PTY (Dracula theme via the test config) and converts the emulated
// terminal's cells to SVG rects/text, so the images are exact and scale crisply.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

const COLS = 112, ROWS = 30;
const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT || path.join(ROOT, 'docs');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmuse-shot-')));
const demo = path.join(tmp, 'acme-app');
fs.mkdirSync(path.join(demo, 'src'), { recursive: true });
fs.writeFileSync(path.join(demo, 'src', 'app.ts'), Array.from({ length: 60 }, (_, i) => `// line ${i + 1}`).join('\n'));
fs.writeFileSync(path.join(demo, 'package.json'), '{ "name": "acme-app" }\n');
fs.writeFileSync(path.join(demo, 'README.md'), '# acme-app\n');
fs.writeFileSync(path.join(demo, 'build'), '#!/bin/sh\necho "> tsc -p ."\necho "src/app.ts:42:7 - error TS2345: Argument of type \'string\' is not assignable"\necho "Found 1 error."\nexit 2\n', { mode: 0o755 });
fs.writeFileSync(path.join(demo, 'history'), '#!/bin/sh\nprintf "\\033[33ma1b2c3d\\033[0m Add login page\\n\\033[33m9f8e7d6\\033[0m Fix flaky test\\n\\033[33m5c4b3a2\\033[0m Initial commit\\n"\n', { mode: 0o755 });
const conf = path.join(tmp, 'tmux.conf');
fs.writeFileSync(conf, `set -g prefix C-a
unbind C-b
bind C-a send-prefix
set -g mouse on
set -g base-index 1
setw -g pane-base-index 1
setw -g mode-keys vi
bind | split-window -h
bind - split-window -v
set -g @theme ${process.env.THEME || 'dracula'}
${process.env.EXTRA_CONF || ''}
`);
const ENV = { ...process.env, SHELL: '/bin/bash', BASH_SILENCE_DEPRECATION_WARNING: '1', TMUSE_TMPDIR: path.join(tmp, 's'), TMUSE_HOME: path.join(tmp, 'h'),
  HOME: tmp, PS1: '\\[\\e[1;32m\\]acme-app\\[\\e[0m\\] \\$ ', TERM_PROGRAM: 'shot' };
for (const k of ['TMUSE', 'TMUSE_SESSION', 'TMUSE_PANE']) delete ENV[k];

const s = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
const w = pty.spawn(process.execPath, [path.join(ROOT, 'tmuse.js'), '-f', conf, 'new', '-s', 'demo', '--fresh'], { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: demo, env: ENV });
w.onData(d => s.write(d));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const key = async (k, ms = 500) => { w.write(k); await sleep(ms); };
const mouse = (b, x, y, rel) => w.write(`\x1b[<${b};${x + 1};${y + 1}${rel ? 'm' : 'M'}`);
const ps1 = "PS1='\\[\\e[1;32m\\]acme-app\\[\\e[0m\\] \\$ '; clear\r";

// ---------------------------------------------------------------- xterm cell -> SVG

function pal(n) {
  if (n < 16) return BASE16[n];
  if (n < 232) { n -= 16; const v = [0, 95, 135, 175, 215, 255]; return rgb(v[Math.floor(n / 36)], v[Math.floor(n / 6) % 6], v[n % 6]); }
  const g = 8 + (n - 232) * 10; return rgb(g, g, g);
}
const rgb = (r, g, b) => '#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join('');
const THEME = require('../lib/themes').THEMES[require('../lib/themes').resolve(process.env.THEME || 'dracula') || 'dracula'];
const DEF_FG = THEME.fg, DEF_BG = THEME.bg;
// ANSI colours follow the theme too (as a matching terminal colour scheme would)
const Tm = THEME;
const BASE16 = [Tm.light ? Tm.fg : Tm.mantle, Tm.red, Tm.green, Tm.yellow, Tm.blue, Tm.pink, Tm.cyan, Tm.light ? Tm.overlay : Tm.fg,
  Tm.muted, Tm.red, Tm.green, Tm.yellow, Tm.blue, Tm.pink, Tm.cyan, Tm.light ? Tm.fg : '#ffffff'];
const esc = c => c.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function toSvg(title) {
  const CW = 9, CH = 19, PADX = 16, PADY = 44, b = s.buffer.active, cell = b.getNullCell();
  const Wpx = COLS * CW + PADX * 2, Hpx = ROWS * CH + PADY + 16;
  let bg = '', fg = '';
  for (let y = 0; y < ROWS; y++) {
    const line = b.getLine(b.viewportY + y);
    let runs = [];
    for (let x = 0; x < COLS; x++) {
      line.getCell(x, cell);
      let f = cell.isFgDefault() ? DEF_FG : cell.isFgRGB() ? '#' + cell.getFgColor().toString(16).padStart(6, '0') : pal(cell.getFgColor());
      let k = cell.isBgDefault() ? null : cell.isBgRGB() ? '#' + cell.getBgColor().toString(16).padStart(6, '0') : pal(cell.getBgColor());
      if (cell.isInverse()) { const t = f; f = k || DEF_BG; k = t; }
      if (k) bg += `<rect x="${PADX + x * CW}" y="${PADY + y * CH}" width="${CW + 0.6}" height="${CH + 0.6}" fill="${k}"/>`;
      const ch = cell.getChars();
      if (ch && ch !== ' ' && cell.getWidth() > 0) runs.push({ x, ch, f, bold: cell.isBold(), u: cell.isUnderline(), w: cell.getWidth() });
    }
    // merge contiguous same-style characters into one <text> with fixed advance
    for (let i = 0; i < runs.length;) {
      let j = i, str = '';
      while (j < runs.length && runs[j].f === runs[i].f && runs[j].bold === runs[i].bold && runs[j].u === runs[i].u && runs[j].x === runs[i].x + (j - i) && runs[j].w === 1) { str += runs[j].ch; j++; }
      if (j === i) { str = runs[i].ch; j = i + 1; }
      const r0 = runs[i], wid = r0.w === 2 ? 2 : str.length;
      fg += `<text x="${PADX + r0.x * CW}" y="${PADY + y * CH + 14.5}" fill="${r0.f}"${r0.bold ? ' font-weight="700"' : ''}${r0.u ? ' text-decoration="underline"' : ''} textLength="${wid * CW}" lengthAdjust="spacingAndGlyphs">${esc(str)}</text>`;
      i = j;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Wpx} ${Hpx}" width="${Wpx}" height="${Hpx}" role="img" aria-label="${esc(title)}">
<title>${esc(title)}</title>
<rect width="${Wpx}" height="${Hpx}" rx="12" fill="${DEF_BG}"/>
<rect width="${Wpx}" height="30" rx="12" fill="${THEME.mantle}"/><rect y="18" width="${Wpx}" height="12" fill="${THEME.mantle}"/>
<circle cx="20" cy="15" r="6" fill="#ff5555"/><circle cx="40" cy="15" r="6" fill="#f1fa8c"/><circle cx="60" cy="15" r="6" fill="#50fa7b"/>
<text x="${Wpx / 2}" y="20" fill="${THEME.muted}" font-family="-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="13" text-anchor="middle">${esc(title)}</text>
${bg}
<g font-family="SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono','Liberation Mono',monospace" font-size="15" xml:space="preserve">${fg}</g>
</svg>`;
}

(async () => {
  await sleep(2500);
  await key(ps1, 600);
  await key('ls\r', 500);
  await key('./build\r', 700);
  await key('echo docs: https://github.com/SadilKhan/Tmuse\r', 600);
  await key('\x01|', 1200);
  await key(ps1, 500);
  await key('./history\r', 700);
  await key('\x01-', 1200);
  await key(ps1, 500);
  await key('sleep 30\r', 3200);
  // hover a link and open the pane menu on the left pane
  const lines = () => { const b = s.buffer.active; const l = []; for (let i = 0; i < ROWS; i++) l.push(b.getLine(b.viewportY + i).translateToString(true)); return l; };
  const at = t => { const l = lines(); for (let y = 0; y < l.length; y++) { const x = l[y].indexOf(t); if (x >= 0) return { x, y }; } return null; };
  const u = at('https://github.com');
  if (u) { mouse(35, u.x + 6, u.y); await sleep(400); }
  fs.writeFileSync(path.join(OUT, 'screenshot.svg'), toSvg('tmuse — splits, exit-status badges, clickable links'));
  const e = at('src/app.ts:42');
  if (e) { mouse(2, e.x + 4, e.y); mouse(2, e.x + 4, e.y, true); await sleep(700); }
  fs.writeFileSync(path.join(OUT, 'screenshot-menu.svg'), toSvg('tmuse — right-click menu'));
  await key('\x1b', 300);
  await key('\x01/', 600);
  await key('lay', 600);
  fs.writeFileSync(path.join(OUT, 'screenshot-palette.svg'), toSvg('tmuse — command palette (prefix /)'));
  await key('\x1b', 300);
  await key('\x01Q', 300); await key('y', 600);
  console.log('wrote docs/screenshot*.svg');
  process.exit(0);
})();
