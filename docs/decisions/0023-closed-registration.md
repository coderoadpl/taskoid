# ADR-0023: Closed registration with Taskoid's own accounts (D23)

Status: Accepted 2026-12-28, M5.

Amends: "users register/login with email+password or magic link" (FR-6 in
[foundation PRD §5 Functional Requirements](../foundation/prd-agentproofarch-foundation.md#5-functional-requirements))
and the public `/register` route
([architecture.md §Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy)),
only for instances that set `SIGN_IN_POLICY=closed-registration`. The default
stays `open`.

Relates: [ADR-0014](0014-oauth-authorization-server-and-pats.md) (tokens and the
OAuth server work unchanged on top of this sign-in),
[ADR-0016](0016-personal-workspace-provisioning.md) (the workspace is still
provisioned once, with the first account),
[ADR-0022](0022-together-oidc-upstream-sign-in.md) (`together-only` and its
upstream sign-in keep their behaviour).

## Context

A public instance had two choices: `open`, where anyone creates an account, and
`together-only`, which needs a live upstream issuer. An owner who wants a public
host before such an issuer exists had no safe setting.

## Decision

1. **A third policy, `SIGN_IN_POLICY=closed-registration`.** Existing accounts
   sign in with a password, a passkey and a second factor, and with a magic link
   when mail is configured. No request creates a user.
2. **Three independent refusals on the server.** A route allowlist answers `404`
   to every Better Auth path that registers, links or unlinks; Better Auth's own
   sign-up switches are off for password and magic link; and a hook before user
   creation refuses whatever reaches it. A route that a Better Auth upgrade adds
   is therefore closed until it is listed. The web app hides sign-up from
   `/api/config`, but nothing depends on that.
3. **Answers do not tell whether an address has an account.** Sign-in, magic link
   and password reset answer alike for both, and mail leaves in the background,
   so the time a relay takes says nothing either.
4. **Strict boot.** The policy needs `TASKOID_AUTH_MODE=better-auth`,
   `TENANT_CREATION=closed`, an https `APP_BASE_URL`, `SECURE_COOKIES=true` and
   `AUTH_RATE_LIMIT=on`. Only a development server on `localhost` may skip the
   last three.
5. **No mail is an explicit state, `EMAIL_TRANSPORT=none`.** Magic link, mailed
   password reset and address confirmation are then not mounted and not shown. No
   link is written to a log in place of a message.
6. **The owner issues the first password.** `pnpm run db:first-account` creates
   the account without a password. `pnpm run db:password-link` prints a link to
   the set-password page for an existing account. The token has 256 random bits,
   lives 15 minutes, works once and is stored as Better Auth's own reset token.
   A new link removes every earlier link and mailed reset. Using it signs the
   account out everywhere. The token sits in the URL fragment, which a browser
   does not send, so no proxy or access log records it. The same command is the
   recovery path.
7. **An upstream identity provider stays cheap to add.** `user.id` is Taskoid's
   own, and the `TOGETHER_OIDC_*` block can be set next to this policy: it signs
   in the one account that `db:link-owner` linked by `(issuer, subject)`.
   Implicit linking by email is off. Google sign-in is not offered under this
   policy, because a new Google identity could only be linked by email.

## Consequences

- An open port to the internet now carries password sign-in. The limiter allows 3
  sign-in attempts per 10 seconds for one client address and path. There is no
  password lockout per account: it would let a stranger lock the owner out. The
  second factor does lock for 15 minutes after 10 wrong codes, which needs the
  right password first. Guessing from
  many addresses is limited only by the strength of the password, so set up a
  passkey or a second factor right after the first sign-in.
- The limiter sees the client address only when `AUTH_TRUSTED_PROXIES` names the
  proxies and the load balancer in front keeps the address. Otherwise all clients
  share one bucket: guessing stays slow, but a stranger can use up the owner's
  attempts.
- A password link does not revoke API tokens or connected apps and does not
  remove passkeys or a second factor. After a suspected takeover revoke those in
  Settings, or in the database when they keep the owner out (runbook §12).
- Whoever can run a command in the server's environment or write to the database
  can take over an account. That was already true.
- Adding a person needs a future invitation decision. This ADR adds none.
