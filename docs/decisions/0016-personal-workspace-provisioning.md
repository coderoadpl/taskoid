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
   Ponieważ hook działa po zapisie konta, każde uwierzytelnienie sesji aplikacji
   idempotentnie sprawdza bootstrap i uzupełnia go przed udostępnieniem dostępu.
   Wyjątkiem jest `dryRun=true`: już adapter sesji pomija naprawę, także gdy
   podgląd zostanie później odrzucony przez autoryzację. Odczyt sesji podglądu
   używa osobnej konfiguracji Better Auth z `deferSessionRefresh: true`,
   metodą GET i wyłączonym odświeżaniem oraz cache cookie. Nie przedłuża sesji
   ani nie usuwa wygasłego rekordu; nadal odrzuca wygasłe poświadczenie.
   Zwykłe żądania zachowują dotychczasowe odświeżanie i usuwanie sesji.
   Kolizja wewnętrznego klucza czeka na zakończenie transakcji, a następny
   statement odczytuje jej zatwierdzony rezultat.
   Osobisty workspace jest uprawnieniem rejestracji i nie wymaga potwierdzenia
   e-maila. `TENANT_CREATION` i dotychczasowa weryfikacja e-maila nadal chronią
   tworzenie **kolejnych** workspace'ów. Uprawnienie `staff` ignoruje wyłącznie
   automatyczny grant we własnym osobistym workspace; lista widocznych
   workspace'ów nadal zawiera ten workspace. Pochodzenie grantu przechowuje
   `tenant_admins.automatic_personal_owner`; ponowne niezależne nadanie roli
   w tym samym osobistym workspace nie dziedziczy tego wykluczenia. Ta ścieżka również korzysta ze wspólnego
   planu i atomowego apply, bez zmiany zamrożonego legacy API.
4. Slug pochodzi z transliterowanego imienia lub części adresu przed `@`,
   z pełnym sufiksem UUID. Ograniczenie długości zostawia zapas na sufiks,
   a unikalność egzekwuje również baza. `personal_user_id` i stabilny zakres
   idempotencji zapobiegają powieleniu osobistego workspace'a. Plan zapisuje też
   zweryfikowaną subdomenę pod skonfigurowanym `APP_BASE_DOMAIN`, aby Caddy
   wydało certyfikat tylko dla rzeczywiście utworzonego workspace'a.
   Zarządzana subdomena nie trafia do listy domen własnych; endpointy usuwania
   i weryfikacji domen odrzucają jej modyfikację. Właściciel nie może w ten
   sposób odłączyć workspace'a od wydawania certyfikatów.
   Zajęty host (także niezweryfikowana domena własna starszej instancji) lub
   równoległa kolizja sluga kończy jawne tworzenie workspace'a błędem `409 conflict`,
   nie `500`. Adapter rozpoznaje wyłącznie odpowiednie ograniczenia unikalności;
   cała transakcja jest wycofana, a istniejąca domena pozostaje bez zmian.
5. Każdy workspace tworzony przez aplikację otrzymuje Inbox (`INB`). Indeks
   częściowy wyklucza drugi żywy Inbox; CHECK i trigger zabraniają archiwizacji,
   usunięcia, odłączenia i przeniesienia istniejącego Inboxa. Usunięcie całego
   workspace'a nadal kaskaduje. Odroczony trigger na INSERT tenanta uzupełnia
   brakujący Inbox przed COMMIT także dla starej wersji aplikacji i seeda;
   nie dubluje Inboxa zapisanego przez planner. Globalny backfill aktorów staff
   i już powiązanych members wykonuje tylko migracja. Powtarzalny seed dotyka
   wyłącznie jawnych fixture'ów demo. Nowy staff dostaje aktora z audytem przed
   nadaniem grantu; oczekujący member — podczas powiązania konta. Podgląd nie
   wiąże oczekujących członkostw ani nie uzupełnia aktorów. Po potwierdzeniu
   istniejącego grantu lub powiązanego członkostwa podgląd używa istniejącego
   aktora albo niezapisanego wyniku planu utworzenia człowieka. Dzięki temu
   brak legacy aktora nie zmienia autoryzacji PATCH ustawień względem zapisu;
   istniejący wyłączony aktor nie jest zastępowany. Zwykłe rozwiązanie tożsamości naprawia
   brakującego aktora przez idempotentny pipeline. Dotyczy to również zapisów
   starszej instancji po migracji; ponowne nadanie istniejącego grantu też
   naprawia aktora. Równoległe naprawy tworzą jedno zdarzenie audytu.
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

