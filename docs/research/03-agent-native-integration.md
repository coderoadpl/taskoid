<!-- Delivered inline in the structured result of research unit 03 (gpt-6-astra); the unit could not write files. Written to file by the orchestrator. Status: partial. -->
# Agent-native integration design: how Claude Code, T3 Code and Codex consume tools, and API/MCP/CLI patterns that work for agents

## Key findings (as returned by the unit)

# Agent-native integration design: how Claude Code, T3 Code and Codex consume tools, and API/MCP/CLI patterns that work for agents

## Summary

Stan źródeł: pobrane 2026-11-09. Numery w nawiasach odsyłają do sekcji Sources. Rekomendacje Taskoid są projektem, nie opisem istniejącego produktu.

- Wspólną integracją powinien być mały serwer MCP, publiczne API oraz CLI korzystające z tych samych przypadków użycia; pluginy i hooki są adapterami, nie osobnymi implementacjami logiki. Dobrym punktem odniesienia jest agentproofarch. [1,11,56]
- Aktualna strona latest MCP wskazuje rewizję **2026-07-28**. Usunięto sesje protokołu, GET stream oraz wznowienie SSE przez Last-Event-ID; nie wolno projektować aktualnego MCP wyłącznie według poradników z 2025 r. [24,25]
- OAuth: PKCE, discovery i audience binding są podstawą; CIMD jest zalecane, a Dynamic Client Registration zdeprecjonowane i pozostawione dla kompatybilności. [26,27]
- Claude Code udostępnia MCP, skills, plugins, hooks, subagents, pliki instrukcji, CLI headless i Agent SDK. Hooki dostarczają session_id, cwd i transcript_path. [1–10]
- **Codex ma obecnie hooki**, m.in. SessionStart, UserPromptSubmit, PreToolUse, PostToolUse i Stop. Teza „Codex ma tylko notify” jest nieaktualna. [14]
- Sandbox poleceń Codexa nie jest ogólną granicą bezpieczeństwa MCP. Ograniczenia projektu i operacji trzeba egzekwować po stronie Taskoid. [15,45]
- T3 Code uruchamia Claude przez Agent SDK, a Codexa przez app-server. Identyfikator wątku T3, natywny identyfikator dostawcy i identyfikator sesji nie są jednym polem. [19,20]
- T3 ma MCP dla zewnętrznych agentów i linki https://app.t3.codes/threads/<environmentId>/<threadId>; link nie nadaje dostępu do środowiska. [21–23]
- Stop oznacza koniec odpowiedzi, nie ukończenie zadania. Hooki powinny zapisywać aktywność i dowody, a zakończenie zadania wymagać jawnej operacji domenowej. [2,14]
- Idempotency key chroni przed duplikatami, a version/If-Match przed utratą zmian; to różne mechanizmy. GitHubowe ETag do GET nie są dowodem obsługi If-Match dla mutacji. [46,49]
- Tool annotations są wskazówkami, nie autoryzacją. Aktualizacja istniejącego zadania powinna konserwatywnie mieć destructiveHint=true, nawet jeśli nie jest kasowaniem. [29]
- Hosted MCP musi przeżyć utratę połączenia po zatwierdzeniu zapisu, rotację refresh tokenów, równoległe sesje i restart hosta. Istnieją potwierdzone błędy klientów dotyczące rotacji tokenów; sam Connection closed nie wskazuje przyczyny. [43,44]
- Konkurenci oferują zawężanie narzędzi i kontekstu: Linear readonly, GitHub toolsets/read-only, Sentry organization/project scope. Taskoid powinno dodatkowo egzekwować scope projektu w tokenie. [33,34,37,38]
- llms.txt jest propozycją dokumentacyjną, nie standardem autoryzacji. OpenAPI i JSON Schema powinny być maszynowym kontraktem; skill jedynie krótką instrukcją jego użycia. [58,59]

## Findings

### 1. Claude Code — MCP

Claude Code dokumentuje stdio dla lokalnych procesów oraz HTTP/Streamable HTTP dla serwerów zdalnych. SSE jest deprecated; istnieją też ws oraz sdk, ale nie są potrzebne dla bazowej integracji Taskoid. Przykładowa rejestracja: `claude mcp add --transport http taskoid https://<taskoid-host>/mcp`; lokalnie `claude mcp add --transport stdio taskoid -- taskoid mcp serve`. To przykłady projektu Taskoid, nie polecenia wykonane w researchu. [1]

Zakresy konfiguracji nie są zakresami uprawnień OAuth:

| Scope Claude | Przechowywanie | Zasięg |
|---|---|---|
| local, domyślny | ~/.claude.json, projects[<path>].mcpServers | prywatny, bieżący projekt |
| project | .mcp.json w katalogu projektu | współdzielony przez repo |
| user | ~/.claude.json | wszystkie projekty użytkownika |

Minimalne project config: `{"mcpServers":{"taskoid":{"type":"http","url":"https://<taskoid-host>/mcp"}}}`. Konfiguracja obsługuje `${VAR}` i `${VAR:-default}`. Sekretów nie wpisywać do wersjonowanej .mcp.json. Local ma pierwszeństwo przed project, project przed user; wpisy nie są scalane pole po polu. [1]

OAuth jest obsługiwane dla HTTP, przez `/mcp` lub `claude mcp login <name>`; istnieje `--no-browser`. Dokumentowane pola obejmują `oauth.clientId`, `callbackPort`, `authServerMetadataUrl`, `scopes`. Claude wspiera pre-registration, CIMD i kompatybilność DCR. Headless nie przeprowadza interaktywnego logowania: trzeba wcześniej autoryzować klienta albo użyć odpowiedniego tokenu. `headersHelper` może odświeżać nagłówki; jawny Authorization może wyłączyć fallback OAuth. [1]

Narzędzia mają w hoście nazwy `mcp__<server>__<tool>`. Dynamic discovery/ToolSearch zmniejsza potrzebę ładowania wszystkich schematów na początku; nie uzasadnia jednak katalogu kilkuset zduplikowanych narzędzi. Claude ostrzega przy wyniku >10 000 tokenów, domyślnie limituje wynik do 25 000 tokenów. Taskoid powinno zwracać znacznie mniejsze wyniki z paginacją i fields. [1]

### 1. Claude Code — skills, plugins, instrukcje, subagenci, headless i SDK

**Skills:** `.claude/skills/<name>/SKILL.md`, `~/.claude/skills/<name>/SKILL.md`, katalog skills pluginu oraz dodatkowe katalogi. Na starcie ładuje się opis, pełna treść dopiero przy wywołaniu. `disable-model-invocation: true` usuwa automatyczne wywołanie i opis z kontekstu; `user-invocable: false` ukrywa komendę użytkownika, nie automatyczne użycie. [3]

Aktualnie opisane pola frontmatter: `name`, `description`, `when_to_use`, `argument-hint`, `arguments`, `disable-model-invocation`, `user-invocable`, `allowed-tools`, `disallowed-tools`, `model`, `effort`, `context`, `agent`, `background`, `hooks`, `paths`, `shell`, `metadata`, `license`, `compatibility`. `context: fork` uruchamia skill w subagencie. `${CLAUDE_SESSION_ID}` może wiązać wywołanie z sesją. Dla wspólnego skillu Claude/Codex ograniczyć się do przenośnego name/description i zwykłej treści; rozszerzenia harnessów rozdzielić. [3,13]

**Plugin:** opcjonalny manifest `.claude-plugin/plugin.json`; jeśli istnieje, `name` jest jedynym wymaganym kluczem. Ważne pola: `version`, `description`, `author`, `skills`, `agents`, `hooks`, `mcpServers`, `userConfig`. Standardowe komponenty są w korzeniu pluginu: `skills/`, `agents/`, `hooks/hooks.json`, `.mcp.json`, nie wewnątrz .claude-plugin. Skill jest namespaced jako `/taskoid:<skill>`. Pluginowy CLAUDE.md nie ładuje się automatycznie. Marketplace ma `.claude-plugin/marketplace.json` z wymaganymi `name`, `owner`, `plugins`; wpis pluginu wymaga `name` i `source`. [4,5]

