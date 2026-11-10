# Todoist today: unified API v1 surface and the full feature inventory to reach parity with

Stan badania i dostępu do wszystkich źródeł: **2026-11-09**. Model wykonujący jednostkę: **gpt-6.1-sol**, lane: mech. Materiał wejściowy do PRD Taskoid, nie specyfikacja implementacyjna ani zgoda na rozszerzenie zakresu. Numer źródła przy twierdzeniu odsyła do pełnego URL i daty dostępu w sekcji Sources. `UNVERIFIED` oznacza brak wystarczającego potwierdzenia, nie dowód nieistnienia funkcji. Badanie wyłącznie publicznych dokumentów; nie wykonywałem uwierzytelnionych wywołań API ani zakupów.

## Summary (10–20 bullet key findings, each with a source reference)

1. **Punktem odniesienia jest unified API v1**, baza `https://api.todoist.com/api/v1`, łącząca REST i `POST /sync`. Oficjalnie ogłoszono zamknięcie REST v2 i Sync v9 na **2026-02-10**; nie projektować nowej integracji na starych bazach. [1, 11]
2. API obejmuje więcej niż podstawowe CRUD: ukończone zadania, activity, przypomnienia czasowe i lokalizacyjne, szablony, uploady, workspace/folders, kopie zapasowe, ustawienia widoków i synchronizację przyrostową. Część operacji jest dostępna tylko przez Sync. [1, 2]
3. **Założenie „API nie potrafi załączników ani zmiany kolejności” jest nieaktualne**: są `POST /uploads`, komentarze z `attachment` oraz Sync `order_key`. Widoki również mają publiczne `view_options_set`, choć dokumentacja priorytetów ustawień jest niespójna. [1, 2]
4. **OAuth nie kończy się na historycznej liście pięciu scopes**. Oficjalne metadane zasobu reklamują **12 scopes**, w tym `backups:read`, `user:read`, `billing:*`, `workspaces:*`; metadane serwera autoryzacji reklamują łącznie 38, także dla innych rodzin produktów. Nie utożsamiać tej szerszej listy z prawami do zadań. [9, 10]
5. Standardowa paginacja to `{results, next_cursor}`, parametry `cursor` i `limit`, zwykle **50 domyślnie / 200 maksymalnie**. Są wyjątki: projekty workspace mają **100 / 500**. Pomijanie kursora rzeczywiście ucinało integracjom dane. [2, 33]
6. Potwierdzone limity Sync to **1000 incremental / 15 min / użytkownik**, **100 full / 15 min / użytkownik**, maksymalnie **100 komend na request**. Odrębnego, aktualnego kontraktu limitów dla wszystkich klas REST/OAuth/upload nie udało się równie mocno potwierdzić. [1; odczyt indeksowanego fragmentu Request limits]
7. **Idempotencja Sync jest udokumentowana przez `uuid` komendy**. `X-Request-Id` istnieje w oficjalnym przykładzie i SDK, ale czas retencji, odpowiedź na duplikat i semantyka konfliktu nie są wystarczająco udokumentowane w zweryfikowanych materiałach v1. [1, 2, 8]
8. Hierarchia: **3 poziomy wcięcia subprojektów osobistych**, **4 poziomy wcięcia podzadań**, **20 sekcji / projekt**, **300 aktywnych zadań / projekt**, także na płatnych planach. Taskoid nie powinno kopiować limitu 300 jako cechy modelu danych. [5, 12, 13]
9. **Data zaplanowania ≠ deadline ≠ duration**. Deadline jest jednorazową datą graniczną; duration od października 2026 może istnieć bez daty i czasu. API dopuszcza duration ponad 24 h, mimo ograniczenia edytora do 24 h. [2, 7, 15, 16]
10. **Table layout już jest częścią parity**: Pro/Business, web i desktop; mobile pokazuje listę. Kolumny są zdefiniowane przez produkt. Nie ma potwierdzonego kontraktu przechowywania dowolnych pól zadania, mimo wzmianki o rozszerzalnych właściwościach ustawień widoku. [1, 2, 19]
11. Filtry to rozbudowany język z `&`, `|`, `!`, `()`, `,`, `*`, projektem/sekcją/etykietą, datą i deadline. **Dokumentacja z 2026-11-06 używa `%label`; `@` ma zostać wycofane do końca 2026**. Endpoint `/tasks/filter` nie obsługuje wieloczęściowego separatora `,`. [2, 6]
12. Aktualna cena globalna USD: **Pro $7 miesięcznie albo $60 rocznie; Business $10/użytkownika/mies. albo $96/użytkownika/rok plus lokalny podatek**. Oficjalne tabele PLN: **Pro 24 zł / 228 zł rocznie; Business 34 zł / 320 zł rocznie na użytkownika**. To nie jest gwarancja ceny indywidualnego checkoutu. [3, 28, 29]
13. Free/Beginner ma **5 projektów osobistych, 3 filtry, 5 MB upload, 7 dni historii**; Pro **300 projektów, 150 filtrów, 100 MB, pełną historię**. Limit uczestników osobistego projektu pozostaje **5**. [3, 5]
14. Kalendarz obejmuje list/board/calendar/table oraz integrację Google/Outlook, ale **integracja i layout to różne funkcje**. Bezpośredni iCloud nie jest obsługiwany; Apple Calendar ma m.in. jednokierunkowy iCal feed. [19, 20, 38, 39]
15. Apple parity to nie tylko aplikacje: home/lock-screen widgets, Shortcuts, Siri, deeplinki i watch complications. Watch wymaga bliskości urządzenia Apple; macOS/Watch/CarPlay nie mają integracji Siri opisanej dla iOS. [23–27]
16. Źródła oficjalne są miejscami sprzeczne: priorytet REST request vs response, darmowe custom reminders, członkowie/goście, historia zdarzeń oraz zachowanie widoków. **W PRD oddzielić kontrakt modelu Taskoid od wiernego kopiowania tych niejednoznaczności.** [1–3, 5–7, 13, 17–19, 34]
17. Udokumentowane problemy automatyzacji to m.in. zmiana ID/paginacji podczas migracji, `auto_reminder: true` w Quick Add oraz ukończenie recurring jako `item:updated` z `update_intent=item_completed`. To konkretne przypadki dla testów zgodności i niezawodności agenta. [1, 2, 30–33]

## Findings (detailed, grouped by question; exact names/numbers; URL + access date per fact)

### 1. Unified API v1 — kontrakt integracyjny

#### 1.1. Wersja, dostęp i identyfikatory

- Baza: `https://api.todoist.com/api/v1`. REST-owe endpointy i specjalny `POST /api/v1/sync` należą do jednej wersji. Dokumentacja mówi wprost, że niektóre działania dostępne są tylko przez `/sync`; API jest bez dodatkowej opłaty, ale możliwości zależą od planu użytkownika. Oficjalne SDK: Python i TypeScript. [1, 8]
- Oficjalny komunikat z **2025-12-04** podaje datę wyłączenia poprzednich API **2026-02-10**. To nie tylko zapowiedź deprecacji bez daty. Nie wykonywałem obecnie testu HTTP starych endpointów, więc faktyczny status kodu dla każdej starej trasy pozostaje UNVERIFIED; udokumentowany termin i obowiązek migracji są potwierdzone. [11]
- W komunikacie są brownouty 7 i 21 stycznia oraz 4 lutego 2026, po 1/2/4 h, od 10:00 i 18:00 UTC. Dokument błędnie nazywa te daty poniedziałkami; nie traktować nazw dni jako dodatkowego źródła prawdy. [11]
- ID nie są jednym bezpiecznym typem numerycznym: zadania/projekty/sekcje/komentarze mają ciągi base32, inne zasoby zachowują identyfikatory numeryczne lub ich zapisy tekstowe. W SDK/modelu klienta traktować je jako **opaque strings**, bez `Number(id)`. Workspace w niektórych parametrach OpenAPI jest integer. Mapowanie: `GET /api/v1/id_mappings/{obj_name}/{obj_ids}`, gdzie `obj_name` to `sections`, `tasks`, `comments`, `reminders`, `location_reminders`, `projects`; lista ID jest rozdzielona przecinkami. [1, 2]
- Klient pierwszej strony może chwilowo pokazać `tmp-...`; takie ID REST odrzuca, np. `Non-base32 digit found`. To inne zjawisko niż prawidłowe Sync `temp_id`, rozwiązywane w `temp_id_mapping`. [1, 2]

#### 1.2. Inwentarz zasobów i endpointów

Poniższe ścieżki są **względem `/api/v1`**, z wyjątkiem jawnie podanych OAuth URLs. `GET/POST /x/{id}` oznacza dwie operacje, nie `PUT` ani `PATCH`. To zestaw publicznie dokumentowanych operacji istotnych dla parity; dodatkowe endpointy administracyjne są zgrupowane niżej. Źródło ścieżek: oficjalny OpenAPI, odczytany 2026-11-09. [2]

