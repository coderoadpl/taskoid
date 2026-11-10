<!-- Delivered inline by research unit 02 (gpt-6.1-sol, lane: mech) in 6 parts; written to file by the orchestrator. -->

# Open-source and reference task/project managers: landscape, licenses, stacks, agent support, hosted pricing

Data dostępu do wszystkich źródeł: **2026-11-09**. Model wykonujący research: **gpt-6.1-sol**. Raport powstał wyłącznie z WebFetch/WebSearch; bez instalacji, klonowania i uruchamiania produktów. Numery źródeł rozwinięto w sekcji Sources (część 6). **UNVERIFIED (U)** oznacza brak wystarczającej weryfikacji w pobranych źródłach, nie dowód nieistnienia funkcji. Kwoty z symbolem `$` bez jednoznacznego kodu waluty zachowuję jako `$`, zamiast automatycznie nazywać je USD. Ceny miesięczne płatne rocznie wyraźnie odróżniam od abonamentu miesiąc do miesiąca. Oceny zalet/wad i rekomendacje są wnioskami analitycznymi, nie deklaracjami producentów.

## Summary

- **„Agent-native" nie jest wolną niszą.** Plane reklamuje „AI-native project management", Linear ma agentów jako użytkowników aplikacji, a Mission Control deklaruje „built agent-first". Sam MCP nie odróżni Taskoid. [30,69,72,94]
- **Vikunja już realizuje znaczną część postulatu Taskoid:** własny hosting, list/Kanban/Gantt/table, Postgres/S3, API z granularnymi uprawnieniami i oficjalny MCP od 2.7.0. Cloud Personal kosztuje 4 EUR/mies. albo 40 EUR/rok. [1,23–25]
- **Plane jest najmocniejszym substytutem dla sprintów i agentowych zespołów:** cycles/modules/views, oficjalny MCP, OAuth/PAT i integracja agentów; Pro 8 USD/użytk./mies. przy płatności miesięcznej, 6 USD przy rocznej. [2,27–30]
- **Super Productivity jest najważniejszą referencją personal/local-first:** MIT, wspólny Angular/TypeScript, Electron + Capacitor, oficjalny lokalny MCP oraz szyfrowana synchronizacja. [10,48–50]
- **Najbliższe trzy substytuty rekomendowane do benchmarku:** Vikunja, Plane, Super Productivity. Kan jest czwartym — szczególnie bliskim docelowemu stosowi TypeScript, lecz znacznie węższym funkcjonalnie. [1,2,10,16]
- **Huly ma istotny problem ciągłości:** README mówi dosłownie „This repository is frozen and is no longer actively maintained" oraz „Hosted Huly has shut down". [3,31,115]
- **Focalboard nie nadaje się na aktywną bazę produktu bez świadomego przejęcia utrzymania:** repo mówi „currently not maintained"; ostatnie GitHub Release v8.0.0 z 2024-06-13. Licencja nie jest po prostu MIT. [4,34,100]
- **Planka nie jest obecnie porównywalnym OSI-open-source:** Community License v1.1 z 2025-05-20 zakazuje komercyjnego hostowania dla osób trzecich; Pro/Enterprise ma odrębną licencję. Hosted Pro ma minimum 5 stanowisk. [62,63]
- **AppFlowy wymaga rozróżnienia klienta, bibliotek i aktywnego serwera:** klient Flutter/Rust pozostaje otwarty, ale repo AppFlowy-Cloud jest zarchiwizowane; aktywne wdrożenia serwera kierowane są do zamkniętego forka komercyjnego. [11,52,53,116]
- **Cal.com nie jest dziś prostym przykładem aktualnego otwartego core:** oficjalny materiał podaje zamknięcie źródeł komercyjnego produktu od kwietnia 2026; repo `calcom/cal.com` przekierowuje do MIT `cal.diy`, pozycjonowanego do użytku osobistego/non-production. [22,89,93]
- **OpenProject ma oficjalny MCP, ale płatny:** `/mcp` jest dodatkiem Enterprise Professional/Premium/Corporate, niedostępnym w Community. [37]
- **TickTick jest silniejszą referencją agentową, niż sugerują starsze porównania:** oficjalny MCP na `mcp.ticktick.com`, OAuth scopes `tasks:write`/`tasks:read`, Open API i reklamowany CLI/OpenClaw. [76–79]
- **Things 3 jest referencją jakości Apple i automatyzacji lokalnej, nie serwerowego zarządzania agentami:** 49.99 USD Mac, 9.99 USD iPhone/Watch, 19.99 USD iPad, zakupy osobne; URL scheme, Shortcuts i AppleScript. [81–84]
- **Twenty jest lepszą referencją architektury biznesowej niż tablic zadań:** REST/GraphQL, klucze przypisane do ról, oficjalny MCP z trybem meta, CLI/SDK; split AGPL + wyjątek aplikacyjny + MIT SDK/UI + Enterprise. [17,85–88]
- **Najważniejsza przewaga do zbudowania:** te same bezpieczne komendy i filtry dla UI/API/MCP/CLI, osobna tożsamość każdego agenta, projektowe ograniczenia tokenów, idempotencja/audyt i natywna jakość Mac/iOS — bez obowiązkowych kredytów na wbudowany model. [24,29,48,71,72,88]
- **Stan projektu jest ważniejszy od samych gwiazdek:** Focalboard 26.6k i Huly 28.1k mają jawne ostrzeżenia o utrzymaniu; Kan ma prerelease v0.7.0, mimo że endpoint GitHub `releases/latest` zwraca 404. [3,4,100,112]

## Findings

### Jak czytać dane i zakres weryfikacji

Gwiazdek nie zaokrąglam do pozornej precyzji: gdy strona GitHub pokazała „62.2k", raport podaje **około 62.2k**. „Last release" oznacza najnowsze GitHub Release z `published_at`, chyba że zaznaczono prerelease lub App Store. Nie jest to data ostatniego commitu. GitHub API `releases/latest` pomija prereleases; 404 nie oznacza automatycznie martwego projektu. Wariant SPDX `-only` versus `-or-later` pozostaje U, jeśli pobrana strona pokazuje tylko starszą etykietę `AGPL-3.0`/`GPL-3.0`.

### 1. Vikunja

- **Licencja:** README: większość repo `AGPL-3.0-or-later`; `desktop/` — `GPL-3.0-or-later`; obrazy Unsplash na osobnych warunkach. Pro jest płatnym dodatkiem self-hosted w prywatnej becie (admin/audit/time tracking); zakres kodu Pro U. [1,23,26]
- **Serwer/stos:** Go; frontend Vue/TypeScript. Desktop Electron (potwierdzone w `desktop/package.json`), czyli wrapper, nie natywne SwiftUI. Oficjalne wydania iOS/Android oraz ich technologie U. [1,26]
- **API/tokeny:** REST, dokumentacja API v2. MCP token ma obowiązkowe `MCP → Access`, dodatkowe uprawnienie dla każdej dozwolonej czynności, datę wygaśnięcia i jest pokazywany raz. Presety `Read only`, `Typed tools read + write` (domyślny), `Full access`; efektywne prawa nie przekraczają praw użytkownika do projektów. Dokładne maszynowe nazwy wszystkich REST scopes U. [1,24]
- **Oficjalny MCP:** TAK, od 2.7.0; Streamable HTTP `https://<instance>/api/v2/mcp`, `Authorization: Bearer <token>`. Dokumentuje Claude Code i Codex. ChatGPT nie jest wspierany według tego dokumentu, ponieważ wymagany przez niego MCP OAuth nie został wdrożony. [24]
- **CLI:** dedykowany oficjalny CLI CRUD zadań U. [1]
- **Self-host/BYO:** Docker albo natywna binarka; `VIKUNJA_DATABASE_TYPE` = `sqlite` (domyślnie), `mysql`, `postgres`. Minimum MySQL 8.0+, MariaDB 10.2+, PostgreSQL 12+. `VIKUNJA_FILES_TYPE=local|s3`; `VIKUNJA_FILES_S3_ENDPOINT` pozwala na S3-compatible, np. MinIO/B2. [1,25]
- **Cloud indywidualny:** Personal 4 EUR/mies. lub 40 EUR/rok; 1 użytkownik, 10 GB załączników, nielimitowane zadania/listy/przypomnienia/filtry. Family 10 EUR/mies. lub 99 EUR/rok, do 5 osób. [23]
- **GitHub/release:** około 6.0k gwiazdek; v2.8.0, `2026-11-05T20:44:21Z`. [1,97]
- **Mocne strony — ocena:** największe pokrycie osobistego Todoist + własny serwer + bezpieczne wejście agentów. **Największa słabość — ocena:** brak zweryfikowanego natywnego klienta Apple na poziomie Things; desktop jest Electronem, core nie jest TypeScript. [1,26]