**Instrukcje:** `~/.claude/CLAUDE.md`, projektowe CLAUDE.md lub .claude/CLAUDE.md, CLAUDE.local.md, .claude/rules. Pliki przodków są ładowane przy starcie, potomków przy dostępie do plików w danym katalogu; treści są addytywne. Import `@path` jest względny wobec importującego pliku. Instrukcje nie są mechanizmem egzekwowania uprawnień. [7]

**Subagenci:** pliki `.claude/agents/`, `~/.claude/agents/` lub plugin `agents/`; name i description wymagane. Frontmatter obejmuje m.in. tools, disallowedTools, model, permissionMode, maxTurns, skills, mcpServers, hooks, memory, background, effort, isolation. Agent ID i agent_type należy przechowywać oddzielnie od sesji rodzica. Pluginowe subagenty ignorują m.in. hooks/mcpServers/permissionMode, więc nie opierać na nich zabezpieczeń. [6]

**Headless:** `claude -p`, `--output-format json|stream-json`, `--json-schema`, `--resume <session_id>`. JSON zawiera `session_id`; stream `system/init` zawiera stan MCP i pluginów. `parent_tool_use_id` wiąże wyniki subagentów. `--bare` wyłącza automatyczne hooks/skills/plugins/MCP/CLAUDE.md i nie jest odpowiedni dla integracji polegającej na hookach. [8]

**Agent SDK:** TypeScript `@anthropic-ai/claude-agent-sdk`, `query()`, options takie jak cwd, hooks, mcpServers, resume/sessionId, settingSources. W aktualnej dokumentacji pominięte settingSources jest równoważne `["user","project","local"]`; `[]` wyłącza te warstwy, ale nie wszystkie globalne źródła. To istotna zmiana względem starszych poradników. SDK uruchamia binarium Claude Code, nie jest bezpośrednim Client SDK. Dokumentacja zabrania oferowania loginu/limitów claude.ai w produktach stron trzecich bez wcześniejszej zgody Anthropic: Taskoid MVP powinno dostarczać narzędzia dla istniejących harnessów, a nie sprzedawać własne wykonywanie Claude na subskrypcji użytkownika. [9,10]

### 1. Claude Code — hooki i identyfikacja

Aktualna lista zdarzeń w pobranej dokumentacji: `SessionStart`, `Setup`, `UserPromptSubmit`, `UserPromptExpansion`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `PostToolBatch`, `Notification`, `MessageDisplay`, `SubagentStart`, `SubagentStop`, `TaskCreated`, `TaskCompleted`, `Stop`, `StopFailure`, `TeammateIdle`, `InstructionsLoaded`, `ConfigChange`, `CwdChanged`, `DirectoryAdded`, `FileChanged`, `WorktreeCreate`, `WorktreeRemove`, `PreCompact`, `PostCompact`, `PreModelSwitch`, `PostModelSwitch`, `Elicitation`, `ElicitationResult`, `SessionEnd`. Jest to stan dokumentacji na datę dostępu, nie gwarancja dla starszej instalacji. [2]

Command hook otrzymuje JSON na stdin. Wspólne pola to `session_id`, `cwd`, `transcript_path`, `hook_event_name`; zależnie od zdarzenia `prompt_id`, `permission_mode`, `agent_id`, `agent_type`. `prompt_id` może być nieobecne przed pierwszym promptem. Tool events dodają `tool_name`, `tool_input`, `tool_use_id`. SessionStart dostarcza `source` = startup/resume/clear/compact/fork i czasem model. Nie używać katalogu startowego jako substytutu bieżącego cwd. [2]

Wyjście musi być czystym JSON-em, jeśli jest JSON-em; diagnostyka na stderr. Przykład kontekstu: `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":"Aktywne zadanie: TKD-42; wersja: 7; projekt: p_123."}}`. SessionStart/UserPromptSubmit mogą też wstrzykiwać tekst przez stdout. PreToolUse blokuje przez `hookSpecificOutput.permissionDecision="deny"` z permissionDecisionReason lub exit 2; samo exit 1 nie jest niezawodną blokadą. `updatedInput` pozwala zmienić argumenty, ale Taskoid nie powinno transparentnie przepisywać celu operacji. PostToolUse nie cofnie wykonanej mutacji. [2]

Stop ma `stop_hook_active`, `last_assistant_message`, a na wspieranych wersjach background_tasks/session_crons. `stop_hook_active=true` oznacza kontynuowanie wywołane wcześniejszym hookiem Stop. `decision:block` albo dodatkowy kontekst w Stop mogą uruchomić kolejną turę — tracker powinien zwracać puste wyjście i exit 0. Transcript zapisuje się asynchronicznie; może nie zawierać ostatniej odpowiedzi. Stop nie odpala przy przerwaniu przez użytkownika; przy błędzie API używany jest StopFailure. SessionEnd ma domyślnie budżet 1,5 s i nie może blokować zamknięcia. [2]

Ważne rozróżnienie: TaskCreated/TaskCompleted dotyczą zadań harnessu, nie automatycznie zadań Taskoid. Nie synchronizować wszystkich wewnętrznych checklist do użytkowego backlogu bez jawnego mapowania. [2; rekomendacja]

### 2. Codex — konfiguracja, skills i granice bezpieczeństwa

Oficjalne adresy developers.openai.com/codex przekierowały podczas tego researchu do learn.chatgpt.com/docs; źródła poniżej używają rzeczywiście pobranych stron.

**AGENTS.md:** globalnie CODEX_HOME, domyślnie ~/.codex: AGENTS.override.md przed AGENTS.md. Projektowo od root do cwd: w każdym katalogu AGENTS.override.md, następnie AGENTS.md, następnie project_doc_fallback_filenames; najwyżej jeden plik na katalog. Domyślny łączny limit project_doc_max_bytes = 32 KiB. To instrukcje, nie kontrola dostępu. [12]

**Skills:** SKILL.md wymaga name i description. Katalogi repo `.agents/skills` od cwd do repo root, użytkownik `~/.agents/skills`, admin `/etc/codex/skills`. Najpierw metadane, potem pełna treść. Wywołanie `$skill-name` lub `/skills`; konfiguracja `agents/openai.yaml` może ustawić `policy.allow_implicit_invocation: false`. [13]

**MCP TOML — proponowany przykład Taskoid:**
```toml
[mcp_servers.taskoid]
url = "https://<taskoid-host>/mcp"
bearer_token_env_var = "TASKOID_TOKEN"
startup_timeout_sec = 10
tool_timeout_sec = 60
enabled_tools = ["get_context", "find_tasks", "get_tasks", "create_tasks", "update_tasks", "complete_tasks", "add_comments", "link_session", "append_session_event"]
```
Alternatywa stdio: `command = "taskoid"`, `args = ["mcp","serve"]`, `env_vars = ["TASKOID_TOKEN","TASKOID_BASE_URL"]`. Obsługiwane są również env, cwd, http_headers, env_http_headers, oauth, scopes, disabled_tools, required. `disabled_tools` stosuje się po enabled_tools. OAuth: `codex mcp login taskoid`. Powyższe bearer_token_env_var służy trybowi tokenowemu; nie trzeba go ustawiać dla OAuth. [11]

Domyślne timeouty dokumentacji: start 10 s, tool 60 s. `default_tools_approval_mode` dopuszcza auto/prompt/writes/approve; polityka narzędzi MCP jest odrębna od sandboxu poleceń. [11]

**Sandbox:** read-only, workspace-write, danger-full-access. Lokalna praca w zaufanym repo zwykle workspace-write + on-request; noninteractive exec dokumentuje read-only jako default. Sieć poleceń jest domyślnie wyłączona; `[sandbox_workspace_write] network_access=true` ją włącza. Polityki on-request/never i granular; untrusted jako selectable approval_policy jest wycofane, podobnie --full-auto. Nie kopiować starych przykładów konfiguracji. [15,17]

