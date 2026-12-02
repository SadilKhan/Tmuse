#!/usr/bin/env node
'use strict';
// weave — a mouse-first terminal multiplexer (tabs + split panes) in one file.

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');

// node-pty's prebuilt spawn-helper sometimes installs without +x (blocked install scripts).
try {
  const root = path.dirname(require.resolve('node-pty/package.json'));
  for (const d of [path.join(root, 'prebuilds', `${process.platform}-${process.arch}`), path.join(root, 'build', 'Release')]) {
    const h = path.join(d, 'spawn-helper');
    if (fs.existsSync(h) && !(fs.statSync(h).mode & 0o111)) fs.chmodSync(h, 0o755);
  }
} catch {}

const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

// ---------------------------------------------------------------- args
const USAGE = `weave — mouse-first terminal multiplexer

usage: weave [--prefix C-x] [command [args...]]

  --prefix C-a   use Ctrl-A as the prefix key (default C-b)
  command        run this in the first pane instead of $SHELL

Inside weave press the prefix then ? (or click "? Help") for all keys and mouse gestures.`;

let prefixKey = '\x02';
let initialCmd = null;
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
    else if (a === '--prefix') {
      const m = /^C-(.)$/i.exec(argv[++i] || '');
      if (!m) { console.error('weave: --prefix expects C-<key>, e.g. C-a'); process.exit(2); }
      prefixKey = String.fromCharCode(m[1].toLowerCase().charCodeAt(0) & 31);
    } else if (a === '--') { initialCmd = argv.slice(i + 1); break; }
    else { initialCmd = argv.slice(i); break; }
  }
  if (initialCmd && !initialCmd.length) initialCmd = null;
}
const prefixName = '^' + String.fromCharCode(prefixKey.charCodeAt(0) + 64);

if (!process.stdin.isTTY || !process.stdout.isTTY) {
  console.error('weave: must be run in a terminal');
  process.exit(1);
}
if (process.env.WEAVE) {
  console.error('weave: already inside weave (unset WEAVE to nest anyway)');
  process.exit(1);
}

// ---------------------------------------------------------------- theme (SGR param strings)
const S = (fg, bg, x = '') => `0;38;5;${fg};48;5;${bg}${x}`;
const TH = {
  tabbar: S(250, 235), logo: S(231, 61, ';1'),
  tabIdle: S(248, 236), tabHover: S(253, 239), tabActive: S(231, 31, ';1'), tabActivity: S(214, 236),
  head: S(246, 237), headFocus: S(231, 24, ';1'), headDrop: S(16, 214, ';1'), headDrag: S(240, 236),
  btnHover: S(231, 31, ';1'), btnDanger: S(231, 160, ';1'),
  divider: '0;38;5;240', dividerHot: '0;38;5;39;1',
  status: S(250, 235), statusBtn: S(252, 238), prefixOn: S(231, 166, ';1'), flash: S(229, 235, ';1'), hint: S(245, 235),
  menu: S(252, 237), menuBorder: S(243, 237), menuKey: S(244, 237), menuSel: S(231, 31, ';1'), menuSelKey: S(195, 31),
  menuDis: S(241, 237), menuDanger: S(210, 237), menuTitle: S(231, 237, ';1'),
  sel: '0;38;5;16;48;5;117',
  sbTrack: S(238, 235), sbThumb: S(250, 240),
};

// ---------------------------------------------------------------- state
const out = process.stdout;
let W = 0, H = 0, chars = [], styles = [], prevChars = null, prevStyles = null;
let hits = [];                  // clickable regions built each render
let lastLayout = { rects: new Map(), divs: [] };
let tabs = [], activeTab = 0, tabSeq = 0;
let overlay = null;             // {type:'menu'|'help', ...}
let prompt = null;              // {label, value, done}
let prefixActive = false;
let hover = { x: -1, y: -1 };
let drag = null;
let lastClick = { t: 0, x: -1, y: -1, btn: -1, n: 0 };
let flashMsg = null, flashTimer = null;
let renderTimer = null;
let pasting = null;             // bracketed paste accumulator across stdin chunks
let quitting = false;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const cur = () => tabs[activeTab];
function schedule() { if (!renderTimer && !quitting) renderTimer = setTimeout(render, 8); }
function flash(text) {
  flashMsg = text; clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashMsg = null; schedule(); }, 2200);
  schedule();
}

// ---------------------------------------------------------------- panes
let paneSeq = 0;
class Pane {
  constructor(cols, rows, { cwd, cmd } = {}) {
    this.id = ++paneSeq;
    this.cursorVisible = true; this.sgrMouse = false; this.cursorStyle = 0;
    this.scrollTop = null; this.sel = null; this.title = ''; this.closed = false;
    this._proc = ''; this._procAt = 0;
    cols = Math.max(2, cols); rows = Math.max(1, rows);
    this.term = new Terminal({ cols, rows, scrollback: 10000, allowProposedApi: true });
    const p = this.term.parser;
    p.registerCsiHandler({ prefix: '?', final: 'h' }, ps => { this._modes(ps, true); return false; });
    p.registerCsiHandler({ prefix: '?', final: 'l' }, ps => { this._modes(ps, false); return false; });
    p.registerCsiHandler({ intermediates: ' ', final: 'q' }, ps => { this.cursorStyle = ps[0] || 0; return false; });
    p.registerOscHandler(52, d => { out.write('\x1b]52;' + d + '\x07'); return true; }); // clipboard passthrough
    this.term.onTitleChange(t => { this.title = t; schedule(); });
    this.term.onBell(() => out.write('\x07'));

    const file = cmd ? cmd[0] : (process.env.SHELL || '/bin/zsh');
    const args = cmd ? cmd.slice(1) : ['-l'];
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', WEAVE: '1', WEAVE_PANE: String(this.id) };
    this.pty = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: cwd || process.cwd(), env });
    this.pty.onData(d => {
      this.term.write(d, schedule);
      if (this.tab && this.tab !== cur()) { this.tab.activity = true; }
    });
    this.pty.onExit(() => { if (!this.closed) { removePane(this); schedule(); } });
  }
  _modes(ps, on) {
    for (const v of ps) {
      if (v === 25) this.cursorVisible = on;
      else if (v === 1006) this.sgrMouse = on;
    }
  }
  resize(cols, rows) {
    cols = Math.max(2, cols); rows = Math.max(1, rows);
    if (cols === this.term.cols && rows === this.term.rows) return;
    this.term.resize(cols, rows);
    try { this.pty.resize(cols, rows); } catch {}
  }
  get proc() {
    const now = Date.now();
    if (now - this._procAt > 400) {
      this._procAt = now;
      try { this._proc = this.pty.process || ''; } catch { this._proc = ''; }
      this._proc = path.basename(this._proc.replace(/^-/, ''));
    }
    return this._proc || 'shell';
  }
  get buf() { return this.term.buffer.active; }
  get top() { const b = this.buf; return this.scrollTop == null ? b.baseY : Math.min(this.scrollTop, b.baseY); }
  get mouseMode() { return this.term.modes.mouseTrackingMode; }
  dispose() {
    this.closed = true;
    try { this.pty.kill(); } catch {}
    try { this.term.dispose(); } catch {}
  }
}

