const ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
] as const;
const INITIAL_STATE = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19] as const;
const WORD = 4;
const BLOCK = 64;

const rotateRight = (value: number, bits: number): number => (value >>> bits) | (value << (32 - bits));

const paddedMessage = (text: string): DataView => {
  const message = new TextEncoder().encode(text);
  const blocks = new Uint8Array(Math.ceil((message.length + 9) / BLOCK) * BLOCK);
  blocks.set(message);
  blocks[message.length] = 0x80;
  const view = new DataView(blocks.buffer);
  const bits = message.length * 8;
  view.setUint32(blocks.length - 8, Math.floor(bits / 0x1_0000_0000));
  view.setUint32(blocks.length - 4, bits >>> 0);
  return view;
};

const fillSchedule = (schedule: DataView, input: DataView, offset: number): void => {
  for (let round = 0; round < ROUND_CONSTANTS.length; round += 1) {
    if (round < 16) {
      schedule.setUint32(round * WORD, input.getUint32(offset + round * WORD));
      continue;
    }
    const early = schedule.getUint32((round - 15) * WORD);
    const late = schedule.getUint32((round - 2) * WORD);
    const sigma0 = rotateRight(early, 7) ^ rotateRight(early, 18) ^ (early >>> 3);
    const sigma1 = rotateRight(late, 17) ^ rotateRight(late, 19) ^ (late >>> 10);
    schedule.setUint32(round * WORD, schedule.getUint32((round - 16) * WORD) + sigma0 + schedule.getUint32((round - 7) * WORD) + sigma1);
  }
};

const compress = (state: DataView, schedule: DataView): void => {
  let a = state.getUint32(0);
  let b = state.getUint32(4);
  let c = state.getUint32(8);
  let d = state.getUint32(12);
  let e = state.getUint32(16);
  let f = state.getUint32(20);
  let g = state.getUint32(24);
  let h = state.getUint32(28);
  ROUND_CONSTANTS.forEach((constant, round) => {
    const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
    const choice = (e & f) ^ (~e & g);
    const first = (h + sum1 + choice + constant + schedule.getUint32(round * WORD)) >>> 0;
    const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
    const majority = (a & b) ^ (a & c) ^ (b & c);
    h = g;
    g = f;
    f = e;
    e = (d + first) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (first + sum0 + majority) >>> 0;
  });
  [a, b, c, d, e, f, g, h].forEach((value, index) => {
    state.setUint32(index * WORD, state.getUint32(index * WORD) + value);
  });
};

export const sha256Hex = (text: string): string => {
  const input = paddedMessage(text);
  const state = new DataView(new ArrayBuffer(INITIAL_STATE.length * WORD));
  INITIAL_STATE.forEach((value, index) => {
    state.setUint32(index * WORD, value);
  });
  const schedule = new DataView(new ArrayBuffer(ROUND_CONSTANTS.length * WORD));
  for (let offset = 0; offset < input.byteLength; offset += BLOCK) {
    fillSchedule(schedule, input, offset);
    compress(state, schedule);
  }
  return INITIAL_STATE.map((_, index) => state.getUint32(index * WORD).toString(16).padStart(8, '0')).join('');
};
