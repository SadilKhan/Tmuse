'use strict';
// Colour themes. Each palette fills the same semantic slots, so every part of the UI
// (bar, tabs, headers, menus, badges, selection) follows the theme.
//   bg       pane background the theme assumes      fg     main text
//   mantle   bars / inactive headers (a bit darker)  surface, overlay  raised surfaces
//   muted    secondary text                          accent, accent2   highlights
//   green red yellow orange cyan blue pink           light: true for light themes

const T = (o) => o;
const THEMES = {
  tmuse: T({ bg: '#16181d', mantle: '#111317', surface: '#22252c', overlay: '#343844', fg: '#e3e5ea', muted: '#7d838f', accent: '#7aa2f7', accent2: '#c099ff', green: '#9ece6a', red: '#f7768e', yellow: '#e0af68', orange: '#ff9e64', cyan: '#7dcfff', blue: '#7aa2f7', pink: '#ff79c6' }),
  dracula: T({ bg: '#282a36', mantle: '#21222c', surface: '#343746', overlay: '#44475a', fg: '#f8f8f2', muted: '#6272a4', accent: '#bd93f9', accent2: '#ff79c6', green: '#50fa7b', red: '#ff5555', yellow: '#f1fa8c', orange: '#ffb86c', cyan: '#8be9fd', blue: '#6272a4', pink: '#ff79c6' }),
  'catppuccin-mocha': T({ bg: '#1e1e2e', mantle: '#181825', surface: '#313244', overlay: '#45475a', fg: '#cdd6f4', muted: '#7f849c', accent: '#cba6f7', accent2: '#89b4fa', green: '#a6e3a1', red: '#f38ba8', yellow: '#f9e2af', orange: '#fab387', cyan: '#89dceb', blue: '#89b4fa', pink: '#f5c2e7' }),
  'catppuccin-macchiato': T({ bg: '#24273a', mantle: '#1e2030', surface: '#363a4f', overlay: '#494d64', fg: '#cad3f5', muted: '#8087a2', accent: '#c6a0f6', accent2: '#8aadf4', green: '#a6da95', red: '#ed8796', yellow: '#eed49f', orange: '#f5a97f', cyan: '#91d7e3', blue: '#8aadf4', pink: '#f5bde6' }),
  'catppuccin-frappe': T({ bg: '#303446', mantle: '#292c3c', surface: '#414559', overlay: '#51576d', fg: '#c6d0f5', muted: '#838ba7', accent: '#ca9ee6', accent2: '#8caaee', green: '#a6d189', red: '#e78284', yellow: '#e5c890', orange: '#ef9f76', cyan: '#99d1db', blue: '#8caaee', pink: '#f4b8e4' }),
  'catppuccin-latte': T({ light: true, bg: '#eff1f5', mantle: '#e6e9ef', surface: '#ccd0da', overlay: '#bcc0cc', fg: '#4c4f69', muted: '#8c8fa1', accent: '#8839ef', accent2: '#1e66f5', green: '#40a02b', red: '#d20f39', yellow: '#df8e1d', orange: '#fe640b', cyan: '#04a5e5', blue: '#1e66f5', pink: '#ea76cb' }),
  nord: T({ bg: '#2e3440', mantle: '#272c36', surface: '#3b4252', overlay: '#434c5e', fg: '#eceff4', muted: '#7b88a1', accent: '#88c0d0', accent2: '#81a1c1', green: '#a3be8c', red: '#bf616a', yellow: '#ebcb8b', orange: '#d08770', cyan: '#8fbcbb', blue: '#5e81ac', pink: '#b48ead' }),
  'gruvbox-dark': T({ bg: '#282828', mantle: '#1d2021', surface: '#3c3836', overlay: '#504945', fg: '#ebdbb2', muted: '#928374', accent: '#fabd2f', accent2: '#fe8019', green: '#b8bb26', red: '#fb4934', yellow: '#fabd2f', orange: '#fe8019', cyan: '#8ec07c', blue: '#83a598', pink: '#d3869b' }),
  'gruvbox-light': T({ light: true, bg: '#fbf1c7', mantle: '#f2e5bc', surface: '#ebdbb2', overlay: '#d5c4a1', fg: '#3c3836', muted: '#7c6f64', accent: '#b57614', accent2: '#af3a03', green: '#79740e', red: '#9d0006', yellow: '#b57614', orange: '#af3a03', cyan: '#427b58', blue: '#076678', pink: '#8f3f71' }),
  'tokyo-night': T({ bg: '#1a1b26', mantle: '#16161e', surface: '#24283b', overlay: '#414868', fg: '#c0caf5', muted: '#565f89', accent: '#7aa2f7', accent2: '#bb9af7', green: '#9ece6a', red: '#f7768e', yellow: '#e0af68', orange: '#ff9e64', cyan: '#7dcfff', blue: '#7aa2f7', pink: '#ff007c' }),
  'tokyo-night-storm': T({ bg: '#24283b', mantle: '#1f2335', surface: '#292e42', overlay: '#414868', fg: '#c0caf5', muted: '#565f89', accent: '#7aa2f7', accent2: '#bb9af7', green: '#9ece6a', red: '#f7768e', yellow: '#e0af68', orange: '#ff9e64', cyan: '#7dcfff', blue: '#7aa2f7', pink: '#ff007c' }),
  'tokyo-night-day': T({ light: true, bg: '#e1e2e7', mantle: '#d0d5e3', surface: '#c4c8da', overlay: '#a8aecb', fg: '#3760bf', muted: '#848cb5', accent: '#2e7de9', accent2: '#9854f1', green: '#587539', red: '#f52a65', yellow: '#8c6c3e', orange: '#b15c00', cyan: '#007197', blue: '#2e7de9', pink: '#9854f1' }),
  'rose-pine': T({ bg: '#191724', mantle: '#16141f', surface: '#1f1d2e', overlay: '#26233a', fg: '#e0def4', muted: '#6e6a86', accent: '#c4a7e7', accent2: '#ebbcba', green: '#9ccfd8', red: '#eb6f92', yellow: '#f6c177', orange: '#ebbcba', cyan: '#9ccfd8', blue: '#31748f', pink: '#eb6f92' }),
  'rose-pine-moon': T({ bg: '#232136', mantle: '#1f1d30', surface: '#2a273f', overlay: '#393552', fg: '#e0def4', muted: '#6e6a86', accent: '#c4a7e7', accent2: '#ea9a97', green: '#9ccfd8', red: '#eb6f92', yellow: '#f6c177', orange: '#ea9a97', cyan: '#9ccfd8', blue: '#3e8fb0', pink: '#eb6f92' }),
  'rose-pine-dawn': T({ light: true, bg: '#faf4ed', mantle: '#f4ede8', surface: '#f2e9e1', overlay: '#dfdad9', fg: '#575279', muted: '#9893a5', accent: '#907aa9', accent2: '#d7827e', green: '#56949f', red: '#b4637a', yellow: '#ea9d34', orange: '#d7827e', cyan: '#56949f', blue: '#286983', pink: '#b4637a' }),
  onedark: T({ bg: '#282c34', mantle: '#21252b', surface: '#31353f', overlay: '#3e4452', fg: '#abb2bf', muted: '#5c6370', accent: '#61afef', accent2: '#c678dd', green: '#98c379', red: '#e06c75', yellow: '#e5c07b', orange: '#d19a66', cyan: '#56b6c2', blue: '#61afef', pink: '#c678dd' }),
  'solarized-dark': T({ bg: '#002b36', mantle: '#00212b', surface: '#073642', overlay: '#0f4a57', fg: '#93a1a1', muted: '#586e75', accent: '#268bd2', accent2: '#6c71c4', green: '#859900', red: '#dc322f', yellow: '#b58900', orange: '#cb4b16', cyan: '#2aa198', blue: '#268bd2', pink: '#d33682' }),
  'solarized-light': T({ light: true, bg: '#fdf6e3', mantle: '#f5efdc', surface: '#eee8d5', overlay: '#ddd6c1', fg: '#586e75', muted: '#93a1a1', accent: '#268bd2', accent2: '#6c71c4', green: '#859900', red: '#dc322f', yellow: '#b58900', orange: '#cb4b16', cyan: '#2aa198', blue: '#268bd2', pink: '#d33682' }),
  kanagawa: T({ bg: '#1f1f28', mantle: '#16161d', surface: '#2a2a37', overlay: '#363646', fg: '#dcd7ba', muted: '#727169', accent: '#7e9cd8', accent2: '#957fb8', green: '#98bb6c', red: '#e46876', yellow: '#e6c384', orange: '#ffa066', cyan: '#7fb4ca', blue: '#7e9cd8', pink: '#d27e99' }),
  everforest: T({ bg: '#2d353b', mantle: '#232a2e', surface: '#343f44', overlay: '#3d484d', fg: '#d3c6aa', muted: '#859289', accent: '#a7c080', accent2: '#83c092', green: '#a7c080', red: '#e67e80', yellow: '#dbbc7f', orange: '#e69875', cyan: '#83c092', blue: '#7fbbb3', pink: '#d699b6' }),
  nightfox: T({ bg: '#192330', mantle: '#131a24', surface: '#212e3f', overlay: '#29394f', fg: '#cdcecf', muted: '#738091', accent: '#719cd6', accent2: '#9d79d6', green: '#81b29a', red: '#c94f6d', yellow: '#dbc074', orange: '#f4a261', cyan: '#63cdcf', blue: '#719cd6', pink: '#d67ad2' }),
  'github-dark': T({ bg: '#0d1117', mantle: '#010409', surface: '#161b22', overlay: '#30363d', fg: '#e6edf3', muted: '#7d8590', accent: '#2f81f7', accent2: '#a371f7', green: '#3fb950', red: '#f85149', yellow: '#d29922', orange: '#db6d28', cyan: '#39c5cf', blue: '#2f81f7', pink: '#db61a2' }),
  'github-light': T({ light: true, bg: '#ffffff', mantle: '#f6f8fa', surface: '#eaeef2', overlay: '#d0d7de', fg: '#1f2328', muted: '#656d76', accent: '#0969da', accent2: '#8250df', green: '#1a7f37', red: '#cf222e', yellow: '#9a6700', orange: '#bc4c00', cyan: '#1b7c83', blue: '#0969da', pink: '#bf3989' }),
  monokai: T({ bg: '#272822', mantle: '#1e1f1c', surface: '#3e3d32', overlay: '#49483e', fg: '#f8f8f2', muted: '#75715e', accent: '#a6e22e', accent2: '#66d9ef', green: '#a6e22e', red: '#f92672', yellow: '#e6db74', orange: '#fd971f', cyan: '#66d9ef', blue: '#66d9ef', pink: '#ae81ff' }),
  'ayu-dark': T({ bg: '#0b0e14', mantle: '#07090d', surface: '#131721', overlay: '#202534', fg: '#bfbdb6', muted: '#565b66', accent: '#e6b450', accent2: '#59c2ff', green: '#aad94c', red: '#f07178', yellow: '#e6b450', orange: '#ff8f40', cyan: '#95e6cb', blue: '#59c2ff', pink: '#d2a6ff' }),
};