### 2. Plane

- **Licencja:** publiczne repo oznaczone `AGPL-3.0`; suffix U. Community i Commercial Edition nie są tożsame: np. rejestracja aplikacji OAuth potrzebna do samodzielnego zdalnego MCP jest dostępna w Cloud/Commercial, nie Community. [2,29]
- **Serwer/klient:** Django/Python, PostgreSQL, Redis; frontend React/TypeScript z Vite/React Router. Oficjalne desktop/iOS/Android oraz native/wrapper U. [2]
- **API:** REST JSON, `/api/v1/workspaces/{workspace_slug}/...`; klucz osobisty `X-API-Key`, opcjonalne wygaśnięcie; OAuth `Authorization: Bearer`. 60 żądań/min/klucz; paginacja cursor, `per_page` maks. 100; `fields` i `expand`. OAuth scopes istnieją; pełny katalog nie był pobrany. [28]
- **Oficjalny MCP:** TAK, MIT repo; `https://mcp.plane.so/http/mcp` (OAuth), `/http/api-key/mcp` (PAT). W trybie PAT **`Authorization: Bearer <PAT>` i `x-workspace-slug`**. OAuth prosi o `read` i `write`, działa jako użytkownik. Wersja dokumentacji MCP 0.3.3: 30 narzędzi zasobowych/207 akcji; np. `workitem(action="create", ...)`; adnotacje readOnly/destructive wynikają z akcji. [29]
- **CLI:** `uvx plane-mcp-server stdio` jest launcherem MCP; niezależny oficjalny CLI CRUD U. [29]
- **Self-host/BYO:** Docker Compose lub Kubernetes, PostgreSQL/Redis. Lokalny MCP akceptuje `PLANE_BASE_URL`; usługa hosted nie dotrze do prywatnego serwera. Community może użyć stdio; self-host OAuth transport wymaga Commercial/Cloud OAuth registration. [2,29]
- **Cloud:** Free 0, do 12 użytkowników; Pro 8 USD/użytk./mies. miesięcznie albo 6 przy rocznej; Business 15/13 USD. Wbudowane AI cloud-only: Pro 500 AI credits/seat/mies., Business 1000; agent pools rozliczane osobno. [27]
- **Gwiazdy/release:** około 62.2k; v1.4.3, `2026-10-28T19:36:28Z`. [2,98]
- **Mocne strony — ocena:** sprinty/cycles, rozbudowany model planowania i realna platforma agentowa. **Największa słabość — ocena:** złożoność i podział Community/Commercial/Cloud dla użytkownika chcącego prostego, kompletnego, własnego personal systemu. [2,27,29]

### 3. Huly

- **Licencja:** `EPL-2.0`. [3]
- **Stos:** TypeScript/Node, Svelte, monorepo Rush; desktop Electron. Oficjalne wydania mobilne U. [3,33]
- **API:** typed API Client w `hcengineering/huly.core`; publiczny protokół API, długoterminowe tokeny i scopes U. Oficjalny MCP i produktowy CLI U. [3]
- **Self-host/BYO:** Docker Compose. Produkcyjny `huly-selfhost` dokumentuje **CockroachDB** przez `CR_DB_URL`, Redpanda, Elasticsearch, MinIO; MongoDB dla opcjonalnych usług. **Nie utożsamiać CockroachDB z potwierdzonym wsparciem dowolnego BYO Postgresa.** Minimum self-host wg README 2 vCPU/8 GB RAM, rekomendowane 4/16. [3,32]
- **Hosted/cena:** README: „Hosted Huly has shut down" i repo frozen. Publiczny cennik nadal pokazuje Common $0, Rare $19.99/mies., Epic $99.99, Legendary $399.99 — **dane historyczne/niewiarygodne dla nowego zakupu**. [31,115]
- **Gwiazdy/release:** około 28.1k; v0.7.426, `2026-07-05T03:43:54Z`. [3,99]
- **Mocne strony — ocena:** bogaty, wspólny TypeScript/real-time workspace. **Największa słabość:** jawne zamrożenie utrzymania i zamknięcie hostingu, ciężka infrastruktura. [32,115]

### 4. Focalboard (Mattermost Community)

- **Licencja — split:** źródła: AGPLv3 albo licencja komercyjna Mattermost; skompilowane dystrybucje Mattermost — MIT; wskazane katalogi — `Apache-2.0` z dodatkowym zobowiązaniem. Nie opisywać całego source jako MIT. [34]
- **Stos/klienci:** serwer Go; webapp npm. Desktop opakowuje lokalny serwer SQLite: macOS Xcode shell, Windows WPF/.NET, Linux GTK/WebKit — klient webowy w platformowej powłoce. Mobile U. [4]
- **API:** REST Swagger w repo; auth/tokeny/scopes U. Oficjalny MCP/CLI U. [4]
- **Self-host/BYO:** obraz `mattermost/focalboard`; desktop używa SQLite. Produkcyjne DB/BYO Postgres U. [4]
- **Hosted cena:** U. [4]
- **Stan:** „This repository is currently not maintained". Około 26.6k gwiazdek; v8.0.0, `2024-06-13T15:31:05Z`. [4,100]
- **Mocne strony — ocena:** elastyczny model tablic/właściwości i lokalne desktop packaging. **Największa słabość:** nieutrzymany projekt. [4]

### 5. OpenProject

- **Licencja:** GPL v3, repo `GPL-3.0`; suffix U. Community darmowe self-host; Enterprise add-ons płatne. [5,35]
- **Stos/klienci:** Ruby/Rails, Angular/TypeScript. Web; desktop/iOS/Android U. [5]
- **API:** REST/HATEOAS v3, HAL+JSON, OpenAPI; token osobisty `Authorization: Bearer` albo Basic z nazwą `apikey`; OAuth authorization code/PKCE/client credentials, OIDC JWT z API scope np. `api_v3`. [36]
- **Oficjalny MCP:** TAK, `/mcp`, token osobisty albo OAuth scope `mcp`. **Wyłącznie Enterprise Professional/Premium/Corporate**. 23 domyślne tools i 10 resources; admin może wyłączać/zmieniać narzędzia. [37]
- **CLI:** publiczny oficjalny task CRUD CLI U. [5]
- **Self-host/BYO:** Docker/all-in-one, Compose, pakiety systemowe. **Tylko PostgreSQL**, oficjalnie 16+; bundlowany PG17; wymagane `pg_trgm`, `btree_gist`, `unaccent`. [5,38]
- **Cena:** Community 0. Enterprise: Basic 5.95 EUR/użytk./mies. bazowo, Professional 10.95, Premium 15.95; Basic miesięcznie +1 EUR/użytk. Minimum niejednoznaczne (karta 25, tekst od 5). Professional min. 25, Premium min. 100. [35]
- **Gwiazdy/release:** około 17.2k; v17.9.7, `2026-11-09T08:19:46Z`. [5,101]
- **Mocne strony — ocena:** kompleksowe enterprise/agile/BIM i dojrzałe permission-aware API. **Największa słabość dla solo-agent:** złożoność oraz komercyjne/min-seat gating oficjalnego MCP. [35–38]

### 6. Taiga

- **Licencja — split repo:** `taiga-back` — `MPL-2.0`; `taiga-front` — AGPL v3. [6,41]
- **Stos/klienci:** backend Python/Django, frontend CoffeeScript/JS z Gulp. Web; desktop/iOS/Android U. Docker stack: PostgreSQL, dwa RabbitMQ, nginx, events/protected-attachments. [6,41,42]
- **API:** REST `/api/v1`; login zwraca `auth_token`, Bearer i refresh. Zewnętrzne aplikacje: `Authorization: Application <token>`; per-permission scopes U. Oficjalny MCP i CLI U. [40]
- **Self-host/BYO:** Docker Compose; `POSTGRES_HOST`, `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`; zewnętrzny PG możliwy. Pokazany obraz `postgres:12.3` to fakt z pliku, nie rekomendacja. [39,42]
- **Hosted:** Free: 1 public + 1 private project, 10 MB. Enthusiast 5 EUR/mies. lub 50 EUR/rok; Basic 20/200 EUR; Premium 60/600 EUR. Nie per-seat. [39]
- **Gwiazdy/release:** backend około 859, frontend 385. Brak GitHub Releases w `taiga-back`. [6,41,102]
- **Mocne strony — ocena:** Scrum i Kanban przy korzystnym cenowo hostingu małego zespołu. **Największa słabość:** starszy, wielousługowy stos i niezweryfikowana warstwa agentowego scoped access. [40–42]

