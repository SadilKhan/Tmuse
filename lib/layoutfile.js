'use strict';
// Project layout files (~/.tmuse/layouts/<name>.yml). tmuxinator-style files mostly work too.
//
//   root: ~/code/app
//   windows:
//     - name: editor
//       layout: main-vertical          # even-horizontal | even-vertical | main-* | tiled
//       panes:
//         - nvim .
//         - cmd: npm run dev
//           cwd: web
//           focus: true
//     - logs: tail -f log/dev.log       # shorthand  <name>: <command>
const fs = require('fs');
const os = require('os');
const path = require('path');
const YAML = require('yaml');

const dir = () => path.join(process.env.TMUSE_HOME || path.join(os.homedir(), '.tmuse'), 'layouts');
const expand = p => (p ? String(p).replace(/^~(?=\/|$)/, os.homedir()) : p);

function resolve(name) {
  if (/[/.]/.test(name) && fs.existsSync(name)) return path.resolve(name);
  for (const ext of ['.yml', '.yaml', '.json']) { const f = path.join(dir(), name + ext); if (fs.existsSync(f)) return f; }
  return null;
}
function list() {
  let files = [];
  try { files = fs.readdirSync(dir()).filter(f => /\.(ya?ml|json)$/.test(f)); } catch {}
  return files.map(f => {
    const name = f.replace(/\.(ya?ml|json)$/, '');
    try { const l = load(path.join(dir(), f)); return { name, summary: `${l.windows.length} window(s): ${l.windows.map(w => w.name || '?').join(', ')}${l.root ? '  (' + l.root.replace(os.homedir(), '~') + ')' : ''}` }; }
    catch (e) { return { name, summary: `error: ${e.message}` }; }
  });
}

function normPane(p, base) {
  if (p == null) return { cmd: null, cwd: base };
  if (typeof p === 'string') return { cmd: p, cwd: base };
  if (typeof p === 'object' && !p.cmd && !p.command && Object.keys(p).length === 1 && typeof Object.values(p)[0] !== 'object') { // tmuxinator: - name: cmd
    return { cmd: String(Object.values(p)[0]), cwd: base };
  }
  const cmd = p.cmd || p.command || (Array.isArray(p.commands) ? p.commands.join(' && ') : null);
  return { cmd, cwd: p.cwd ? path.resolve(base || os.homedir(), expand(p.cwd)) : base, focus: !!p.focus };
}
function normWindow(w, base, i) {
  if (typeof w === 'string') return { name: w, layout: null, panes: [{ cmd: null, cwd: base }] };
  let name = w.name, body = w;
  if (!w.name && !w.panes && Object.keys(w).length === 1) { name = Object.keys(w)[0]; body = Object.values(w)[0]; } // tmuxinator: - editor: {...} | - logs: cmd
  if (typeof body === 'string' || body == null) return { name, layout: null, panes: [{ cmd: body || null, cwd: base }] };
  const wcwd = body.root || body.cwd ? path.resolve(base || os.homedir(), expand(body.root || body.cwd)) : base;
  const panes = (body.panes && body.panes.length ? body.panes : [null]).map(p => normPane(p, wcwd));
  return { name: name || `win${i + 1}`, layout: body.layout || null, tree: body.tree || null, focus: !!body.focus, panes };
}
function load(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const doc = file.endsWith('.json') ? JSON.parse(raw) : YAML.parse(raw);
  if (!doc || !Array.isArray(doc.windows) || !doc.windows.length) throw new Error('needs a "windows:" list');
  const root = doc.root ? path.resolve(expand(doc.root)) : null;
  return { name: doc.name || path.basename(file).replace(/\.\w+$/, ''), root, windows: doc.windows.map((w, i) => normWindow(w, root, i)) };
}
function save(name, data) {
  fs.mkdirSync(dir(), { recursive: true });
  const file = path.join(dir(), name + '.yml');
  fs.writeFileSync(file, `# tmuse layout — start it with: tmuse up ${name}\n` + YAML.stringify(data));
  return file;
}
module.exports = { dir, resolve, list, load, save };