// accent colours used by "power" style themes (wfxr/tmux-power) and themepack
const ACCENTS = {
  gold: '#ffb86c', redwine: '#b34a47', moon: '#00abab', forest: '#228b22', violet: '#9370db', snow: '#fffafa', coral: '#ff7f50', sky: '#87ceeb',
  default: '#7aa2f7', blue: '#5f87d7', cyan: '#00afaf', green: '#87af00', magenta: '#af5faf', orange: '#ff8700', red: '#d75f5f', yellow: '#d7af00', gray: '#8a8a8a', grey: '#8a8a8a',
};

const ALIASES = {
  catppuccin: 'catppuccin-mocha', mocha: 'catppuccin-mocha', macchiato: 'catppuccin-macchiato', frappe: 'catppuccin-frappe', latte: 'catppuccin-latte',
  gruvbox: 'gruvbox-dark', tokyonight: 'tokyo-night', 'tokyo-night-night': 'tokyo-night', 'tokyo-night-moon': 'tokyo-night-storm',
  'rose-pine-main': 'rose-pine', rosepine: 'rose-pine', 'one-dark': 'onedark', solarized: 'solarized-dark', github: 'github-dark', ayu: 'ayu-dark', default: 'tmuse',
};

function resolve(name) {
  if (!name) return null;
  const n = String(name).toLowerCase().trim().replace(/[\s_]+/g, '-');
  if (THEMES[n]) return n;
  if (ALIASES[n]) return ALIASES[n];
  return null;
}