**Czy stdio MCP jest w sandboxie?** Nie należy tego zakładać. Contributor w repo Codexa stwierdził, że MCP działa poza exec sandbox; raport dotyczył stdio JetBrains. Aktualna dokumentacja dodatkowo wyłącza MCP connections z zakresu command network proxy. To wystarczający dowód, by nie traktować read-only sandbox jako zabezpieczenia Taskoid. Nie wykonano jednak testu procesu stdio na aktualnym binarium: szczegóły OS/process isolation pozostają testem integracyjnym. Serwer Taskoid musi sam ograniczać workspace, project, scopes i operacje. [15,45]

### 2. Codex — hooki, app-server i session/thread IDs

Codex dokumentuje zdarzenia: SessionStart, SubagentStart, SessionEnd, UserPromptSubmit, PreToolUse, PermissionRequest, PostToolUse, PreCompact, PostCompact, SubagentStop, Stop, Interrupt, PreModelRequest, PostModelRequest. Hooki są odkrywane w ~/.codex/hooks.json, ~/.codex/config.toml, projektowej .codex oraz plugin hooks/hooks.json. Projekt musi być zaufany; hooki niemenedżowane wymagają review/trust przez `/hooks`, a zmiana hash unieważnia zaufanie. Typy wykonawcze: command i mcp_tool; prompt/agent są parsowane, ale pomijane. [14]

Wspólne wejście: `session_id`, `transcript_path` string|null, `cwd`, `hook_event_name`, `model`; zdarzenia tur mają `turn_id`, narzędzia `tool_use_id`, tool_name, tool_input; subagenci agent_id/agent_type. Subagent hooks używają session_id rodzica. Format pliku rollout nie jest stabilnym interfejsem. Stop/SubagentStop mają stop_hook_active i last_assistant_message. [14]

SessionStart/UserPromptSubmit/SubagentStart mogą dostarczyć additionalContext; Pre/PostToolUse używają hookSpecificOutput. PreToolUse obsługuje deny; nie przenosić 1:1 wartości ask/defer z Claude, bo semantyka i obsługiwane wyjścia się różnią. Hooki async nie mogą blokować ani autoryzować; są anulowane przy końcu sesji. SessionEnd/Interrupt mają domyślnie 1 s, maksimum 3 s. Hosted tools takie jak WebSearch nie emitują tool hooks; dokumentacja wprost nie uznaje hooków za kompletną granicę egzekwowania. Cloud orchestration ma węższą obsługę — globalne MCP hooks, bez lokalnych command/plugin hooks. [14]

**App-server:** JSON-RPC-like protokół bez pola jsonrpc: initialize → initialized, thread/start, thread/resume, thread/fork, thread/read, turn/start; zdarzenia thread/started, turn/started, turn/completed, item/completed i thread/status/changed. Thread ma `id`, `sessionId`, `modelProvider`, `createdAt`, `name`; fork `forkedFromId`. Root thread: id=sessionId; fork zachowuje sessionId roota, lecz ma nowe id. Dlatego kluczowanie wyłącznie po session_id sklejałoby różne forki. [16]

**CLI:** `codex exec --json` emituje JSONL; thread.started zawiera thread_id; następnie turn.started/completed/failed i item events. `codex exec resume <SESSION_ID>` dokumentuje wznowienie, ale pobrana strona nie formalizuje relacji nazwy SESSION_ID do thread_id dla wszystkich przypadków forków. Wrapper powinien zachować identyfikatory jako opaque, a wznowienie przetestować. [17]

### 3. T3 Code — co integrować, a czego nie zakładać

T3 Code jest open-source kontrolerem istniejących harnessów, z klientem web, desktop i mobile; procesy dostawców, pliki projektu i terminale należą do serwera środowiska, nie urządzenia wyświetlającego UI. Nie jest zamiennikiem protokołu Claude/Codex. [18–20]

**Potwierdzenie z kodu, nie tylko README:** ClaudeAdapterV2 importuje query/forkSession/getSessionMessages z `@anthropic-ai/claude-agent-sdk`, ustawia `sessionId` przy nowej sesji albo `resume` przy wznowieniu. CodexAdapterV2 korzysta z `effect-codex-app-server/client`, uruchamia proces Codexa i wykonuje initialize/initialized oraz thread RPC. Oba przechowują `nativeThreadRef.nativeId` oddzielnie od providerThread i T3 thread. [19,20]

T3 wstrzykuje własny MCP do agentów. Claude adapter używa `setMcpServers`, żeby nie umieszczać credentiali w argv i odziedziczonym środowisku; Codex ustawia thread-specific mcp_servers.t3-code. Nie należy nadpisywać tych wpisów podczas instalowania Taskoid. [19,20]

**Zewnętrzny MCP T3:** endpoint adres-środowiska + `/mcp`, OAuth, poziomy Read only i wyższe uprawnienia do start/message/stop thread. Dokumentacja opisuje CLI `t3 thread start/send/show/list`, JSON z thread id i --wait. Taskoid potrzebuje najwyżej read-only adaptera do metadanych/linków; orkiestracja agentów to osobny zakres produktu. [21]

**Link:** merged PR #26290, commit 251369d, wprowadza `https://app.t3.codes/threads/<environmentId>/<threadId>`; natywny schemat `t3code://threads/<environmentId>/<threadId>`. Aktualny source `packages/shared/src/threadLinks.ts` rozróżnia publiczny hosted link i wewnętrzne `t3-thread://v1/<threadId>` / `t3-thread://v2/<environmentId>/<threadId>`. W zewnętrznym task managerze przechowywać publiczny URL oraz oba opaque IDs, nie wewnętrzny t3-thread URI. Kod percent-encoduje segmenty. [22,23]

Link nie jest publicznym udostępnieniem transkryptu. Dostęp wymaga właściwego środowiska i autoryzacji. Wersje native release mogą odstawać od main/nightly; feature detection lub test otwarcia linku na wspieranej wersji jest konieczny. Odrzucić zgadywanie `t3code://thread/...` z niezatwierdzonych propozycji oraz identyfikowanie wątku tylko po tytule. [21–23]

### 4. MCP — aktualny transport i autoryzacja

**Wersja:** latest wskazuje **2026-07-28**. Aktualny model jest stateless/per-request: wersja, clientInfo i clientCapabilities są w `_meta` każdego żądania. Standardowe bindingi to stdio i Streamable HTTP. Serwery nie wysyłają już niezależnych JSON-RPC requests; interakcje zwrotne są realizowane przez multi round-trip requests, MRTR. [24,25]

**HTTP 2026-07-28:** jeden endpoint POST; Accept zawiera application/json i text/event-stream. Odpowiedź to JSON albo SSE ograniczone do żądania. Wymagane nagłówki `MCP-Protocol-Version`, `Mcp-Method`, dla odpowiednich metod `Mcp-Name`; ich zgodność z body jest sprawdzana. `HeaderMismatch` ma kod -32020. Długie powiadomienia idą przez POST `subscriptions/listen`, nie osobny GET stream. Zalecane X-Accel-Buffering:no i SSE keepalive comments. Last-Event-ID nie daje resumability. Zamknięcie streamu oznacza cancellation, lecz nie gwarantuje cofnięcia już zatwierdzonej operacji biznesowej. Origin musi być walidowany, lokalny serwer powinien bind do loopback. [25]

**Legacy 2025-03-26…2025-11-25:** initialize handshake, opcjonalny Mcp-Session-Id, GET SSE, DELETE zamykający sesję oraz Last-Event-ID. Tych zasad nie wolno mieszać z nową rewizją. Taskoid powinno korzystać z oficjalnego SDK/warstwy kompatybilności i testować modern + 2025-11-25, a nie ręcznie kleić obie semantyki. Nie używać transport session id jako trwałego klucza task/session link. [25]

