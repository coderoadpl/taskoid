<!-- Shorter 3-part stream from research unit 02 (gpt-6.1-sol, lane: mech), delivered inline and written by the orchestrator. The main file is 02-oss-landscape.md; this file holds the unique extras of the shorter stream (Paca / TASKS.md / Mission Control detail, code-reading pointers, S-numbered sources). -->

# Open-source and reference task/project managers — shorter stream

## Summary

Wszystkie źródła odczytano 2026-11-09. Odnośniki [Sxx] rozwinięto w Sources. UNVERIFIED oznacza konkretną lukę dowodową, nie stwierdzenie braku funkcji.

- Najbliższy zamiennik Todoista z self-hostingiem i agentami to dziś Vikunja: oficjalny MCP od 2.7.0, granularne uprawnienia tokenów, Go/Vue, PostgreSQL/MySQL/SQLite i S3. Taskoid nie wyróżni się samym MCP ani scoped tokens. [S01,S19,S20,S21]
- Plane sprzedaje się już jako „AI-native project management": natywny MCP, agent framework, @mentions oraz Agent Run lifecycle. [S02,S22,S23,S24]
- Super Productivity ma oficjalny MCP: lokalny odczyt/dodawanie z osobnymi uprawnieniami i zdalny write-only capture w SuperSync. [S10,S25,S26]
- Kan ma oficjalny MCP i bardzo zbliżony stos TS: Next.js/tRPC/Better Auth/Drizzle/Postgres. Hosted MCP wymaga płatnego workspace; lokalny MCP działa także Free/self-host. [S16,S27,S28]
- Leantime ma oficjalny /mcp (self-host 3.10.3+ z pluginem), a API keys można ograniczać rolą i projektami. [S07,S29,S30]
- OpenProject ma wbudowany MCP, ale wyłącznie Enterprise Professional/Premium/Corporate. [S05,S31,S32]
- Tasks.org ma desktop alpha na Kotlin/Compose Multiplatform i oficjalny lokalny MCP; maintainer potwierdza, że zdalny MCP Cloud pozostaje przyszłą pracą. [S13,S33,S34]
- Huly: README „This repository is frozen…" i „Hosted Huly has shut down". [S03,S35,S36]
- Focalboard jawnie nieutrzymywany; licencja AGPL/commercial dla źródeł, Apache-2.0 wyjątki, MIT dla binariów Mattermost. [S04,S37]
- PLANKA Community: fair-code/source-available; zakaz komercyjnego hostingu dla osób trzecich. [S15,S38,S39]
- AppFlowy-Cloud zarchiwizowany 2026-09-11; aktywny serwer jest zamkniętym forkiem komercyjnym. [S11,S40,S41]
- Cal.com: produkcyjny produkt closed-source; publiczne repo kieruje do MIT Cal.diy. Twenty: AGPL core + MIT SDK + commercial enterprise. [S17,S18,S42,S43]
- Linear: app actor, agent delegate odrębny od ludzkiego ownera, sesje, webhooki, thought do 10 sekund; read-only MCP endpoint. [S44,S45,S46]
- TickTick: oficjalne MCP i CLI `@ticktick/ticktick-cli`. [S47,S48,S49]
- Height: zakończenie działania zapowiedziane 2025-09-24. [S50]
- „Agent-native" to już osobna konkurencja: Paca (sprints/agents/MCP/ACP/CLI adapters), TASKS.md (agent queue, atomic git claims), Mission Control (JSON task store, daemon, human-decision queue). [S51,S52,S53]

## Unique findings of this stream

### Vikunja
- MCP token: obowiązkowe MCP → Access + wybrane uprawnienia operacji; presety Read only / Typed tools read + write (domyślny) / Full access; token pokazany raz, expiry, revocation. OAuth MCP nieobsługiwany (ChatGPT connector nie działa). Oficjalne instrukcje Claude Code i Codex. [S19]
- Cloud: Personal 4 EUR/mies. lub 40 EUR/rok; Family 10 EUR/mies. lub 99 EUR/rok; Organization 5 EUR/użytk./mies. lub 50 EUR/użytk./rok. Trial 14 dni. [S20]
- Filters code: `pkg/models/task_collection_filter.go` — parser fexpr, nested groups/operators/date math, maxFilterBytes 16 KiB / maxFilterDepth 100 / business-day budget 10000. [S99]