| Zasób | Dokładne operacje REST / Sync | Istotna uwaga |
|---|---|---|
| Tasks | `GET /tasks`, `POST /tasks`; `GET /tasks/{task_id}`, `POST /tasks/{task_id}`, `DELETE /tasks/{task_id}` | GET pojedynczego zadania opisuje zadanie aktywne; odczyt historii ma osobne trasy. Usunięcie usuwa także podzadania. [2] |
| Przejścia i ruch | `POST /tasks/{task_id}/close`, `/reopen`, `/move` | `close` recurring przesuwa do kolejnego wystąpienia; `move` używa `project_id`, `section_id`, `parent_id`. [2] |
| Quick Add / query | `POST /tasks/quick`; `GET /tasks/filter` | Filter: `query`, `lang`, `cursor`, `limit`; nie stary parametr `filter` na zwykłym `/tasks`. [2] |
| Completed | `GET /tasks/completed/by_completion_date`; `GET /tasks/completed/by_due_date` | `since` i `until` wymagane; zakres odpowiednio do **3 miesięcy** i **6 tygodni**. Filtry m.in. project/section/parent/workspace. [2] |
| Productivity | `GET /tasks/completed/stats` | Statystyki / Karma. [2] |
| Projects | `GET /projects`, `POST /projects`; `GET /projects/{project_id}`, `POST /projects/{project_id}`, `DELETE /projects/{project_id}` | Wynik może być wariantem projektu osobistego albo workspace. [2] |
| Project extras | `GET /projects/archived`, `/projects/search`, `/projects/permissions`; `GET /projects/{project_id}/collaborators`; `POST /projects/{project_id}/archive`, `/unarchive`, `/join` | `join` dla projektów workspace. [2] |
| Import projektu | `POST /projects/from_template`, `/projects/import`; `POST /projects/{project_id}/import_template`, `/projects/{project_id}/import` | CSV/plik/szablon, różne operacje tworzenia i importu do istniejącego projektu. [2] |
| Sections | `GET /sections`, `POST /sections`; `GET /sections/{section_id}`, `POST /sections/{section_id}`, `DELETE /sections/{section_id}`; `GET /sections/search`; `POST /sections/{section_id}/archive`, `/unarchive` | Hierarchia sekcji nie została udokumentowana jako zagnieżdżona. [2] |
| Comments | `GET /comments`, `POST /comments`; `GET /comments/{comment_id}`, `POST /comments/{comment_id}`, `DELETE /comments/{comment_id}` | Przy tworzeniu dokładnie jedno `task_id` albo `project_id`; tekst i `attachment`. [2] |
| Comment reactions | `POST /comments/{comment_id}/reactions`; `POST /comments/{comment_id}/reactions/remove` | Reakcje są dostępne w API, mimo braku ich opisu w podstawowym artykule o komentarzach. [2, 37] |
| Labels | `GET /labels`, `POST /labels`; `GET /labels/{label_id}`, `POST /labels/{label_id}`, `DELETE /labels/{label_id}` | Na zadaniu etykiety występują jako nazwy w `labels`, nie tablica label IDs. [2] |
| Shared labels | `GET /labels/search`, `/labels/shared`; `POST /labels/shared/rename`, `/labels/shared/remove` | `omit_personal` dla listy shared. [2] |
| Filters | `DELETE /filters/{filter_id}`; pozostała obsługa przez Sync resource `filters`, komendy `filter_add`, `filter_update` | Nie znalazłem osobnego REST GET/POST CRUD filtrów w odczytanej pełnej sekcji `paths` OpenAPI. To zakres sprawdzonego spec, nie twierdzenie o każdym wewnętrznym endpointzie. REST delete nie usuwa filtrów workspace. [1, 2] |
| Reminders | `GET /reminders`, `POST /reminders`; `GET /reminders/{reminder_id}`, `POST /reminders/{reminder_id}`, `DELETE /reminders/{reminder_id}` | Filtr `task_id`; względne `minute_offset`, absolutne `due`, odbiorca `notify_uid`, opcja `is_urgent`. [2] |
| Location reminders | Analogiczne `GET/POST /location_reminders`, `GET/POST/DELETE /location_reminders/{reminder_id}` | `task_id`, `name`, `loc_lat`, `loc_long`, `loc_trigger` = `on_enter` / `on_leave`, `radius` 1–255, default 100. [2] |
| Uploads | `POST /uploads`, `DELETE /uploads` | Upload multipart `file` lub binary body + `X-File-Name`; optional `project_id`. Delete wymaga `file_url`. [2] |
| Activity log | `GET /activities` | Osobne od completed tasks; parametry niżej. [2] |
| Sync | `POST /sync` | Full/incremental read, batch writes, settings, ordering, filters. [1] |
| Templates — discovery | `GET /templates`, `/templates/categories`, `/templates/{template_id}`, `/templates/{template_id}/preview`; `POST /templates/{template_id}/use` | Biblioteka i zapisane szablony. [2] |
| Templates — user | `POST /templates/user`, `/templates/user/import`, `/templates/user/preview`; `PUT /templates/user/{template_id}` | Edycja zapisanego szablonu jest jedną z operacji używających PUT. [2] |
| Templates — project/file | `GET /templates/preview`, `/templates/file`, `/templates/url`; `POST /templates/import_into_project_from_template_id`, `/templates/import_into_project_from_file`, `/templates/create_project_from_file`, `/templates/generate_description` | Export CSV / link i import do projektu. [2] |
| Folders | `GET /folders`, `POST /folders`; `GET /folders/{folder_id}`, `POST /folders/{folder_id}`, `DELETE /folders/{folder_id}` | Foldery zespołowe; lista wymaga `workspace_id`. [2] |
| Backups | `GET /backups`, `/backups/download` | Lista może ominąć MFA dzięki `backups:read`; download wymaga `data:read_write`. [1, 2] |
| User / notifications | `GET /user`; `PUT /notification_setting` | `/user` to endpoint OIDC userinfo, `user:read` jest implikowany przez `data:read`. [2] |
| Email ingestion | `PUT /emails`, `DELETE /emails` | Wygenerowanie/wyłączenie adresu email dla wskazanego obiektu. [2] |

Dodatkowa powierzchnia: `GET/POST /workspaces`, `GET/POST/DELETE /workspaces/{workspace_id}`, aktywne/archiwalne projekty workspace, users/invitations/join/logo/plan_details; odrębne usage billing `state`, `usage_summary`, `history`, `top_up` oraz operacje planu `cancel_plan_with_redirect_to_stripe`, `get_subscription_info`, `reactivate_plan`. Obecność endpointów nie oznacza, że Taskoid ma je wszystkie wdrożyć w MVP. [2]

#### 1.3. Pola zadania — data, deadline, duration, priorytet

- Tworzenie wymaga `content`; istotne inputy: `description`, `project_id`, `section_id`, `parent_id`, `order`, `labels`, `priority`, `due_string`, `due_date`, `due_datetime`, `due_lang`, `assignee_id`, `duration`, `duration_unit`, `deadline_date`. Update używa `POST`, brak pola oznacza zachowanie wartości; dla części pól `null` usuwa wartość. [2]
- `duration` jest dodatnią liczbą całkowitą; `duration_unit` to dokładnie `minute` albo `day`, musi towarzyszyć zapisowi duration. Response ma np. `duration: {"amount":30,"unit":"minute"}`. API pozwala >24 h; dokumentacja zastrzega limit 24 h edytora web/desktop. [2]
- Input `deadline_date`: `YYYY-MM-DD`; response np. `deadline: {"date":"2025-02-12","lang":"en"}`. To pole zadania, **nie oddzielny zasób `/deadlines`**. Analogicznie duration nie ma osobnego CRUD endpointu. [2]
- `due` response obejmuje m.in. `date`, `is_recurring`, `lang`, `string`, opcjonalnie `timezone`; daty całodniowe, floating times i czasy ze strefą są opisane jako oddzielne przypadki. Nie zamieniać każdego `due.date` bezwarunkowo na UTC midnight. [1, 2]
- Response `ItemSyncView` zawiera m.in. `id`, `user_id`, `project_id`, `section_id`, `parent_id`, `content`, `description`, `labels`, `due`, `deadline`, `duration`, `priority`, `child_order`, `day_order`, `order_key`, `checked`, `is_deleted`, `is_collapsed`, `added_at`, `updated_at`, `completed_at`, `added_by_uid`, `assigned_by_uid`, `responsible_uid`, `completed_by_uid`, `completed_count`, `postponed_count`. `note_count` jest deprecated i zwraca 0 — nie opierać na nim wiarygodnej liczby komentarzy. [2]
- **Sprzeczność kontraktu priorytetów**: request schema mówi dosłownie `Task priority (1-4, where 1 is highest)` i update również `where 1 is highest`; `ItemSyncView` mówi `Task priority from 1 (normal) to 4 (urgent)`. UI używa p1 jako najwyższego. Bez rzeczywistego testu request→response→UI nie rozstrzygam, czy jest to błąd dokumentacji, czy mapowanie warstw. [2, 22]

#### 1.4. Auth: personal token i dokładne OAuth scopes

- Personal API token: `Authorization: Bearer <token>`. Dokumentacja kieruje do ustawień integracji konta. Nie potwierdza możliwości wydania **personal tokena ograniczonego do konkretnego projektu/agenta**; nie traktować go jak scoped token Taskoid. OAuth daje udokumentowane uprawnienia aplikacji. [1]
- Standardowy authorization-code: `https://app.todoist.com/oauth/authorize`, token exchange `POST https://api.todoist.com/oauth/access_token`. `client_id`, `scope`, `state`; `scope` w klasycznym authorize jest rozdzielany przecinkami. W Dynamic Client Registration parametr scope ma format space-separated — nie mieszać tych przykładów. [1]
- **Oficjalna lista `scopes_supported` dla zasobu `https://api.todoist.com`:** [9]

```text
task:add
data:read
data:read_write
data:delete
project:delete
backups:read
billing:read
billing:read_write
user:read
user:write
workspaces:read
workspaces:write
```

| Scope z tabeli przewodnika | Udokumentowany zakres |
|---|---|
| `task:add` | Dodawanie zadań, bez odczytu i modyfikacji. [1] |
| `data:read` | Odczyt tasks/projects/labels/filters; implikuje `user:read` według userinfo endpointu. [1, 2] |
| `data:read_write` | Odczyt/zapis; obejmuje `task:add` i `data:read`. [1] |
| `data:delete` | Usuwanie tasks/labels/filters. [1] |
| `project:delete` | Usuwanie projektów. [1] |
| `backups:read` | Lista backups bez MFA; sam download nadal wymaga `data:read_write`. [1] |

Szczegółowej macierzy wszystkich operacji dla sześciu nowszych scopes (`billing:*`, `user:*`, `workspaces:*`) nie wyprowadzałem z ich nazw. **UNVERIFIED** pozostaje pełna mapa scope→endpoint i ich implikacje poza jawnie opisaną relacją `data:read`→`user:read`. Metadane zasobu są szersze niż historyczna tabela przewodnika. [1, 2, 9]