function paneCwd(p) {
  try {
    if (process.platform === 'linux') return fs.readlinkSync(`/proc/${p.pty.pid}/cwd`);
    const s = execFileSync('lsof', ['-a', '-p', String(p.pty.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^n(.+)$/m.exec(s);
    if (m && fs.existsSync(m[1])) return m[1];
  } catch {}
  return process.cwd();
}

// ---------------------------------------------------------------- layout tree
// node: {type:'leaf', pane, parent} | {type:'split', dir:'v'|'h', ratio, a, b, parent}
// 'v' = side by side (vertical divider), 'h' = stacked (lower pane's header is the divider)
function leaves(n, acc = []) {
  if (!n) return acc;
  if (n.type === 'leaf') acc.push(n.pane); else { leaves(n.a, acc); leaves(n.b, acc); }
  return acc;
}
function replaceNode(oldN, newN) {
  const par = oldN.parent; newN.parent = par;
  if (par.a === oldN) par.a = newN; else par.b = newN;
}
function detachLeaf(p) {
  const tab = p.tab, leaf = p.leaf, par = leaf.parent;
  if (!par) { tab.root = null; }
  else {
    const sib = par.a === leaf ? par.b : par.a, gp = par.parent;
    sib.parent = gp;
    if (!gp) tab.root = sib; else if (gp.a === par) gp.a = sib; else gp.b = sib;
  }
  leaf.parent = null;
  if (tab.zoom === p) tab.zoom = null;
  tab.mru = tab.mru.filter(x => x !== p);
  if (tab.focus === p) tab.focus = tab.mru[0] || (tab.root ? leaves(tab.root)[0] : null);
}

function layoutTab(tab, x, y, w, h) {
  const rects = new Map(), divs = [];
  if (!tab || !tab.root) return { rects, divs };
  if (tab.zoom) { rects.set(tab.zoom, { x, y, w, h }); return { rects, divs }; }
  (function rec(n, x, y, w, h) {
    if (n.type === 'leaf') { rects.set(n.pane, { x, y, w, h }); return; }
    if (n.dir === 'v') {
      const avail = w - 1, a = clamp(Math.round(avail * n.ratio), 1, Math.max(1, avail - 1));
      rec(n.a, x, y, a, h);
      divs.push({ node: n, dir: 'v', pos: x + a, x, y, w, h });
      rec(n.b, x + a + 1, y, avail - a, h);
    } else {
      const a = clamp(Math.round(h * n.ratio), 1, Math.max(1, h - 1));
      rec(n.a, x, y, w, a);
      divs.push({ node: n, dir: 'h', pos: y + a, x, y, w, h });
      rec(n.b, x, y + a, w, h - a);
    }
  })(tab.root, x, y, w, h);
  return { rects, divs };
}

// ---------------------------------------------------------------- tab / pane operations
function newTab(cmd) {
  const base = cur() && cur().focus ? paneCwd(cur().focus) : process.cwd();
  const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: null, mru: [], activity: false };
  const p = new Pane(W || 80, (H || 24) - 3, { cwd: base, cmd });
  attachNewRoot(tab, p);
  tabs.splice(tabs.length ? activeTab + 1 : 0, 0, tab);
  activeTab = tabs.indexOf(tab);
  schedule();
  return tab;
}
function attachNewRoot(tab, p) {
  const leaf = { type: 'leaf', pane: p, parent: null };
  p.leaf = leaf; p.tab = tab; tab.root = leaf; tab.focus = p; tab.mru = [p];
}
function switchTab(t) {
  const i = tabs.indexOf(t); if (i < 0) return;
  if (i !== activeTab) { const old = cur(); if (old && old.focus) sendFocus(old.focus, false); activeTab = i; if (t.focus) sendFocus(t.focus, true); }
  t.activity = false; schedule();
}
function cycleTab(d) { if (tabs.length) switchTab(tabs[(activeTab + d + tabs.length) % tabs.length]); }
function closeTab(t, confirm = true) {
  const ps = leaves(t.root);
  if (confirm && ps.length > 1) {
    return openConfirm(`Close tab "${tabName(t)}" and its ${ps.length} panes?`, 'Close tab', () => closeTab(t, false));
  }
  for (const p of ps) { p.closed = true; p.dispose(); }
  const i = tabs.indexOf(t);
  tabs.splice(i, 1);
  if (!tabs.length) return quit();
  if (activeTab >= tabs.length || i < activeTab) activeTab = Math.max(0, activeTab - (i < activeTab ? 1 : 0));
  activeTab = clamp(activeTab, 0, tabs.length - 1);
  schedule();
}
function moveTab(t, d) {
  const i = tabs.indexOf(t), j = clamp(i + d, 0, tabs.length - 1);
  if (i === j) return;
  const active = cur();
  tabs.splice(i, 1); tabs.splice(j, 0, t); activeTab = tabs.indexOf(active);
  schedule();
}
function tabName(t) { return t.name || (t.focus ? t.focus.proc : '…'); }

function focusPane(p) {
  const tab = p.tab;
  if (tab.focus !== p) {
    if (tab.focus) sendFocus(tab.focus, false);
    sendFocus(p, true);
  }
  tab.focus = p;
  tab.mru = [p, ...tab.mru.filter(x => x !== p)];
  if (tab.zoom && tab.zoom !== p) tab.zoom = null;
  schedule();
}
function sendFocus(p, on) { if (p && !p.closed && p.term.modes.sendFocusMode) p.pty.write(on ? '\x1b[I' : '\x1b[O'); }

function splitPane(p, dir) {
  if (!p) return;
  const r = lastLayout.rects.get(p);
  if (r && ((dir === 'v' && r.w < 9) || (dir === 'h' && r.h < 5))) return flash('Pane is too small to split');
  const tab = p.tab;
  tab.zoom = null;
  const cols = r ? (dir === 'v' ? Math.floor((r.w - 1) / 2) : r.w) : 40;
  const rows = r ? (dir === 'h' ? Math.floor(r.h / 2) - 1 : r.h - 1) : 12;
  const np = new Pane(cols, rows, { cwd: paneCwd(p) });
  np.tab = tab;
  const old = p.leaf;
  const split = { type: 'split', dir, ratio: 0.5, a: null, b: null, parent: null };
  const nl = { type: 'leaf', pane: np, parent: split };
  np.leaf = nl;
  if (!old.parent) { tab.root = split; } else replaceNode(old, split);
  old.parent = split; split.a = old; split.b = nl;
  focusPane(np);
}
function closePane(p) {
  if (!p) return;
  p.closed = true;
  removePane(p);
  p.dispose();
  schedule();
}
function removePane(p) {
  const tab = p.tab;
  if (!tabs.includes(tab)) return;
  for (const q of leaves(tab.root)) if (q.sel && q === p) q.sel = null;
  if (drag && drag.pane === p) drag = null;
  detachLeaf(p);
  p.closed = true;
  if (!tab.root) {
    const i = tabs.indexOf(tab);
    tabs.splice(i, 1);
    if (!tabs.length) return quit();
    if (i < activeTab || activeTab >= tabs.length) activeTab = Math.max(0, activeTab - 1);
  }
  try { p.term.dispose(); } catch {}
}
function toggleZoom(p) {
  if (!p) return;
  const tab = p.tab;
  if (leaves(tab.root).length < 2 && !tab.zoom) return flash('Only one pane — nothing to zoom');
  tab.zoom = tab.zoom === p ? null : p;
  focusPane(p);
  if (tab.zoom) tab.zoom = p;
  schedule();
}
function swapPanes(p, q) {
  if (!p || !q || p === q || p.tab !== q.tab) return;
  const lp = p.leaf, lq = q.leaf;
  lp.pane = q; lq.pane = p; p.leaf = lq; q.leaf = lp;
  schedule();
}
function swapNext(p, d = 1) {
  const ps = leaves(p.tab.root); if (ps.length < 2) return;
  const q = ps[(ps.indexOf(p) + d + ps.length) % ps.length];
  swapPanes(p, q); focusPane(p);
}
function breakPane(p) {
  if (!p) return;
  if (leaves(p.tab.root).length < 2) return flash('Pane is already alone in its tab');
  detachLeaf(p);
  const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: null, mru: [], activity: false };
  attachNewRoot(tab, p);
  tabs.splice(activeTab + 1, 0, tab);
  activeTab = tabs.indexOf(tab);
  schedule();
}
function focusNext(d = 1) {
  const t = cur(), ps = leaves(t.root);
  if (ps.length > 1) focusPane(ps[(ps.indexOf(t.focus) + d + ps.length) % ps.length]);
}
function focusDir(dir) {
  const t = cur(), r = lastLayout.rects.get(t.focus); if (!r) return;
  const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
  let best = null, bd = Infinity;
  for (const [p, q] of lastLayout.rects) {
    if (p === t.focus) continue;
    const qx = q.x + q.w / 2, qy = q.y + q.h / 2;
    let ok = false, d = 0;
    if (dir === 'L') { ok = q.x + q.w <= r.x; d = (r.x - q.x - q.w) * 100 + Math.abs(qy - cy); }
    if (dir === 'R') { ok = q.x >= r.x + r.w; d = (q.x - r.x - r.w) * 100 + Math.abs(qy - cy); }
    if (dir === 'U') { ok = q.y + q.h <= r.y; d = (r.y - q.y - q.h) * 100 + Math.abs(qx - cx); }
    if (dir === 'D') { ok = q.y >= r.y + r.h; d = (q.y - r.y - r.h) * 100 + Math.abs(qx - cx); }
    if (ok && d < bd) { bd = d; best = p; }
  }
  if (best) focusPane(best);
}

// ---------------------------------------------------------------- clipboard
function copyText(text) {
  if (!text) return;
  if (process.platform === 'darwin') {
    try { const c = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] }); c.on('error', () => {}); c.stdin.end(text); } catch {}
  }
  out.write('\x1b]52;c;' + Buffer.from(text).toString('base64') + '\x07');
  const n = text.length;
  flash(`Copied ${n} char${n === 1 ? '' : 's'}`);
}
function readClipboard() {
  try { if (process.platform === 'darwin') return execFileSync('pbpaste', { encoding: 'utf8', timeout: 1500 }); } catch {}
  try { return execFileSync('xclip', ['-o', '-selection', 'clipboard'], { encoding: 'utf8', timeout: 1500 }); } catch {}
  return '';
}
function pasteInto(p, text) {
  if (!p || p.closed) return;
  if (text == null) text = readClipboard();
  if (!text) return;
  p.scrollTop = null;
  p.pty.write(p.term.modes.bracketedPasteMode ? '\x1b[200~' + text + '\x1b[201~' : text.replace(/\r?\n/g, '\r'));
}

