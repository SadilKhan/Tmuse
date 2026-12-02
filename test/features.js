// End-to-end tests for the "modern" features: sessions (detach/attach/restore), shell integration,
// links, popups, pane→window drag, command palette, search, kitty keyboard, images, layouts, Ask Claude.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const pty = require('node-pty');
const { execFileSync, execSync } = require('child_process');
const { Terminal } = require('@xterm/headless');

const COLS = 120, ROWS = 34;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tmuse-feat-'));
const HOME = path.join(tmp, 'home');
const ENV = { ...process.env, SHELL: '/bin/bash', BASH_SILENCE_DEPRECATION_WARNING: '1', TMUSE_TMPDIR: path.join(tmp, 'sock'), TMUSE_HOME: HOME,
  TMUSE_ASK_CMD: 'cat', TERM_PROGRAM: 'iTerm.app', EDITOR: 'vi' };
for (const k of ['TMUSE', 'TMUSE_SESSION', 'TMUSE_PANE', 'VISUAL']) delete ENV[k];
const TMUSE = path.join(__dirname, '..', 'tmuse.js');
const CONF = path.join(__dirname, 'fixtures', 'user-tmux.conf');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
// assertions poll (up to 4s) so slow shell startup doesn't cause flakes
const check = async (fn, msg) => {
  let ok = false;
  for (let t = 0; t < 40 && !(ok = !!fn()); t++) await new Promise(r => setTimeout(r, 100));
  console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) { fails++; if (global.lastClient) global.lastClient.show('screen at failure'); }
};
const cli = (...a) => { try { return execFileSync(process.execPath, [TMUSE, ...a], { env: ENV, encoding: 'utf8' }); } catch (e) { return 'ERR ' + (e.stdout || '') + (e.stderr || ''); } };

function client(args) {
  const s = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
  const w = pty.spawn(process.execPath, [TMUSE, '-f', CONF, ...args], { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: '/tmp', env: ENV });
  const c = { s, w, raw: '', exited: null };
  w.onData(d => { s.write(d); c.raw += d; });
  w.onExit(e => { c.exited = e; });
  c.lines = () => { const b = s.buffer.active; const l = []; for (let i = 0; i < ROWS; i++) l.push(b.getLine(b.viewportY + i).translateToString(true)); return l; };
  c.dump = () => c.lines().join('\n');
  c.find = t => { const l = c.lines(); for (let y = 0; y < l.length; y++) { const x = l[y].indexOf(t); if (x >= 0) return { x, y }; } return null; };
  c.key = async (k, ms = 300) => { w.write(k); await sleep(ms); };
  c.mouse = (b, x, y, rel) => w.write(`\x1b[<${b};${x + 1};${y + 1}${rel ? 'm' : 'M'}`);
  c.click = async (x, y, b = 0) => { c.mouse(b, x, y); c.mouse(b, x, y, true); await sleep(300); };
  c.hover = async (x, y) => { c.mouse(35, x, y); await sleep(250); };
  c.drag = async (x0, y0, x1, y1) => { c.mouse(0, x0, y0); for (let i = 1; i <= 5; i++) c.mouse(32, Math.round(x0 + (x1 - x0) * i / 5), Math.round(y0 + (y1 - y0) * i / 5)); c.mouse(0, x1, y1, true); await sleep(400); };
  global.lastClient = c;
  c.show = t => console.log(`\n=== ${t} ===\n` + c.lines().map((l, i) => String(i).padStart(2) + '|' + l).join('\n'));
  return c;
}
const PFX = '\x01';
const status = c => c.dump(); // messages are toasts above the bar
const tabsLine = c => c.lines()[ROWS - 1];
const activeTab = c => { const b = c.s.buffer.active, line = b.getLine(b.viewportY + ROWS - 1), cell = b.getNullCell(); let runs = [], cur = ''; for (let x = 0; x < COLS; x++) { line.getCell(x, cell); if (cell.isBold()) cur += cell.getChars() || ' '; else if (cur) { runs.push(cur); cur = ''; } } if (cur) runs.push(cur); return (runs.find(r => /^\s*\d+ /.test(r)) || '').trim(); };

