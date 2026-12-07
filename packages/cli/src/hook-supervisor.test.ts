import { PassThrough, Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { forwardStdin } from './hook-supervisor.js';

const slowSink = (highWaterMark: number) => {
  const received: Buffer[] = [];
  const sink = new Writable({
    highWaterMark,
    write(chunk: Buffer, _encoding, callback) {
      received.push(chunk);
      setImmediate(callback);
    },
  });
  const finished = new Promise<void>((resolve) => { sink.once('finish', () => { resolve(); }); });
  return { sink, finished, bytes: () => Buffer.concat(received).length };
};

const counted = (source: PassThrough) => {
  const counts = { pause: 0, resume: 0 };
  source.on('pause', () => { counts.pause += 1; });
  source.on('resume', () => { counts.resume += 1; });
  return counts;
};

describe('forwardStdin', () => {
  it('forwards a small payload whole and ends the target', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1024);
    forwardStdin(source, sink, 10_000);
    source.end(Buffer.alloc(300, 1));
    await finished;
    expect(bytes()).toBe(300);
  });

  it('pauses the source while the target is full and resumes it on drain', async () => {
    const source = new PassThrough();
    const counts = counted(source);
    const { sink, finished, bytes } = slowSink(256);
    forwardStdin(source, sink, 1_000_000);
    let peak = 0;
    source.on('data', () => { peak = Math.max(peak, sink.writableLength); });
    for (let index = 0; index < 64; index += 1) source.write(Buffer.alloc(128, index));
    source.end();
    await finished;
    expect(bytes()).toBe(64 * 128);
    expect(counts.pause).toBeGreaterThan(1);
    expect(counts.resume).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(256 + 128);
  });

  it('stops reading and ends the target one byte past the cap', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1 << 20);
    forwardStdin(source, sink, 1001);
    for (let index = 0; index < 10; index += 1) source.write(Buffer.alloc(300, index));
    await finished;
    expect(bytes()).toBe(1001);
    expect(source.isPaused()).toBe(true);
    expect(source.listenerCount('data')).toBe(0);
  });

  it('ends the target when the source fails', async () => {
    const source = new PassThrough();
    const { sink, finished, bytes } = slowSink(1024);
    forwardStdin(source, sink, 10_000);
    source.write(Buffer.alloc(10, 1));
    source.destroy(new Error('stdin broke'));
    await finished;
    expect(bytes()).toBe(10);
  });
});