// ---------------------------------------------------------------- selection
function ordered(sel) {
  const { a, b } = sel;
  return (a.line < b.line || (a.line === b.line && a.x <= b.x)) ? [a, b] : [b, a];
}
function inSel(p, col, line) {
  if (!p.sel) return false;
  const [s, e] = ordered(p.sel);
  if (line < s.line || line > e.line) return false;
  if (line === s.line && col < s.x) return false;
  if (line === e.line && col > e.x) return false;
  return true;
}
function selText(p) {
  if (!p.sel) return '';
  const [s, e] = ordered(p.sel), buf = p.buf;
  let t = '';
  for (let l = s.line; l <= e.line; l++) {
    const line = buf.getLine(l); if (!line) continue;
    const next = buf.getLine(l + 1);
    const wrapped = l < e.line && next && next.isWrapped;
    const from = l === s.line ? s.x : 0, to = l === e.line ? e.x + 1 : p.term.cols;
    t += line.translateToString(!wrapped, from, to);
    if (l < e.line && !wrapped) t += '\n';
  }
  return t;
}
const isWordCh = ch => !!ch && !/[\s()[\]{}'"`,;<>|]/.test(ch);
function wordAt(p, pos) {
  const line = p.buf.getLine(pos.line); if (!line) return [pos, pos];
  const cell = p.buf.getNullCell();
  const ch = x => { const c = line.getCell(x, cell); return c ? c.getChars() : ''; };
  if (!isWordCh(ch(pos.x))) return [pos, pos];
  let s = pos.x, e = pos.x;
  while (s > 0 && isWordCh(ch(s - 1))) s--;
  while (e < p.term.cols - 1 && (isWordCh(ch(e + 1)) || ch(e + 1) === '' && isWordCh(ch(e)))) e++;
  return [{ x: s, line: pos.line }, { x: e, line: pos.line }];
}
function cellPos(p, r, x, y) {
  const rows = Math.max(1, r.h - 1);
  return { x: clamp(x - r.x, 0, r.w - 1), line: p.top + clamp(y - r.y - 1, 0, rows - 1) };
}
function clearSelections() { for (const t of tabs) for (const p of leaves(t.root)) p.sel = null; }
function scrollBy(p, d) {
  const b = p.buf;
  if (b.baseY === 0) { p.scrollTop = null; return; }
  const top = clamp((p.scrollTop == null ? b.baseY : p.scrollTop) + d, 0, b.baseY);
  p.scrollTop = top >= b.baseY ? null : top;
  schedule();
}

// ---------------------------------------------------------------- frame buffer
function allocFrame() {
  const w = out.columns || 80, h = out.rows || 24;
  if (w !== W || h !== H || chars.length !== w * h) { W = w; H = h; prevChars = null; }
  chars = new Array(W * H).fill(' ');
  styles = new Array(W * H).fill('0');
}
function put(x, y, ch, st) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = y * W + x;
  if (chars[i] === '' && x > 0) chars[i - 1] = ' ';
  else if (x + 1 < W && chars[i + 1] === '') chars[i + 1] = ' ';
  chars[i] = ch; styles[i] = st;
}
function putWide(x, y, ch, st) {
  if (x + 1 >= W) return put(x, y, ' ', st);
  put(x, y, ' ', st); put(x + 1, y, ' ', st);
  const i = y * W + x; chars[i] = ch; chars[i + 1] = ''; styles[i + 1] = st;
}
function text(x, y, s, st, maxX = W) {
  for (const ch of s) { if (x >= maxX) break; put(x++, y, ch, st); }
  return x;
}
function fill(x, y, w, st, ch = ' ') { for (let i = 0; i < w; i++) put(x + i, y, ch, st); }
const len = s => [...s].length;
function trunc(s, n) { const a = [...s]; return a.length <= n ? s : (n <= 1 ? a.slice(0, n).join('') : a.slice(0, n - 1).join('') + '…'); }
const inRect = (x, y, rx, ry, rw, rh = 1) => x >= rx && x < rx + rw && y >= ry && y < ry + rh;
const hovered = (x, y, w) => !drag && inRect(hover.x, hover.y, x, y, w);

