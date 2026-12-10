#!/usr/bin/env node
/**
 * DEVELOPMENT ONLY — a tiny local SMTP "sink" (Mailpit replacement for
 * machines without Docker). It accepts every message on 127.0.0.1 and writes
 * it as a raw .eml file into a folder; nothing is relayed anywhere.
 *
 *   node scripts/dev-mail-sink.mjs [--port 1125] [--dir <folder>]
 *
 * Point the backend at it for a local run (process env overrides backend/.env):
 *   EMAIL_SMTP_HOST=127.0.0.1 EMAIL_SMTP_PORT=1125 EMAIL_SMTP_SECURE=false
 *   EMAIL_SMTP_USER= EMAIL_SMTP_PASSWORD=
 *
 * The console shows only counts, never message contents (they contain OTPs
 * and invite tokens). Read the .eml files like you would read your inbox.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

export function createMailSink({ port = 1125, dir }) {
  mkdirSync(dir, { recursive: true });
  let count = 0;
  const server = createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let data = [];
    let rcpt = [];
    const reply = (line) => socket.write(`${line}\r\n`);
    reply('220 oneauth-dev-mail-sink ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let idx;
      while ((idx = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            count += 1;
            const file = join(dir, `${Date.now()}-${String(count).padStart(5, '0')}.eml`);
            const raw = data.map((l) => (l.startsWith('..') ? l.slice(1) : l)).join('\r\n');
            writeFileSync(file, `X-Sink-Rcpt: ${rcpt.join(', ')}\r\n${raw}\r\n`, { mode: 0o600 });
            data = [];
            rcpt = [];
            reply('250 OK stored');
            process.stdout.write(`mail-sink: ${count} message(s) stored\n`);
          } else {
            data.push(line);
          }
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === 'EHLO') {
          socket.write('250-oneauth-dev-mail-sink\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n');
        } else if (cmd === 'HELO') reply('250 oneauth-dev-mail-sink');
        else if (cmd === 'MAIL') reply('250 OK');
        else if (cmd === 'RCPT') {
          const m = /<([^>]*)>/.exec(line);
          if (m) rcpt.push(m[1]);
          reply('250 OK');
        } else if (cmd === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (cmd === 'RSET') {
          data = [];
          rcpt = [];
          reply('250 OK');
        } else if (cmd === 'NOOP') reply('250 OK');
        else if (cmd === 'QUIT') {
          reply('221 Bye');
          socket.end();
        } else reply('502 Command not implemented');
      }
    });
    socket.on('error', () => undefined);
  });
  return new Promise((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolveListen(server));
  });
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('dev-mail-sink.mjs')) {
  const port = Number(arg('port', process.env.MAIL_SINK_PORT ?? '1125'));
  const dir = resolve(arg('dir', process.env.MAIL_SINK_DIR ?? join(process.cwd(), '.dev-mail')));
  createMailSink({ port, dir }).then(
    () => process.stdout.write(`mail-sink: listening on 127.0.0.1:${port}, writing to ${dir}\n`),
    (error) => {
      process.stderr.write(`mail-sink: cannot listen on ${port}: ${error.message}\n`);
      process.exit(1);
    },
  );
}
