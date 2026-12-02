'use strict';
// Config-file syntax (tmux-style): tokenising, command splitting, option schema, colours.
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---- tokenizer -----------------------------------------------------------
// Returns tokens: {w, q} words, {sep:true} for a bare `;`, {semi:true} for `\;` (a literal ';'
// argument that commands like bind-key split on), {block} for { ... }.
function tokenize(s) {
  const toks = [];
  let cur = null, quoted = false, i = 0;
  const push = () => { if (cur !== null) toks.push({ w: cur, q: quoted }); cur = null; quoted = false; };
  while (i < s.length) {
    const c = s[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { push(); i++; continue; }
    if (c === '#' && cur === null) { const nl = s.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '\\' && s[i + 1] === ';' && cur === null) { toks.push({ semi: true }); i += 2; continue; }
    if (c === ';' && (i + 1 >= s.length || /\s/.test(s[i + 1]))) { push(); toks.push({ sep: true }); i++; continue; }
    if (c === '{' && cur === null) {
      let depth = 1, j = i + 1, q = null;
      for (; j < s.length && depth; j++) {
        const d = s[j];
        if (q) { if (d === q) q = null; else if (d === '\\' && q === '"') j++; continue; }
        if (d === '"' || d === "'") q = d;
        else if (d === '{') depth++;
        else if (d === '}') depth--;
      }
      toks.push({ block: s.slice(i + 1, j - 1) });
      i = j; continue;
    }
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      cur = (cur || '') + s.slice(i + 1, j < 0 ? s.length : j); quoted = true;
      i = j < 0 ? s.length : j + 1; continue;
    }
    if (c === '"') {
      let j = i + 1, v = '';
      while (j < s.length && s[j] !== '"') {
        if (s[j] === '\\' && j + 1 < s.length) { const n = s[j + 1]; v += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'e' ? '\x1b' : n; j += 2; }
        else if (s[j] === '$' && /[A-Za-z_{]/.test(s[j + 1] || '')) { const r = expandVar(s, j); v += r.v; j = r.j; }
        else v += s[j++];
      }
      cur = (cur || '') + v; quoted = true; i = j + 1; continue;
    }
    if (c === '\\' && i + 1 < s.length) { cur = (cur || '') + s[i + 1]; i += 2; continue; }
    if (c === '~' && cur === null && (s[i + 1] === '/' || s[i + 1] === undefined || /\s/.test(s[i + 1]))) { cur = os.homedir(); i++; continue; }
    if (c === '$' && /[A-Za-z_{]/.test(s[i + 1] || '')) { const r = expandVar(s, i); cur = (cur || '') + r.v; i = r.j; continue; }
    cur = (cur || '') + c; i++;
  }
  push();
  return toks;
}
function expandVar(s, i) {
  let j = i + 1, name;
  if (s[j] === '{') { const e = s.indexOf('}', j); name = s.slice(j + 1, e); j = e + 1; }
  else { const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(j)); name = m[0]; j += name.length; }
  return { v: process.env[name] || '', j };
}

// Commands that only ever start a config statement; used to split run-on lines
// like `bind | split-window -h bind - split-window -v` (tmux itself rejects those).
const STATEMENTS = new Set(['bind', 'bind-key', 'unbind', 'unbind-key', 'set', 'set-option', 'setw', 'set-window-option', 'run', 'run-shell', 'source', 'source-file', 'if', 'if-shell']);

// For `bind [-nr] [-T t] [-N note] key cmd...` the index where cmd starts (never split there).
function bindCmdStart(cur) {
  if (!['bind', 'bind-key'].includes(cur[0].w)) return -1;
  let i = 1;
  while (i < cur.length && cur[i].w && /^-[a-zA-Z]+$/.test(cur[i].w)) { i += /[TN]$/.test(cur[i].w) ? 2 : 1; }
  return i + 1;
}

// tokens -> [{argv:[...], runOn:boolean}]
function splitCommands(toks, { lenient = false } = {}) {
  const cmds = [];
  let cur = [];
  const end = () => { if (cur.length) cmds.push({ argv: cur.map(t => t.block != null ? { block: t.block } : t.semi ? { semi: true } : t.w), runOn: false }); cur = []; };
  for (const t of toks) {
    if (t.sep) { end(); continue; }
    if (lenient && cur.length >= 2 && t.w != null && !t.q && STATEMENTS.has(t.w) && STATEMENTS.has(cur[0].w) && cur.length !== bindCmdStart(cur)) {
      end(); cmds[cmds.length - 1].runOn = true;
    }
    cur.push(t);
  }
  end();
  return cmds;
}

// Read a file into logical lines (continuations + multi-line { } blocks joined).
function readStatements(file) {
  const text = fs.readFileSync(file, 'utf8');
  const raw = text.split(/\r?\n/);
  const out = [];
  let buf = '', startLine = 0, depth = 0;
  raw.forEach((line, idx) => {
    if (!buf) startLine = idx + 1;
    if (/\\$/.test(line) && !/\\\\$/.test(line)) { buf += line.slice(0, -1) + ' '; return; }
    buf += line;
    depth = braceDepth(buf);
    if (depth > 0) { buf += '\n'; return; }
    if (buf.trim()) out.push({ line: startLine, text: buf });
    buf = '';
  });
  if (buf.trim()) out.push({ line: startLine, text: buf });
  return out;
}
function braceDepth(s) {
  let d = 0, q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === q) q = null; else if (c === '\\' && q === '"') i++; continue; }
    if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) { const nl = s.indexOf('\n', i); if (nl < 0) break; i = nl; continue; }
    if (c === '"' || c === "'") q = c;
    else if (c === '{' && (i === 0 || /\s/.test(s[i - 1]))) d++;
    else if (c === '}' && d > 0) d--;
  }
  return d;
}