function cellStyle(c) {
  let s = '0';
  if (c.isBold()) s += ';1'; if (c.isDim()) s += ';2'; if (c.isItalic()) s += ';3';
  if (c.isUnderline()) s += ';4'; if (c.isBlink()) s += ';5'; if (c.isInverse()) s += ';7';
  if (c.isInvisible()) s += ';8'; if (c.isStrikethrough()) s += ';9';
  if (c.isFgRGB()) { const v = c.getFgColor(); s += `;38;2;${v >> 16 & 255};${v >> 8 & 255};${v & 255}`; }
  else if (c.isFgPalette()) { const v = c.getFgColor(); s += v < 8 ? `;${30 + v}` : v < 16 ? `;${82 + v}` : `;38;5;${v}`; }
  if (c.isBgRGB()) { const v = c.getBgColor(); s += `;48;2;${v >> 16 & 255};${v >> 8 & 255};${v & 255}`; }
  else if (c.isBgPalette()) { const v = c.getBgColor(); s += v < 8 ? `;${40 + v}` : v < 16 ? `;${92 + v}` : `;48;5;${v}`; }
  return s;
}

// ---------------------------------------------------------------- render
function render() {
  renderTimer = null;
  if (quitting) return;
  allocFrame();
  hits = [];
  const tab = cur();
  drawTabBar();
  lastLayout = layoutTab(tab, 0, 1, W, H - 2);
  for (const [p, r] of lastLayout.rects) { p.resize(r.w, r.h - 1); drawPane(p, r, p === tab.focus); }
  for (const d of lastLayout.divs) {
    if (d.dir !== 'v') continue;
    const hot = drag && drag.div && drag.div.node === d.node && drag.mode === 'div';
    const hov = !drag && hover.x === d.pos && hover.y >= d.y && hover.y < d.y + d.h;
    for (let y = d.y; y < d.y + d.h; y++) put(d.pos, y, hot || hov ? '┃' : '│', hot || hov ? TH.dividerHot : TH.divider);
  }
  drawStatus();
  if (overlay) drawOverlay();
  flush();
}

function drawTabBar() {
  fill(0, 0, W, TH.tabbar);
  let x = text(0, 0, ' ⧉ weave ', TH.logo) + 1;
  tabs.forEach((t, i) => {
    const active = i === activeTab;
    const label = ` ${i + 1}:${trunc(tabName(t), 18)}${t.zoom ? ' ⤢' : ''}${!active && t.activity ? ' •' : ''} `;
    const w = len(label) + 2;
    const hov = hovered(x, 0, w);
    const st = active ? TH.tabActive : hov ? TH.tabHover : (t.activity ? TH.tabActivity : TH.tabIdle);
    const x0 = x;
    x = text(x, 0, label, st);
    const cx = x;
    const chov = hovered(cx, 0, 2);
    x = text(x, 0, '✕ ', chov ? TH.btnDanger : st);
    hits.push({ x: x0, y: 0, w: cx - x0, kind: 'tab', tab: t, hint: 'Click: switch · drag: reorder · double-click: rename · middle: close · right: menu' });
    hits.push({ x: cx, y: 0, w: 2, kind: 'btn', act: () => closeTab(t), hint: 'Close tab' });
    x += 1;
  });
  const ph = hovered(x, 0, 3);
  text(x, 0, ' + ', ph ? TH.btnHover : TH.tabIdle);
  hits.push({ x, y: 0, w: 3, kind: 'btn', act: () => newTab(), hint: 'New tab' });
}

function paneButtons(p) {
  const tab = p.tab;
  const b = [];
  if (p.scrollTop != null) b.push({ g: '⤓', act: () => { p.scrollTop = null; schedule(); }, hint: 'Jump to bottom' });
  b.push({ g: tab.zoom === p ? '⤡' : '⤢', act: () => toggleZoom(p), hint: tab.zoom === p ? 'Unzoom pane' : 'Zoom pane (double-click header)' });
  b.push({ g: '│', act: () => splitPane(p, 'v'), hint: 'Split right' });
  b.push({ g: '─', act: () => splitPane(p, 'h'), hint: 'Split down' });
  b.push({ g: '✕', act: () => closePane(p), hint: 'Close pane', danger: true });
  return b;
}

function drawPane(p, r, focused) {
  const tab = p.tab;
  // ----- header
  const moving = drag && drag.mode === 'move';
  const dropTarget = moving && drag.pane !== p && inRect(hover.x, hover.y, r.x, r.y, r.w, r.h);
  const hs = dropTarget ? TH.headDrop : (moving && drag.pane === p) ? TH.headDrag : focused ? TH.headFocus : TH.head;
  fill(r.x, r.y, r.w, hs);
  const idx = leaves(tab.root).indexOf(p) + 1;
  let label = dropTarget ? ' ⇄ drop to swap ' : ` ${idx} ${p.proc}${p.title && p.title !== p.proc ? ' · ' + p.title : ''} `;
  const btns = paneButtons(p);
  const bw = btns.length * 3;
  let right = '';
  if (p.scrollTop != null) right = `↑${p.buf.baseY - p.top} `;
  const showBtns = r.w >= bw + 6;
  const room = r.w - (showBtns ? bw : 0) - len(right);
  text(r.x, r.y, trunc(label, Math.max(0, room)), hs);
  if (right && room > 4) text(r.x + r.w - (showBtns ? bw : 0) - len(right), r.y, right, hs);
  if (showBtns) {
    let bx = r.x + r.w - bw;
    for (const b of btns) {
      const hov = hovered(bx, r.y, 3);
      text(bx, r.y, ` ${b.g} `, hov ? (b.danger ? TH.btnDanger : TH.btnHover) : hs);
      hits.push({ x: bx, y: r.y, w: 3, kind: 'btn', act: b.act, hint: b.hint });
      bx += 3;
    }
  }
  // ----- content
  const rows = r.h - 1;
  if (rows <= 0) return;
  const buf = p.buf, top = p.top, cell = buf.getNullCell();
  const hasSel = !!p.sel;
  for (let row = 0; row < rows; row++) {
    const line = buf.getLine(top + row);
    const y = r.y + 1 + row;
    if (!line) continue;
    for (let col = 0; col < r.w; col++) {
      if (!line.getCell(col, cell)) break;
      const w = cell.getWidth();
      if (w === 0) continue;
      let st = cellStyle(cell);
      if (hasSel && inSel(p, col, top + row)) st = TH.sel;
      const ch = cell.getChars() || ' ';
      if (w === 2) { if (col + 1 < r.w) putWide(r.x + col, y, ch, st); else put(r.x + col, y, ' ', st); }
      else put(r.x + col, y, ch, st);
    }
  }
  // ----- scrollbar while scrolled back
  if (p.scrollTop != null && rows >= 3) {
    const total = buf.baseY + rows;
    const th = clamp(Math.round(rows * rows / total), 1, rows);
    const ty = Math.round((top / Math.max(1, buf.baseY)) * (rows - th));
    const sx = r.x + r.w - 1;
    for (let i = 0; i < rows; i++) put(sx, r.y + 1 + i, i >= ty && i < ty + th ? '█' : '│', i >= ty && i < ty + th ? TH.sbThumb : TH.sbTrack);
  }
}