### Plane
- Core AGPL-3.0-only potwierdzone SPDX w `cycle.py`. [S55]
- MCP PAT mode: `Authorization: Bearer <PAT>` + `x-workspace-slug` (NIE REST-owe `x-api-key`). Lokalne `uvx plane-mcp-server stdio` z `PLANE_API_KEY`/`PLANE_WORKSPACE_SLUG`/`PLANE_BASE_URL`. Tool allowlist klienta nie zastępuje uprawnień serwera. [S23]
- Cycle model: `start_date/end_date/timezone/archived_at/progress_snapshot/version`; CycleIssue active-row partial unique constraints; CycleUserProperties per-user filters/display/rich_filters. [S55]

### Super Productivity
- Trzy API: Sync Server REST, Plugin API, Local REST API. Local REST off by default, `http://127.0.0.1:3876`, Bearer token w pliku 0600, `/health` bez auth. Local MCP `/mcp` ma ODRĘBNY hashed access key. MCP permissions off: read tasks, read notes (8KB), add inbox; `get_status` zawsze. Requests z Origin odrzucane. [S25]
- Sync Server MCP write-only: `create_task(title, notes?, dueDate?, dueTime?, repeat?)`. `CAPTURE_CONNECTOR_ENABLED`; OAuth albo `sp_cap_…` token (raz, 1 rok, revocable), 30 calls/min, 200 tasks/day/token. [S25]
- Op-log: `src/app/op-log/{capture,persistence,apply,sync,sync-providers}`, `packages/sync-core/sync-providers`, `docs/sync-and-op-log/README.md`. [S25,S26,S92]

### Linear
- OAuth scopes read, write, issues:create, comments:create, timeSchedule:write, admin. `actor=app`; `app:assignable` = DELEGATE (nie human assignee), `app:mentionable`. App nie może żądać admin. Access token 24h, rotating refresh 30 dni; client credentials 30 dni / 1000 tokens app+workspace. [S44,S45]
- MCP `/mcp/readonly`; agent session events/webhooki/permission change; thought acknowledgement w 10 s i promptContext. [S45,S46]

### Twenty
- OAuth scopes `api` (read/write wszystkich dozwolonych rolą), `profile`. API key ma przypisaną rolę. `/mcp?mode=meta` z `learn_tools`/`execute_tool`/`get_tool_catalog`. [S42,S77,S78]
- CLI npm `twenty`: app init / auth login / app publish; agent-skills dla Claude Code/Codex/Cursor/Pi. [S17]

### Cal.com
- MCP granular scopes m.in. CONTACT_READ/CONTACT_WRITE/EVENT_READ; team/org grants zależne od roli. Toolsets filter nie jest autoryzacją tokena. Cal.diy: TS/Next.js/React/tRPC/Prisma/Postgres >= 13. [S80,S18]

### Taiga
- REST: login `auth_token`, Bearer; refresh `/api/v1/auth/refresh`; application tokens `Authorization: Application`. Modyfikacje przyjmują `version` dla optimistic concurrency. [S62,S63]
- Oficjalne ogłoszenie 2025-10-15 (+Enthusiast): Gratis 0; Enthusiast 5 EUR/mies. lub 50/rok; Basic 20/200; Premium 60/600. Bez per-user charges. [S64]

### Leantime
- JSON-RPC 2 `/api/jsonrpc`, `x-api-key`. Klucze mają role/projekty, sekret raz, hashed at rest. [S29]
- Oficjalny `/mcp` Streamable HTTP: Cloud lub selfhost 3.10.3+ z marketplace MCP Server plugin. PAT Bearer lub `lt_` API key `x-api-key`. Stary `Leantime/leantime-mcp` bridge deprecated. Issue 3785: handshake Codex (200 vs 202). [S30]

### Kanboard
- JSON-RPC 2 `/jsonrpc.php`; Basic: `jsonrpc` + global API token (application) albo user + password/PAT; 2FA wymaga API key. [S67]