// tmuse has its own config; it never reads tmux's.
function configPaths() {
  const h = os.homedir();
  const xdg = process.env.XDG_CONFIG_HOME || path.join(h, '.config');
  return [path.join(h, '.tmuse.conf'), path.join(xdg, 'tmuse', 'tmuse.conf')];
}
function findConfig() { return configPaths().find(f => fs.existsSync(f)) || null; }

// argv -> config text (inverse of tokenize/splitCommands)
function formatArgv(argv) {
  return argv.map(a => {
    if (a && typeof a === 'object') return a.semi ? '\\;' : `{ ${String(a.block).trim()} }`;
    if (a === '') return "''";
    if (!/[\s;"'#{}\\$]/.test(a) && !/^~[^/]/.test(a)) return a;
    if (!a.includes("'")) return `'${a}'`;
    return '"' + a.replace(/(["\\$])/g, '\\$1') + '"';
  }).join(' ');
}

// Convert a tmux config into tmuse's own config (comments kept, run-on lines split,
// tmux plugin/tpm lines translated or commented out, ~/.tmux.conf paths re-pointed).
function convertTmuxConfig(file) {
  const raw = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const starts = new Map(readStatements(file).map(st => [st.line, st]));
  const out = [`# tmuse config — converted from ${file.replace(os.homedir(), '~')} on ${new Date().toISOString().slice(0, 10)}`, ''];
  raw.forEach((line, i) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) { out.push(line); return; }
    const st = starts.get(i + 1);
    if (!st) return; // continuation of a previous statement
    for (const c of splitCommands(tokenize(st.text), { lenient: true })) {
      const argv = c.argv.map(a => (typeof a === 'string' ? a.replace(/(~|\$HOME|\/[^\s'"]*)?\/\.tmux\.conf\b/g, '~/.tmuse.conf').replace(/\.config\/tmux\/tmux\.conf\b/g, '.config/tmuse/tmuse.conf') : a));
      const name = argv[0], text = formatArgv(argv);
      const plugin = (name === 'set' || name === 'set-option') && argv.find(a => a === '@plugin') ? argv[argv.length - 1] : null;
      if (plugin) {
        if (/dracula|catppuccin|nord|gruvbox|tokyo-?night|rose-?pine|onedark|one-dark|solarized|kanagawa|everforest|nightfox|monokai|tmux-power|themepack/i.test(plugin)) out.push(text + '    # theme: built into tmuse');
        else if (/tpm$|tmux-sensible|tmux-yank|tmux-resurrect|tmux-continuum/.test(plugin)) out.push(`# ${text}    # built into tmuse`);
        else out.push(`# ${text}    # tmux plugin, not used by tmuse`);
        continue;
      }
      if (/^(run|run-shell)$/.test(name) && /tpm/.test(text)) { out.push(`# ${text}    # tpm is not needed`); continue; }
      if (/^(if|if-shell)$/.test(name) && /tpm/.test(text)) { out.push(`# ${text}    # tpm is not needed`); continue; }
      out.push(text);
    }
  });
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

const TEMPLATE = `# ~/.tmuse.conf — tmuse configuration (tmux-style syntax: set, bind, unbind, \\;, { })
# Reload with:  prefix :  source-file ~/.tmuse.conf      Check with:  tmuse --check

# Prefix key (default C-b)
# set -g prefix C-a
# unbind C-b
# bind C-a send-prefix

set -g mouse on
# set -g base-index 1
# setw -g pane-base-index 1
# setw -g mode-keys vi              # vi keys in copy mode
# set -g status-position bottom      # top | bottom
# set -g history-limit 10000

# Splits that keep the current folder
# bind | split-window -h
# bind - split-window -v

# Switch panes with Alt+arrows (no prefix)
# bind -n M-Left select-pane -L
# bind -n M-Right select-pane -R
# bind -n M-Up select-pane -U
# bind -n M-Down select-pane -D

# Reload this file
bind r source-file ~/.tmuse.conf \\; display "Config reloaded!"

# tmuse extras
# set -g @theme dracula
# set -g @shell-integration on       # ✓/✗ badges, prompt jumps, notifications
# set -g @notify-after 10            # seconds before "long command finished" notifications
# set -g @resurrect on               # save sessions for restore after a reboot
`;

// ---- options// ---- options ---------------------------------------------------------------
// type: bool | int | key | str | style | colour | [choices] ; effect:false = accepted but no visible effect in tmuse
const OPTIONS = {
  prefix: { type: 'key', def: 'C-b' },
  prefix2: { type: 'key', def: 'None' },
  mouse: { type: 'bool', def: true },
  'base-index': { type: 'int', def: 0 },
  'pane-base-index': { type: 'int', def: 0 },
  'mode-keys': { type: ['emacs', 'vi'], def: 'emacs' },
  'status-keys': { type: ['emacs', 'vi'], def: 'emacs', effect: false },
  status: { type: 'bool', def: true },
  'status-position': { type: ['top', 'bottom'], def: 'bottom' },
  'history-limit': { type: 'int', def: 10000 },
  'default-shell': { type: 'str', def: '' },
  'default-command': { type: 'str', def: '' },
  'repeat-time': { type: 'int', def: 500 },
  'display-time': { type: 'int', def: 1500 },
  'display-panes-time': { type: 'int', def: 1500 },
  'set-titles': { type: 'bool', def: false },
  'allow-rename': { type: 'bool', def: true },
  'remain-on-exit': { type: 'bool', def: false },
  'synchronize-panes': { type: 'bool', def: false },
  'word-separators': { type: 'str', def: ' ()[]{}\'"`,;<>|' },
  'status-style': { type: 'style', def: '' },
  'status-bg': { type: 'colour', def: '' },
  'status-fg': { type: 'colour', def: '' },
  'pane-active-border-style': { type: 'style', def: '' },
  'window-status-current-style': { type: 'style', def: '' },
  'mode-style': { type: 'style', def: '' },
  'renumber-windows': { type: 'bool', def: true, effect: false },
  'escape-time': { type: 'int', def: 0, effect: false },
  'focus-events': { type: 'bool', def: true, effect: false },
  'default-terminal': { type: 'str', def: 'xterm-256color', effect: false },
  'set-clipboard': { type: 'str', def: 'on', effect: false },
  'automatic-rename': { type: 'bool', def: true, effect: false },
  'window-status-separator': { type: 'str', def: ' ' },
  'window-status-activity-style': { type: 'style', def: '' },
  'window-status-bell-style': { type: 'style', def: '', effect: false },
  'window-status-last-style': { type: 'style', def: '', effect: false },
  'status-left-style': { type: 'style', def: '' },
  'status-right-style': { type: 'style', def: '' },
  'message-command-style': { type: 'style', def: '', effect: false },
  'pane-border-lines': { type: 'str', def: 'single', effect: false },
  'pane-border-indicators': { type: 'str', def: 'colour', effect: false },
  'popup-border-lines': { type: 'str', def: 'rounded', effect: false },
  'popup-border-style': { type: 'style', def: '', effect: false },
  'display-panes-colour': { type: 'str', def: 'blue', effect: false },
  'display-panes-active-colour': { type: 'str', def: 'red', effect: false },
  'clock-mode-colour': { type: 'str', def: 'blue', effect: false },
  'copy-mode-match-style': { type: 'style', def: '', effect: false },
  'copy-mode-current-match-style': { type: 'style', def: '', effect: false },
  'aggressive-resize': { type: 'bool', def: false, effect: false },
  'set-titles-string': { type: 'str', def: '', effect: false },
  'terminal-overrides': { type: 'str', def: '', effect: false },
  'terminal-features': { type: 'str', def: '', effect: false },
  'status-left': { type: 'str', def: '' },
  'status-right': { type: 'str', def: '' },
  'status-interval': { type: 'int', def: 15 },
  'status-justify': { type: 'str', def: 'left' },
  'status-left-length': { type: 'int', def: 10 },
  'status-right-length': { type: 'int', def: 40 },
  'visual-activity': { type: 'bool', def: false, effect: false },
  'monitor-activity': { type: 'bool', def: false, effect: false },
  'pane-border-style': { type: 'style', def: '' },
  'pane-border-status': { type: 'str', def: 'top', effect: false },
  'pane-border-format': { type: 'str', def: '', effect: false },
  'window-status-format': { type: 'str', def: '' },
  'window-status-current-format': { type: 'str', def: '' },
  'window-status-style': { type: 'style', def: '' },
  'message-style': { type: 'style', def: '' },
  'detach-on-destroy': { type: 'str', def: 'on', effect: false },
  'destroy-unattached': { type: 'str', def: 'off', effect: false },
  'clock-mode-style': { type: 'str', def: '24', effect: false },
  'main-pane-width': { type: 'str', def: '50%', effect: false },
  'main-pane-height': { type: 'str', def: '50%', effect: false },
  'update-environment': { type: 'str', def: '', effect: false },
  'xterm-keys': { type: 'bool', def: true, effect: false },
  'extended-keys': { type: 'str', def: 'off', effect: false },
  'allow-passthrough': { type: 'str', def: 'off', effect: false },
  'bell-action': { type: 'str', def: 'any', effect: false },
  'activity-action': { type: 'str', def: 'other', effect: false },
};

function parseBool(v, cur) {
  if (v == null || v === '') return !cur;
  const s = String(v).toLowerCase();
  if (['on', 'yes', 'true', '1'].includes(s)) return true;
  if (['off', 'no', 'false', '0'].includes(s)) return false;
  throw new Error(`bad boolean "${v}"`);
}

// ---- colours / styles ------------------------------------------------------
const NAMED = { black: 0, red: 1, green: 2, yellow: 3, blue: 4, magenta: 5, cyan: 6, white: 7 };
// colour name -> {fg:'38;...', bg:'48;...'} SGR fragments, or null for default
function colourSgr(c) {
  if (!c) return null;
  const s = String(c).toLowerCase();
  if (s === 'default' || s === 'terminal') return null;
  let m;
  if ((m = /^#([0-9a-f]{6})$/.exec(s))) {
    const n = parseInt(m[1], 16), rgb = `${n >> 16 & 255};${n >> 8 & 255};${n & 255}`;
    return { fg: `38;2;${rgb}`, bg: `48;2;${rgb}` };
  }
  if ((m = /^colou?r(\d{1,3})$/.exec(s))) return { fg: `38;5;${+m[1]}`, bg: `48;5;${+m[1]}` };
  if (NAMED[s] != null) return { fg: `38;5;${NAMED[s]}`, bg: `48;5;${NAMED[s]}` };
  if ((m = /^bright(\w+)$/.exec(s)) && NAMED[m[1]] != null) return { fg: `38;5;${NAMED[m[1]] + 8}`, bg: `48;5;${NAMED[m[1]] + 8}` };
  throw new Error(`bad colour "${c}"`);
}
// "fg=red,bg=#282a36,bold" -> {fg, bg, attrs:[...]} SGR fragments
function parseStyle(str) {
  const st = { fg: null, bg: null, attrs: [] };
  const ATTR = { bold: '1', bright: '1', dim: '2', italics: '3', underscore: '4', blink: '5', reverse: '7', strikethrough: '9' };
  for (const part of String(str || '').split(/[,\s]+/).filter(Boolean)) {
    const [k, v] = part.split('=');
    if (k === 'fg') st.fg = (colourSgr(v) || {}).fg || null;
    else if (k === 'bg') st.bg = (colourSgr(v) || {}).bg || null;
    else if (ATTR[k]) st.attrs.push(ATTR[k]);
    else {} // default, none, no*, align=, list=, range=, fill=, push/pop-default …
  }
  return st;
}

module.exports = { tokenize, splitCommands, readStatements, findConfig, configPaths, formatArgv, convertTmuxConfig, TEMPLATE, OPTIONS, parseBool, colourSgr, parseStyle };
