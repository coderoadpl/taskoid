# ADR-0009: REST verbs with intent sub-resources under `/api/v1` (D9)

Status: Accepted 2026-11-18, M0

Amends: the foundation's route shape — reads are `GET`, writes are `POST` to
verb-ish subpaths (`/api/cards/move`, `/api/members/update`) under an
unprefixed `/api/*` — as described by the CQRS partition in
[server-state.md §Descriptors](../foundation/server-state.md#descriptors) and
the "unprefixed `/api/*` is v1" rule in
[architecture.md §API versioning and contract evolution](../foundation/architecture.md#api-versioning-and-contract-evolution).

Divergence: D9 of [PRD §11.2](../PRD.md)

## Context and why

The foundation's `POST /api/<resource>/<verb>` style works for consumers
compiled from the same registry. Taskoid publishes an OpenAPI document
(ADR-0001) for consumers that are not: the generated Swift client, third-party
agents and MCP clients. For them, resource paths with HTTP verbs carry meaning
the document can describe: `PATCH` merges fields, `DELETE` soft-deletes
(ADR-0005), `If-Match` and `Idempotency-Key` (ADR-0006) apply per verb.

Some operations are not field edits. Completion is one transition (P4), and
approving a Plan is a decision with its own authorization. Those stay explicit
intents rather than hidden `PATCH` side effects.

Native and third-party clients are external consumers from day one, which is the
foundation's own trigger for URL versioning (ADR-0014 of the foundation; PRD
§8.1 rule 1).

## Decision

1. The base path is `/api/v1`. v1 is additive-only; a breaking change ships as
   `/api/v2` alongside v1 with at least 12 months of overlap and `Deprecation`/
   `Sunset` headers (NFR-31).
2. Resources are plural nouns with `camelCase` JSON; the methods are `GET`,
   `POST`, `PATCH`, `PUT` and `DELETE`.
3. A non-CRUD intent is a `POST` to a sub-resource from a closed list
   (`/tasks/{id}/complete`, `/reopen`, `/cancel`, `/restore`,
   `/projects/{id}/archive`, `/plans/{id}/decide`, …), as listed in PRD §8.2.
4. The CQRS partition stays: `GET` is a query; every other method is a command.
   The read/write brand the foundation derives from the HTTP method keeps
   working, because `PATCH`, `PUT` and `DELETE` are all writes.

## Consequences

- The demo routes (`/api/todos`, `/api/cards/move`, …) stay unprefixed in the
  foundation style until the demo aggregates are removed; new Taskoid routes
  exist only under `/api/v1`.
- The CLI keeps verb-shaped commands (`taskoid task complete`); only the HTTP
  surface changes.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | The first v1 routes, `GET` and `POST /api/v1/tasks`, ship with the `task` resource; the list follows the cursor grammar of [architecture.md §Data conventions](../foundation/architecture.md#data-conventions) (`?cursor=&limit=`, default 50, max 200, `{items, nextCursor}`). Contract tests pin both paths (`packages/contract/src/routes.test.ts`) and the shared page schema (`pagination.test.ts`); the registry-wide v1 path test is M1. |
| M1 (US-006, US-011) | A contract-registry test: every v1 path matches `/api/v1/<plural>[/{id}[/<sub-resource>]]`, uses one of the five methods, and a `POST` to a sub-resource names an intent from the closed list. The explicit closed GET-only non-collection list in `route-policy.test.ts` contains exactly `/api/v1/openapi.json` (US-020); later singleton routes, including `/api/v1/me`, must append to this list rather than weaken the plural-path grammar. The client read/write tags must match the methods. The OpenAPI drift check (ADR-0001) makes every shape change visible. |

US-006 uses the existing registry-wide policy tests in
`packages/contract/src/route-policy.test.ts`. The v1 task id is converted by
`packages/contract/src/task.ts`, while both the v1 and grandfathered routes
share the [ADR-0013 error contract](0013-rfc-9457-problem-details.md).

US-007 dopisuje do zamkniętej listy singletonów `GET /api/v1/me` oraz
`GET /api/v1/workspaces/current`; tylko ten drugi singleton dopuszcza także
`PATCH`. Wyjątek jest zapisany dokładną ścieżką i metodą w `route-policy.test.ts`,
bez poszerzania gramatyki kolekcji ani zamrożonej listy legacy.

US-008–010 (m1-06): statusy i sekcje są kolekcjami najwyższego poziomu,
`/api/v1/statuses?projectId=…` oraz `/api/v1/sections?projectId=…`.
Tworzenie przyjmuje `projectId` w JSON. Zmiana kolejności to `PATCH /{id}`
z kotwicami `{before?, after?}` — bez nowego intentu, pozycji ani indeksu.
`before` wskazuje poprzednika (dolną granicę), `after` następnika (górną
granicę); przy kolizji serwer ponownie odczytuje sąsiadów. Archiwizacja
statusu to `PATCH {archived: true}`. Zgodnie z ADR-0005 `DELETE` projektu jest
soft delete, natomiast `DELETE` statusu i sekcji fizycznie usuwa wiersz;
archiwizacja zachowuje wiersz. Usunięcie, audyt i receipt są jedną operacją atomową.
Nazwy scope'ów zapisuje `packages/contract/src/scopes.ts`; wydawanie tokenów
i ich egzekwowanie pozostają w M4. Usunięcie projektu i zmiana wrażliwości
wymagają aktywnej sesji człowieka już teraz.

Decyzje podjęte za Ciebie: kotwice przez PATCH (cofnij kotwice przez PATCH),
archiwizacja statusu przez pole `archived` (cofnij pole archived statusu).

Usunięcie projektu z żywymi podprojektami zwraca konflikt zamiast kaskady;
najpierw trzeba je przenieść lub usunąć. To zachowawcza, odwracalna decyzja
(cofnij blokadę usuwania rodzica). CLI przyjmuje `--parent-id none` oraz
`--icon none`, aby jawnie wyczyścić pola nullable.

CLI listuje wszystkie strony przez `--all`, zachowując filtry. `status update`
przyjmuje `--archived` i `--no-archived`; pominięcie obu nie zmienia archiwizacji.
Status już zapisany w bazie nie może zmienić projektu (trigger migracji 0016).
Decyzja podjęta za Ciebie: blokada transferu statusów zamiast nieoferowanej
przez API operacji przeniesienia (cofnij blokadę transferu statusów).

## Kosz, revert i bulk (m1-09)

`GET /api/v1/trash` dopisano do zamkniętej listy singletonów GET, a
`POST /api/v1/audit/{id}/revert` jest jedyną dokładną parą metoda+ścieżka poza
gramatyką liczby mnogiej (PRD §8.2 nazywa kolekcję `audit`). Obie listy żyją
w `route-policy.test.ts` i mogą tylko rosnąć świadomie; `restore`, `revert`
i `bulk` pochodzą z istniejących zamkniętych list intencji.

