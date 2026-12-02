#!/usr/bin/env node
'use strict';
// tmuse CLI: starts/attaches to session servers (lib/server.js) like tmux does.
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const P = require('./lib/proto');

const SERVER = path.join(__dirname, 'lib', 'server.js');
try { require('node-pty'); } catch (e) {
  console.error(`tmuse: node-pty is not built for this system (${process.platform}-${process.arch}, node ${process.version}).
Build it once with:  cd ${__dirname} && npm rebuild node-pty
(needs python3, make and a C++ compiler — e.g. "sudo apt install build-essential python3")
${e.message.split('\n')[0]}`);
  process.exit(1);
}
const USAGE = `tmuse — tmux-compatible terminal multiplexer with mouse control

usage:
  tmuse                         attach to session "main" (create or restore it if needed)
  tmuse new [-s name] [-d] [-c dir] [--fresh] [command...]
                                new session (-d: don't attach; --fresh: ignore saved state)
  tmuse a [-t name]             attach (default: most recently used session)
  tmuse ls                      list sessions (running and saved)
  tmuse kill-session -t name    kill one session (also forgets its saved state)
  tmuse kill-server             kill every session
  tmuse restore [name]          start a saved session after a reboot or crash
  tmuse up <layout> [-s name]   start a session from ~/.tmuse/layouts/<layout>.yml
  tmuse layouts                 list layout files
  tmuse <tmux-command> [args]   run a command in the current/most recent session,
                                e.g. tmuse split-window -h 'htop'
  tmuse init [--force]          create ~/.tmuse.conf from a commented template
  tmuse init --from-tmux [file] create ~/.tmuse.conf by converting a tmux config (default ~/.tmux.conf)
  tmuse --check [-f file]       show how your config is interpreted

config: ~/.tmuse.conf (or ~/.config/tmuse/tmuse.conf) — tmux-style syntax, separate from tmux.
global options: -f file (config), -n (no config), --prefix C-x

Detach with prefix + d. Sessions keep running in the background.`;

// ---------------------------------------------------------------- argv
let argv = process.argv.slice(2);
const globals = [];
while (argv.length) {
  const a = argv[0];
  if (a === '-h' || a === '--help') { console.log(USAGE); process.exit(0); }
  if (a === '-V' || a === '--version') { console.log('tmuse ' + require('./package.json').version); process.exit(0); }
  if (a === '-f' || a === '--prefix') { globals.push(a, argv[1]); argv = argv.slice(2); continue; }
  if (a === '-n') { globals.push(a); argv.shift(); continue; }
  if (a === '--check') { const r = spawnSync(process.execPath, [SERVER, '--check', ...globals, ...argv.slice(1)], { stdio: 'inherit' }); process.exit(r.status || 0); }
  break;
}

