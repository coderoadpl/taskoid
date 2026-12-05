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
  ID, the host label, and the declared session. On an owner device, the actor is
  either the owner's human actor or an enabled agent provisioned for the declared
  kind and host. For a tagged node, the host is bound by the amendment below.
  The session is audit metadata, not proof of session identity. Existing human-only
  rules, idempotency, and audit integrity still apply.
- The private listener does not serve the Web SPA, Better Auth, anonymous tenant
  discovery, legacy mutations or SSE. Each poll of the changes feed authenticates
  again. Only health probes bypass authentication on the allowed authorities;
  the private API never grants CORS.

## Trust boundary and enforcement

The Node process and `tailscaled` must share a trusted host. Serve is the only
HTTP proxy to this listener, Funnel must be off, and untrusted local processes
must not reach the listener. All approved user devices of the owner account act
as one owner and can declare `human`; allow-listed tagged nodes can write only as
agents bound to their host label. Actor declarations from an owner device are not
independently authenticated device or operator identities.
The runtime rejects serverless, incompatible provisioners, backfill listeners and
worker-only starts. Local request tests cover mode selection and denied ingress;
Postgres integration reads back attributed writes via the API and actor rows.
See the [setup and rollback runbook](../tailscale-single-owner.md).
Revert phrase for API-only operation with per-request changes polling:
`cofnij prywatne API Tailscale bez SPA i SSE`.

## Amendment 2026-12-05: tagged fleet nodes (U29-2, U29-5)

Tailscale Serve does not send `Tailscale-User-*` headers for tagged devices.
When the login header is absent and `TASKOID_TAILSCALE_TAGGED_AGENTS` is set,
Taskoid asks the local `tailscaled` daemon for the caller's identity. It sends a
WhoIs request over the LocalAPI Unix socket using the single tailnet address
written by Serve in `X-Forwarded-For`. That address is captured only on marked
native-loopback requests, before the generic forwarded-header normalization.

A node must be tagged, not shared in, and in the Serve origin's tailnet. Exactly
one allow-listed tag must match. Tags, not node names, bind host labels because
only tag owners can assign tags. A tagged node can read with the owner's
workspace permissions but does not inherit the owner's human actor. For a tagged
node, `GET /api/v1/me` returns `actor: null` because a read selects no actor.
On writes it must use an enabled agent of the requested kind provisioned for the
bound label. It must supply `Taskoid-Session`; it can omit `Taskoid-Host`, but if
supplied the host must exactly match the bound label. `Taskoid-Actor: human` is
not accepted from a tagged node.

A missing or invalid address, unknown or untagged node without a login header,
shared-in or foreign node, or a node with no matching tag gets `401`. Multiple
matches, a `human` claim, or a mismatched host get `403`. LocalAPI failures
other than an unknown peer get `503`. WhoIs is not cached and does not run for
requests that carry a login header. Owner devices can still declare `human`;
that Phase-1 risk remains until M5. The trusted-host and Serve-only boundary is
unchanged.

Revert phrase: `cofnij tożsamość tagowanych węzłów Tailscale`.
