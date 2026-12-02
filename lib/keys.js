'use strict';
// tmux-style key names <-> terminal input sequences.

const FINAL = { A: 'Up', B: 'Down', C: 'Right', D: 'Left', H: 'Home', F: 'End', Z: 'BTab', P: 'F1', Q: 'F2', R: 'F3', S: 'F4' };
const TILDE = { 1: 'Home', 2: 'IC', 3: 'DC', 4: 'End', 5: 'PPage', 6: 'NPage', 7: 'Home', 8: 'End', 11: 'F1', 12: 'F2', 13: 'F3', 14: 'F4', 15: 'F5', 17: 'F6', 18: 'F7', 19: 'F8', 20: 'F9', 21: 'F10', 23: 'F11', 24: 'F12' };
const MODS = { 2: 'S-', 3: 'M-', 4: 'M-S-', 5: 'C-', 6: 'C-S-', 7: 'C-M-', 8: 'C-M-S-' };
const ALIASES = {
  pageup: 'PPage', pgup: 'PPage', ppage: 'PPage', pagedown: 'NPage', pgdn: 'NPage', npage: 'NPage',
  enter: 'Enter', return: 'Enter', esc: 'Escape', escape: 'Escape', bspace: 'BSpace', backspace: 'BSpace',
  delete: 'DC', dc: 'DC', insert: 'IC', ic: 'IC', space: 'Space', tab: 'Tab', btab: 'BTab',
  up: 'Up', down: 'Down', left: 'Left', right: 'Right', home: 'Home', end: 'End',
};

function charKey(c) {
  const code = c.charCodeAt(0);
  if (c === '\r' || c === '\n') return 'Enter';
  if (c === '\t') return 'Tab';
  if (c === '\x1b') return 'Escape';
  if (c === '\x7f' || c === '\b') return c === '\b' ? 'C-h' : 'BSpace';
  if (c === ' ') return 'Space';
  if (code === 0) return 'C-Space';
  if (code < 27) return 'C-' + String.fromCharCode(code + 96);
  if (code < 32) return 'C-' + String.fromCharCode(code + 64);
  return c;
}

// Canonical form: modifiers in C-M-S- order, ctrl letters lowercase, named keys normalised.
function canon(name) {
  if (!name) return null;
  let s = String(name), mods = { C: false, M: false, S: false };
  if (/^\^./.test(s)) { mods.C = true; s = s.slice(1); }
  while (/^[CMSAcmsa]-./.test(s)) { const m = s[0].toUpperCase(); mods[m === 'A' ? 'M' : m] = true; s = s.slice(2); }
  let base = ALIASES[s.toLowerCase()] || (/^f\d{1,2}$/i.test(s) ? s.toUpperCase() : s);
  if (mods.C && base.length === 1) {
    base = base.toLowerCase();
    if (base === 'm') { base = 'Enter'; mods.C = false; }
    else if (base === 'i') { base = 'Tab'; mods.C = false; }
    else if (base === '[') { base = 'Escape'; mods.C = false; }
    else if (base === ' ') base = 'Space';
  }
  if (base === ' ') base = 'Space';
  if (mods.S && base.length === 1 && /[a-z]/.test(base)) { base = base.toUpperCase(); mods.S = false; }
  return (mods.C ? 'C-' : '') + (mods.M ? 'M-' : '') + (mods.S ? 'S-' : '') + base;
}

