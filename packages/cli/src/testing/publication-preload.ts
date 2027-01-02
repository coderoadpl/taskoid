import { writeFileSync } from 'node:fs';

export const publicationPreload = (file: string, failure: 'directory' | 'rename'): string => {
  writeFileSync(file, String.raw`
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
const config = join(process.env.HOME, '.config', 'taskoid', 'config.json');
const rename = fs.renameSync;
const sync = fs.fsyncSync;
let published = false;
fs.renameSync = function (from, to) {
  const result = rename.call(fs, from, to);
  if (String(to) === config) {
    published = true;
    if (${JSON.stringify(failure)} === 'rename') throw Object.assign(new Error('fixture rename uncertainty'), { code: 'EIO' });
  }
  return result;
};
fs.fsyncSync = function (fd) {
  if (published && fs.fstatSync(fd).isDirectory()) throw Object.assign(new Error('fixture directory uncertainty'), { code: 'EIO' });
  return sync.call(fs, fd);
};
syncBuiltinESMExports();
`);
  return file;
};