### 7. Leantime

- **Licencja:** AGPL v3 (suffix U); `/app/Plugins` może zawierać inne licencje, w tym enterprise. [7]
- **Serwer/klient:** PHP 8.2+, MySQL 8.0+/MariaDB 10.6+, Apache/nginx; web z Tailwind. Natywne Mac/iOS/Android U. S3 albo lokalne pliki. [7]
- **API:** JSON-RPC. Header/token model/scopes U: `docs.leantime.io/api/` zwracała 403. Oficjalny MCP U w pobranych źródłach (uwaga orkiestratora: ta sama jednostka wcześniej zgłosiła oficjalny plugin MCP od 3.10.3 — do weryfikacji). CLI administracyjny `php bin/leantime system:update` potwierdzony. [7,43]
- **Self-host/BYO:** Docker `leantime/leantime`, Compose, Helm; `LEAN_DB_HOST`, `LEAN_DB_USER`, `LEAN_DB_PASSWORD`, `LEAN_DB_DATABASE` — zewnętrzny MySQL/MariaDB. BYO PostgreSQL nie potwierdzony. [7]
- **Hosted:** 10 $/użytk./mies. miesięcznie, 8 $ przy rocznej; brak darmowego SaaS, 14-dniowy trial. Pro zawiera 500 AI credits/mies. (L.E.O.). [43]
- **Gwiazdy/release:** około 12.0k; v3.13.2, `2026-10-31T00:48:51Z`. [7,103]
- **Mocne strony — ocena:** neurodiversity-focused; Kanban/Gantt/table/list/calendar, wikis, retrospektywy w OSS. **Największa słabość:** stos PHP/MySQL i pluginowy podział. [7,43]

### 8. Kanboard

- **Licencja:** `MIT`. Projekt jawnie „in maintenance mode". [8]
- **Stos/klienci:** PHP, web. Mobile/desktop U. [8]
- **API:** JSON-RPC `/jsonrpc.php`, Basic Auth. Konto aplikacyjne: username literal `jsonrpc` + globalny API token. Konto użytkownika: username + hasło/PAT. Granularne per-token scopes nie udokumentowane. `API_AUTHENTICATION_HEADER` konfigurowalny. [44]
- **MCP/CLI:** oficjalny MCP U. Plik `cli` w root — interfejs administracyjny. [8]
- **Self-host/BYO:** PHP/webserver lub Docker; Compose dla SQLite, MySQL i PostgreSQL. [8]
- **Hosted cena:** U. [8]
- **Gwiazdy/release:** około 9.9k; v1.2.57, `2026-10-31T00:52:06Z`. [8,104]
- **Mocne strony — ocena:** prostota, MIT, niewysokie wymagania, dobrze opisane JSON-RPC. **Największa słabość:** wąskie Kanban i maintenance-mode. [8,44]

### 9. WeKan

- **Licencja:** `MIT`. [9]
- **Stos/klienci:** Meteor 3/Node 26/JavaScript, realtime web, PWA. Bundles Win/Mac/Linux, Snap, AppImage, Docker/Kubernetes; natywne iOS/Android U. [9]
- **API/auth:** OpenAPI/API materiały, global webhooks, login/LDAP/SAML/OAuth2/passwordless i role. Endpointy, token flow, scopes U. Oficjalny MCP i task CLI U. [9]
- **Self-host/BYO:** Docker/Compose/Kubernetes/Snap/bundle. README: domyślnie FerretDB v1 + SQLite; FerretDB v1 + PostgreSQL działa; MongoDB 6–9 wspierany. Załączniki: GridFS, filesystem, S3/MinIO, Azure Blob, Google Cloud. [9]
- **Hosted:** WeKan Cloud EU Finland 50 EUR/rok, „unlimited everything"; miesięcznego planu nie podano. [45]
- **Gwiazdy/release:** około 21.2k; v13.04, `2026-11-09T18:51:45Z`. [9,105]
- **Mocne strony — ocena:** MIT, dojrzałe realtime boards, swoboda deploymentu/storage, tani roczny hosting. **Największa słabość:** specyficzny stos i brak zweryfikowanego granularnego interfejsu agentowego/native Apple. [9]

### 10. Super Productivity

- **Licencja:** `MIT`. [10]
- **Stos/klienci:** Angular/TypeScript, Electron desktop; Capacitor mobile (Android/iOS). Local/offline-first. [10]
- **Serwer/BYO:** opcjonalny SuperSync, PostgreSQL przez Prisma, append-on-write operation log. Compose: SuperSync + PostgreSQL + Caddy. PG 16+ wspierany, 14 hard floor. `DATABASE_URL` własny PG, `POSTGRES_SERVICE=` wyłącza bundlowany serwis. Alternatywny sync Dropbox/WebDAV, basic CalDAV. [10,49]
- **REST:** desktop-only `http://127.0.0.1:3876`, opt-in; Bearer na wszystkich trasach oprócz `/health`, token per-device. CRUD zadań, start/time/archive/restore, notes, projekty/tagi odczyt, repeats i counters. [48]
- **Oficjalny lokalny MCP:** TAK, `http://127.0.0.1:3876/mcp`, osobny switch/key/uprawnienia. Permissions domyślnie off: `Read tasks`, `Also read task notes` (8KB), `Add new tasks to the Inbox`. Tools `get_status`, `list_tasks`, `get_task`, `list_projects`, `list_tags`, `create_task`. Nie pełny CRUD. [48]
- **Oficjalny server-capture MCP:** TAK, `<SuperSync>/mcp`; write-only `create_task` do Inbox. OAuth lub jednorazowo pokazywany `sp_cap_...`, ważność 1 rok. 30 calls/min, 200 nowych zadań/dzień/token; maks. 200 oczekujących/token i 500/account; kolejka usuwa nieodebrane po 45 dniach. Serwer szyfruje wpis do publicznego klucza użytkownika. [48]
- **CLI:** first-party task CLI U. [10,48]
- **Hosted/cena:** aplikacja „100% free"; SuperSync „currently provided free of charge". [46,47]
- **Gwiazdy/release:** około 23.5k; v20.0.0, `2026-11-06T21:02:15Z`. [10,106]
- **Mocne strony — ocena:** najbliższa kombinacja wspólnego TS, personal productivity, offline/sync i agentów przy MIT. **Największa słabość:** ograniczony oficjalny MCP (read/capture) oraz nie-native Apple UI. [48]

### 11. AppFlowy

- **Licencja/split:** aplikacja AGPLv3. **AppFlowy-Cloud legacy AGPL repo zarchiwizowane (2026-09-11)**; aktualne wdrożenia kierowane do AppFlowy-SelfHost-Commercial — closed-source fork na Commercial License Agreement. [11,52,116]
- **Stos/klienci:** Flutter + Dart/Rust, macOS/Windows/Linux/iOS/Android; backend legacy Rust; CRDT `AppFlowy-Collab` z Yrs/Rust. [11,52,53,116]
- **API/tokeny/scopes/MCP/CLI:** U. [11,51,52]
- **Self-host/BYO:** oficjalne obrazy Docker komercyjnej linii; README legacy: „Do not build the server from this archived appflowy-cloud repository". [52,116]
- **Hosted:** Personal 0: 1 owner, 100 MB, upload 7 MB, history 7 dni. Pro 16 USD/member/mies. miesięcznie albo 12 przy rocznej. [51]
- **Gwiazdy/release aplikacji:** około 78.6k; 0.15.0, `2026-11-02T23:40:52Z`. [11,107]
- **Mocne strony — ocena:** Flutter/Rust multiplatform, CRDT i database views. **Największa słabość:** zmieniona granica otwartego aktywnego serwera. [52,116]

### 12. Nextcloud Deck

