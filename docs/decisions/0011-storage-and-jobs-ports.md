# ADR-0011: StoragePort and JobsPort are built, Docker-first (D11)

Status: Accepted 2026-11-18, M0

Amends: the foundation's built port set, in which `StoragePort` and `JobsPort`
are designed but deferred until their triggers fire, and their Vercel-first
executor and storage choices —
[architecture.md §Ports (complete list)](../foundation/architecture.md#ports-complete-list),
[architecture.md §Storage and email ports](../foundation/architecture.md#storage-and-email-ports)
and [architecture.md §Background jobs and webhooks](../foundation/architecture.md#background-jobs-and-webhooks).

Divergence: D11 of [PRD §11.2](../PRD.md) · Relies on: Q3 ★A

## Context and why

The foundation's rule is "no port before its trigger", and both triggers fire in
Taskoid:

- **Storage**: attachments persist caller-supplied files (US-042), and exports
  outlive one request (US-063).
- **Jobs**: the trash purge after 30 days (ADR-0005), reminders within ±60 s,
  recurrence materialization, outbound webhook delivery with retries, export and
  import jobs, push relay calls and stalled-WorkLog detection (PRD §11.3).

What Taskoid changes is the executor and the defaults. The foundation wakes jobs
on Vercel with an external scheduler and treats the self-host worker as the
escape hatch. Taskoid's primary target is a resident container (ADR-0012),
hosted on Fly with R2 storage under Q3 ★A, so the self-host path is the main path.

## Decision

1. Both ports keep the foundation's shapes and rules: called only from
   use-cases, instantiated only in the composition root, keyed by tenant first.
   The tenant prefix is `workspaces/<workspaceId>/`.
2. `StoragePort` adds a presigned upload URL (60 s) next to `put`,
   `getSignedUrl` and `remove`. Adapters: local disk (the self-host default,
   PRD §12.4), any S3-compatible endpoint (MinIO, R2, B2) and an in-memory fake
   in tests. Sensitive downloads are proxied, never presigned (PRD §9.4).
3. `JobsPort` (`enqueue`, `schedule`) is backed by a Postgres outbox written in
   the same atomic statement as the domain change, and a pg-boss-style worker
   runs in the same image under `ROLE=web|worker|all` (`all` for minimal
   installs, the foundation's `WORKER_MODE=inline` idea).
4. The Vercel demo (ADR-0012) runs no jobs and stores no files.

## Consequences

- Every vendor SDK stays confined to one adapter. The foundation's
  `smtp-sdk-only-in-adapters-email` rule bans every `@aws-sdk/*` package outside
  the email adapter, so the S3 adapter needs that rule narrowed to the SES
  package and a storage rule added for the S3 package: each SDK is still
  confined to exactly one adapter, nothing is loosened.
- The architecture port list grows by two; Taskoid's architecture docs, not the
  foundation copy, record the built set.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: neither port exists, and no rule is loosened. |
| M1 (US-019, first deferred job), m1-09 | `JobsPort` (`enqueue`, `schedule`) lands in `server/core/ports.ts`. `config-regression/must-atomic.test.ts` proves the outbox insert (`enqueueJobsSql`) rides the single write-pipeline statement; `trash-revert-bulk.integration.test.ts` proves a failed audit insert rolls the job back with the delete. Depcruise `queue-library-only-in-adapters-jobs` and `jobs-adapter-only-from-composition` confine queue code to `server/adapters/jobs`, proven by `config-regression/jobs-boundary.test.ts`. `queue.integration.test.ts`: `two workers never run one job twice`, `a job whose lease expired runs again on another worker and the stale holder can no longer settle it`, `a duplicate trash purge running beside the first is harmless`, `a failed job retries then lands in dead state`; `trash-revert-bulk.integration.test.ts`: `purge removes only >30-day trash and keeps audit events`. |
| M3 (US-042) | `StoragePort` lands; `smtp-sdk-only-in-adapters-email` narrows to the SES package while a new storage rule confines the S3 SDK to `server/adapters/storage`, both with probes; a fake-adapter test asserts the workspace prefix and rejects `..` and absolute keys. |
| M4–M5 | Webhook delivery (US-052) and reminders and recurrence (US-061) run on `JobsPort`, with integration tests on the worker. |

## JobsPort w M1 (m1-09)

Kolejka to tabela `jobs` (migracja 0019) bez nowej zależności: worker pobiera
zadania pojedynczo przez `FOR UPDATE SKIP LOCKED` ze stałą, hojną dzierżawą
(15 min) i bierze kolejne dopiero po zakończeniu poprzedniego. Dostarczenie jest
co najmniej raz: gdy dzierżawa wygaśnie (awaria, zerwane połączenie albo handler
dłuższy niż dzierżawa), inny worker uruchamia zadanie ponownie, nawet jeśli
pierwszy jeszcze działa, dlatego **każdy handler musi być idempotentny**. Oba
obecne zadania są idempotentne z założenia, bo usuwają wiersze starsze od progu,
więc podwójne równoległe uruchomienie niczego nie psuje; nie ma przedłużania
dzierżawy ani strzeżenia skutków numerem próby. Ukończenie i porażka wymagają
numeru próby z dzierżawy, więc spóźniony worker nie zmieni stanu zadania
przejętego przez innego. Nieudane zadanie wraca z wykładniczym odstępem (30 s,
60 s, … do 1 h), a po `max_attempts` (domyślnie 5) zostaje oznaczone jako `dead`.
Purge kosza blokuje wiersze swoich tenantów i podbija `catalog_version` w tej
samej instrukcji, więc przywracanie zaplanowane przed purge ponawia się zamiast
wstawić z powrotem usunięty wiersz; sama instrukcja nie dotyka tabeli `jobs`,
więc żadna aktualizacja zadania nie czeka za tą blokadą. `dedupe_key`
(`<nazwa>:<data>`) skleja codzienne uruchomienia. Proces wybiera rolę przez
`ROLE=web|worker|all` (domyślnie `all`). Pierwsze zadania: `trash.purge`
(kosz starszy niż 30 dni) i `idempotency.purge` (`purge_idempotency_records()`
z ADR-0006); oba planują się codziennie o 00:05 UTC, a usunięcie zadania
dopisuje w tej samej instrukcji purge na dzień, w którym minie 30 dni.
Zadanie dopisuje następcę na kolejny dzień przed uruchomieniem, więc martwe
zadanie nie przerywa łańcucha, a worker co 6 godzin, przed pobraniem zadań,
czyści kolejkę i ponownie planuje oba zadania. Planowanie
(`ON CONFLICT DO NOTHING` na `dedupe_key`) czeka najwyżej na jedną równoległą
instrukcję wstawiającą ten sam klucz, czyszczenie pomija zablokowane wiersze
(`SKIP LOCKED`), a nieudane planowanie powtarza się w następnym obiegu pętli,
więc nie wstrzymuje zadań czekających w kolejce. Wykonane i martwe zadania są
usuwane po 30 dniach. Demo na Vercelu (ADR-0012) nie uruchamia workera.

Decyzja podjęta za Ciebie: zadania są dostarczane co najmniej raz, a handlery
muszą być idempotentne, zamiast przedłużania dzierżawy i strzeżenia skutków
numerem próby. Cofnięcie: „cofnij uproszczenie workera do at-least-once”.

Decyzja podjęta za Ciebie: własny outbox zamiast pg-boss — brak nowej
zależności i jej okresu karencji, a reguła depcruise i tak zamyka bibliotekę
w adapterze, gdyby trzeba było ją dodać. Cofnięcie: „cofnij własną kolejkę zamiast pg-boss”.

