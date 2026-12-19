import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import { APIError, createAuthEndpoint } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { z } from 'zod';

import { resolveUpstreamOwner } from '#core/index.js';
import type { UpstreamOwnerPolicy, UpstreamSignInPort } from '#core/index.js';

export const TOGETHER_PROVIDER_ID = 'together';
export const TOGETHER_SIGN_IN_PATH = '/sign-in/together';
export const TOGETHER_CALLBACK_PATH = '/together/callback';

export const TOGETHER_SIGN_IN_POLICY = {
  transactionTtlSeconds: 10 * 60,
  binderBytes: 32,
  rateLimitWindowSeconds: 60,
  rateLimitMax: 10,
  defaultReturnPath: '/app',
  failurePath: '/login?error=sign_in_failed',
  denialPath: '/login?error=sign_in_denied',
} as const;

export type TogetherSignInEvent =
  | { event: 'auth.upstream.signed_in'; subjectHash: string }
  | { event: 'auth.upstream.denied'; reason: string; subjectHash: string }
  | { event: 'auth.upstream.client_rejected'; stage: 'start' | 'callback'; reason: string }
  | { event: 'auth.upstream.failed'; stage: 'start' | 'callback'; reason: string };

export interface TogetherSignInSettings {
  upstream: UpstreamSignInPort;
  owner: UpstreamOwnerPolicy;
  appBaseUrl: string;
  secureCookies: boolean;
  report: (event: TogetherSignInEvent) => void;
}

export const togetherRedirectUri = (appBaseUrl: string): string =>
  new URL(`/api/auth${TOGETHER_CALLBACK_PATH}`, appBaseUrl).toString();

export const togetherReturnPath = (candidate: unknown, appBaseUrl: string): string => {
  const fallback = TOGETHER_SIGN_IN_POLICY.defaultReturnPath;
  if (typeof candidate !== 'string' || !candidate.startsWith('/')) return fallback;
  if (!URL.canParse(candidate, appBaseUrl)) return fallback;
  const resolved = new URL(candidate, appBaseUrl);
  if (resolved.origin !== new URL(appBaseUrl).origin) return fallback;
  return `${resolved.pathname}${resolved.search}${resolved.hash}`;
};

const BINDER_COOKIE_NAME = 'taskoid.oidc';
const UNEXPECTED_FAILURE = 'unexpected_error';

const transactionSchema = z.object({
  nonce: z.string().min(1),
  codeVerifier: z.string().min(1),
  returnPath: z.string().min(1),
  binderHash: z.string().min(1),
});

const startBodySchema = z.object({ callbackURL: z.string().optional() }).optional();
const linkedAccountsSchema = z.array(z.object({ userId: z.string() }));
const reasonSchema = z.object({ reason: z.string() });

const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url');

const transactionIdentifier = (state: string): string => `together-oidc:${sha256(state)}`;

const sameDigest = (left: string, right: string): boolean => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};

const reasonOf = (details: unknown): string => {
  const parsed = reasonSchema.safeParse(details);
  return parsed.success ? parsed.data.reason : UNEXPECTED_FAILURE;
};

const upstreamFailure = (stage: 'start' | 'callback', reason: string): TogetherSignInEvent =>
  reason === 'invalid_client'
    ? { event: 'auth.upstream.client_rejected', stage, reason }
    : { event: 'auth.upstream.failed', stage, reason };

type CallbackOutcome =
  | { kind: 'signed-in'; location: string }
  | { kind: 'failed'; reason: string }
  | { kind: 'denied'; reason: string; subject: string };

