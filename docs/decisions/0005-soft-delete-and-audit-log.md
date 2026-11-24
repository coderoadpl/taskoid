# ADR-0005: Soft delete for listed aggregates and an append-only audit log (D5)

Status: Accepted 2026-11-18, M0

Amends: the foundation rules "Hard delete is the default" and "OUT OF SCOPE —
audit trail" —
[architecture.md §Data lifecycle](../foundation/architecture.md#data-lifecycle).

Divergence: D5 of [PRD §11.2](../PRD.md) · Relies on: Q12 ★A

## Context and why

The foundation keeps the soft-deleting surface tiny because every query must
remember `deleted_at IS NULL`, and it defers an audit trail until a compliance
or contractual requirement appears. Taskoid's requirement is the product
itself. "Agent-proof" (PRD §1.3) means a misbehaving agent cannot cause damage
the human cannot see and undo:

- pain 14 in [R00](../research/00-owner-pain-points.md): changes and deletions
  by agents with no trace of who did them;
- P2: every write is attributed to an actor, and for agents to a token, host and
  session;
- the UI offers Undo for 10 s, the audit log offers revert for 7 days, and
  approved Plans offer "Undo all" (Q12 ★A routes destructive agent operations
  through Plans).

architecture.md itself says that a real audit need is "a new aggregate with its
own retention, not a telemetry setting", and that soft delete is legitimate for
an aggregate with a real trash requirement. Taskoid takes both doors the
foundation leaves open; what differs is the size of the surface.

## Decision

1. Six aggregates are soft-deleted: tasks, projects, comments, attachments,
   views and labels. Everything else is hard-deleted as the foundation
   prescribes.
2. Every query of a soft-deleted aggregate filters `deleted_at IS NULL`, and a
   partial unique index covers every natural key, exactly as the foundation
   requires. The trash keeps items 30 days, then a purge job (ADR-0011) removes
   them and their storage objects.
3. `AuditEvent` (PRD §6.16) is an append-only aggregate with a `seq` that is
   monotonic per workspace and doubles as the change-feed cursor (PRD §10.3).
   The audit row is written in the same atomic statement as the domain change,
   using the foundation's MUST-ATOMIC idiom, so no write exists without its
   event.
4. `POST /api/v1/audit/{id}/revert` restores `before` values within 7 days if
   the entity has not changed since; otherwise it returns 409 `conflict` with
   `reason: "stale_revert"`.

## Consequences

- Six aggregates is no longer "tiny", so review alone cannot carry the filter
  rule; Taskoid adds a probe (below) where the foundation relies on review.
- Audit volume grows with agent activity; retention and export follow PRD §14.4.
- Tenant offboarding stays one cascading delete: audit rows FK-chain to the
  workspace like every tenant-scoped table.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: the demo `todos` and `cards` stay hard-deleted. |
| M1 (US-019), m1-09 | `config-regression/soft-delete.test.ts`: every read of `tasks`, `projects` and `labels` in `server/adapters/db` states its liveness (`deleted_at IS NULL`, an explicit trash predicate or `isNull(<table>.deletedAt)`), and every natural-key unique index on them is partial on `deleted_at IS NULL`; both checks fail on planted violations. Comments, attachments and views have no repositories yet and join the probe's list when they land. `trash-revert-bulk.integration.test.ts`: `deleted task disappears from lists, appears in trash, restores with history intact`. |
| M1 (US-018), m1-04 | `write-pipeline.integration.test.ts`: `rejects UPDATE and direct DELETE but allows owning-tenant offboarding cascade`, `allocates gap-free workspace sequences under concurrent unrelated writes`, `rolls back the domain write and receipt when its audit insert fails`, `pages the authorized audit log on seq without leaking other tenants`. `audit.test.ts` proves authorize-first owner/admin reads. Task creation records session user, session, request id, declared source/host and optional key; actor/token/plan ids remain nullable until their milestones. |
| M1 (US-018), m1-09 | `trash-revert-bulk.integration.test.ts`: `revert of an unchanged entity restores it`, `revert of a changed entity returns conflict stale_revert`, `refuses events older than seven days with stale_revert`; `audit-revert.test.ts` covers create, delete and restore events of tasks, projects, labels, statuses and sections. |
| M4 | Audit reads are filtered by project access (PRD §9.4), covered by the NFR-32 suite. |

## m1-04 boundary

`GET /api/v1/audit` requires `audit:read` (owner/admin only), with an opaque
base-36 sequence cursor and a 200-event cap. Sequence values travel as decimal
strings, avoiding JavaScript bigint precision loss. `Taskoid-Source` is a closed
enum (default `api`); `Taskoid-Host` and `Idempotency-Key` are bounded to 255
visible ASCII characters. These declarations are attribution, not authorization.
The CLI sends its hostname and `cli`; the web client sends `web`.

The foundation MUST-ATOMIC list is extended in Taskoid by
`ProjectCatalog.apply`: a single statement writes domain rows, audit events and
the idempotency receipt. The probe reads the original foundation list unchanged
and separately enforces this Taskoid addition.

Audit entry ids are allocated through `IdGenerator` in the pure plan's inputs:
UUIDv7 in storage, `aud_` public ids on the wire. The audit paging integration
test decodes these ids and checks their UUID version. Page limits above 200 are
validation errors. `assigns contiguous sequences to three audit entries in one
atomic plan` covers multi-entry counter allocation. Append-only enforcement also
rejects `TRUNCATE` at statement level; the offboarding integration test checks
that guard alongside UPDATE, DELETE and the allowed tenant cascade.

US-007 wiąże `actor_id` z ludzkim aktorem rozwiązanej tożsamości, zachowując
`actor_user_id`. `WorkspaceRepository.applyUpdate` i `applyProvision` używają
tego samego atomowego pipeline; provisioning zapisuje trzy zdarzenia.
Dowody i backfill opisuje [ADR-0016](0016-personal-workspace-provisioning.md).

## Zadania i etykiety (m1-07)

Usunięcie etykiety zapisuje tombstone oraz usuwa jej id z żywych zadań
w tym samym planie. Każde zmienione zadanie otrzymuje osobne zdarzenie,
nową wersję i aktora aktualizacji z principalu. Zmiana nazwy nie przepisuje
zadań: pojedynczy odczyt zwraca `task.labelIds` oraz aktualne definicje
w `labels`. TQL pozostaje zakresem M5.

Usunięcie używanego statusu wymaga `replacementStatusId` z tego samego
projektu. Plan przepisuje status i kategorię wszystkich żywych zadań,
zachowuje dotychczasowy czas zakończenia przy tej samej kategorii terminalnej
i przenosi domyślność usuwanego statusu na zastępczy. Awaria audytu wycofuje
cały zapis; test integracyjny wymusza taki błąd przy odpinaniu etykiety.

### Decyzje podjęte za Ciebie

- Wspólny plan katalogu obejmuje zadania i etykiety, aby zmiana wielu encji
  miała jeden atomowy punkt zapisu. Cofnięcie: „cofnij wspólny plan katalogu”.
- Definicje etykiet w pojedynczym odczycie są oddzielne od zapisanych id zadania;
  lista zadań nadal nie zawiera opisu. Cofnięcie: „cofnij metadane etykiet w odczycie”.
- Migracja 0017 zachowuje kolumny M0 i obsługuje starszy zapis przez trigger
  uzupełniający Inbox, status, ref i aktora. Cofnięcie w kodzie:
  „cofnij zgodność zapisów M0”; dane i dodane kolumny nie są usuwane.
- Domyślny zestaw statusów pozostaje zgodny z PRD §23, ★9A; usunięcie jego
  używanego domyślnego statusu przenosi domyślność na jawny zamiennik.
  Cofnięcie: „cofnij przenoszenie domyślnego statusu”.

Zmiana klucza projektu przelicza prefiks refów jego żywych zadań w tym samym
planie (bez zmiany numerów i id). Klucz usuniętego projektu pozostaje
zarezerwowany, dopóki istnieją żywe zadania z tym prefiksem, aby ponowne użycie
nie kończyło się kolizją ref. Cofnięcie: „cofnij rezerwację kluczy żywych zadań”.

## Kosz i revert (m1-09)

`DELETE /api/v1/tasks/{id|ref}` przenosi zadanie i jego żywe podzadania do kosza
w jednym zapisie; każdy wiersz dostaje wspólny `deletion_id`, więc
`POST /api/v1/tasks/{id}/restore` przywraca dokładnie tę grupę (i jej
poddrzewo, gdy przywracamy podzadanie, którego rodzic żyje). Przywrócenie
odmawia 409 `conflict` z `reason: "parent_trashed"`, `"project_deleted"`
albo `"not_trashed"`. `GET /api/v1/trash` listuje zadania, projekty i etykiety
od najnowszych, z aktorem odczytanym ze zdarzenia usunięcia. Agent dostaje
403 `proposal_required` na usunięcie zadania (PRD §23, Q12 ★A).

`POST /api/v1/audit/{aud_id}/revert` porównuje bieżącą wersję encji z wersją,
którą zdarzenie wyprodukowało. Zdarzenie `create` cofa się usunięciem
(statusy i sekcje usuwane twardo), usunięcie przywróceniem, przywrócenie
ponownym usunięciem; pozostałe zdarzenia przywracają pola `before`.
Zdarzenie revertu ma akcję `<encja>.revert` i kolumnę `reverted_event_id`.
Cofnąć może autor zdarzenia albo właściciel workspace (`audit:revert`).
Statusy i sekcje usunięte twardo wracają z wartości zapisanych w audycie,
które mają precyzję milisekund (`to_char … MS`); po przywróceniu znaczniki
czasu tracą mikrosekundy. Wersja przywróconego wiersza to wersja usunięcia
plus jeden, więc nigdy nie powtarza wersji, którą klient mógł widzieć: revert
twardego usunięcia przechodzi tylko wtedy, gdy to zdarzenie jest ostatnim
zdarzeniem audytu tego wiersza (`AuditRepository.latestFor`).

Revert pól zadania sprawdza te same niezmienniki co zwykła edycja: projekt,
status i sekcja muszą żyć i nie być zarchiwizowane, przywracany wykonawca musi
być aktywny, ref zewnętrzny nie może należeć do innego zadania, a zamknięcie
rodzica z otwartymi podzadaniami jest odrzucane. Revert przeniesienia między
projektami przenosi z powrotem całe poddrzewo (podzadania dostają nowe refy).
Zdarzenie z bulka, które łączy zmianę pól z usunięciem, przywraca zadanie i
jego wartości `before`; rodzic jest przy tym sprawdzany w stanie końcowym
(poprzedni rodzic), więc usunięcie rodzica, pod którego bulk przeniósł
zadanie, nie blokuje revertu. Zdarzenie z bulka, które przeniosło zadanie (lub
jego poddrzewo) do innego projektu i je usunęło, nie jest cofane: odpowiedź to
409 `conflict` z `reason: "revert_unsupported"`. Revert utworzenia projektu odmawia, gdy projekt ma żywe
podprojekty; revert zmiany `sensitivity` wymaga sesji człowieka; agent nie
usunie statusu revertem jego utworzenia (`proposal_required`). Powtórzenie z
tym samym `Idempotency-Key` odtwarza zapisaną odpowiedź także po upływie
siedmiu dni od zdarzenia.

Purge (ADR-0011) usuwa twardo zadania, etykiety i projekty z kosza starsze
niż 30 dni; zdarzenia audytu zostają. Rodzic, którego młodsze dziecko jest
jeszcze w koszu, czeka razem z nim; projekt czeka, dopóki ma zadania lub
podprojekty spoza purge.

### Decyzje podjęte za Ciebie (m1-09)

- Przywrócone zadanie zachowuje id; jeśli jego ref zajęto albo projekt zmienił
  klucz, dostaje nowy numer w bieżącym kluczu projektu. Cofnięcie: „cofnij nowy ref przy przywróceniu”.
- Przywracane zadanie, którego status, sekcję lub etykietę usunięto, trafia do
  statusu tej samej kategorii (albo domyślnego), bez sekcji i bez usuniętych
  etykiet. Cofnięcie: „cofnij naprawę odniesień przy przywróceniu”.
- Przywrócenie etykiety nie dopina jej z powrotem do zadań; robi to revert
  zdarzeń tych zadań. Cofnięcie: „cofnij przywracanie etykiety bez zadań”.
- Revert usunięcia zadania przywraca całą grupę usunięcia (to, czego potrzebuje
  toast „Cofnij”), a revert jego utworzenia usuwa też żywe podzadania.
  Cofnięcie: „cofnij revert grupy usunięcia”.
- Zadanie w koszu zachowuje swoje refy zewnętrzne (indeks `task_external_refs`
  dalej wskazuje na nie); `POST /tasks` i bulk `create` z takim refem zwracają
  409 `conflict` z `reason: "external_ref_trashed"` zamiast tworzyć duplikat,
  a purge zwalnia ref razem z wierszem. Cofnięcie: „cofnij rezerwację refów zewnętrznych w koszu”.
- Revert zdarzenia z bulka łączącego przeniesienie między projektami z
  usunięciem tego samego zadania lub jego poddrzewa zwraca 409
  `revert_unsupported` zamiast przywracać zadanie do poprzedniego projektu;
  zadanie przywraca się z kosza i przenosi osobno. Cofnięcie:
  „cofnij revert_unsupported dla mieszanych zdarzeń”.
- Purge blokuje wiersz workspace i podbija `catalog_version` w tej samej
  instrukcji, więc przywrócenie zaplanowane przed purge ponawia się zamiast
  odtwarzać usunięty wiersz. Cofnięcie: „cofnij blokadę workspace w purge”.