// Raw input token (one key) -> canonical name, or null if unknown.
function inputToKey(v) {
  if (!v) return null;
  let m;
  if (v.length > 2 && v[0] === '\x1b' && v[1] === '\x1b') { const k = inputToKey(v.slice(1)); return k ? canon('M-' + k) : null; }
  if ((m = /^\x1b\[(\d+)(?::\d*)*(?:;(\d+)(?::(\d+))?)?(?:;[\d:]*)?u$/.exec(v))) { // kitty keyboard protocol
    const code = +m[1], mods = (+m[2] || 1) - 1;
    if (+m[3] === 3) return null; // key release
    const base = { 9: 'Tab', 13: 'Enter', 27: 'Escape', 127: 'BSpace', 8: 'BSpace', 32: 'Space' }[code] || (code >= 57344 || code < 32 ? null : String.fromCodePoint(code));
    if (!base) return null;
    return canon((mods & 4 ? 'C-' : '') + (mods & 2 ? 'M-' : '') + (mods & 1 ? 'S-' : '') + base);
  }
  if ((m = /^\x1b\[1;(\d+):(\d+)([A-DHFPQRS])$/.exec(v))) { if (+m[2] === 3) return null; return canon((MODS[m[1]] || '') + FINAL[m[3]]); }
  if ((m = /^\x1b\[(\d+);(\d+):(\d+)~$/.exec(v))) { if (+m[3] === 3) return null; const k = TILDE[m[1]]; return k ? canon((MODS[m[2]] || '') + k) : null; }
  if ((m = /^\x1b\[(?:1;(\d+))?([A-DHFPQRSZ])$/.exec(v))) return canon((MODS[m[1]] || '') + FINAL[m[2]]);
  if ((m = /^\x1bO(\d*)([A-DHFPQRS])$/.exec(v))) return canon((MODS[m[1]] || '') + FINAL[m[2]]);
  if ((m = /^\x1b\[(\d+)(?:;(\d+))?~$/.exec(v))) { const k = TILDE[m[1]]; return k ? canon((MODS[m[2]] || '') + k) : null; }
  if (v[0] === '\x1b' && v.length > 1 && v[1] !== '[' && v[1] !== 'O') {
    const rest = v.slice(1);
    if ([...rest].length === 1) return canon('M-' + charKey(rest));
    return null;
  }
  if (v === '\x1bO' || v === '\x1b[') return canon('M-' + v[1]);
  if ([...v].length === 1) return canon(charKey(v));
  return null;
}

const REV_FINAL = Object.fromEntries(Object.entries(FINAL).map(([k, v]) => [v, k]));
const REV_TILDE = { IC: 2, DC: 3, PPage: 5, NPage: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
const MODNUM = { 'S-': 2, 'M-': 3, 'M-S-': 4, 'C-': 5, 'C-S-': 6, 'C-M-': 7, 'C-M-S-': 8 };

// Canonical key name -> bytes to send to an application.
function keyToInput(name, appCursor = false) {
  const k = canon(name); if (!k) return '';
  const m = /^((?:C-)?(?:M-)?(?:S-)?)(.+)$/.exec(k);
  const mods = m[1], base = m[2];
  const simple = { Enter: '\r', Tab: '\t', Escape: '\x1b', BSpace: '\x7f', Space: ' ', BTab: '\x1b[Z' };
  if (REV_FINAL[base] && base !== 'BTab') {
    if (!mods) return (appCursor && 'ABCD'.includes(REV_FINAL[base]) ? '\x1bO' : (/^F[1-4]$/.test(base) ? '\x1bO' : '\x1b[')) + REV_FINAL[base];
    return `\x1b[1;${MODNUM[mods]}${REV_FINAL[base]}`;
  }
  if (REV_TILDE[base]) return `\x1b[${REV_TILDE[base]}${mods ? ';' + MODNUM[mods] : ''}~`;
  let s;
  if (simple[base] != null) s = simple[base];
  else if ([...base].length === 1) s = base;
  else return '';
  if (mods.includes('C-')) {
    if (base === 'Space') s = '\x00';
    else if (s.length === 1 && /[a-z@[\\\]^_?]/i.test(s)) s = s === '?' ? '\x7f' : String.fromCharCode(s.toUpperCase().charCodeAt(0) & 31);
  }
  if (mods.includes('M-')) s = '\x1b' + s;
  return s;
}

module.exports = { canon, inputToKey, keyToInput };
