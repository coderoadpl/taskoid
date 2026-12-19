import { z } from 'zod';

/**
 * Mailpit HTTP-API client for the runtime gates (DECIDE: Mailpit replaces the dev
 * email transport). Dev/e2e/CI boot the REAL smtp adapter pointed at a local
 * Mailpit that captures every send; the magic-link smoke/e2e phases read the
 * message back over Mailpit's HTTP API to recover the link, then follow it — the
 * same round-trip a human makes in the Mailpit inbox, with no in-app dev route.
 */

const messageListSchema = z.object({
  messages: z
    .object({
      ID: z.string(),
      To: z.array(z.object({ Address: z.string() })).default([]),
    })
    .array()
    .default([]),
});

const messageBodySchema = z.object({ Text: z.string().default(''), HTML: z.string().default('') });

const MAGIC_LINK = /https?:\/\/[^\s"'<>]*magic-link\/verify[^\s"'<>]*/;
const PASSWORD_RESET_LINK = /https?:\/\/[^\s"'<>]*auth\/reset-password\/[^\s"'<>]*/;
const EMAIL_VERIFICATION_LINK = /https?:\/\/[^\s"'<>]*auth\/verify-email[^\s"'<>]*/;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once Mailpit's API answers, or throws after `timeoutMs`. */
export const waitForMailpit = async (baseUrl: string, timeoutMs = 20000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/v1/messages?limit=1`);
      if (res.ok) return;
    } catch {
      // not accepting connections yet
    }
    await sleep(300);
  }
  throw new Error(`Mailpit did not become ready within ${timeoutMs / 1000}s at ${baseUrl}`);
};

/** Empties the Mailpit inbox so a run never picks up a stale, DB-invalid link. */
export const clearMailpit = async (baseUrl: string): Promise<void> => {
  await fetch(`${baseUrl}/api/v1/messages`, { method: 'DELETE' });
};

export interface LinkQuery {
  readonly timeoutMs?: number;
  readonly origin?: string;
}

/**
 * Polls Mailpit for a captured message addressed to `email` whose body carries a
 * URL matching `pattern`, and returns that URL. Every message to the address is
 * inspected, not just the newest, so an inbox holding both a sign-in link and a
 * reset link still yields the one being waited for. With `origin`, only links to
 * that server count, so a run sharing Mailpit with another run on the same host
 * never takes the other run's link. Throws after `timeoutMs`.
 */
const fetchLink = async (
  baseUrl: string,
  email: string,
  pattern: RegExp,
  description: string,
  { timeoutMs = 15000, origin }: LinkQuery,
): Promise<string> => {
  const target = email.toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const listRes = await fetch(`${baseUrl}/api/v1/messages?limit=200`);
    if (listRes.ok) {
      const { messages } = messageListSchema.parse(await listRes.json());
      const addressed = messages.filter((message) =>
        message.To.some((recipient) => recipient.Address.toLowerCase() === target),
      );
      for (const message of addressed) {
        const bodyRes = await fetch(`${baseUrl}/api/v1/message/${message.ID}`);
        if (!bodyRes.ok) continue;
        const body = messageBodySchema.parse(await bodyRes.json());
        const link = [body.Text, body.HTML]
          .flatMap((text) => text.match(new RegExp(pattern, 'g')) ?? [])
          .find((candidate) => origin === undefined || new URL(candidate).origin === new URL(origin).origin);
        if (link !== undefined) return link;
      }
    }
    await sleep(300);
  }
  throw new Error(`No ${description} captured for ${email} in Mailpit within ${timeoutMs / 1000}s`);
};

export const fetchMagicLink = (baseUrl: string, email: string, query: LinkQuery = {}): Promise<string> =>
  fetchLink(baseUrl, email, MAGIC_LINK, 'magic link', query);

/** The provider's reset callback URL, which redirects to the app's reset form. */
export const fetchPasswordResetLink = (baseUrl: string, email: string, query: LinkQuery = {}): Promise<string> =>
  fetchLink(baseUrl, email, PASSWORD_RESET_LINK, 'password-reset link', query);

/** The sign-up confirmation link; following it flips `emailVerified` and unlocks `tenant:create`. */
export const fetchEmailVerificationLink = (baseUrl: string, email: string, query: LinkQuery = {}): Promise<string> =>
  fetchLink(baseUrl, email, EMAIL_VERIFICATION_LINK, 'email-verification link', query);