// ---------------------------------------------------------------- helpers
function connect(name) {
  return new Promise((resolve, reject) => {
    const s = net.connect(P.socketPath(name));
    s.once('connect', () => resolve(s));
    s.once('error', reject);
  });
}
async function alive(name) {
  try { const s = await connect(name); s.destroy(); return true; }
  catch { try { fs.unlinkSync(P.socketPath(name)); } catch {} return false; }
}
async function liveSessions() {
  const dir = P.socketDir();
  const out = [];
  for (const n of fs.readdirSync(dir)) {
    if (await alive(n)) { let m = 0; try { m = fs.statSync(path.join(dir, n)).mtimeMs; } catch {} out.push({ name: n, mtime: m }); }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}
function savedSessions() {
  try { return fs.readdirSync(P.stateDir()).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)); } catch { return []; }
}
function request(name, msg) {
  return new Promise(async (resolve, reject) => {
    let s;
    try { s = await connect(name); } catch (e) { return reject(new Error(`no session "${name}"`)); }
    const dec = new P.Decoder((t, body) => { if (t === 'D') { s.end(); resolve(JSON.parse(body.toString())); } });
    s.on('data', c => dec.feed(c));
    s.on('close', () => resolve({ ok: false, out: 'server closed the connection' }));
    s.write(P.encode('C', msg));
  });
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
function die(msg, code = 1) { console.error('tmuse: ' + msg); process.exit(code); }
function insideCheck() { if (process.env.TMUSE && !process.env.TMUSE_NEST) die('sessions should be nested with care, unset $TMUSE to force (or run tmuse commands like "tmuse split-window" instead)'); }

async function startServer(name, { cmd, cwd, restore = 'auto', layout } = {}) {
  const logDir = path.join(process.env.TMUSE_HOME || path.join(os.homedir(), '.tmuse'));
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.openSync(path.join(logDir, `server-${name}.log`), 'a');
  const cols = process.stdout.columns || 80, rows = process.stdout.rows || 24;
  const args = [SERVER, '--server', '-s', name, '--size', `${cols}x${rows}`, '--restore', restore, ...globals];
  if (layout) args.push('--layout', layout);
  if (cmd && cmd.length) args.push('--', ...cmd);
  const env = { ...process.env };
  delete env.TMUSE; delete env.TMUSE_SESSION; delete env.TMUSE_PANE;
  const child = spawn(process.execPath, args, { cwd: cwd || process.cwd(), env, detached: true, stdio: ['ignore', log, log] });
  child.unref();
  for (let i = 0; i < 100; i++) { if (await alive(name)) return; await sleep(50); }
  die(`server for "${name}" did not start; see ${path.join(logDir, `server-${name}.log`)}`);
}

// ---------------------------------------------------------------- attach
function attach(name) {
  return new Promise(async () => {
    insideCheck();
    if (!process.stdin.isTTY || !process.stdout.isTTY) die('attach needs a terminal');
    let sock;
    try { sock = await connect(name); } catch { die(`no session "${name}"`); }
    const out = process.stdout;
    let done = false;
    const finish = (reason, code = 0) => {
      if (done) return; done = true;
      out.write('\x1b[?1004l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[=0;1u\x1b[?7h\x1b[0m\x1b[0 q\x1b[?25h\x1b[?1049l');
      try { process.stdin.setRawMode(false); } catch {}
      if (reason) console.log(`[${reason}]`);
      process.exit(code);
    };
    out.write('\x1b[?1049h\x1b[?7l\x1b[?2004h\x1b[H\x1b[2J');
    process.stdin.setRawMode(true);
    const env = {};
    for (const k of ['TERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION', 'LC_TERMINAL', 'COLORTERM', 'KITTY_WINDOW_ID', 'WEZTERM_PANE', 'GHOSTTY_RESOURCES_DIR']) if (process.env[k]) env[k] = process.env[k];
    sock.write(P.encode('H', { cols: out.columns, rows: out.rows, env, pid: process.pid }));
    process.stdin.on('data', d => sock.write(P.encode('I', d)));
    out.on('resize', () => sock.write(P.encode('R', { cols: out.columns, rows: out.rows })));
    const dec = new P.Decoder((t, body) => {
      if (t === 'O') out.write(body);
      else if (t === 'X') { const m = JSON.parse(body.toString()); finish(m.reason, m.code || 0); }
    });
    sock.on('data', c => dec.feed(c));
    sock.on('close', () => finish('lost server', 1));
    sock.on('error', () => finish('lost server', 1));
    process.on('SIGHUP', () => { sock.destroy(); process.exit(0); });
    process.on('SIGTERM', () => finish('terminated'));
  });
}

// ---------------------------------------------------------------- subcommands
function opt(args, spec, anywhere = false) {
  const flags = {}, rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') { rest.push(...args.slice(i + 1)); break; }
    if ((anywhere || rest.length === 0) && /^--?[a-zA-Z-]+$/.test(a) && spec[a.replace(/^-+/, '')] !== undefined) {
      const k = a.replace(/^-+/, '');
      flags[k] = spec[k] ? args[++i] : true;
      continue;
    }
    rest.push(a);
  }
  return { flags, rest };
}