export const togetherSignIn = (settings: TogetherSignInSettings) => {
  const binderPrefix = settings.secureCookies ? 'host' : undefined;
  const binderAttributes = (maxAge: number) => ({
    httpOnly: true,
    secure: settings.secureCookies,
    sameSite: 'lax' as const,
    path: '/',
    maxAge,
    ...(settings.secureCookies ? { prefix: 'host' as const } : {}),
  });
  const appUrl = (path: string): string => new URL(path, settings.appBaseUrl).toString();

  return {
    id: 'together-sign-in',
    endpoints: {
      signInTogether: createAuthEndpoint(
        TOGETHER_SIGN_IN_PATH,
        { method: 'POST', body: startBodySchema },
        async (ctx) => {
          const unavailable = (reason: string) => {
            settings.report(upstreamFailure('start', reason));
            return APIError.from('SERVICE_UNAVAILABLE', {
              code: 'SIGN_IN_UNAVAILABLE',
              message: 'Sign-in is temporarily unavailable',
            });
          };
          const started = await settings.upstream.begin();
          if (!started.ok) throw unavailable(reasonOf(started.error.details));

          const { state, nonce, codeVerifier } = started.value.transaction;
          const binder = randomBytes(TOGETHER_SIGN_IN_POLICY.binderBytes).toString('base64url');
          const stored = await ctx.context.internalAdapter
            .createVerificationValue({
              identifier: transactionIdentifier(state),
              value: JSON.stringify({
                nonce,
                codeVerifier,
                returnPath: togetherReturnPath(ctx.body?.callbackURL, settings.appBaseUrl),
                binderHash: sha256(binder),
              }),
              expiresAt: new Date(Date.now() + TOGETHER_SIGN_IN_POLICY.transactionTtlSeconds * 1000),
            })
            .then(() => true)
            .catch(() => false);
          if (!stored) throw unavailable(UNEXPECTED_FAILURE);

          ctx.setCookie(
            BINDER_COOKIE_NAME,
            binder,
            binderAttributes(TOGETHER_SIGN_IN_POLICY.transactionTtlSeconds),
          );
          return ctx.json({ url: started.value.authorizationUrl });
        },
      ),
      togetherCallback: createAuthEndpoint(
        TOGETHER_CALLBACK_PATH,
        { method: 'GET', requireRequest: true },
        async (ctx) => {
          const complete = async (): Promise<CallbackOutcome> => {
            if (!ctx.request) return { kind: 'failed', reason: 'request_missing' };
            const params = new URL(ctx.request.url).searchParams;
            const binder = ctx.getCookie(BINDER_COOKIE_NAME, binderPrefix);
            if (!binder) return { kind: 'failed', reason: 'binder_missing' };
            const states = params.getAll('state');
            const state = states[0];
            if (states.length !== 1 || !state) return { kind: 'failed', reason: 'state_missing' };

            const row = await ctx.context.internalAdapter.consumeVerificationValue(
              transactionIdentifier(state),
            );
            if (!row) return { kind: 'failed', reason: 'state_unknown' };
            const transaction = transactionSchema.safeParse(JSON.parse(row.value));
            if (!transaction.success) return { kind: 'failed', reason: 'transaction_malformed' };
            if (!sameDigest(sha256(binder), transaction.data.binderHash)) {
              return { kind: 'failed', reason: 'binder_mismatch' };
            }

            const identity = await settings.upstream.complete(params, {
              state,
              nonce: transaction.data.nonce,
              codeVerifier: transaction.data.codeVerifier,
            });
            if (!identity.ok) return { kind: 'failed', reason: reasonOf(identity.error.details) };

            const owner = await resolveUpstreamOwner(identity.value, {
              policy: settings.owner,
              links: {
                findLinkedUserIds: async (subject) =>
                  linkedAccountsSchema
                    .parse(
                      await ctx.context.adapter.findMany({
                        model: 'account',
                        where: [
                          { field: 'providerId', value: TOGETHER_PROVIDER_ID },
                          { field: 'accountId', value: subject },
                        ],
                      }),
                    )
                    .map((account) => account.userId),
              },
            });
            if (!owner.ok) {
              return {
                kind: 'denied',
                reason: reasonOf(owner.error.details),
                subject: identity.value.subject,
              };
            }

            const user = await ctx.context.internalAdapter.findUserById(owner.value.userId);
            if (!user) return { kind: 'failed', reason: 'owner_missing' };
            const session = await ctx.context.internalAdapter.createSession(user.id);
            await setSessionCookie(ctx, { session, user });
            settings.report({
              event: 'auth.upstream.signed_in',
              subjectHash: sha256(identity.value.subject),
            });
            return { kind: 'signed-in', location: appUrl(transaction.data.returnPath) };
          };

          const outcome = await complete().catch(
            (): CallbackOutcome => ({ kind: 'failed', reason: UNEXPECTED_FAILURE }),
          );
          ctx.setCookie(BINDER_COOKIE_NAME, '', binderAttributes(0));
          if (outcome.kind === 'signed-in') throw ctx.redirect(outcome.location);
          if (outcome.kind === 'denied') {
            settings.report({
              event: 'auth.upstream.denied',
              reason: outcome.reason,
              subjectHash: sha256(outcome.subject),
            });
            throw ctx.redirect(
              `${appUrl(TOGETHER_SIGN_IN_POLICY.denialPath)}#subject=${encodeURIComponent(outcome.subject)}`,
            );
          }
          settings.report(upstreamFailure('callback', outcome.reason));
          throw ctx.redirect(appUrl(TOGETHER_SIGN_IN_POLICY.failurePath));
        },
      ),
    },
    rateLimit: [
      {
        pathMatcher: (path: string) =>
          path === TOGETHER_SIGN_IN_PATH || path === TOGETHER_CALLBACK_PATH,
        window: TOGETHER_SIGN_IN_POLICY.rateLimitWindowSeconds,
        max: TOGETHER_SIGN_IN_POLICY.rateLimitMax,
      },
    ],
  };
};