**OAuth:** resource server MCP, oddzielny authorization server; OAuth 2.1, RFC9728 Protected Resource Metadata i RFC8414/OIDC discovery. CIMD SHOULD, DCR MAY i deprecated; możliwa pre-registration. PKCE obowiązkowe, S256 gdy technicznie możliwe; brak code_challenge_methods_supported w metadata ma zatrzymać flow. `resource` wymagane w authorization i token requests; server weryfikuje audience. Bearer w Authorization każdego requestu, nigdy w query. 401 dla nieważnego/wygasłego tokenu; 403 dla niewystarczających scopes. WWW-Authenticate może zawierać resource_metadata, scope i insufficient_scope. [26,27]

Dla publicznych klientów refresh token rotation jest wymagana; klient nie może zakładać, że dostanie refresh token. Step-up scopes z ograniczoną liczbą prób, zachowanie wcześniej udzielonych scopes. Zakaz token passthrough do innych usług. Stdio powinno pobierać credentiale z env/bezpiecznego lokalnego magazynu, nie implementować HTTP OAuth transport spec. [26,27]

### 4. MCP — kontrakty narzędzi, resources, prompts, elicitation

`inputSchema` narzędzia ma korzeń type:object. `outputSchema` opisuje `structuredContent`; serwer MUST zwracać zgodny wynik, klient SHOULD walidować. Aktualna rewizja dopuszcza dowolną wartość JSON w structuredContent, ale Taskoid powinno dla kompatybilności zwracać obiekt. Warto dołączyć serialized JSON jako TextContent dla starszych klientów. Wynik 2026-07-28 zawiera `resultType:complete`; problemy domenowe są tool result z `isError:true`, a nie zawsze JSON-RPC error. [28,29]

ToolAnnotations: `readOnlyHint` default false; `destructiveHint` default true, false oznacza wyłącznie additive updates; `idempotentHint` default false, true oznacza brak dodatkowego skutku przy powtórzeniu tych samych argumentów; `openWorldHint` default true. Destructive/idempotent mają znaczenie przy readOnly=false. To wyłącznie hints; scope i politykę operacji egzekwuje backend. [29]

`tools/list` jest paginowane, katalog powinien mieć stabilny porządek; może zależeć od credentiali, nie od przypadkowego stanu połączenia. Aktualna rewizja dokumentuje także ttlMs/cacheScope — katalog zależny od uprawnień musi mieć prywatny cache. Nie implementować browse → odblokowanie innych tools jako ukrytego stanu połączenia. [28,29]

**Resources:** application-driven; resources/list, resources/templates/list, resources/read, URI, mimeType, text albo blob. Taskoid może dodać `taskoid://tasks/{id}` i `taskoid://projects/{id}/agent-context`; aktualizacje przez subscriptions/listen + notifications/resources/updated. Nie zakładać, że każdy harness automatycznie włączy resource do kontekstu — zachować get_tasks tool. [30]

**Prompts:** user-controlled, prompts/list i prompts/get z arguments; możliwe opcjonalne triage/plan-day/review-task. Nie są gwarantowaną automatyzacją ani permission boundary. [31]

**Elicitation:** form dla niesekretnych płaskich danych, URL dla sekretów lub autoryzacji usług trzecich. Capabilities `elicitation.form`/`elicitation.url`; obecnie inputRequests w InputRequiredResult i inputResponses przy ponowieniu. Form nie może prosić o tokeny/hasła. URL accept potwierdza zgodę na interakcję, nie jej zakończenie. Elicitation nie zastępuje OAuth klient→MCP i nie nadaje agentowi zgody na nowe działanie. Dla headless Taskoid musi zwracać obsługiwalny błąd auth_required/confirmation_required zamiast wisieć na formularzu. [32]

### 4. Porównanie oficjalnych serwerów MCP

| Produkt | Endpoint / auth | Nazewnictwo i zawężanie | Liczba tools |
|---|---|---|---|
| Linear | https://mcp.linear.app/mcp; OAuth 2.1, także API key/OAuth bearer | /mcp/readonly, read OAuth scope; issues/projects/comments | UNVERIFIED: pobrana strona nie podaje katalogu ani liczby |
| GitHub | https://api.githubcopilot.com/mcp/; OAuth lub PAT; lokalny stdio | get_me, issue_read, issue_write, search_issues, pull_request_read; --toolsets, --tools, --read-only; 5 default toolsets, nie 5 tools | UNVERIFIED: katalog zmienny, README ucięte |
| Notion | https://mcp.notion.com/mcp; OAuth; obecnie MCP bearer tokens na Business/Enterprise | notion-search, notion-fetch, notion-get-self, notion-get-tool-access; uprawnienia użytkownika | UNVERIFIED: indeks ma kategorie, nie pełny runtime katalog |
| Sentry | https://mcp.sentry.dev/mcp; OAuth; repo opisuje także Sentry-Bearer dla własnego tokenu | /mcp/{org}/{project}, ukrywanie zbędnych discovery tools, skills narrowing; search_errors/search_traces/search_logs/search_issues | UNVERIFIED: zależy od scope, skills i konfiguracji LLM |
| Atlassian | https://mcp.atlassian.com/v2/mcp; OAuth 2.1, opcjonalny API token | default discovery/execute, ?tools=all daje flat paginated list | UNVERIFIED: dokument nie podaje total |
| Todoist / Doist | https://ai.todoist.net/mcp; OAuth; lokalny pakiet z API key | find-tasks, add-tasks, complete-tasks, update-projects, search/fetch; workflow-first i batch | UNVERIFIED: directory listing nie jest runtime tools/list |

Źródła: Linear [33], GitHub [34], Notion [35,36,60], Sentry [37,38], Atlassian [39], Todoist [40–42].

Ważne aktualizacje: nie powielać dawnych twierdzeń „Notion wyłącznie OAuth/headless niemożliwy” ani „Atlassian tylko /v1/sse”. Obecne strony opisują tokeny Notion i Atlassian v2. Jednocześnie Linear docs nadal zawierają stary experimental_use_rmcp_client dla Codexa — konfigurację harnessu brać z jego własnej aktualnej dokumentacji. [11,33,35,39]

Todoist opisuje narzędzia jako operacje użytkownika, nie lustrzane endpointy REST; plural names sygnalizują batch. Rich responses mają dane i metadane; search/fetch mogą mieć osobny format pod określone integracje OpenAI. Nie należy uznawać historycznego wymogu search/fetch za wymaganie całego MCP. [40,41]

Nie wykonywałem autoryzowanych tools/list wobec usług: wymagałoby to credentiali i wychodziło poza publiczny research. Nie podaję marketingowych, niezweryfikowanych tool counts.

### 4. Awarie hosted MCP — dowody i konsekwencje

**Potwierdzone:** w anthropics/claude-code #28256 przedstawiciel Anthropic opisuje poprawki v2.1.136: jeden cross-process lock i fresh read przed zapisem credentiali zapobiegają nadpisywaniu refresh tokenów przez równoległe sesje; odpowiedź refresh bez refresh_token nie zeruje już starego tokenu. Re-auth claude.ai connectors to inny code path. DCR client expiry zostało wskazane jako możliwa przyczyna dalszych objawów, nie udowodniona diagnoza konkretnego serwera. [43]

**Tylko raport użytkownika:** Notion #101 opisuje `MCP error -32000: Connection closed`, czasem po kilku minutach, w Claude Desktop/web; brak potwierdzonej przyczyny, issue zamknięte bez wskazanej poprawki. Nie ma podstaw, by twierdzić, że każdy CONNECTION_CLOSED oznacza token expiry albo że był to błąd wyłącznie Notion. [44]

