'use strict';
// Status-line format language (tmux-compatible):  #[fg=..,bg=..,bold]  #{var}  #{?cond,a,b}
// #{==:a,b} #{!=:..} #{||:..} #{&&:..}  #{=N:var} #{=-N:var}  #{b:var} #{d:var}  #{s/x/y/:var}
// #W #I #S #P #T #H #h #D #F  ##  #(shell command)  and strftime (%H:%M %d-%b-%y …).
const { execFile } = require('child_process');

const SHORT = { W: 'window_name', I: 'window_index', S: 'session_name', P: 'pane_index', T: 'pane_title', H: 'host', h: 'host_short', D: 'pane_id', F: 'window_flags' };

// split s at top-level commas (ignoring commas nested inside #{ } / #[ ])
function splitTop(s, max = Infinity) {
  const parts = []; let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '#' && (s[i + 1] === '{' || s[i + 1] === '[')) { depth++; i++; continue; }
    if ((c === '}' || c === ']') && depth > 0) { depth--; continue; }
    if (c === ',' && depth === 0 && parts.length < max - 1) { parts.push(s.slice(start, i)); start = i + 1; }
  }
  parts.push(s.slice(start));
  return parts;
}
// index of the brace matching s[open] ('{')
function matchBrace(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

const shellCache = new Map(); // cmd -> {value, at, running}
function shellValue(cmd, onUpdate) {
  let e = shellCache.get(cmd);
  const now = Date.now();
  if (!e) { e = { value: '', at: 0, running: false }; shellCache.set(cmd, e); }
  if (!e.running && now - e.at > 10000) {
    e.running = true;
    execFile('/bin/sh', ['-c', cmd], { timeout: 5000, maxBuffer: 1 << 20 }, (err, stdout) => {
      e.running = false; e.at = Date.now();
      const v = String(stdout || '').split('\n')[0];
      if (v !== e.value) { e.value = v; if (onUpdate) onUpdate(); }
    });
  }
  return e.value;
}

function truthy(v) { return v !== '' && v !== '0' && v != null; }

// expand #{...}, #X and #(...) — leaves #[...] style markers in place
function expand(s, vars, opts = {}) {
  if (s == null) return '';
  s = String(s);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c !== '#') { out += c; continue; }
    const n = s[i + 1];
    if (n === '#') { out += '#'; i++; continue; }
    if (n === '[') { // style block: its contents may contain #{...}
      let depth = 0, e = -1;
      for (let k = i + 2; k < s.length; k++) { if (s[k] === '{') depth++; else if (s[k] === '}') depth--; else if (s[k] === ']' && depth <= 0) { e = k; break; } }
      if (e < 0) { out += s.slice(i); break; }
      out += '#[' + expand(s.slice(i + 2, e), vars, opts) + ']'; i = e; continue;
    }
    if (n === '(') {
      let depth = 0, e = -1;
      for (let k = i + 1; k < s.length; k++) { if (s[k] === '(') depth++; else if (s[k] === ')') { depth--; if (depth === 0) { e = k; break; } } }
      if (e < 0) { out += s.slice(i); break; }
      out += opts.shell === false ? '' : shellValue(expand(s.slice(i + 2, e), vars, opts), opts.onUpdate);
      i = e; continue;
    }
    if (n === '{') {
      const e = matchBrace(s, i + 1);
      if (e < 0) { out += s.slice(i); break; }
      out += evalBrace(s.slice(i + 2, e), vars, opts);
      i = e; continue;
    }
    if (SHORT[n]) { out += lookup(SHORT[n], vars); i++; continue; }
    out += c;
  }
  return out;
}
function lookup(name, vars) {
  const v = vars[name];
  if (typeof v === 'function') { const r = v(); return r == null ? '' : String(r); }
  return v == null ? '' : String(v);
}
function evalBrace(body, vars, opts) {
  if (body.startsWith('?')) {
    const [cond, a = '', b = ''] = splitTop(body.slice(1), 3);
    const cv = /^[a-z_@][\w@-]*$/.test(cond) ? lookup(cond, vars) : expand(cond, vars, opts);
    return expand(truthy(cv) ? a : b, vars, opts);
  }
  let m;
  if ((m = /^(==|!=|<|>|<=|>=|\|\||&&|m|m\/r):(.*)$/s.exec(body))) {
    const [a = '', b = ''] = splitTop(m[2], 2).map(x => (/^[a-z_@][\w@-]*$/.test(x) && m[1] !== 'm' ? lookup(x, vars) || x : expand(x, vars, opts)));
    const A = expand(a, vars, opts), B = expand(b, vars, opts);
    switch (m[1]) {
      case '==': return A === B ? '1' : '0';
      case '!=': return A !== B ? '1' : '0';
      case '<': return A < B ? '1' : '0';
      case '>': return A > B ? '1' : '0';
      case '<=': return A <= B ? '1' : '0';
      case '>=': return A >= B ? '1' : '0';
      case '||': return truthy(A) || truthy(B) ? '1' : '0';
      case '&&': return truthy(A) && truthy(B) ? '1' : '0';
      case 'm': case 'm/r': try { return new RegExp(m[1] === 'm/r' ? A : A.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')).test(B) ? '1' : '0'; } catch { return '0'; }
    }
  }
  if ((m = /^=(-?\d+)(?:\/([^:]*))?:(.*)$/s.exec(body))) {
    const n = parseInt(m[1], 10), v = valueOf(m[3], vars, opts), arr = [...v];
    if (Math.abs(n) >= arr.length) return v;
    return n >= 0 ? arr.slice(0, n).join('') + (m[2] || '') : (m[2] || '') + arr.slice(n).join('');
  }
  if ((m = /^p(-?\d+):(.*)$/s.exec(body))) { const n = parseInt(m[1], 10), v = valueOf(m[2], vars, opts); return n >= 0 ? v.padEnd(n) : v.padStart(-n); }
  if ((m = /^b:(.*)$/s.exec(body))) return valueOf(m[1], vars, opts).replace(/\/+$/, '').split('/').pop();
  if ((m = /^d:(.*)$/s.exec(body))) { const v = valueOf(m[1], vars, opts); return v.slice(0, Math.max(0, v.lastIndexOf('/'))) || '/'; }
  if ((m = /^l:(.*)$/s.exec(body))) return m[1];
  if ((m = /^t:(.*)$/s.exec(body))) { const v = Number(valueOf(m[1], vars, opts)); return v ? new Date(v * 1000).toString().slice(0, 24) : ''; }
  if ((m = /^s\/((?:\\\/|[^/])*)\/((?:\\\/|[^/])*)\/(i?):(.*)$/s.exec(body))) {
    try { return valueOf(m[4], vars, opts).replace(new RegExp(m[1], 'g' + m[3]), m[2]); } catch { return ''; }
  }
  if ((m = /^[TE]:(.*)$/s.exec(body))) return expand(lookup(m[1], vars), vars, opts);
  return lookup(body, vars);
}
function valueOf(x, vars, opts) { return /^[a-z_@][\w@-]*$/.test(x) ? lookup(x, vars) : expand(x, vars, opts); }

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONL = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function strftime(s, d = new Date()) {
  const p = (n, w = 2, c = '0') => String(n).padStart(w, c);
  return s.replace(/%([a-zA-Z%])/g, (m0, k) => {
    switch (k) {
      case 'H': return p(d.getHours()); case 'M': return p(d.getMinutes()); case 'S': return p(d.getSeconds());
      case 'I': return p(d.getHours() % 12 || 12); case 'l': return p(d.getHours() % 12 || 12, 2, ' '); case 'p': return d.getHours() < 12 ? 'AM' : 'PM'; case 'P': return d.getHours() < 12 ? 'am' : 'pm';
      case 'd': return p(d.getDate()); case 'e': return p(d.getDate(), 2, ' '); case 'm': return p(d.getMonth() + 1); case 'y': return p(d.getFullYear() % 100); case 'Y': return String(d.getFullYear());
      case 'a': return DAY[d.getDay()]; case 'A': return DAYL[d.getDay()]; case 'b': case 'h': return MON[d.getMonth()]; case 'B': return MONL[d.getMonth()];
      case 'j': return p(Math.floor((d - new Date(d.getFullYear(), 0, 0)) / 864e5), 3); case 'u': return String(d.getDay() || 7); case 'w': return String(d.getDay());
      case 'R': return `${p(d.getHours())}:${p(d.getMinutes())}`; case 'T': return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`; case 'D': return `${p(d.getMonth() + 1)}/${p(d.getDate())}/${p(d.getFullYear() % 100)}`;
      case 'F': return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; case 'Z': return ''; case 'z': return ''; case 's': return String(Math.floor(d / 1000)); case '%': return '%';
      default: return m0;
    }
  });
}

// apply one #[...] directive list to a style {fg, bg, attrs:Set}
function applyStyle(st, spec, base) {
  for (const part of spec.split(/[,\s]+/).filter(Boolean)) {
    const [k, v] = part.split('=');
    if (k === 'fg') st.fg = v === 'default' ? base.fg : v;
    else if (k === 'bg') st.bg = v === 'default' ? base.bg : v;
    else if (k === 'default' || k === 'none') { if (k === 'default') { st.fg = base.fg; st.bg = base.bg; } st.attrs = new Set(k === 'default' ? base.attrs : []); }
    else if (k.startsWith('no')) st.attrs.delete(k.slice(2) === 'bright' ? 'bold' : k.slice(2));
    else if (['bold', 'bright', 'dim', 'italics', 'underscore', 'blink', 'reverse', 'strikethrough', 'overline'].includes(k)) st.attrs.add(k === 'bright' ? 'bold' : k);
    // align=, list=, range=, fill=, push-default, pop-default: layout hints, ignored
  }
}
// parse a style string ("fg=red,bg=#282a36,bold") into a style object
function parseStyle(spec, base = { fg: null, bg: null, attrs: new Set() }) {
  const st = { fg: base.fg, bg: base.bg, attrs: new Set(base.attrs) };
  if (spec) applyStyle(st, String(spec), base);
  return st;
}
// full render: expand, strftime, then split into styled segments
function render(fmtStr, vars, base, opts = {}) {
  let s = expand(fmtStr, vars, opts);
  if (opts.time !== false) s = strftime(s);
  const segs = [];
  let st = { fg: base.fg, bg: base.bg, attrs: new Set(base.attrs) };
  let i = 0, txt = '';
  const push = () => { if (txt) segs.push({ text: txt, fg: st.fg, bg: st.bg, attrs: new Set(st.attrs) }); txt = ''; };
  while (i < s.length) {
    if (s[i] === '#' && s[i + 1] === '[') {
      const e = s.indexOf(']', i);
      if (e > 0) { push(); st = { fg: st.fg, bg: st.bg, attrs: new Set(st.attrs) }; applyStyle(st, s.slice(i + 2, e), base); i = e + 1; continue; }
    }
    txt += s[i] === '\n' || s[i] === '\t' ? ' ' : s[i]; i++;
  }
  push();
  return segs;
}
const width = segs => segs.reduce((a, s) => a + [...s.text].length, 0);
function truncate(segs, n) {
  const outL = []; let left = n;
  for (const s of segs) { if (left <= 0) break; const a = [...s.text]; if (a.length <= left) { outL.push(s); left -= a.length; } else { outL.push({ ...s, text: a.slice(0, left).join('') }); left = 0; } }
  return outL;
}

module.exports = { expand, render, strftime, parseStyle, width, truncate, truthy };
