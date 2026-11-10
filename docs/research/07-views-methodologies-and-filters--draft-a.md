<!-- Delivered inline by research unit 07 (gpt-6.1-sol, lane: mech) in 4 parts; written to file by the orchestrator. Status: partial (Focalboard guide HTTP 530, some 404s; official alternative sources used). All sources [Snn] checked 2026-11-09; full list in Sources. Product facts are separated from Taskoid proposals. -->

# Views and methodologies to support: Kanban, Scrum, GTD, calendar/timeline/table, custom fields, and filter query languages

## Summary

- Jedna encja zadania i zapisane „soczewki" są lepszą bazą niż osobne typy danych Kanban/GTD/Scrum. Plane definiuje View jako konfigurację filtrów, układu, prezentacji i sortowania; Airtable opisuje wiele widoków tych samych rekordów. [S09,S54]
- Kategorie statusu powinny być stałe, nazwy stanów konfigurowalne: Backlog, Unstarted, Started, Completed, Cancelled w Plane. Tylko Completed oznacza wykonanie; Cancelled nie zwiększa postępu. [S06]
- Board potrzebuje grupowania, drugiego wymiaru/swimlanes, pól karty, ukrywania pustych grup i filtrów. Linear i Plane dokumentują te mechanizmy. [S02,S03,S08]
- WIP v1 powinien być miękkim ostrzeżeniem. Jira natywnie pokazuje przekroczenie maksimum/cel minimum, ale nie blokuje dodawania; liczy również zadania ukryte quick filterem. [S10]
- Nie utożsamiać ostatniej kolumny z wykonaniem: Jira tak robi w raportach sprintu; w Taskoid wykonanie ma wynikać z kategorii statusu, niezależnie od układu. [S10,S11]
- Fractional indexing to klucze tekstowe pomiędzy sąsiadami, nie renumeracja całej listy. Potrzebna jest zgodna leksykograficzna kolacja i obsługa konkurencji; dokładne implementacje Linear/Trello/Plane nie zostały potwierdzone. [S19,S20]
- Carry-over jest decyzją produktu: Linear automatycznie przenosi niezakończone zadania; Jira pozwala wybrać backlog/przyszły/nowy sprint; Plane może pozostawić pracę lub ją przenieść. Dla solo lepszy jawny podgląd niż bezwarunkowe kopiowanie zaległości. [S05,S07,S11]
- Historyczne metryki sprintu muszą być snapshotem: Linear odróżnia zamrożony wykres od nadal edytowalnej listy; Plane także opisuje zamrożenie analityki przy zamknięciu. [S05,S07]
- GTD wymaga intake/inbox, next action, waiting-for, someday i przeglądów, nie pięciu dodatkowych statusów workflow. Oficjalna metoda rozdziela capture/clarify/organize/reflect/engage i listy przeglądu. [S21,S22]
- Planowany dzień pracy, najwcześniejszy start, twardy deadline i blok w kalendarzu to różne pojęcia. Motion rozróżnia start/duration/deadline; Things rozdziela When od deadline; Sunsama planuje bloki według planned time. [S25,S26,S31]
- Recurrence potrzebuje jawnego basis: scheduled vs completion. Todoist `every` i `every!`, TickTick Due Dates/Completion Date oraz Things regularly/after completion potwierdzają dwie semantyki. [S28,S29,S30]
- Ważna bieżąca zmiana Todoist: kanoniczny token etykiety to `%`, nie `@`; oficjalne docs mówią, że `@` działa przejściowo i jest planowane do wycofania do końca 2026. Dotyczy filtrów i Quick Add. [S01,S55]
- Bieżący Todoist `due` łączy date i deadline, ale przy obu preferuje date. Importer Taskoid nie może bez ostrzeżenia tłumaczyć tego wyłącznie na własne due. [S01]
- Nie nazywać Linear List edytorem bazodanowym: aktualne docs wymieniają issue List/Board, a Timeline dla projektów/inicjatyw; nie potwierdzają issue-table ani dowolnych custom fields. [S03]
- Query UI i tekst powinny kompilować do jednego typowanego AST. Linear ma zagnieżdżone grupy AND/OR; Plane ma już PQL z `ORDER BY` i filtrami custom properties — warto porównać również z nim, nie tylko z JQL. [S04,S35]
- Chrono README wylicza wspierane locale bez `pl`; udokumentowana jest rozszerzalność parser/refiner, lecz nie gotowa polska lokalizacja ani silnik recurrence. Polski v1 wymaga własnego ograniczonego parsera i testów. [S44]
- Overview solo powinien zaczynać od decyzji/ryzyka, nie dekoracyjnych wykresów: źródłowe wzorce to Linear Inbox/My Issues, Plane Your work, Todoist Upcoming i filtrowalne wyniki Jira. [S45–S50]
- Height nie jest wiarygodnym bieżącym benchmarkiem: oficjalna domena zwracała ECONNRESET; historyczne funkcje i aktualny stan oznaczono UNVERIFIED. [S57]

## Findings

### 1. Kanban

Linear: domyślne kolumny według statusu w kolejności workflow; zmiana group-by m.in. na project/priority/cycle/label; swimlanes jako drugi wymiar; ukryte kolumny trafiają na koniec i nadal przyjmują drop; `Show empty groups`; wybór pól karty, ale opis nie jest wyświetlany. Drag umieszcza w miejscu upuszczenia; przeniesienie poleceniem/status shortcut na górze nowej kolumny. Manual order wspólny dla Board/List, nie niezależny na każdy układ. WIP i dedykowane collapse-completed: UNVERIFIED w sprawdzonych stronach. [S02,S03]

Plane: pięć grup semantycznych statusów; stock Backlog/Todo/In Progress/Done/Cancelled; nazwa/kolor/opis i kolejność w grupie edytowalne. Stan default dokładnie jeden; usunięcie blokowane m.in. dla default, używanego i ostatniego w grupie. Osobny systemowy Triage nie jest szóstą kategorią użytkownika. Group-by State/State groups/Priority/Cycle/Module/Labels/Assignees/Created By/…; sub-group jako drugi wymiar; Manual–Rank; pola kart ID/type/assignee/start/due/labels/priority/state/estimate/cycle/dependencies/… konfigurowalne. WIP/collapse completed: UNVERIFIED. [S06,S08,S09]

Focalboard/Mattermost Boards: kolumny mogą wynikać z dowolnej właściwości Select; drop zmienia wartość. Niesortowany board ma ręczny drag-order; po włączeniu sortowania pozycja wynika z sortu. Pola kart sterowane menu Properties, opcjonalne badges opisu/komentarzy/checklist. Nie zakładać wbudowanych kategorii statusu, swimlanes ani WIP — UNVERIFIED. Oryginalny guide HTTP 530; użyte oficjalne docs Mattermost. [S15]