**Wymagania dla Taskoid, wyprowadzone z tych dowodów i specyfikacji:**
- rozdzielić transport disconnect, 401 expired/revoked, 403 scope, unsupported protocol, timeout i rate_limited;
- atomowa rotacja tokenów, bezpieczny magazyn, single-flight refresh, obsługa refresh odpowiedzi bez nowego refresh_token;
- stabilne client registration metadata i jawna polityka ich ważności; nie wymuszać browser re-auth przez przypadkową krótką retencję DCR;
- brak sticky-session dependence dla modern MCP; dla legacy współdzielona obsługa sesji albo zgodna implementacja stateless;
- krótkie synchroniczne CRUD, streaming tylko gdy potrzebny; proxy buffering off, keepalive, kontrolowane timeouty;
- po utracie odpowiedzi ponawiać mutację z tym samym command/idempotency key; nie tworzyć nowego zadania „na wszelki wypadek”;
- testy: commit→disconnect, restart serwera, expiry w trakcie pracy, równoległy refresh dwóch klientów, revoked scope, fork/resume, nieobsługiwana elicitation, ponowiony webhook/hook. [25–29,43,44]

### 5. API — co faktycznie pokazują Stripe, GitHub, Linear i RFC 9457

**Stripe idempotency:** API v1 zapisuje status/body po rozpoczęciu wykonania, włącznie z 500; ten sam klucz odtwarza rezultat, inne parametry pod tym samym kluczem powodują błąd. Klucz do 255 znaków; można usuwać po co najmniej 24 h, więc ponowne użycie po usunięciu uruchomi nową operację. Błędy walidacji i konflikt z requestem in-flight nie zapisują wyniku przed startem wykonania. API v2 ma inną semantykę retry częściowo wykonanej pracy — nie opisywać obu jako identycznych. [46]

**Paginacja:** Stripe v1 limit 1–100, default 10, starting_after/ending_before wzajemnie wykluczające, data i has_more. Linear Relay: first/after albo last/before, edges/node/cursor, pageInfo.hasNextPage/endCursor; default 50. Zapytania GraphQL wybierają konkretne pola. [47,50]

**Selekcja pól:** Stripe expand[] rozszerza relacje i wybrane niewłączane domyślnie dane; max depth 4, koszt deep expansions. To nie jest to samo co sparse field selection. Dla Taskoid rekomenduję osobne fields i ograniczone include, nie arbitralne głębokie rozwijanie grafu. [48; rekomendacja]

**GitHub:** ETag + If-None-Match dla GET daje 304, a przy poprawnej autoryzacji nie obciąża primary rate limit. Dokument wprost nie gwarantuje conditional unsafe methods bez potwierdzenia konkretnego endpointu. Preferowane webhooks, respektowanie Retry-After, backoff; bulk mutacje serializować, zalecana co najmniej 1 s przerwy pomiędzy żądaniami. To dowód ograniczeń wielu pojedynczych zapisów, nie dowód ogólnego atomic bulk endpoint. [49]

**RFC 9457:** Content-Type application/problem+json; pola type, title, status, detail, instance; rozszerzenia np. code, errors, retryable, request_id. Klient nie powinien parsować detail jako kontraktu maszynowego; nie ujawniać stack traces ani sekretów. Taskoid powinno mieć tę samą taxonomię problemów w REST, CLI i structured MCP tool errors. [51]

UNVERIFIED: uniwersalne idempotency keys/If-Match dla całego GitHub lub Linear API, ogólny Stripe/Linear dry-run oraz uniwersalna atomowość bulk mutation. Żaden z pobranych dokumentów nie uzasadnia takich twierdzeń. W Taskoid są to świadomie projektowane kontrakty, nie skopiowane gwarancje konkurencji.

### 5. CLI i dokumentacja dla agentów

**GitHub CLI:** `--json <fields>`, `--jq`, `--template`; JSON field selection zmniejsza wynik. Udokumentowane exit codes: 0 success, 1 failure, 2 cancellation, 4 auth required, z możliwymi wyjątkami per command. GH_TOKEN/GITHUB_TOKEN umożliwiają noninteractive auth; GH_PROMPT_DISABLED wyłącza pytania. Nie kopiować samych numerów bez własnego stabilnego kontraktu. [52–54]

**Linearis, projekt społecznościowy:** JSON stdout, JSON errors stderr, compact `usage` i `<domain> usage`, batch JSON Schema, --file - dla stdin, LINEAR_API_TOKEN, exit 0/1/2/42. Autor wyraźnie zaznacza brak afiliacji z Linear. Podawane przez projekt oszczędności tokenów nie były niezależnie mierzone i nie są benchmarkiem tego researchu. [55]

**agentproofarch:** czysty TypeScript domain/API contract/use-cases+ports/typed client, cienkie adaptery i HTTP/web/CLI, granice wymuszane lintem; CLI z JSON i deterministycznymi exit codes. README nie dokumentuje dry-run. To dobry wzorzec wspólnego rdzenia Taskoid, nie gotowy dowód pełnej funkcjonalności wymaganej przez PRD. [56]

**Arcjet:** rzeczywista implementacja confirmation_required z changes i confirmCommand, bez interaktywnego stdin; --fields, JSON przy non-TTY, env auth i taxonomia exit codes. Artykuł nie opisuje CLI --dry-run — MODE_DRY_RUN w przykładzie jest trybem reguły. Confirmation flag nie udowadnia zgody człowieka, bo agent może sam ponowić komendę. [57]

**Dokumenty:** llms.txt to nadal propozycja curated Markdown index, nie ACL, robots policy ani gwarancja discovery. OpenAPI latest na pobranej stronie to 3.2.1, z operationId, paths, schemas, security i responses, przeznaczone także do generowania klientów. Taskoid powinno publikować /llms.txt, /openapi.json, czyste strony .md, przykłady JSON oraz `taskoid schema <command>`; przy wyborze wersji OpenAPI uwzględnić rzeczywiste wsparcie generatorów, nie tylko najnowszą numerację. [58,59]

## Comparison tables

### Podział integracji między harnessy

| Obszar | Claude Code | Codex | T3 Code |
|---|---|---|---|
| Wspólny transport Taskoid | HTTP MCP lub stdio | HTTP MCP lub stdio | konfiguracja w underlying provider; nie trzeci niezależny model tools |
| Instrukcje | CLAUDE.md + .claude/skills | AGENTS.md + .agents/skills | zachować konfigurację dostawcy i kontekst wątku |
| Package adaptera | Claude plugin | skill + zaufane Codex hooks; opcjonalny plugin | opcjonalny read-only connector do T3 MCP |
| Lifecycle | session_id, prompt_id, agent_id | session_id, turn_id, agent_id; osobno thread.id | environmentId + threadId + provider/native refs |
| Główne zdarzenia | SessionStart, UserPromptSubmit, PostToolUse, Stop, StopFailure | SessionStart, UserPromptSubmit, PostToolUse, Stop, Interrupt | thread/turn events poprzez provider/T3 API |
| Human confirmation | uprawnienia/hook/elicitation, backend scopes niezależnie | approvals/MCP policies, backend scopes niezależnie | poziom dostępu T3 nie zastępuje scope Taskoid |
| Stabilny link | task URL + lokalny resume descriptor | task URL + opaque native thread reference | hosted URL z environmentId/threadId |
| Fallback bez hooków | skill/MCP i jawne link_session | skill/MCP lub exec/app-server wrapper | wklejony publiczny thread link |

Źródła: [1–23]. Nie zakładać feature parity hooków, identical JSON output ani automatycznego przekazywania ID klienta MCP do serwera Taskoid. MCP clientInfo identyfikuje klienta, nie konkretną sesję pracy nad zadaniem. [24,25]

## Recommendation for Taskoid

### Architektura i kontrakt API — decyzja

**Wybrać API-first ze wspólną logiką przypadków użycia:** pure TypeScript domain + schemas/contracts + application use-cases, porty auth/storage/events; adaptery Postgres, S3, HTTP, MCP i CLI. UI web/macOS/iOS korzystają z tych samych kontraktów i reguł backendu. Jeśli native UI jest Swift, współdzielenie kontraktu/generowanego klienta nie oznacza wykonywania TypeScript domain w Swift; nie uzależniać integracji agentów od wyboru UI frameworka. Wzorzec warstw: [56].

