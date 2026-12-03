# ADR-0019: A private Tailscale listener for one workspace (D19, US-029)

Status: Accepted 2026-12-03, M2.5

Amends: the foundation's session-based authentication boundary in
[architecture §Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy)
and the tenant resolution step in [architecture §Authorization](../foundation/architecture.md#authorization).
The default-deny capability checks at use-case entry are unchanged.

## Decision

- Better Auth remains the default. The opt-in mode pins one HTTPS Serve origin,
  one Tailscale login, one persisted Taskoid user ID, and one immutable workspace
  public ID. Node binds to `127.0.0.1`. The loopback transport marks each accepted
  request in memory; generic fetch and serverless requests cannot acquire that
  mark from HTTP headers. There is no session, cookie, or bearer fallback.
- The owner grant and enabled human actor must already exist and are read on
  each authenticated request. `X-Tenant` may confirm the chosen workspace slug
  but cannot select another. A conflicting domain assignment fails closed.
- For writes, an explicitly declared `/api/v1` audited contract is required. The
  existing write pipeline receives the owner's user ID, a real workspace actor
  ID, and the declared host and session. The actor is either the owner's human
  actor or an enabled agent provisioned for that exact kind and host. Those
  declarations are audit metadata, not proof of device or session identity.
  Existing human-only rules, idempotency, and audit integrity still apply.
- The private listener does not serve the Web SPA, Better Auth, anonymous tenant
  discovery, legacy mutations or SSE. Each poll of the changes feed authenticates
  again. Only the health probes require no owner login on the allowed authorities;
  the private API never grants CORS.

## Trust boundary and enforcement

The Node process and `tailscaled` must share a trusted host. Serve is the only
HTTP proxy to this listener, Funnel must be off, and untrusted local processes
must not reach the listener. All approved devices using the same account act as
one owner. An approved client can declare `human`; actor-based rules apply to the
bound declaration, not to an independently authenticated device or operator.
The runtime rejects serverless, incompatible provisioners, backfill listeners and
worker-only starts. Local request tests cover mode selection and denied ingress;
Postgres integration reads back attributed writes via the API and actor rows.
See the [setup and rollback runbook](../tailscale-single-owner.md).
Revert phrase for API-only operation with per-request changes polling:
`cofnij prywatne API Tailscale bez SPA i SSE`.