function statusButtons() {
  const f = () => cur() && cur().focus;
  return [
    ['+ Tab', () => newTab(), 'New tab'],
    ['│ Split', () => splitPane(f(), 'v'), 'Split focused pane right'],
    ['─ Split', () => splitPane(f(), 'h'), 'Split focused pane down'],
    ['⤢ Zoom', () => toggleZoom(f()), 'Zoom / unzoom focused pane'],
    ['✕ Close', () => closePane(f()), 'Close focused pane'],
    ['? Help', () => openHelp(), 'Show keys and mouse gestures'],
    ['⏻ Quit', () => confirmQuit(), 'Quit weave'],
  ];
}

function drawStatus() {
  const y = H - 1;
  fill(0, y, W, TH.status);
  if (prompt) {
    const x = text(0, y, ' ' + prompt.label, TH.prefixOn);
    text(x + 1, y, prompt.value, TH.status);
    prompt.cursorX = x + 1 + len(prompt.value);
    text(W - 26, y, ' Enter ✓  Esc ✕ ', TH.hint);
    return;
  }
  let x = 0;
  if (prefixActive) x = text(0, y, ` ${prefixName} `, TH.prefixOn) + 1; else x = 1;
  for (const [label, act, hint] of statusButtons()) {
    const s = ` ${label} `, w = len(s);
    if (x + w > W - 8) break;
    text(x, y, s, hovered(x, y, w) ? TH.btnHover : TH.statusBtn);
    hits.push({ x, y, w, kind: 'btn', act, hint });
    x += w + 1;
  }
  const clock = ' ' + new Date().toTimeString().slice(0, 5) + ' ';
  let msg = '', st = TH.hint;
  if (flashMsg) { msg = flashMsg; st = TH.flash; }
  else if (prefixActive) msg = 'waiting for command…  (? for help)';
  else { const h = hitAt(hover.x, hover.y); if (h && h.hint) msg = h.hint; }
  const avail = W - x - len(clock) - 1;
  if (msg && avail > 3) { msg = trunc(msg, avail); text(W - len(clock) - len(msg) - 1, y, msg, st); }
  text(W - len(clock), y, clock, TH.status);
}

// ---------------------------------------------------------------- overlays
function openMenu(items, x, y, title) {
  overlay = { type: 'menu', items, x, y, title, sel: -1 };
  schedule();
}
function openConfirm(question, yesLabel, yes) {
  openMenu([{ label: yesLabel, act: yes, danger: true, key: 'y' }, { label: 'Cancel', act: () => {}, key: 'n' }], null, null, question);
  overlay.sel = 0;
}
function confirmQuit() {
  const n = tabs.reduce((a, t) => a + leaves(t.root).length, 0);
  openConfirm(`Quit weave? ${n} pane${n === 1 ? '' : 's'} will be closed.`, 'Quit', quit);
}
function openHelp() { overlay = { type: 'help' }; schedule(); }
function closeOverlay() { overlay = null; schedule(); }

function paneMenu(p, x, y) {
  const z = p.tab.zoom === p, multi = leaves(p.tab.root).length > 1;
  openMenu([
    { label: 'Copy', key: 'drag', disabled: !p.sel, act: () => copyText(selText(p)) },
    { label: 'Paste', key: 'middle', act: () => pasteInto(p) },
    { label: 'Select all', act: () => { const b = p.buf; p.sel = { a: { x: 0, line: 0 }, b: { x: p.term.cols - 1, line: b.length - 1 } }; copyText(selText(p)); } },
    { sep: true },
    { label: 'Split right', key: `${prefixName} %`, act: () => splitPane(p, 'v') },
    { label: 'Split down', key: `${prefixName} "`, act: () => splitPane(p, 'h') },
    { label: z ? 'Unzoom' : 'Zoom', key: `${prefixName} z`, disabled: !multi && !z, act: () => toggleZoom(p) },
    { label: 'Swap with next', key: `${prefixName} }`, disabled: !multi, act: () => swapNext(p, 1) },
    { label: 'Move to new tab', key: `${prefixName} !`, disabled: !multi, act: () => breakPane(p) },
    { sep: true },
    { label: 'Clear scrollback', act: () => { p.term.clear(); p.scrollTop = null; } },
    { label: 'Close pane', key: `${prefixName} x`, danger: true, act: () => closePane(p) },
  ], x, y);
}
function tabMenu(t, x, y) {
  openMenu([
    { label: 'Rename…', key: `${prefixName} ,`, act: () => startRename(t) },
    { label: 'New tab', key: `${prefixName} c`, act: () => newTab() },
    { sep: true },
    { label: 'Move left', disabled: tabs.indexOf(t) === 0, act: () => moveTab(t, -1) },
    { label: 'Move right', disabled: tabs.indexOf(t) === tabs.length - 1, act: () => moveTab(t, 1) },
    { sep: true },
    { label: 'Close tab', key: `${prefixName} &`, danger: true, act: () => closeTab(t) },
  ], x, y);
}

function drawBox(x, y, w, h, st) {
  put(x, y, '╭', st); fill(x + 1, y, w - 2, st, '─'); put(x + w - 1, y, '╮', st);
  for (let i = 1; i < h - 1; i++) { put(x, y + i, '│', st); fill(x + 1, y + i, w - 2, TH.menu); put(x + w - 1, y + i, '│', st); }
  put(x, y + h - 1, '╰', st); fill(x + 1, y + h - 1, w - 2, st, '─'); put(x + w - 1, y + h - 1, '╯', st);
}

function drawOverlay() {
  if (overlay.type === 'help') return drawHelp();
  const m = overlay;
  const lw = Math.max(...m.items.map(i => i.sep ? 0 : len(i.label)), 6);
  const kw = Math.max(0, ...m.items.map(i => i.key ? len(i.key) : 0));
  let w = lw + (kw ? kw + 3 : 0) + 4;
  if (m.title) w = Math.max(w, len(m.title) + 4);
  w = Math.min(w, W);
  const h = m.items.length + 2 + (m.title ? 2 : 0);
  let x = m.x == null ? Math.floor((W - w) / 2) : m.x + 1;
  let y = m.y == null ? Math.floor((H - h) / 2) : m.y;
  x = clamp(x, 0, Math.max(0, W - w)); y = clamp(y, 0, Math.max(0, H - h));
  drawBox(x, y, w, h, TH.menuBorder);
  hits.push({ x, y, w, h, kind: 'menubox', overlay: true }); // before items: hitAt searches newest first
  let iy = y + 1;
  if (m.title) { text(x + 2, iy, trunc(m.title, w - 4), TH.menuTitle); iy += 2; put(x, iy - 1, '├', TH.menuBorder); fill(x + 1, iy - 1, w - 2, TH.menuBorder, '─'); put(x + w - 1, iy - 1, '┤', TH.menuBorder); }
  m.items.forEach((it, i) => {
    const yy = iy + i;
    if (it.sep) { put(x, yy, '├', TH.menuBorder); fill(x + 1, yy, w - 2, TH.menuBorder, '─'); put(x + w - 1, yy, '┤', TH.menuBorder); return; }
    const sel = i === m.sel && !it.disabled;
    const st = it.disabled ? TH.menuDis : sel ? (it.danger ? TH.btnDanger : TH.menuSel) : it.danger ? TH.menuDanger : TH.menu;
    fill(x + 1, yy, w - 2, st);
    text(x + 2, yy, trunc(it.label, w - 4), st);
    if (it.key && kw) text(x + w - 2 - len(it.key), yy, it.key, it.disabled ? TH.menuDis : sel ? TH.menuSelKey : TH.menuKey);
    hits.push({ x: x + 1, y: yy, w: w - 2, kind: 'menu', overlay: true, index: i });
  });
}

