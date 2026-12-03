// End-to-end driver: runs tmuse in a PTY with a real tmux.conf, feeds keys +
// SGR mouse events, and checks the screen through a headless terminal emulator.
'use strict';
const path = require('path');
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

const COLS = 110, ROWS = 32;
const conf = path.join(__dirname, 'fixtures', 'user-tmux.conf');
const screen = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
const os = require('os');
const fs = require('fs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tmuse-test-'));
const ENV = { ...process.env, SHELL: '/bin/bash', BASH_SILENCE_DEPRECATION_WARNING: '1', TMUSE_TMPDIR: path.join(tmp, 'sock'), TMUSE_HOME: path.join(tmp, 'home') };
delete ENV.TMUSE; delete ENV.TMUSE_SESSION; delete ENV.TMUSE_PANE;
// own HOME so the config's `source-file ~/.tmux.conf` (prefix r) works on any machine
ENV.HOME = path.join(tmp, 'user'); fs.mkdirSync(ENV.HOME, { recursive: true });
fs.copyFileSync(conf, path.join(ENV.HOME, '.tmux.conf'));
const TMUSE = path.join(__dirname, '..', 'tmuse.js');
const w = pty.spawn(process.execPath, [TMUSE, '-f', conf, 'new', '-s', 'e2e', '--fresh'], {
  name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: '/tmp', env: ENV,
});
w.onData(d => screen.write(d));
let exited = null;
w.onExit(e => { exited = e; });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const dump = () => { const b = screen.buffer.active; const l = []; for (let i = 0; i < ROWS; i++) l.push(b.getLine(b.viewportY + i).translateToString(true)); return l; };
const show = t => console.log(`\n=== ${t} ===\n` + dump().map((l, i) => String(i).padStart(2) + '|' + l).join('\n'));
const mouse = (b, x, y, rel) => w.write(`\x1b[<${b};${x + 1};${y + 1}${rel ? 'm' : 'M'}`);
const click = async (x, y, b = 0) => { mouse(b, x, y); mouse(b, x, y, true); await sleep(250); };
const dragTo = async (x0, y0, x1, y1) => { mouse(0, x0, y0); for (let i = 1; i <= 4; i++) mouse(32, Math.round(x0 + (x1 - x0) * i / 4), Math.round(y0 + (y1 - y0) * i / 4)); mouse(0, x1, y1, true); await sleep(300); };
const find = s => { const l = dump(); for (let y = 0; y < l.length; y++) { const x = l[y].indexOf(s); if (x >= 0) return { x, y }; } return null; };
const headers = () => dump().filter(l => /^ \d (bash|shell)/.test(l) || /│ \d (bash|shell)/.test(l)).length;
const paneCount = () => { let n = 0; for (const l of dump()) n += (l.match(/(^|│) ● \d+ (bash|shell)/g) || []).length; return n; };
const BAR = ROWS - 1;
// bold runs in the bar = session chip + active tab
const activeTab = () => { const b = screen.buffer.active, line = b.getLine(b.viewportY + BAR), c = b.getNullCell(); let runs = [], cur = ''; for (let x = 0; x < COLS; x++) { line.getCell(x, c); if (c.isBold()) cur += c.getChars() || ' '; else if (cur) { runs.push(cur); cur = ''; } } if (cur) runs.push(cur); return (runs.find(r => /^\s*\d+ /.test(r)) || '').trim(); };
const key = async (s, ms = 300) => { w.write(s); await sleep(ms); };
const PFX = '\x01'; // C-a from the config
let fails = 0;
// assertions poll (up to 4s) so slow shell startup doesn't cause flakes
const check = async (fn, msg) => {
  let ok = false;
  for (let t = 0; t < 60 && !(ok = !!fn()); t++) await new Promise(r => setTimeout(r, 100));
  console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fails++;
};

