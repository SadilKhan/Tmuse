// Theme tests: built-in palettes, tmux-format status lines, and tmux theme plugins run via the shim.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const pty = require('node-pty');
const { execFileSync } = require('child_process');
const { Terminal } = require('@xterm/headless');
const THEMES = require('../lib/themes');

const COLS = 110, ROWS = 28;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tmuse-theme-'));
const ENV = { ...process.env, SHELL: '/bin/bash', BASH_SILENCE_DEPRECATION_WARNING: '1', TMUSE_TMPDIR: path.join(tmp, 'sock'), TMUSE_HOME: path.join(tmp, 'home'),
  TMUX_PLUGIN_MANAGER_PATH: path.join(__dirname, 'fixtures', 'plugins'), COLORTERM: 'truecolor', TERM_PROGRAM: 'test' };
for (const k of ['TMUSE', 'TMUSE_SESSION', 'TMUSE_PANE']) delete ENV[k];
const TMUSE = path.join(__dirname, '..', 'tmuse.js');
const conf = path.join(tmp, 'tmuse.conf');
fs.writeFileSync(conf, "set -g prefix C-a\nset -g @plugin 'someone/mytheme'\n");
const sleep = ms => new Promise(r => setTimeout(r, ms));
let fails = 0;
const check = async (fn, msg) => {
  let ok = false;
  for (let t = 0; t < 60 && !(ok = !!fn()); t++) await sleep(100);
  console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) { fails++; show(); }
};
const cli = (...a) => { try { return execFileSync(process.execPath, [TMUSE, ...a], { env: { ...ENV, TMUSE_SESSION: 'th' }, encoding: 'utf8' }); } catch (e) { return 'ERR ' + (e.stdout || '') + (e.stderr || ''); } };

const s = new Terminal({ cols: COLS, rows: ROWS, allowProposedApi: true });
const w = pty.spawn(process.execPath, [TMUSE, '-f', conf, 'new', '-s', 'th', '--fresh'], { name: 'xterm-256color', cols: COLS, rows: ROWS, cwd: '/tmp', env: ENV });
w.onData(d => s.write(d));
const bar = () => { const b = s.buffer.active; return b.getLine(b.viewportY + ROWS - 1).translateToString(true); };
const show = () => console.log('bar|' + bar());
const bgAt = (x, y = ROWS - 1) => { const b = s.buffer.active, c = b.getLine(b.viewportY + y).getCell(x); return c && c.isBgRGB() ? '#' + c.getBgColor().toString(16).padStart(6, '0') : null; };

(async () => {
  await sleep(1500);
  // 1. a tmux theme plugin (~/.tmux/plugins/<name>/*.tmux) runs through the `tmux` shim
  await check(() => /yes-mocha/.test(bar()), 'theme plugin script ran (tmux show-option / source -F / set via shim)');
  await check(() => /◆ th/.test(bar()) && /#\[fg=/.test(cli('show', '-gv', 'status-left')), 'plugin status-left format renders (styles, #S, %hidden var)');
  await check(() => bgAt(1) === '#cba6f7', 'style colours from #[bg=#{ACC}] are applied');

  // 2. formats update live
  cli('set', '-g', 'status-right', '#[fg=red]R-#{session_name}-#{window_panes} ');
  await check(() => /R-th-1/.test(bar()), 'status-right format updates live');

  // 3. built-in palettes: switch theme; bar uses that theme's colours
  cli('set', '-gu', 'status-left'); cli('set', '-gu', 'status-right'); cli('set', '-gu', 'window-status-format'); cli('set', '-gu', 'window-status-current-format'); cli('set', '-gu', 'status-style');
  for (const name of ['nord', 'catppuccin-latte', 'gruvbox-dark', 'tokyo-night']) {
    cli('set', '-g', '@theme', name);
    await check(() => bgAt(COLS - 3) === THEMES.THEMES[name].mantle, `@theme ${name} recolours the UI`);
  }
  await check(() => THEMES.names().length >= 25, `${THEMES.names().length} built-in themes`);

  // 4. plugin names map to themes
  const det = (pl, o = {}) => THEMES.detect([pl], o).name;
  await check(() => det('catppuccin/tmux', { '@catppuccin_flavor': 'frappe' }) === 'catppuccin-frappe' && det('dracula/tmux') === 'dracula' && det('janoamaral/tokyo-night-tmux', { '@tokyo-night-tmux_theme': 'storm' }) === 'tokyo-night-storm'
    && det('rose-pine/tmux', { '@rose_pine_variant': 'dawn' }) === 'rose-pine-dawn' && det('egel/tmux-gruvbox', { '@tmux-gruvbox': 'light' }) === 'gruvbox-light' && det('nordtheme/tmux') === 'nord', 'theme plugins and their flavour options are recognised');

  // 5. init --from-tmux keeps theme plugin lines
  const home = path.join(tmp, 'user'); fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, '.tmux.conf'), "set -g @plugin 'catppuccin/tmux'\nset -g @catppuccin_flavor 'macchiato'\nset -g @plugin 'tmux-plugins/tpm'\nrun '~/.tmux/plugins/tpm/tpm'\n");
  execFileSync(process.execPath, [TMUSE, 'init', '--from-tmux'], { env: { ...ENV, HOME: home } });
  const out = fs.readFileSync(path.join(home, '.tmuse.conf'), 'utf8');
  await check(() => /^set -g @plugin catppuccin\/tmux/m.test(out) && /@catppuccin_flavor macchiato/.test(out) && /^# .*tpm/m.test(out), 'init --from-tmux keeps theme plugins, comments out tpm');

  cli('kill-server');
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
})();