Serwer autoryzacji `https://todoist.com/.well-known/oauth-authorization-server` reklamuje ponadto dokładnie poniższe 26 scopes innych rodzin, co daje **38 łącznie** z 12 wyżej. Nie przedstawiać ich wszystkich jako CRUD task scopes: [10]

```text
comms:channels:read
comms:channels:write
comms:channels:delete
comms:content:read
comms:content:write
comms:content:delete
comms:messages:read
comms:messages:write
comms:messages:delete
automations:automations:read
automations:automations:write
automations:automations:execute
automations:workspaces:read
automations:workspaces:write
automations:workspaces:execute
automations:connections:read
automations:connections:write
automations:connections:execute
automations:chat:read
automations:chat:write
automations:notifications:read
automations:notifications:write
automations:settings:read
automations:settings:write
automations:webhooks:read
automations:webhooks:write
```

- Nowe aplikacje: access token `expires_in: 3600`, refresh token rotation. Legacy compatibility może zwracać `315360000` i nie mieć refresh tokena. Włączenie refresh dla legacy aplikacji jest opisane jako nieodwracalne i niedziałające wstecz. Nie zakładać, że każdy OAuth token jest wieczny. [1]
- Powtórka zużytego refresh tokena w oknie **60 s** jest traktowana jako retry: ten sam access token, bez nowego `refresh_token` w odpowiedzi; poza oknem dokumentacja opisuje unieważnienie tokenów użytkownika/aplikacji. [1]
- Dynamic registration, client metadata document, PKCE są udokumentowane. Metadane serwera wskazują `S256`, grant types `authorization_code`, `refresh_token`, token endpoint auth methods `client_secret_basic`, `client_secret_post`, `none`. Nie zastępować klasycznego flow niezweryfikowaną listą domniemanych endpointów. [1, 10]
- Token management: `POST /access_tokens/migrate_personal_token`, `DELETE /access_tokens` oraz RFC 7009 `POST /revoke`. [1, 2]

#### 1.5. Pagination i limity requestów

| Klasa | Potwierdzony kontrakt | Zastrzeżenie |
|---|---|---|
| Typowe listy tasks/projects/sections/comments/labels/reminders/activities/templates | `cursor`, `limit`; zazwyczaj default 50, max 200, `results`, `next_cursor`; `null` kończy listę. [2] | Nie przyjmować, że wszystkie endpointy mają ten sam limit. |
| Workspace active/archived projects | default 100, max 500. [2] | Wyjątek od 50/200. |
| Workspace users | default 100. [2] | Maksimum niepotwierdzone w odczytanym opisie. |
| Sync przyrostowy | 1000 partial sync requests / użytkownika / 15 min. [1, indeks Request limits] | Full sync tylko na start; później incremental. |
| Sync pełny | 100 full sync requests / użytkownika / 15 min. [1, indeks Request limits] | Nie używać full sync jako pętli pollingowej. |
| Sync writes | maks. 100 komend / request; batch liczy się jako jeden request. [1, indeks Maximum Sync Commands] | Przed wysłaniem podzielić większą kolejkę. |
| ID-based batch endpoints | do 100 ID tego samego typu. [1, indeks Request limits] | Nie oznacza 100 dowolnych obiektów w jednym GET. |
| REST non-Sync | **UNVERIFIED** aktualny osobny limit i zakres współdzielenia budżetu. | Wtórne źródła powtarzają 1000/15 min, inne implementują 300/min albo historyczne 450/15 min. Nie podaję tego jako pewnego limitu v1. |
| OAuth DCR, token exchange, templates, upload | DCR rate limited per caller; część templates deklaruje 429 i 503. [1, 2] | Dokładne liczby i wspólne/separate buckets: UNVERIFIED. |

Kursor jest opaque; OpenAPI podaje wzorzec `^[0-9a-zA-Z_-]+\.[0-9a-zA-Z_-]+$`, wymaga zachowania pozostałych parametrów zapytania. Nie dekodować go ani nie generować samodzielnie. Paginacja activity również ma `cursor`/`next_cursor`; nie jest offset-based. [2]

#### 1.6. Sync, idempotencja i błędy

- `POST /sync`: `sync_token="*"` daje full sync, kolejne wywołania używają otrzymanego `sync_token`; `resource_types` to JSON array. Dostępne m.in. `items`, `projects`, `sections`, `notes`, `labels`, `filters`, `reminders`, `reminders_location`, `user`, `stats`, `workspaces`, `workspace_filters`, `view_options`, `project_view_options_defaults`, `user_item_orders`, `user_plan_limits`; `all` i wykluczanie prefiksem `-`. Nie mylić REST `tasks/comments` z Sync `items/notes`. [1]
- `commands`: tablica `{type, args, uuid, temp_id?}`. UUID identyfikuje komendę; serwer nie wykonuje ponownie wcześniej wykonanej komendy z tym samym UUID. `temp_id_mapping` pozwala połączyć operacje na nowo tworzonych obiektach w jednym batchu. `sync_status` rozstrzyga wynik **każdej** komendy, więc HTTP 200 nie oznacza sukcesu wszystkich zapisów. [1]
- REST `X-Request-Id`: oficjalny przykład `POST /comments` zawiera `X-Request-Id: $(uuidgen)`; oficjalny SDK zarządza nim sam i blokuje nadpisanie przez custom headers. To potwierdza obecność mechanizmu, ale nie jego pełny kontrakt replay. **UNVERIFIED**: TTL deduplikacji, scope klucza, zachowanie przy zmianie body, cache błędów, status/payload przy duplikacie. [2, 8]
- Standardowe pola błędu: `error_tag`, `error_code`, `error`, `http_code`, `error_extra`. W `error_extra` mogą być `retry_after`, `event_id`, `argument`, `explanation`, `max_count`, `project_id`, `section_id`, `workspace_id`. Dokumentowany przykład 401: `UNAUTHORIZED`, kod `477`, `Retry-After: 3`, `WWW-Authenticate: Bearer error="invalid_token"`. [1]
- Sync status: `"ok"` albo obiekt błędu pod UUID; `http_code` wewnątrz nie zawsze odpowiada statusowi REST dla tej samej sytuacji. Nie retryować niezmienionego terminalnego invalid input / missing object. Dla 429 respektować backoff, ale `retry_after` może wystąpić też w innych klasach błędów. [1]
- OAuth ma również inny kształt błędów, np. `{"error":"bad_authorization_code"}`, `incorrect_application_credentials`, `invalid_grant`, `invalid_scope`. Nie zakładać jednego parsera payloadu dla resource API i token exchange. [1]

#### 1.7. Activity, ukończone zadania, uploady i szablony

- `/activities`: filtry m.in. `object_type`, `object_id`, `parent_project_id`, `parent_item_id`, `include_parent_object`, `include_child_objects`, `initiator_id`, `initiator_id_null`, `event_type`, `object_event_types`, `workspace_id`, `date_from`, `date_to`, `annotate_notes`, `annotate_parents`. `date_to` exclusive; `ensure_last_state` deprecated. `object_event_types` może mieć np. `item:deleted`, `item:`, `:deleted`. **To filtry activity, nie dowód istnienia takich samych eventów webhook.** [2]
- Completed by completion date: zakres do 3 miesięcy / request; by due date: do 6 tygodni. Pełna historia nie oznacza jednego nielimitowanego requestu. Uwzględnić porcjowanie zakresów i paginację. [2]
- Upload i attachment są publicznie dostępne: wgrać plik przez `/uploads`, następnie utworzyć komentarz z `attachment` zawierającym np. `resource_type`, `file_url`, `file_type`, `file_name`. Response komentarza nazywa to `file_attachment`. Nie utożsamiać uploadu z automatycznym utworzeniem komentarza. [2]
- Templates obsługują odkrywanie, preview, zapis własnego, edycję, plik CSV, URL eksportu oraz import do nowego/istniejącego projektu. Zapisane ID mogą mieć prefiks `UT_`. [2]

#### 1.8. Webhooks — lista i ograniczenia

Zestaw **25 zdarzeń** jest zgodny z odczytanym aktualnym zestawieniem Hookdeck; wybrane grupy/zdarzenia potwierdza również indeks oficjalnej dokumentacji. Całej tabeli oficjalnej nie udało się pobrać bez obcięcia strony. Dlatego **kompletność listy wobec aktualnego źródła primary jest UNVERIFIED**, choć lista jest jawnie udokumentowana we wtórnym źródle, a nie wygenerowana z kombinacji nazw. [1, 30]

| Obiekt | Dokładne event names |
|---|---|
| Task | `item:added`, `item:updated`, `item:deleted`, `item:completed`, `item:uncompleted` |
| Comment | `note:added`, `note:updated`, `note:deleted` |
| Project | `project:added`, `project:updated`, `project:deleted`, `project:archived`, `project:unarchived` |
| Section | `section:added`, `section:updated`, `section:deleted`, `section:archived`, `section:unarchived` |
| Label | `label:added`, `label:updated`, `label:deleted` |
| Filter | `filter:added`, `filter:updated`, `filter:deleted` |
| Reminder | `reminder:fired` |

Wszystkie wiersze: [30], częściowe potwierdzenie [1]. Nie dopisuję `project:shared`, `project:left` ani `section:moved` na podstawie samej listy typów activity.

- Nagłówki: `User-Agent: Todoist-Webhooks`, `X-Todoist-Hmac-SHA256`, `X-Todoist-Delivery-ID`. Podpis to base64 HMAC-SHA256 z surowego body, klucz `client_secret` aplikacji. ID dostarczenia pozostaje takie samo przy ponowieniu. [1, 30]
- Payload: `event_name`, `user_id`, `event_data`, ewentualne `event_data_extra`, `initiator`, `version`, `triggered_at`. Nie traktować ID obiektu jako dedupe key dla wielu różnych zdarzeń. [30]
- Webhooki własnego konta autora aplikacji nie startują automatycznie: trzeba przejść OAuth własnej aplikacji. Personal token sam nie zastępuje tego kroku. [1, 30]
- Według aktualnego opracowania: sukces wymaga **HTTP 200**, retry po **15 min**, maksymalnie **3 razy**; brak gwarancji kolejności i kompletności. Liczb retry nie zweryfikowałem w pełnej tabeli primary — traktować jako wtórny opis kontraktu, nie zmierzoną własność. [30]
- Recurring completion bywa `item:updated` z `event_data_extra.update_intent="item_completed"`, a nie wyłącznie `item:completed`. Publiczny case Make pokazuje realny skutek pominięcia tej różnicy. [30, 32]