**Dystrybucja:** jeden `/mcp` dla hosted i self-hosted, opcjonalny `taskoid mcp serve` jako stdio bridge do tego samego API. Backend ten sam, różni się base URL i konfiguracja Postgres/S3. Żadnego bezpośredniego dostępu agenta do bazy. CLI nie wymaga ani nie uruchamia LLM. Hosted OAuth authorization-code + PKCE; dla unattended scoped personal/service tokens pobierane z keychain/env. Discovery metadata generować z poprawnego publicznego canonical URL instalacji; uwzględnić reverse proxy. [1,11,25–27; rekomendacja]

**Autoryzacja:** token ogranicza workspace_id, project_ids, scopes, ewentualne task_ids i expires_at. Proponowane scopes: tasks:read, tasks:create, tasks:update, tasks:complete, comments:create, sessions:link, activity:append. Domyślnie bez tasks:delete, token:manage, membership/admin i eksportu wszystkich danych. Sam opis toola albo filtrowanie tools/list nie wystarcza: kontrola przy każdym użyciu ID, filtrze, batch item i resource URI. Metadata sesji nie jest tożsamością uprawnionego użytkownika. [26–29; rekomendacja]

**Zapis:** wymagany command_id/idempotency_key; zakres `(workspace, principal, operation, key)` i hash canonical payload. Ten sam key+payload zwraca ten sam rezultat, inny payload → 409 idempotency_conflict. Oddzielne expected_version/If-Match do optimistic concurrency; stale version → 412 lub jednoznaczny version_conflict. Replay już wykonanej komendy sprawdzany przed ponownym wykonywaniem jej preconditions, ale po ponownej kontroli tożsamości/uprawnień. Trwały receipt/tombstone zapobiega ponownemu wykonaniu po retencji; wygasły klucz daje jawny błąd, nie nowy zapis. [46,49; projekt Taskoid]

**Bulk:** mały, dokumentowany limit — propozycja MVP 50 elementów, nie wartość zapożyczona od konkurenta. Domyślnie atomic; każde wejście ma client_item_id, wynik mapuje je na ID, URL, version. Partial mode tylko jeśli jawnie wybrany i jednoznacznie opisany, nie jako ukryte best effort. Stable opaque cursor z tie-breakerem ID, domyślnie 25 wyników, max 100 — również propozycje. [41,47,50; rekomendacja]

**Dry-run:** ta sama autoryzacja i walidacja co commit, wynik JSON diff + expected versions, zero domain writes/webhooków. Dla poważniejszych operacji plan_id z hash, TTL i wersjami; apply ponownie sprawdza preconditions. Dry-run nie nadaje uprawnienia, a --confirm nie stanowi dowodu ludzkiej zgody. Daty: date-only dla due_date, RFC3339 dla datetime, osobne IANA timezone; relative text rozwiązać jawnie i pokazać interpretację. [51,57; projekt Taskoid]

**Odrzucone alternatywy:** trzy niezależne integracje biznesowe per harness; automatyczny eksport całego transkryptu; ogromny katalog 1:1 REST→MCP; pojedyncze dowolne execute/sql/request tool; implicit current-project na połączeniu; auto-complete task przy Stop; własny agent runner w MVP. Powody: duplikacja, prompt-injection/exfiltration, nieczytelne intent, niespójność uprawnień, niezgodność z nowym stateless MCP i dodatkowe ograniczenia dystrybucji SDK. [9,25,28,56]

### Minimalny MCP Taskoid — 10 narzędzi

Poniższe nazwy i semantyka są rekomendacją. Kolejność flag: readOnlyHint / destructiveHint / idempotentHint / openWorldHint. False dla openWorld zakłada operacje wyłącznie na autoryzowanej domenie Taskoid, bez arbitralnego fetch URL, wykonywania kodu lub zewnętrznych connectorów.

| Tool | Jednozdaniowy cel | RO / D / I / OW |
|---|---|---|
| get_context | Zwróć dozwolone projekty, statusy, labels, timezone, uprawnienia i ograniczenia kontraktu. | true / false / true / false |
| find_tasks | Wyszukaj zadania filtrami i tekstem, z cursor i fields. | true / false / true / false |
| get_tasks | Pobierz zadania po jawnych ID, z version, URL i opcjonalnymi komentarzami. | true / false / true / false |
| create_tasks | Atomowo utwórz małą paczkę zadań z client_item_id i command_id. | false / false / true / false |
| update_tasks | Zastosuj jawne zmiany istniejących zadań pod kontrolą expected_version. | false / true / true / false |
| complete_tasks | Zakończ wskazane zadania lub konkretne occurrence_id zadań cyklicznych. | false / true / true / false |
| add_comments | Dodaj komentarze/dowody z niezmiennym client_comment_id i ochroną przed duplikacją. | false / false / true / false |
| link_session | Dodaj relację zadanie↔sesja/wątek bez zmieniania statusu zadania. | false / false / true / false |
| append_session_event | Dodaj deduplikowane zdarzenie aktywności, blokera lub wyniku sesji. | false / false / true / false |
| get_changes | Pobierz zmiany autoryzowanego zakresu od cursor do synchronizacji i odzyskania po przerwie. | true / false / true / false |

Adnotacja I=true dla mutacji jest prawdziwa tylko przy wymaganym stabilnym command/event ID i trwałym dedupe; implementacja bez tego musi mieć I=false. D=true dla update/complete jest konserwatywne: nie są to wyłącznie additive changes. Powtórne complete cyklicznego taska musi odnosić się do tej samej occurrence, a nie przesuwać serię o następne wystąpienie. Żaden tool nie usuwa danych ani nie zarządza tokenami. [29,41,46; projekt Taskoid]

Wyniki mają outputSchema, structuredContent object, data, metadata z request_id/schema_version/next_cursor/truncated oraz ID/URL/version po zapisach. Dla błędu union `ok:false, problem:{type,code,status,...}` plus MCP isError:true. To jeden kontrakt, nie trzy różne formaty REST/CLI/MCP. Prawdziwy get_changes wymaga trwałego event cursor i jasno opisanej retencji; jeśli nie mieści się w MVP, usunąć tool z katalogu, nie udawać gwarancji synchronizacji. [28,51; projekt Taskoid]

Opcjonalne resources i prompts można dodać później, bez uzależniania podstawowego CRUD od ich obsługi w kliencie. [30,31]

### Hook set Claude Code — cicho, idempotentnie, bez niejawnej zmiany zadań

| Event | Działanie Taskoid | Czego nie robić |
|---|---|---|
| SessionStart | Ustal lokalne jawne powiązanie, upsert session occurrence, załaduj krótki aktualny task context. | Nie zakładaj zadania z każdego startu; nie wywołuj browser OAuth. |
| UserPromptSubmit | Odśwież tylko zmieniony task context; obsłuż jawny wybór task ID. | Nie przesyłaj całego promptu do Taskoid; nie zgaduj zgody z tekstu. |
| PreToolUse, opcjonalny | Zweryfikuj, że Taskoid mutation trafia do jawnego projektu/task i ma command_id. | Nie auto-allow innych narzędzi i nie zastępuj backend ACL. |
| PostToolUse | Zapisz receipt/ID/version udanej operacji Taskoid; zbierz wybrane jawne dowody. | Nie komentuj każdego Read/Bash i nie duplikuj domain audit backendu. |
| PostToolUseFailure | Zapisz redacted failure status; wskaż retryability. | Nie zmieniaj pojedynczego failed tool w task failed. |
| SubagentStart/Stop | Zapisz parent/child lineage i agent IDs dla jawnie śledzonych agentów. | Nie dodawaj automatycznie każdego wewnętrznego helpera do backlogu. |
| Stop | Zapisz turn_finished/idle i opcjonalny krótki jawny rezultat. | Nie complete task; nie zwracaj decision:block ani additionalContext. |
| StopFailure | Zapisz failed/blocked z typem błędu, bez sekretów. | Nie oczekuj, że Stop również się uruchomi. |
| SessionEnd | Krótki lokalny flush, closed_at i reason. | Nie blokuj zakończenia zdalnym retry loop. |
| CwdChanged/WorktreeCreate/Remove, opcjonalne | Aktualizuj bezpieczny locator katalogu/worktree. | Nie przepisuj task association na podstawie samej nazwy katalogu. |

