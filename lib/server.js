#!/usr/bin/env node
'use strict';
// tmuse — a tmux-compatible terminal multiplexer with first-class mouse control.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const K = require('./keys');
const C = require('./config');
const P = require('./proto');
const net = require('net');
const { StringDecoder } = require('string_decoder');
const { SerializeAddon } = require('@xterm/addon-serialize');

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

// ================================================================ server args
// Started by tmuse.js: lib/server.js --server -s NAME --size CxR [--restore auto|yes|no] [--layout file] [-f conf] [-n] [--prefix C-x] [-- cmd...]
let cliConfig, cliNoConfig = false, cliPrefix = null, cliCheck = false, initialCmd = null;
let sessionNameArg = 'main', serverSize = { cols: 80, rows: 24 }, restoreMode = 'no', layoutFile = null;
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-f') cliConfig = argv[++i];
    else if (a === '-n') cliNoConfig = true;
    else if (a === '--check') cliCheck = true;
    else if (a === '--prefix') cliPrefix = argv[++i];
    else if (a === '--server') {}
    else if (a === '-s') sessionNameArg = argv[++i];
    else if (a === '--size') { const m = /^(\d+)x(\d+)$/.exec(argv[++i] || ''); if (m) serverSize = { cols: +m[1], rows: +m[2] }; }
    else if (a === '--restore') restoreMode = argv[++i];
    else if (a === '--layout') layoutFile = argv[++i];
    else if (a === '--') { initialCmd = argv.slice(i + 1); break; }
  }
  if (initialCmd && !initialCmd.length) initialCmd = null;
}

// ================================================================ options, key tables, config
let opts = {};
let userOpts = {};
let tables = {};               // table name -> Map(key -> {cmds:[argv], repeat, text})
let plugins = [];
let notes = [];                // config load report: {where, level:'ok'|'warn'|'info', msg}
let configFile = null;
let sessionName = sessionNameArg;
const createdAt = Date.now();

const DEFAULT_BINDINGS = `
bind C-b send-prefix
bind c new-window
bind n next-window
bind p previous-window
bind l last-window
${[...Array(10).keys()].map(i => `bind ${i} select-window -t :=${i}`).join('\n')}
bind & confirm-before -p "kill-window #W? (y/n)" kill-window
bind , rename-window
bind $ rename-session
bind % split-window -h
bind '"' split-window -v
bind x confirm-before -p "kill-pane #P? (y/n)" kill-pane
bind z resize-pane -Z
bind o select-pane -t :.+
bind \\; last-pane
bind -r Up select-pane -U
bind -r Down select-pane -D
bind -r Left select-pane -L
bind -r Right select-pane -R
bind -r C-Up resize-pane -U
bind -r C-Down resize-pane -D
bind -r C-Left resize-pane -L
bind -r C-Right resize-pane -R
bind -r M-Up resize-pane -U 5
bind -r M-Down resize-pane -D 5
bind -r M-Left resize-pane -L 5
bind -r M-Right resize-pane -R 5
bind '{' swap-pane -U
bind '}' swap-pane -D
bind ! break-pane
bind [ copy-mode
bind PPage copy-mode -u
bind ] paste-buffer
bind ? list-keys
bind : command-prompt
bind d detach-client
bind w choose-tree -Zw
bind s choose-tree -Zs
bind q display-panes
bind Space next-layout
bind M-1 select-layout even-horizontal
bind M-2 select-layout even-vertical
bind M-3 select-layout main-horizontal
bind M-4 select-layout main-vertical
bind M-5 select-layout tiled
bind E select-layout -E
bind C-o rotate-window
bind M-o rotate-window -D
bind i display-message
bind r refresh-client
bind Q confirm-before -p "Quit tmuse? All panes will close. (y/n)" kill-server

bind -T copy-mode-vi h send -X cursor-left
bind -T copy-mode-vi j send -X cursor-down
bind -T copy-mode-vi k send -X cursor-up
bind -T copy-mode-vi l send -X cursor-right
bind -T copy-mode-vi Left send -X cursor-left
bind -T copy-mode-vi Down send -X cursor-down
bind -T copy-mode-vi Up send -X cursor-up
bind -T copy-mode-vi Right send -X cursor-right
bind -T copy-mode-vi w send -X next-word
bind -T copy-mode-vi b send -X previous-word
bind -T copy-mode-vi e send -X next-word-end
bind -T copy-mode-vi W send -X next-space
bind -T copy-mode-vi B send -X previous-space
bind -T copy-mode-vi E send -X next-space-end
bind -T copy-mode-vi 0 send -X start-of-line
bind -T copy-mode-vi ^ send -X back-to-indentation
bind -T copy-mode-vi $ send -X end-of-line
bind -T copy-mode-vi Home send -X start-of-line
bind -T copy-mode-vi End send -X end-of-line
bind -T copy-mode-vi g send -X history-top
bind -T copy-mode-vi G send -X history-bottom
bind -T copy-mode-vi H send -X top-line
bind -T copy-mode-vi M send -X middle-line
bind -T copy-mode-vi L send -X bottom-line
bind -T copy-mode-vi C-u send -X halfpage-up
bind -T copy-mode-vi C-d send -X halfpage-down
bind -T copy-mode-vi C-b send -X page-up
bind -T copy-mode-vi C-f send -X page-down
bind -T copy-mode-vi PPage send -X page-up
bind -T copy-mode-vi NPage send -X page-down
bind -T copy-mode-vi C-y send -X scroll-up
bind -T copy-mode-vi C-e send -X scroll-down
bind -T copy-mode-vi Space send -X begin-selection
bind -T copy-mode-vi v send -X begin-selection
bind -T copy-mode-vi V send -X select-line
bind -T copy-mode-vi C-v send -X rectangle-toggle
bind -T copy-mode-vi o send -X other-end
bind -T copy-mode-vi Escape send -X clear-selection
bind -T copy-mode-vi y send -X copy-selection-and-cancel
bind -T copy-mode-vi Enter send -X copy-selection-and-cancel
bind -T copy-mode-vi D send -X copy-end-of-line
bind -T copy-mode-vi A send -X append-selection-and-cancel
bind -T copy-mode-vi / send -X search-forward
bind -T copy-mode-vi ? send -X search-backward
bind -T copy-mode-vi n send -X search-again
bind -T copy-mode-vi N send -X search-reverse
bind -T copy-mode-vi q send -X cancel
bind -T copy-mode-vi C-c send -X cancel

bind -T copy-mode Left send -X cursor-left
bind -T copy-mode Right send -X cursor-right
bind -T copy-mode Up send -X cursor-up
bind -T copy-mode Down send -X cursor-down
bind -T copy-mode C-b send -X cursor-left
bind -T copy-mode C-f send -X cursor-right
bind -T copy-mode C-p send -X cursor-up
bind -T copy-mode C-n send -X cursor-down
bind -T copy-mode M-b send -X previous-word
bind -T copy-mode M-f send -X next-word-end
bind -T copy-mode C-a send -X start-of-line
bind -T copy-mode C-e send -X end-of-line
bind -T copy-mode Home send -X start-of-line
bind -T copy-mode End send -X end-of-line
bind -T copy-mode M-m send -X back-to-indentation
bind -T copy-mode C-v send -X page-down
bind -T copy-mode M-v send -X page-up
bind -T copy-mode PPage send -X page-up
bind -T copy-mode NPage send -X page-down
bind -T copy-mode M-< send -X history-top
bind -T copy-mode M-> send -X history-bottom
bind -T copy-mode C-Space send -X begin-selection
bind -T copy-mode C-g send -X clear-selection
bind -T copy-mode M-w send -X copy-selection-and-cancel
bind -T copy-mode C-w send -X copy-selection-and-cancel
bind -T copy-mode Enter send -X copy-selection-and-cancel
bind -T copy-mode C-s send -X search-forward
bind -T copy-mode C-r send -X search-backward
bind -T copy-mode n send -X search-again
bind -T copy-mode N send -X search-reverse
bind -T copy-mode q send -X cancel
bind -T copy-mode Escape send -X cancel
`;

function resetConfig() {
  opts = {};
  for (const [k, o] of Object.entries(C.OPTIONS)) opts[k] = o.def;
  userOpts = {}; plugins = []; tables = { prefix: new Map(), root: new Map(), 'copy-mode': new Map(), 'copy-mode-vi': new Map() };
  sourceText(DEFAULT_BINDINGS, '<defaults>', { quiet: true });
}

