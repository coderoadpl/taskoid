import { writeFileSync } from 'node:fs';
export const loginLockPreload = (file: string, expire: boolean, extra = ''): string => {
  writeFileSync(file, String.raw`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const write = fs.writeFileSync;
const stat = fs.statSync;
const wall = Date.now.bind(Date);
const monotonic = performance.now.bind(performance);
let offset = 0;
let marked = false;
Date.now = () => wall() + offset;
Object.defineProperty(performance, 'now', { configurable: true, value: () => monotonic() + offset });
fs.statSync = function (path, ...args) {
  const result = stat.call(fs, path, ...args);
  if (!String(path).endsWith('oauth-refresh.lock')) return result;
  return new Proxy(result, { get(target, key, receiver) {
    return key === 'mtimeMs' ? Date.now() : Reflect.get(target, key, receiver);
  } });
};
fs.writeFileSync = function (path, ...args) {
  try { return write.call(fs, path, ...args); }
  catch (error) {
    if (!marked && String(path).endsWith('oauth-refresh.lock') && error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      marked = true;
      process.stderr.write('lock-wait\n');
      if (${String(expire)}) offset = 20000;
    }
    throw error;
  }
};
syncBuiltinESMExports();
${extra}
`);
  return file;
};
