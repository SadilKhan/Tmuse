#!/usr/bin/env node
'use strict';
// "Ask Claude" helper. Runs inside a tmuse popup pane and streams the answer.
// Uses your installed `claude` CLI (Claude Code, your existing login) when available,
// otherwise the Anthropic SDK with ANTHROPIC_API_KEY / an `ant auth login` profile.
// usage: node ask.js <context.json>   (written by tmuse; deleted after reading)
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');

const ctxFile = process.argv[2];
const ctx = JSON.parse(fs.readFileSync(ctxFile, 'utf8'));
try { fs.unlinkSync(ctxFile); } catch {}

const MAX_LINES = 2000;
let output = ctx.text || '';
const lines = output.split('\n');
let truncatedNote = '';
if (lines.length > MAX_LINES) {
  output = lines.slice(-MAX_LINES).join('\n');
  truncatedNote = `(The output had ${lines.length} lines; only the last ${MAX_LINES} are included.)`;
}

const prompt = [
  'I am working in a terminal' + (ctx.cwd ? ` (current directory: ${ctx.cwd})` : '') + '.',
  ctx.cmd ? `I ran: \`${ctx.cmd}\`` + (ctx.exit != null ? ` (exit status ${ctx.exit})` : '') : 'Here is some text from my terminal.',
  truncatedNote,
  'Terminal output:',
  '```',
  output,
  '```',
  '',
  `Question: ${ctx.question}`,
  '',
  'Answer concisely for display in a terminal pane (plain text or simple markdown, no wide tables).',
].filter(Boolean).join('\n');

const dim = s => `\x1b[2m${s}\x1b[0m`;
process.stdout.write(`\x1b[1;35m◆ Claude\x1b[0m ${dim('— ' + ctx.question)}\n`);
if (truncatedNote) process.stdout.write(dim(truncatedNote) + '\n');
process.stdout.write('\n');

function waitKey(code) {
  process.stdout.write(dim('\n\n[press any key to close]'));
  try { process.stdin.setRawMode(true); } catch {}
  process.stdin.resume();
  process.stdin.once('data', () => process.exit(code));
}

function hasClaudeCli() {
  if (process.env.TMUSE_ASK_BACKEND === 'api') return false;
  try { execFileSync('/bin/sh', ['-c', 'command -v claude'], { stdio: 'ignore' }); return true; } catch { return false; }
}

async function viaApi() {
  let Anthropic;
  try { Anthropic = require('@anthropic-ai/sdk'); Anthropic = Anthropic.default || Anthropic; }
  catch { process.stdout.write('The Anthropic SDK is not installed (npm install in the tmuse folder).'); return waitKey(1); }
  const client = new Anthropic();
  try {
    const stream = client.beta.messages.stream({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      messages: [{ role: 'user', content: prompt }],
    });
    for await (const ev of stream) {
      if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') process.stdout.write(ev.delta.text.replace(/\n/g, '\r\n'));
    }
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') process.stdout.write('\r\n' + dim('[Claude declined to answer this request]'));
    waitKey(0);
  } catch (e) {
    const auth = /auth|api[_ ]key|401/i.test(String(e && e.message));
    process.stdout.write(`\x1b[31m${e && e.message || e}\x1b[0m` + (auth ? '\n\nSet ANTHROPIC_API_KEY, run `ant auth login`, or install Claude Code (`claude`).' : ''));
    waitKey(1);
  }
}

if (process.env.TMUSE_ASK_CMD) { // custom backend: prompt on stdin, answer on stdout
  const c = spawn('/bin/sh', ['-c', process.env.TMUSE_ASK_CMD], { stdio: ['pipe', 'inherit', 'inherit'] });
  c.stdin.end(prompt);
  c.on('close', code => waitKey(code || 0));
} else if (hasClaudeCli()) {
  const c = spawn('claude', ['-p'], { stdio: ['pipe', 'inherit', 'inherit'], cwd: ctx.cwd && fs.existsSync(ctx.cwd) ? ctx.cwd : process.cwd() });
  c.stdin.end(prompt);
  c.on('error', () => viaApi());
  c.on('close', code => waitKey(code || 0));
} else viaApi();
