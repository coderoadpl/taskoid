# ADR-0008: Polish and English UI, PL + EN date parsing, transliterated slugs (D8)

Status: Accepted 2026-11-18, M0

Amends: the foundation non-goal "No i18n in v1 (UI copy in English)", its
deferred "i18n insurance rules" and the accepted slug residual —
[foundation PRD §6 Non-Goals](../foundation/prd-agentproofarch-foundation.md#6-non-goals-out-of-scope),
[backlog.md §Product platform](../foundation/backlog.md#product-platform-trigger-named-per-entry)
(trigger: first non-English tenant requirement) and
[backlog.md §Verification residuals](../foundation/backlog.md#verification-residuals-accepted-report-only)
(the slug value object drops diacritic letters).

Divergence: D8 of [PRD §11.2](../PRD.md)

## Context and why

The foundation's trigger has fired: the owner is Polish, writes tasks in Polish
and English, and dictates them by voice. Quick add must understand "jutro o 9",
"w piątek" and "every Monday" alike (PRD §7.11), with Europe/Warsaw DST and
Polish declension handled [R07 §6](../research/07-views-methodologies-and-filters.md).

The slug residual is no longer theoretical either: a workspace or project named
"Zakupy łódzkie" turns into a near-empty slug, because the foundation's slug
value object drops diacritic letters instead of transliterating them.

## Decision

1. The web UI ships Polish and English message catalogs. The locale comes from
   the workspace (`locale: pl | en`, PRD §6.2), with a per-user override.
   During startup, the browser can reuse the last resolved locale for that
   user and workspace.
2. Dates and numbers are formatted with `Intl` in the workspace timezone; the
   stored form is never localized.
3. The quick-add parser and the recurrence phrases understand Polish and English
   (`packages/domain`), backed by a corpus that includes DST, month ends and
   leap days (NFR-22).
4. API errors keep an English `detail`; clients branch on `code` (ADR-0013) and
   translate by code, so the contract stays language-neutral.
5. Slugs transliterate Polish letters (`ą→a`, `ł→l`, `ż→z`, …) before
   stripping; the stored slug stays ASCII.

## Consequences

- Every user-facing string goes through a catalog, which adds a lint and test
  burden to every UI story from M2 on.
- Visual baselines (foundation ADR-0008) stay rendered in English for
  determinism, with Polish screenshots added only for the shell.

## Enforcement

The [foundation shell split](../foundation/decisions/0011-layout-layer.md)
continues to isolate the stateful shell from other web modules. The shell's
translated refresh notice reads a pure store; only that store is visible to
the query client, not the shell. The theme may import the single browser
preference utility, not the rest of the web library.

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: `packages/domain/src/slug.ts` is unchanged and the UI copy is English. |
| M1 (US-007) | A domain test: "Zażółć gęślą jaźń" slugs to `zazolc-gesla-jazn`. |
| M2 (US-024) | A catalog parity test (every key in both locales, with the same placeholders); a lint ban on literal JSX text in `web/src/features` and `web/src/components`, with a config-regression probe. |
| M2 (US-025) | The PL/EN quick-add corpus runs in `check`. |

`packages/domain/src/workspace.test.ts` enforces M1 (US-007) with
`Zażółć gęślą jaźń slugs to zazolc-gesla-jazn`. Normalization decomposes
Unicode characters and explicitly transliterates `ł`; existing slug tests still
run. [ADR-0016](0016-personal-workspace-provisioning.md) describes the workspace
defaults.