// Work out the theme from @theme or from the usual tmux theme plugins and their options.
function detect(plugins, userOpts) {
  const o = k => (userOpts[k] != null ? String(userOpts[k]) : '');
  if (o('@theme')) {
    const r = resolve(o('@theme'));
    if (r) return { name: r };
    if (ACCENTS[o('@theme').toLowerCase()]) return { name: 'tmuse', accent: ACCENTS[o('@theme').toLowerCase()] };
  }
  for (const pl of [...plugins].reverse()) {
    const p = pl.toLowerCase();
    if (/dracula/.test(p)) return { name: 'dracula' };
    if (/catppuccin/.test(p)) return { name: resolve('catppuccin-' + (o('@catppuccin_flavor') || o('@catppuccin_flavour') || 'mocha')) || 'catppuccin-mocha' };
    if (/nord/.test(p)) return { name: 'nord' };
    if (/gruvbox/.test(p)) return { name: /light/.test(o('@tmux-gruvbox') + o('@gruvbox_flavor') + o('@tmux-gruvbox-theme')) ? 'gruvbox-light' : 'gruvbox-dark' };
    if (/tokyo-?night/.test(p)) { const v = (o('@tokyo-night-tmux_theme') || o('@theme_variant') || o('@tokyonight_style')).toLowerCase(); return { name: v === 'storm' || v === 'moon' ? 'tokyo-night-storm' : v === 'day' ? 'tokyo-night-day' : 'tokyo-night' }; }
    if (/rose-?pine/.test(p)) { const v = o('@rose_pine_variant').toLowerCase(); return { name: v === 'moon' ? 'rose-pine-moon' : v === 'dawn' ? 'rose-pine-dawn' : 'rose-pine' }; }
    if (/onedark|one-dark/.test(p)) return { name: 'onedark' };
    if (/solarized/.test(p)) return { name: /light/.test(o('@colors-solarized')) ? 'solarized-light' : 'solarized-dark' };
    if (/kanagawa/.test(p)) return { name: 'kanagawa' };
    if (/everforest/.test(p)) return { name: 'everforest' };
    if (/nightfox/.test(p)) return { name: 'nightfox' };
    if (/monokai/.test(p)) return { name: 'monokai' };
    if (/tmux-power/.test(p)) return { name: 'tmuse', accent: ACCENTS[o('@tmux_power_theme').toLowerCase()] || ACCENTS.gold };
    if (/themepack/.test(p)) { const c = (o('@themepack').split('/').pop() || 'default').toLowerCase(); return { name: 'tmuse', accent: ACCENTS[c] || ACCENTS.default }; }
  }
  return { name: 'tmuse' };
}