#### 1.9. Co API potrafi, czego nie potwierdzono, a co jest rzeczywistą luką

| Podejrzenie luki | Wynik weryfikacji |
|---|---|
| „Brak API attachments” | **Nieprawda dla publicznego v1**: upload + attachment w komentarzu są opisane. [2] |
| „Brak reordering” | **Nieprawda**: Sync `item_update` z `order_key`, analogiczne dla section/project/label/filter; Today/Upcoming przez `user_item_order_update`. Legacy `item_reorder`, `section_reorder`, `day_orders` są stopniowo zastępowane. [1, indeks ordering] |
| „Nie można ustawić widoku przez API” | Zbyt mocne: `view_options_set`, `view_options_delete`, `project_view_options_defaults_set`, `project.view_style` są opisane. [1] |
| „Każdy uczestnik ma niezależny layout projektu” | **Niejednoznaczne**: API opisuje per-user view options i defaults, ale jednocześnie mówi, że project `view_style` ma pierwszeństwo; PVOD ma pierwszeństwo przed legacy `view_style`. Help boards mówi, że layout syncuje wszystkim. Wymaga testu precedence. [1, 38] |
| „Są natywne dowolne pola zadania” | Niepotwierdzone. REST task create/update/response nie ma udokumentowanego `custom_fields`/dowolnej task metadata map. `property_settings` to konfiguracja widoku, z tolerancją nieznanych IDs/atrybutów, nie kontrakt wartości pól zadania. [1, 2, 19] |
| Completed tasks w `/tasks/filter` | Nie; język filtrów opisuje aktywne zadania, nie query ukończonych. Completed mają osobne endpointy/UI. [2, 6, 35] |
| Wieloczęściowy query `a, b` w REST filter | Nieobsługiwany przez `/tasks/filter`, choć działa jako podział list w filtrach UI. [2, 6] |
| Filtrowanie komentarzy | Help filtrów mówi, że nie da się filtrować po obecności ani treści komentarzy. [6] |
| Resource-scoped personal tokens | Niepotwierdzone w publicznym kontrakcie; OAuth scopes są znacznie szersze niż pojedynczy projekt. [1, 9] |
| Scruma jako first-class modelu | Sprints, story points, burndown, WIP policies nie są opisane w zbadanych referencjach views/tasks. To **potencjalne rozszerzenie Taskoid**, nie zweryfikowana funkcja do skopiowania. [2, 19, 38] |

`order_key` jest fractional-index string, porównywany leksykograficznie, może być `null` dla danych jeszcze nieprzeniesionych. Backend może skorygować kolizję; klient ma przyjąć zwróconą wartość. `property_settings` ma patch semantics (merge obiektów, replace tablic, `null` usuwa), a stan po merge ponad **32 KiB** jest ignorowany. [1]

### 2. Inwentarz funkcji produktu

#### 2.1. Struktura, podstawowe pola i współpraca

- Projekty: osobiste i team; archiwizacja/unarchive, nazwa, kolor/ikona, favorites, opisy i widok. **Subprojekty osobiste: trzy poziomy wcięcia**, czyli root plus maksymalnie trzy kolejne poziomy. Zespołowe projekty są płaskie; do grupowania służą folders. Sekcje są grupowaniem w projekcie i kolumnami board. [1, 2, 12, 22, 38]
- **Podzadania: cztery poziomy wcięcia**, czyli parent plus maksymalnie cztery poziomy descendants. Podzadania liczą się do limitu 300 aktywnych zadań projektu. Przeciąganie w celu zmiany zagnieżdżenia wymaga projektu w list layout bez sortowania/groupingu; nie działa jako indent operation w Today/Upcoming/filters/labels. [5, 13]
- Priorytety UI: `p1` czerwony, `p2` pomarańczowy, `p3` niebieski, `p4` bez priorytetu; p1 najwyższy. Priorytet można wpisać jako `p1` w Quick Add. API ma opisany wyżej konflikt mapowania liczb. [22; kierunek mapowania API: 2]
- Etykiety osobiste/shared, wiele etykiet na zadaniu, cross-project labels views, favorites; limit 500 na konto i 100 na zadanie. [2, 3, 5, 6]
- Udostępnianie projektu, zapraszanie po email, przypisanie zadania do **jednej osoby**, komentarze/mentions/notifications, project/task activity. Team role: Admin, Member, Guest; gość ma dostęp tylko do zaproszonych projektów. Nie mylić roli workspace z dodatkowymi rolami uprawnień projektu ujawnionymi w API. [1, 2, 22, 37]
- Udostępnienie parent project nie jest tu traktowane jako dowód dziedziczenia dostępu do subprojektów. Dokładna semantyka inheritance wymaga osobnego testu/artykłu — UNVERIFIED w tej jednostce. [12]

#### 2.2. Planowanie: date, deadline, duration, recurrence, Quick Add

- **Date**: kiedy planujesz pracę; może zawierać czas. **Deadline**: najpóźniejszy dzień zakończenia, jednorazowy/fixed, Pro/Business. Można mieć oba na jednym zadaniu; `{next Friday}` ustawia deadline. Nie ma recurring deadlines jako osobnego, automatycznie powtarzającego się pola. [16, 22]
- **Duration**: oszacowanie pracy, Pro/Business; można dodać bez date/time. NLP: `Write paper for 1h`, `Today 21:00 for 2h`, `Every Monday at 16:00 for 1h15m`, także zakres `9:30-10:00`. Picker limit 24 h; wielodniowe planowanie nie jest zwykłą funkcją UI. API może mieć `day` i >24 h. Glossary nadal zawiera starsze wymaganie date+time, dlatego nowszy artykuł duration i changelog mają pierwszeństwo. [2, 7, 15, 22]
- **Start date** w sensie ukrywania zadania do określonego momentu: artykuł duration mówi, że nie jest wspierany. Nie mylić scheduled date/time z osobnym polem aktywacji `start_at`. [15]
- NLP Quick Add rozpoznaje daty/czasy i recurrence, projekty `#Project`, sekcje `/Section`, label token, `p1`–`p4`, assignee `+Name`, deadline `{...}`, reminder `!...`, opis po ` // `. Dokładnie opisany request `POST /tasks/quick` ma również `note`, `reminder`, `auto_reminder`, `meta`. [2]
- **Uwaga tokeny etykiet**: spec Quick Add nadal pokazuje `@label`; nowszy artykuł filtrów używa `%label` i zapowiada wycofanie `@` w filtrach. Nie zakładam automatycznie identycznego terminu migracji dla wszystkich parserów i interfejsów. [2, 6]
- Daty natural-language można wyłączyć; w iOS Shortcuts pole Task Name **nie parsuje** dat i atrybutów — trzeba użyć osobnych pól akcji. [22, 24]

**Udokumentowana składnia recurrence, nie formalny EBNF:** [14]

| Rodzina | Przykłady / zachowanie |
|---|---|
| Stałe interwały | `every day`, `daily`, `every weekday`, `every workday`, `every week`, `weekly`, `every month`, `every year`, `every quarter` |
| Interwał N | `every 3 months`, `every other day`, `every other fri`, `every 3 workday` |
| Od ukończenia | `every! 3 months`, `every! 3 hours`; `after N days` konwertowane do completion-based |
| Wiele dni / dat | `every mon, fri`, `ev 2, 15, 27`, `every 14 jan, 14 apr, 15 jun, 15 sep` |
| Pozycja w miesiącu | `every last workday at 3pm`, `every 1st wed jan, 3rd thu jul` |
| Godzina | `every mon, fri at 20:00`, `every fri at noon`, `every 12 hours starting at 9pm` |
| Początek | `everyday starting on aug 3`, `everyday from aug 3`, `every 2 weeks starting 3 January` |
| Koniec | `everyday until aug 3`, `everyday ending aug 3`, `everyday for 3 weeks`, `everyday from 10 May until 20 May` |
| Skróty | `ev` dla `every`, obsługiwane wybrane nazwy świąt |

`every` bazuje na harmonogramie; `every!` na faktycznej dacie completion. Zaległe wystąpienia przesuwane są do przyszłości zamiast tworzenia backlogu wszystkich pominiętych instancji. Brak składania dwóch `every` w jednym zadaniu, odmiennych godzin dla poszczególnych dni w jednej regule, ogólnego `every day except ...`; trzeba rozbić zadania lub wyliczyć dni. Liczby powtórzeń typu „N razy” nie potwierdzono; są końce date/duration-based. Recurring może resetować podzadania. [13, 14]

#### 2.3. Filtry: operatory, udokumentowana gramatyka i 15 zapytań

**Ważne:** help opisuje język przykładami i tabelami, nie publikuje kompletnej formalnej gramatyki BNF/EBNF. Poniższe to zapis udokumentowanych konstrukcji; nie twierdzę, że znam parser, pełną kolejność precedencji ani wszystkie edge cases. Parentheses są wykonywane najpierw. [6]

| Operator | Znaczenie |
|---|---|
| `&` | AND |
| `\|` | OR |
| `!` | NOT |
| `(...)` | Grupowanie / pierwszeństwo |
| `,` | Oddzielne listy wyników w jednym filtrze UI, nie zwykła unia |
| `*` | Wildcard dla wspieranych nazw/tekstów |
| `\` | Escapowanie znaków specjalnych i spacji w nazwach |
| `%name` | Etykieta według aktualnego help; `@` przejściowo działa |
| `#Name` / `##Name` | Projekt / projekt i jego subprojekty; `##` także folders |
| `/Name` | Sekcja |

