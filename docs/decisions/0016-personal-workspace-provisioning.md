# ADR-0016: Osobisty workspace przy rejestracji (US-007)

Status: Accepted 2026-11-24, M1

Amends: [foundation architecture — Identity and multi-tenancy](../foundation/architecture.md#identity-and-multi-tenancy),
[Authorization](../foundation/architecture.md#authorization),
[Data conventions](../foundation/architecture.md#data-conventions) oraz
[Transactions](../foundation/architecture.md#transactions).

## Decyzja

1. Zachowujemy tekstowe `tenants.id` i wszystkie istniejące `tenant_id`.
   Nowa, unikalna i niezmienna kolumna `tenants.public_id` jest UUID-em używanym
   wyłącznie do kodowania `wsp_…`. Migracja nadaje identyfikatory istniejącym
   rekordom bez zmiany kluczy głównych. Nowe rekordy dostają UUIDv7: przez
   `IdGenerator` w aplikacji, a w seedzie przez `taskoid_uuid_v7()` w Postgres 16.
   `created_at` pozostaje odziedziczonym tekstem ISO; nowe tabele używają
   `uuid` i `timestamptz`.
2. Domyślne ustawienia to `UTC`, poniedziałek (`weekStart: 1`) i `en`.
   Nie zgadujemy strefy ani języka na podstawie adresu e-mail. PATCH sprawdza
   strefę przez `Intl`, zakres dnia 1–7 i zamknięty zbiór `pl | en`.
3. Hook Better Auth po utworzeniu użytkownika wywołuje domenowy plan.
   Jeden statement zapisuje workspace, grant owner, ludzki actor, Inbox,
   trzy zdarzenia audytu i potwierdzenie idempotencji. To atomowość zasobów
   aplikacji; rekord konta pozostaje własnością dostawcy uwierzytelnienia.
   Osobisty workspace jest uprawnieniem rejestracji i nie wymaga potwierdzenia
   e-maila. `TENANT_CREATION` i dotychczasowa weryfikacja e-maila nadal chronią
   tworzenie **kolejnych** workspace'ów. Ta ścieżka również korzysta ze wspólnego
   planu i atomowego apply, bez zmiany zamrożonego legacy API.
4. Slug pochodzi z transliterowanego imienia lub części adresu przed `@`,
   z pełnym sufiksem UUID. Ograniczenie długości zostawia zapas na sufiks,
   a unikalność egzekwuje również baza. `personal_user_id` i stabilny zakres
   idempotencji zapobiegają powieleniu osobistego workspace'a.
5. Każdy workspace tworzony przez aplikację otrzymuje Inbox (`INB`). Indeks
   częściowy wyklucza drugi żywy Inbox; CHECK i trigger zabraniają archiwizacji,
   usunięcia, odłączenia i przeniesienia istniejącego Inboxa. Usunięcie całego
   workspace'a nadal kaskaduje. Migracja i niedestrukcyjny seed uzupełniają
   Inboxy oraz ludzkich aktorów istniejących pracowników. Użytkownicy dołączający
   później jako staff/member otrzymują brakującego aktora przy pierwszej
   autoryzowanej identyfikacji; zapis systemowy również przechodzi przez pipeline.
6. `GET /api/v1/me` zwraca publiczne identyfikatory workspace'a, aktora i Inboxa.
   `user.id` to `usr_…`, jeżeli identyfikator dostawcy jest UUID-em; w przeciwnym
   razie zachowujemy **nieprzezroczysty identyfikator dostawcy bez prefiksu**.
   `scopes: []` nie udaje zakresów tokena. Nie ma logowania aktorów agentowych.
   Legacy `GET /api/me` pozostaje bez zmian.
7. `workspace:read` przysługuje owner/admin/member; `workspace:update` wyłącznie
   aktywnemu ludzkiemu ownerowi z sesją. PATCH korzysta z plan/apply, audytu,
   `Idempotency-Key` i `dryRun`. Porównanie stanu pod blokadą zapobiega audytowi
   ze starym `before`; kolizja powoduje maksymalnie trzy próby ponownego planowania.
   Niewysłane pola nie są nadpisywane. Wygasłe potwierdzenia nie są odtwarzane
   jako nowe zapisy. Wersjonowanie ETag pozostałych agregatów opisuje ADR-0015.

## Decyzje podjęte za Ciebie

- Bezpieczne domyślne `UTC / 1 / en`, zamiast zgadywania ustawień przeglądarki.
  Cofnięcie: „cofnij domyślne ustawienia workspace”.
- Osobna niezmienna tożsamość publiczna zamiast zmiany tekstowych kluczy tenantów.
  Cofnięcie przed wdrożeniem: „cofnij osobną tożsamość workspace”.
- Deterministyczny zakres użytkownika i pełny sufiks UUID w slugu, zamiast
  wyścigu kolejnych prób `name-2`, `name-3`.
  Cofnięcie: „cofnij sufiks sluga workspace”.

Żadna nowa odpowiedź z §23 PRD nie jest konieczna dla tej historii. Statusy
projektów, CRUD projektów, tokeny agentów i nowy interfejs web pozostają poza
US-007. Bootstrap aktora i Inboxa nie tworzy scaffoldowanych stron ani CRUD;
wejściem do pełnego zasobu projektów pozostaje scaffolder w m1-06.

## Egzekwowanie

| Kontrakt | Dowód |
|---|---|
| Expand-only i backfill | `server/app/workspaces.integration.test.ts`: `expand-only migration backfills legacy workspace settings, Inbox and every staff actor` |
| Rejestracja i `/me` | `GET /me after sign-up returns workspace and Inbox id` |
| Atomowość i idempotencja | `duplicate signup and concurrent provisioning cannot create a second workspace or Inbox`, `provisioning rolls back workspace owner Inbox and actor if auditing fails` |
| Ustawienia i współbieżność | `workspace settings validate IANA timezone and round-trip through audited idempotent PATCH`, `concurrent partial settings updates replan and audit the committed before values` |
| Autoryzacja i Inbox | `workspace reads allow members while settings require the human owner session`, `Inbox uniqueness and workspace public identity are enforced in Postgres` |
| CLI i rzeczywisty serwer | `scripts/smoke-cli.ts`: `me`, `workspace update --locale pl`, `workspace show`, dokładnie jedno nowe zdarzenie audytu |