- **Licencja:** `AGPL-3.0-or-later`. [12]
- **Stos/klienci:** app PHP w Nextcloud, web JS/TS/Webpack. Third-party Android/iOS. [12]
- **API:** REST `index.php/apps/deck/api/v1.0` oraz OCS; `OCS-APIRequest: true`. Basic Auth w docs; app-password/OAuth/scopes U. Board ACL: read/edit/manage/share. ETag/If-Modified-Since na GET boards. Oficjalny MCP i CLI U. [54]
- **Self-host/BYO:** w Nextcloud; DB dziedziczy wymagania Nextcloud (PG 14–18, MySQL/MariaDB; SQLite testing). [12,55]
- **Hosted:** U. [12]
- **Gwiazdy/release:** około 1.4k; v1.19.2, `2026-11-05T15:49:19Z`. [12,108]
- **Mocne strony — ocena:** proste boards, ACL, integracja z Nextcloud. **Największa słabość:** zależność od całej platformy; README ostrzega o wydajności. [12,54]

### 13. Tasks.org

- **Licencja:** repo `GPL-3.0`; suffix U. F-Droid build nie wymaga subskrypcji funkcji; Google Play ma pay-what-you-want/subskrypcję. [13,56]
- **Stos/klienci:** Kotlin/Compose Multiplatform; targety Android, JVM desktop, iOS arm64/simulator; desktop DMG/MSI/DEB. README oferuje Android i **desktop alpha**; target iOS nie dowodzi stabilnego klienta. To cross-platform Compose, nie SwiftUI. [13,58]
- **Serwer/API:** osobisty klient sync, nie uniwersalny serwer projektów. Sync: Google Tasks, Microsoft To Do, DAVx5, CalDAV, EteSync, DecSync CC. Oficjalne MCP/CLI/token scopes U (uwaga: krótszy strumień tej jednostki potwierdza lokalny MCP w desktop alpha wg maintainera, issue 4714; remote Cloud MCP odłożony). [13,57]
- **Self-host/BYO:** BYO CalDAV/EteSync; nie własny serwer Docker/Postgres/S3. Nie wszystkie pola synchronizują się. [57]
- **Hosted:** Tasks.org Cloud 2.99 USD/mies. lub 29.99 USD/rok; sponsorship od 3 USD/mies.; funkcje bez cloud od 0.99 USD/rok. [56]
- **Gwiazdy/release:** około 5.7k; 15.13, `2026-10-14T00:21:52Z`. [13,109]
- **Mocne strony — ocena:** bogate personal task semantics i standardowy sync, powstający wspólny Compose client. **Największa słabość:** brak zweryfikowanego uniwersalnego serwera/API dla agentów. [57,58]

### 14. Donetick

- **Licencja:** AGPLv3; suffix U. [14]
- **Stos/klienci:** Go backend, React frontend. Landing linkuje iOS App Store, Android Google Play i web `app.donetick.com`; mobile technologie U. [14,59]
- **API/tokeny:** pełne REST oraz ograniczone długowieczne eAPI; `/eapi/v1/chore`, header **`secretkey`**. Docs: „This documentation is incomplete"; scope granularity U. Nieznane pola POST są cicho ignorowane — antyreferencja kontraktu dla agentów. Webhooks/HomeAssistant/NFC potwierdzone. Oficjalny MCP/CLI U. [14,60]
- **Self-host/BYO:** Docker lub binarka Go. `DT_ENV=selfhosted`; SQLite default `DT_SQLITE_PATH`; `database.type` `sqlite`/`postgres` + `DT_DATABASE_*`. Fotografie lokalnie albo S3-compatible. [14,61]
- **Hosted:** Basic Free dla gospodarstwa do 3 osób, 30 dni historii; Plus **$39.99/rok**, 7 dni trial, do 6 osób. Kod waluty i opcja miesięczna U. [59]
- **Gwiazdy/release:** około 2.7k; v0.1.86, `2026-11-03T04:50:06Z`. [14,110]
- **Mocne strony — ocena:** recurring chores/rotacje, mały Go deployment, API i automatyka domowa. **Największa słabość:** model gospodarstwa oraz niekompletne kontrakty API. [14,60]

### 15. Planka

- **Licencja:** **source-available, nie OSS**. `PLANKA Community License` v1.1 (2025-05-20) inkorporuje Fair Use License v1.1; brak SPDX. Pliki `.pe.`/Pro/Enterprise na osobnej licencji komercyjnej. Zabronione: „operating PLANKA as a hosted service for third parties for any commercial gain whatsoever". [62]
- **Stos/klienci:** Node/Sails 1.5 + sockets/ORM, PostgreSQL przez sails-postgresql/pg/knex; React 18/Vite/Redux/Redux-Saga. Web. Pro dodaje obsługę telefonów/tabletów, nie natywne apps. [15,64,65]
- **API:** REST/Swagger i webhooks. Auth/token scopes U; 2FA w Community, OIDC w Pro. Oficjalny MCP/CLI U. [15]
- **Self-host/BYO:** Docker Compose/Helm, PostgreSQL; Pro dokłada Valkey. **Upgrade Community→Pro jednokierunkowy.** [15,64]
- **Cena:** Community free selfhost. Pro self-host 7.90 EUR/użytk./mies. miesięcznie albo 7.20 rocznie, min 1. Hosted 9.40 EUR/użytk./mies. albo 8.50 rocznie, **min 5** (47 EUR/mies. minimum), netto + VAT. Oferta dla organizacji, **nie private consumers**. [63]
- **Gwiazdy/release:** około 12.7k; v2.3.1, `2026-11-05T12:18:32Z`. [15,111]
- **Mocne strony — ocena:** polerowane realtime boards i prosty stos JS/Postgres. **Największa słabość dla modelu Taskoid OSS+hosted:** ograniczająca licencja komercyjnego hostowania. [62]

### 16. Kan (kan.bn)

- **Licencja:** AGPLv3, suffix U. [16]
- **Stos/klienci:** TypeScript monorepo/Turborepo, Next.js/React, tRPC, Better Auth, Drizzle, Postgres, Tailwind, React Email. Web; desktop/iOS/Android U. [16,68]
- **API/tokeny:** API keys z Settings → API Keys, `KAN_API_TOKEN`; klucze per instancja, 100 req/min. Granularne scopes U. Free „Limited API access". [16,66,67]
- **Oficjalny MCP:** TAK. Hosted `https://mcp.kan.bn`, Bearer `kan_...`, wymaga Team/Pro/Enterprise workspace; free-only 403. Local stdio działa na dowolnym planie, także Free/selfhost. 46 tools. **Rozbieżność pakietu:** README `@kan.bn/mcp`, docs `@kan/mcp`; nazwa U. [16,67]
- **CLI:** npx uruchamia MCP; samodzielny task CLI U. [67]
- **Self-host/BYO:** Compose stawia Postgres/migracje/web. `POSTGRES_URL`, `NEXT_PUBLIC_BASE_URL`, `BETTER_AUTH_SECRET`; S3-compatible storage opcjonalnie. [16]
- **Hosted:** Free 0, 1 user, unlimited boards/cards, 10 MB upload, limited API. Teams $8/użytk./mies. monthly; roczna stawka U; waluta U. [66]
- **Gwiazdy/release:** około 5.9k; `releases/latest` 404; **prerelease v0.7.0**, `2026-11-04T16:59:32Z`. [16,112]
- **Mocne strony — ocena:** najbliższa technicznie mała baza TS/Postgres/S3/MCP. **Największa słabość:** węższy produkt tablicowy; brak sprintów, offline sync i natywnych Apple klientów. [16,67,68]

### 17. Linear — zamknięta referencja

- **Licencja:** proprietary SaaS. [69–72]
- **API:** GraphQL `https://api.linear.app/graphql`. OAuth scopes: `read` (default), `write`, `issues:create`, `comments:create`, `timeSchedule:write`, `admin`. `actor=user` albo **`actor=app`**; access token 24h, refresh 30 dni rotowany; app client-credentials 30 dni. [70]
- **MCP:** oficjalny `https://mcp.linear.app/mcp`, OAuth 2.1/dynamic registration albo bearer OAuth/API key. Osobny `/mcp/readonly`. API key może mieć tylko Read. Legacy SSE deprecated. [71]
- **Agent model:** `actor=app`, workspace-scoped install, agent jako app user. `app:assignable` pozwala być **delegate**, nie ludzkim assignee; `app:mentionable`; human ownership pozostaje. AgentSessionEvent; zalecany `thought` do 10 sek. po created. PermissionChange webhook. Agenci nie są płatnymi seatami. [72]
- **CLI:** oficjalny task CLI U. Selfhost/BYO niedostępne. [69–72]
- **Hosted:** Free 0, 250 issues, 2 teams, 10 MB/file; Basic $10/użytk./mies. **billed yearly**, Business $16 yearly; month-to-month U. MCP/agent platform na Free; cloud coding agent/Loops wymagają AI credits. [69]
- **Mocne strony — ocena:** wzorzec ergonomii GraphQL i agentów z tożsamością/delegacją/sesjami. **Największa słabość:** brak własnego hostingu; produkt zespołowy. [69–72]