Wszystkie operatory: [6].

**Predykaty i formy udokumentowane:** [6]

- Treść: `search: <text>`; wiele słów musi pasować, kolejność nie jest wymagana.
- Hierarchia: `subtask`, `!subtask`.
- Scheduled date: `date: X`, `date before: X`, `date after: X`, `no date`, `!no date`, `no time`, `!no time`.
- Deadline: `deadline: X`, `deadline before: X`, `deadline after: X`, `no deadline`.
- Due (date z fallbackiem do deadline według bieżącego artykułu): `due: X`, `due before: X`, `due after: X`, także bare date, np. `Jan 3`; `N days`, `next N days`, `overdue`, `over due`, `od`, `recurring`, `!recurring`.
- Priorytet: `p1`, `p2`, `p3`, `p4`, `No priority` = p4.
- Labels: `%name`, `no labels`.
- Project/section: `#Project`, `##Project`, `/Section`, `!/*` = bez sekcji.
- Workspace: `workspace: Name`.
- Utworzenie: `created: X`, `created before: X`, `created after: X`.
- Ludzie: `assigned to: X`, `assigned by: X`, `added by: X`, `assigned`, `shared`; X może być nazwą, email, `me`, `others`; brak `assigned to: nobody`, użyć `!assigned`.
- Pozostałe: `view all`, `uncompletable`.
- Daty X: daty bezwzględne, nazwy dni, `today`, `tomorrow`, `yesterday`, `next week`, `+4 hours`, `-365 days`, `in 7 days`, `1 week after next week`, `8 days after sunday`, `today at 2pm`.

**15 przykładowych queries zgodnych z dokumentacją:** [6]

```text
1. (today | overdue) & #Work
2. today & %email
3. search: Meeting & today
4. date: yesterday, today
5. !no date & !no time
6. deadline after: yesterday & deadline before: in 7 days
7. deadline before: today
8. (due: next week | due after: next week) & due before: 1 week after next week
9. due before: +4 hours
10. (p1 | p2) & 14 days
11. ##School & !#Science
12. #Work & /Meetings
13. created before: -365 days
14. shared & !assigned
15. (assigned to: Denise | assigned to: Carol) & (due after: sunday & due before: 8 days after sunday) & %Todoist
```

Ograniczenia: aktywne zadania, bez comments i completed query; query odświeża się przy otwarciu, nie jako ciągły timer; rename projektu może zepsuć filtr po nazwie; limit query 1024 znaki i nazwy filtra 60. Help filtrów twierdzi, że parent i child nie występują razem w list/mobile, ale changelog i nowy help subtasks opisują inline previews w listach — ten konkretny fragment help jest niezsynchronizowany z nowszym zachowaniem. Filter Assist generuje filtry z opisu po angielsku/hiszpańsku. [5–7, 13]

#### 2.4. Reminders, komentarze, pliki i szablony

- Reminders: automatic (zadanie ma datę i czas), custom absolutne i względne, recurring, location przy wejściu/wyjściu. Kanały: desktop notification, mobile push, email. Quick Add skróty `!30m`, `!2h30m`, `!1hb`, `!30mb`, `!later`, `!tomorrow`, `!Mon 9am`, `!every sat 9am`; wiele przypomnień i skróty `!` są opisywane jako paid. [17]
- **Zmiana/rozbieżność planów**: pricing mówi task reminders na wszystkich planach i custom reminders tylko paid; help z **2026-11-09** mówi o jednym custom reminder szerzej i wielu na Pro/Business. Urgent help mówi single reminder na Beginner, multiple na paid. Nie zamieniam tego na kategoryczne „free nie ma żadnych przypomnień”. [3, 5, 17, 18]
- Urgent: iOS 26+ i Android, nie web/desktop, alarm przełamujący Silent/Focus/DND, tylko jeden wybrany device, tylko time-based, nie location. Android standalone recurring urgent nieobsługiwane; iOS ma warunki uprawnień Alarms i background sync. [18]
- Komentarze przy zadaniu i projekcie, mentions `@`, wybór osób Notify, upload lub zdjęcie/audio; kolejność chronologiczna bez ręcznego sortowania. Tylko autor może usunąć własny komentarz. Limit tekstu 15 000 znaków, jeden attachment / comment, 5 MB Beginner i 100 MB paid dla uploadów. [3, 5, 37]
- Formatów plików jest szeroka lista (m.in. PDF, obrazy, Office, CSV, tekst, JSON, ZIP, audio/video). Publiczne REST ma reakcje emoji. Nie potwierdzono spójnej dokumentacji nagrywania audio na macOS: ogólny help sugeruje microphone, osobny wynik oficjalnego help mówi, że macOS recording nie jest wspierany; do odrębnego sprawdzenia. [2, 37]
- Templates: gotowe i własne, personal/team, kopiowanie tasks/subtasks/sections, dates/priorities/labels/comments/attachments, team assignees; limit **100 templates**. CSV upload/edit na desktop/web, używanie na mobile. Zmiany szablonu nie aktualizują już utworzonych projektów. Paid fields mogą zostać odrzucone przy imporcie na free. [2, 5, 21]
- Team templates: creator/admin edit/delete; tylko creator zmienia Access; guests nie dostają dostępu przez sam link. Help dopuszcza sharing w free team, choć pricing wyróżnia shared templates w Business — oznaczyć jako rozbieżność marketing vs help, nie wyciągać samodzielnie nowego paywalla. [3, 21]

#### 2.5. Widoki, historia i productivity

- Inbox do szybkiego zbierania, Today i Upcoming jako główne widoki dat, osobne label/filter/project views. Deadline-only tasks są uwzględniane w aktualizowanych widokach Today; changelog z 2026-11-05 wymienia doprowadzenie tego do zgodności na Android/Wear. [7, 22]
- List i board; sekcje to kolumny board, istnieje `No Section`; przeciąganie zadań między sekcjami i zmiana kolejności. Board działa także w Today/filters/labels; Upcoming board nie jest dostępne na iOS/Android według bieżącego help. Layout projektu synchronizuje się współpracownikom. Druk board przechodzi na listę. [38]
- Calendar: paid weekly/monthly, time-blocking i resize duration, projekty/Today/Upcoming/labels/filters. Calendar layout to nie to samo co darmowa Calendar integration. [15, 20, 22]
- Table: Pro/Business, web/macOS/Windows; mobile fallback list. Kolumny: obowiązkowa `Task` oraz `Assignee`, `Created by`, `Created`, `Description`, `Date`, `Deadline`, `Priority`, `Project`, `Labels`; task details: comments/reminders/subtasks. Można pokazać/ukryć/przestawić kolumny. Brak sortowania po Description/Created by/Labels; comments nie dodaje się inline. [19]
- Widoczność completed: projekty, Today, Upcoming i Reporting. Completed search nie dopasowuje etykiet; filtr query nie może zawierać completed. Recurring completion jest historią wystąpień jednego zadania; nie da się po prostu uncomplete historycznego wystąpienia jak zwykłego zadania. Reporting nie pozwala edytować/uncomplete bez wejścia do projektu. [35]
- Reporting (dawniej Activity Log): account/project/task scope, presety All activity, My completed tasks, My favorites, Recently added tasks, Recently completed tasks; filtry projekt/osoba/event/workspace/date range (mobile ma mniej). Export Markdown tylko desktop/web i **tylko załadowane w widoku wpisy**. Beginner 7 dni, paid full. Nie można edytować/usuwać pojedynczych wpisów. [34, 35]
- **Activity inventory jest niespójne**: help Reporting nadal wyklucza zmiany labels/projects, podczas gdy changelog 2026 opisuje nowe typy zdarzeń i lifecycle projektu, a API `activities` ma typy project/item/note/section. Nie spłaszczać tego do pewnej jednej listy wszystkich zdarzeń UI+API. [2, 7, 34]
- Karma/productivity na wszystkich planach: cele dzienne/tygodniowe (default **5 / 25**), suma ukończonych, current/longest streak, zestawienie 7 dni / 4 tygodni, kolor wg projektu, punkty i poziomy Karma, off days, vacation mode, wyłączanie Karma. Cele i gamifikacja są funkcją osobistą, nie mechanizmem weryfikacji pracy agenta. [22, 36]

#### 2.6. Calendar integration i Apple Calendar

- Bezpośrednie providers: **Google Calendar i Outlook Calendar**, nie bezpośrednie iCloud. Beginner/Pro Legacy jeden account, Pro/Business do **3 kont na web/desktop**, mobile według help nadal jedno naraz. Task sync trafia do jednego konta naraz. [20]
- Events calendar→Todoist są wyświetlane w Today/Upcoming, read-only; kliknięcie otwiera kalendarz. Nie są automatycznie tworzone jako zadania; nie trafiają do Inbox/widgets/digest. [20]
- Optional task sync tworzy kalendarz `Todoist`; mapuje nazwę, date, time/duration. Edycja zsynchronizowanego eventu może zmienić zadanie, ale nowy zwykły event nie tworzy taska. Personal tasks i zadania przypisane użytkownikowi; all-day sync ma osobny toggle. Deadline nie jest opisany jako pole napędzające sync. [20]
- Limity recurrence: `every!` i część złożonych wzorców nie mapują się natywnie na providers; tworzone są pojedyncze wydarzenia wystąpień. Zmiana pojedynczego wystąpienia i reguły custom nie zawsze syncują w obie strony. Odłączenie/switch task sync może wyczyścić kalendarz `Todoist`, także dodane tam ręcznie eventy. [20]
- iCal feed działa na wszystkich planach jako **one-way Todoist→calendar** (Apple/Google/Outlook), account-wide albo per-project. Completed są usuwane, recurring pokazuje pierwsze **7 wystąpień**, refresh zależy od klienta: od 5 min do raz dziennie. To nie natywny two-way iCloud sync. [39]

### 3. Platform coverage i Apple ecosystem

