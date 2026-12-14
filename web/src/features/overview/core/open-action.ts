import type { WorkLogOpen } from '@taskoid/domain';

export type OpenAction =
  | { readonly kind: 'link'; readonly url: string }
  | { readonly kind: 'copyLink'; readonly text: string }
  | { readonly kind: 'copyCommand'; readonly text: string }
  | { readonly kind: 'copy'; readonly text: string; readonly label: string };

const WEB_PROTOCOLS: readonly string[] = ['http:', 'https:'];

export const isWebUrl = (value: string) => URL.canParse(value) && WEB_PROTOCOLS.includes(new URL(value).protocol);

const SHELL_SAFE = /^[\w@%+=:,./-]+$/u;
const shellWord = (word: string) => (SHELL_SAFE.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);

export const openAction = (open: WorkLogOpen): OpenAction => {
  switch (open.kind) {
    case 'url':
      return isWebUrl(open.url) ? { kind: 'link', url: open.url } : { kind: 'copyLink', text: open.url };
    case 'terminal': {
      const command = open.argv.map(shellWord).join(' ');
      return { kind: 'copyCommand', text: open.cwd === null ? command : `cd ${shellWord(open.cwd)} && ${command}` };
    }
    case 'copy':
      return { kind: 'copy', text: open.text, label: open.label };
  }
};