(async () => {
  const sub = argv[0];
  const args = argv.slice(1);
  if (sub == null) {
    insideCheck();
    const name = 'main';
    if (!(await alive(name))) await startServer(name, { restore: 'auto' });
    return attach(name);
  }
  switch (sub) {
    case 'new': case 'new-session': {
      const { flags, rest } = opt(args, { s: 1, c: 1, d: 0, A: 0, fresh: 0 });
      insideCheck();
      const live = (await liveSessions()).map(s => s.name);
      let name = flags.s;
      if (!name) { let i = 0; while (live.includes(String(i))) i++; name = String(i); }
      if (live.includes(name)) { if (flags.A) return attach(name); die(`duplicate session: ${name}`); }
      await startServer(name, { cmd: rest, cwd: flags.c, restore: flags.fresh ? 'no' : 'auto' });
      if (flags.d) return process.exit(0);
      return attach(name);
    }
    case 'a': case 'at': case 'attach': case 'attach-session': {
      const { flags } = opt(args, { t: 1, d: 0 });
      const live = await liveSessions();
      if (!live.length) die('no sessions (run "tmuse" to start one)');
      const name = flags.t || live[0].name;
      return attach(name);
    }
    case 'ls': case 'list-sessions': {
      const live = await liveSessions();
      for (const s of live) {
        const r = await request(s.name, { argv: ['list-sessions'] }).catch(() => ({ out: s.name }));
        console.log(r.out);
      }
      const saved = savedSessions().filter(n => !live.some(s => s.name === n));
      for (const n of saved) {
        let info = '';
        try { const st = JSON.parse(fs.readFileSync(P.statePath(n), 'utf8')); info = `${st.windows.length} windows, saved ${new Date(st.savedAt).toLocaleString()}`; } catch {}
        console.log(`${n}: (not running — ${info}; "tmuse restore ${n}")`);
      }
      if (!live.length && !saved.length) { console.error('no sessions'); process.exit(1); }
      return process.exit(0);
    }
    case 'kill-server': {
      for (const s of await liveSessions()) await request(s.name, { argv: ['kill-server'] }).catch(() => {});
      return process.exit(0);
    }
    case 'kill-session': {
      const { flags } = opt(args, { t: 1 });
      const live = await liveSessions();
      const name = flags.t || process.env.TMUSE_SESSION || (live[0] && live[0].name);
      if (!name) die('no sessions');
      if (live.some(s => s.name === name)) await request(name, { argv: ['kill-server'] });
      try { fs.unlinkSync(P.statePath(name)); } catch {}
      return process.exit(0);
    }
    case 'restore': {
      const name = args[0] || 'main';
      if (await alive(name)) return attach(name);
      if (!fs.existsSync(P.statePath(name))) die(`no saved state for "${name}" (saved sessions: ${savedSessions().join(', ') || 'none'})`);
      await startServer(name, { restore: 'yes' });
      return attach(name);
    }
    case 'up': {
      const { flags, rest } = opt(args, { s: 1, d: 0 }, true);
      const lname = rest[0];
      if (!lname) die('usage: tmuse up <layout>');
      const file = require('./lib/layoutfile').resolve(lname);
      if (!file) die(`no layout "${lname}" in ~/.tmuse/layouts (try "tmuse layouts")`);
      const name = flags.s || lname;
      if (await alive(name)) return flags.d ? process.exit(0) : attach(name);
      await startServer(name, { layout: file, restore: 'no' });
      return flags.d ? process.exit(0) : attach(name);
    }
    case 'init': {
      const C = require('./lib/config');
      const { flags, rest } = opt(args, { 'from-tmux': 0, force: 0 }, true);
      const target = C.configPaths()[0];
      let text;
      if (flags['from-tmux']) {
        const src = (rest[0] || path.join(os.homedir(), '.tmux.conf')).replace(/^~(?=\/|$)/, os.homedir());
        if (!fs.existsSync(src)) die(`no tmux config at ${src}`);
        text = C.convertTmuxConfig(src);
      } else text = C.TEMPLATE;
      if (fs.existsSync(target)) {
        if (!flags.force) die(`${target.replace(os.homedir(), '~')} already exists (use --force to replace it; a backup is kept)`);
        fs.copyFileSync(target, target + '.bak');
      }
      fs.writeFileSync(target, text);
      console.log(`wrote ${target.replace(os.homedir(), '~')}${flags['from-tmux'] ? ' (converted from your tmux config)' : ''}`);
      const r = spawnSync(process.execPath, [SERVER, '--check', '-f', target], { encoding: 'utf8' });
      console.log((r.stdout || '').split('\n').filter(l => /!|prefix /.test(l)).join('\n'));
      return process.exit(0);
    }
    case 'layouts': {
      const L = require('./lib/layoutfile');
      const list = L.list();
      if (!list.length) console.log(`no layouts yet — create ${L.dir()}/<name>.yml, or run "save-layout <name>" inside tmuse`);
      for (const l of list) console.log(`${l.name.padEnd(16)} ${l.summary}`);
      return process.exit(0);
    }
    default: {
      // any tmux command → current (inside a pane) or most recent session
      const live = await liveSessions();
      let name = process.env.TMUSE_SESSION;
      const ti = argv.indexOf('-t');
      if (ti > 0 && argv[ti + 1] && /^[^:.]+:/.test(argv[ti + 1])) name = argv[ti + 1].split(':')[0];
      if (!name || !live.some(s => s.name === name)) name = live[0] && live[0].name;
      if (!name) die('no running session');
      const r = await request(name, { argv, cwd: process.cwd(), pane: process.env.TMUSE_PANE });
      if (r.out) (r.ok ? console.log : console.error)(r.out);
      return process.exit(r.ok ? 0 : 1);
    }
  }
})();