| Platforma | Potwierdzona powierzchnia | Ograniczenia / uwagi |
|---|---|---|
| Web | Pełny produkt web, wszystkie cztery layouts z plan gating, eksport Reporting/templates. [19, 21, 34, 38] | Nie ma dowodu, że architektura aplikacji web odpowiada natywnym klientom Taskoid. |
| macOS | Dedykowana dystrybucja, widgets od Sonoma 14, deeplinki, desktop layouts. [1, 19, 23, 27] | Siri integracja z help iOS nie działa na macOS; widget ma ograniczone ustawienia. Minimum OS samej aplikacji i jej wewnętrzny stack: UNVERIFIED. |
| iOS / iPadOS | Dedykowane aplikacje, home/lock widgets, Shortcuts, Siri, share sheet. [23–27, 37] | Table fallback list; część ustawień i export tylko web/desktop. Minimalny OS całej aplikacji: UNVERIFIED. |
| Apple Watch | Add task keyboard/dictation, dates, complete, complications. [26] | App wymaga bliskości urządzenia Apple do aktualizacji; brak standalone offline workflow w odczytanym help; minimum watchOS niepodane. |
| Pozostałe | Windows, Linux, Android, Wear OS, browser extensions/email add-ons są na oficjalnej stronie pobierania. [27] | Nie są wymaganym targetem Taskoid w tym zadaniu; nie oznacza to zgody na rozszerzenie platform. |

**Widgets — konkretne typy:** [23]

- iOS Home Screen: **Tasks** small/medium/large; **Productivity** medium; **Add Task** small. Tasks można ustawić na Today/Upcoming/project/filter/label; Add Task może prefillować name/project/section/date/priority/label.
- iOS Lock Screen: **Tasks**, **Today's Progress**, **Next Task**, **Add Task**, **Task Goal**, **Productivity**.
- iPadOS: Tasks, Add Task, Productivity.
- Interaktywne completion: medium/large Tasks na iOS 17+, Tasks na iPadOS 17+.
- macOS Sonoma 14+: widget przeglądu zadań, kliknięcie otwiera aplikację; dokumentacja pozwala zmieniać tylko rozmiar.
- Refresh może trwać **do 15 min**; otwarcie aplikacji wymusza sync. Changelog dodaje Ramble button do medium+ iOS task-list widgets we wrześniu 2026. [7, 23]

**Apple Watch complications:** Utilitarian Large = next task; Graphic Rectangular = next task + today/overdue counts; Graphic Circular, Graphic Bezel, Graphic Corner = % ukończenia Today. Dictation w aplikacji watch nie oznacza integracji Siri z Todoist na watch. [25, 26]

**Shortcuts:** oficjalnie opisane `Create Task` z name/due/project/priority/labels i `Ask Each Time`; Wind Down: Open Todoist, Open Upcoming, Add Task, Open Today. Działają triggers Siri/Share Sheet/automation. Task Name nie parsuje dat. Help ostrzega o otwieraniu aplikacji zamiast background execution, ale changelog 2026-10-22 mówi, że actions create task/project/section potwierdzają się cicho; pełna aktualna lista App Intents i macOS coverage pozostają UNVERIFIED. [7, 24]

**Siri:** classic iOS dodaje/pokazuje zadania i rozpoznaje projekt jako „list”; nowe Siri AI w help z 2026-10-30 opisuje iOS 27+ beta, sprzęt/region requirements, create/edit/complete/delete tasks, projekty/sekcje i screen awareness. Nie potrafi reopen completed. Help wyraźnie wyklucza macOS, Apple Watch, CarPlay. Nie traktować opisanej bety jako działania na każdym iPhonie. [25]

**Deeplinki dokumentowane na oficjalnej stronie:** [1, indeks URL schemes]

```text
todoist://
todoist://today
todoist://project?id={id}
todoist://label?id={id}
todoist://filter?id={id}
todoist://filters
todoist://filters-labels
todoist://task?id={id}
todoist://addtask?content=...&date=tomorrow&priority=4
todoist://openquickadd
todoist://search?query=...
```

`addtask` **nie zapisuje automatycznie** — otwiera prefilled composer. Parametry kodować percent-encoding. `search` jest opisany osobno dla desktop i Android; nie potwierdzono identycznego wsparcia wszystkich tras na iOS. Różnice mobile/desktop i pełna lista optional params `openquickadd` pozostają UNVERIFIED. Nie kopiować przykładowej liczby `priority=4` jako dowodu mapowania API/UI.

### 4. Udokumentowane problemy, ograniczenia i roadmap

Poniższe to konkretne obserwacje z datą, nie twierdzenie, że każda usterka nadal trwa. Fora odróżniam od gwarancji kontraktu producenta.

| Data / źródło | Zgłoszenie lub zmiana | Wniosek dla agent-native produktu |
|---|---|---|
| 2025-12-04; oficjalny komunikat [11] | Shutdown REST v2 / Sync v9 na 2026-02-10, brownouty przed terminem. | Stabilna wersja, deprecation policy, migracje SDK i testy kompatybilności. |
| 2025-12-04, 12-14, 12-26; Drafts [31] | Migracja w Drafts 49; custom scripts wymagają zmian; Quick Add nie tworzy default reminders bez `auto_reminder:true`. Directory action poprawiono, custom scripts pozostają do zmiany. | Jawne defaulty, bez cichych zmian side effects; test „agent dodał task z czasem → reminder powstał?”. |
| 2026-10-11, zamknięte 10-20; mirrormere [33] | Klient czytał tylko pierwsze 50 projects/sections/tasks, ignorując `next_cursor`. | To błąd klienta, nie serwera Todoist. SDK musi mieć bezpieczne iterate-all oraz test >1 strony. |
| 2026-10-31–11-03; Make [32] | Completion nie odpalał scenariusza przy złych subskrypcjach. Nowy webhook z `item:completed` rozwiązał problem; recurring wymaga rozpoznania update_intent. | Narzędzia agentowe nie powinny maskować completion pod generic update bez czytelnego intent. |
| 2026-10-08; changelog [7] | Dodawanie ponad limit przez paste/drag/Siri/Shortcuts/Watch wcześniej cicho nie syncowało; dodano informację o limicie. | Jawny błąd limitu, brak udawanego sukcesu, durable offline queue. |
| 2026-10-01 / 10-15; changelog [7] | Duration bez daty; subtasks inline w board/list. | Starsze benchmarki parity i fragmenty help są już nieaktualne. |
| 2026-11-05; changelog [7] | Unsupported repeat rules dostały warning zamiast cichego odrzucenia daty. | Parser z structured errors, never silent coercion. |
| 2026-11-05; urgent help [18] | Background sync iOS niegwarantowany; reminder dodany na innym urządzeniu tuż przed terminem może nie odpalić. | Rozdzielić serwerowe schedule/delivery od OS-local alarm, monitorować delivery. |
| 2026-11-06; filters help [6] | Rename projektu może złamać filtr po nazwie; query nie obejmuje completed/comments. | AST powinno wiązać stabilne ID i mieć jawny execution scope. |
| 2026-11-04; Reporting help [34] | Export obejmuje tylko załadowane entries; nie odtwarza skasowanego projektu. | Eksport server-side z zakresem i licznikiem, prawdziwy backup/restore. |

**Roadmap:** zweryfikowałem oficjalny changelog jako źródło tego, co wyszło. W wykonanych zapytaniach nie uzyskałem oficjalnego, publicznego dokumentu z wiążącymi terminami custom fields/Scrum/future API. Nie wyciągam z tego globalnego wniosku „Todoist nie ma roadmap”. Roadmap przyszłych funkcji: **UNVERIFIED**. [7]

**Reddit:** kilka zapytań ukierunkowanych na r/todoist nie dostarczyło wiarygodnych konkretnych wątków z datą dla tych tez. Zamiast fabrykować cytaty użyłem datowanych forów Drafts i Make oraz GitHub issue. Pokrycie Reddit jest **UNVERIFIED**, nie stanowi luki w dowodach już przypisanych innym źródłom. [31–33]

## Comparison tables (where applicable)

### A. Ceny publiczne — USD i PLN

| Plan | USD monthly billing | USD annual billing | PLN monthly billing | PLN annual billing |
|---|---:|---:|---:|---:|
| Beginner | $0 | $0 | plan bezpłatny | plan bezpłatny |
| Pro | $7 / miesiąc | $60 / rok, komunikowane $5 / miesiąc | 24 zł / miesiąc | 228 zł / rok |
| Business | $10 / użytkownika / miesiąc | $96 / użytkownika / rok, komunikowane $8 / miesiąc | 34 zł / użytkownika / miesiąc | 320 zł / użytkownika / rok |

Źródła i dostęp: [3, 28, 29], 2026-11-09. Business na pricing ma dopisek **plus local tax**. Tabele PLN to opublikowane oficjalne stawki, **nie przeliczenie kursowe**. FAQ uprzedza o regional/localized pricing, m.in. Polska, i różnicach kanału zakupu/legacy. Polska wersja strony pricing podczas fetch nadal pokazywała USD; PLN ustaliłem z oficjalnych osobnych artykułów cenowych. Faktycznej kwoty z VAT dla konta właściciela i store checkout nie sprawdzano. [4, 28, 29]

Pro Legacy pozostaje osobną kategorią: ciągłość subskrypcji sprzed czerwca 2022 lub określone App Store subscriptions; nie ma wszystkich nowszych funkcji Pro, np. table layout. Nie mieszać historycznych $4/$48 i $6/$72 z aktualnym cennikiem dla nowego zakupu. [19, 28, 29]

### B. Plany i limity