8. Nowe nazwy i displayName mają limit 120 punktów kodowych Unicode, zgodny
   z PostgreSQL `left` i JSON Schema. Skracanie nie rozcina par surogatów.
   Odczyt starych nazw workspace nie stosuje nowego limitu ani `trim`;
   aktualizacja innego pola zachowuje oryginał także w warunku porównania SQL.
9. Planowanie dodatkowego workspace'a i aktora należy do core, nie adapterów.
   Jawne tworzenie zachowuje tożsamość człowieka, identyfikator sesji oraz
   zadeklarowane źródło i host klienta (domyślnie API);
   automatyczny bootstrap pozostaje źródłem systemowym. Audyt na granicy HTTP
   koduje niepusty identyfikator aktora jako `act_…`.

## Decyzje podjęte za Ciebie

- Osobna konfiguracja odczytu sesji podglądu, bez zmiany polityki zwykłych żądań.
  Cofnięcie: „cofnij izolowany odczyt sesji podglądu”.
- Niezapisany plan ludzkiego aktora wyłącznie dla podglądu i potwierdzonego dostępu,
  zamiast osłabienia polityki ustawień. Cofnięcie: „cofnij plan aktora podglądu”.

- Bezpieczne domyślne `UTC / 1 / en`, zamiast zgadywania ustawień przeglądarki.
  Cofnięcie: „cofnij domyślne ustawienia workspace”.
- Osobna niezmienna tożsamość publiczna zamiast zmiany tekstowych kluczy tenantów.
  Cofnięcie przed wdrożeniem: „cofnij osobną tożsamość workspace”.
- Deterministyczny zakres użytkownika i pełny sufiks UUID w slugu, zamiast
  wyścigu kolejnych prób `name-2`, `name-3`.
  Cofnięcie: „cofnij sufiks sluga workspace”.

- Odzyskiwanie brakującego bootstrapu przed zwróceniem użytkownika sesji aplikacji.
  Cofnięcie: „cofnij odzyskiwanie bootstrapu sesji”.
- Odroczone uzupełnienie Inboxa dla starych INSERT-ów i limit nazw w punktach
  kodowych Unicode. Cofnięcie: „cofnij zgodność starego bootstrapu”.

- Konflikt zarządzanego hosta zwraca `409` bez przejmowania cudzej domeny
  ani automatycznej zmiany jawnie wybranego sluga. Cofnięcie: „cofnij obsługę
  konfliktu domeny workspace”.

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
| Ustawienia i współbieżność | `workspace settings validate IANA timezone and round-trip through audited idempotent PATCH`, `concurrent settings updates replan committed before values (same field: %s)` |
| Autoryzacja i Inbox | `workspace reads allow members while settings require the human owner session`, `Inbox uniqueness and workspace public identity are enforced in Postgres` |
| CLI i rzeczywisty serwer | `scripts/smoke-cli.ts`: `me`, `workspace update`, `workspace show`, zmiana locale na przeciwne i przywrócenie w `finally`; dokładnie jedno zdarzenie z własnym kluczem idempotencji |

| Dodatkowa regresja | Dowód w `server/app/workspaces.integration.test.ts` |
|---|---|
| Produkcyjna kompozycja i odzyskanie | `a failed real HTTP signup recovers exactly one complete workspace on authenticated access` |
| Polityka kolejnych workspace'ów | `staff policy excludes automatic personal ownership but includes an independent grant` |
| Brak zapisów pierwszego podglądu | `first staff dryRun and simultaneous first GETs do not provision or mutate anything` |
| Sesja podglądu bez zapisów | `dryRun leaves a %s session unchanged while normal requests retain session maintenance` (ważna wymagająca odświeżenia i wygasła) |
| Oczekujące członkostwo | `pending membership binds with one audited actor, but never during dryRun` |
| Caddy i Host | `only registered managed subdomains pass Caddy ask and resolve me by Host` |
| Unicode przed migracją | `a Unicode-named pre-migration staff user can read me after migration` |
| Granty zapisane przez starszą instancję | `legacy %s access repairs exactly one audited actor through concurrent GET /me, never dryRun` |
| Wyłączony owner podczas podglądu | `settings previews never replace a disabled owner actor with a planned active actor` |
| Powtórne nadanie starego grantu | `re-granting legacy staff repairs the missing actor without changing the grant` |
| Kolizja zarządzanej domeny | `a legacy custom managed-host reservation returns 409 without partial provisioning (verified: %s)` |
| Równoległa kolizja sluga | `concurrent workspace creation for one slug returns a conflict instead of an internal error` |
| Seed ograniczony do demo | `repeated seed never backfills non-demo tenants or grants` |