### WeKan
- REST/OpenAPI; `Authorization: Bearer` lub legacy `X-User-Id` + `X-Auth-Token`. Board membership/write role/admin sterują operacjami. [S68]

### Nextcloud Deck
- REST `/index.php/apps/deck/api/v1.0`, `OCS-APIRequest: true`. Per-board ACL PERMISSION_READ/EDIT/MANAGE/SHARE. ETag/If-None-Match i If-Modified-Since. [S71]

### Tasks.org
- Kotlin Multiplatform + Compose: Android, desktop JVM (Dmg/Msi/Deb), iOS targets. Desktop „alpha"; iOS w toku. Lokalny Room 3/SQLite. Oficjalny MCP w desktop alpha (maintainer, issue 4714, 2026-10-02); remote Cloud MCP po iOS. [S13,S33,S34]
- Cloud $2.99/mies. lub $29.99/rok; sponsor >= $3/mies.; features-only od $0.99/rok. [S74]

### Donetick
- REST + eAPI (limited access, long-lived tokens). Community MCP repo istnieje; oficjalny MCP U. HomeAssistant/NFC/webhooks oficjalne. SQLite default; `database.type` sqlite/postgres. donetick.com zwracał „Getting things ready". [S14,S75]

### PLANKA
- Node >= 24/Sails, PostgreSQL/Knex; React 18/Vite/Redux. Pro: EUR 7.90/użytk./mies. monthly lub 7.20 annual (self-host, min 1); hosted 9.40 monthly lub 8.50 annual, MIN 5 (47 EUR/mies. netto). B2B. [S15,S38,S39,S95,S96]

### Kan
- Hosted MCP `https://mcp.kan.bn`, 100 req/min/key, paid Team/Pro/Enterprise; Free-only 403. Lokalne MCP Free/selfhost, env `KAN_BASE_URL`/`KAN_API_TOKEN`. 46 tools / 7 resource types. Monorepo api/api-client/auth/db/shared/mcp. [S16,S27,S91]

### TickTick
- `developer.ticktick.com/docs` 404 ×2; REST/OAuth tasks:read/tasks:write w mirrors — primary contract UNVERIFIED w tym strumieniu. CLI npm `@ticktick/ticktick-cli`: auth token/status/logout; list/task/habit/focus/countdown. Premium US$49.99/rok. [S47,S48,S49,S84,S97]

### Things 3
- US App Store: Mac 49.99, iPhone & Watch 9.99, iPad 19.99 USD; Mac 15-day trial. URL scheme v2, JSON bulk, x-callback-url; `auth-token` dla update; 250 items/10 s. [S86–S90]

### Agent-native konkurencja (spoza zadanej 22)
- **Paca** (`Paca-AI/paca`): „AI-native … alternative to Jira…", ludzie/agenci równi w Scrum; `@paca-ai/paca-mcp`, `/api/v1/skills`, ACP bridge, `provider_cli` używający zalogowanych CLI, agent runner/OpenHands, Git integration. Apache-2.0; Go/Gin + React/TanStack Start + Node Socket.IO + PG/Valkey; ~2.0k stars. Wymaga P0 fit-gap — README opisuje niemal dokładnie agent workflows planowane dla Taskoid. [S51]
- **TASKS.md** (`tasksmd/tasks.md`): „Agent-native — LLMs parse Markdown directly"; CLI/skills/MCP `pick_task`, backend plain file lub git-ref CAS claims. MIT. Atomic claim to rzeczywista semantyka koordynacji; „collision-free" self-reported. [S52]
- **Mission Control** (`MeisnerDan/mission-control`): „built agent-first", Next.js 15/TS, JSON single source of truth, daemon uruchamiający CLI, decisions/inbox/acceptanceCriteria, escalation po 3 failures; AGPL-3.0 + commercial (historyczny HN wpis MIT nieaktualny). [S53]

## Recommendation (shorter stream)