const HELP = [
  ['MOUSE', ''],
  ['Click pane', 'focus it'],
  ['Drag in pane', 'select text → copied on release'],
  ['Double / triple click', 'select word / line'],
  ['Middle click', 'paste clipboard'],
  ['Right click', 'pane menu (tab bar: tab menu)'],
  ['Wheel', 'scroll history · over tab bar: switch tabs'],
  ['Drag │ or a pane header', 'resize split'],
  ['Drag header sideways', 'drop on another pane to swap'],
  ['Double-click header', 'zoom / unzoom'],
  ['Header ⤢ │ ─ ✕', 'zoom · split right · split down · close'],
  ['Tabs', 'click · drag to reorder · dbl-click rename · middle close'],
  ['Shift/Alt + mouse', 'bypass apps that grab the mouse (vim, htop)'],
  ['', ''],
  [`KEYS  (prefix ${prefixName})`, ''],
  ['c  /  & ', 'new tab / close tab'],
  ['n p 1-9', 'next / previous / go to tab'],
  ['% |   " -', 'split right   split down'],
  ['arrows  o', 'focus pane by direction / next pane'],
  ['z  x  !', 'zoom · close pane · move pane to new tab'],
  ['{ }  ,', 'swap pane prev/next · rename tab'],
  [`?  Q  ${prefixName}`, 'help · quit · send literal prefix'],
];
function drawHelp() {
  const kw = Math.max(...HELP.map(r => len(r[0]))) + 2;
  const w = Math.min(W, kw + Math.max(...HELP.map(r => len(r[1]))) + 4);
  const h = Math.min(H, HELP.length + 4);
  const x = Math.max(0, Math.floor((W - w) / 2)), y = Math.max(0, Math.floor((H - h) / 2));
  drawBox(x, y, w, h, TH.menuBorder);
  text(x + 2, y, ' weave help ', TH.menuTitle);
  HELP.forEach(([k, v], i) => {
    if (y + 1 + i >= y + h - 2) return;
    const hdr = !v && k;
    text(x + 2, y + 1 + i, k, hdr ? TH.menuSelKey.replace(';48;5;31', ';48;5;237') : TH.menuTitle);
    text(x + 2 + kw, y + 1 + i, trunc(v, w - kw - 4), TH.menu);
  });
  text(x + 2, y + h - 2, trunc('click anywhere or press any key to close', w - 4), TH.menuKey);
  hits.push({ x, y, w, h, kind: 'menubox', overlay: true });
}

// ---------------------------------------------------------------- flush to terminal
let lastCursorStyle = -1;
function flush() {
  let o = '\x1b[?2026h\x1b[?25l';
  const full = !prevChars;
  if (full) o += '\x1b[0m\x1b[2J';
  let last = null;
  for (let y = 0; y < H; y++) {
    let a = -1, b = -1;
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (full || chars[i] !== prevChars[i] || styles[i] !== prevStyles[i]) { if (a < 0) a = x; b = x; }
    }
    if (a < 0) continue;
    if (chars[y * W + a] === '' && a > 0) a--;
    if (b + 1 < W && chars[y * W + b + 1] === '') b++;
    o += `\x1b[${y + 1};${a + 1}H`;
    for (let x = a; x <= b; x++) {
      const i = y * W + x, ch = chars[i];
      if (ch === '') continue;
      if (styles[i] !== last) { o += `\x1b[${styles[i]}m`; last = styles[i]; }
      o += ch;
    }
  }
  o += '\x1b[0m';
  prevChars = chars; prevStyles = styles;
  // cursor
  const tab = cur(), p = tab && tab.focus;
  let cx = -1, cy = -1, cs = 0;
  if (prompt && prompt.cursorX != null) { cx = prompt.cursorX; cy = H - 1; cs = 6; }
  else if (!overlay && p && !p.closed && p.scrollTop == null && p.cursorVisible) {
    const r = lastLayout.rects.get(p), b = p.buf;
    if (r && b.cursorY < r.h - 1 && b.cursorX < r.w) { cx = r.x + b.cursorX; cy = r.y + 1 + b.cursorY; cs = p.cursorStyle; }
  }
  if (cx >= 0) {
    if (cs !== lastCursorStyle) { o += `\x1b[${cs} q`; lastCursorStyle = cs; }
    o += `\x1b[${cy + 1};${cx + 1}H\x1b[?25h`;
  }
  o += '\x1b[?2026l';
  out.write(o);
}

// ---------------------------------------------------------------- input
function hitAt(x, y, overlayOnly = !!overlay) {
  for (let i = hits.length - 1; i >= 0; i--) {
    const h = hits[i];
    if (overlayOnly && !h.overlay) continue;
    if (inRect(x, y, h.x, h.y, h.w, h.h || 1)) return h;
  }
  return null;
}
function paneAt(x, y) {
  for (const [pane, rect] of lastLayout.rects) if (inRect(x, y, rect.x, rect.y, rect.w, rect.h)) return { pane, rect };
  return null;
}
function dividerAt(x, y) {
  for (const d of lastLayout.divs) {
    if (d.dir === 'v' && x === d.pos && y >= d.y && y < d.y + d.h) return d;
    if (d.dir === 'h' && y === d.pos && x >= d.x && x < d.x + d.w) return d;
  }
  return null;
}

function sendMouse(p, r, b, x, y, release) {
  const mode = p.mouseMode;
  if (mode === 'none') return;
  if (b & 32) { // motion
    if (mode === 'drag') { if ((b & 3) === 3) return; }
    else if (mode !== 'any') return;
  }
  if (release && mode === 'x10') return;
  const cx = clamp(x - r.x, 0, r.w - 1) + 1, cy = clamp(y - r.y - 1, 0, Math.max(0, r.h - 2)) + 1;
  let seq;
  if (p.sgrMouse) seq = `\x1b[<${b};${cx};${cy}${release ? 'm' : 'M'}`;
  else {
    const bb = release ? ((b & ~3 & ~32) | 3) : b;
    seq = '\x1b[M' + String.fromCharCode(32 + bb, 32 + Math.min(cx, 223), 32 + Math.min(cy, 223));
  }
  p.pty.write(seq);
}

