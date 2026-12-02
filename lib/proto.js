'use strict';
// Client <-> server framing over a unix socket: [type:1 byte][length:4 bytes BE][payload].
// client->server: H hello(json) · I input(utf8) · R resize(json) · C command(json)
// server->client: O output(utf8) · X exit(json {reason}) · D command result(json {ok, out})
const os = require('os');
const fs = require('fs');
const path = require('path');

function encode(type, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload ?? null));
  const head = Buffer.alloc(5);
  head.write(type, 0, 1, 'latin1');
  head.writeUInt32BE(body.length, 1);
  return Buffer.concat([head, body]);
}

class Decoder {
  constructor(onMsg) { this.buf = Buffer.alloc(0); this.onMsg = onMsg; }
  feed(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 5) {
      const n = this.buf.readUInt32BE(1);
      if (this.buf.length < 5 + n) break;
      const type = String.fromCharCode(this.buf[0]);
      const body = this.buf.subarray(5, 5 + n);
      this.buf = this.buf.subarray(5 + n);
      this.onMsg(type, body);
    }
  }
}

function socketDir() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'u';
  const base = process.env.TMUSE_TMPDIR || (process.platform !== 'darwin' && process.env.XDG_RUNTIME_DIR) || os.tmpdir();
  const dir = path.join(base, `tmuse-${uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(dir, 0o700); } catch {}
  return dir;
}
const socketPath = name => path.join(socketDir(), name);
function stateDir() {
  const dir = path.join(process.env.TMUSE_HOME || path.join(os.homedir(), '.tmuse'), 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
const statePath = name => path.join(stateDir(), `${name.replace(/[^\w.-]/g, '_')}.json`);

module.exports = { encode, Decoder, socketDir, socketPath, stateDir, statePath };