| Obszar | Beginner | Pro | Business | Źródło / zastrzeżenie |
|---|---|---|---|---|
| Personal projects | 5 | 300 | 300 / member | [3, 5] |
| People / personal project | 5 | 5 | 5 | [3, 5] |
| Personal custom filters | 3 | 150 | 150 / member | [3, 5] |
| Active team projects | 5 w free team | Plan osobisty; free team limits nie są Business | do 500 | [5] |
| People / team project | 250 | zależne od team plan | 250 | [5] |
| Team filters | 3 | zależne od team plan | 150 | [5] |
| File upload | 5 MB | 100 MB | 100 MB | [3]; team comment limits potwierdza [5] |
| Email attachment | 5 MB | 25 MB | dokładny personal/email limit niepotwierdzony tu osobno | [5] |
| Reporting/activity history | 7 dni | Full | Full | [3, 5, 34] |
| Automatic reminders | 700 | 700, auto+custom razem | odrębny team limit niepodany | [5] |
| Custom reminders | pricing: nie; help: single reminder szerzej | multiple | multiple | Konflikt [3, 5, 17, 18] |
| List / board | Tak | Tak | Tak | [3, 38]; dokładny zakres team/personal w pricing jest opisany niesymetrycznie |
| Calendar layout | Nie | Tak | Tak | [3, 20] |
| Table layout | Nie | Tak | Tak | [3, 19]; desktop/web |
| Duration / deadline | Nie | Tak | Tak | [3, 15, 16] |
| Auto backups | Nie | Tak | Tak | [3] |
| Themes | 4 | 8 | 8 | [3] |
| Task Capture Assist + Ramble | 10 sessions/mies. wspólnie | unlimited, fair use | unlimited, fair use | [5]; Pro Legacy 10 |
| Task Assist / Email Assist | Nie | Tak | Tak | [3] |
| Filter Assist | Tak wg pricing | Tak | Tak | [3] |
| Roles / centralized billing / team activity / folders | Free team ma ograniczoną warstwę zespołu | nie zastępuje Business | Pakiet Business | [3, 5] |

**Members/guests — konflikt liczbowy:** pricing wymienia 1000 team members i 1000 team guests; aktualny usage help mówi **1000 members including guests**, free workspace **1000 admins, max 5 guests**. Nie projektować limitem 2000 osób na podstawie marketingowej sumy. [3, 5]

### C. Wspólne ograniczenia niezależne od płatnego planu

| Parametr | Limit |
|---|---:|
| Active tasks / project, w tym subtasks i recurring | 300 |
| Sections / project | 20 |
| Total active projects personal + team | 500 |
| Labels / account | 500 |
| Labels / task | 100 |
| Attachments / comment | 1 |
| Templates | 100 |
| Task name | 500 znaków |
| Task description | 16 383 znaki |
| Date string | 150 znaków |
| Section name | 2048 znaków |
| Project name | 120 znaków |
| Filter name | 60 znaków |
| Filter query | 1024 znaki |
| Label name | 60 znaków |
| Comment text | 15 000 znaków |
| Avatar | 4 MB |

Wszystkie limity w tabeli: [5], dostęp 2026-11-09. To nie jest limit całej historii ukończonych zadań. Paid plan nie znosi limitu 300 aktywnych zadań w jednym projekcie.

### D. Decyzje parity dla Taskoid

| Obszar | Todoist benchmark | Decyzja rekomendowana dla Taskoid |
|---|---|---|
| API | REST + Sync, szerokie OAuth scopes | API i klient agenta jako first-class; scoped token per agent/project/action, nie wspólny master token. |
| Model zadania | Date/deadline/duration/recurrence/hierarchy | Oddzielne typy i null semantics; nie spłaszczać do jednego dueAt. |
| Views | List/board/calendar/table, ograniczenia mobile | Jeden model i query engine, osobne persisted view preferences; table nie odkładać jako „Todoist nie ma”. |
| Ordering | Fractional order keys | Stabilna kolejność między klientami; concurrency tests, nie całe tablice nadpisujące porządek. |
| Events | Webhooki + incremental Sync | Durable change log/outbox, replay cursor, webhook retries, completion intent jawny. |
| History | Full paid, free 7 dni, ograniczony export UI | Bezpieczny export/restore i audit of agent writes; nie uzależniać backupu od scrollowania. |
| Custom fields | Fixed task schema; extensible view properties | Projektować rozszerzalność, ale wdrożenie pełnych fields/Scrum traktować jako dodatkowy zakres, nie bezdyskusyjne parity. |

Tabela D jest rekomendacją projektową, nie nowymi twierdzeniami o zachowaniu Todoist; podstawy benchmarku: [1–3, 19, 34].

## Recommendation for Taskoid (decide; give rationale and the alternatives rejected)

1. **Przyjąć benchmark funkcjonalny „Todoist listopad 2026”, nie dawny REST v2 i dawny produkt trzech layouts.** Minimum modelu: projekty osobiste, sekcje, nested subtasks, wiele etykiet, cztery priorytety, scheduled date/time, deadline, duration bez daty, recurrence, comments/files, reminders, filters, completed history i audit. Cztery widoki są docelowym parity; wdrożenie etapami nie zmienia modelu. Odrzucone: tabelę uznać za wyróżnik, duration uzależnić od kalendarza, deadline połączyć z due. [1–3, 7, 15, 19]
2. **Agent-native niezawodność ważniejsza od powielenia gamifikacji.** Stabilne IDs, idempotent create/update z publicznym opisem replay/TTL/body conflict, optimistic concurrency/version check, atomic/bounded bulk, jawne structured errors i durable history inicjatora. Odrzucone: agent klika UI, master token w każdym narzędziu, retry create bez dedupe, uznanie HTTP 200 całego batcha za sukces wszystkich komend. Źródła problemów: [1, 2, 31–33].
3. **Tokeny ograniczać per agent × workspace/project × operacja, z czasem wygaśnięcia i revoke.** OAuth broad scopes mogą być kompatybilną warstwą, ale nie jedynym modelem. Odrzucone: kopiowanie pięciu historycznych scopes jako „pełnego auth Todoist” oraz odczyt marketingowych nazw scopes jako precyzyjnego ACL. Aktualne metadata pokazują potrzebę wersjonowania capabilities. [1, 9, 10]
4. **Jeden query AST dla UI, API i SDK; parser NL osobno.** Query po stabilnych ID, nazwy jako prezentacja, explicit completed scope. Udokumentować operator precedence i timezone semantics. Jeśli powstanie importer filtrów Todoist, musi mieć wersję dialektu (`@`/`%`, due fallback, brak completed) i ostrzeżenia. Odrzucone: ciche „best effort” wycinanie nierozpoznanej daty oraz zmiana znaczenia zapisanego query po rename projektu. [2, 6, 7]
5. **REST + incremental changes jako jawny, wspólny kontrakt; webhook nie jest źródłem prawdy.** Webhook powinien wskazywać change/event ID i cursor do odtworzenia. Completion zwykłe i recurring musi być jednoznaczne, z recurrence advancement oddzielonym od efektu ukończenia. Odrzucone: polling całego konta, wyłącznie webhook bez replay, generic updated jako jedyna informacja o ukończeniu. [1, 30, 32]
6. **Nie kopiować arbitralnych limitów ani konfliktów dokumentacji.** 300 tasks/project może blokować agents importing backlogs. Taskoid potrzebuje pomiarów wydajności i przejrzystych limitów zasobów, nie ograniczenia zapisanego na sztywno w core. Odrzucone: „unlimited” bez testów i domyślnie nieograniczone attachment/bulk koszty hosted. [5, 7]
7. **Mac/iOS/web parity opisać macierzą capabilities.** Quick Add, deeplinki, Shortcuts i widgets wcześnie; watchOS jako osobna decyzja zakresu, nie automatyczne rozszerzenie trzech zamówionych platform. Native iOS alarmy/sync uwzględnić jako ograniczenia OS, nie obietnicę gwarantowanej dostawy push. Odrzucone: deklaracja „native parity” na podstawie samego linku do App Store albo web wrappera. [18, 23–27]
8. **Scrum i custom fields nie są wymaganiem wynikającym z Todoist parity, lecz osobnym celem Taskoid.** Rezerwować miejsce w shared TypeScript core na typed fields i lifecycle, ale szczegóły sprintów, story points i workflows rozstrzygać w PRD oddzielnie. Na start odrzucić sztuczne sprinty jako tylko nazwy sections, jeżeli produkt ma później mieć prawdziwe raportowanie sprintów. [2, 19, 38]
9. **Nie ustalać ceny Taskoid przez niezweryfikowany przelicznik USD→PLN.** Todoist ma lokalizację cen i legacy. Używać opublikowanych nowych stawek jako benchmarku, a self-host/BYO Postgres/S3 wyceniać według odpowiedzialności za hosting i wsparcie. Ta jednostka nie rekomenduje konkretnej ceny Taskoid bez ekonomiki hosted. [3, 28, 29]

Rekomendacje nie upoważniają do implementacji, zakupu, zmiany planu lub dodatkowych platform. To decyzje do uwzględnienia przez autora PRD.

## Open questions / UNVERIFIED items

