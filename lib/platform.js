'use strict';
// OS-specific helpers (macOS + Linux; other Unixes get the Linux paths).
const fs = require('fs');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const isMac = process.platform === 'darwin';
const whichCache = new Map();
function which(bin) {
  if (whichCache.has(bin)) return whichCache.get(bin);
  let found = null;
  for (const d of (process.env.PATH || '/usr/bin:/bin').split(':')) {
    const f = path.join(d || '.', bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) { found = f; break; } } catch {}
  }
  whichCache.set(bin, found);
  return found;
}

// clipboard helpers in order of preference; OSC 52 (sent by the caller) covers SSH/headless
function copyCommands() {
  if (isMac) return [['pbcopy', []]];
  const c = [];
  if (process.env.WAYLAND_DISPLAY) c.push(['wl-copy', []]);
  if (process.env.DISPLAY) c.push(['xclip', ['-selection', 'clipboard', '-in']], ['xsel', ['--clipboard', '--input']]);
  return c;
}
function pasteCommands() {
  if (isMac) return [['pbpaste', []]];
  const c = [];
  if (process.env.WAYLAND_DISPLAY) c.push(['wl-paste', ['--no-newline']]);
  if (process.env.DISPLAY) c.push(['xclip', ['-selection', 'clipboard', '-out']], ['xsel', ['--clipboard', '--output']]);
  return c;
}
function clipboardCopy(text) {
  for (const [bin, args] of copyCommands()) {
    if (!which(bin)) continue;
    try {
      const c = spawn(bin, args, { stdio: ['pipe', 'ignore', 'ignore'], detached: !isMac });
      c.on('error', () => {}); c.stdin.on('error', () => {}); c.stdin.end(text); if (!isMac) c.unref();
      return true;
    } catch {}
  }
  return false;
}
function clipboardPaste() {
  for (const [bin, args] of pasteCommands()) {
    if (!which(bin)) continue;
    try { return execFileSync(bin, args, { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }); } catch {}
  }
  return null;
}
function openExternal(target) {
  const bin = isMac ? 'open' : ['xdg-open', 'gio', 'wslview'].find(which);
  if (!bin || (!isMac && !which(bin))) return false;
  const args = bin === 'gio' ? ['open', target] : [target];
  try { const c = spawn(bin, args, { stdio: 'ignore', detached: true }); c.on('error', () => {}); c.unref(); return true; } catch { return false; }
}
function desktopNotify(title, body) {
  if (isMac) { execFile('osascript', ['-e', `display notification ${JSON.stringify(body)} with title ${JSON.stringify(title)}`], () => {}); return true; }
  if (which('notify-send')) { execFile('notify-send', ['-a', 'tmuse', title, body], () => {}); return true; }
  return false;
}
function defaultShell() {
  const s = process.env.SHELL;
  if (s && fs.existsSync(s)) return s;
  for (const c of isMac ? ['/bin/zsh', '/bin/bash', '/bin/sh'] : ['/bin/bash', '/usr/bin/bash', '/usr/bin/zsh', '/bin/sh']) if (fs.existsSync(c)) return c;
  return '/bin/sh';
}
// current working directory of a process (Linux: /proc, macOS: lsof)
function procCwd(pid) {
  try {
    if (fs.existsSync(`/proc/${pid}/cwd`)) return fs.readlinkSync(`/proc/${pid}/cwd`);
    if (!which('lsof')) return null;
    const s = execFileSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] });
    const m = /^n(.+)$/m.exec(s);
    return m ? m[1] : null;
  } catch { return null; }
}
function procCwds(pids, cb) {
  const m = new Map();
  if (!pids.length) return cb(m);
  if (fs.existsSync('/proc/self/cwd')) { for (const pid of pids) { try { m.set(pid, fs.readlinkSync(`/proc/${pid}/cwd`)); } catch {} } return cb(m); }
  if (!which('lsof')) return cb(m);
  execFile('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')], { maxBuffer: 8 << 20 }, (err, stdout) => {
    let pid = 0;
    for (const line of (stdout || '').split('\n')) { if (line[0] === 'p') pid = +line.slice(1); else if (line[0] === 'n' && pid) m.set(pid, line.slice(1)); }
    cb(m);
  });
}
// pid -> {ppid, args}
function processTable(cb) {
  execFile('ps', ['-A', '-o', 'pid=,ppid=,args='], { maxBuffer: 16 << 20 }, (err, stdout) => {
    const m = new Map();
    if (!err) for (const line of stdout.split('\n')) { const r = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line); if (r) m.set(+r[1], { ppid: +r[2], args: r[3] }); }
    cb(m);
  });
}

module.exports = { isMac, which, clipboardCopy, clipboardPaste, openExternal, desktopNotify, defaultShell, procCwd, procCwds, processTable };