// ---- colour helpers
const toRgb = h => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const toHex = (r, g, b) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
function mix(a, b, t) { const x = toRgb(a), y = toRgb(b); return toHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t); }
// WCAG contrast helpers
function lum(h) { const c = toRgb(h).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; }
function contrast(a, b) { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
// nudge fg toward black (light bg) or white (dark bg) until it reaches the ratio
function ensure(fg, bg, min) {
  if (!fg || !bg) return fg;
  const target = lum(bg) > 0.4 ? '#000000' : '#ffffff';
  let c = fg;
  for (let i = 1; i <= 14 && contrast(c, bg) < min; i++) c = mix(fg, target, i / 14);
  return c;
}
// text + background for a filled pill: pick the more readable text, darken/lighten the fill if needed
function pill(bg, light, darkText) {
  for (let i = 0; i <= 10; i++) {
    const fill = i ? mix(bg, light ? '#000000' : '#000000', i * 0.06) : bg;
    const cands = ['#ffffff', darkText];
    const best = cands.reduce((a, b) => (contrast(b, fill) > contrast(a, fill) ? b : a));
    if (contrast(best, fill) >= 4.5 || i === 10) return { fg: best, bg: fill };
  }
}
// nearest xterm-256 index (for terminals without truecolor, e.g. Terminal.app)
function to256(h) {
  const [r, g, b] = toRgb(h);
  const lv = [0, 95, 135, 175, 215, 255];
  const near = v => lv.reduce((bi, l, i) => (Math.abs(l - v) < Math.abs(lv[bi] - v) ? i : bi), 0);
  const ri = near(r), gi = near(g), bi = near(b);
  const cube = 16 + 36 * ri + 6 * gi + bi, cd = (lv[ri] - r) ** 2 + (lv[gi] - g) ** 2 + (lv[bi] - b) ** 2;
  const avg = (r + g + b) / 3, gl = Math.max(0, Math.min(23, Math.round((avg - 8) / 10))), gv = 8 + gl * 10;
  const gd = (gv - r) ** 2 + (gv - g) ** 2 + (gv - b) ** 2;
  return gd < cd ? 232 + gl : cube;
}
function sgr(h, kind, truecolor) {
  if (!h) return '';
  if (truecolor) { const [r, g, b] = toRgb(h); return `${kind === 'bg' ? 48 : 38};2;${r};${g};${b}`; }
  return `${kind === 'bg' ? 48 : 38};5;${to256(h)}`;
}

module.exports = { THEMES, ACCENTS, resolve, detect, mix, to256, sgr, contrast, ensure, pill, names: () => Object.keys(THEMES) };