function onMouse(b, x, y, release) {
  const motion = b & 32, wheel = b & 64, btn = b & 3;
  if (motion) {
    hover = { x, y };
    if (drag) dragMove(x, y, b);
    else {
      if (overlay && overlay.type === 'menu') { const h = hitAt(x, y, true); if (h && h.kind === 'menu') overlay.sel = h.index; }
      const pr = !overlay && paneAt(x, y);
      if (pr && y > pr.rect.y && pr.pane.mouseMode === 'any' && !(b & 12) && pr.pane.scrollTop == null) sendMouse(pr.pane, pr.rect, b, x, y, false);
    }
    schedule();
    return;
  }
  if (wheel) return onWheel(btn, b, x, y);
  if (release) { if (drag) dragEnd(x, y, b); schedule(); return; }
  hover = { x, y };
  const now = Date.now();
  if (now - lastClick.t < 420 && Math.abs(x - lastClick.x) <= 1 && y === lastClick.y && btn === lastClick.btn) lastClick.n++;
  else lastClick.n = 1;
  Object.assign(lastClick, { t: now, x, y, btn });
  onPress(btn, b, x, y, lastClick.n);
  schedule();
}

function onPress(btn, b, x, y, n) {
  // overlays swallow the click
  if (overlay) {
    const h = hitAt(x, y, true);
    if (overlay.type === 'menu' && h && h.kind === 'menu') { if (btn !== 1) runMenuItem(h.index); return; }
    if (!(h && h.kind === 'menubox' && overlay.type === 'menu')) closeOverlay();
    return;
  }
  const tab = cur();
  const h = hitAt(x, y);
  if (h && h.kind === 'tab') {
    if (btn === 0) { if (n === 2) return startRename(h.tab); switchTab(h.tab); drag = { type: 'tab', tab: h.tab }; }
    else if (btn === 1) closeTab(h.tab);
    else if (btn === 2) tabMenu(h.tab, x, y);
    return;
  }
  if (h && h.kind === 'btn') { if (btn === 0) h.act(); return; }
  if (y === 0) {
    if (btn === 0 && n === 2) newTab();
    else if (btn === 2 && tab) tabMenu(tab, x, y);
    return;
  }
  if (y === H - 1) return;

  const d = dividerAt(x, y);
  const pr = paneAt(x, y);
  if (pr && y === pr.rect.y) { // header row
    focusPane(pr.pane);
    if (btn === 0 && n === 2) { drag = null; return toggleZoom(pr.pane); }
    if (btn === 2) return paneMenu(pr.pane, x, y);
    if (btn === 0) drag = { type: 'hdr', pane: pr.pane, div: d, sx: x, sy: y, mode: null };
    return;
  }
  if (d && btn === 0) { drag = { type: 'hdr', div: d, mode: 'div' }; return; }
  if (!pr) return;

  const p = pr.pane, r = pr.rect;
  if (p.scrollTop != null && x === r.x + r.w - 1 && btn === 0) { drag = { type: 'sb', pane: p, rect: r }; scrollbarTo(p, r, y); return; }
  if (p !== tab.focus) focusPane(p);
  const bypass = b & 12; // shift or alt
  if (p.mouseMode !== 'none' && !bypass && p.scrollTop == null) {
    clearSelections();
    sendMouse(p, r, b, x, y, false);
    drag = { type: 'fwd', pane: p, rect: r };
    return;
  }
  if (btn === 0) return startSelection(p, r, x, y, n);
  if (btn === 1) return pasteInto(p);
  if (btn === 2) return paneMenu(p, x, y);
}

function startSelection(p, r, x, y, n) {
  clearSelections();
  const pos = cellPos(p, r, x, y);
  let mode = 'char';
  if (n >= 3) { mode = 'line'; p.sel = { a: { x: 0, line: pos.line }, b: { x: p.term.cols - 1, line: pos.line } }; }
  else if (n === 2) { mode = 'word'; const [s, e] = wordAt(p, pos); p.sel = { a: s, b: e }; }
  drag = { type: 'sel', pane: p, rect: r, anchor: pos, mode };
}
function selMove(x, y) {
  const { pane: p, rect: r, anchor, mode } = drag;
  if (y <= r.y) scrollBy(p, -1); else if (y >= r.y + r.h) scrollBy(p, 1);
  const pos = cellPos(p, r, x, y);
  if (mode === 'char') { if (pos.x !== anchor.x || pos.line !== anchor.line) p.sel = { a: anchor, b: pos }; }
  else if (mode === 'word') {
    const [s1, e1] = wordAt(p, anchor), [s2, e2] = wordAt(p, pos);
    const before = pos.line < anchor.line || (pos.line === anchor.line && pos.x < anchor.x);
    p.sel = before ? { a: s2, b: e1 } : { a: s1, b: e2 };
  } else {
    const lo = Math.min(anchor.line, pos.line), hi = Math.max(anchor.line, pos.line);
    p.sel = { a: { x: 0, line: lo }, b: { x: p.term.cols - 1, line: hi } };
  }
}
function scrollbarTo(p, r, y) {
  const rows = r.h - 1, b = p.buf;
  const frac = clamp((y - r.y - 1) / Math.max(1, rows - 1), 0, 1);
  const top = Math.round(frac * b.baseY);
  p.scrollTop = top >= b.baseY ? null : top;
}
function resizeDiv(d, x, y) {
  if (d.dir === 'v') {
    const avail = d.w - 1; if (avail < 8) return;
    d.node.ratio = clamp(x - d.x, 4, avail - 4) / avail;
  } else {
    if (d.h < 4) return;
    d.node.ratio = clamp(y - d.y, 2, d.h - 2) / d.h;
  }
}

function dragMove(x, y, b) {
  switch (drag.type) {
    case 'sel': return selMove(x, y);
    case 'fwd': return sendMouse(drag.pane, drag.rect, b, x, y, false);
    case 'sb': return scrollbarTo(drag.pane, drag.rect, y);
    case 'tab': {
      const h = hitAt(x, 0);
      if (y === 0 && h && h.kind === 'tab' && h.tab !== drag.tab) {
        const j = tabs.indexOf(h.tab);
        tabs.splice(tabs.indexOf(drag.tab), 1); tabs.splice(j, 0, drag.tab);
        activeTab = tabs.indexOf(drag.tab);
      }
      return;
    }
    case 'hdr': {
      if (!drag.mode) {
        if (drag.div && y !== drag.sy) drag.mode = 'div';
        else if (drag.pane && (x !== drag.sx || y !== drag.sy)) drag.mode = 'move';
      }
      if (drag.mode === 'div') resizeDiv(drag.div, x, y);
      return;
    }
  }
}
function dragEnd(x, y, b) {
  const d = drag; drag = null;
  if (d.type === 'sel') { if (d.pane.sel && !d.pane.closed) copyText(selText(d.pane)); }
  else if (d.type === 'fwd') { if (!d.pane.closed) sendMouse(d.pane, d.rect, b, x, y, true); }
  else if (d.type === 'hdr' && d.mode === 'move') {
    const pr = paneAt(x, y);
    if (pr && pr.pane !== d.pane) { swapPanes(d.pane, pr.pane); focusPane(d.pane); flash('Swapped panes'); }
  }
}

function onWheel(btn, b, x, y) {
  if (overlay) return;
  const up = btn === 0;
  if (btn > 1) return; // horizontal wheel: ignore
  if (y === 0) return cycleTab(up ? -1 : 1);
  const pr = paneAt(x, y);
  if (!pr || y === pr.rect.y) return;
  const p = pr.pane;
  if (p.mouseMode !== 'none' && !(b & 12) && p.scrollTop == null) return sendMouse(p, pr.rect, b, x, y, false);
  if (p.buf.type === 'alternate') {
    const k = p.term.modes.applicationCursorKeysMode ? (up ? '\x1bOA' : '\x1bOB') : (up ? '\x1b[A' : '\x1b[B');
    p.pty.write(k.repeat(3));
    return;
  }
  scrollBy(p, up ? -3 : 3);
}