1. **Osobne rate limits REST/OAuth/upload/templates:** zweryfikowano liczby Sync, lecz nie pełną tabelę wszystkich klas endpointów i wspólnych buckets. Wtórne liczby są sprzeczne; przed produkcyjną integracją potrzebny oficjalny kontrakt/support albo kontrolowany test.
2. **REST idempotency:** `X-Request-Id` istnieje, ale retencja, replay response, body mismatch, 409 i cache błędów nie są dostatecznie opisane w odczytanych primary sources. Nie twierdzę, że działa jak Stripe Idempotency-Key.
3. **Priorytety:** request OpenAPI `1 highest` kontra response `1 normal / 4 urgent`; wymaga odczytu kodu SDK i/lub rzeczywistego create/read/UI probe. Nie wykonywano zapisów.
4. **Webhooks:** pełna aktualna primary event table oraz retry SLA nie zostały odczytane w całości. Jest jawna lista 25 w aktualnym źródle wtórnym i partial primary confirmation. Niepotwierdzone `project:shared/left`, `section:moved` nie zostały dopisane.
5. **Scopes:** exact 12 resource scopes i 38 authorization-server scopes potwierdzone. Pełna macierz endpoint→scope oraz znaczenie pozataskowych 26 scopes pozostają poza tym badaniem; nie utożsamiać ich z publiczną listą funkcji Todoist task managera.
6. **Per-user project layout precedence:** PVOD, `project.view_style`, `view_options.view_mode` i help opisują częściowo sprzeczne hierarchie. Potrzebny test dwóch współpracowników/klientów, zwłaszcza Save for everyone.
7. **Custom fields:** brak potwierdzonego publicznego kontraktu wartości dowolnych pól zadania; `property_settings` nie dowodzi takiego storage. Dostępność/roadmap natywnych custom fields: UNVERIFIED.
8. **Free reminders:** nowy help dopuszcza single custom/urgent, pricing i usage table są bardziej restrykcyjne. Nie rozstrzygnięto jednolitej granicy planów dla każdej odmiany reminder.
9. **Pozostałe sprzeczności help:** members+guests 1000 vs dwie pozycje pricing; shared templates free vs Business marketing; project events w Reporting; inline subtasks w filters; audio recording macOS. Wymagają testu albo odpowiedzi producenta, nie scalania na zasadzie większości źródeł.
10. **PLN checkout:** oficjalne tabele opublikowanych cen są potwierdzone; końcowe VAT, konto/region, legacy i kanał App Store/Google Play mogą zmienić kwotę. Nie otwierano checkoutu ani nie logowano konta właściciela.
11. **Formalna gramatyka filtrów:** help nie publikuje kompletnego EBNF ani pełnej precedencji AND/OR i reguł parsowania dat. 15 przykładów i udokumentowane operatory są dostarczone; implementacja kompatybilnego parsera wymaga dodatkowych fixtures.
12. **Platformy:** nie potwierdzono minimum OS każdej pełnej aplikacji ani jej stosu implementacyjnego; pełnej listy App Intents, macOS Shortcuts, wszystkich deeplink platform/parametrów i niezależności watchOS. Podano tylko potwierdzone możliwości/ograniczenia.
13. **Sharing inheritance subprojects**, dokładny limit komentarzy / task i jednoznaczny całkowity limit ukończonej historii nie zostały potwierdzone; nie należy ich zgadywać.
14. **Roadmap i Reddit:** brak pozyskanego wiarygodnego aktualnego roadmap commitment i datowanych odpowiednich wątków Reddit. Są datowane oficjalne release notes, Drafts, Make i GitHub. To ograniczenie pokrycia badania, nie teza o nieistnieniu roadmap albo skarg.
15. **Ograniczenie narzędzia:** WebFetch obcina HTML referencji API na ok. 180 735 znaków; dokument OpenAPI ma ok. 1 496 046 znaków i był czytany porcjami. Odczytałem sekcję paths i istotne schemas; nie twierdzę, że ręcznie sprawdziłem każde pole każdego schematu administracyjnego. Nie wystąpił HTTP 429 ani blokada wymagająca interwencji właściciela.

## Sources (numbered list of URLs with access date)

Wszystkie poniższe źródła pobrano **2026-11-09**. Gdy fragment uzyskano przez indeks wyszukiwarki zamiast pełnego fetch (np. końcowe sekcje bardzo długiej referencji), zostało to zaznaczone w treści. Źródła 30–33 są wtórne/społecznościowe; nie są gwarancją producenta.

1. Todoist API v1 reference — https://developer.todoist.com/api/v1/ — dostęp 2026-11-09. Fetch pierwszej części i offsetów; wyszukiwarka dla indeksowanych końcowych Request limits / ordering / URL schemes / Webhooks.
2. Oficjalny OpenAPI — https://developer.todoist.com/openapi.json — dostęp 2026-11-09. Odczyty offsetów 0, 100000, 200000, 300000, 335000, 400000, 420000, 600000, 700000; paths i istotne task/reminder/comment schemas.
3. Pricing — https://www.todoist.com/pricing — dostęp 2026-11-09.
4. Pricing PL — https://www.todoist.com/pl/pricing — dostęp 2026-11-09; fetch pokazał USD, nie PLN.
5. Usage limits — https://www.todoist.com/help/account-and-billing/plans/usage-limits-in-todoist-e5rcSY — dostęp 2026-11-09; aktualizacja strony 2026-11-03.
6. Introduction to filters — https://www.todoist.com/help/articles/introduction-to-filters-V98wIH — dostęp 2026-11-09; aktualizacja 2026-11-06.
7. 2026 Changelog — https://www.todoist.com/help/todoist/product-updates/2026-changelog-HD3jJAtLd — dostęp 2026-11-09; szczegółowy fetch wpisów od końca sierpnia do listopada, dodatkowe daty z indeksu.
8. Oficjalny TypeScript SDK — https://github.com/Doist/todoist-sdk-typescript — dostęp 2026-11-09.
9. Oficjalne OAuth protected-resource metadata — https://api.todoist.com/.well-known/oauth-protected-resource — dostęp 2026-11-09.
10. Oficjalne OAuth authorization-server metadata — https://todoist.com/.well-known/oauth-authorization-server — dostęp 2026-11-09.
11. Oficjalne Final Shutdown of Sync API v9 and REST API v2 — https://groups.google.com/a/doist.com/g/todoist-api/c/brwENjfT_tk — dostęp 2026-11-09; post 2025-12-04.
12. Create a sub-project — https://www.todoist.com/help/articles/create-a-sub-project-in-todoist-aTA15C70 — dostęp 2026-11-09.
13. Use sub-tasks — https://www.todoist.com/help/articles/introduction-to-sub-tasks-kMamDo — dostęp 2026-11-09; aktualizacja 2026-10-15.
14. Recurring dates — https://www.todoist.com/help/articles/introduction-to-recurring-dates-YUYVJJAV — dostęp 2026-11-09.
15. Set a task duration — https://www.todoist.com/help/articles/set-a-task-duration-L1kYkZv8d — dostęp 2026-11-09; aktualizacja 2026-10-14.
16. Deadlines — https://www.todoist.com/help/todoist/features/introduction-to-deadlines-in-todoist-uMqbSLM6U — dostęp 2026-11-09.
17. Reminders — https://www.todoist.com/help/articles/introduction-to-reminders-9PezfU — dostęp 2026-11-09; aktualizacja 2026-11-09.
18. Urgent reminders — https://www.todoist.com/help/todoist/features/add-an-urgent-reminder-in-todoist-WeBYdY5ra — dostęp 2026-11-09; aktualizacja 2026-11-05.
19. Table layout — https://www.todoist.com/help/todoist/features/use-the-table-layout-in-todoist-WHCRjI3af — dostęp 2026-11-09; aktualizacja 2026-11-05.
20. Calendar integration — https://www.todoist.com/help/articles/use-the-calendar-integration-rCqwLCt3G — dostęp 2026-11-09.
21. Templates — https://www.todoist.com/help/todoist/features/introduction-to-templates-in-todoist-uofJ8i40M — dostęp 2026-11-09.
22. Glossary — https://www.todoist.com/help/todoist/get-started/todoist-glossary-cA60laWMH — dostęp 2026-11-09.
23. Apple widgets — https://www.todoist.com/help/articles/use-a-todoist-widget-on-an-apple-device-ptRdme — dostęp 2026-11-09.
24. Shortcuts — https://www.todoist.com/help/articles/use-shortcuts-with-todoist-for-ios-xGxBVSMr — dostęp 2026-11-09; aktualizacja 2026-10-15.
25. Siri — https://www.todoist.com/help/articles/use-siri-with-todoist-zDdrA4 — dostęp 2026-11-09; aktualizacja 2026-10-30.
26. Apple Watch — https://www.todoist.com/help/articles/use-todoist-on-apple-watch-vTvnTJFz — dostęp 2026-11-09.
27. Downloads / platforms — https://www.todoist.com/downloads — dostęp 2026-11-09.
28. Pro pricing update — https://www.todoist.com/help/articles/todoist-pricing-and-plans-update-2025-everything-you-need-to-know-Tn6Pg1JKI — dostęp 2026-11-09; aktualizacja 2026-10-15; tabela PLN i USD.
29. Business pricing update — https://www.todoist.com/help/articles/todoist-business-plan-pricing-update-dF5in65YM — dostęp 2026-11-09; tabela PLN i USD.
30. Hookdeck webhook guide — https://hookdeck.com/webhooks/platforms/guide-to-todoist-webhooks-features-and-best-practices — dostęp 2026-11-09; brak daty publikacji w pobranej treści, nie przypisuję daty z search age.
31. Drafts migration thread — https://forums.getdrafts.com/t/todoist-api-updates-deadline-febrary-2026/16403 — dostęp 2026-11-09; posty 2025-12-04, 12-14, 12-26.
32. Make webhook completion case — https://community.make.com/t/trigger-a-scenario-when-a-todoist-task-has-been-checked-completed/118790 — dostęp 2026-11-09; posty 2026-10-31–11-03.
33. mirrormere pagination client bug — https://github.com/azylman/mirrormere/issues/596 — dostęp 2026-11-09; otwarcie 2026-10-11, zamknięcie 2026-10-20.
34. Reporting — https://www.todoist.com/help/todoist/features/view-reporting-in-todoist-oOra6D — dostęp 2026-11-09; aktualizacja 2026-11-04.
35. Completed tasks — https://www.todoist.com/help/articles/view-completed-tasks-in-todoist-J19h2s — dostęp 2026-11-09; aktualizacja 2026-11-06.
36. Productivity — https://www.todoist.com/help/todoist/features/use-the-productivity-view-in-todoist-6S63uAa9 — dostęp 2026-11-09.
37. Comments and files — https://www.todoist.com/help/articles/introduction-to-comments-and-file-uploads-CwiA50 — dostęp 2026-11-09.
38. Board layout — https://www.todoist.com/help/articles/use-the-board-layout-in-todoist-AiAVsyEI — dostęp 2026-11-09.
39. iCal feeds — https://www.todoist.com/help/todoist/integrations/add-a-todoist-calendar-feed-pAk3tk — dostęp 2026-11-09.