Trello: Board jest Kanbanem list i kart, ale lista nie jest sama w sobie potwierdzonym status-category. Docs osobno opisują complete/incomplete karty. Table sort/filter, Timeline start/due i drag dat, Calendar, Dashboard, Map oraz Workspace Table/Calendar. Board filters: keyword, members, card status, due date, labels, activity (strona błędnie mówi „5", po czym wymienia sześć). W trybie Any match OR wewnątrz kategorii, AND między kategoriami; Exact wymaga wszystkich wybranych wartości. Filtr przeżywa odświeżenie, logout i zmianę układu aż do wyczyszczenia. Oficjalny katalog zawiera List Limits oraz Kanban WIP by Corrello: udokumentowana ścieżka WIP przez Power-Up; brak podstaw do kategorycznego twierdzenia o nieistnieniu natywnego WIP. [S16–S18]

Jira: jedna kolumna może mapować wiele statusów; unmapped status ukrywa element z boardu/backlogu. Min/max WIP jest informacyjne, nie ogranicza liczby wyświetlanych/dodawanych pozycji. Count może wykluczać subtaski; quick filter nie zmniejsza liczonego WIP. Ostatnia kolumna jest uznawana za complete podczas kończenia sprintu. Swimlanes JQL udokumentowane w oficjalnym tutorialu agile; dokładne pola kart i collapse-completed dla wybranego wariantu Jira: UNVERIFIED. [S10,S11,S58]

Standard rankingu: zapisuj sortowalny klucz między predecessor/successor; `generateKeyBetween(a,b)` i `generateNKeysBetween(a,b,n)` dają stringi, null oznacza brzeg. Klucze case-sensitive, nie `localeCompare`. Współbieżność wymaga retry/serializacji albo dodatkowej strategii; jitter jedynie redukuje kolizje, nie daje gwarancji. LexoRank Jira Server/DC ma string rank, buckets i rebalancing; nie jest dowodem identycznej implementacji Jira Cloud ani konkurentów. [S19,S20]

### 2. Scrum i sprinty solo

Linear: cykle 1–8 tygodni, start w timezone zespołu, cooldown; automatyczny rollover unfinished do następnego, bez możliwości pozostawienia unfinished w zamkniętym cyklu. Velocity = ukończone issues albo estimate points; capacity opiera się na poprzednich trzech zakończonych cyklach. Wykres i statystyki zamrożone po końcu, lista nadal live. Docs tworzenia issue pokazują T-shirt XS/S/M/L/XL/XXL/XXXL mapowane na 1/2/3/5/8/13/21; nie kopiować podejrzanego sformułowania „No priority (0)" jako modelu estymat. [S05,S52]

Jira: name, duration, start/end i goal przy starcie; start faktyczny ma znaczenie dla baseline/scope creep. Przy zamknięciu unfinished → backlog/przyszły/nowy sprint; subtasks muszą być Done. Status w innej niż ostatnia kolumnie jest incomplete nawet jeśli semantycznie nazwany Done. [S11,S12]

Plane: Title wymagany, description opcjonalny, start+due oba albo żaden; brak dat = Draft, dalej Upcoming/Active/Completed. Jedna bieżąca przynależność work item do cyklu. Zamknięcie nie zamyka zadań. Leave pending lub transfer backlog/unstarted/started do innego cyklu; completed/cancelled zostają. Opcjonalny auto-rollover. Wykresy liczbą elementów lub estymatą points/time, nie mieszanką skal. Nie cytuję planów cenowych, bo strona zawierała wewnętrzne oznaczenia niepewności ich przypisania. [S07]

Taiga: sprint title/start/end, drag backlog → sprint, bulk create, multi-select, gotowość historii oparta na title/description/points i statusach New/Ready/Needs info. Carry-over unfinished do innego otwartego sprintu. Estymaty mogą pochodzić z ról; to złożoność zbędna solo. Uwaga raportowa: historia z wszystkimi zamkniętymi taskami liczy się jako closed dla metrics/velocity niezależnie od statusu historii. [S13]

OpenProject: name/start/finish/optional goal, planning/active/completed. Bieżące docs mówią, że od 17.3 sprint jest odrębnym obiektem, nie version — nie używać starego założenia. Story-point burndown i osobny task-hour burndown; carry-over top/bottom Inbox albo inny sprint; dwupanelowy backlog z bucketami i sprintami. [S14]

Matematyka Taskoid, propozycja: na starcie freeze membership+estimate baseline. Scope S(t)=suma miar aktualnie należących w chwili t, z jawnymi zdarzeniami dodania/usunięcia/re-estimation; Done D(t)=suma miar pozycji completed w tej chwili; Remaining R(t)=S(t)−D(t). Cancelled wyklucz z S i pokaż jako scope removal, nie wykonanie. Burndown R(t), burnup dwie linie D(t),S(t); ideal I(t)=S(0)×(1−elapsed_working_time/total_working_time). Weekend/holiday policy i timezone jawne; nie udawać że prosta ideal jest prognozą. Velocity V(k)=suma snapshot-pointów elementów ukończonych w sprincie k; reopen odwraca completion w aktywnym sprincie, zamknięta historia nie przelicza się po późniejszej edycji. Rollover nie daje częściowych punktów w starym cyklu; ukończenie w kolejnym liczy raz. Zmiana skali wymaga nowej serii velocity. Count jest osobną miarą. Te definicje są propozycją, nie twierdzeniem o jednym standardzie wszystkich produktów.

Refinement solo: jeden ekran backlog+następny sprint, drag rank, bulk edit, szybkie dzielenie na subtasks, filtry „brak next action/estimate/niejasny acceptance", wskaźnik sumy estymat i aged work. Pominąć role Scrum master/product owner, poker, ceremonie/team commitments, story points per rola, multi-team capacity i obowiązkowe sprinty. [inspiracja S13,S14; decyzja Taskoid]

## Comparison tables

| Produkt | Kolumny/status | Swimlanes | WIP | Pola/sort/filter | Ograniczenie dowodu |
|---|---|---|---|---|---|
| Linear | Status albo inne pole | Tak | UNVERIFIED | Display properties, manual/sort, nested filters | Board/List współdzielą rank [S02–S04] |
| Plane | Stany w 5 kategoriach, też inne group-by | Tak | UNVERIFIED | Manual–Rank, widoczne pola, saved View | WIP i collapse completed niepotwierdzone [S06,S08,S09] |
| Focalboard | Select property | UNVERIFIED | UNVERIFIED | Manual albo field sort, Properties | Guide niedostępny, oficjalne docs Boards [S15] |
| Trello | Lists; completion osobno | UNVERIFIED | Udokumentowane Power-Ups | trwałe board filters, Table sort/filter | Nie utożsamiać listy z kategorią workflow [S16–S18] |
| Jira | Jedna kolumna → ≥1 status | JQL | Miękkie min/max | quick filters nie zmieniają WIP count | Done zależy od ostatniej kolumny [S10,S11,S58] |

| Sprint | Rollover | Estymaty/metryki | Co odrzucić solo |
|---|---|---|---|
| Linear | Automatyczny | count/points; capacity z 3 cycles | bezwarunkowy rollover [S05] |
| Jira | Wybór celu/backlogu | scope zależny od rzeczywistego startu | rightmost-column completion [S11,S12] |
| Plane | Leave/transfer; opcjonalny auto | count/point/time | enterprise governance/parallel cycles [S07] |
| Taiga | Transfer do open sprint | role points, story metrics | role aggregation, task-derived story Done [S13] |
| OpenProject | Inbox góra/dół lub sprint | story points/task hours | rozbudowane buckets/team rules [S14] |

<!-- part 2/4 of the shorter stream -->

### 3. Metody osobiste i wymagane dane

GTD: oficjalnie Capture → Clarify → Organize → Reflect → Engage. Clarify pyta o actionable i next action; wieloetapowy rezultat to project. Weekly Review: Get Clear (collect, inbox zero, empty head), Get Current (actions, past/upcoming calendar, Waiting For, projects/outcomes, checklists), Get Creative (Someday/Maybe, nowe pomysły). [S21,S22] Proponowane dane Taskoid: inbox jako nieprzetworzone intake, `actionable`/`next_action`, `waiting_for_actor_id` lub opis z `follow_up_on`, `someday`/`deferred_until`, contexts jako etykiety np. phone/computer/errands, project z desired outcome, `reviewed_at` na projekcie. Nie kodować waiting-for/someday w stałej globalnej sekwencji Kanban. Contexts jako konkretny wymóg implementacyjny to rekomendacja; ogólna strona GTD nie wylicza ich zamkniętego schematu.

Eisenhower: TickTick ma cztery panele o regułach filtrujących; create/drop aktualizuje atrybuty według reguły. Reguły mogą się nakładać i karta pojawia się w wielu kwadrantach. [S23] Taskoid: importance jako checkbox/select/custom field; urgency wyliczana z deadline lub jawna, nigdy utożsamiana automatycznie z globalnym priority. Matrix później jako cztery zapisane queries. Drop tylko gdy da się jednoznacznie przełożyć panel na zapis pól; przy dowolnym boolean query nie obiecywać odwracalnej automatyzacji.

Time blocking: Sunsama planuje czasy i porównuje sumę planned time z workload threshold; timeboxing wpisuje zadania do kalendarza, playlist jest alternatywą bez sztywnych slotów. Motion używa duration, earliest start, deadline, availability/schedule i może dzielić długą pracę na bloki. Akiflow opisuje drag task → realistic slot, przesuwanie bloków, daily/weekly rituals. [S24–S27] Taskoid v1: ręczne planowanie, nie optymalizator AI. `scheduled_blocks[]` z start/end/tz i opcjonalnym external_event_id; duration estimate oddzielna od czasu już zablokowanego i logged time. Today = świadomie wybrane/planowane dziś + oddzielny obszar overdue/deadline risk, a nie przestawienie due na dziś każdemu zaległemu.

Daty: `start_on` = earliest eligibility, `due_on`/`due_at` = zamierzony dzień/czas pracy, `deadline_on`/`deadline_at` = najpóźniejsze zobowiązanie, `scheduled_block` = rezerwacja w kalendarzu, `estimate_minutes` = przewidywana praca. All-day to data lokalna, nie UTC midnight; timed to instant + IANA timezone. Długi task może mieć kilka bloków; blok nie zmienia deadline. Things ma When i osobny deadline; Motion Start Date i Deadline; Todoist date vs deadline, a filtr `due` wybiera date jeśli oba. [S01,S25,S26,S31]

Recurrence porównanie: Todoist `every 3 months` od zaplanowanej daty; `every! 3 months` od ukończenia. Overdue `every day` po completion idzie na tomorrow, a pominięte okresy nie produkują zaległej lawiny; pojedyncze zadanie przesuwa się naprzód. Fixed weekday po odroczeniu wraca do wzorca, relative interval przelicza się od przesuniętej daty. Obsługuje start i koniec inclusive, postponement/skip. [S28] TickTick oficjalny indeks dokumentuje By Due Dates, By Completion Date i By Specific Dates oraz Repeat Ends On; bezpośredni fetch pusty, dokładne missed/early/DST niezweryfikowane. [S29] Things używa template + copies: regularly lub after completion; edycja copy nie zmienia template, można pause/resume/stop, deadline na repeat day i „days earlier" dla wcześniejszego startu. [S30]

Taskoid: template + occurrence ledger, basis `schedule|completion`, rule, tz, start, until/count, skip_policy, month-end policy, DST policy. `complete_occurrence` idempotentne; zduplikowany webhook nie tworzy dwóch następnych; undo completion nie może bezwarunkowo usuwać następnej już zmodyfikowanej kopii. Completion-based nie ma wiarygodnej pełnej projekcji przyszłości — pokaż jedynie najbliższą/projekcję warunkową. Missed default `skip_to_next_future`; catch-up opcjonalny później. „every!" jest aliasem inputu, nie przechowywanym źródłem prawdy. Duration/estimate dziedziczona z template; deadline relative do occurrence tylko przy jawnym recurrence policy, nie ukryte kopiowanie statycznej daty.

Daily ritual Taskoid: zebranie Inbox/agent handoffs → wybór 1–3 głównych rezultatów (proponowany default, nie limit źródłowy) → sprawdzenie deadline/capacity → timebox/playlist → shutdown z completed/deferred i pytaniami agentów. Weekly: orphan projects/no next action, stale waiting, overdue/deadline, przegląd backlog/someday, zamknięcie/plan cyklu. Nie narzucać ceremonii ani fałszywej capacity sumującej równoległy czas agentów z czasem człowieka.

### 4. Table/database i custom fields

Notion udokumentowane typy: Text, Number, Select, Status, Multi-Select, Date, Formula, Relation, Rollup, Person, File, Checkbox, URL, Email, Phone, Created time/by, Last edited time/by, Button, ID, Place. Person/date edytowalne, audit metadata systemowe; Date ma range/time/tz. Widok ma własne Property visibility/Layout/Filter/Sort/Group/Sub-group; nested filters do trzech warstw; Save for everyone rozdziela osobiste od wspólnych ustawień. Table docs potwierdzają reorder/resize, nie stanowią wystarczającego dowodu exact inline-cell API ani trwałości szerokości per-view. [S32,S33,S53]

Airtable: Single/Long text, Number/Currency/Percent/Duration/Rating/Autonumber, Single/Multiple select, Date & Time, Checkbox, User, URL/email/phone, Linked record, Lookup/Rollup/Count, Formula, Attachment/Button/Barcode i audit. Per-view konfiguracja hidden fields/order/row height/filter/group/sort/color; collaborative/locked/personal to wzorce odróżniania uprawnień konfiguracji. Rekord jest jeden mimo wielu widoków. [S34,S54]

Linear: issue List/Board i display properties, nie potwierdzony pełny spreadsheet. Table w Insights jest tabelą analityczną, nie dowodem edytowalnej bazy. [S03,S47] Height: oficjalna domena niedostępna, dokładne historyczne typy custom attributes/table UX UNVERIFIED. [S57]

### 5. Filtry konkurencji

Todoist — pełna inwentaryzacja rodzin/operatorów z bieżącego oficjalnego artykułu [S01]:
- Boolean/struktura: `&` AND, `|` OR, `!` NOT, `(...)` precedence, `,` wiele osobnych list wyników, `\\` escaping, `*` wildcard nazw.
- Tekst `search: words`; subtask `subtask`, `!subtask`; `view all` wszystkie aktywne; `uncompletable`.
- Date: `date: X`, `date before: X`, `date after: X`, `no date`, `no time`, negacje; jawne i względne daty; `overdue`/`over due`/`od`.
- Deadline: `deadline: X`, `deadline before: X`, `deadline after: X`, `no deadline`.
- Due: `due: X`, `due before: X`, `due after: X`, daty bez prefiksu np. `today`, `tomorrow`, `5 days`/`next 5 days`; `recurring`/`!recurring`; legacy przykład `no due date`. Due = date-first, deadline-fallback.
- Priorytet: `p1`/`p2`/`p3`/`p4`, `No priority` jako p4 (nie działa jako quick-add).
- Labels: `%name`, `no labels`; przejściowo `@name`, plan wycofania do końca 2026.
- Projects: `#name`, `##name` z subprojects/folder contents; sections `/name`, no section `!/*`; `workspace: name`.
- Created: `created: X`, `created before: X`, `created after: X`.
- Delegacja: `assigned to: me|others|name|email`, `assigned by: ...`, `assigned`, `!assigned`, `shared`, `added by: ...`; `assigned to: nobody` NIE, zastąpić `!assigned`.
- Brak wartości = `no date`, `no deadline`, `no time`, `no labels`, `!assigned`, `!/*`; `!` neguje.
- Ograniczenia: completed nie są pokazywane w filter views; brak filtrów po comments; relative filters przeliczane przy otwarciu/refresh, nie stale; rename project wymaga ręcznej poprawy nazwanego filtra. To lista udokumentowanych form, nie reverse-engineered wszystkich aliasów parsera. Brak potwierdzonego sort directive w query — sort jest opcją widoku.

Linear: property chips, operatory zależne od typu/ilości wartości, text/content, dates before/after, labels includes-any/all; advanced AND/OR z nested groups; URL przechowuje main filters, ale nie view options/quick/Insights filters. [S04]

JQL: warto zapożyczyć field/operator/value, typed equality/range/membership, `IS EMPTY`, `ORDER BY`, `currentUser()` i start/end date functions; nie kopiować WAS/CHANGED, rozszerzeń/plug-in functions ani SQL-null pułapki: udokumentowane `!=` nie obejmuje empty. Pełny artykuł operators ulegał truncation; pełny zestaw IN/NOT IN etc. lepiej podparty PQL niż udawaniem, że cały JQL został odczytany. [S40,S41,S35]

Plane PQL: `Field Operator Value`, AND/OR/NOT/parentheses, `ORDER BY field ASC|DESC`, `LIMIT n` (docs max 1000). Fields m.in. stateGroup, createdBy, assignee, text/title, startDate/dueDate/createdAt/updatedAt; operators `= != ~ IN NOT IN < <= > >= BETWEEN IS NULL IS NOT NULL`; typed custom properties; currentUser/date functions i activeCycle. To najbliższy bezpośredni open-source benchmark dla proponowanego Taskoid query. [S35]

Obsidian Tasks: query block `tasks`, linie implicit AND, daty due/scheduled/starts/created/done/cancelled/happens, no/has date; `sort by`, grouping/limiting na osobnych instrukcjach. W boolean wyrażeniach każdy filtr w delimiterach, uppercase AND/OR/NOT/XOR; precedence NOT→XOR→AND→OR. Naturalny język jest czytelny, ale składnia delimiterów i „najbliższy weekday, może wczoraj" są pułapkami do odrzucenia w quick-add. [S36–S38]

GitHub: `repo:`, `project:OWNER/NUMBER`, `is:open|closed`, `label:`, `assignee:`, `author:`, `author:app/NAME`, `created:`/`updated:` + ISO ranges/comparators, `no:label|assignee|project`, `in:title,body`, negacja `-label:...`, @me; implicit AND, repeated labels AND, comma labels OR. Nie używać comma równocześnie w takim sensie i jak Todoist wielu list bez jawnego trybu importu. [S39]

Things ma stałe Inbox/Today/Anytime/Upcoming/Someday/Logbook i filtrowanie tagami/parametrami automation, nie potwierdzono dowolnego publicznego query DSL. TickTick: Smart List i Regular List; built-ins Today/Tomorrow/Next 7 Days/Inbox/Assigned to Me oraz FAQ All/Won't Do/Completed; Normal i Advanced filters, list/tags/date/content w oficjalnym indeksie. Dokładny limit zagnieżdżeń i publiczny tekstowy język Advanced: UNVERIFIED, bo fetch pusty. [S31,S42,S43]

### 6. Quick-add — dowody

Todoist bieżący Quick Add: `p1|p2|p3`, label `%name` (`@` przejściowo), project `#name`, section `/name`, collaborator `+name`, deadline `{march 30}`, natural dates/recurrence, reminders `!14:00|!30 min before`. Nie potwierdza tokenu duration na tej stronie. Język Smart Date zależy od UI language i jeden naraz; Polish wymieniony, ale pełny zakres polskich recurrence phrases wymaga testów. [S55,S56]

Chrono: English default; README locale list zawiera m.in. ar/fi/fr/id/it/ja/nl/ru/uk/vi oraz partial de/es/ko/pt/sv/zh, bez `pl`. Parse reference instant+timezone, forwardDate, date ranges, parsers/refiners. Nie dokumentuje recurrence engine. Nie mylić ru/uk ze wsparciem polskiego; nie obiecywać polskiego przez samo podpięcie chrono. [S44]

### 7. Overview cross-project

Linear My Issues: Assigned/Created/Subscribed/Activity; focus grouping priorytetyzuje pilne/SLA/blockers/cycle/active/triage/backlog/completed. Inbox: subscribed notifications, priority, read/unread, snooze, reminders; nie jest capture inbox z GTD. Insights: count, estimate effort, cycle time start→complete, lead time create→complete, triage time, age; filtrowane tabelki i drill-down. [S45–S47]

Plane Your work: cross-project Summary/Assigned/Created/Subscribed, workload overview i recent activity. Jira gadgets: Assigned To Me, Filter Results, Created vs Resolved, Pie Chart i statystyki. Todoist Upcoming agreguje projekty, week planning i Plan sidebar z overdue/all-day/time-blocked oraz unscheduled deadline-only do 7 dni; future recurrence poza next występuje tylko po włączeniu calendar projection. Height overview UNVERIFIED. [S48–S50,S57]

Taskoid panele v1 w kolejności użyteczności: (1) Needs your decision: pytania/approval/review od agentów, (2) Today + zaplanowane minuty/capacity człowieka, (3) Deadline risk i overdue, (4) Running/blocked/stale agent tasks z agentem i last update, (5) cross-project next actions oraz projects without next action, (6) Inbox intake, (7) current cycle scope/completed/remaining, (8) recent activity/finished work. Panele to saved queries; drill-down obowiązkowy. Needs decision to stan uwagi/handoff, nie mylenie z in-progress. Agent wall-clock ≠ wysiłek człowieka. Później throughput/lead/cycle percentyle i velocity, bez oceniania produktywności liczbą tasków lub punktów.

## Comparison tables (dalsze)

| Obszar | v1 Taskoid | Later | Odrzucone teraz |
|---|---|---|---|
| List | hierarchia, sections, bulk edit, keyboard, Today/Inbox | rozbudowane review workflows | drugi model zadań dla GTD |
| Kanban | status columns, custom state names, jedna swimlane, display fields, collapse completed, saved filters, soft WIP | hard WIP/policies, cumulative flow | workflow engine z Jira |
| Table | inline typed cells, reorder/resize/visible columns, multi-sort/filter/group persisted per-view | pivot, aggregates, formula columns | klon Notion/Airtable |
| Calendar | agenda/day/week/month, drag start/time/duration, unplanned sidebar, all-day vs timed | bidirectional calendar sync, conflict auto-resolution | Motion-style autoscheduler |
| Timeline | brak zobowiązania v1; date fields gotowe | start–deadline bars, dependencies, zoom | critical path/resource leveling |
| Cycles | opcjonalne planning/active/closed, scope snapshot, close preview/carry-over choice, count/points | velocity trends i burndown/burnup UI | Scrum roles/poker/team ceremonies |
| Estimates | none/points, osobne estimate_minutes; t-shirt jako label skali | project hour mode i multiple schemes | sumowanie points+hours |
| Personal methods | GTD templates/queries, Today/Upcoming, waiting/someday | Eisenhower 4-panel i guided weekly review | wymuszony GTD status machine |
| Custom fields | text, number, select, multiselect, date, bool, URL, actor, task relation | formula/rollup/files/more schemas | arbitrary JS/SQL formulas |
| Queries | typed AST + UI builder + DSL, actor provenance, relative dates, sort | historical event predicates, joins/aggregates | arbitrary SQL/plugins |
| Recurrence | schedule/completion basis + ledger, exceptions/skip/end | business calendar and advanced RRULE | NLP string as only storage |
| Quick-add | deterministic EN/PL subset + preview + explicit tokens | wider locale coverage, optional AI suggestions | silent ambiguous creation |
| Overview | decision inbox, stale/blockers/risk/Today/projects | analytics/dashboard builder | decorative metric wall |

## Recommendation for Taskoid

### Model workflow/status

`Workflow(id, workspace_id, project_id?, default_state_id, version)`; `WorkflowState(id, workflow_id, name, category, color, rank)`; category enum `backlog|unstarted|started|completed|cancelled`. Stable IDs; name change must not break queries. Defaults Backlog/Todo/In Progress/In Review/Done/Cancelled; In Review belongs Started. `Task.status_id` required; Inbox is intake/project-null queue, not sixth user status category. Waiting-for/blocked/deferred are orthogonal facets/relations. Project move maps state by stable ID within same workflow, else explicit compatible category; cannot silently mark done. Reopen logs transition; completed_at and cancelled_at derived separately. Category changes with existing tasks require explicit migration preview; no invisible historical re-bucketing. Delete in-use state only with explicit replacement, preserving events. No task creation in terminal state by default only if caller explicitly asks and policy permits.

Board `SavedView` stores source scope, query AST/version, layout, group_by, sub_group_by?, sort[], visible_properties[], field widths/order, collapsed_groups, completed_policy, density. Board drop changes group value and rank atomically. Multi-value label groups may show task multiple times: either use explicit primary label or disable ambiguous drag. Arbitrary custom query is not automatically invertible for create/drop. Manual rank stored separately per ordering scope, not one rank accidentally shared between unrelated personal views. Field-sorted mode cannot manual-drag reorder without switch confirmation. Soft WIP shows `full_count/visible_count/limit` where full_count uses saved board query before temporary quick filters; all board mutations re-evaluate and API returns warning. Hard WIP later because concurrent agents require atomic server enforcement.

### Model sprint

`Cycle(id, workspace_id, project_id?, name, goal?, planned_start_on, planned_end_on, timezone, state:planning|active|closed|cancelled, actual_started_at?, closed_at?, estimate_scheme_id?, metric_unit:count|points|minutes, carryover_policy:ask|backlog|next, order_key, created_by_actor_id)`.

`CycleMembership(id, cycle_id, task_id, added_at, removed_at?, source_cycle_id?, planned_at_start, estimate_at_commitment, outcome_at_close?)`; active membership at most one per task, historical many. `CycleEvent`/daily snapshots persist scope, estimates, complete/reopen/cancel, so reports can be reconstructed. `CycleSnapshot` freezes baseline, final scope/done/cancelled/carryover. Close preview offers leave historical unfinished (no active membership), return to backlog, or move to chosen upcoming cycle; no task cloning, IDs/dependencies preserved; retries idempotent. Default `ask`, not forced auto-rollover. One active cycle per scope v1. Counts always available; numeric points optional; t-shirt XS/S/M/L/XL maps to chosen numeric scale for velocity, otherwise category-only has no arithmetic. Hours/durations separate from points. Burndown math from Findings; freeze stats and label live task list accordingly.

### Custom field schema

v1 `text`, `number` (decimal + unit/format), `single_select`, `multi_select`, `date` (all-day/timed, optional range), `boolean`, `url`, `actor` (human/service-agent; not only person), `task_relation` (typed related/blocks/blocked_by, normalized edge not string). Built-in title/body/status/priority/project/labels/due/deadline/start/estimate/audit are not arbitrary duplicate custom fields. `created_by`, `updated_by`, timestamps read-only system fields; attachments core records, not v1 file-cell engine. Field definitions have stable ID, name, scope, type, options, rank, archived flag; store select option IDs, not names. Query values typed and indexed. Later `formula` restricted pure expression AST with allowlist/no IO; relation aggregation/rollup, richer duration/currency/email/phone when real need. No JS execution/SQL fragments. Relation target authorization checked on read and write; do not leak inaccessible task titles through cells.

<!-- part 3/4 of the shorter stream -->

### Filter DSL: formal grammar

Kanoniczna składnia jawnie rozdziela warunki AND, nie zgaduje implicit AND pomiędzy słowami. UI builder, tekst, SDK i agent API operują na tym samym wersjonowanym, typowanym AST. `:` jest aliasem `=` dla krótkich property filters; nie dziedziczy wszystkich niejednoznaczności Todoist. W przykładach sortowanie jest częścią definicji widoku.

```ebnf
query         = expression, [ order_clause ] ;
expression    = or_expr ;
or_expr       = and_expr, { ("OR" | "|"), and_expr } ;
and_expr      = not_expr, { ("AND" | "&"), not_expr } ;
not_expr      = { "NOT" | "!" }, atom ;
atom          = "(", expression, ")" | predicate ;
predicate     = field, comparison, scalar
              | field, [ "NOT" ], "IN", "(", scalar, { ",", scalar }, ")"
              | field, "IS", [ "NOT" ], "EMPTY" ;
comparison    = "=" | ":" | "!=" | "<" | "<=" | ">" | ">=" | "~" ;
field         = builtin | "cf", "[", string, "]" ;
builtin       = "id" | "title" | "text" | "status" | "status.category"
              | "project" | "project.path" | "section" | "label" | "priority"
              | "due" | "deadline" | "start" | "planned_for"
              | "assignee" | "assignee.kind" | "assignee.agent"
              | "created_by" | "created_by.kind" | "created_by.agent"
              | "updated_by" | "updated_by.kind" | "updated_by.agent"
              | "created_at" | "updated_at" | "completed_at" | "cancelled_at"
              | "cycle" | "estimate.points" | "estimate.minutes"
              | "recurring" | "is_subtask" | "parent" | "blocked" | "rank" ;
scalar        = string | number | iso_date | iso_timestamp | duration
              | relative | identifier | function ;
relative      = "today" | "tomorrow" | "yesterday" | "overdue"
              | "next7d" | "this_week" | "next_week" | signed_days ;
function      = "me", "(", ")"
              | "human", "(", string, ")"
              | "agent", "(", string, ")"
              | "now", "(", ")"
              | "startOfWeek", "(", ")"
              | "currentCycle", "(", ")" ;
order_clause  = "ORDER", "BY", sort_term, { ",", sort_term } ;
sort_term     = field, [ "ASC" | "DESC" ] ;
identifier    = letter, { letter | digit | "_" | "-" } ;
number        = [ "-" ], digit, { digit }, [ ".", digit, { digit } ] ;
duration      = digit, { digit }, ("m" | "h" | "d" | "w") ;
signed_days   = ("+" | "-"), digit, { digit }, "d" ;
iso_date      = year, "-", month, "-", day ;
iso_timestamp = iso_date, "T", hour, ":", minute,
                [ ":", second ], ("Z" | offset) ;
string        = double_quoted_string | single_quoted_string ;
```

Lexical contract: whitespace separates tokens, keywords/operators case-insensitive; identifiers ASCII, nazwy Unicode zawsze w quoted string. Strings mają JSON-style escapes (dla single-quote analogicznie); longest-match rozpoznaje ISO/date/duration przed number; `year/month/day/hour/minute/second/offset`, `letter`, `digit` są terminalami leksykalnymi z walidacją kalendarza. Invalid date/type/operator to błąd z pozycją, nie broadening do „all". Nie obsługiwać arbitrary function call, regex ani JS. Parser format→parse musi zachowywać AST. Sort nie jest predicate; `ORDER BY` występuje raz na końcu. Brak limit w saved-view DSL v1 — pagination/limit w API osobno. Precedence NOT > AND > OR, nawiasy jawne. Query ma objętościowe/depth guardrails, ale liczby ustalać po benchmarku, nie udawać odziedziczonych limitów.

Typed semantics:
- `status`/project/label/actor i cf resolved do stable IDs podczas zapisu. Display names są tylko wejściem; rename nie psuje query. `cf["Risk"]` trzeba jednoznacznie rozwiązać do field ID, duplicate name zwraca candidates.
- `status.category` pięć kategorii workflow. Cross-project filtrowanie po kategorii jest stabilne mimo różnych nazw statusów.
- Multi-value `label = x` oznacza contains x; `label IN (x,y)` any-of, `label=x AND label=y` all-of, `label NOT IN (...)` none-of. EMPTY = pusty zbiór. Task relation cf analogicznie membership.
- Dla nullable scalar `= value` false przy braku wartości, `!= value` jest logicznym dopełnieniem i obejmuje empty. Relational `< > <= >=` false przy empty; `IS EMPTY` jawne. `NOT` zawsze pełne boolean complement; UI ujawnia semantykę. Odrzucono JQL/SQL null surprise.
- `~` literal Unicode-normalized case-folded contains na title/text/text-cf; `text` obejmuje title+description, nie comments. Nie regex. Search backend można wymienić bez zmiany AST.
- `priority` p1–p4, p1 najwyższy, p4 none. Sort priority ASC = pilne najpierw; null dla pozostałych pól zawsze last, stable final tie-break task ID. Ręczny `rank` byte-lexicographic.
- `due` oznacza tylko Taskoid due, `deadline` tylko deadline; bez ukrytego fallback. Date-only `= today` = lokalny dzień; timestamp comparison z dniem używa granicy lokalnego dnia. `next7d` = [start today, start today+7 dni), czyli dziś + kolejnych sześć dat, NIE rolling 168 h. `next_week` według ustawionego week_start w zapisanym widoku. `+7d` to lokalna data 7 dni po dzisiejszej.
- Dla daty `= next7d/this_week` oznacza zawieranie w oknie; `< window` przed początkiem, `> window` po końcu; UI preferuje jednoznaczne jawne granice. `due = overdue` = active/nonterminal z due przed dzisiaj (all-day) lub timed due przed now; identyczna reguła osobno deadline. Jawne `due < today` nie dodaje status filter.
- View zapisuje IANA timezone i week_start (domyślnie właściciela); multi-device wynik względnych dat taki sam. UI pokazuje timezone. Relative queries odświeżają się po granicy dnia i zmianie danych, nie tylko po ponownym otwarciu.
- Actor to principal human/agent. `agent("claude-code")` rozwiązuje konkretną zarejestrowaną tożsamość agenta, NIE model/treść nazwy; dodatkowo `assignee.agent` narzędzie/family agenta. `created_by` faktyczny principal z tokenu, nie dowolne pole podawane przez caller. Token ID/run ID i ewentualny acting_on_behalf_of pozostają w audycie. Nie utożsamiać stwórcy, wykonawcy i aktualizującego.
- Scope queries to authorized nonarchived tasks, również completed/cancelled. Default UI view ma jawny AST active-filter; „all" i completed mogą istnieć. API always AND authorization/scope przed zwróceniem wyników; NOT nie omija ACL.

### 20 examples

```text
1. status.category IN (unstarted, started) ORDER BY priority ASC, due ASC
2. project = "Taskoid" AND status.category != completed
3. label = "waiting" AND NOT status.category IN (completed, cancelled)
4. priority IN (p1, p2) AND due = next7d
5. due = today ORDER BY priority ASC, rank ASC
6. due = tomorrow
7. due = overdue ORDER BY due ASC
8. due IS EMPTY AND deadline IS EMPTY
9. deadline = next7d AND status.category NOT IN (completed, cancelled)
10. start <= today AND status.category = unstarted
11. assignee = me() AND (due = today OR due = overdue)
12. assignee.kind = agent AND status.category = started
13. assignee = agent("claude-code") AND blocked = true
14. created_by.kind = agent AND created_at >= -7d
15. created_by = agent("t3-code") AND project = "Website"
16. updated_by = agent("codex") AND updated_at >= today
17. updated_at < -7d AND status.category = started ORDER BY updated_at ASC
18. cf["Risk"] = "High" AND cf["Budget"] >= 1000
19. text ~ "postgres migration" AND NOT label = "someday"
20. cycle = currentCycle() AND recurring = false ORDER BY estimate.points DESC, priority ASC
```

W przykładzie 2 cancelled nie jest wykluczone; jeśli „active" ma wykluczać obie terminalne kategorie, użyć query 1 lub NOT IN, nie ukrytej heurystyki. Przykład 10 nie obejmuje EMPTY start — aby traktować brak jako dostępny, `(start IS EMPTY OR start <= today) AND ...`. `>= -7d` obejmuje od początku lokalnego dnia sprzed siedmiu dni; do rolling window można dodać później jawny duration arithmetic, nie mylić tego z dokładnymi 168h.

### Todoist → Taskoid migration examples

Ponieważ Todoist `due` = date-first/deadline-fallback, importer używa ekspansji E(X): `due = X OR (due IS EMPTY AND deadline = X)` po mapowaniu Todoist date → Taskoid due. Date-specific filtry mapują bez fallback. Nie mapować `date` na earliest-start.

| Todoist | Taskoid |
|---|---|
| `today` | `due = today OR (due IS EMPTY AND deadline = today)` |
| `tomorrow` | `due = tomorrow OR (due IS EMPTY AND deadline = tomorrow)` |
| `date: today` | `due = today` |
| `date before: today` | `due < today` |
| `deadline: today` | `deadline = today` |
| `no date` | `due IS EMPTY` |
| `no deadline` | `deadline IS EMPTY` |
| `p1` | `priority = p1` |
| `(p1 | p2) & date: today` | `priority IN (p1,p2) AND due = today` |
| `%waiting` (legacy `@waiting`) | `label = "waiting"` |
| `no labels` | `label IS EMPTY` |
| `#Work` | `project = "Work"` (resolved ID) |
| `##Work` | ekspansja do `project IN (...)` resolved subtree IDs, aktualizowana definicją scope; nie sam prefix nazwy |
| `/Meetings` | `section = "Meetings"`, z resolution na właściwe section IDs |
| `assigned to: me` | `assignee = me()` |
| `!assigned` | `assignee IS EMPTY` |
| `added by: me` | `created_by = me()` |
| `created after: -7 days` | `created_at > -7d` (sprawdzić zgodność daty/granicy w importer tests) |
| `search: login` | `text ~ "login"` (uwaga multiword semantics Todoist to all words, nasz `~` literal phrase) |
| `recurring` | `recurring = true` |
| `subtask` | `is_subtask = true` |
| `overdue` | `due = overdue OR (due IS EMPTY AND deadline = overdue)` z testami timed/all-day |
| `today, overdue` | Dwa panele/listy wyników, nie OR; każda z osobną ekspansją |

`next 7 days`/`7 days` Todoist wymaga testu granic w importerze: nie deklarować identycznego inclusion-day z pamięci. W Taskoid `next7d` jest jawnie today+6. `assigned by`, shared workspace predicates i uncompletable bez pola docelowego oznaczyć migration warning, nie ignorować. Multiword Todoist `search: send email` tłumaczyć na `text ~ "send" AND text ~ "email"`, nie phrase, jeśli zachowujemy udokumentowane all-words.

### Quick-add token spec

Przykłady:
`Napisać testy jutro o 10:00 na 45 min #Taskoid @tests p1 {do piątku} assign:agent:claude-code`
`Review migration tomorrow 10:00 for 45m #Taskoid %backend p1 deadline:2026-11-13`
`Podlać rośliny co! 3 dni #Dom`

Tokeny Taskoid v1:
- `p1|p2|p3|p4` jako standalone token; default p4; konflikt dwóch różnych priorytetów wymaga podglądu wyboru, nie cichego „last wins".
- `#project` lub `#"Project name"`; `/section` po wybranym projekcie; resolved stable IDs, nazwy duplicate/nieznane → candidates/create confirmation. Brak projektu = Inbox, nie zgadywanie repo.
- `@label` OR `%label` (oba równoprawne aliasy Taskoid; `%` ułatwia współczesny import Todoist). Nie używać `@` jednocześnie dla assignee. `@"Needs review"` supported.
- `assign:me`, `assign:human:<id>`, `assign:agent:<id>`; autoryzacja niezależna od samego parsera. Plus-assign Todoist można obsłużyć w trybie compatibility, nie obowiązkowo w v1.
- `due:YYYY-MM-DD` lub `due:"tomorrow 10:00"`; `start:...`; `deadline:...` i `{...}` jako deadline alias; `for:45m`, `for 45m`, `na 45 min` duration estimate. `at`/`o` wiąże godzinę z datą; brak daty przy samej godzinie wymaga przewidywalnego preview.
- `every day|week|month|year`, `every 2 weeks`, `every Monday`, `every! 3 days`; PL `codziennie`, `co tydzień`, `co 2 tygodnie`, `w każdy poniedziałek`, `co! 3 dni` oraz `3 dni po ukończeniu`. `!` znaczy completion basis tylko bezpośrednio przy every/co; nie negacja lub reminder. Start/ending/until i `od`/`do` parsowane tylko w recurrence span i z preview.
- EN date subset: today/tomorrow/day after tomorrow, next weekday, in N days/weeks, explicit ISO i godzina/range. PL: dziś/dzisiaj/jutro/pojutrze, za N dni/tygodni, nazwy dni z odmianami (poniedziałek/poniedziałku, wtorek/wtorku, środę/środa itd.), `w najbliższy...`, `w przyszły...`, DD.MM.YYYY, ISO, 24h `o 14:30`. Rozróżnienie „najbliższy" vs „przyszły" publikować i testować; bare weekday zawsze future-or-today z warning, nigdy milczące „wczoraj".

Pipeline: explicit tokens poza quote/escape spans → resolution → lokalny deterministyczny date/duration/recurrence parser → AST → preview chips z absolutną datą/timezone/basis → użytkownik zatwierdza → transactional create. Zachować original_text, recognized spans, parser version, locale/reference instant/timezone oraz normalized representation. Nie usuwać niepewnych fragmentów z title; kliknięcie chipu przywraca tekst. `\#`, `\@`, quoted text i URL/email nie są tokenami. Rozpoznawać pełne granice wyrazów, by „p1" w identyfikatorze lub „monthly" w tytule nie znikało przypadkiem. Każda nieobsługiwana fraza recurrence zostaje tekstem i pokazuje „nie rozpoznano", nigdy jednorazowym taskiem udającym cykliczny.

Shared TS core obejmuje lexer/parser/AST/relative dates/recurrence generator, używany identycznie przez macOS/iOS/web/API. Chrono można dołączyć dla EN i innych wspieranych locales, nie jako jedyny parser PL. PL v1 własna ograniczona gramatyka + golden corpus: odmiany, diakrytyka, DD.MM ambiguity, locale, daylight saving Europe/Warsaw, month end (31→policy), leap day, early/late completion, double completion retry i undo. Recurrence przechowuje typowane reguły i basis, nie oryginalny NLP string. AI suggestions później, opcjonalne, nigdy bez preview ani jako źródło deterministycznych dat dla agent API. Agent API preferuje structured fields/AST, NLP tylko narzędzie pomocnicze.

Rationale: alternatywy odrzucone to Todoist string-only parser jako publiczny kontrakt, pełne JQL z history predicates, SQL/custom JS, mieszanie @ dla label/person, autoscheduling bez ręcznej kontroli oraz niepotwierdzona obietnica polskiego Chrono. Zapożyczamy per-view state Airtable/Notion, proste cycles Linear, elastyczność close Jira/Plane, AST/PQL i deterministyczny typowany audit, ale nie ich wszystkie pułapki.

<!-- part 4/4 of the shorter stream -->

KOREKTA: bezpośredni fetch [S56] potwierdził wyłącznie Polish jako język INTERFEJSU; nie potwierdza wprost polskiego date parsera. W Findings §6 czytaj: „Polish jest wymieniony jako UI language; artykuł mówi, że Smart Date używa wybranego języka, lecz fallback do EN występuje dla niewspieranych. Polski parser Todoist i zakres polskich recurrence phrases pozostają UNVERIFIED". Chrono wniosek bez zmian. [S59] potwierdza `sort by <property> [reverse]`, wielopoziomowo liniami, w Obsidian Tasks.

| System | Dane/table | Per-view state | Co zapożyczyć / czego nie deklarować |
|---|---|---|---|
| Notion | Typy text/number/select/multi/date/people/relation/formula/rollup i inne | visibility/filter/sort/group/subgroup; personal/shared | typowanie i soczewki; nie cały page/database engine [S32,S33,S53] |
| Airtable | szeroki zestaw pól w tym linked record/formula/lookup | hidden fields/order/filters/groups/sorts, collaborative/locked | jeden rekord, wiele views; nie pełny spreadsheet runtime [S34,S54] |
| Linear | issue List/Board; Insights analytical table | osobiste display overrides i workspace defaults | szybkie issue UX; issue spreadsheet i arbitrary custom fields UNVERIFIED [S03,S47] |
| Plane | list/board/table oraz custom typed properties w PQL | saved filters/layout/display/sort | PQL i saved View, nie wszystkie enterprise reguły [S08,S09,S35] |
| Height | dokładne typy i table UX UNVERIFIED | UNVERIFIED | historyczna inspiracja wymaga odzyskanego źródła [S57] |

## Open questions / UNVERIFIED items

1. Status całego researchu `partial`, nie pełne potwierdzenie wszystkich właściwości produktów.
2. Focalboard `https://www.focalboard.com/guide/user/`: trzy próby `HTTP 530 Unknown Status`. Alternatywa oficjalna [S15] Mattermost Boards. WIP, swimlanes, collapse completed i trwałość saved-view ustawień Focalboard UNVERIFIED.
3. `https://support.atlassian.com/trello/docs/changing-views/`: `HTTP 404`. Alternatywy [S16] Trello views, [S17] filters, [S18] katalog Power-Ups. Potwierdzona jest ścieżka Power-Up, nie pełny negatywny audyt natywnych WIP/swimlanes.
4. `https://linear.app/docs/list-layout` oraz `https://linear.app/docs/estimates`: `HTTP 404`. Alternatywy [S03] Display options i [S52] Creating issues. Issue List/Board potwierdzone, issue-table i arbitrary custom field types UNVERIFIED. Linear WIP/collapse-completed niepotwierdzone.
5. `https://support.atlassian.com/jira-software-cloud/docs/create-a-sprint/`: `HTTP 404`. Alternatywa [S12] Enable sprints potwierdza name/duration/start/end/goal i actual-start reporting.
6. `https://height.app`: `read ECONNRESET` ×3. Wtórne informacje o zakończeniu działania bez pobranego oficjalnego komunikatu; historyczne custom attributes, table i overview Height UNVERIFIED.
7. TickTick [S29,S42]: bezpośredni fetch pusty/truncated; recurrence trzy basis i Normal/Advanced filters potwierdzone tylko fragmentami WebSearch. Składnia advanced, limity nesting, missed/early/DST i stop-after-count UNVERIFIED.
8. JQL operators [S40]: excerpt ograniczony do `=`, `!=`, początku `>`; complete IN/NOT IN/null matrix UNVERIFIED. Pełniejsze źródło comparator to PQL [S35].
9. Polski parser Todoist: UI Polish potwierdzony, Smart Date PL nie potwierdzony wprost przez [S55,S56]. Chrono README bez pl. Gotowa biblioteka PL+recurrence UNVERIFIED.
10. Trello filter page ma niespójność „5" vs sześć kategorii. Linear tworzenie issue ma etykietę „No priority (0)" w sekcji estimate — niejasność docs.
11. Exact fractional/LexoRank implementation Trello/Linear/Plane/Focalboard, rank key lengths i rebalance thresholds UNVERIFIED. LexoRank [S20] dotyczy Server/DC.
12. Decyzje produktowe przed implementacją: (a) czy v1 calendar na wszystkich trzech platformach czy agenda-first; (b) czy sprints v1 mają tylko snapshots czy również wykresy; (c) czy `due` nazwać w UI „Planowane"; (d) zakres calendar integrations; (e) polityki month-end/DST i user timezone; (f) query guards i performance limit po pomiarach; (g) tożsamość agenta względem narzędzia i sesji; (h) czy solo default dopuszcza project-null inbox.
13. Worker nie utworzył pliku (zakaz w jego instrukcji nadrzędnej); StructuredOutput niedostępne; raport przekazano do orkiestratora, który zapisał ten plik. Brak 429/usage-limit.

## Sources

Wszystkie daty dostępu: **2026-11-09**. „Indeks" = fetched now via WebSearch, nie odczyt pełnego dokumentu.

1. [S01] Todoist, Introduction to filters — https://www.todoist.com/help/articles/introduction-to-filters-V98wIH
2. [S02] Linear, Board layout — https://linear.app/docs/board-layout
3. [S03] Linear, Display options — https://linear.app/docs/display-options
4. [S04] Linear, Filters — https://linear.app/docs/filters
5. [S05] Linear, Use cycles — https://linear.app/docs/use-cycles
6. [S06] Plane, Work Item States — https://docs.plane.so/core-concepts/issues/states
7. [S07] Plane, Cycles — https://docs.plane.so/core-concepts/cycles
8. [S08] Plane, Display options — https://docs.plane.so/core-concepts/issues/display-options
9. [S09] Plane, Views — https://docs.plane.so/core-concepts/views (indeks)
10. [S10] Atlassian, Configure columns — https://support.atlassian.com/jira-software-cloud/docs/configure-columns/
11. [S11] Atlassian, Complete a sprint — https://support.atlassian.com/jira-software-cloud/docs/complete-a-sprint/ (indeks)
12. [S12] Atlassian, Enable sprints — https://support.atlassian.com/jira-software-cloud/docs/enable-sprints/
13. [S13] Taiga community, Quick intro to Scrum module — https://community.taiga.io/t/quick-intro-to-scrum-module/124
14. [S14] OpenProject, Backlogs Scrum — https://www.openproject.org/docs/user-guide/backlogs-scrum/ ; Agile boards — https://www.openproject.org/docs/user-guide/agile-boards/
15. [S15] Mattermost, Work with cards — https://docs.mattermost.com/end-user-guide/project-management/work-with-cards
16. [S16] Trello, Views — https://trello.com/views
17. [S17] Trello, Filtering for cards on a board — https://support.atlassian.com/trello/docs/filtering-for-cards-on-a-board/
18. [S18] Trello Power-Ups catalog — https://trello.com/power-ups/category/board-utilities (indeks); Kanban WIP by Corrello — https://trello.com/power-ups/5e621e477907d7774380f551/kanban-wip-by-corrello (indeks)
19. [S19] Rocicorp fractional-indexing — https://github.com/rocicorp/fractional-indexing
20. [S20] Atlassian, Managing LexoRank — https://confluence.atlassian.com/adminjiraserver/managing-lexorank-938847803.html (indeks); https://support.atlassian.com/jira/kb/understanding-and-managing-lexorank-in-jira-server/ (indeks)
21. [S21] David Allen Company, What is GTD — https://gettingthingsdone.com/what-is-gtd/
22. [S22] GTD Weekly Review — https://gettingthingsdone.com/2009/05/the-gtd-weekly-review/ ; PDF https://gettingthingsdone.com/wp-content/uploads/2016/04/GTD-WeeklyReview.pdf (indeks)
23. [S23] TickTick, Eisenhower Matrix — https://help.ticktick.com/articles/7055782055577124864 (indeks); Rules https://help.ticktick.com/articles/7055782040439881728 (indeks)
24. [S24] Sunsama, Daily Planning — https://help.sunsama.com/docs/daily-planning (indeks)
25. [S25] Sunsama, Timeboxing — https://help.sunsama.com/docs/timeboxing-concepts-and-principles (indeks)
26. [S26] Motion, Reference Auto-scheduling — https://www.usemotion.com/help/time-management/auto-scheduling/reference-auto-scheduling (indeks); task fields https://www.usemotion.com/help/project-management/task (indeks)
27. [S27] Akiflow, Time blocking — https://akiflow.com/features/time-blocking (indeks); https://product.akiflow.com/help/articles/5397877-how-to-plan-a-perfect-week (indeks)
28. [S28] Todoist, Introduction to recurring dates — https://www.todoist.com/help/todoist/features/introduction-to-recurring-dates-YUYVJJAV
29. [S29] TickTick, Set Up Recurring Tasks — https://help.ticktick.com/articles/7055782206349770752 (indeks; direct fetch pusty)
30. [S30] Things, Repeating To-Dos — https://culturedcode.com/things/support/articles/2803564/
31. [S31] Things, URL Scheme — https://culturedcode.com/things/support/articles/2803573/ (indeks); https://culturedcode.com/things/support/articles/9596775/ (indeks)
32. [S32] Notion, Database properties — https://www.notion.com/help/database-properties
33. [S33] Notion, Views filters and sorts — https://www.notion.com/help/views-filters-and-sorts
34. [S34] Airtable, Field types overview — https://support.airtable.com/docs/field-types-overview
35. [S35] Plane, Plane Query Language — https://docs.plane.so/core-concepts/issues/plane-query-language
36. [S36] Obsidian Tasks, About Queries — https://publish.obsidian.md/tasks/Queries/About+Queries
37. [S37] Obsidian Tasks, Combining Filters — https://publish.obsidian.md/tasks/Queries/Combining+Filters
38. [S38] Obsidian Tasks, Filters — https://publish.obsidian.md/tasks/Queries/Filters
39. [S39] GitHub, Searching issues and pull requests — https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests
40. [S40] Atlassian, JQL operators — https://support.atlassian.com/jira-software-cloud/docs/jql-operators/ (truncated)
41. [S41] Atlassian, JQL functions — https://support.atlassian.com/jira-software-cloud/docs/jql-functions/ (indeks)
42. [S42] TickTick, Filters — https://help.ticktick.com/articles/7055782240994721792 (indeks)
43. [S43] TickTick, Manage Tasks with Lists — https://help.ticktick.com/articles/7055782283059396608 (indeks); FAQ https://help.ticktick.com/articles/7055792921664028672 (indeks)
44. [S44] chrono-node README — https://github.com/wanasit/chrono
45. [S45] Linear, My Issues — https://linear.app/docs/my-issues
46. [S46] Linear, Inbox — https://linear.app/docs/inbox
47. [S47] Linear, Insights — https://linear.app/docs/insights
48. [S48] Plane, Your work — https://docs.plane.so/your-work (indeks); https://docs.plane.so/introduction/tutorials/organize-and-view-work (indeks)
49. [S49] Atlassian, Dashboard gadgets — https://support.atlassian.com/jira-cloud-administration/docs/use-dashboard-gadgets/ (indeks)
50. [S50] Todoist, Plan your week with Upcoming — https://www.todoist.com/help/articles/360012582940
51. [S51] Wtórne wyniki Height shutdown — nie użyte jako potwierdzenie.
52. [S52] Linear, Creating issues — https://linear.app/docs/creating-issues
53. [S53] Notion, Tables — https://www.notion.com/help/tables
54. [S54] Airtable, Getting started with views — https://support.airtable.com/docs/getting-started-with-airtable-views
55. [S55] Todoist, Task Quick Add — https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhp (page update 2026-09-01)
56. [S56] Todoist, Change languages — https://www.todoist.com/help/articles/change-languages-in-todoist-EJZMow (Polish UI; parser PL UNVERIFIED)
57. [S57] Height — https://height.app (ECONNRESET); https://x.com/height_app?lang=en (indeks)
58. [S58] Atlassian, Kanban tutorial — https://www.atlassian.com/agile/tutorials/how-to-do-kanban-with-jira (indeks)
59. [S59] Obsidian Tasks, Sorting — https://publish.obsidian.md/tasks/Queries/Sorting

KONIEC RAPORTU (krótszy strumień, 4 części).