Top 3: **Vikunja** (Todoist + selfhost + agent MCP; fit-gap live przed PRD), **Plane** (developer/Scrum/AI-agent system; Taskoid lżejsze, bez płatnego AI hostingu), **Super Productivity** (personal/local-first/cross-platform z bezpiecznym agent access; Taskoid daje pełne remote CRUD bez desktopa). Czwarty Kan. **Dodatkowy gate:** Paca — jeśli praktycznie działa, teza „nikt nie robi agent-native OSS task management" jest fałszywa.

Co Taskoid MUSI robić lepiej: server-enforced agent identities (token per-agent, workspace/project/action scopes, expiry/revocation/audit; read/create/update/complete odrębnie od destructive/admin); pełna parytetowość open/selfhost API i MCP (hosted sprzedaje utrzymanie, nie bezpieczeństwo); headless automation + first-party CLI z JSON i exit codes, dry-run, stable IDs; bezpieczny multiwriter contract (idempotency key, optimistic revision/ETag, atomowe claim/lease, webhook event ID + retries, actor attribution, audit/diff, bulk rollback); agent handoff UX (acceptanceCriteria/evidence/artifacts/run state/blockedOnHuman, explicite review → done); native Mac+iOS craft + offline sync z jednym TS domenowym core; jeden semantic filter AST; małe operacyjne minimum (PG jako jedyny mandatory service; queue/realtime początkowo na PG).

Licencja: nie forkować żadnego z 22. Czytać Kan (shared TS/board/MCP), Vikunja (filters/permissions), Plane (cycles), Super Productivity (sync), Linear (agent contract), Twenty (extension license/metadata). PLANKA nie nadaje się jako fundament otwartego SaaS. Wybór AGPL vs permissive to decyzja właściciela.

## Sources (S-numbered)