### 18. Height — zamknięta, historyczna referencja

- **Stan:** oficjalny post `height_app` z 23 marca 2025 zapowiada zamknięcie **24 września 2025**: „We're sad to announce that Height will be shutting down on September 24th, 2025." Body posta 402; `height.app` ECONNRESET ×3. [73,74]
- **Pozycjonowanie:** „The only autonomous project management tool" (profil). Capability przed zamknięciem U. [73]
- Licencja/stacki/API/MCP/CLI/selfhost/ceny U lub N/A. [73,74]
- **Mocne strony — ocena:** ambicja eliminowania rutyny PM. **Największa słabość:** zakończona usługa — wyłącznie historyczna inspiracja. [73,74]

### 19. TickTick — zamknięta referencja

- **Licencja/stos:** proprietary; download page: iOS/iPadOS, Android, Windows, macOS, Linux, browser extension, web; native vs wrapper nie podane. [75,79,117]
- **API:** oficjalny REST Open API, bearer OAuth lub personal token. Scopes `tasks:write` i `tasks:read`; `authorization_code`. Docs obejmują project groups/columns/tags, batch create/update (do 50), completed tasks, focus, habits; filter/completed max 200; project pagination default 200. Webhooks U. [76]
- **Oficjalny MCP:** TAK. `https://mcp.ticktick.com`; OAuth resource metadata: `resource=https://mcp.ticktick.com/`, authorization server `https://ticktick.com/`, scopes `tasks:write`, `tasks:read`, bearer. Subscription gating/tools U (help page pusta ×3). [77,78]
- **CLI:** homepage: „Connect via MCP, CLI, or OpenClaw"; npm `@ticktick/ticktick-cli` (auth token/status/logout; list/task/habit/focus/countdown) wg indeksu; szczegóły U. [79]
- **Selfhost/BYO:** brak. [75,79]
- **Hosted:** Free 0; Premium **US$49.99/rok** („mniej niż US$4.17/mies." to ekwiwalent roczny); month-to-month U. [75]
- **Mocne strony — ocena:** szeroki personal feature set i realny oficjalny API/MCP/CLI. **Największa słabość:** zamknięta platforma; dwa ogólne task scopes. [76,77]

### 20. Things 3 — zamknięta referencja jakości Apple

- **Licencja:** proprietary. Osobne aplikacje Mac, iPhone/Apple Watch, iPad, Vision Pro; Shortcuts, Siri, Spotlight, widgets, Quick Entry, AppleScript na Mac. Wewnętrzne frameworki U. [80–84]
- **API/automatyzacja:** URL scheme `things:///...` v2, x-callback-url; `add`, `add-project`, `update`, `update-project`, `show`, `search`, `json`. Update wymaga `auth-token`; limit 250 elementów/10 s; checklist max 100. Lokalny interfejs, nie zdalne REST z scopes. [84]
- **MCP/CLI:** oficjalne U. [84]
- **Selfhost/BYO:** Things Cloud free sync; selfhost N/A. [81–83]
- **Cena:** Mac 49.99 USD, iPhone/Watch 9.99 USD, iPad 19.99 USD — osobne jednorazowe zakupy (razem 79.97 USD); brak abonamentu; Mac 15-day trial. [80–83]
- **Last release:** Mac 3.24.2 („4d ago"); iPhone/iPad 3.25.2 z 2 listopada 2026. [81–83]
- **Mocne strony — ocena:** fokus i jakość platformowej interakcji, automatyzacja systemowa. **Największa słabość:** brak zdalnego, scoped, wieloagentowego kontraktu i nie-Apple klientów. [81–84]

### 21. Twenty CRM — referencja biznesu i platformy

- **Licencja/split:** AGPLv3 + Section 7 „Twenty Application Exception"; pliki `@license Enterprise` — Twenty Commercial License. MIT: CLI, twenty-sdk, twenty-client-sdk, create-twenty-app, twenty-shared, twenty-ui, apps w `packages/twenty-apps`. [85]
- **Stos/klienci:** TypeScript/Nx/Yarn, NestJS/BullMQ/PostgreSQL/Redis; frontend React/Jotai/Linaria/Lingui. Web; mobile U. [17]
- **API:** REST `/rest/`, GraphQL `/graphql/`, metadane `/rest/metadata/`; Bearer API key pokazywany raz; **klucz przypisany do roli**; field-level permissions. OAuth scopes `api`, `profile`. [87]
- **MCP:** oficjalny `https://<workspace>/mcp`, cloud i selfhost; OAuth discovery/dynamic registration albo API key; OAuth dziedziczy role użytkownika. `/mcp?mode=meta`: `learn_tools`, `execute_tool`, `get_tool_catalog`. [88]
- **CLI/agent integration:** oficjalny `twenty` CLI: app init/auth login/app publish; SDK; Agent Skills dla Claude Code/Codex/Cursor/Pi. Tagline „The open alternative to Salesforce, designed for AI". [17]
- **Selfhost/BYO:** Docker Compose, PostgreSQL + Redis. [17]
- **Hosted:** Pro 9 USD/użytk./mies. i Organization 39 USD — **billed yearly**; Enterprise od 50k USD/rok; 30 dni trial. AI tasks per member; workspace credits 1 USD/credit. [86]
- **Gwiazdy/release:** około 60.7k; `twenty/v2.56.1`, `2026-11-05T22:36:57Z`. [17,113]
- **Mocne strony — ocena:** wzorcowy composable core, metadata, role-scoped keys, API/MCP/CLI, oddzielenie licencji SDK. **Największa słabość jako substytut:** to CRM. [17,85–88]

### 22. Cal.com / Cal.diy — referencja biznesowa z korektą

- **Licencja/status:** komercyjny Cal.com closed-source od **kwietnia 2026** (oficjalny blog, 2026-04-14). Otwarty produkt to **Cal.diy, MIT**; `github.com/calcom/cal.com` przekierowuje do `calcom/cal.diy`; README „100% MIT", bez EE; rekomendowany personal/non-production (pozycjonowanie, nie ograniczenie MIT). Brak Teams/Organizations/Insights/Workflows/SSO-SAML/routing forms. [22,89,93]
- **Stos/klienci:** DIY: Next.js/React/TypeScript/tRPC/Tailwind/Prisma, Node 18+, Postgres 13+, Yarn/Turbo. Web. [22]
- **API:** Cal API v2 REST, bearer API keys (`cal_` test / `cal_live_`), OAuth preferowany. 120 req/min/API key. Platform zamknięty na nowych klientów od 15 grudnia 2025. Scopes m.in. CONTACT_READ/CONTACT_WRITE/EVENT_READ; pełna lista U. [91]
- **MCP:** oficjalny hosted `https://mcp.cal.com/mcp`, OAuth 2.1/dynamic registration; lokalny stdio `npx @calcom/cal-mcp@latest` z `CAL_API_KEY`. Toolsets filtr `?toolsets=bookings,availability` / `MCP_TOOLSETS` — ograniczenie ekspozycji, nie token scopes. 76 tools. [92]
- **Selfhost/BYO:** DIY Docker/Compose i własny Postgres; brak hosted DIY. [22,93]
- **Hosted:** Cal.com Free 0 dla 1 user; Teams $12/użytk./mies., Organizations $28; 25% yearly discount. [89,93]
- **Gwiazdy/release:** około 49.9k (repo DIY pod przekierowaniem). Latest DIY v6.2.0, `2026-03-01T23:49:01Z`. [22,114]
- **Mocne strony — ocena:** referencja scheduling API/OAuth/MCP i freemium. **Największa słabość jako wzorzec:** granica otwartości nie obejmuje produkcyjnego produktu. [92,93]

## Comparison tables

### Szybki przekrój — ceny i aktywność

Wszystkie dane pobrane 2026-11-09. `annual-equiv` jest wyliczonym ekwiwalentem, nie ofertą monthly. Gwiazdy przybliżone wg renderowanego GitHub.

| Produkt | Gwiazdy | Ostatnie zweryfikowane release | Najtańsza indywidualna oferta hosted / uwaga |
|---|---:|---|---|
| Vikunja | ~6.0k | v2.8.0 / 2026-11-05 | 4 EUR/month albo 40 EUR/year [1,23,97] |
| Plane | ~62.2k | v1.4.3 / 2026-10-28 | Free; Pro 8 USD monthly albo 6 annual-billed [2,27,98] |
| Huly | ~28.1k | v0.7.426 / 2026-07-05 | Hosted zamknięty; stary cennik niewiarygodny [3,31,99,115] |
| Focalboard | ~26.6k | v8.0.0 / 2024-06-13 | U; nieutrzymany [4,100] |
| OpenProject | ~17.2k | v17.9.7 / 2026-11-09 | Solo cena U; min-seat inconsistency; MCP min Professional [5,35,101] |
| Taiga | ~859 back + 385 front | brak GitHub Releases | Free; 5 EUR/month albo 50 EUR/year [6,39,41,102] |
| Leantime | ~12.0k | v3.13.2 / 2026-10-31 | 10 $/month albo 8 annual-billed [7,43,103] |
| Kanboard | ~9.9k | v1.2.57 / 2026-10-31 | U [8,104] |
| WeKan | ~21.2k | v13.04 / 2026-11-09 | 50 EUR/year; monthly U [9,45,105] |
| Super Productivity | ~23.5k | v20.0.0 / 2026-11-06 | 0 obecnie; ToS dopuszcza przyszłe opłaty [10,47,106] |
| AppFlowy | ~78.6k | 0.15.0 / 2026-11-02 | Free; Pro 16 USD monthly albo 12 annual-billed [11,51,107] |
| Nextcloud Deck | ~1.4k | v1.19.2 / 2026-11-05 | Standalone first-party U [12,108] |
| Tasks.org | ~5.7k | 15.13 / 2026-10-14 | 2.99 USD/month albo 29.99 USD/year [13,56,109] |
| Donetick | ~2.7k | v0.1.86 / 2026-11-03 | Free; 39.99 $/year [14,59,110] |
| Planka | ~12.7k | v2.3.1 / 2026-11-05 | Hosted min 5 × 9.40 EUR/month net; nie consumer [15,63,111] |
| Kan | ~5.9k | v0.7.0 prerelease / 2026-11-04 | Free; Teams 8 $/user/month [16,66,112] |
| Linear | N/A | U (closed) | Free; Basic 10 $/month billed yearly [69] |
| Height | N/A | U | Zamknięcie zapowiedziane 2025-09-24 [73] |
| TickTick | N/A | U (clients) | Free; 49.99 USD/year; monthly U [75] |
| Things 3 | N/A | iOS/iPad 3.25.2 / 2026-11-02 | Nie abonament: Mac 49.99 + iPhone 9.99 + iPad 19.99 USD [81–83] |
| Twenty | ~60.7k | twenty/v2.56.1 / 2026-11-05 | 9 USD/user/month billed yearly; monthly U [17,86,113] |
| Cal.com/DIY | ~49.9k DIY | DIY v6.2.0 / 2026-03-01 | Cal.com Free; Teams 12 $/month; DIY bez hosted [22,89,114] |

### Agentowa powierzchnia i charakter ograniczenia

| Produkt | Oficjalny MCP potwierdzony? | Istotny kontrakt / ograniczenie |
|---|---|---|
| Vikunja | TAK | Granularne permissions + expiry, MCP access gate; native OAuth brak wg docs [24] |
| Plane | TAK | OAuth read/write; PAT workspace-bound; CE selfhost stdio; 30 tools/207 actions [29] |
| OpenProject | TAK | Enterprise Professional+; OAuth mcp; admin może wyłączać tools [37] |
| Super Productivity | TAK | Lokalny read/create Inbox; hosted capture write-only; REST pełniejszy [48] |
| Kan | TAK | Hosted paid; local Free/selfhost; API key scopes U [67] |
| Leantime | TAK (krótszy strumień: /mcp plugin 3.10.3+) | API key role + projects [S29,S30] |
| Linear | TAK | OAuth 2.1, readonly endpoint, app identity/delegate/AgentSession [70–72] |
| TickTick | TAK | OAuth tasks:read/tasks:write; plan/tool gating U [77,78] |
| Twenty | TAK | Role-bound keys, OAuth inheritance, meta-mode [87,88] |
| Cal.com | TAK | OAuth hosted/API key stdio, toolset filter [92] |
| Tasks.org | TAK (desktop alpha, lokalny) | remote Cloud MCP odłożony [S34] |
| Huly, Focalboard, Taiga, Kanboard, WeKan, AppFlowy, Deck, Donetick, Planka, Things 3 | U | Niepotwierdzone w pobranych primary sources; **nie oznacza „nie istnieje"** |
| Height | U/historyczne | Źródła usługi niedostępne [73,74] |

### Podział stosu względem Taskoid

| Kierunek | Najbliższe referencje | Co brać / czego nie utożsamiać |
|---|---|---|
| Wspólny TypeScript, PG, S3, web/MCP | Kan; Twenty; częściowo Plane web | Kan packages/api/auth/db/mcp; Twenty role/API. Plane backend nie TS [2,16,17,68] |
| Personal/local-first multiplatform | Super Productivity; Tasks.org; AppFlowy | TS op-log; Compose KMP; Rust/Yrs/Flutter — trzy różne koszty i modele [48–50,53,58] |
| Natywne Apple UX | Things 3 jako referencja produktu | Systemowe skróty/Quick Entry, nie domniemana znajomość wewnętrznego stosu [81–84] |
| Najłatwiejszy selfhost | Vikunja; Donetick; Kanboard | Binarka Go albo PHP i mała liczba usług [1,8,14] |
| Scrum/sprinty | Plane; Taiga; OpenProject | Cycles/modules/backlog/permission-aware API [2,5,6,29,40] |
| Ryzyko zależności/licencji | Huly; Focalboard; Planka; AppFlowy Cloud; Cal.com | Jawne maintenance/licensing/closed-product granice [34,62,93,115,116] |

## Recommendation for Taskoid

### Decyzja: benchmarkuj trzy substytuty, nie dwadzieścia dwa na równych prawach

**1. Vikunja — bezpośredni benchmark funkcjonalny i cenowy.** Już łączy osobiste zadania, filtrowanie, wiele widoków, selfhost małą liczbą usług, Postgres/S3, oficjalny MCP i granularne tokeny. Cena 4 EUR/mies. ustawia dolny punkt odniesienia. Taskoid nie powinno obiecywać jedynie „Todoist, ale open source i z MCP". [1,23–25]

**2. Plane — benchmark sprintów, agentowego PM i workflow.** Cycles/modules/views i agent platform są bliższe Scrum części Taskoid niż proste Kanbany. Taskoid musi być lżejsze dla jednego developera, bez utraty sprintów, API i kontroli. [2,27–30]

**3. Super Productivity — benchmark personal experience, offline i TS sync.** Wspólny TS/Angular, multiplatform i operation-log sync. Węższy read/capture MCP tworzy miejsce na przewagę Taskoid: bezpieczne zdalne update/complete istniejącej pracy. [10,48–50]

**Odrzucone jako top 3, ale nie ignorowane:** Kan (jeśli Taskoid zacznie od web+Kanban, Kan zastępuje Super Productivity w top 3) [16,67,68]; Linear (wzorzec kontraktu agentowego) [69–72]; Things 3 (jakość Apple) [81–84]; TickTick (personal + agentowy, closed) [75–79]; OpenProject/Taiga (Scrum, nadmiar platformy) [35–42]; Huly/Focalboard (utrzymanie) [100,115]; AppFlowy (CRDT, zamknięty serwer) [52,53,116]; Planka (licencja) [62]; Twenty/Cal (model platformowy/biznesowy) [85–93].

**Dodatkowy gate przed greenfield (krótszy strumień):** Paca (`Paca-AI/paca`, Apache-2.0, Go/Gin + React/TanStack Start + Node Socket.IO + PG/Valkey, ~2.0k stars) opisuje agent-native Scrum z MCP/ACP/CLI adapters; wymaga P0 fit-gap. Również TASKS.md (MIT, agent queue, git CAS claims) i Mission Control (`meisnerdan/mission-control`, AGPL-3.0, JSON store, daemon, human-decision queue). [S51–S53, 94]

### Co Taskoid musi zrobić lepiej — rekomendowany wyróżnik PRD

1. **Agent to osobna tożsamość, nie współdzielony ludzki PAT.** Osobny principal/token na Claude Code/T3/Codex i na konkretną automatyzację; scopes zasobowe + czynności + projekty, expiry, revocation, audit. Człowiek jako owner, agent jako delegate/executor — wzorzec Linear. [24,70–72,87,88]
2. **Jedna warstwa komend dla UI/REST/MCP/CLI.** Te same walidacje, filtry, capabilities i błędy. Token musi ograniczać backend, nie tylko listę narzędzi pokazaną klientowi (Plane i Cal pokazują różnicę tool filter vs real permissions). [28,29,92]
3. **Token-efficient read path.** Deterministyczne filters, sparse fields, cursor pagination, changed-since/ETag, bez domyślnego ściągania pełnych notes/załączników. Jawny field catalog i stable IDs; nie ciche ignorowanie błędnych pól jak eAPI Donetick. [28,48,54,60,88,94]
4. **Bezpieczne zapisy agentów:** idempotency keys, optimistic concurrency/revision, change preview, actor/run metadata, append-only audit i prosty undo.
5. **Pełne CRUD istniejącej pracy także zdalnie.** Read-only/capture-only to dobry default, lecz dev agent powinien móc za zgodą zakładać/aktualizować/kończyć zadania i łączyć je z run/PR — luka względem capture MCP Super Productivity. [48]
6. **MCP i scoped API w otwartym selfhost core.** Płatna wartość: utrzymanie hostingu/backups/storage/support, nie gating podstawowej integracji z własnym agentem. Nie wymagać cudzych AI credits. Porównać z Commercial/OAuth gating Plane, Enterprise MCP OpenProject i paid hosted MCP Kan. [27,29,37,67]
7. **Mac/iOS quality ma być rzeczywistym produktem.** Keyboard first, Quick Entry, Share/Shortcuts/widgets, offline/resume, szybki capture, niezawodny sync. „TypeScript shared core" nie jest dowodem natywnego UX. [10,53,58,81–84]
8. **Prosty deploy i przenośność danych.** Jeden Compose, zewnętrzne PG/S3, migrations/backups/export/delete; minimum usług. Nie zaczynać od skali infrastruktury Huly. [25,32,49,61]
9. **Jeden task model, wiele widoków.** Inbox/list/table/Kanban/calendar i optional cycle/sprint na tych samych zadaniach.
10. **Jasna, trwała granica licencyjna.** Osobno core, SDK/CLI, klienty, branding, enterprise extras; automatyczna allowlista SPDX i test, że selfhost nie wymaga komercyjnego klucza. Twenty jako przykład jawnego SDK; Planka/AppFlowy/Cal pokazują konieczność precyzyjnego czytania warunków. [62,85,93,116]

### Codebases warte czytania — konkretne podsystemy

| Podsystem | Repo/zweryfikowany punkt wejścia | Dlaczego warto / czego nie audytowano |
|---|---|---|
| Token permissions/expiry | Vikunja `pkg/models/api_tokens.go`, `api_tokens_permissions.go`, `api_routes.go` | Model route-permissions i wygasania; implementacja nieaudytowana [95] |
| Boards/buckets/project views | Vikunja `pkg/models/project_view.go`, `kanban.go`, `kanban_task_bucket.go` | Rozdział view/bucket/task [95] |
| Filters/saved queries | Vikunja `pkg/models/task_collection_filter.go` (fexpr, maxFilterBytes 16 KiB / maxFilterDepth 100 / business-day budget 10000) + `filter_complexity_test.go`; Plane PQL | Semantyka i limitowanie kosztu; nie kopiować Go parsera do TS bez decyzji AGPL [29,95,S99] |
| Sprint/cycle/modules | Plane `apps/api/plane/db/models/cycle.py` (start_date/end_date/timezone/archived_at/progress_snapshot/version; CycleIssue partial unique; CycleUserProperties per-user filters), Taiga REST | Domain reference; nie kopiować bez przemyślenia cascade deletes [40,96,S55] |
| TS API/auth/DB/MCP | Kan `packages/api`, `api-client`, `auth`, `db`, `mcp`, `shared` | Najbliższy monorepo do Taskoid; AGPL [68] |
| Op-log offline sync | Super Productivity `src/app/op-log/{capture,persistence,apply,sync,sync-providers,encryption,validation}`, `packages/sync-core`, `docs/sync-and-op-log/README.md` | Operation log/replay/provider boundaries, E2EE [49,50] |
| BYO Postgres sync server | Super Productivity `packages/super-sync-server` | Prisma/Postgres, retained ops log, zewnętrzny DATABASE_URL [49] |
| CRDT database/views | AppFlowy-Collab Rust `collab::{core,database,document,plugins}` | Yrs transactions, row/view schemas; alternatywa do oceny [53] |
| Agent lifecycle/auth | Linear agent docs | App identity, delegation vs human assignment, AgentSession/PermissionChange [70–72] |
| Role-aware API/platform | Twenty REST/GraphQL/MCP + MIT SDK/CLI | Role-bound keys, metadata, meta-mode [85,87,88] |
| Incremental fetch/ACL | Nextcloud Deck ETags/If-Modified-Since i board ACL | [S71] |
| Apple automation UX | Things URL scheme + App Store | Lokalne komendy/bulk/auth i integracja systemowa [81–84] |

**To jest lista lektur, nie audyt bezpieczeństwa, wydajności ani dowód poprawności tych implementacji.**

### „AI-native" / „agent-native" w praktyce, stan 2025–2026

1. **AI writing/search w aplikacji.** AppFlowy „AI collaborative workspace"; Leantime LEO. Nie definiuje zewnętrznego agent principal ani kontraktu zadań. [11,43,51]
2. **Zewnętrzny agent może wywołać task CRUD.** Vikunja/Plane/Kan/TickTick/Linear przez oficjalny MCP, Twenty i Cal w swoich domenach. Różnią się scopes, transportem i uprawnieniami. [24,29,67,71,77,88,92]
3. **Agent jest uczestnikiem workflow.** Linear: app user/delegate/mentions/AgentSessions/PermissionChange. Plane: „Plane was not retrofitted for AI, it was built around it"; native MCP, agent framework, Agent Run lifecycle. [30,72]
4. **Task manager sam uruchamia i nadzoruje pracę.** Mission Control: „built agent-first — AI agents do the work and humans make the decisions"; Next.js 15/TS, lokalne JSON, spawning Claude Code, kolejka decyzji, eskalacje; AGPL-3.0 (historyczny HN snippet MIT nieaktualny). Orchestrator, nie Todoist. [94]

**Wniosek pozycjonowania:** Taskoid powinno definiować agent-native przez mierzalny kontrakt: agent principal + scopes + delegacja + audit + ta sama semantyka UI/API/CLI/MCP + niezawodny sync.

## Open questions / UNVERIFIED items

1. **Licencje SPDX:** `-only/-or-later` nieustalone dla Plane (krótszy strumień: AGPL-3.0-only potwierdzone w cycle.py), OpenProject, Leantime, AppFlowy, Tasks.org, Donetick, Kan, Taiga front. Twenty/Focalboard v3-only to interpretacja grant policy. Zakresy Pro Vikunja / Commercial Plane / Enterprise OpenProject U.
2. **API/MCP/CLI:** gdzie profil ma U, brak dokumentacji; nie zamieniać U na „nie". Leantime: dłuższy strumień U, krótszy potwierdza /mcp plugin — zweryfikować.
3. **Nativeness/platformy:** pełna macierz stabilnych klientów U dla wielu produktów.
4. **Ceny month-to-month:** nieustalone dla Linear, Twenty, TickTick, Donetick, WeKan; nie przepisać annual-equiv jako miesięcznej.
5. **OpenProject:** sprzeczne minimum Basic 5/25.
6. **Huly:** data freeze/shutdown U; cennik nie jest ofertą.
7. **AppFlowy:** warunki i limity Commercial SelfHost U.
8. **Cal.com:** enterprise-selfhost licensing i Free API entitlement U.
9. **Kan:** `@kan/mcp` vs `@kan.bn/mcp`; nazwy planów niespójne.
10. **Release dates:** Taiga back bez GitHub Releases; Kan latest stable 404; Things Mac „4d ago".
11. **Problemy narzędziowe:** Leantime API 403 ×3; Height ECONNRESET ×3; X post 402 ×3; TickTick help MCP pusta ×3; Taiga pricing 404 → aktualna ścieżka; Vikunja old API-tokens 404 → help/mcp; AppFlowy old selfhost 404 → README. Nie wystąpił 429/usage-limit.
12. **Wszystkie capabilities to dokumentacja, nie pomiar.**
13. **Zakres „agent-native 2025–2026" nie jest wyczerpującym katalogiem rynku.**
14. **Następny wąski research przed wyborem architektury:** kontrolowany 3-way benchmark Vikunja/Plane/Super Productivity (agent-create → human-edit → agent-complete, revocation, offline conflict); osobno Kan jako TS reference; Paca fit-gap. Wymaga zgody na instalowanie.
15. Worker nie utworzył pliku (zakaz w instrukcji nadrzędnej; StructuredOutput niedostępny); orkiestrator zapisał ten plik z 6 części, a krótszy 3-częściowy strumień jako `02-oss-landscape--draft-a.md`.

## Sources

Wszystkie źródła sprawdzono **2026-11-09**. [Sxx] odnoszą się do listy w `02-oss-landscape--draft-a.md`.

1. https://github.com/go-vikunja/vikunja
2. https://github.com/makeplane/plane
3. https://github.com/hcengineering/platform
4. https://github.com/mattermost-community/focalboard
5. https://github.com/opf/openproject
6. https://github.com/taigaio/taiga-back
7. https://github.com/Leantime/leantime
8. https://github.com/kanboard/kanboard
9. https://github.com/wekan/wekan
10. https://github.com/super-productivity/super-productivity
11. https://github.com/AppFlowy-IO/AppFlowy
12. https://github.com/nextcloud/deck
13. https://github.com/tasks/tasks
14. https://github.com/donetick/donetick
15. https://github.com/plankanban/planka
16. https://github.com/kanbn/kan
17. https://github.com/twentyhq/twenty
18. https://linear.app/pricing
19. https://height.app (3× ECONNRESET)
20. https://ticktick.com/about/upgrade
21. https://culturedcode.com/things/pricing/
22. https://github.com/calcom/cal.com → https://github.com/calcom/cal.diy
23. https://vikunja.io/pricing
24. https://vikunja.io/help/mcp/
25. https://vikunja.io/docs/config-options/
26. https://raw.githubusercontent.com/go-vikunja/vikunja/main/desktop/package.json
27. https://plane.so/pricing
28. https://developers.plane.so/api-reference/introduction
29. https://developers.plane.so/dev-tools/mcp-server
30. https://plane.so/ ; https://plane.so/ai ; https://plane.so/blog/introducing-mcp-connectors-and-cursor-agent (WebSearch)
31. https://huly.io/pricing
32. https://github.com/hcengineering/huly-selfhost
33. https://raw.githubusercontent.com/hcengineering/platform/develop/desktop/package.json
34. https://raw.githubusercontent.com/mattermost-community/focalboard/main/LICENSE.txt
35. https://www.openproject.org/pricing/
36. https://www.openproject.org/docs/api/introduction/ ; https://www.openproject.org/docs/api/
37. https://www.openproject.org/docs/system-admin-guide/integrations/mcp-server/
38. https://www.openproject.org/docs/installation-and-operations/system-requirements/
39. https://taiga.io/deployment-pricing-options/ ; https://taiga.io
40. https://docs.taiga.io/api.html ; https://docs.taiga.io
41. https://github.com/taigaio/taiga-front
42. https://github.com/taigaio/taiga-docker/blob/main/docker-compose.yml
43. https://leantime.io/pricing/ ; https://docs.leantime.io/api/ (403 ×3)
44. https://docs.kanboard.org/v1/api/authentication/
45. https://wekan.fi/saas/
46. https://super-productivity.com/pricing/
47. https://sync.super-productivity.com/terms.html
48. https://raw.githubusercontent.com/super-productivity/super-productivity/master/docs/wiki/3.01-API.md
49. https://github.com/super-productivity/super-productivity/tree/master/packages/super-sync-server
50. https://github.com/super-productivity/super-productivity/tree/master/src/app/op-log
51. https://appflowy.com/pricing
52. https://github.com/AppFlowy-IO/AppFlowy-Cloud
53. https://github.com/AppFlowy-IO/AppFlowy-Collab
54. https://deck.readthedocs.io/en/latest/API/
55. https://docs.nextcloud.com/server/latest/admin_manual/installation/system_requirements.html
56. https://tasks.org/subscribe
57. https://tasks.org/sync
58. https://raw.githubusercontent.com/tasks/tasks/main/composeApp/build.gradle.kts
59. https://get.donetick.com/
60. https://docs.donetick.com/advance-settings/api/ ; https://docs.donetick.com/advance-settings/access-token/
61. https://docs.donetick.com/getting-started/configration/
62. https://raw.githubusercontent.com/plankanban/planka/master/LICENSE.md
63. https://planka.app/pricing
64. https://raw.githubusercontent.com/plankanban/planka/master/server/package.json
65. https://raw.githubusercontent.com/plankanban/planka/master/client/package.json
66. https://kan.bn/pricing
67. https://docs.kan.bn/integrations/mcp-server
68. https://github.com/kanbn/kan/tree/main/packages
69. https://linear.app/pricing
70. https://linear.app/developers/oauth-2-0-authentication
71. https://linear.app/docs/mcp
72. https://linear.app/developers/agents
73. https://x.com/height_app/status/1903820182557999555 (WebSearch; direct 402)
74. https://height.app (ECONNRESET)
75. https://ticktick.com/about/upgrade
76. https://developer.ticktick.com/docs/openapi.md
77. https://mcp.ticktick.com/.well-known/oauth-protected-resource
78. https://help.ticktick.com/articles/7438129581631995904 (WebSearch; fetch pusty)
79. https://ticktick.com/home
80. https://culturedcode.com/things/pricing/
81. https://apps.apple.com/us/app/things-3/id904280696?mt=12
82. https://apps.apple.com/us/app/things-3/id904237743
83. https://apps.apple.com/us/app/things-3-for-ipad/id904244226
84. https://culturedcode.com/things/support/articles/2803573/
85. https://raw.githubusercontent.com/twentyhq/twenty/main/LICENSE
86. https://twenty.com/pricing
87. https://docs.twenty.com/developers/extend/capabilities/apis
88. https://docs.twenty.com/user-guide/ai/capabilities/mcp
89. https://cal.com/pricing
90. https://github.com/calcom/cal.diy
91. https://cal.com/docs/api-reference/v2/introduction
92. https://cal.com/docs/mcp-server
93. https://cal.com/blog/calendly-alternatives ; https://cal.com/blog/cal-com-goes-closed-source-why (2026-04-14) ; https://cal.com/blog/cal-diy-open-source-to-closed-source
94. https://github.com/meisnerdan/mission-control
95. https://github.com/go-vikunja/vikunja/tree/main/pkg/models
96. https://github.com/makeplane/plane/tree/preview/apps/api/plane
97–114. GitHub `releases/latest` API for: go-vikunja/vikunja, makeplane/plane, hcengineering/platform, mattermost-community/focalboard, opf/openproject, taigaio/taiga-back (`/releases` → `[]`), Leantime/leantime, kanboard/kanboard, wekan/wekan, super-productivity/super-productivity, AppFlowy-IO/AppFlowy, nextcloud-releases/deck, tasks/tasks, donetick/donetick, plankanban/planka, kanbn/kan (`/releases` incl. prereleases; `latest` 404), twentyhq/twenty, calcom/cal.diy.
115. https://raw.githubusercontent.com/hcengineering/platform/develop/README.md
116. https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy-Cloud/main/README.md
117. https://ticktick.com/download
Additional: https://github.com/Paca-AI/paca ; https://github.com/tasksmd/tasks.md ; https://raw.githubusercontent.com/makeplane/plane/preview/apps/api/plane/db/models/cycle.py ; https://raw.githubusercontent.com/go-vikunja/vikunja/main/pkg/models/task_collection_filter.go ; https://github.com/tasks/tasks/issues/4714 ; https://docs.leantime.io/api/usage ; https://github.com/Leantime/leantime-mcp ; https://community.taiga.io/t/paid-plans-are-coming-back-to-taiga/8534 ; https://docs.twenty.com/developers/extend/oauth ; https://raw.githubusercontent.com/wekan/wekan/main/openapi/extra_paths.yml