// --- keyboard
function forward(v) {
  const p = cur() && cur().focus; if (!p || p.closed) return;
  if (p.sel) p.sel = null;
  if (p.scrollTop != null) { p.scrollTop = null; schedule(); }
  if (p.term.modes.applicationCursorKeysMode) v = v.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1');
  p.pty.write(v);
}

function runMenuItem(i) {
  const it = overlay && overlay.items[i];
  if (!it || it.sep || it.disabled) return;
  overlay = null;
  it.act();
  schedule();
}
function overlayKey(v) {
  if (overlay.type === 'help') return closeOverlay();
  const m = overlay, items = m.items;
  const step = d => {
    for (let k = 0, i = m.sel; k < items.length; k++) {
      i = (i + d + items.length) % items.length;
      if (!items[i].sep && !items[i].disabled) { m.sel = i; return; }
    }
  };
  if (v === '\x1b' || v === 'q' || v === prefixKey) return closeOverlay();
  if (v === '\x1b[A' || v === '\x1bOA' || v === 'k') return step(-1), schedule();
  if (v === '\x1b[B' || v === '\x1bOB' || v === 'j' || v === '\t') return step(1), schedule();
  if (v === '\r' || v === ' ') { if (m.sel >= 0) runMenuItem(m.sel); return; }
  const byKey = items.findIndex(it => it.key === v);
  if (byKey >= 0) return runMenuItem(byKey);
}

function startRename(t) {
  prompt = { label: 'Rename tab:', value: t.name || '', done: v => { t.name = v.trim() || null; } };
  schedule();
}
function promptKey(v) {
  if (v === '\r') { const p = prompt; prompt = null; p.done(p.value); }
  else if (v === '\x1b' || v === '\x03') prompt = null;
  else if (v === '\x7f' || v === '\b') prompt.value = [...prompt.value].slice(0, -1).join('');
  else if (v === '\x15') prompt.value = '';
  else if (!v.startsWith('\x1b')) prompt.value += v.replace(/[\x00-\x1f]/g, '');
  schedule();
}

function prefixCommand(k) {
  const t = cur(), p = t && t.focus;
  const arrows = { '\x1b[A': 'U', '\x1b[B': 'D', '\x1b[C': 'R', '\x1b[D': 'L', '\x1bOA': 'U', '\x1bOB': 'D', '\x1bOC': 'R', '\x1bOD': 'L' };
  if (arrows[k]) return focusDir(arrows[k]);
  if (k === prefixKey) return forward(prefixKey);
  if (/^[1-9]$/.test(k)) { const tt = tabs[+k - 1]; if (tt) switchTab(tt); return; }
  switch (k) {
    case 'c': return newTab();
    case 'n': return cycleTab(1);
    case 'p': return cycleTab(-1);
    case '%': case '|': return splitPane(p, 'v');
    case '"': case '-': return splitPane(p, 'h');
    case 'x': return openConfirm(`Close pane ${p.proc}?`, 'Close pane', () => closePane(p));
    case '&': return closeTab(t);
    case 'z': return toggleZoom(p);
    case 'o': return focusNext(1);
    case '{': return swapNext(p, -1);
    case '}': return swapNext(p, 1);
    case '!': return breakPane(p);
    case ',': return startRename(t);
    case '?': return openHelp();
    case 'Q': return confirmQuit();
    case '[': return flash('Scroll with the mouse wheel; drag to select');
    default: return flash(`${prefixName} ${JSON.stringify(k).slice(1, -1)}: no such command (? for help)`);
  }
}

function onKey(v) {
  if (overlay) return overlayKey(v);
  if (prompt) return promptKey(v);
  if (prefixActive) {
    prefixActive = false;
    let k = v, rest = '';
    if (!v.startsWith('\x1b')) { k = [...v][0]; rest = v.slice(k.length); }
    prefixCommand(k);
    if (rest) onKey(rest);
    schedule();
    return;
  }
  if (v === prefixKey) { prefixActive = true; schedule(); return; }
  forward(v);
}

function onPaste(text) {
  if (prompt) return promptKey(text.replace(/[\r\n]/g, ' '));
  if (overlay) return;
  pasteInto(cur() && cur().focus, text);
}

function onInput(s) {
  let i = 0;
  while (i < s.length) {
    if (pasting != null) {
      const e = s.indexOf('\x1b[201~', i);
      if (e < 0) { pasting += s.slice(i); return; }
      pasting += s.slice(i, e); onPaste(pasting); pasting = null; i = e + 6; continue;
    }
    const c = s[i];
    if (c === '\x1b') {
      if (s.startsWith('\x1b[200~', i)) { pasting = ''; i += 6; continue; }
      if (s[i + 1] === '[') {
        let j = i + 2;
        while (j < s.length && !(s.charCodeAt(j) >= 0x40 && s.charCodeAt(j) <= 0x7e)) j++;
        const seq = s.slice(i, j + 1);
        const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(seq);
        if (m) onMouse(+m[1], +m[2] - 1, +m[3] - 1, m[4] === 'm');
        else onKey(seq);
        i = j + 1; continue;
      }
      if (s[i + 1] === 'O' && i + 2 < s.length) { onKey(s.slice(i, i + 3)); i += 3; continue; }
      if (i + 1 < s.length) { const cp = s.codePointAt(i + 1); const n = cp > 0xffff ? 3 : 2; onKey(s.slice(i, i + n)); i += n; continue; }
      onKey('\x1b'); i++; continue;
    }
    let j = i;
    while (j < s.length && s[j] !== '\x1b' && s[j] !== prefixKey) j++;
    if (j === i) j = i + 1;
    // while a prompt/overlay/prefix is active deliver char-by-char
    if (prefixActive || overlay || prompt) { const ch = String.fromCodePoint(s.codePointAt(i)); onKey(ch); i += ch.length; continue; }
    onKey(s.slice(i, j)); i = j;
  }
}

// ---------------------------------------------------------------- lifecycle
let cleaned = false;
function restoreTerminal() {
  if (cleaned) return; cleaned = true;
  out.write('\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?7h\x1b[0m\x1b[0 q\x1b[?25h\x1b[?1049l');
  try { process.stdin.setRawMode(false); } catch {}
}
function quit() {
  if (quitting) return;
  quitting = true;
  for (const t of tabs) for (const p of leaves(t.root)) { p.closed = true; try { p.pty.kill(); } catch {} }
  restoreTerminal();
  process.exit(0);
}

process.on('exit', restoreTerminal);
for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, quit);
process.on('uncaughtException', e => { restoreTerminal(); console.error('weave crashed:', e && e.stack || e); process.exit(1); });

out.write('\x1b[?1049h\x1b[?7l\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[H\x1b[2J');
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
process.stdin.on('data', onInput);
out.on('resize', () => { prevChars = null; schedule(); });
setInterval(schedule, 15000).unref();

allocFrame();
newTab(initialCmd);
render();