Mechanizm: wspólna binarka `taskoid hook <harness>` odbiera JSON i zapisuje krótki wpis do trwałej lokalnej outbox; bez LLM, bez długiego oczekiwania na sieć. Sender opróżnia outbox przy późniejszym wywołaniu lub przez świadomie zainstalowany lokalny komponent. Przy braku sieci sesja może pracować dalej, UI pokazuje pending sync. Backend mutacji zawsze fail-closed na auth; hook telemetry fail-open. [2,14,43; rekomendacja]

Dedupe klucz zdarzeń: installation_id + provider namespace + native thread/session + agent_id + event_name + source event ID; dla tool events użyć tool_use_id, dla turn events prompt_id/turn_id, a gdy brak — stabilnie zapisany lokalny event UUID, nie losowany ponownie przy retry. Chronić kolejność local_sequence i nie pozwalać spóźnionemu Stop nadpisać stanu nowszej tury. Na start/resume/fork odświeżać snapshot, bo injected context z poprzednich tur może być odtwarzany z transkryptu. [2,14; rekomendacja]

Quiet contract: exit 0, stdout pusty dla telemetry; tylko SessionStart/UserPromptSubmit emitują krótki context przy zmianie. Jedna widoczna informacja auth_required, nie błąd przy każdym tool call. `stop_hook_active` obsłużyć bez kontynuowania. Pełny transcript pozostaje lokalny; jego ścieżka nie jest poleceniem automatycznego uploadu.

### Codex equivalent i dokładny rekord session link

**Codex adapter:** ten sam outbox/sender i kontrakt domenowy, osobne mapowanie payloadów. Użyć SessionStart/UserPromptSubmit/PostToolUse/Stop/SessionEnd; dodać Interrupt dla interrupted i PostModelRequest(status=failed) lub app-server turn/completed.error dla błędów. Nie kopiować nieistniejącego na liście Codexa StopFailure/PostToolUseFailure. SubagentStart/Stop zapisują agent_id plus session_id rodzica. Review/trust hooków jest jawne, nie wolno go wyłączać instalatorem Taskoid. [14]

**Fallback:** bez hooków skill wykonuje link_session oraz jawne operacje MCP/CLI. Jeśli proces uruchamia kontrolowany wrapper, zbiera codex exec --json; jeśli Taskoid w przyszłości hostuje własny klient, korzysta z app-server. Nie podłączać się do cudzej prywatnej bazy/rollout, nie parsować niestabilnego transkryptu jako jedynego źródła lifecycle. T3 connector dopisuje environmentId/threadId/native refs z udokumentowanej powierzchni, nie zgaduje po cwd lub tytule. [14,16,17,19–23]

**Proponowany kontrakt SessionLinkRecord:**
```typescript
type SessionLinkRecord = {
  schema_version: 1;
  id: string;
  workspace_id: string;
  project_id: string;
  task_id: string;
  relation: 'primary' | 'supporting' | 'review';
  actor_id: string;
  token_id: string | null;
  installation_id: string;
  harness: 'claude-code' | 'codex' | 't3-code';
  provider: 'claude-code' | 'codex';
  provider_instance_id: string | null;
  harness_version: string | null;
  adapter_version: string;
  native_thread_id: string | null;
  native_session_id: string | null;
  root_session_id: string | null;
  parent_session_link_id: string | null;
  forked_from_native_thread_id: string | null;
  agent_id: string | null;
  agent_type: string | null;
  t3_environment_id: string | null;
  t3_thread_id: string | null;
  thread_url: string | null;
  native_deep_link: string | null;
  local_locator_id: string | null;
  repository_url: string | null;
  branch: string | null;
  commit_sha: string | null;
  worktree_id: string | null;
  model_requested: string | null;
  model_served: string | null;
  source: 'hook' | 'sdk' | 'app-server' | 't3-mcp' | 'cli' | 'manual';
  source_event_id: string;
  idempotency_key: string;
  evidence_level: 'client-reported' | 'connector-observed';
  state: 'active' | 'idle' | 'waiting' | 'interrupted' | 'failed' | 'closed';
  last_prompt_id: string | null;
  last_turn_id: string | null;
  local_sequence: number;
  started_at: string;
  last_seen_at: string;
  ended_at: string | null;
  received_at: string;
  version: number;
};

type LocalSessionLocator = {
  id: string;
  installation_id: string;
  cwd: string;
  project_root: string | null;
  worktree_path: string | null;
  transcript_path: string | null;
  provider_config_root: string | null;
  resume: { executable: 'claude' | 'codex'; args: string[] } | null;
};
```

To projekt Taskoid, nie oficjalne API harnessów. Lokalny locator pozostaje na urządzeniu; cloud dostaje opaque local_locator_id. Opcjonalna synchronizacja ścieżek wymaga świadomego opt-in. Bez tokenów, zawartości env, auth URLs, raw promptów i transkryptów. Repository URL oczyścić z userinfo; URL/IDs walidować jako dane, resume przechowywać jako argv, nie interpolowany shell. [2,14,16,19,20; rekomendacja]

Unikalność musi uwzględniać workspace, installation/provider instance, native_thread_id i agent_id oraz task association. Dla Claude bez osobnego thread ID użyć native session jako klucza adaptera; dla Codexa zachować osobno thread.id i sessionId. Jedna sesja może wiązać kilka zadań, jedno zadanie wiele sesji — nie pojedyncze session_id na Task. Każde zdarzenie ma osobno occurred_at/received_at i event_id; task completion pozostaje niezależną mutacją. model_served=null, jeśli nie został zaobserwowany, zamiast utożsamiać go z wybranym modelem. [16,19,20; rekomendacja]

## Open questions / UNVERIFIED items

1. Nie utworzono docelowego pliku z powodu nadrzędnego zakazu zapisywania raportów .md w tym workerze. Cała treść jest przekazana inline do orkiestratora; nie twierdzę, że ścieżka istnieje.
2. Nie uruchomiono integracyjnych testów Claude/Codex/T3 ani autoryzowanych katalogów tools/list. Dokładne minimalne wersje, obsługa elicitation/resources i runtime tool counts muszą być zbadane przed zamrożeniem PRD implementacyjnego.
3. Nie ma wiarygodnej jednej liczby tools dla Linear, GitHub, Notion, Sentry, Atlassian i Todoist na podstawie pobranych publicznych stron. Katalog bywa zależny od scopes, planu, konfiguracji i protocol version. Nie zastępować tej luki liczbą plików w repo.
4. Szczegółowy sandbox procesu stdio Codexa na bieżącym buildzie nie został zmierzony. Źródło historyczne i aktualne docs potwierdzają odrębność MCP od command sandbox/proxy; bezpieczeństwo Taskoid nie może zależeć od dalszego wyniku tego testu.
5. Stable/native release T3 na macOS/iOS może nie zawierać wszystkich zmian main/nightly. Merged PR i obecny source potwierdzają format publicznych linków, nie test otwarcia na urządzeniu właściciela.
6. Potrzebny contract test forków Codexa: hook session_id, app-server thread.id/sessionId i CLI resume argument. Nie scalać ich na podstawie podobnego formatu UUID.
7. Nie ustalono potwierdzonej przyczyny Notion Connection closed #101; nie przypisywać jej token expiry. W #28256 potwierdzone są dwie poprawki klienta, a nie pełne usunięcie wszystkich problemów OAuth.
8. Dla nowego MCP 2026-07-28 potrzebna macierz rzeczywistych klientów i fallback 2025-11-25, szczególnie subscriptions/MRTR/cache metadata. Source compatibility nie oznacza działającego wdrożenia.
9. Rekomendowane limity Taskoid batch 50, list default 25/max 100, scopes i retention są decyzjami projektu do przetestowania, nie ograniczeniami MCP ani danymi konkurencji.
10. Dwa błędne adresy zwracały 404 także po dwóch retry: https://raw.githubusercontent.com/pingdotgg/t3code/main/packages/shared/src/threadDeepLinks.ts oraz https://learn.chatgpt.com/docs/noninteractive. Znaleziono i pobrano właściwe źródła threadLinks.ts i /non-interactive-mode; te 404 nie blokują wniosków.
11. Nie wdrażano żadnych pluginów, tokenów, konfiguracji ani serwerów. Brak zewnętrznych mutacji i brak potrzeby zgody właściciela na dalszą syntezę researchu.