[S01] https://github.com/go-vikunja/vikunja
[S02] https://github.com/makeplane/plane
[S03] https://github.com/hcengineering/platform
[S04] https://github.com/mattermost-community/focalboard
[S05] https://github.com/opf/openproject
[S06] https://github.com/taigaio/taiga-back
[S07] https://github.com/Leantime/leantime
[S08] https://github.com/kanboard/kanboard
[S09] https://github.com/wekan/wekan
[S10] https://github.com/super-productivity/super-productivity
[S11] https://github.com/AppFlowy-IO/AppFlowy
[S12] https://github.com/nextcloud/deck
[S13] https://github.com/tasks/tasks
[S14] https://github.com/donetick/donetick
[S15] https://github.com/plankanban/planka
[S16] https://github.com/kanbn/kan
[S17] https://github.com/twentyhq/twenty
[S18] https://github.com/calcom/cal.diy
[S19] https://vikunja.io/help/mcp/
[S20] https://vikunja.io/pricing/
[S21] https://vikunja.io/docs/config-options/
[S22] https://developers.plane.so/api-reference/introduction
[S23] https://developers.plane.so/dev-tools/mcp-server
[S24] https://plane.so/pricing
[S25] https://raw.githubusercontent.com/super-productivity/super-productivity/master/docs/wiki/3.01-API.md
[S26] https://raw.githubusercontent.com/super-productivity/super-productivity/master/docs/wiki/2.08-Choose-Sync-Backend.md
[S27] https://docs.kan.bn/integrations/mcp-server
[S28] https://kan.bn/pricing
[S29] https://docs.leantime.io/api/usage (indexed; /api/ 403)
[S30] https://github.com/Leantime/leantime-mcp
[S31] https://www.openproject.org/docs/api/introduction/
[S32] https://www.openproject.org/docs/system-admin-guide/integrations/mcp-server/
[S33] https://raw.githubusercontent.com/tasks/tasks/main/composeApp/build.gradle.kts
[S34] https://github.com/tasks/tasks/issues/4714
[S35] https://raw.githubusercontent.com/hcengineering/platform/develop/README.md
[S36] https://huly.io/pricing
[S37] https://raw.githubusercontent.com/mattermost-community/focalboard/main/LICENSE.txt
[S38] https://raw.githubusercontent.com/plankanban/planka/master/LICENSE.md
[S39] https://planka.app/pricing
[S40] https://github.com/AppFlowy-IO/AppFlowy-Cloud
[S41] https://appflowy.com/pricing
[S42] https://raw.githubusercontent.com/twentyhq/twenty/main/LICENSE
[S43] https://cal.com/blog/cal-com-goes-closed-source-why (2026-04-14)
[S44] https://linear.app/developers/oauth-2-0-authentication
[S45] https://linear.app/developers/agents
[S46] https://linear.app/docs/mcp
[S47] https://ticktick.com
[S48] https://help.ticktick.com/articles/7438129581631995904 (indexed; fetch empty)
[S49] https://help.ticktick.com/articles/7465251130025443328 (indexed; fetch empty)
[S50] https://x.com/height_app/status/1903820182557999555 (indexed; direct 402)
[S51] https://github.com/Paca-AI/paca
[S52] https://github.com/tasksmd/tasks.md
[S53] https://github.com/MeisnerDan/mission-control
[S54] https://github.com/go-vikunja/vikunja/tree/main/desktop
[S55] https://raw.githubusercontent.com/makeplane/plane/preview/apps/api/plane/db/models/cycle.py
[S56] https://github.com/hcengineering/platform/tree/develop/desktop
[S57] https://github.com/hcengineering/huly.core
[S58] https://huly.io
[S59] https://www.openproject.org/pricing/
[S60] https://www.openproject.org/docs/installation-and-operations/system-requirements/
[S61] https://github.com/taigaio/taiga-front
[S62] https://docs.taiga.io/api.html
[S63] https://github.com/taigaio/taiga-docker
[S64] https://community.taiga.io/t/paid-plans-are-coming-back-to-taiga/8534
[S65] https://leantime.io/pricing/
[S66] https://kanboard.org
[S67] https://docs.kanboard.org/v1/api/authentication/
[S68] https://raw.githubusercontent.com/wekan/wekan/main/openapi/extra_paths.yml
[S69] https://wekan.fi
[S70] https://super-productivity.com/pricing/
[S71] https://deck.readthedocs.io/en/latest/API/
[S72] https://github.com/nextcloud/deck/blob/main/package.json
[S73] https://tasks.org/docs/sync
[S74] https://tasks.org/subscribe
[S75] https://docs.donetick.com/getting-started/configration/
[S76] https://twenty.com/pricing
[S77] https://docs.twenty.com/user-guide/ai/capabilities/mcp
[S78] https://docs.twenty.com/developers/extend/oauth (indexed)
[S79] https://cal.com/pricing
[S80] https://cal.com/docs/mcp-server
[S81] https://cal.com/blog/cal-diy-open-source-to-closed-source
[S82] https://linear.app/pricing
[S83] https://linear.app/download
[S84] https://ticktick.com/about/upgrade
[S85] https://ticktick.com/download
[S86] https://culturedcode.com/things/
[S87] https://culturedcode.com/things/support/articles/2803573/
[S88] https://apps.apple.com/us/app/things-3/id904280696
[S89] https://apps.apple.com/us/app/things-3/id904237743
[S90] https://apps.apple.com/us/app/things-3-for-ipad/id904244226
[S91] https://github.com/kanbn/kan/tree/main/packages
[S92] https://github.com/super-productivity/super-productivity/tree/master/src/app
[S93] https://github.com/AppFlowy-IO/AppFlowy-Collab
[S94] GitHub releases API endpoints (see main file 97–114)
[S95] https://raw.githubusercontent.com/plankanban/planka/master/server/package.json
[S96] https://raw.githubusercontent.com/plankanban/planka/master/client/package.json
[S97] https://developer.ticktick.com/docs (404)
[S98] https://plane.so/
[S99] https://raw.githubusercontent.com/go-vikunja/vikunja/main/pkg/models/task_collection_filter.go
Additional license files read: https://raw.githubusercontent.com/kanbn/kan/main/LICENSE ; https://raw.githubusercontent.com/donetick/donetick/develop/LICENSE.md ; https://raw.githubusercontent.com/tasks/tasks/main/LICENSE ; https://raw.githubusercontent.com/Leantime/leantime/master/LICENSE ; https://raw.githubusercontent.com/AppFlowy-IO/AppFlowy/main/LICENSE ; https://raw.githubusercontent.com/opf/openproject/dev/LICENSE