function sourceText(text, where, { quiet = false, lenient = false } = {}) {
  const lines = [];
  text.split('\n').forEach((t, i) => lines.push({ line: i + 1, text: t }));
  runStatements(lines, where, { quiet, lenient });
}
function sourceFile(file, { quiet = false } = {}) {
  let stmts;
  try { stmts = C.readStatements(file); }
  catch (e) { if (!quiet) note(file, 'warn', `cannot read: ${e.code || e.message}`); return false; }
  runStatements(stmts, file, { lenient: true });
  return true;
}
function runStatements(stmts, where, { quiet, lenient }) {
  for (const st of stmts) {
    const at = `${path.basename(where)}:${st.line}`;
    let cmds;
    try { cmds = C.splitCommands(C.tokenize(st.text), { lenient }); }
    catch (e) { note(at, 'warn', `parse error: ${e.message}`); continue; }
    for (const c of cmds) {
      if (c.runOn && !quiet) note(at, 'info', `split run-on line before "${cmdText(cmds[cmds.indexOf(c) + 1].argv)}" (real tmux rejects this whole file)`);
      try {
        const msg = execArgv(c.argv, { config: true, where: at });
        if (!quiet) note(at, 'ok', msg || cmdText(c.argv));
      } catch (e) { if (!quiet) note(at, 'warn', `${cmdText(c.argv)}: ${e.message}`); }
    }
  }
}
function note(where, level, msg) { notes.push({ where, level, msg }); }
const cmdText = argv => argv.map(a => typeof a === 'string' ? (/[\s;"']/.test(a) || a === '' ? JSON.stringify(a) : a) : a.semi ? '\\;' : `{ ${a.block.trim()} }`).join(' ');

function loadConfig() {
  resetConfig();
  notes = [];
  configFile = cliNoConfig ? null : (cliConfig || C.findConfig());
  if (configFile) sourceFile(configFile);
  if (cliPrefix) setOption('prefix', cliPrefix);
}

// ================================================================ theme
const sty = (fg, bg, x = '') => `0${fg ? ';' + fg : ''}${bg ? ';' + bg : ''}${x}`;
const c256 = n => ({ fg: `38;5;${n}`, bg: `48;5;${n}` });
const hex = h => C.colourSgr(h);
let TH = {};
function makeTheme() {
  const dracula = plugins.some(p => /dracula/i.test(p)) || userOpts['@theme'] === 'dracula';
  let P;
  if (dracula) {
    const bg = hex('#282a36'), line = hex('#44475a'), fg = hex('#f8f8f2'), com = hex('#6272a4'), purple = hex('#bd93f9'),
      green = hex('#50fa7b'), orange = hex('#ffb86c'), red = hex('#ff5555'), dark = hex('#21222c'), pink = hex('#ff79c6'), cyan = hex('#8be9fd');
    P = { barBg: line.bg, barFg: fg.fg, logoBg: green.bg, logoFg: dark.fg, tabBg: line.bg, tabFg: fg.fg, tabHov: com.bg, actBg: purple.bg, actFg: dark.fg,
      actv: orange.fg, headBg: line.bg, headFg: fg.fg, focBg: purple.bg, focFg: dark.fg, accBg: com.bg, accFg: fg.fg, danger: red.bg, drop: orange.bg,
      div: com.fg, divHot: pink.fg, btnBg: bg.bg, menuBg: bg.bg, menuFg: fg.fg, menuBorder: purple.fg, menuDim: com.fg, keyFg: cyan.fg, selBg: purple.bg, selFg: dark.fg,
      prefixBg: orange.bg, flashFg: green.fg, hintFg: com.fg, copyBg: orange.bg };
  } else {
    P = { barBg: c256(235).bg, barFg: c256(250).fg, logoBg: c256(61).bg, logoFg: c256(231).fg, tabBg: c256(236).bg, tabFg: c256(248).fg, tabHov: c256(239).bg,
      actBg: c256(31).bg, actFg: c256(231).fg, actv: c256(214).fg, headBg: c256(237).bg, headFg: c256(246).fg, focBg: c256(24).bg, focFg: c256(231).fg,
      accBg: c256(31).bg, accFg: c256(231).fg, danger: c256(160).bg, drop: c256(214).bg, div: c256(240).fg, divHot: c256(39).fg, btnBg: c256(238).bg,
      menuBg: c256(237).bg, menuFg: c256(252).fg, menuBorder: c256(243).fg, menuDim: c256(244).fg, keyFg: c256(117).fg, selBg: c256(117).bg, selFg: c256(16).fg,
      prefixBg: c256(166).bg, flashFg: c256(229).fg, hintFg: c256(245).fg, copyBg: c256(214).bg };
  }
  // user style options override the palette
  try {
    const ss = C.parseStyle(opts['status-style']);
    if (ss.bg) P.barBg = P.tabBg = ss.bg; if (ss.fg) P.barFg = P.tabFg = ss.fg;
    if (opts['status-bg']) { const c = C.colourSgr(opts['status-bg']); if (c) P.barBg = P.tabBg = c.bg; }
    if (opts['status-fg']) { const c = C.colourSgr(opts['status-fg']); if (c) P.barFg = P.tabFg = c.fg; }
    const ab = C.parseStyle(opts['pane-active-border-style']);
    if (ab.fg) { P.focBg = ab.fg.replace(/^38/, '48'); P.div = P.div; }
    const wc = C.parseStyle(opts['window-status-current-style']);
    if (wc.bg) P.actBg = wc.bg; if (wc.fg) P.actFg = wc.fg;
    const ms = C.parseStyle(opts['mode-style']);
    if (ms.bg) P.selBg = ms.bg; if (ms.fg) P.selFg = ms.fg;
  } catch {}
  const white = c256(231).fg, B = ';1';
  TH = {
    tabbar: sty(P.barFg, P.barBg), logo: sty(P.logoFg, P.logoBg, B),
    tabIdle: sty(P.tabFg, P.tabBg), tabHover: sty(P.tabFg, P.tabHov), tabActive: sty(P.actFg, P.actBg, B), tabActivity: sty(P.actv, P.tabBg),
    head: sty(P.headFg, P.headBg), headFocus: sty(P.focFg, P.focBg, B), headDrop: sty(c256(16).fg, P.drop, B), headDrag: sty(P.menuDim, P.headBg),
    headCopy: sty(c256(16).fg, P.copyBg, B),
    btnHover: sty(P.accFg, P.accBg, B), btnDanger: sty(white, P.danger, B),
    divider: sty(P.div, ''), dividerHot: sty(P.divHot, '', B),
    status: sty(P.barFg, P.barBg), statusBtn: sty(P.barFg, P.btnBg), prefixOn: sty(white, P.prefixBg, B), flash: sty(P.flashFg, P.barBg, B), hint: sty(P.hintFg, P.barBg),
    menu: sty(P.menuFg, P.menuBg), menuBorder: sty(P.menuBorder, P.menuBg), menuKey: sty(P.menuDim, P.menuBg), menuSel: sty(P.accFg, P.accBg, B), menuSelKey: sty(P.accFg, P.accBg),
    menuDis: sty(P.menuDim, P.menuBg, ';2'), menuDanger: sty(c256(210).fg, P.menuBg), menuTitle: sty(P.menuFg, P.menuBg, B), menuHead: sty(P.keyFg, P.menuBg, B),
    sel: sty(P.selFg, P.selBg), sbTrack: sty(P.div, ''), sbThumb: sty(P.menuFg, ''), panesNum: sty(white, P.focBg, B),
  };
}

// ================================================================ state
// The attached client (one at a time; a new attach detaches the previous one).
let client = null;
const out = {
  write(s) { if (client && !client.sock.destroyed) client.sock.write(P.encode('O', s)); },
  get columns() { return client ? client.cols : serverSize.cols; },
  get rows() { return client ? client.rows : serverSize.rows; },
};
let W = 0, H = 0, chars = [], styles = [], prevChars = null, prevStyles = null;
let hits = [];
let lastLayout = { rects: new Map(), divs: [] };
let bars = { tab: 0, status: 1, py: 2, ph: 1 };
let tabs = [], activeTab = 0, tabSeq = 0, lastTab = null;
let overlay = null;             // {type:'menu'|'help'|'panes', ...}
let prompt = null;              // {label, value, done, cursorX}
let prefixActive = false;       // waiting for a key in the prefix table
let repeatUntil = 0;            // -r bindings: repeat window
let hover = { x: -1, y: -1 };
let drag = null;
let lastClick = { t: 0, x: -1, y: -1, btn: -1, n: 0 };
let flashMsg = null, flashTimer = null;
let renderTimer = null;
let pasting = null;
let quitting = false;
let mouseOn = null;
let lastTitle = '';

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const cur = () => tabs[activeTab];
let ctxPane = null; // pane a remote `tmuse <cmd>` was run from
const curPane = () => (ctxPane && !ctxPane.closed ? ctxPane : cur() && cur().focus);
function schedule() { if (!renderTimer && !quitting) renderTimer = setTimeout(render, 8); }
function flash(text, ms) {
  flashMsg = String(text); clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { flashMsg = null; schedule(); }, ms || Math.max(1200, opts['display-time'] || 1500));
  schedule();
}

// ================================================================ panes
let paneSeq = 0;
class Pane {
  constructor(cols, rows, { cwd, cmd, shellCmd, history, historyNote, startup } = {}) {
    this.id = ++paneSeq;
    this.cursorVisible = true; this.sgrMouse = false; this.cursorStyle = 0;
    this.scrollTop = null; this.sel = null; this.title = ''; this.closed = false; this.dead = false;
    this.cm = null; // copy mode state
    this._proc = ''; this._procAt = 0;
    cols = Math.max(2, cols); rows = Math.max(1, rows);
    this.term = new Terminal({ cols, rows, scrollback: Math.max(100, +opts['history-limit'] || 10000), allowProposedApi: true });
    const p = this.term.parser;
    p.registerCsiHandler({ prefix: '?', final: 'h' }, ps => { this._modes(ps, true); return false; });
    p.registerCsiHandler({ prefix: '?', final: 'l' }, ps => { this._modes(ps, false); return false; });
    p.registerCsiHandler({ intermediates: ' ', final: 'q' }, ps => { this.cursorStyle = ps[0] || 0; return false; });
    p.registerOscHandler(52, d => { out.write('\x1b]52;' + d + '\x07'); return true; });
    this.term.onTitleChange(t => { if (opts['allow-rename'] !== false) { this.title = t; schedule(); } });
    this.term.onBell(() => out.write('\x07'));
    this.term.onData(d => { if (!this.dead && this.pty) this.pty.write(d); }); // replies to DA/DSR/etc. queries
    this.ser = new SerializeAddon(); this.term.loadAddon(this.ser);
    this.cwd = cwd || process.cwd();
    if (history) this.term.write(history + `\r\n\x1b[0;2m── restored from ${historyNote || 'saved session'} ──\x1b[0m\r\n`);
    this.spawn(cmd, shellCmd);
    if (startup) this.pendingStartup = { cmd: startup, at: Date.now() };
  }
  spawn(cmd, shellCmd) {
    const shell = opts['default-shell'] || process.env.SHELL || '/bin/zsh';
    let file, args;
    if (cmd) { file = cmd[0]; args = cmd.slice(1); }
    else if (shellCmd || opts['default-command']) { file = shell; args = ['-c', shellCmd || opts['default-command']]; }
    else { file = shell; args = ['-l']; }
    const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TMUSE: '1', TMUSE_PANE: String(this.id), TMUSE_SESSION: sessionName };
    delete env.TMUX;
    this.pty = pty.spawn(file, args, { name: 'xterm-256color', cols: this.term.cols, rows: this.term.rows, cwd: this.cwd, env });
    this.dead = false;
    const me = this.pty;
    this.pty.onData(d => {
      if (me !== this.pty) return;
      this.term.write(d, schedule);
      if (this.tab && this.tab !== cur()) this.tab.activity = true;
      if (this.pendingStartup) this.armStartup();
    });
    this.pty.onExit(() => {
      if (me !== this.pty || this.closed) return;
      if (opts['remain-on-exit']) {
        this.dead = true;
        this.term.write('\r\n\x1b[2m[pane exited — press any key, click ✕, or respawn-pane]\x1b[0m', schedule);
      } else { removePane(this); schedule(); }
    });
  }
  // type a restore/layout command once the shell has drawn its prompt (output went quiet, or OSC 133;A)
  armStartup(now) {
    const st = this.pendingStartup; if (!st) return;
    clearTimeout(st.timer);
    const fire = () => { if (this.pendingStartup !== st) return; this.pendingStartup = null; if (!this.dead && !this.closed) this.pty.write(st.cmd + '\r'); };
    if (now || Date.now() - st.at > 8000) return fire();
    st.timer = setTimeout(fire, 400);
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
    if (this.dead) return 'dead';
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
  if (!p) return process.cwd();
  try {
    if (process.platform === 'linux') return fs.readlinkSync(`/proc/${p.pty.pid}/cwd`);
    const s = execFileSync('lsof', ['-a', '-p', String(p.pty.pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^n(.+)$/m.exec(s);
    if (m && fs.existsSync(m[1])) return m[1];
  } catch {}
  return p.cwd || process.cwd();
}

// ================================================================ layout tree
// node: {type:'leaf', pane, parent} | {type:'split', dir:'v'|'h', ratio, a, b, parent}
// 'v' = side by side (tmux -h), 'h' = stacked (tmux -v)
function leaves(n, acc = []) {
  if (!n) return acc;
  if (n.type === 'leaf') acc.push(n.pane); else { leaves(n.a, acc); leaves(n.b, acc); }
  return acc;
}
function setParents(n, parent = null) {
  n.parent = parent;
  if (n.type === 'leaf') n.pane.leaf = n; else { setParents(n.a, n); setParents(n.b, n); }
  return n;
}
function replaceNode(oldN, newN) {
  const par = oldN.parent; newN.parent = par;
  if (par.a === oldN) par.a = newN; else par.b = newN;
}
function detachLeaf(p) {
  const tab = p.tab, leaf = p.leaf, par = leaf.parent;
  if (!par) tab.root = null;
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
  if (!tab || !tab.root || h < 1) return { rects, divs };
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

const LAYOUTS = ['even-horizontal', 'even-vertical', 'main-horizontal', 'main-vertical', 'tiled'];
function buildChain(ps, dir) {
  if (ps.length === 1) return { type: 'leaf', pane: ps[0] };
  return { type: 'split', dir, ratio: 1 / ps.length, a: { type: 'leaf', pane: ps[0] }, b: buildChain(ps.slice(1), dir) };
}
function applyLayout(tab, name) {
  const ps = leaves(tab.root);
  if (ps.length < 2) return;
  let root;
  if (name === 'even-horizontal') root = buildChain(ps, 'v');
  else if (name === 'even-vertical') root = buildChain(ps, 'h');
  else if (name === 'main-vertical') root = { type: 'split', dir: 'v', ratio: 0.5, a: { type: 'leaf', pane: ps[0] }, b: buildChain(ps.slice(1), 'h') };
  else if (name === 'main-horizontal') root = { type: 'split', dir: 'h', ratio: 0.5, a: { type: 'leaf', pane: ps[0] }, b: buildChain(ps.slice(1), 'v') };
  else if (name === 'tiled') {
    const cols = Math.ceil(Math.sqrt(ps.length)), rowsArr = [];
    for (let i = 0; i < ps.length; i += cols) rowsArr.push(buildChain(ps.slice(i, i + cols), 'v'));
    root = rowsArr.length === 1 ? rowsArr[0] : (function chain(rs) { return rs.length === 1 ? rs[0] : { type: 'split', dir: 'h', ratio: 1 / rs.length, a: rs[0], b: chain(rs.slice(1)) }; })(rowsArr);
  } else throw new Error(`unknown layout: ${name}`);
  tab.root = setParents(root);
  tab.zoom = null;
  tab.layout = name;
  schedule();
}
function spreadEven(n) {
  if (n.type === 'leaf') return 1;
  const a = spreadEven(n.a), b = spreadEven(n.b);
  const ca = countDir(n.a, n.dir), cb = countDir(n.b, n.dir);
  n.ratio = ca / (ca + cb);
  return a + b;
}
function countDir(n, dir) { return n.type === 'leaf' || n.dir !== dir ? 1 : countDir(n.a, dir) + countDir(n.b, dir); }

// ================================================================ windows (tabs) / panes
function tabIndex(t) { return tabs.indexOf(t) + (+opts['base-index'] || 0); }
function paneIndex(p) { return leaves(p.tab.root).indexOf(p) + (+opts['pane-base-index'] || 0); }
function tabName(t) { return t.name || (t.focus ? t.focus.proc : '…'); }

function newTab({ cmd, shellCmd, cwd, name, detached } = {}) {
  const base = cwd || (curPane() ? paneCwd(curPane()) : process.cwd());
  const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: name || null, mru: [], activity: false, sync: null };
  const p = new Pane(W || 80, Math.max(1, (bars.ph > 2 ? bars.ph : (H || 24) - 2) - 1), { cwd: base, cmd, shellCmd });
  attachNewRoot(tab, p);
  tabs.splice(tabs.length ? activeTab + 1 : 0, 0, tab);
  if (!detached) { if (cur() && cur() !== tab) lastTab = cur(); activeTab = tabs.indexOf(tab); }
  schedule();
  return tab;
}
function attachNewRoot(tab, p) {
  const leaf = { type: 'leaf', pane: p, parent: null };
  p.leaf = leaf; p.tab = tab; tab.root = leaf; tab.focus = p; tab.mru = [p];
}
function switchTab(t) {
  const i = tabs.indexOf(t); if (i < 0) return;
  if (i !== activeTab) {
    const old = cur(); if (old && old.focus) sendFocus(old.focus, false);
    lastTab = old; activeTab = i;
    if (t.focus) sendFocus(t.focus, true);
  }
  t.activity = false; schedule();
}
function cycleTab(d) { if (tabs.length) switchTab(tabs[(activeTab + d + tabs.length) % tabs.length]); }
function killTab(t) {
  for (const p of leaves(t.root)) p.dispose();
  const i = tabs.indexOf(t);
  if (i < 0) return;
  tabs.splice(i, 1);
  if (lastTab === t) lastTab = null;
  if (!tabs.length) return quit();
  if (i < activeTab || activeTab >= tabs.length) activeTab = Math.max(0, activeTab - 1);
  schedule();
}
function closeTabAsk(t) {
  const n = leaves(t.root).length;
  if (n > 1) return openConfirm(`Close window "${tabName(t)}" and its ${n} panes?`, 'Close window', () => killTab(t));
  killTab(t);
}
function moveTab(t, d) {
  const i = tabs.indexOf(t), j = clamp(i + d, 0, tabs.length - 1);
  if (i === j) return;
  const active = cur();
  tabs.splice(i, 1); tabs.splice(j, 0, t); activeTab = tabs.indexOf(active);
  schedule();
}

function focusPane(p) {
  if (!p || p.closed) return;
  const tab = p.tab;
  if (tab !== cur()) switchTab(tab);
  if (tab.focus !== p) { if (tab.focus) sendFocus(tab.focus, false); sendFocus(p, true); }
  tab.focus = p;
  tab.mru = [p, ...tab.mru.filter(x => x !== p)];
  if (tab.zoom && tab.zoom !== p) tab.zoom = null;
  schedule();
}
function sendFocus(p, on) { if (p && !p.closed && !p.dead && p.term.modes.sendFocusMode) p.pty.write(on ? '\x1b[I' : '\x1b[O'); }

function splitPane(p, dir, { before = false, size = null, cwd, shellCmd, detached = false, full = false } = {}) {
  if (!p) return;
  const tab = p.tab;
  const target = full ? { leaf: tab.root } : p;
  const r = lastLayout.rects.get(p);
  if (!full && r && ((dir === 'v' && r.w < 9) || (dir === 'h' && r.h < 5))) throw new Error('pane too small to split');
  tab.zoom = null;
  const cols = r ? (dir === 'v' ? Math.floor((r.w - 1) / 2) : r.w) : 40;
  const rows = r ? (dir === 'h' ? Math.floor(r.h / 2) - 1 : r.h - 1) : 12;
  const np = new Pane(cols, rows, { cwd: cwd || paneCwd(p), shellCmd });
  np.tab = tab;
  const old = full ? tab.root : p.leaf;
  const split = { type: 'split', dir, ratio: 0.5, a: null, b: null, parent: null };
  const nl = { type: 'leaf', pane: np, parent: split };
  np.leaf = nl;
  if (!old.parent) tab.root = split; else replaceNode(old, split);
  old.parent = split;
  if (before) { split.a = nl; split.b = old; } else { split.a = old; split.b = nl; }
  if (size) {
    const total = r ? (dir === 'v' ? r.w - 1 : r.h) : 80;
    const n = /%$/.test(size) ? parseFloat(size) / 100 : clamp(parseInt(size, 10) / Math.max(1, total), 0.05, 0.95);
    if (!isNaN(n)) split.ratio = before ? clamp(n, 0.05, 0.95) : clamp(1 - n, 0.05, 0.95);
  }
  if (!detached) focusPane(np); else schedule();
  return np;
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
  if (drag && drag.pane === p) drag = null;
  detachLeaf(p);
  p.closed = true;
  if (!tab.root) {
    const i = tabs.indexOf(tab);
    tabs.splice(i, 1);
    if (lastTab === tab) lastTab = null;
    if (!tabs.length) return quit('empty');
    if (i < activeTab || activeTab >= tabs.length) activeTab = Math.max(0, activeTab - 1);
  }
  try { p.term.dispose(); } catch {}
}
function toggleZoom(p) {
  if (!p) return;
  const tab = p.tab;
  if (leaves(tab.root).length < 2 && !tab.zoom) return;
  const z = tab.zoom === p ? null : p;
  focusPane(p);
  tab.zoom = z;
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
  swapPanes(p, ps[(ps.indexOf(p) + d + ps.length) % ps.length]); focusPane(p);
}
function rotateWindow(tab, down) {
  const ls = []; (function rec(n) { if (n.type === 'leaf') ls.push(n); else { rec(n.a); rec(n.b); } })(tab.root);
  if (ls.length < 2) return;
  const ps = ls.map(l => l.pane);
  const rot = down ? [ps[ps.length - 1], ...ps.slice(0, -1)] : [...ps.slice(1), ps[0]];
  ls.forEach((l, i) => { l.pane = rot[i]; rot[i].leaf = l; });
  schedule();
}
function breakPane(p) {
  if (!p) return;
  if (leaves(p.tab.root).length < 2) throw new Error('pane is already alone in its window');
  detachLeaf(p);
  const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: null, mru: [], activity: false, sync: null };
  attachNewRoot(tab, p);
  tabs.splice(activeTab + 1, 0, tab);
  lastTab = cur();
  activeTab = tabs.indexOf(tab);
  schedule();
}
function respawnPane(p) {
  if (!p.dead) { try { p.pty.kill(); } catch {} }
  p.term.reset();
  p.spawn(null, null);
  schedule();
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
function resizePaneDir(p, dir, n) {
  const want = dir === 'L' || dir === 'R' ? 'v' : 'h';
  let node = p.leaf;
  while (node.parent && node.parent.dir !== want) node = node.parent;
  const sp = node.parent; if (!sp) return;
  const d = lastLayout.divs.find(x => x.node === sp);
  const total = d ? (want === 'v' ? d.w - 1 : d.h) : 80;
  const sign = dir === 'R' || dir === 'D' ? 1 : -1;
  sp.ratio = clamp(sp.ratio + sign * n / Math.max(1, total), 0.05, 0.95);
  schedule();
}

// ================================================================ clipboard
let lastCopied = '';
function copyText(text, { quiet = false } = {}) {
  if (!text) return;
  lastCopied = text;
  if (process.platform === 'darwin') {
    try { const c = spawn('pbcopy', [], { stdio: ['pipe', 'ignore', 'ignore'] }); c.on('error', () => {}); c.stdin.end(text); } catch {}
  }
  out.write('\x1b]52;c;' + Buffer.from(text).toString('base64') + '\x07');
  if (!quiet) flash(`Copied ${text.length} char${text.length === 1 ? '' : 's'}`);
}
function readClipboard() {
  try { if (process.platform === 'darwin') return execFileSync('pbpaste', { encoding: 'utf8', timeout: 1500 }); } catch {}
  try { return execFileSync('xclip', ['-o', '-selection', 'clipboard'], { encoding: 'utf8', timeout: 1500 }); } catch {}
  return lastCopied;
}
function pasteInto(p, text) {
  if (!p || p.closed || p.dead) return;
  if (text == null) text = readClipboard();
  if (!text) return;
  p.scrollTop = null;
  p.pty.write(p.term.modes.bracketedPasteMode ? '\x1b[200~' + text + '\x1b[201~' : text.replace(/\r?\n/g, '\r'));
}

// ================================================================ selection
function ordered(sel) {
  const { a, b } = sel;
  return (a.line < b.line || (a.line === b.line && a.x <= b.x)) ? [a, b] : [b, a];
}
function inSel(p, col, line) {
  const sel = p.sel; if (!sel) return false;
  if (sel.rect) {
    const l0 = Math.min(sel.a.line, sel.b.line), l1 = Math.max(sel.a.line, sel.b.line);
    return line >= l0 && line <= l1 && col >= Math.min(sel.a.x, sel.b.x) && col <= Math.max(sel.a.x, sel.b.x);
  }
  const [s, e] = ordered(sel);
  if (line < s.line || line > e.line) return false;
  if (line === s.line && col < s.x) return false;
  if (line === e.line && col > e.x) return false;
  return true;
}
function selText(p) {
  const sel = p.sel; if (!sel) return '';
  const buf = p.buf;
  if (sel.rect) {
    const l0 = Math.min(sel.a.line, sel.b.line), l1 = Math.max(sel.a.line, sel.b.line);
    const x0 = Math.min(sel.a.x, sel.b.x), x1 = Math.max(sel.a.x, sel.b.x);
    const rows = [];
    for (let l = l0; l <= l1; l++) { const line = buf.getLine(l); rows.push(line ? line.translateToString(true, x0, x1 + 1) : ''); }
    return rows.join('\n');
  }
  const [s, e] = ordered(sel);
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
const isWordCh = ch => !!ch && ch !== ' ' && !String(opts['word-separators'] || '').includes(ch);
function wordAt(p, pos) {
  const line = p.buf.getLine(pos.line); if (!line) return [pos, pos];
  const cell = p.buf.getNullCell();
  const ch = x => { const c = line.getCell(x, cell); return c ? c.getChars() : ''; };
  if (!isWordCh(ch(pos.x))) return [pos, pos];
  let s = pos.x, e = pos.x;
  while (s > 0 && isWordCh(ch(s - 1))) s--;
  while (e < p.term.cols - 1 && isWordCh(ch(e + 1))) e++;
  return [{ x: s, line: pos.line }, { x: e, line: pos.line }];
}
function cellPos(p, r, x, y) {
  const rows = Math.max(1, r.h - 1);
  return { x: clamp(x - r.x, 0, r.w - 1), line: p.top + clamp(y - r.y - 1, 0, rows - 1) };
}
function clearSelections() { for (const t of tabs) for (const p of leaves(t.root)) if (!p.cm) p.sel = null; }
function scrollBy(p, d) {
  const b = p.buf;
  if (p.cm) { p.scrollTop = clamp(p.top + d, 0, b.baseY); cmClampToView(p); schedule(); return; }
  if (b.baseY === 0) { p.scrollTop = null; return; }
  const top = clamp((p.scrollTop == null ? b.baseY : p.scrollTop) + d, 0, b.baseY);
  p.scrollTop = top >= b.baseY ? null : top;
  schedule();
}

// ================================================================ copy mode
function enterCopyMode(p, { pageUp = false } = {}) {
  if (!p || p.dead) return;
  if (!p.cm) {
    const b = p.buf;
    p.cm = { x: b.cursorX, line: b.baseY + b.cursorY, anchor: null, lineMode: false, count: '', search: null };
    p.scrollTop = p.scrollTop == null ? b.baseY : p.scrollTop;
    p.sel = null;
  }
  if (pageUp) copyCmd(p, 'page-up', []);
  schedule();
}
function exitCopyMode(p) { if (!p) return; p.cm = null; p.sel = null; p.scrollTop = null; schedule(); }
const lineStr = (p, l) => { const ln = p.buf.getLine(l); return ln ? ln.translateToString(true) : ''; };
function cmLastLine(p) { return p.buf.baseY + p.term.rows - 1; }
function cmEnsureVisible(p) {
  const rows = p.term.rows, cm = p.cm;
  let top = p.top;
  if (cm.line < top) top = cm.line;
  if (cm.line >= top + rows) top = cm.line - rows + 1;
  p.scrollTop = clamp(top, 0, p.buf.baseY);
}
function cmClampToView(p) {
  const cm = p.cm, top = p.top;
  cm.line = clamp(cm.line, top, top + p.term.rows - 1);
  cmUpdateSel(p);
}
function cmUpdateSel(p) {
  const cm = p.cm;
  if (!cm.anchor) { p.sel = null; return; }
  if (cm.lineMode) {
    const lo = Math.min(cm.anchor.line, cm.line), hi = Math.max(cm.anchor.line, cm.line);
    p.sel = { a: { x: 0, line: lo }, b: { x: p.term.cols - 1, line: hi } };
  } else p.sel = { a: { ...cm.anchor }, b: { x: cm.x, line: cm.line }, rect: !!cm.rect };
}
function cmWordMove(p, kind, spaceOnly) {
  const cm = p.cm;
  const isW = ch => spaceOnly ? (ch && ch !== ' ') : isWordCh(ch);
  let l = cm.line, x = cm.x, s = lineStr(p, l);
  const last = cmLastLine(p);
  const at = () => s[x] || ' ';
  const fwd = () => { if (x + 1 < s.length) { x++; return true; } if (l < last) { l++; s = lineStr(p, l); x = 0; return 'nl'; } return false; };
  const back = () => { if (x > 0) { x--; return true; } if (l > 0) { l--; s = lineStr(p, l); x = Math.max(0, s.length - 1); return 'nl'; } return false; };
  if (kind === 'next') {
    let r;
    while (isW(at()) && (r = fwd()) === true);
    if (r !== 'nl') while (!isW(at()) && fwd());
  } else if (kind === 'end') {
    fwd();
    while (!isW(at()) && fwd());
    while (x + 1 < s.length && isW(s[x + 1])) x++;
  } else {
    back();
    while (!isW(at()) && back());
    while (x > 0 && isW(s[x - 1])) x--;
  }
  cm.line = l; cm.x = x;
}
function cmSearch(p, text, dir) {
  if (!text) return;
  const cm = p.cm;
  cm.search = { text, dir };
  const last = cmLastLine(p);
  const total = last + 1;
  for (let k = 0; k <= total; k++) {
    const l = dir > 0 ? (cm.line + k) % total : (cm.line - k + total) % total;
    const s = lineStr(p, l);
    let idx;
    if (dir > 0) idx = s.indexOf(text, k === 0 ? cm.x + 1 : 0);
    else idx = k === 0 ? (cm.x > 0 ? s.lastIndexOf(text, cm.x - 1) : -1) : s.lastIndexOf(text);
    if (idx >= 0) { cm.line = l; cm.x = idx; return true; }
  }
  flash(`"${text}" not found`);
  return false;
}
function copyCmd(p, cmd, args) {
  const cm = p.cm; if (!cm) return;
  const rows = p.term.rows, last = cmLastLine(p);
  const n = Math.max(1, parseInt(cm.count || '1', 10)); cm.count = '';
  const rep = f => { for (let i = 0; i < n; i++) f(); };
  const len = () => lineStr(p, cm.line).length;
  let viewMoved = false;
  const doCopy = text => { if (text) copyText(text); };
  switch (cmd) {
    case 'cursor-left': rep(() => { cm.x = Math.max(0, cm.x - 1); }); break;
    case 'cursor-right': rep(() => { cm.x = Math.min(p.term.cols - 1, cm.x + 1); }); break;
    case 'cursor-up': rep(() => { cm.line = Math.max(0, cm.line - 1); }); break;
    case 'cursor-down': rep(() => { cm.line = Math.min(last, cm.line + 1); }); break;
    case 'next-word': rep(() => cmWordMove(p, 'next', false)); break;
    case 'next-word-end': rep(() => cmWordMove(p, 'end', false)); break;
    case 'previous-word': rep(() => cmWordMove(p, 'prev', false)); break;
    case 'next-space': rep(() => cmWordMove(p, 'next', true)); break;
    case 'next-space-end': rep(() => cmWordMove(p, 'end', true)); break;
    case 'previous-space': rep(() => cmWordMove(p, 'prev', true)); break;
    case 'start-of-line': cm.x = 0; break;
    case 'end-of-line': cm.x = Math.max(0, len() - 1); break;
    case 'back-to-indentation': { const m = /^\s*/.exec(lineStr(p, cm.line)); cm.x = m[0].length; break; }
    case 'history-top': cm.line = 0; cm.x = 0; break;
    case 'history-bottom': cm.line = p.buf.baseY + p.buf.cursorY; cm.x = Math.max(0, len() - 1); break;
    case 'top-line': cm.line = p.top; break;
    case 'middle-line': cm.line = p.top + Math.floor(rows / 2); break;
    case 'bottom-line': cm.line = p.top + rows - 1; break;
    case 'halfpage-up': case 'halfpage-down': case 'page-up': case 'page-down': case 'scroll-up': case 'scroll-down': {
      const amt = cmd.startsWith('half') ? Math.floor(rows / 2) : cmd.startsWith('page') ? rows : 1;
      const d = (cmd.endsWith('up') ? -1 : 1) * amt * n;
      p.scrollTop = clamp(p.top + d, 0, p.buf.baseY);
      cm.line = clamp(cm.line + d, 0, last);
      cm.line = clamp(cm.line, p.top, p.top + rows - 1);
      viewMoved = true; break;
    }
    case 'begin-selection': cm.anchor = { x: cm.x, line: cm.line }; cm.lineMode = false; cm.rect = false; break;
    case 'select-line': cm.anchor = { x: 0, line: cm.line }; cm.lineMode = true; break;
    case 'select-word': { const [s, e] = wordAt(p, { x: cm.x, line: cm.line }); cm.anchor = s; cm.x = e.x; cm.lineMode = false; break; }
    case 'rectangle-toggle': cm.rect = !cm.rect; if (!cm.anchor) cm.anchor = { x: cm.x, line: cm.line }; break;
    case 'clear-selection': cm.anchor = null; cm.lineMode = false; break;
    case 'other-end': if (cm.anchor) { const a = cm.anchor; cm.anchor = { x: cm.x, line: cm.line }; cm.x = a.x; cm.line = a.line; } break;
    case 'copy-selection': case 'copy-selection-no-clear': cmUpdateSel(p); doCopy(selText(p)); break;
    case 'copy-selection-and-cancel': case 'append-selection-and-cancel': case 'append-selection':
      cmUpdateSel(p); doCopy(selText(p)); if (cmd.endsWith('cancel')) return exitCopyMode(p); break;
    case 'copy-pipe': case 'copy-pipe-and-cancel': case 'copy-pipe-no-clear': {
      cmUpdateSel(p); const t = selText(p); doCopy(t);
      if (args[0] && t) { try { const c = spawn('/bin/sh', ['-c', args[0]], { stdio: ['pipe', 'ignore', 'ignore'] }); c.on('error', () => {}); c.stdin.end(t); } catch {} }
      if (cmd.endsWith('cancel')) return exitCopyMode(p);
      break;
    }
    case 'copy-end-of-line': case 'copy-end-of-line-and-cancel': doCopy(lineStr(p, cm.line).slice(cm.x)); return exitCopyMode(p);
    case 'copy-line': case 'copy-line-and-cancel': doCopy(lineStr(p, cm.line)); return exitCopyMode(p);
    case 'search-forward': case 'search-backward': case 'search-forward-incremental': case 'search-backward-incremental': case 'search-forward-text': case 'search-backward-text': {
      const dir = cmd.startsWith('search-forward') ? 1 : -1;
      if (args[0]) cmSearch(p, args[0], dir);
      else startPrompt(dir > 0 ? 'Search down:' : 'Search up:', '', v => { if (p.cm) { cmSearch(p, v, dir); cmEnsureVisible(p); cmUpdateSel(p); } });
      break;
    }
    case 'search-again': if (cm.search) cmSearch(p, cm.search.text, cm.search.dir); break;
    case 'search-reverse': if (cm.search) { cmSearch(p, cm.search.text, -cm.search.dir); cm.search.dir = -cm.search.dir; } break;
    case 'cancel': return exitCopyMode(p);
    default: throw new Error(`copy-mode command not supported: ${cmd}`);
  }
  if (!viewMoved) cmEnsureVisible(p);
  cmUpdateSel(p);
  schedule();
}

// ================================================================ commands (tmux)
const ALIASES = {
  neww: 'new-window', new: 'new-session', splitw: 'split-window', killp: 'kill-pane', killw: 'kill-window', 'kill-session': 'kill-server',
  next: 'next-window', prev: 'previous-window', last: 'last-window', selectw: 'select-window', selectp: 'select-pane', lastp: 'last-pane',
  resizep: 'resize-pane', swapp: 'swap-pane', breakp: 'break-pane', rotatew: 'rotate-window', selectl: 'select-layout', nextl: 'next-layout',
  prevl: 'previous-layout', renamew: 'rename-window', rename: 'rename-session', confirm: 'confirm-before', display: 'display-message',
  displayp: 'display-panes', lsk: 'list-keys', pasteb: 'paste-buffer', send: 'send-keys', source: 'source-file', set: 'set-option',
  setw: 'set-window-option', show: 'show-options', showw: 'show-window-options', bind: 'bind-key', unbind: 'unbind-key', detach: 'detach-client',
  refresh: 'refresh-client', clearhist: 'clear-history', respawnp: 'respawn-pane', run: 'run-shell', if: 'if-shell', lsw: 'list-windows',
  setenv: 'set-environment', has: 'has-session', start: 'start-server', showmsgs: 'show-messages', killall: 'kill-server', 'choose-window': 'choose-tree',
  'choose-session': 'choose-tree', killses: 'kill-server', movew: 'move-window', swapw: 'swap-window', joinp: 'join-pane', copy: 'copy-mode',
};
const canonCmd = n => ALIASES[n] || n;

// getopt for tmux-style flags: spec like 'hvbdfc:l:p:t:'
function getopt(args, spec) {
  const takes = new Set(), flags = {};
  for (let i = 0; i < spec.length; i++) { if (spec[i + 1] === ':') { takes.add(spec[i]); i++; } }
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i];
    if (typeof a !== 'string' || a === '-' || !a.startsWith('-') || /^-\d/.test(a) && !spec.includes(a[1])) break;
    if (a === '--') { i++; break; }
    for (let j = 1; j < a.length; j++) {
      const f = a[j];
      if (!spec.includes(f)) throw new Error(`unknown flag -${f}`);
      if (takes.has(f)) { flags[f] = j + 1 < a.length ? a.slice(j + 1) : args[++i]; break; }
      flags[f] = true;
    }
  }
  return { flags, rest: args.slice(i) };
}

// tiny subset of tmux formats
function fmt(s, ctx = {}) {
  if (typeof s !== 'string') return s;
  const p = ctx.pane || curPane(), t = (p && p.tab) || cur();
  const vals = {
    pane_current_path: () => paneCwd(p), pane_index: () => p ? paneIndex(p) : '', pane_id: () => p ? '%' + p.id : '',
    pane_title: () => p ? p.title : '', pane_current_command: () => p ? p.proc : '', window_index: () => t ? tabIndex(t) : '',
    window_name: () => t ? tabName(t) : '', session_name: () => sessionName, host: () => os.hostname(), host_short: () => os.hostname().split('.')[0],
    window_panes: () => t ? leaves(t.root).length : 0, window_zoomed_flag: () => t && t.zoom ? 1 : 0, pane_in_mode: () => p && p.cm ? 1 : 0,
  };
  return s
    .replace(/#\{([a-z_]+)\}/g, (m, k) => vals[k] ? String(vals[k]()) : '')
    .replace(/#([WSPIHhD#])/g, (m, k) => ({ W: vals.window_name(), S: sessionName, P: vals.pane_index(), I: vals.window_index(), H: vals.host(), h: vals.host_short(), D: vals.pane_id(), '#': '#' })[k]);
}

function splitTarget(t) {
  // "sess:win.pane" -> {win, pane} (either may be undefined)
  let s = String(t);
  const c = s.lastIndexOf(':');
  let win, pane;
  if (c >= 0) s = s.slice(c + 1);
  const d = s.indexOf('.');
  if (d >= 0) { win = s.slice(0, d); pane = s.slice(d + 1); } else win = s;
  if (c < 0 && d < 0) pane = s; // bare token: caller decides
  return { win: (win || '').replace(/^=/, ''), pane };
}
function windowTarget(t) {
  if (t == null) return cur();
  const s = splitTarget(t).win;
  if (s === '') return cur();
  if (s === '+' || s === 'next') return tabs[(activeTab + 1) % tabs.length];
  if (s === '-' || s === 'previous') return tabs[(activeTab - 1 + tabs.length) % tabs.length];
  if (s === '!' || s === 'last') return lastTab;
  if (s === '^' || s === 'start') return tabs[0];
  if (s === '$' || s === 'end') return tabs[tabs.length - 1];
  if (/^[+-]\d+$/.test(s)) return tabs[((activeTab + parseInt(s, 10)) % tabs.length + tabs.length) % tabs.length];
  if (/^\d+$/.test(s)) return tabs[+s - (+opts['base-index'] || 0)];
  return tabs.find(x => tabName(x) === s) || tabs.find(x => tabName(x).startsWith(s));
}
function paneTarget(t) {
  const tab = cur(); if (!tab) return null;
  if (t == null) return tab.focus;
  const s = splitTarget(t).pane;
  if (s == null || s === '') return tab.focus;
  const ps = leaves(tab.root), i = ps.indexOf(tab.focus);
  if (s === '+') return ps[(i + 1) % ps.length];
  if (s === '-') return ps[(i - 1 + ps.length) % ps.length];
  if (s === '!') return tab.mru[1] || null;
  if (/^%\d+$/.test(s)) return ps.find(p => '%' + p.id === s);
  if (/^\d+$/.test(s)) return ps[+s - (+opts['pane-base-index'] || 0)];
  const dir = { '{left}': 'L', '{right}': 'R', '{up}': 'U', '{down}': 'D', '{up-of}': 'U', '{down-of}': 'D', '{left-of}': 'L', '{right-of}': 'R' }[s];
  if (dir) { focusDir(dir); return tab.focus; }
  return null;
}

function setOption(name, value, flags = {}) {
  if (name.startsWith('@')) {
    if (flags.u) { delete userOpts[name]; return; }
    userOpts[name] = value;
    if (name === '@plugin') plugins.push(value);
    return pluginNote(value);
  }
  const o = C.OPTIONS[name];
  if (!o) throw new Error(`unknown option: ${name}`);
  if (flags.u) { opts[name] = o.def; return; }
  let v = value;
  if (o.type === 'bool') v = C.parseBool(value, opts[name]);
  else if (o.type === 'int') { v = parseInt(value, 10); if (isNaN(v)) throw new Error(`bad number "${value}"`); }
  else if (o.type === 'key') { if (value == null) throw new Error('missing key'); v = /^none$/i.test(value) ? 'None' : K.canon(value); if (!v) throw new Error(`bad key "${value}"`); }
  else if (Array.isArray(o.type)) { if (!o.type.includes(value)) throw new Error(`"${value}" is not one of ${o.type.join('|')}`); }
  else if (o.type === 'style') { C.parseStyle(value); if (flags.a && opts[name]) v = opts[name] + ',' + value; }
  else if (o.type === 'colour') C.colourSgr(value);
  else if (flags.a && opts[name]) v = opts[name] + value;
  if (name === 'synchronize-panes' && !flags.g && cur()) { cur().sync = v; return; }
  opts[name] = v;
  if (!started) return o.effect === false ? 'accepted (no visible effect in tmuse)' : undefined;
  if (/style|status-bg|status-fg/.test(name)) makeTheme();
  if (name === 'mouse') applyMouse();
  if (name === 'status' || name === 'status-position') prevChars = null;
  schedule();
  return o.effect === false ? 'accepted (no visible effect in tmuse)' : undefined;
}
function pluginNote(v) {
  if (/dracula/i.test(v)) { if (started) makeTheme(); return 'plugin: Dracula theme built in'; }
  if (/tpm$/.test(v)) return 'plugin manager: not needed, plugins are built in or ignored';
  if (/tmux-sensible/.test(v)) return 'plugin: tmux-sensible defaults already apply';
  if (/tmux-yank/.test(v)) return 'plugin: copying already goes to the system clipboard';
  if (/vim-tmux-navigator/.test(v)) return 'plugin: not built in, bind C-h/j/k/l to select-pane yourself';
  return 'plugin: not supported, ignored';
}

function bindKey(args) {
  const { flags, rest } = getopt(args, 'nrT:N:');
  if (!rest.length) throw new Error('missing key');
  const keyArg = rest[0];
  const key = typeof keyArg === 'object' && keyArg.semi ? ';' : K.canon(keyArg);
  if (!key) throw new Error(`bad key "${keyArg}"`);
  if (/^(Mouse|Wheel|Double|Triple|SecondClick)/.test(key)) return 'mouse binding: tmuse handles the mouse natively, ignored';
  const table = flags.n ? 'root' : (flags.T || 'prefix');
  let cmds = splitSemis(rest.slice(1));
  if (cmds.length === 1 && cmds[0].length === 1 && typeof cmds[0][0] === 'object' && cmds[0][0].block != null) {
    cmds = C.splitCommands(C.tokenize(cmds[0][0].block)).map(c => c.argv);
  }
  if (!cmds.length) throw new Error('missing command');
  for (const c of cmds) if (!COMMANDS[canonCmd(c[0])]) throw new Error(`unknown command: ${c[0]}`);
  (tables[table] = tables[table] || new Map()).set(key, { cmds, repeat: !!flags.r, text: cmds.map(cmdText).join(' \\; '), note: flags.N });
}
function unbindKey(args) {
  const { flags, rest } = getopt(args, 'anqT:');
  const table = flags.n ? 'root' : (flags.T || 'prefix');
  if (flags.a) { (tables[table] || new Map()).clear(); return; }
  if (!rest.length) throw new Error('missing key');
  const key = typeof rest[0] === 'object' && rest[0].semi ? ';' : K.canon(rest[0]);
  const t = tables[table];
  if ((!t || !t.delete(key)) && !flags.q) return `${key} was not bound`;
}
function splitSemis(argv) {
  const cmds = []; let curc = [];
  for (const a of argv) { if (a && typeof a === 'object' && a.semi) { if (curc.length) cmds.push(curc); curc = []; } else curc.push(a); }
  if (curc.length) cmds.push(curc);
  return cmds;
}

let started = false;
const RUNTIME = new Set(); // commands that need a live UI; no-ops while loading config at startup
function execArgv(argv, ctx = {}) {
  const cmds = canonCmd(argv[0]) === 'bind-key' ? [argv] : splitSemis(argv);
  let msg;
  for (const c of cmds) {
    if (!c.length) continue;
    const name = canonCmd(c[0]);
    const fn = COMMANDS[name];
    if (!fn) throw new Error(`unknown command: ${c[0]}`);
    if (!started && RUNTIME.has(name)) { msg = 'runs at startup only in tmux sessions; skipped'; continue; }
    msg = fn(c.slice(1), ctx) || msg;
  }
  return msg;
}
function runCommandString(s, ctx = {}) {
  try {
    for (const c of C.splitCommands(C.tokenize(s))) execArgv(c.argv, ctx);
  } catch (e) { flash(e.message, 3000); }
}
function runBinding(b, ctx = {}) {
  try { for (const c of b.cmds) execArgv(c, ctx); }
  catch (e) { flash(e.message, 3000); }
  schedule();
}

const COMMANDS = {
  'new-window': a => { const { flags, rest } = getopt(a, 'adkPSc:n:t:F:e:'); newTab({ cwd: flags.c && fmt(flags.c), name: flags.n, shellCmd: rest.length ? rest.join(' ') : null, detached: flags.d }); },
  'new-session': a => { const { flags, rest } = getopt(a, 'AdDEPXc:n:s:t:x:y:F:e:'); if (flags.s) sessionName = flags.s; newTab({ cwd: flags.c && fmt(flags.c), name: flags.n, shellCmd: rest.length ? rest.join(' ') : null }); },
  'split-window': a => {
    const { flags, rest } = getopt(a, 'bdfhIPvZc:e:l:p:t:F:');
    const p = paneTarget(flags.t) || curPane();
    splitPane(p, flags.h ? 'v' : 'h', { before: !!flags.b, size: flags.l || (flags.p ? flags.p + '%' : null), cwd: flags.c && fmt(flags.c, { pane: p }), shellCmd: rest.length ? rest.join(' ') : null, detached: !!flags.d, full: !!flags.f });
  },
  'kill-pane': a => { const { flags } = getopt(a, 'at:'); const p = paneTarget(flags.t) || curPane(); if (flags.a) { for (const q of leaves(p.tab.root)) if (q !== p) closePane(q); } else closePane(p); },
  'kill-window': a => { const { flags } = getopt(a, 'at:'); const t = windowTarget(flags.t); if (flags.a) { for (const x of [...tabs]) if (x !== t) killTab(x); } else if (t) killTab(t); },
  'kill-server': () => quit(),
  'next-window': () => cycleTab(1),
  'previous-window': () => cycleTab(-1),
  'last-window': () => { if (lastTab && tabs.includes(lastTab)) switchTab(lastTab); else throw new Error('no last window'); },
  'select-window': a => {
    const { flags } = getopt(a, 'lnpTt:');
    if (flags.l) return COMMANDS['last-window']([]);
    if (flags.n) return cycleTab(1);
    if (flags.p) return cycleTab(-1);
    const t = windowTarget(flags.t);
    if (!t) throw new Error(`can't find window: ${flags.t}`);
    if (flags.T && t === cur() && lastTab) return switchTab(lastTab);
    switchTab(t);
  },
  'select-pane': a => {
    const { flags } = getopt(a, 'DdeLlMmRUZT:t:');
    if (flags.T != null) { curPane().title = flags.T; return; }
    if (flags.L) return focusDir('L'); if (flags.R) return focusDir('R');
    if (flags.U) return focusDir('U'); if (flags.D) return focusDir('D');
    if (flags.l) return COMMANDS['last-pane']([]);
    if (flags.m || flags.M || flags.e || flags.d) return;
    const p = paneTarget(flags.t); if (p) focusPane(p);
  },
  'last-pane': () => { const t = cur(); if (t.mru[1]) focusPane(t.mru[1]); else throw new Error('no last pane'); },
  'resize-pane': a => {
    const { flags, rest } = getopt(a, 'DLMRTUZx:y:t:');
    const p = paneTarget(flags.t) || curPane();
    if (flags.Z) return toggleZoom(p);
    const n = parseInt(rest[0] || '1', 10) || 1;
    for (const d of ['L', 'R', 'U', 'D']) if (flags[d]) resizePaneDir(p, d, n);
  },
  'swap-pane': a => { const { flags } = getopt(a, 'dDUZs:t:'); const p = curPane(); if (flags.U) swapNext(p, -1); else if (flags.D || !flags.t) swapNext(p, 1); else swapPanes(p, paneTarget(flags.t)); },
  'break-pane': () => breakPane(curPane()),
  'rotate-window': a => { const { flags } = getopt(a, 'DUZt:'); rotateWindow(cur(), !!flags.D); },
  'select-layout': a => {
    const { flags, rest } = getopt(a, 'EnopTt:');
    if (flags.E) { spreadEven(cur().root); return schedule(); }
    if (flags.n) return COMMANDS['next-layout']([]);
    if (flags.p) return COMMANDS['previous-layout']([]);
    applyLayout(cur(), rest[0] || 'tiled');
  },
  'next-layout': () => { const t = cur(); applyLayout(t, LAYOUTS[(LAYOUTS.indexOf(t.layout) + 1) % LAYOUTS.length]); flash(t.layout); },
  'previous-layout': () => { const t = cur(); applyLayout(t, LAYOUTS[(LAYOUTS.indexOf(t.layout) - 1 + LAYOUTS.length) % LAYOUTS.length]); flash(t.layout); },
  'rename-window': a => { const t = cur(); if (a.length) t.name = a.join(' ') || null; else startPrompt('Rename window:', t.name || '', v => { t.name = v.trim() || null; }); },
  'rename-session': a => { if (a.length) sessionName = a.join(' '); else startPrompt('Rename session:', sessionName, v => { sessionName = v.trim() || sessionName; }); },
  'command-prompt': a => {
    const { flags, rest } = getopt(a, '1bFikNTWI:p:t:');
    const tmpl = rest.length ? rest.map(x => typeof x === 'object' && x.block != null ? x.block : x).join(' ') : null;
    const label = flags.p ? flags.p.replace(/,.*/, '') + (flags.p.endsWith(':') ? '' : ':') : ':';
    startPrompt(label, flags.I ? fmt(flags.I) : '', v => runCommandString(tmpl ? tmpl.replace(/%%|%1/g, v) : v));
  },
  'confirm-before': a => {
    const { flags, rest } = getopt(a, 'byc:p:t:');
    const cmd = rest.map(x => typeof x === 'object' && x.block != null ? x.block : x).join(' ');
    const q = flags.p ? fmt(flags.p).replace(/\s*\(y\/n\)\s*$/, '') : `${cmd}?`;
    openConfirm(q, 'Yes', () => runCommandString(cmd));
  },
  'display-message': a => {
    const { flags, rest } = getopt(a, 'aCIlNpvc:d:t:F:');
    const s = rest.length ? fmt(rest.join(' ')) : `[${sessionName}] ${tabIndex(cur())}:${tabName(cur())}, pane ${paneIndex(curPane())} — ${curPane().proc} (${paneCwd(curPane())})`;
    flash(s, flags.d ? +flags.d : undefined);
  },
  'display-panes': () => { overlay = { type: 'panes' }; setTimeout(() => { if (overlay && overlay.type === 'panes') closeOverlay(); }, opts['display-panes-time'] || 1500); schedule(); },
  'list-keys': a => { const { flags } = getopt(a, '1aNP:T:'); openListKeys(flags.T || 'prefix'); },
  'list-windows': () => openChooseTree(),
  'choose-tree': () => openChooseTree(),
  'show-messages': () => openNotes(),
  'copy-mode': a => { const { flags } = getopt(a, 'deHMqSus:t:'); const p = curPane(); if (flags.q) return exitCopyMode(p); enterCopyMode(p, { pageUp: !!flags.u }); },
  'paste-buffer': () => pasteInto(curPane()),
  'send-prefix': a => { const { flags } = getopt(a, '2t:'); const k = flags['2'] ? opts.prefix2 : opts.prefix; if (k && k !== 'None') writeToPanes(K.keyToInput(k)); },
  'send-keys': a => {
    const { flags, rest } = getopt(a, 'FHKlMRXN:c:t:');
    const p = paneTarget(flags.t) || curPane();
    if (flags.X) { if (!p.cm) return; return copyCmd(p, rest[0], rest.slice(1)); }
    if (flags.R) p.term.reset();
    const n = Math.max(1, parseInt(flags.N || '1', 10));
    let s = '';
    for (const k of rest) {
      if (typeof k !== 'string') continue;
      if (flags.l) { s += k; continue; }
      const seq = K.keyToInput(k, p.term.modes.applicationCursorKeysMode);
      s += (seq && (k.length > 1 || seq === k)) ? seq : k;
    }
    for (let i = 0; i < n; i++) { if (!p.dead) p.pty.write(s); }
  },
  'source-file': a => {
    const { flags, rest } = getopt(a, 'nqvF');
    for (const f of rest) {
      const file = f.replace(/^~(?=\/|$)/, os.homedir());
      if (!fs.existsSync(file)) { if (flags.q) continue; throw new Error(`no such file: ${file}`); }
      if (started) { loadFrom(file); }
      else { sourceFile(file); }
    }
  },
  'set-option': (a, ctx) => {
    const { flags, rest } = getopt(a, 'aFgopqsuUwt:');
    if (!rest.length) throw new Error('missing option name');
    const val = rest.length > 1 ? fmt(rest.slice(1).join(' ')) : undefined;
    if (flags.o && (rest[0].startsWith('@') ? userOpts[rest[0]] != null : false)) return;
    try { return setOption(rest[0], val, flags); } catch (e) { if (flags.q) return; throw e; }
  },
  'set-window-option': (a, ctx) => COMMANDS['set-option'](a, ctx),
  'show-options': a => {
    const { flags, rest } = getopt(a, 'AgHpqsvwt:');
    if (rest[0]) { const k = rest[0]; const v = k.startsWith('@') ? userOpts[k] : opts[k]; flash(flags.v ? String(v) : `${k} ${v}`); }
    else openMenu(Object.keys(opts).sort().map(k => ({ label: `${k} ${opts[k] === true ? 'on' : opts[k] === false ? 'off' : opts[k]}`, act: () => {} })), null, null, 'Options');
  },
  'show-window-options': a => COMMANDS['show-options'](a),
  'bind-key': a => bindKey(a),
  'unbind-key': a => unbindKey(a),
  'detach-client': () => detachClient(`detached (from session ${sessionName})`),
  'list-sessions': () => sessionLine(),
  'save-session': () => { saveState().then(() => flash('Session saved')); },
  'refresh-client': () => { prevChars = null; schedule(); },
  'clear-history': () => { const p = curPane(); p.term.clear(); p.scrollTop = null; },
  'respawn-pane': a => { const { flags } = getopt(a, 'kc:e:t:'); const p = curPane(); if (!p.dead && !flags.k) throw new Error('pane is still active (use -k)'); respawnPane(p); },
  'run-shell': a => {
    const { flags, rest } = getopt(a, 'bCEd:c:t:');
    const cmd = rest.join(' ');
    if (/tpm(\/tpm)?['"]?$/.test(cmd)) return 'tpm: not needed, plugins are built in or ignored';
    if (!started) return 'skipped during startup';
    const c = spawn('/bin/sh', ['-c', fmt(cmd)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let o = ''; c.stdout.on('data', d => { o += d; }); c.stderr.on('data', d => { o += d; });
    c.on('close', () => { if (o.trim()) flash(o.trim().split('\n').pop(), 3000); });
    c.on('error', () => {});
  },
  'if-shell': a => {
    const { flags, rest } = getopt(a, 'bFt:');
    const [cond, yes, no] = rest.map(x => typeof x === 'object' && x.block != null ? x.block : x);
    let ok;
    if (flags.F) { const v = fmt(cond); ok = v !== '' && v !== '0'; }
    else { try { execFileSync('/bin/sh', ['-c', fmt(cond)], { stdio: 'ignore', timeout: 3000 }); ok = true; } catch { ok = false; } }
    const pick = ok ? yes : no;
    if (pick) for (const c of C.splitCommands(C.tokenize(pick))) execArgv(c.argv);
  },
  'set-environment': a => { const { flags, rest } = getopt(a, 'Fhgrut:'); if (flags.u || flags.r) delete process.env[rest[0]]; else process.env[rest[0]] = rest[1] || ''; },
  'has-session': () => {}, 'start-server': () => {}, 'lock-server': () => {}, 'lock-session': () => {},
  'clock-mode': () => flash(new Date().toTimeString().slice(0, 8), 3000),
  'swap-window': a => { const { flags } = getopt(a, 'ds:t:'); const t = windowTarget(flags.t); if (t) moveTab(cur(), tabs.indexOf(t) - activeTab); },
  'move-window': a => { const { flags } = getopt(a, 'abdkrs:t:'); if (flags.r) return; const t = windowTarget(flags.t); if (t) moveTab(cur(), tabs.indexOf(t) - activeTab); },
  'join-pane': () => { throw new Error('join-pane is not supported yet (drag a pane header to swap instead)'); },
};
for (const n of ['new-window', 'new-session', 'split-window', 'kill-pane', 'kill-window', 'next-window', 'previous-window', 'last-window', 'select-window', 'select-pane', 'last-pane',
  'resize-pane', 'swap-pane', 'break-pane', 'rotate-window', 'select-layout', 'next-layout', 'previous-layout', 'rename-window', 'command-prompt', 'confirm-before',
  'display-message', 'display-panes', 'list-keys', 'choose-tree', 'list-windows', 'copy-mode', 'paste-buffer', 'send-prefix', 'send-keys', 'clear-history',
  'respawn-pane', 'kill-server', 'detach-client', 'save-session', 'clock-mode', 'swap-window', 'move-window', 'show-messages', 'show-options']) RUNTIME.add(n);

// "C-a |" style hint for a command, from the live key tables
function keyFor(cmdStr) {
  const want = cmdStr.trim();
  for (const [k, b] of tables.root || []) if (b.text === want) return k;
  for (const [k, b] of tables.prefix || []) if (b.text === want) return `${opts.prefix} ${k}`;
  return '';
}

// ================================================================ frame buffer
function allocFrame() {
  const w = out.columns || 80, h = out.rows || 24;
  if (w !== W || h !== H || chars.length !== w * h) { W = w; H = h; prevChars = null; }
  chars = new Array(W * H).fill(' ');
  styles = new Array(W * H).fill('0');
  if (!opts.status) bars = { tab: -1, status: -1, py: 0, ph: H };
  else if (opts['status-position'] === 'top') bars = { tab: 0, status: 1, py: 2, ph: H - 2 };
  else bars = { tab: H - 2, status: H - 1, py: 0, ph: H - 2 };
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
function trunc(s, n) { const a = [...s]; return a.length <= n ? s : (n <= 1 ? a.slice(0, Math.max(0, n)).join('') : a.slice(0, n - 1).join('') + '…'); }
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

// ================================================================ render
function render() {
  renderTimer = null;
  if (quitting || !client) return;
  allocFrame();
  hits = [];
  const tab = cur();
  lastLayout = layoutTab(tab, 0, bars.py, W, bars.ph);
  for (const [p, r] of lastLayout.rects) { p.resize(r.w, r.h - 1); drawPane(p, r, p === tab.focus); }
  for (const d of lastLayout.divs) {
    if (d.dir !== 'v') continue;
    const hot = drag && drag.div && drag.div.node === d.node && drag.mode === 'div';
    const hov = !drag && hover.x === d.pos && hover.y >= d.y && hover.y < d.y + d.h;
    for (let y = d.y; y < d.y + d.h; y++) put(d.pos, y, hot || hov ? '┃' : '│', hot || hov ? TH.dividerHot : TH.divider);
  }
  if (bars.tab >= 0) drawTabBar(bars.tab);
  if (bars.status >= 0) drawStatus(bars.status);
  if (overlay) drawOverlay();
  updateTitle();
  flush();
}
function updateTitle() {
  if (!opts['set-titles'] || !cur()) return;
  const t = `${tabName(cur())} — tmuse`;
  if (t !== lastTitle) { lastTitle = t; out.write(`\x1b]0;${t}\x07`); }
}

function drawTabBar(y) {
  fill(0, y, W, TH.tabbar);
  let x = text(0, y, ` ${sessionName} `, TH.logo) + 1;
  hits.push({ x: 0, y, w: x - 1, kind: 'btn', act: () => openChooseTree(), hint: 'Session — click for window list' });
  tabs.forEach((t, i) => {
    const active = i === activeTab;
    const flagsS = (active ? '*' : t === lastTab ? '-' : '') + (t.zoom ? 'Z' : '');
    const label = ` ${tabIndex(t)}:${trunc(tabName(t), 18)}${flagsS}${!active && t.activity ? ' •' : ''} `;
    const w = len(label) + 2;
    const hov = hovered(x, y, w);
    const st = active ? TH.tabActive : hov ? TH.tabHover : (t.activity ? TH.tabActivity : TH.tabIdle);
    const x0 = x;
    x = text(x, y, label, st);
    const cx = x;
    x = text(x, y, '✕ ', hovered(cx, y, 2) ? TH.btnDanger : st);
    hits.push({ x: x0, y, w: cx - x0, kind: 'tab', tab: t, hint: 'Click: switch · drag: reorder · double-click: rename · middle: close · right: menu' });
    hits.push({ x: cx, y, w: 2, kind: 'btn', act: () => closeTabAsk(t), hint: 'Close window' });
    x += 1;
  });
  text(x, y, ' + ', hovered(x, y, 3) ? TH.btnHover : TH.tabIdle);
  hits.push({ x, y, w: 3, kind: 'btn', act: () => newTab(), hint: `New window  (${keyFor('new-window') || 'new-window'})` });
}

function paneButtons(p) {
  const tab = p.tab, b = [];
  if (p.cm) b.push({ g: '⏎', act: () => exitCopyMode(p), hint: 'Leave copy mode' });
  else if (p.scrollTop != null) b.push({ g: '⤓', act: () => { p.scrollTop = null; schedule(); }, hint: 'Jump to bottom' });
  b.push({ g: tab.zoom === p ? '⤡' : '⤢', act: () => toggleZoom(p), hint: (tab.zoom === p ? 'Unzoom' : 'Zoom') + `  (${keyFor('resize-pane -Z')} · double-click header)` });
  b.push({ g: '│', act: () => splitAt(p, 'v'), hint: `Split right  (${keyFor('split-window -h') || 'split-window -h'})` });
  b.push({ g: '─', act: () => splitAt(p, 'h'), hint: `Split down  (${keyFor('split-window -v') || 'split-window -v'})` });
  b.push({ g: '✕', act: () => closePane(p), hint: 'Close pane', danger: true });
  return b;
}
function splitAt(p, dir) { try { splitPane(p, dir); } catch (e) { flash(e.message); } }

function drawPane(p, r, focused) {
  const tab = p.tab;
  const moving = drag && drag.mode === 'move';
  const dropTarget = moving && drag.pane !== p && inRect(hover.x, hover.y, r.x, r.y, r.w, r.h);
  const hs = dropTarget ? TH.headDrop : (moving && drag.pane === p) ? TH.headDrag : p.cm ? TH.headCopy : focused ? TH.headFocus : TH.head;
  fill(r.x, r.y, r.w, hs);
  const label = dropTarget ? ' ⇄ drop to swap ' : ` ${paneIndex(p)} ${p.proc}${p.title && p.title !== p.proc ? ' · ' + p.title : ''} `;
  const btns = paneButtons(p), bw = btns.length * 3;
  let right = '';
  if (p.cm) right = `COPY [${p.buf.baseY - p.top}/${p.buf.baseY}] `;
  else if (p.scrollTop != null) right = `↑${p.buf.baseY - p.top} `;
  if (tab.sync || (tab.sync == null && opts['synchronize-panes'])) right = 'SYNC ' + right;
  const showBtns = r.w >= bw + 6;
  const room = r.w - (showBtns ? bw : 0) - len(right);
  text(r.x, r.y, trunc(label, Math.max(0, room)), hs);
  if (right && room > 4) text(r.x + r.w - (showBtns ? bw : 0) - len(right), r.y, right, hs);
  if (showBtns) {
    let bx = r.x + r.w - bw;
    for (const b of btns) {
      text(bx, r.y, ` ${b.g} `, hovered(bx, r.y, 3) ? (b.danger ? TH.btnDanger : TH.btnHover) : hs);
      hits.push({ x: bx, y: r.y, w: 3, kind: 'btn', act: b.act, hint: b.hint });
      bx += 3;
    }
  }
  const rows = r.h - 1;
  if (rows <= 0) return;
  const buf = p.buf, top = p.top, cell = buf.getNullCell(), hasSel = !!p.sel;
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
  if (p.scrollTop != null && rows >= 3 && buf.baseY > 0) {
    const total = buf.baseY + rows;
    const th = clamp(Math.round(rows * rows / total), 1, rows);
    const ty = Math.round((top / Math.max(1, buf.baseY)) * (rows - th));
    const sx = r.x + r.w - 1;
    for (let i = 0; i < rows; i++) { const on = i >= ty && i < ty + th; put(sx, r.y + 1 + i, on ? '█' : '│', on ? TH.sbThumb : TH.sbTrack); }
  }
}

function statusButtons() {
  const f = () => curPane();
  return [
    ['+ Window', () => newTab(), `New window  (${keyFor('new-window')})`],
    ['│ Split', () => splitAt(f(), 'v'), `Split right  (${keyFor('split-window -h')})`],
    ['─ Split', () => splitAt(f(), 'h'), `Split down  (${keyFor('split-window -v')})`],
    ['⤢ Zoom', () => toggleZoom(f()), `Zoom / unzoom  (${keyFor('resize-pane -Z')})`],
    ['⎘ Copy', () => (f() && f().cm ? exitCopyMode(f()) : enterCopyMode(f())), `Copy mode — ${opts['mode-keys']} keys  (${keyFor('copy-mode')})`],
    ['✕ Close', () => closePane(f()), 'Close pane'],
    ['? Keys', () => openListKeys('prefix'), `All key bindings — click one to run it  (${keyFor('list-keys')})`],
    ['⏻ Quit', () => confirmQuit(), 'Quit tmuse'],
  ];
}

function drawStatus(y) {
  fill(0, y, W, TH.status);
  if (prompt) {
    const x = text(0, y, ' ' + prompt.label + ' ', TH.prefixOn);
    const vis = trunc(prompt.value, Math.max(4, W - x - 20));
    text(x + 1, y, vis, TH.status);
    prompt.cursorX = Math.min(W - 1, x + 1 + len(vis));
    text(Math.max(prompt.cursorX + 2, W - 17), y, ' Enter ✓  Esc ✕ ', TH.hint);
    return;
  }
  let x = 0;
  if (prefixActive) x = text(0, y, ` ${opts.prefix} `, TH.prefixOn) + 1; else x = 1;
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
  else if (prefixActive) msg = `${opts.prefix} … waiting for key  (? lists keys)`;
  else { const h = hitAt(hover.x, hover.y); if (h && h.hint) msg = h.hint; }
  const avail = W - x - len(clock) - 1;
  if (msg && avail > 3) { msg = trunc(msg, avail); text(W - len(clock) - len(msg) - 1, y, msg, st); }
  text(W - len(clock), y, clock, TH.status);
}

// ================================================================ overlays
function openMenu(items, x, y, title) { overlay = { type: 'menu', items, x, y, title, sel: -1, scroll: 0 }; schedule(); }
function openConfirm(question, yesLabel, yes) {
  openMenu([{ label: yesLabel, act: yes, danger: true, key: 'y' }, { label: 'Cancel', act: () => {}, key: 'n' }], null, null, question);
  overlay.sel = 0;
}
function confirmQuit() {
  const n = tabs.reduce((a, t) => a + leaves(t.root).length, 0);
  openConfirm(`Quit tmuse? ${n} pane${n === 1 ? '' : 's'} will be closed.`, 'Quit', quit);
}
function closeOverlay() { overlay = null; schedule(); }
function openListKeys(table) {
  const t = tables[table] || new Map();
  const pre = table === 'prefix' ? opts.prefix + ' ' : '';
  const items = [{ label: 'Mouse gestures…', act: () => { overlay = { type: 'help' }; } }, { sep: true }];
  const entries = [...t.entries()].sort((a, b) => a[1].text.localeCompare(b[1].text));
  for (const [k, b] of entries) items.push({ label: trunc(b.text, 48), key: pre + k, act: () => runBinding(b) });
  if (table === 'prefix' && tables.root.size) {
    items.push({ sep: true });
    for (const [k, b] of tables.root) items.push({ label: trunc(b.text, 48), key: k, act: () => runBinding(b) });
  }
  openMenu(items, null, null, table === 'prefix' ? `Key bindings (prefix ${opts.prefix}) — click to run` : `Key table ${table}`);
}
function openChooseTree() {
  const items = [];
  tabs.forEach(t => {
    items.push({ label: `${tabIndex(t)}: ${tabName(t)}${t === cur() ? ' (active)' : ''}  — ${leaves(t.root).length} pane(s)`, key: String(tabIndex(t)).slice(-1), act: () => switchTab(t) });
    for (const p of leaves(t.root)) items.push({ label: `   ${paneIndex(p)} ${p.proc}${p.title ? ' · ' + trunc(p.title, 30) : ''}`, act: () => { switchTab(t); focusPane(p); } });
  });
  openMenu(items, null, null, `Session ${sessionName} — choose a window or pane`);
}
function openNotes() {
  const sym = { ok: '✓', info: '•', warn: '!' };
  openMenu(notes.length ? notes.map(n => ({ label: `${sym[n.level]} ${n.where}  ${trunc(n.msg, 70)}`, act: () => {}, danger: n.level === 'warn' })) : [{ label: 'No config messages', act: () => {} }],
    null, null, configFile ? `Config: ${configFile.replace(os.homedir(), '~')}` : 'No config file loaded');
}
function paneMenu(p, x, y) {
  const z = p.tab.zoom === p, multi = leaves(p.tab.root).length > 1;
  const k = c => keyFor(c);
  openMenu([
    { label: 'Copy', key: 'drag', disabled: !p.sel, act: () => copyText(selText(p)) },
    { label: 'Paste', key: k('paste-buffer') || 'middle', act: () => pasteInto(p) },
    { label: p.cm ? 'Leave copy mode' : 'Copy mode', key: k('copy-mode'), act: () => (p.cm ? exitCopyMode(p) : (focusPane(p), enterCopyMode(p))) },
    { sep: true },
    { label: 'Split right', key: k('split-window -h'), act: () => splitAt(p, 'v') },
    { label: 'Split down', key: k('split-window -v'), act: () => splitAt(p, 'h') },
    { label: z ? 'Unzoom' : 'Zoom', key: k('resize-pane -Z'), disabled: !multi && !z, act: () => toggleZoom(p) },
    { label: 'Swap with next', key: k('swap-pane -D'), disabled: !multi, act: () => swapNext(p, 1) },
    { label: 'Next layout', key: k('next-layout'), disabled: !multi, act: () => { focusPane(p); COMMANDS['next-layout']([]); } },
    { label: 'Move to new window', key: k('break-pane'), disabled: !multi, act: () => breakPane(p) },
    { sep: true },
    { label: 'Clear history', act: () => { p.term.clear(); p.scrollTop = null; } },
    { label: 'Respawn pane', act: () => respawnPane(p) },
    { label: 'Close pane', key: k('confirm-before -p "kill-pane #P? (y/n)" kill-pane'), danger: true, act: () => closePane(p) },
  ], x, y);
}
function tabMenu(t, x, y) {
  openMenu([
    { label: 'Rename…', key: keyFor('rename-window'), act: () => { switchTab(t); COMMANDS['rename-window']([]); } },
    { label: 'New window', key: keyFor('new-window'), act: () => newTab() },
    { label: 'Choose window…', key: keyFor('choose-tree -Zw'), act: () => openChooseTree() },
    { sep: true },
    { label: 'Move left', disabled: tabs.indexOf(t) === 0, act: () => moveTab(t, -1) },
    { label: 'Move right', disabled: tabs.indexOf(t) === tabs.length - 1, act: () => moveTab(t, 1) },
    { sep: true },
    { label: 'Close window', key: keyFor('confirm-before -p "kill-window #W? (y/n)" kill-window'), danger: true, act: () => closeTabAsk(t) },
  ], x, y);
}

function drawBox(x, y, w, h, st) {
  put(x, y, '╭', st); fill(x + 1, y, w - 2, st, '─'); put(x + w - 1, y, '╮', st);
  for (let i = 1; i < h - 1; i++) { put(x, y + i, '│', st); fill(x + 1, y + i, w - 2, TH.menu); put(x + w - 1, y + i, '│', st); }
  put(x, y + h - 1, '╰', st); fill(x + 1, y + h - 1, w - 2, st, '─'); put(x + w - 1, y + h - 1, '╯', st);
}
function drawOverlay() {
  if (overlay.type === 'help') return drawHelp();
  if (overlay.type === 'panes') return drawPaneNumbers();
  const m = overlay;
  const lw = Math.max(...m.items.map(i => i.sep ? 0 : len(i.label)), 6);
  const kw = Math.max(0, ...m.items.map(i => i.key ? len(i.key) : 0));
  let w = lw + (kw ? kw + 3 : 0) + 4;
  if (m.title) w = Math.max(w, len(m.title) + 4);
  w = Math.min(w, W);
  const head = m.title ? 2 : 0;
  const vis = Math.max(1, Math.min(m.items.length, H - 2 - head));
  m.vis = vis;
  if (m.sel >= 0) { if (m.sel < m.scroll) m.scroll = m.sel; if (m.sel >= m.scroll + vis) m.scroll = m.sel - vis + 1; }
  m.scroll = clamp(m.scroll, 0, Math.max(0, m.items.length - vis));
  const h = vis + 2 + head;
  let x = m.x == null ? Math.floor((W - w) / 2) : m.x + 1;
  let y = m.y == null ? Math.floor((H - h) / 2) : m.y;
  x = clamp(x, 0, Math.max(0, W - w)); y = clamp(y, 0, Math.max(0, H - h));
  drawBox(x, y, w, h, TH.menuBorder);
  hits.push({ x, y, w, h, kind: 'menubox', overlay: true }); // before items: hitAt searches newest first
  let iy = y + 1;
  if (m.title) {
    text(x + 2, iy, trunc(m.title, w - 4), TH.menuTitle); iy += 2;
    put(x, iy - 1, '├', TH.menuBorder); fill(x + 1, iy - 1, w - 2, TH.menuBorder, '─'); put(x + w - 1, iy - 1, '┤', TH.menuBorder);
  }
  if (m.items.length > vis) {
    const more = `${m.scroll + 1}-${m.scroll + vis}/${m.items.length}`;
    text(x + w - 2 - len(more), y + h - 1, more, TH.menuBorder);
  }
  for (let k = 0; k < vis; k++) {
    const i = m.scroll + k, it = m.items[i], yy = iy + k;
    if (!it) break;
    if (it.sep) { put(x, yy, '├', TH.menuBorder); fill(x + 1, yy, w - 2, TH.menuBorder, '─'); put(x + w - 1, yy, '┤', TH.menuBorder); continue; }
    const sel = i === m.sel && !it.disabled;
    const st = it.disabled ? TH.menuDis : sel ? (it.danger ? TH.btnDanger : TH.menuSel) : it.danger ? TH.menuDanger : TH.menu;
    fill(x + 1, yy, w - 2, st);
    text(x + 2, yy, trunc(it.label, w - 4 - (it.key && kw ? len(it.key) + 2 : 0)), st);
    if (it.key && kw) text(x + w - 2 - len(it.key), yy, it.key, it.disabled ? TH.menuDis : sel ? TH.menuSelKey : TH.menuKey);
    hits.push({ x: x + 1, y: yy, w: w - 2, kind: 'menu', overlay: true, index: i });
  }
}
function drawPaneNumbers() {
  for (const [p, r] of lastLayout.rects) {
    const s = ` ${paneIndex(p)} `, x = r.x + Math.floor((r.w - len(s)) / 2), y = r.y + Math.floor(r.h / 2);
    text(x, y - 1, ' '.repeat(len(s)), TH.panesNum); text(x, y, s, TH.panesNum); text(x, y + 1, ' '.repeat(len(s)), TH.panesNum);
    hits.push({ x: r.x, y: r.y, w: r.w, h: r.h, kind: 'panepick', overlay: true, pane: p });
  }
}
function helpRows() {
  return [
    ['MOUSE', ''],
    ['Click pane', 'focus it'],
    ['Drag in pane', 'select text → copied on release'],
    ['Double / triple click', 'select word / line'],
    ['Middle click', 'paste clipboard'],
    ['Right click', 'pane menu (on a tab: window menu)'],
    ['Wheel', 'scroll history · over the tab bar: switch windows'],
    ['Drag │ or a pane header', 'resize split'],
    ['Drag header sideways', 'drop on another pane to swap'],
    ['Double-click header', 'zoom / unzoom'],
    ['Header ⤢ │ ─ ✕', 'zoom · split right · split down · close'],
    ['Tabs', 'click · drag to reorder · dbl-click rename · middle close'],
    ['Session name (bottom-left)', 'window/pane chooser'],
    ['Shift/Alt + mouse', 'bypass apps that grab the mouse (vim, htop)'],
    ['', ''],
    ['KEYS', ''],
    [`${opts.prefix} ?`, 'every binding (click one to run it)'],
    [`${opts.prefix} :`, 'run any tmux command'],
    [`${opts.prefix} [`, `copy mode (${opts['mode-keys']} keys)`],
  ];
}
function drawHelp() {
  const rows = helpRows();
  const kw = Math.max(...rows.map(r => len(r[0]))) + 2;
  const w = Math.min(W, kw + Math.max(...rows.map(r => len(r[1]))) + 4);
  const h = Math.min(H, rows.length + 4);
  const x = Math.max(0, Math.floor((W - w) / 2)), y = Math.max(0, Math.floor((H - h) / 2));
  drawBox(x, y, w, h, TH.menuBorder);
  text(x + 2, y, ' tmuse help ', TH.menuTitle);
  rows.forEach(([k, v], i) => {
    if (1 + i >= h - 2) return;
    text(x + 2, y + 1 + i, k, !v && k ? TH.menuHead : TH.menuTitle);
    text(x + 2 + kw, y + 1 + i, trunc(v, w - kw - 4), TH.menu);
  });
  text(x + 2, y + h - 2, trunc('click anywhere or press any key to close', w - 4), TH.menuKey);
  hits.push({ x, y, w, h, kind: 'menubox', overlay: true });
}

// ================================================================ flush to terminal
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
  const p = curPane();
  let cx = -1, cy = -1, cs = 0;
  if (prompt && prompt.cursorX != null && bars.status >= 0) { cx = prompt.cursorX; cy = bars.status; cs = 6; }
  else if (!overlay && p && !p.closed) {
    const r = lastLayout.rects.get(p);
    if (r && p.cm) {
      const row = p.cm.line - p.top;
      if (row >= 0 && row < r.h - 1) { cx = r.x + Math.min(p.cm.x, r.w - 1); cy = r.y + 1 + row; cs = 2; }
    } else if (r && p.scrollTop == null && p.cursorVisible) {
      const b = p.buf;
      if (b.cursorY < r.h - 1 && b.cursorX < r.w) { cx = r.x + b.cursorX; cy = r.y + 1 + b.cursorY; cs = p.cursorStyle; }
    }
  }
  if (cx >= 0) {
    if (cs !== lastCursorStyle) { o += `\x1b[${cs} q`; lastCursorStyle = cs; }
    o += `\x1b[${cy + 1};${cx + 1}H\x1b[?25h`;
  }
  o += '\x1b[?2026l';
  out.write(o);
}

// ================================================================ mouse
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
  if (mode === 'none' || p.dead) return;
  if (b & 32) { if (mode === 'drag') { if ((b & 3) === 3) return; } else if (mode !== 'any') return; }
  if (release && mode === 'x10') return;
  const cx = clamp(x - r.x, 0, r.w - 1) + 1, cy = clamp(y - r.y - 1, 0, Math.max(0, r.h - 2)) + 1;
  let seq;
  if (p.sgrMouse) seq = `\x1b[<${b};${cx};${cy}${release ? 'm' : 'M'}`;
  else { const bb = release ? ((b & ~3 & ~32) | 3) : b; seq = '\x1b[M' + String.fromCharCode(32 + bb, 32 + Math.min(cx, 223), 32 + Math.min(cy, 223)); }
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
  try { onPress(btn, b, x, y, lastClick.n); } catch (e) { flash(e.message); }
  schedule();
}

function onPress(btn, b, x, y, n) {
  if (overlay) {
    const h = hitAt(x, y, true);
    if (overlay.type === 'panes') { closeOverlay(); if (h && h.pane) focusPane(h.pane); return; }
    if (overlay.type === 'menu' && h && h.kind === 'menu') { if (btn !== 1) runMenuItem(h.index); return; }
    if (!(h && h.kind === 'menubox' && overlay.type === 'menu')) closeOverlay();
    return;
  }
  if (prompt && y !== bars.status) prompt = null;
  const tab = cur();
  const h = hitAt(x, y);
  if (h && h.kind === 'tab') {
    if (btn === 0) { if (n === 2) { switchTab(h.tab); return COMMANDS['rename-window']([]); } switchTab(h.tab); drag = { type: 'tab', tab: h.tab }; }
    else if (btn === 1) closeTabAsk(h.tab);
    else if (btn === 2) tabMenu(h.tab, x, y);
    return;
  }
  if (h && h.kind === 'btn') { if (btn === 0) h.act(); return; }
  if (y === bars.tab) {
    if (btn === 0 && n === 2) newTab();
    else if (btn === 2 && tab) tabMenu(tab, x, y);
    return;
  }
  if (y === bars.status) return;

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
  if (p.dead && btn === 0) return closePane(p);
  if (p.scrollTop != null && x === r.x + r.w - 1 && btn === 0) { drag = { type: 'sb', pane: p, rect: r }; scrollbarTo(p, r, y); return; }
  if (p !== tab.focus) focusPane(p);
  if (p.cm && btn === 0) { // copy mode: click moves the cursor, drag selects
    const pos = cellPos(p, r, x, y);
    p.cm.x = pos.x; p.cm.line = pos.line; p.cm.anchor = null; p.sel = null;
    if (n === 2) { copyCmd(p, 'select-word', []); return; }
    if (n >= 3) { copyCmd(p, 'select-line', []); return; }
    drag = { type: 'cmsel', pane: p, rect: r, anchor: pos };
    return;
  }
  const bypass = b & 12;
  if (p.mouseMode !== 'none' && !bypass && p.scrollTop == null && !p.cm) {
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
  const top = Math.round(clamp((y - r.y - 1) / Math.max(1, rows - 1), 0, 1) * b.baseY);
  p.scrollTop = top >= b.baseY && !p.cm ? null : top;
  if (p.cm) cmClampToView(p);
}
function resizeDiv(d, x, y) {
  if (d.dir === 'v') { const avail = d.w - 1; if (avail < 8) return; d.node.ratio = clamp(x - d.x, 4, avail - 4) / avail; }
  else { if (d.h < 4) return; d.node.ratio = clamp(y - d.y, 2, d.h - 2) / d.h; }
}
function dragMove(x, y, b) {
  switch (drag.type) {
    case 'sel': return selMove(x, y);
    case 'cmsel': {
      const { pane: p, rect: r, anchor } = drag;
      if (y <= r.y) scrollBy(p, -1); else if (y >= r.y + r.h) scrollBy(p, 1);
      const pos = cellPos(p, r, x, y);
      p.cm.anchor = anchor; p.cm.x = pos.x; p.cm.line = pos.line; p.cm.lineMode = false;
      return cmUpdateSel(p);
    }
    case 'fwd': return sendMouse(drag.pane, drag.rect, b, x, y, false);
    case 'sb': return scrollbarTo(drag.pane, drag.rect, y);
    case 'tab': {
      const h = hitAt(x, y);
      if (y === bars.tab && h && h.kind === 'tab' && h.tab !== drag.tab) {
        const j = tabs.indexOf(h.tab), active = cur();
        tabs.splice(tabs.indexOf(drag.tab), 1); tabs.splice(j, 0, drag.tab);
        activeTab = tabs.indexOf(active);
      }
      return;
    }
    case 'hdr': {
      if (!drag.mode) {
        if (drag.div && y !== drag.sy) drag.mode = 'div';
        else if (drag.pane && (x !== drag.sx || y !== drag.sy)) drag.mode = 'move';
      }
      if (drag.mode === 'div') resizeDiv(drag.div, x, y);
    }
  }
}
function dragEnd(x, y, b) {
  const d = drag; drag = null;
  if (d.type === 'sel') { if (d.pane.sel && !d.pane.closed) copyText(selText(d.pane)); }
  else if (d.type === 'cmsel') { const p = d.pane; if (p.cm && p.cm.anchor && p.sel) { copyText(selText(p)); exitCopyMode(p); } }
  else if (d.type === 'fwd') { if (!d.pane.closed) sendMouse(d.pane, d.rect, b, x, y, true); }
  else if (d.type === 'hdr' && d.mode === 'move') {
    const pr = paneAt(x, y);
    if (pr && pr.pane !== d.pane) { swapPanes(d.pane, pr.pane); focusPane(d.pane); flash('Swapped panes'); }
  }
}
function onWheel(btn, b, x, y) {
  if (btn > 1) return;
  const up = btn === 0;
  if (overlay) {
    if (overlay.type === 'menu' && overlay.vis) { overlay.sel = -1; overlay.scroll = clamp(overlay.scroll + (up ? -3 : 3), 0, Math.max(0, overlay.items.length - overlay.vis)); schedule(); }
    return;
  }
  if (y === bars.tab) return cycleTab(up ? -1 : 1);
  const pr = paneAt(x, y);
  if (!pr || y === pr.rect.y) return;
  const p = pr.pane;
  if (!p.cm && p.mouseMode !== 'none' && !(b & 12) && p.scrollTop == null) return sendMouse(p, pr.rect, b, x, y, false);
  if (!p.cm && p.buf.type === 'alternate') {
    const k = p.term.modes.applicationCursorKeysMode ? (up ? '\x1bOA' : '\x1bOB') : (up ? '\x1b[A' : '\x1b[B');
    p.pty.write(k.repeat(3));
    return;
  }
  scrollBy(p, up ? -3 : 3);
}

// ================================================================ keyboard
function writeToPanes(v) {
  const t = cur(), p = curPane(); if (!p) return;
  const sync = t.sync != null ? t.sync : opts['synchronize-panes'];
  for (const q of sync ? leaves(t.root) : [p]) {
    if (q.closed || q.dead) continue;
    let s = v;
    if (q.term.modes.applicationCursorKeysMode) s = s.replace(/\x1b\[([ABCDHF])/g, '\x1bO$1');
    q.pty.write(s);
  }
}
function forward(v) {
  const p = curPane(); if (!p || p.closed) return;
  if (p.dead) return closePane(p);
  if (p.sel) p.sel = null;
  if (p.scrollTop != null) { p.scrollTop = null; schedule(); }
  writeToPanes(v);
}

function runMenuItem(i) {
  const it = overlay && overlay.items[i];
  if (!it || it.sep || it.disabled) return;
  overlay = null;
  try { it.act(); } catch (e) { flash(e.message, 3000); }
  schedule();
}
function overlayKey(v) {
  if (overlay.type === 'help') return closeOverlay();
  if (overlay.type === 'panes') {
    closeOverlay();
    if (/^\d$/.test(v)) { const p = paneTarget(v); if (p) focusPane(p); }
    return;
  }
  const m = overlay, items = m.items;
  const step = d => {
    for (let k = 0, i = m.sel; k < items.length; k++) {
      i = (i + d + items.length) % items.length;
      if (!items[i].sep && !items[i].disabled) { m.sel = i; return; }
    }
  };
  if (v === '\x1b' || v === 'q' || v === '\x03' || v === K.keyToInput(opts.prefix)) return closeOverlay();
  if (v === '\x1b[A' || v === '\x1bOA' || v === 'k' || v === '\x10') return step(-1), schedule();
  if (v === '\x1b[B' || v === '\x1bOB' || v === 'j' || v === '\t' || v === '\x0e') return step(1), schedule();
  if (v === '\x1b[5~') { m.sel = clamp(m.sel - (m.vis || 10), 0, items.length - 1); return schedule(); }
  if (v === '\x1b[6~') { m.sel = clamp(m.sel + (m.vis || 10), 0, items.length - 1); return schedule(); }
  if (v === '\r' || v === ' ') { if (m.sel >= 0) runMenuItem(m.sel); return; }
  const byKey = items.findIndex(it => it.key === v || (it.key && it.key.endsWith(' ' + v) && it.key.startsWith(opts.prefix)));
  if (byKey >= 0) return runMenuItem(byKey);
}

function startPrompt(label, value, done) { prompt = { label, value: value || '', done }; schedule(); }
function promptKey(v) {
  if (v === '\r') { const p = prompt; prompt = null; p.done(p.value); }
  else if (v === '\x1b' || v === '\x03' || v === '\x07') prompt = null;
  else if (v === '\x7f' || v === '\b') prompt.value = [...prompt.value].slice(0, -1).join('');
  else if (v === '\x15') prompt.value = '';
  else if (v === '\x17') prompt.value = prompt.value.replace(/\S+\s*$/, '');
  else if (!v.startsWith('\x1b')) prompt.value += v.replace(/[\x00-\x1f]/g, '');
  schedule();
}

function onKey(v) {
  if (overlay) return overlayKey(v);
  if (prompt) return promptKey(v);
  const name = K.inputToKey(v);
  const now = Date.now();
  if (repeatUntil > now && name) {
    const b = tables.prefix.get(name);
    if (b && b.repeat) { repeatUntil = now + (+opts['repeat-time'] || 500); return runBinding(b); }
  }
  repeatUntil = 0;
  if (prefixActive) {
    prefixActive = false;
    const b = name && tables.prefix.get(name);
    if (b) { runBinding(b); if (b.repeat) repeatUntil = Date.now() + (+opts['repeat-time'] || 500); }
    else if (name) flash(`${opts.prefix} ${name}: not bound  (${opts.prefix} ? lists keys)`);
    schedule();
    return;
  }
  if (name && (name === opts.prefix || (opts.prefix2 !== 'None' && name === opts.prefix2))) { prefixActive = true; schedule(); return; }
  if (name && tables.root.has(name)) return runBinding(tables.root.get(name));
  const p = curPane();
  if (p && p.cm) {
    const tbl = tables[opts['mode-keys'] === 'vi' ? 'copy-mode-vi' : 'copy-mode'];
    if (opts['mode-keys'] === 'vi' && /^[0-9]$/.test(v) && (v !== '0' || p.cm.count)) { p.cm.count += v; return; }
    const b = name && tbl.get(name);
    if (b) return runBinding(b, { pane: p });
    return;
  }
  forward(v);
}

function onPaste(text) {
  if (prompt) return promptKey(text.replace(/[\r\n]/g, ' '));
  if (overlay) return;
  const p = curPane();
  if (p && p.cm) exitCopyMode(p);
  pasteInto(p, text);
}

// root-table / prefix matching needs single keys; plain printable runs go straight to the pane
function needsSingleKeys() {
  if (prefixActive || overlay || prompt || repeatUntil > Date.now()) return true;
  const p = curPane(); if (p && p.cm) return true;
  for (const k of tables.root.keys()) if ([...k].length === 1) return true;
  return false;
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
      let j = i + 1;
      if (s[j] === '\x1b' && (s[j + 1] === '[' || s[j + 1] === 'O')) j++; // ESC-prefixed (Meta) CSI/SS3
      if (s[j] === '[') {
        let k = j + 1;
        while (k < s.length && !(s.charCodeAt(k) >= 0x40 && s.charCodeAt(k) <= 0x7e)) k++;
        const seq = s.slice(i, k + 1);
        const m = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])$/.exec(seq);
        if (m) onMouse(+m[1], +m[2] - 1, +m[3] - 1, m[4] === 'm');
        else safeKey(seq);
        i = k + 1; continue;
      }
      if (s[j] === 'O' && j + 1 < s.length) { safeKey(s.slice(i, j + 2)); i = j + 2; continue; }
      if (i + 1 < s.length) { const cp = s.codePointAt(i + 1); const n = cp > 0xffff ? 3 : 2; safeKey(s.slice(i, i + n)); i += n; continue; }
      safeKey('\x1b'); i++; continue;
    }
    const code = c.charCodeAt(0);
    if (code < 32 || code === 127 || needsSingleKeys()) { const ch = String.fromCodePoint(s.codePointAt(i)); safeKey(ch); i += ch.length; continue; }
    let j = i;
    while (j < s.length) { const cc = s.charCodeAt(j); if (cc < 32 || cc === 127 || s[j] === '\x1b') break; j++; }
    safeKey(s.slice(i, j)); i = j;
  }
}
function safeKey(v) { try { onKey(v); } catch (e) { flash(e.message, 3000); } }

// ================================================================ lifecycle
function applyMouse() {
  const on = opts.mouse !== false;
  if (on === mouseOn) return;
  mouseOn = on;
  out.write(on ? '\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h' : '\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l');
}
function loadFrom(file) {
  // runtime source-file: reset to defaults, then re-read (like tmux, minus server state)
  const keepSync = tabs.map(t => t.sync);
  cliConfig = file; cliNoConfig = false;
  loadConfig();
  tabs.forEach((t, i) => { t.sync = keepSync[i]; });
  makeTheme(); applyMouse(); prevChars = null; schedule();
  const warn = notes.filter(n => n.level === 'warn').length;
  if (warn) flash(`${warn} config problem(s) — run show-messages`, 3000);
}

function quit(how = 'kill') {
  // how: 'kill' (kill-server / Q: forget saved state) · 'empty' (last pane exited) · 'signal' (keep state)
  if (quitting) return;
  quitting = true;
  if (how !== 'signal') noSave = true;
  const finish = () => {
    for (const t of tabs) for (const p of leaves(t.root)) { p.closed = true; try { p.pty.kill(); } catch {} }
    if (how !== 'signal') { try { fs.unlinkSync(P.statePath(sessionName)); } catch {} }
    if (client) { try { client.sock.end(P.encode('X', { reason: how === 'empty' ? 'exited' : `server exited (session ${sessionName})` })); } catch {} }
    try { fs.unlinkSync(P.socketPath(sessionName)); } catch {}
    setTimeout(() => process.exit(0), 50);
  };
  if (how === 'signal') saveState().catch(() => {}).finally(finish); else finish();
}

function printCheck() {
  const sym = { ok: '\x1b[32m✓\x1b[0m', info: '\x1b[36m•\x1b[0m', warn: '\x1b[33m!\x1b[0m' };
  console.log(configFile ? `config: ${configFile}` : 'config: none found (~/.tmuse.conf, ~/.tmux.conf)');
  for (const n of notes) console.log(`  ${sym[n.level]} ${n.where.padEnd(16)} ${n.msg}`);
  console.log(`\nprefix ${opts.prefix}${opts.prefix2 !== 'None' ? ' / ' + opts.prefix2 : ''} · mouse ${opts.mouse ? 'on' : 'off'} · base-index ${opts['base-index']} · pane-base-index ${opts['pane-base-index']} · mode-keys ${opts['mode-keys']}${plugins.length ? ' · plugins: ' + plugins.join(', ') : ''}`);
  const fmtTable = (name, pre) => [...tables[name]].map(([k, b]) => `  ${(pre + k).padEnd(12)} ${b.repeat ? '(-r) ' : ''}${b.text}`).join('\n');
  console.log(`\nroot bindings (no prefix):\n${fmtTable('root', '') || '  (none)'}`);
}

// ================================================================ client connections
function detachClient(reason, code = 0) {
  if (!client) return;
  const c = client; client = null;
  try { c.sock.end(P.encode('X', { reason, code })); } catch {}
  saveState().catch(() => {});
}
function sessionLine() {
  const n = tabs.reduce((a, t) => a + leaves(t.root).length, 0);
  return `${sessionName}: ${tabs.length} window${tabs.length === 1 ? '' : 's'}, ${n} pane${n === 1 ? '' : 's'} (created ${new Date(createdAt).toLocaleString()})${client ? ' (attached)' : ''}`;
}
function runRemote(m) {
  const argv = m.argv || [];
  const name = canonCmd(argv[0] || '');
  if (name === 'list-sessions') return sessionLine();
  ctxPane = null;
  if (m.pane) for (const t of tabs) for (const p of leaves(t.root)) if (String(p.id) === String(m.pane)) ctxPane = p;
  try {
    if (name === 'display-message') {
      const { flags, rest } = getopt(argv.slice(1), 'aCIlNpvc:d:t:F:');
      if (flags.p) return fmt(rest.join(' ') || flags.F || '', { pane: curPane() });
    }
    if (name === 'show-options' && argv.length > 1) {
      const k = argv[argv.length - 1];
      const v = k.startsWith('@') ? userOpts[k] : opts[k];
      return argv.includes('-v') || argv.includes('-gv') ? String(v) : `${k} ${v === true ? 'on' : v === false ? 'off' : v}`;
    }
    if (name === 'list-windows') return tabs.map(t => `${tabIndex(t)}: ${tabName(t)}${t === cur() ? '*' : ''} (${leaves(t.root).length} panes)`).join('\n');
    if (name === 'list-panes') return leaves(cur().root).map(p => `${paneIndex(p)}: ${p.proc} [${p.term.cols}x${p.term.rows}] %${p.id}${p === cur().focus ? ' (active)' : ''}`).join('\n');
    if (name === 'capture-pane') { const p = curPane(); const b = p.buf; const lines = []; for (let i = argv.includes('-S') ? 0 : b.baseY; i < b.length; i++) lines.push(b.getLine(i).translateToString(true)); return lines.join('\n').replace(/\n+$/, ''); }
    return execArgv(argv, {}) || '';
  } finally { ctxPane = null; schedule(); }
}
COMMANDS['list-panes'] = () => {};
COMMANDS['capture-pane'] = () => {};

function listen() {
  const sockPath = P.socketPath(sessionName);
  try { fs.unlinkSync(sockPath); } catch {}
  const srv = net.createServer(sock => {
    const sd = new StringDecoder('utf8');
    const dec = new P.Decoder((t, body) => {
      try {
        if (t === 'H') {
          const h = JSON.parse(body.toString());
          if (client && client.sock !== sock) { const old = client; client = null; try { old.sock.end(P.encode('X', { reason: 'detached (attached from another terminal)' })); } catch {} }
          client = { sock, cols: h.cols || 80, rows: h.rows || 24, env: h.env || {} };
          mouseOn = null; lastCursorStyle = -1; prevChars = null; lastTitle = '';
          applyMouse(); onClientAttached();
          try { const now = new Date(); fs.utimesSync(sockPath, now, now); } catch {}
          schedule();
        } else if (t === 'I') { if (client && client.sock === sock) onInput(sd.write(body)); }
        else if (t === 'R') { const r = JSON.parse(body.toString()); if (client && client.sock === sock) { client.cols = r.cols; client.rows = r.rows; prevChars = null; schedule(); } }
        else if (t === 'C') {
          const m = JSON.parse(body.toString());
          let res;
          try { res = { ok: true, out: runRemote(m) || '' }; } catch (e) { res = { ok: false, out: e.message }; }
          sock.write(P.encode('D', res));
        }
      } catch (e) { log('message error: ' + (e && e.stack || e)); }
    });
    sock.on('data', c => dec.feed(c));
    sock.on('close', () => { if (client && client.sock === sock) { client = null; saveState().catch(() => {}); } });
    sock.on('error', () => {});
  });
  srv.on('error', e => { log('listen error: ' + e.message); process.exit(1); });
  srv.listen(sockPath, () => { try { fs.chmodSync(sockPath, 0o600); } catch {} });
}
function onClientAttached() {}
function log(msg) { try { process.stderr.write(`[${new Date().toISOString()}] ${msg}\n`); } catch {} }

// ================================================================ save / restore
const RESTORABLE = 'vi vim nvim emacs nano man less more tail top htop btop watch ssh';
function psTable() {
  return new Promise(res => {
    require('child_process').execFile('ps', ['-A', '-o', 'pid=,ppid=,args='], { maxBuffer: 8 << 20 }, (err, stdout) => {
      const m = new Map();
      if (!err) for (const line of stdout.split('\n')) { const r = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); if (r) m.set(+r[1], { ppid: +r[2], args: r[3] }); }
      res(m);
    });
  });
}
function cwdTable(pids) {
  return new Promise(res => {
    if (!pids.length || process.platform !== 'darwin') {
      const m = new Map();
      if (process.platform === 'linux') for (const pid of pids) { try { m.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`)); } catch {} }
      return res(m);
    }
    require('child_process').execFile('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { maxBuffer: 8 << 20 }, (err, stdout) => {
      const m = new Map(); let pid = 0;
      for (const line of (stdout || '').split('\n')) { if (line[0] === 'p') pid = +line.slice(1); else if (line[0] === 'n' && pid) m.set(pid, line.slice(1)); }
      res(m);
    });
  });
}
function restorableCmd(p, procs) {
  if (p.dead) return null;
  const allow = new Set(String(userOpts['@resurrect-processes'] || RESTORABLE).split(/\s+/).map(x => x.replace(/^["'~]|["']$/g, '')));
  const shellPid = p.pty.pid;
  for (const [pid, info] of procs) {
    if (info.ppid !== shellPid) continue;
    const bin = path.basename(info.args.split(/\s+/)[0]);
    if (allow.has(bin)) return info.args;
  }
  return null;
}
function serTree(n, ps) { return n.type === 'leaf' ? { p: ps.indexOf(n.pane) } : { d: n.dir, r: +n.ratio.toFixed(4), a: serTree(n.a, ps), b: serTree(n.b, ps) }; }
function deserTree(n, panes) { return n.p != null ? { type: 'leaf', pane: panes[n.p] } : { type: 'split', dir: n.d, ratio: n.r, a: deserTree(n.a, panes), b: deserTree(n.b, panes) }; }
let saving = false, noSave = false;
async function saveState() {
  if (saving || noSave || !tabs.length || opts['@resurrect'] === 'off') return;
  saving = true;
  try {
    const all = tabs.flatMap(t => leaves(t.root));
    const [procs, cwds] = await Promise.all([psTable(), cwdTable(all.filter(p => !p.dead).map(p => p.pty.pid))]);
    const state = {
      version: 1, name: sessionName, savedAt: Date.now(), active: activeTab,
      windows: tabs.map(t => {
        const ps = leaves(t.root);
        return {
          name: t.name, layout: serTree(t.root, ps), zoom: t.zoom ? ps.indexOf(t.zoom) : -1, focus: ps.indexOf(t.focus),
          panes: ps.map(p => {
            let history = '';
            try { if (p.buf.type === 'normal') history = p.ser.serialize({ scrollback: 2000, excludeModes: true, excludeAltBuffer: true }); } catch {}
            if (history.length > 600000) history = history.slice(-600000);
            return { cwd: p.oscCwd || cwds.get(p.pty.pid) || p.cwd, title: p.title, cmd: restorableCmd(p, procs), history };
          }),
        };
      }),
    };
    if (noSave) return;
    const file = P.statePath(sessionName), tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
  } finally { saving = false; }
}
function restoreState(state) {
  const when = new Date(state.savedAt).toLocaleString();
  for (const w of state.windows) {
    const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: w.name || null, mru: [], activity: false, sync: null };
    const panes = w.panes.map(pd => {
      const cwd = pd.cwd && fs.existsSync(pd.cwd) ? pd.cwd : os.homedir();
      const p = new Pane(serverSize.cols, Math.max(1, serverSize.rows - 3), { cwd, history: pd.history, historyNote: when, startup: pd.cmd });
      p.title = pd.title || ''; p.tab = tab;
      return p;
    });
    tab.root = setParents(deserTree(w.layout, panes));
    tab.focus = panes[w.focus] || panes[0]; tab.mru = [tab.focus];
    tab.zoom = w.zoom >= 0 ? panes[w.zoom] : null;
    tabs.push(tab);
  }
  activeTab = clamp(state.active || 0, 0, tabs.length - 1);
  return when;
}

function applyLayoutFile(file) {
  const L = require('./layoutfile');
  const lay = L.load(file);
  let focusTab = 0;
  lay.windows.forEach((w, wi) => {
    const tab = { id: ++tabSeq, root: null, focus: null, zoom: null, name: w.name || null, mru: [], activity: false, sync: null };
    const panes = w.panes.map(pd => {
      const cwd = pd.cwd && fs.existsSync(pd.cwd) ? pd.cwd : (lay.root && fs.existsSync(lay.root) ? lay.root : os.homedir());
      const p = new Pane(serverSize.cols, Math.max(1, serverSize.rows - 3), { cwd, startup: pd.cmd });
      p.tab = tab;
      return p;
    });
    if (w.tree) tab.root = setParents(deserTree(w.tree, panes));
    else { tab.root = setParents(buildChain(panes, 'v')); if (panes.length > 1) applyLayout(tab, w.layout || 'tiled'); }
    tab.focus = panes.find((p, i) => w.panes[i].focus) || panes[0]; tab.mru = [tab.focus];
    if (w.focus) focusTab = wi;
    tabs.push(tab);
  });
  activeTab = focusTab;
  sessionName = sessionName || lay.name;
  return `Started layout "${lay.name}" (${lay.windows.length} windows)`;
}
COMMANDS['save-layout'] = a => {
  const name = a[0];
  if (!name || !/^[\w.-]+$/.test(name)) throw new Error('usage: save-layout <name>');
  psTable().then(procs => {
    const L = require('./layoutfile');
    const data = {
      windows: tabs.map(t => {
        const ps = leaves(t.root);
        const w = { name: tabName(t) };
        if (ps.length > 1) { if (t.layout) w.layout = t.layout; else w.tree = serTree(t.root, ps); }
        w.panes = ps.map(p => {
          const cmd = (() => { for (const [, i] of procs) if (i.ppid === p.pty.pid) return i.args; return null; })();
          const o = { cwd: (p.oscCwd || paneCwd(p)).replace(os.homedir(), '~') };
          if (cmd) o.cmd = cmd;
          if (p === t.focus && ps.length > 1) o.focus = true;
          return o;
        });
        return w;
      }),
    };
    const f = L.save(name, data);
    flash(`Saved ${f.replace(os.homedir(), '~')} — start it with: tmuse up ${name}`, 4000);
  });
};

// ---------------------------------------------------------------- go
loadConfig();
if (cliCheck) { printCheck(); process.exit(notes.some(n => n.level === 'warn') ? 1 : 0); }
for (const sig of ['SIGTERM', 'SIGHUP']) process.on(sig, () => quit('signal'));
process.on('SIGINT', () => {});
process.on('uncaughtException', e => {
  log('crash: ' + (e && e.stack || e));
  if (client) { try { client.sock.end(P.encode('X', { reason: 'tmuse server crashed: ' + (e && e.message) + ' (see ~/.tmuse/server-' + sessionName + '.log)', code: 1 })); } catch {} }
  saveState().catch(() => {}).finally(() => setTimeout(() => process.exit(1), 100));
});

makeTheme();
setInterval(schedule, 15000).unref();
setInterval(() => { saveState().catch(e => log('save: ' + e.message)); }, 15000);

started = true;
allocFrame();
let startupMsg = null;
{
  let state = null;
  if (restoreMode !== 'no' && !initialCmd && !layoutFile) { try { state = JSON.parse(fs.readFileSync(P.statePath(sessionName), 'utf8')); } catch {} }
  if (state && state.windows && state.windows.length) startupMsg = `Restored session "${sessionName}" from ${restoreState(state)}`;
  else if (layoutFile) startupMsg = applyLayoutFile(layoutFile);
  else newTab({ cmd: initialCmd });
}
listen();
{
  const warn = notes.filter(n => n.level === 'warn').length;
  if (startupMsg) flash(startupMsg, 4000);
  else if (warn) flash(`${configFile.replace(os.homedir(), '~')}: ${warn} problem(s) — ${opts.prefix} : show-messages`, 4000);
  else if (configFile) flash(`loaded ${configFile.replace(os.homedir(), '~')} · prefix ${opts.prefix}`, 2500);
}