## Sources

Wszystkie poniższe źródła pobrano **2026-11-09**; numery stanowią odnośniki w raporcie. Repo main i dokumentacja są ruchomymi źródłami; PR #26290 dostarcza dodatkowo wskazany commit. Issue reports odróżniono od specyfikacji i maintainer-confirmed fixes.

1. [Claude Code MCP](https://code.claude.com/docs/en/mcp)
2. [Claude Code hooks](https://code.claude.com/docs/en/hooks) — odczytano również dalsze części przez offset 100000 i 200000.
3. [Claude Code skills](https://code.claude.com/docs/en/skills)
4. [Plugin manifest reference](https://code.claude.com/docs/en/plugins-reference)
5. [Marketplace reference](https://code.claude.com/docs/en/plugins/marketplace-reference)
6. [Claude Code subagents](https://code.claude.com/docs/en/sub-agents)
7. [Claude Code memory/instructions](https://code.claude.com/docs/en/memory)
8. [Claude Code programmatic/headless](https://code.claude.com/docs/en/headless)
9. [Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
10. [Agent SDK configuration loading](https://code.claude.com/docs/en/agent-sdk/claude-code-features)
11. [Codex MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) — redirect z developers.openai.com/codex/mcp.
12. [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
13. [Codex skills](https://learn.chatgpt.com/docs/build-skills)
14. [Codex hooks](https://learn.chatgpt.com/docs/hooks)
15. [Codex approvals/security](https://learn.chatgpt.com/docs/agent-approvals-security)
16. [Codex app-server](https://learn.chatgpt.com/docs/app-server)
17. [Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
18. [T3 Code repository](https://github.com/pingdotgg/t3code)
19. [T3 Claude adapter source](https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts)
20. [T3 Codex adapter source](https://raw.githubusercontent.com/pingdotgg/t3code/main/apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts)
21. [T3 outside agents/MCP](https://raw.githubusercontent.com/pingdotgg/t3code/main/docs/user/outside-agents.md)
22. [T3 thread link source](https://raw.githubusercontent.com/pingdotgg/t3code/main/packages/shared/src/threadLinks.ts)
23. [T3 public thread links, merged PR #26290](https://github.com/pingdotgg/t3code/pull/26290)
24. [MCP latest specification](https://modelcontextprotocol.io/specification/latest)
25. [MCP 2026-07-28 Streamable HTTP](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http)
26. [MCP authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
27. [MCP authorization security considerations](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization/security-considerations)
28. [MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
29. [MCP schema and ToolAnnotations](https://modelcontextprotocol.io/specification/2026-07-28/schema#toolannotations) — odczytano również offset 200000.
30. [MCP resources](https://modelcontextprotocol.io/specification/2026-07-28/server/resources)
31. [MCP prompts](https://modelcontextprotocol.io/specification/2026-07-28/server/prompts)
32. [MCP elicitation](https://modelcontextprotocol.io/specification/2026-07-28/client/elicitation)
33. [Linear MCP](https://linear.app/docs/mcp)
34. [GitHub official MCP server](https://github.com/github/github-mcp-server)
35. [Notion MCP setup/auth](https://developers.notion.com/guides/mcp/get-started-with-mcp)
36. [Notion search/read tools](https://developers.notion.com/guides/mcp/tools-search)
37. [Sentry hosted MCP](https://mcp.sentry.dev/)
38. [Sentry MCP repository](https://github.com/getsentry/sentry-mcp) — pobrana strona przedstawia Sentry Toolkit.
39. [Atlassian Rovo MCP setup](https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/)
40. [Doist Todoist MCP](https://github.com/Doist/todoist-mcp)
41. [Todoist tool-design guidance](https://raw.githubusercontent.com/Doist/todoist-mcp/main/docs/tool-design.md)
42. [Todoist tools directory](https://github.com/Doist/todoist-mcp/tree/main/src/tools)
43. [Claude Code OAuth refresh issue #28256](https://github.com/anthropics/claude-code/issues/28256)
44. [Notion Connection closed issue #101](https://github.com/makenotion/notion-mcp-server/issues/101)
45. [Codex MCP/exec sandbox boundary issue #4152](https://github.com/openai/codex/issues/4152)
46. [Stripe idempotent requests](https://docs.stripe.com/api/idempotent_requests)
47. [Stripe pagination](https://docs.stripe.com/api/pagination)
48. [Stripe expansion](https://docs.stripe.com/api/expanding_objects)
49. [GitHub REST best practices](https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api)
50. [Linear GraphQL pagination](https://linear.app/developers/pagination)
51. [RFC 9457 Problem Details](https://www.rfc-editor.org/rfc/rfc9457.html)
52. [gh formatting and JSON](https://cli.github.com/manual/gh_help_formatting)
53. [gh exit codes](https://cli.github.com/manual/gh_help_exit-codes)
54. [gh environment/auth](https://cli.github.com/manual/gh_help_environment)
55. [Linearis community CLI](https://github.com/linearis-oss/linearis)
56. [agentproofarch](https://github.com/chomamateusz/agentproofarch)
57. [Arcjet agent CLI implementation](https://arcjet.com/blog/designing-a-cli-for-ai-agents)
58. [llms.txt proposal](https://llmstxt.org/)
59. [OpenAPI latest specification](https://spec.openapis.org/oas/latest.html)
60. [Notion MCP tools index](https://developers.notion.com/guides/mcp/mcp-supported-tools)

## Detailed material / open questions / UNVERIFIED (as returned by the unit)

Plik raportu nie został utworzony: nadrzędny zakaz zapisywania raportów .md; orkiestrator powinien zapisać dostarczoną treść pod /Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/03-agent-native-integration.md.

Do wykonania przed implementacją: macierz wersji Claude/Codex/T3 dla MCP 2026-07-28 i fallback 2025-11-25, hook trust, OAuth refresh, MRTR, fork/resume i deep links.

Dokładne runtime tool counts konkurentów pozostają UNVERIFIED bez autoryzowanych tools/list; nie wyciągać ich z liczby plików ani kategorii.

Aktualny sandbox procesu stdio Codexa wymaga testu binarnego, ale dostępne źródła już wykluczają traktowanie command sandbox jako zabezpieczenia uprawnień Taskoid.

Zweryfikować stable/native release T3 i mapowanie Codex session_id/thread.id/sessionId; zachowywać odrębne identyfikatory.

Przyczyna Notion Connection closed #101 pozostaje niepotwierdzona; poprawki OAuth klienta #28256 nie dowodzą naprawy wszystkich przypadków.

Proponowane limity, retention, scopes i schema session link są decyzjami projektowymi Taskoid, nie zaobserwowanym kontraktem istniejącego produktu.

## Unit note

BLOKER ZAPISU: nadrzędna instrukcja tego workera zabrania tworzenia raportów .md, dlatego nie utworzyłem /Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/03-agent-native-integration.md. Obejście dla orkiestratora: zapisać poniższe wyniki we wskazanym pliku w kroku uprawnionym do tworzenia dokumentów. Research został wykonany; nie potrzeba dodatkowych danych ani dostępu od właściciela.
