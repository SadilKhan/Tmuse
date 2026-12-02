// End-to-end driver: runs weave in a PTY, feeds keys + SGR mouse events, and
// checks the screen through a headless terminal emulator.
'use strict';
const path = require('path');
const pty = require('node-pty');
const { Terminal } = require('@xterm/headless');

const COLS = 100, ROWS = 30;
const screen = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
const w = pty.spawn(process.execPath, [path.join(__dirname, '..', 'weave.js')], {
  name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: '/tmp',
  env: { ...process.env, WEAVE: '', SHELL: '/bin/bash', PS1: '$ ', BASH_SILENCE_DEPRECATION_WARNING: '1' },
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
let fails = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS ' : 'FAIL ') + msg); if (!cond) fails++; };

(async () => {
  await sleep(1500);
  w.write('echo hello-weave\r'); await sleep(500);
  show('start');
  check(find('hello-weave'), 'shell output visible');
  check(find('weave') && find('+ Tab'), 'tab bar + status bar drawn');

  // split right via header button "│" (3rd from right among ⤢ │ ─ ✕)
  const hdrRow = 1;
  const l1 = dump()[hdrRow];
  const splitX = l1.lastIndexOf('│');
  await click(splitX, hdrRow);
  await sleep(800);
  show('after split-right click');
  const divCol = dump()[10].indexOf('│');
  check(divCol > 40 && divCol < 60, `vertical divider at col ${divCol}`);

  // drag divider left to col 30
  await dragTo(divCol, 10, 30, 10);
  const nd = dump()[10].search(/[│┃]/);
  check(nd === 30, `divider dragged to col ${nd}`);

  // type in right pane (focused), then click left pane and type there
  w.write('echo RIGHT\r'); await sleep(400);
  await click(5, 12);
  w.write('echo LEFT\r'); await sleep(400);
  show('typed into both panes');
  const r = find('RIGHT'), lft = find('LEFT');
  check(r && r.x > 30, 'RIGHT went to right pane');
  check(lft && lft.x < 30, 'LEFT went to left pane (click-to-focus)');

  // split down via status-bar button
  const sb = find('─ Split');
  await click(sb.x + 2, sb.y);
  await sleep(800);
  show('after status-bar split down');
  const hdrs = dump().filter(l => /\s\d [a-z]/.test(l.slice(0, 29)));
  check(dump().some((l, y) => y > 5 && y < 28 && l.startsWith(' 2 bash')), 'new pane header below in left column');

  // right-click menu → Zoom
  await click(10, 20, 2); await sleep(200);
  show('right-click menu');
  const z = find('Zoom');
  check(!!z, 'context menu shows Zoom');
  if (z) await click(z.x, z.y);
  await sleep(300);
  check(dump()[0].includes('⤢') && !/[│┃]/.test(dump()[10]), 'menu Zoom zooms the pane');
  // double-click header to unzoom
  mouse(0, 5, 1); mouse(0, 5, 1, true); mouse(0, 5, 1); mouse(0, 5, 1, true); await sleep(300);
  check(/[│┃]/.test(dump()[10]) && !dump()[0].includes('⤢'), 'double-click header unzooms');

  // new tab via + button, then click back to tab 1
  const plus = dump()[0].lastIndexOf('+');
  await click(plus, 0); await sleep(800);
  check(dump()[0].includes('2:'), 'second tab created via +');
  const t1 = dump()[0].indexOf('1:');
  await click(t1 + 1, 0);
  check(find('RIGHT'), 'clicked back to tab 1');

  // selection: drag over "hello-weave" in the left pane → copied
  const hw = find('hello-weave');
  if (hw) { await dragTo(hw.x, hw.y, hw.x + 10, hw.y); await sleep(200); }
  check(find('Copied 11 chars'), 'drag selection copies 11 chars');

  // scrollback: produce lots of output, wheel up, check header indicator
  w.write('seq 1 300\r'); await sleep(800);
  for (let i = 0; i < 5; i++) mouse(64, 10, 8);
  await sleep(300);
  show('scrolled back');
  check(dump().some(l => /↑\d+/.test(l)), 'scroll indicator shown after wheel up');
  w.write('x'); await sleep(200); w.write('\x7f');
  await sleep(200);
  check(!dump().some(l => /↑\d+/.test(l)), 'typing jumps back to bottom');

  // app mouse passthrough: a pane that enables SGR mouse mode gets clicks forwarded
  w.write("printf '\\e[?1000h\\e[?1006h'; cat -v\r"); await sleep(500);
  await click(12, 9);
  await sleep(300);
  check(find('^[[<0;13;8M'), 'click forwarded to app in SGR (pane-relative coords)');
  w.write('\x03'); await sleep(200);
  w.write("printf '\\e[?1000l\\e[?1006l'\r"); await sleep(300);

  // prefix help
  w.write('\x02?'); await sleep(300);
  check(find('weave help'), 'prefix ? shows help');
  w.write('q'); await sleep(200);

  // quit via prefix Q → confirm
  w.write('\x02Q'); await sleep(300);
  check(find('Quit weave?'), 'quit confirm dialog');
  w.write('y'); await sleep(800);
  check(exited !== null, `weave exited (${JSON.stringify(exited)})`);
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
