import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildCliBinary } from './cli-binary.js';

const dir = mkdtempSync(join(tmpdir(), 'taskoid-lock-'));
const barrier = join(dir, 'barrier.cjs');
const binary = join(dir, 'taskoid');
const children = new Set<ChildProcess>();

beforeAll(async () => {
  // Per-child pipes have no shared delivery order. Only the append log measures overlap.
  writeFileSync(barrier, `
    const fs = require('node:fs');
    const timers = require('node:timers/promises');
    const rename = fs.renameSync;
    const record = (event) => fs.appendFileSync(process.env.WITNESS, event + process.pid + '\\n');
    if (process.argv.includes('https://delayed.test')) process.on('exit', () => fs.readSync(0, Buffer.alloc(1)));
    const sleep = timers.setTimeout;
    let waiting = false;
    timers.setTimeout = function(ms, ...args) {
      if (!waiting && ms === 50) { waiting = true; fs.writeSync(3, 'W'); }
      return sleep(ms, ...args);
    };
    fs.renameSync = function(from, to) {
      if (!String(to).endsWith('/config.json')) return rename(from, to);
      record('E');
      fs.writeSync(3, 'E');
      if (fs.readSync(0, Buffer.alloc(1)) !== 1) throw Error('missing release');
      rename(from, to);
      record('L');
      fs.writeSync(3, 'L');
    };
    require('node:module').syncBuiltinESMExports();
  `);
  await buildCliBinary(binary);
}, 120_000);

afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

const latch = () => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
};

const witness = (source: boolean) => {
  const home = mkdtempSync(join(dir, 'state #?%-'));
  const lock = join(home, '.config', 'taskoid', 'locks', 'oauth-refresh.lock.sqlite');
  const log = join(home, 'witness');
  const peak = () => {
    const active = new Set<string>();
    let high = 0;
    for (const line of readFileSync(log, 'utf8').trim().split('\n')) {
      const pid = line.slice(1);
      if (line.startsWith('E')) active.add(pid);
      else active.delete(pid);
      high = Math.max(high, active.size);
    }
    expect(active.size).toBe(0);
    return high;
  };
  const launch = (label: string) => {
    const origin = `https://${label}.test`;
    const argv = ['--json', 'origin', 'use', origin];
    const child = spawn(source ? process.execPath : binary,
      source ? ['--import', 'tsx', resolve('packages/cli/src/main.ts'), ...argv] : argv, {
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'], env: { HOME: home, WITNESS: log, PATH: process.env['PATH'], NODE_OPTIONS: `--require=${barrier}` },
      });
    children.add(child);
    const waiting = latch();
    const entered = latch();
    let out = '';
    let err = '';
    child.stdout.on('data', (data: Buffer) => { out += data.toString(); });
    child.stderr.on('data', (data: Buffer) => { err += data.toString(); });
    const events = child.stdio[3];
    if (!events) throw new Error('No witness pipe');
    events.on('data', (data: Buffer) => {
      for (const message of data.toString()) {
        if (message === 'W') waiting.resolve();
        if (message === 'E') entered.resolve();
      }
    });
    const closed = new Promise<void>((done) => {
      child.once('close', () => {
        children.delete(child);
        if (child.signalCode === 'SIGKILL') appendFileSync(log, `K${String(child.pid)}\n`);
        done();
      });
    });
    const until = (event: Promise<void>) => Promise.race([event, closed.then(() => { throw new Error(`premature exit: ${err} ${out}`); })]);
    const finish = async (kill = false) => {
      if (kill) child.kill('SIGKILL');
      else child.stdin.end('!');
      await closed;
      expect(err).toBe('');
      if (kill) {
        expect(child.signalCode).toBe('SIGKILL');
        expect(out).toBe('');
      } else {
        expect(child.exitCode).toBe(0);
        expect(JSON.parse(out)).toEqual({ ok: true, data: { origin } });
      }
    };
    return { child, finish, entered: () => until(entered.promise), waiting: () => until(waiting.promise) };
  };
  return { launch, lock, peak, profiles: () => Object.keys(z.object({ profiles: z.record(z.string(), z.unknown()) })
    .parse(JSON.parse(readFileSync(join(home, '.config', 'taskoid', 'config.json'), 'utf8'))).profiles).sort() };
};

it('declares the lock runtime minimum for the workspace and packaged CLI', () => {
  for (const file of ['package.json', 'packages/cli/package.json']) {
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ engines: { node: '>=24.15.0 <25' } });
  }
});

for (const source of [true, false]) {
  describe(source ? 'CLI source' : 'single-file CLI', { timeout: 45_000 }, () => {
    it('measures exclusion even when the previous leave callback is delayed', async () => {
      const w = witness(source);
      const first = w.launch('delayed');
      await first.entered();
      const pipe = first.child.stdio[3];
      if (!pipe || !('pause' in pipe)) throw new Error('Missing witness channel');
      pipe.pause();
      const second = w.launch('following');
      await second.waiting();
      first.child.stdin.write('!');
      await second.entered();
      pipe.resume();
      await Promise.all([first.finish(), second.finish()]);
      expect(w.peak()).toBe(1);
    });

    it('releases after SIGKILL and excludes two concurrent waiters without replacing the inode', async () => {
      const w = witness(source);
      const holder = w.launch('holder');
      await holder.entered();
      const inode = statSync(w.lock).ino;
      await holder.finish(true);
      const next = w.launch('next');
      await next.entered();
      const a = w.launch('first');
      const b = w.launch('second');
      await Promise.all([a.waiting(), b.waiting()]);
      await next.finish();
      await Promise.race([a.entered(), b.entered()]);
      await Promise.all([a.finish(), b.finish()]);
      expect(w.peak()).toBe(1);
      expect(statSync(w.lock).ino).toBe(inode);
      expect(w.profiles()).toEqual(['https://first.test', 'https://next.test', 'https://second.test']);
    });

    it('never steals from a SIGSTOPped holder even after a waiter dies and mtime ages by a minute', async () => {
      const w = witness(source);
      const holder = w.launch('holder');
      await holder.entered();
      expect(holder.child.kill('SIGSTOP')).toBe(true);
      const old = new Date(Date.now() - 60_000);
      utimesSync(w.lock, old, old);
      const waiter = w.launch('killed');
      await waiter.waiting();
      await waiter.finish(true);
      const survivor = w.launch('survivor');
      await survivor.waiting();
      expect(holder.child.kill('SIGCONT')).toBe(true);
      await holder.finish();
      await survivor.entered();
      await survivor.finish();
      expect(w.peak()).toBe(1);
      expect(w.profiles()).toEqual(['https://holder.test', 'https://survivor.test']);
    });
  });
}