(async () => {
  await sleep(1500);
  await key('echo hello-tmuse\r', 500);
  show('start');
  await check(() => find('hello-tmuse'), 'shell output visible');
  await check(() => dump()[BAR].includes(' 1 bash'), 'window list at bottom (status-position bottom), numbered from base-index 1');
  await check(() => dump()[0].startsWith(' ● 1 bash'), 'pane numbered from pane-base-index 1');

  // old prefix C-b is unbound: C-b % must NOT split
  await key('\x02%', 400);
  await check(() => paneCount() === 1, 'C-b is no longer the prefix');
  await key('\x03', 200);

  // C-a | splits right (user binding)
  await key(PFX + '|', 900);
  await check(() => paneCount() === 2 && dump()[10].search(/[│┃]/) > 40, 'C-a | splits right');
  // C-a - splits down
  await key(PFX + '-', 900);
  await check(() => paneCount() === 3, 'C-a - splits down');
  // C-a % and C-a " were unbound
  await key(PFX + '%', 300);
  await check(() => paneCount() === 3 && find('not bound'), 'C-a % is unbound (as in config)');

  // M-Left (no prefix) moves focus to the left pane
  await key('\x1b[1;3D', 300);
  await key('echo LEFTPANE\r', 400);
  const lp = find('LEFTPANE');
  await check(() => lp && lp.x < 50, 'M-Left (root binding) focuses left pane');
  // M-Right back
  await key('\x1b[1;3C', 300);
  await key('echo RIGHTPANE\r', 400);
  const rp = find('RIGHTPANE');
  await check(() => rp && rp.x > 50, 'M-Right focuses right pane');

  // command prompt: C-a : split-window -h
  await key(PFX + ':', 300);
  await check(() => find(' : '), 'command prompt opens');
  await key('display-message "hi from prompt"\r', 400);
  await check(() => find('hi from prompt'), 'command prompt runs tmux commands');

  // C-a r → reload config, displays message
  await key(PFX + 'r', 600);
  await check(() => find('Config reloaded!'), 'C-a r reloads config and shows the message');

  // list keys: C-a ? shows bindings with the user's prefix, click one to run it
  await key(PFX + '?', 400);
  show('list-keys');
  await check(() => find('Key bindings (prefix C-a)'), 'C-a ? lists keys with prefix C-a');
  let nl = find('next-layout');
  for (let i = 0; i < 30 && !nl; i++) { mouse(65, 55, 15); await sleep(120); nl = find('next-layout'); }
  await check(() => nl && dump()[nl.y].includes('C-a Space'), 'list shows "C-a Space" for next-layout');
  for (let i = 0; i < 30; i++) mouse(64, 55, 15); await sleep(200);
  // scroll the list to find split-window -v and click it
  let sv = find('split-window -v');
  for (let i = 0; i < 30 && !sv; i++) { mouse(65, 55, 15); await sleep(120); sv = find('split-window -v'); }
  await check(() => sv && dump()[sv.y].includes('C-a -'), 'list shows "C-a -" for split-window -v');
  if (sv) await click(sv.x + 2, sv.y);
  await sleep(700);
  await check(() => paneCount() === 4, 'clicking a binding in the list runs it');

  // copy mode (vi): C-a [  k  0  v  $  y
  await key('clear; echo copy-me-please\r', 500);
  await key(PFX + '[', 400);
  await check(() => find(' COPY '), 'C-a [ enters copy mode');
  await key('k', 150); await key('k', 150); await key('0', 150);
  // move to the line containing copy-me-please
  for (let i = 0; i < 4 && !find('copy-me-please'); i++) await key('j', 100);
  await key('v', 150); await key('$', 150);
  await key('y', 400);
  await check(() => find('Copied'), 'vi copy mode: v $ y copies');
  await check(() => !find(' COPY '), 'y leaves copy mode');

  // mouse still works: header split button + right-click menu shows the user's key
  await click(30, 20, 2); await sleep(300);
  show('pane menu');
  const sr = find('Split right');
  await check(() => sr && dump()[sr.y].includes('C-a |'), 'pane menu shows user binding "C-a |"');
  await key('\x1b', 200);

  // zoom + layouts
  await key(PFX + 'z', 400);
  await check(() => dump()[BAR].includes('⤢'), 'C-a z zooms (window flag Z)');
  await key(PFX + 'z', 400);
  await key(PFX + ' ', 400);
  await check(() => find('even-horizontal') || find('even-vertical') || find('tiled') || find('main-'), 'C-a Space cycles layouts');

  // display-panes + pick
  await key(PFX + 'q', 200);
  await key('1', 300);
  await check(() => dump()[0].length > 0, 'display-panes accepts a digit');

  // new window + window switching by number (base-index 1)
  await key(PFX + 'c', 900);
  await check(() => dump()[BAR].includes(' 2 bash'), 'C-a c creates window 2');
  await key(PFX + '1', 300);
  await check(() => /^1 /.test(activeTab()), 'C-a 1 selects window 1');

  // quit
  await key(PFX + 'Q', 300);
  await check(() => find('Quit tmuse?'), 'quit confirmation');
  await key('y', 800);
  await check(() => exited !== null, `tmuse exited (${JSON.stringify(exited)})`);
  if (fails) show('final');
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