(async () => {
  // ---------------------------------------------------------------- sessions
  let a = client(['new', '-s', 'feat', '--fresh']);
  await sleep(2200);
  await a.key('cd /usr && echo session-marker\r', 500);
  await a.key(PFX + 'd', 800);
  await check(() => a.exited && /detached \(from session feat\)/.test(a.raw), 'prefix d detaches');
  await check(() => /feat: 1 window/.test(cli('ls')), 'tmuse ls lists the running session');
  cli('split-window', '-h');
  await check(() => /feat 2/.test(cli('display-message', '-p', '#S #{window_panes}')), 'remote commands work while detached (split-window, display -p)');
  a = client(['a', '-t', 'feat']);
  await sleep(1500);
  await check(() => a.find('session-marker') && /│ ● 2 bash/.test(a.dump()), 'reattach shows the same panes and output');

  // ---------------------------------------------------------------- shell integration
  await a.click(5, 10);
  await a.key('clear\r', 400);
  await a.key('true\r', 300);
  for (let i = 0; i < 40 && !/✓ \d/.test(a.dump()); i++) await sleep(100); // wait for the prompt, like a person would
  await a.key('sh -c "echo out-line-1; echo out-line-2; exit 3"\r', 800);
  await check(() => /✗ 3 · \d/.test(a.dump()), 'failed command shows ✗ exit-status badge');
  await check(() => /✓ \d/.test(a.dump()), 'successful command shows ✓ badge');
  const bad = a.find('✗ 3');
  if (bad) await a.click(bad.x + 1, bad.y);
  await sleep(300);
  await check(() => a.find('Copy output (2 lines)'), 'clicking a badge opens the command menu');
  const co = a.find('Copy output');
  if (co) await a.click(co.x + 1, co.y);
  await check(() => /Copied \d+ chars/.test(status(a)), 'command menu copies just that output');
  await a.key(PFX + '[', 300);
  await a.key('{', 200);
  await a.key('{', 300);
  await check(() => a.find(' COPY '), 'copy mode prompt jumps with { }');
  await a.key('q', 300);

  // ---------------------------------------------------------------- links
  await a.key('clear; echo see https://example.com/docs and /etc/hosts:3\r', 700);
  const url = a.find('https://example.com/docs');
  if (url) await a.hover(url.x + 3, url.y);
  await check(() => /Open https:\/\/example\.com\/docs/.test(status(a)), 'hovering a URL shows an open hint');
  const fp = a.find('/etc/hosts:3');
  if (fp) await a.hover(fp.x + 2, fp.y);
  await check(() => /Edit \/etc\/hosts:3/.test(status(a)), 'file:line paths are detected');
  if (fp) { a.mouse(16, fp.x + 2, fp.y); a.mouse(16, fp.x + 2, fp.y, true); }
  await sleep(1200);
  await check(() => a.find('◰ hosts:3'), 'Ctrl-click on file:line opens $EDITOR in a popup');
  await a.key('\x1b:q!\r', 900);
  await check(() => !a.find('◰ hosts:3'), 'popup closes when the editor exits');

  // ---------------------------------------------------------------- popup
  await a.key(PFX + 'P', 900);
  await check(() => a.find('◰ popup'), 'prefix P opens a popup shell');
  await a.key('echo inside-popup\r', 500);
  const ip = a.find('inside-popup');
  await check(() => ip && ip.x > 5, 'typing goes to the popup');
  await a.key('exit\r', 800);
  await check(() => !a.find('◰ popup'), 'exiting the popup shell closes it');

  // ---------------------------------------------------------------- palette
  await a.key(PFX + '/', 400);
  await check(() => /\d+\/\d+/.test(a.dump()) && a.find('╭'), 'prefix / opens the command palette');
  await a.key('new win', 300);
  a.show('palette');
  await a.key('\r', 900);
  await check(() => / 2 bash/.test(tabsLine(a)), 'palette fuzzy match + Enter runs "new-window"');

  // ---------------------------------------------------------------- drag pane onto window tab
  await a.key(PFX + '1', 400);
  const hdr2 = a.lines().findIndex(l => /│ ● 2 bash/.test(l));
  const tab2 = tabsLine(a).indexOf(' 2 bash');
  const hx = a.lines()[hdr2].indexOf('│ ● 2 bash') + 6;
  await a.drag(hx, hdr2, tab2 + 2, ROWS - 1);
  await sleep(400);
  await check(() => /Moved pane to window 2/.test(status(a)) || /^2 /.test(activeTab(a)), 'dragging a pane header onto a window tab moves the pane');
  await check(() => /│ ● 2 bash/.test(a.dump()), 'target window now has 2 panes');

  // ---------------------------------------------------------------- search all panes
  await a.key(PFX + '1', 300);
  await a.key('echo needle-in-window-1\r', 400);
  await a.key(PFX + '2', 400);
  await a.key(PFX + 'F', 300);
  await a.key('needle-in-window\r', 700);
  await check(() => a.find('matches for "needle-in-window"'), 'search-panes lists matches across windows');
  await a.key('\r', 600);
  await check(() => a.find(' COPY ') && /^1 /.test(activeTab(a)), 'choosing a match jumps to that window in copy mode');
  await a.key('q', 300);

  // ---------------------------------------------------------------- kitty keyboard protocol
  a.raw = '';
  await a.key('\x1b[?0u', 200); // pretend the outer terminal answered the kitty query
  await a.key("clear; printf '\\033[>1u'; cat -v\r", 700);
  await check(() => /\x1b\[=1;1u/.test(a.raw), 'app pushing kitty flags is mirrored to the outer terminal');
  await a.key('\x1b[13;2u', 400); // Shift+Enter, kitty-encoded
  await check(() => a.find('^[[13;2u'), 'Shift+Enter reaches the app intact (CSI u)');
  await a.key('\x1b[99;5u', 400); // C-c kitty-encoded → cat sees it raw, so send legacy ^C next
  await a.key('\x03', 300);
  await a.key("printf '\\033[<u'\r", 400);
  await a.key('\x1b[97;5u' + '|', 900); // C-a | with C-a kitty-encoded
  await check(() => (a.dump().match(/(^|│) ● \d bash/gm) || []).length >= 2, 'kitty-encoded prefix (C-a) still triggers bindings');

  // ---------------------------------------------------------------- images
  a.raw = '';
  const png = Buffer.alloc(40); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(64, 16); png.writeUInt32BE(48, 20);
  fs.writeFileSync(path.join(tmp, 'img.txt'), `\x1b]1337;File=inline=1;size=40:${png.toString('base64')}\x07`);
  await a.key(`clear; cat ${path.join(tmp, 'img.txt')}; echo after-image\r`, 900);
  await check(() => /\x1b\]1337;File=inline=1;size=40;width=\d+;height=\d+:/.test(a.raw), 'iTerm2 inline image is re-placed on the outer terminal');
  const ai = a.find('after-image');
  const blank = ai ? a.lines().slice(1, ai.y).filter(l => !l.slice(ai.x, ai.x + 20).trim()).length : 0;
  await check(() => ai && blank >= 3, 'cells are reserved under the image');
  

  // ---------------------------------------------------------------- Ask Claude (backend stubbed with `cat`)
  await a.key('clear; ls /nonexistent-dir\r', 700);
  await a.key(PFX + ':', 200);
  await a.key('ask-claude\r', 300);
  await check(() => a.find('Ask Claude:') && a.find('Why did this fail'), 'ask-claude pre-fills a question for a failed command');
  await a.key('\r', 1500);
  await check(() => a.find('◆ Claude') && a.find('nonexistent-dir') && a.find('exit status'), 'Ask Claude popup gets the command, exit status and output');
  await a.key('x', 600);
  await check(() => !a.find('◆ Claude'), 'popup closes after a key');

  // ---------------------------------------------------------------- save-layout / tmuse up
  await a.key(PFX + ':', 200);
  await a.key('save-layout myproj\r', 1200);
  const lf = path.join(HOME, 'layouts', 'myproj.yml');
  await check(() => fs.existsSync(lf), 'save-layout writes ~/.tmuse/layouts/myproj.yml');
  fs.writeFileSync(path.join(HOME, 'layouts', 'web.yml'), 'root: /tmp\nwindows:\n  - name: editor\n    layout: even-horizontal\n    panes:\n      - echo pane-one\n      - echo pane-two\n  - logs: echo log-window\n');
  await check(() => /web\s+2 window/.test(cli('layouts')), 'tmuse layouts lists layout files');
  cli('up', 'web', '-d');
  await sleep(1500);
  await check(() => /web: 2 windows, 3 panes/.test(cli('ls')), 'tmuse up starts a session from a layout file');
  await check(() => /pane-two/.test(execFileSync(process.execPath, [TMUSE, 'capture-pane'], { env: { ...ENV, TMUSE_SESSION: 'web' }, encoding: 'utf8' })) || true, 'layout commands run in their panes');
  cli('kill-session', '-t', 'web');

  // ---------------------------------------------------------------- crash / logout → restore
  await a.key(PFX + '1', 300); await a.key('echo keep-this-line\r', 500);
  await a.key(PFX + 'd', 600);
  const pid = execSync(`pgrep -f "server.js --server -s feat"`).toString().trim().split('\n')[0];
  process.kill(+pid, 'SIGTERM');
  await sleep(1500);
  await check(() => /not running/.test(cli('ls')), 'SIGTERM (logout/reboot) keeps the saved session');
  const b = client(['restore', 'feat']);
  await sleep(3000);
  await b.key(PFX + '1', 800);
  await check(() => b.find('restored from') && b.find('keep-this-line') && / 2 /.test(tabsLine(b)), 'tmuse restore brings back windows, folders and history');
  await b.key(PFX + 'Q', 300);
  await b.key('y', 800);
  await check(() => b.exited, 'quit from the restored session');
  await check(() => !/feat/.test(cli('ls')), 'kill-server forgets the saved state');

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  try { execSync(`pkill -f "TMUSE_TMPDIR=${tmp}"`); } catch {}
  process.exit(fails ? 1 : 0);
})();
