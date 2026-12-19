import type { Message } from '../../lib/copy.js';

export const TOGETHER_RETURN_PATH = '/app';

export const leaveForIssuer = (url: string): void => window.location.assign(url);

export interface SignInNotice {
  message: Message;
  subject: string | null;
}

const NOTICE_BY_ERROR: ReadonlyMap<string, Message> = new Map([
  ['sign_in_failed', 'togetherSignInFailed'],
  ['sign_in_denied', 'togetherSignInDenied'],
  ['sign_in_unavailable', 'togetherSignInUnavailable'],
]);

const SUBJECT_PATTERN = /^[\x21-\x7e]{1,255}$/;

const deniedSubject = (hash: string): string | null => {
  const subject = new URLSearchParams(hash.replace(/^#/, '')).get('subject');
  return subject !== null && SUBJECT_PATTERN.test(subject) ? subject : null;
};

export const readSignInNotice = (search: string, hash: string): SignInNotice | null => {
  const error = new URLSearchParams(search).get('error');
  const message = error === null ? undefined : NOTICE_BY_ERROR.get(error);
  if (message === undefined) return null;
  return { message, subject: error === 'sign_in_denied' ? deniedSubject(hash) : null };
};
