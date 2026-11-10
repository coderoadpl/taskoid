<!-- Delivered inline by research unit 07 (gpt-6.1-sol, lane: mech) in 6 parts; written to file by the orchestrator. Status: partial (focalboard.com HTTP 530, some 404s; official alternative sources used). An earlier shorter stream from the same unit is kept as 07-views-methodologies-and-filters--draft-a.md. -->

# Views and methodologies to support: Kanban, Scrum, GTD, calendar/timeline/table, custom fields, and filter query languages

## Summary (10–20 bullet key findings, each with a source reference)

Stan badania: 2026-11-09. Wszystkie daty dostępu do źródeł poniżej: **2026-11-09**. „Rekomendacja Taskoid" oznacza autorską propozycję, nie istniejącą funkcję konkurenta. Informacje z wyniku wyszukiwania, których treści strony nie udało się pobrać, są oznaczone jako **wyciąg WebSearch**. Nie sprawdzałem cen ani licencji, bo nie są potrzebne do decyzji o widokach.

- Jeden model zadań i jeden zapisany filtr powinny zasilać listę, tablicę, tabelę i kalendarz; widok nie może być osobnym magazynem kart. To kierunek zgodny z niezależnymi ustawieniami widoków Notion oraz zmianą właściwości przez przeciąganie w Linear i Focalboard. [3,10,31]
- Status musi mieć konfigurowalną nazwę, ale stałą kategorię semantyczną: `backlog`, `unstarted`, `started`, `completed`, `cancelled`. Plane jawnie oddziela nazwę od znaczenia grupy; ukończenie nie może zależeć od położenia kolumny. [5,7]
- Jira rozróżnia statusy i kolumny: wiele statusów może mapować się na jedną kolumnę; za ukończone w kontekście sprintu uznaje elementy w skrajnej prawej kolumnie. Taskoid powinno przejąć mapowanie, ale odrzucić pozycyjną definicję ukończenia. [7,14]
- WIP w Jira jest sygnałem przeciążenia, nie ograniczeniem liczby wyświetlanych kart; liczniki obejmują również elementy ukryte szybkim filtrem. W Taskoid v1 rekomenduję miękki limit oraz jawne rozróżnienie „widoczne / pełny WIP". [7]
- Zmiana kolejności powinna używać leksykograficznych kluczy fractional indexing, nie przeliczania całej listy ani zmiennoprzecinkowych midpointów. LexoRank jest konkretnym rozwiązaniem Jira, a nie nazwą wszystkich takich algorytmów. [11,12]
- Rollover sprintu nie ma jednego standardu: Linear przenosi otwarte zadania automatycznie; Plane pozwala zostawić lub przenieść; Jira daje backlog, istniejący przyszły sprint albo nowy sprint. Dla solo domyślny powinien być jawny przegląd przeniesień. [6,13,14]
- Historia sprintu musi być migawką i strumieniem zdarzeń, nie zapytaniem do aktualnych pól zadań. Linear jawnie rozróżnia zamrożone wykresy od nadal żywej listy; Plane zamraża analitykę po ukończeniu. [6,13]
- GTD wymaga inboxu, następnych działań, oczekiwania i Someday/Maybe oraz cyklicznego przeglądu; nie wymaga osobnego silnika workflow. To widoki i niewielka ilość metadanych ponad wspólnym zadaniem. [22–24]
- Planowany dzień pracy, twardy deadline, najwcześniejszy start i bloki czasu to różne pojęcia. Things oddziela `When` i deadline, Motion oddziela start/duration/deadline, a Sunsama szacowany czas i plan dnia. [21,26–28,42]
- Rekurencja musi jawnie rozróżniać podstawę harmonogramu i datę ukończenia. Todoist: `every` versus `every!`; Things: szablon i osobne kopie; TickTick dokumentuje także konkretne daty. Rekomenduję szablon + osobne wystąpienia. [19–21]
- Zwykłe pola niestandardowe są rozsądnym v1, ale formula/rollup to osobny etap produktu. Notion i Airtable pokazują użyteczność relacji i obliczeń, nie uzasadniają odtwarzania pełnej bazy danych w pierwszym wydaniu. [30,32]
- Dokumentacja Linear opisuje listę i board dla issues oraz timeline dla projektów/inicjatyw; nie jest to dowód na istnienie pełnej tabeli bazodanowej issues. Height nie udało się potwierdzić ze źródła pierwotnego. [3,52]
- Filtr tekstowy i wizualny powinny być dwiema reprezentacjami tego samego typowanego AST. Linear ma zagnieżdżone grupy AND/OR; Plane PQL oferuje już pola, operatory, sortowanie i kontekstowe podpowiedzi. [4,51]
- Ważna zmiana względem starszych poradników Todoist: aktualna dokumentacja używa `%label`; `@` jest jeszcze akceptowane, ale zapowiedziano wycofanie do końca 2026. Dotyczy filtrów i Quick Add. [1,44]
- `chrono-node` dokumentuje wiele locale, ale lista nie obejmuje `pl`; README nie dokumentuje silnika rekurencji. Polski Quick Add w v1 wymaga własnej ograniczonej gramatyki i testów, nie deklaracji „pełne NLP po polsku". [43]
- Dla jednego człowieka sterującego agentami najważniejsze są kolejki decyzji, blokad, przeglądu zmian i braku aktywności, nie rozbudowany dashboard wydajności zespołu. Punktem odniesienia są My Issues/Inbox Linear, Your Work Plane i Upcoming Todoist. [45–50]

## Findings (detailed, grouped by question; exact names/numbers; URL + access date per fact)

### 1. Kanban: semantyka kolumn, WIP, swimlanes, karty i kolejność

**Linear.** Tablica domyślnie grupuje według Status; wtedy kolumny idą w kolejności workflow. Można grupować m.in. po Project, Priority, Cycle, Label i Label group. Sub-grouping daje drugi wymiar, czyli poziome swimlanes; dokumentacja wymienia m.in. zespoły, cykle, osoby i inicjatywy. Kolumny i pasy można ukrywać/zwijać; ukryte kolumny są na końcu i nadal przyjmują drop. `Show empty groups` steruje pustymi grupami. Opisy nie są pokazane na kartach. Board i list nie mają niezależnej kolejności; przeniesienie statusu komendą umieszcza issue na górze, a drag w miejscu upuszczenia. [2: https://linear.app/docs/board-layout; dostęp 2026-11-09]

`Display properties` Linear pozwala wybierać m.in. ID, status, assignee, priority, project, due date, milestone, cycle, estimate, labels, created/updated date, time in status, links oraz dane integracji. Wybór zależy od kontekstu i funkcji workspace. Ustawienia osobiste zapisują się bez `Set as default`; ta komenda ustawia wspólny punkt startowy, nad którym inni mogą mieć preferencje osobiste. Ręczna kolejność jest współdzielona, a nie prywatna. Dokumenty [2,3] nie potwierdzają natywnego limitu WIP — **UNVERIFIED**, nie „Linear nie ma WIP". [3: https://linear.app/docs/display-options; dostęp 2026-11-09]

**Plane.** Stany mają pięć grup: Backlog, Unstarted, Started, Completed, Cancelled. Startowe nazwy to Backlog, Todo, In Progress, Done, Cancelled. Grupa determinuje analitykę, nie napis. Tylko Completed liczy się jako zrobione; Completed/Cancelled kwalifikują do autoarchiwizacji. Istnieje dodatkowa systemowa Triage, ale nie jest ona zwykłym szóstym krokiem produkcyjnym. Stan ma nazwę, kolor i opcjonalny opis; dokładnie jeden stan jest domyślny. Sortowanie odbywa się najpierw po grupie, potem po pozycji w grupie. Usunięcie jest blokowane m.in. dla stanu domyślnego i zawierającego zadania — nie zachodzi automatyczny transfer. Przeniesienie stanu między grupami zmienia semantyczne zaklasyfikowanie jego zadań. Natywny WIP i pełna lista swimlanes Plane: **UNVERIFIED** w zebranych dokumentach. [5: https://docs.plane.so/core-concepts/issues/states; dostęp 2026-11-09]

**Focalboard / Mattermost Boards.** Oficjalna dokumentacja Mattermost pokazuje grupowanie kolumn po polu typu Select; drag zmienia wartość grupującą. `Properties` wybiera właściwości widoczne na kartach; opcja Comments and Description dodaje znaczniki opisu, liczby komentarzy i postępu checklisty. Przy sortowaniu automatycznym karta wraca na pozycję wynikającą z sortowania; bez niego działa ręczny drag. To ważny kontrakt UX: ręczne sortowanie i sortowanie według pola nie powinny jednocześnie udawać, że są nadrzędne. Nie potwierdzono natywnego WIP ani swimlanes. Witryna focalboard.com zwracała HTTP 530 po pierwszej próbie i dwóch powtórzeniach; dokumentacja Mattermost jest oficjalnym źródłem alternatywnym, ale parytet każdej samodzielnej wersji Focalboard z opisem Boards pozostaje **UNVERIFIED**. [10: https://docs.mattermost.com/end-user-guide/project-management/work-with-cards; dostęp 2026-11-09]

**Trello.** Oficjalny katalog widoków opisuje Board, Timeline, Calendar, Dashboard, Table, Map i przekrojowe Workspace Table/Calendar. Listy są elastycznymi kolumnami; nie należy zakładać, że nazwa listy sama definiuje jedną z pięciu kategorii workflow. Oficjalny artykuł Atlassian opisuje `List Limits Power-Up`: maksymalna liczba kart na liście, licznik i limit w nagłówku, żółte podświetlenie po przekroczeniu. To dokumentowany wzorzec ostrzegania; artykuł nie daje podstaw, aby nazywać go twardą blokadą zapisu ani zakładać współczesny natywny WIP bez Power-Up. Własne swimlanes po dowolnym polu, komplet pól kart oraz board-specific filter persistence wymagają osobnego potwierdzenia. [8: https://trello.com/views; 9: https://www.atlassian.com/blog/trello/kanban-data-nave; dostęp 2026-11-09]

**Jira.** Kolumna mapuje jeden lub wiele statusów; status niemapowany ukrywa element również z backlogu. `Column constraints`: `Work item count`, `Work item count, excluding subtasks` lub `None`. Można ustawić minimum i maksimum; czerwony nagłówek sygnalizuje przekroczone maksimum, żółty minimum nieosiągnięte. Liczenie uwzględnia elementy ukryte quick filter. Limity nie zmieniają liczby wyświetlanych elementów. Sprint uznaje za zakończone tylko elementy ze statusami przypiętymi do prawej skrajnej kolumny — Taskoid nie powinno przejąć tej zależności semantyki od layoutu. Oficjalny tutorial Atlassian opisuje swimlanes definiowane JQL. Konkretny limit pól na karcie i wszystkie warianty swimlanes różniące się rodzajem projektu: **UNVERIFIED**. [7: https://support.atlassian.com/jira-software-cloud/docs/configure-columns/; 14: https://support.atlassian.com/jira-software-cloud/docs/complete-a-sprint/; dodatkowy tutorial https://www.atlassian.com/agile/tutorials/how-to-do-kanban-with-jira; dostęp 2026-11-09]

**Fractional indexing / LexoRank — co rzeczywiście wynika ze źródeł.** Biblioteka Rocicorp oferuje `generateKeyBetween(a,b)` i `generateNKeysBetween(a,b,n)`. Klucze są tekstowe, case-sensitive, sortowane bajtowo/leksykograficznie; `localeCompare` nie jest właściwym komparatorem. Można tworzyć klucz przed/pomiędzy/za sąsiadami bez przeliczania całej listy; dla batch insert rozkłada się n kluczy między granicami. README omawia opcjonalny zewnętrzny jitter dla kolizji równoczesnych insertów, ale nie daje gotowego pełnego protokołu synchronizacji. Dokumentacja Jira Server/DC opisuje LexoRank jako string rank i równoważenie ranków między buckets; nie należy przypisywać tej implementacji Linear/Plane/Trello bez źródła. [11: https://github.com/rocicorp/fractional-indexing; 12: https://confluence.atlassian.com/adminjiraserver/managing-lexorank-938847803.html; dostęp 2026-11-09]

**Wniosek dla Taskoid.** Domyślne kolumny = stany workflow; grupowanie po innym polu zmienia to pole, nie status. Karty: tytuł, ID, status, priority, project, assignee/agent, due/deadline, estimate/duration, labels, blocked/review marker; pozostałe opcjonalne. Zwijanie Done/Cancelled i limit ostatnio ukończonych muszą być ustawieniem widoku. Board przechowuje filtr bazowy i jawne ustawienia layoutu, osobisty quick filter nie może wyzerować „realnego WIP". Wszystkie te zdania to rekomendacja, nie opis jednego konkurenta. [uzasadnienie: 2,3,5,7,10]

### 2. Scrum dla jednej osoby: porównanie cykli i sprintów

**Linear cycles.** Długość 1–8 tygodni, opcjonalny cooldown, dzień startu w timezone zespołu; maksymalnie 15 przyszłych cykli. Nazwa i opis są edytowalne. Niezakończone issues z kończącego się cyklu automatycznie przechodzą do następnego; nie ma opcji pozostawienia otwartych w zamkniętym cyklu. Wyjątki obejmują przeniesienie do backlogu/triage i stany terminalne. Velocity to liczba ukończonych issues albo punkty; capacity korzysta z velocity poprzednich trzech zakończonych cykli. Nie zweryfikowano dokładnej agregacji tych trzech wartości — nie zakładać średniej. Wykresy zakończonego cyklu są zamrożoną migawką, choć lista issues pozostaje żywa. [13: https://linear.app/docs/use-cycles; dostęp 2026-11-09]

**Plane cycles.** `Title`, opcjonalny Description i `Date range`; obie daty albo żadna. Bez dat = Draft, przyszły początek = Upcoming, zakres obejmujący dziś = Active, upływ końca albo ręczne zakończenie = Completed. Jedno work item ma jeden cykl w danym momencie. Zakończenie cyklu samo nie zmienia statusów zadań. Można zostawić pending items lub przenieść je do cyklu nadchodzącego/draft; późniejszy transfer obejmuje Backlog/Unstarted/Started, zostawiając Completed/Cancelled. Dokumentacja opisuje także automatyczny rollover w automatyzacji cykli. Wykresy: Work items albo Estimates, punkty lub czas w godzinach; kategorie/t-shirt nie wspierają tych wykresów. `Scope` wyklucza anulowane. Wymienione na stronie przypisania funkcji do planów nie są używane w rekomendacji i pozostają **UNVERIFIED**, ponieważ treść zawierała sygnały nieukończonej dokumentacji tierów. [6: https://docs.plane.so/core-concepts/cycles; dostęp 2026-11-09]

**Jira sprints.** Zamknięcie sprintu pozwala wysłać nieukończone elementy do Backlog, Any future sprint albo New sprint. Subtasks muszą być Done. Za ukończenie odpowiada ostatnia kolumna tablicy. Sprints współdzielone przez tablice mają dodatkową pułapkę: do wybranego celu przenoszone są elementy z tablicy zamykającej sprint, pozostałe otwarte trafiają do backlogu. To argument przeciw takim złożonościom w solo MVP. Pełne bieżące pola API sprintu i konfiguracja estymacji Jira nie były w tym badaniu zweryfikowane. [14: https://support.atlassian.com/jira-software-cloud/docs/complete-a-sprint/; dostęp 2026-11-09]

**Taiga.** Scrum Backlog łączy uporządkowane stories, panel sprintów i wykres projektu. Sprint tworzy się z nazwą i datami początku/końca. Refinement obejmuje drag kolejności, edycję szczegółów, bulk creation i multi-select/move to current sprint; gotowość story jest powiązana z tytułem/opisem/punktami. Role mogą częściowo wnosić estymację story; to zbędne dla jednej osoby. Ikona transferu pozwala przenieść nieukończoną pracę do innego otwartego sprintu, zamykając źródłowy. Istotna różnica metryk: tutorial mówi, że story, którego wszystkie tasks są zamknięte, liczy się jako zamknięte dla metryk/velocity niezależnie od statusu samego story. Nie należy kopiować tej semantyki bez namysłu. [15: https://community.taiga.io/t/quick-intro-to-scrum-module/124; dostęp 2026-11-09]

**OpenProject.** Aktualnie pobrana dokumentacja opisuje Sprint jako osobny obiekt, **nie version**; wskazuje zmianę od 17.3. Pola: name, start date, finish date, opcjonalny goal, wyliczany duration i status planning/active/completed. Story points i estimated hours to różne miary; sprint burndown jest punktowy, task burndown godzinowy. Przy zamknięciu nieukończone można przenieść na początek/koniec Inbox backlog albo do innego sprintu. Backlog ma panel Inbox i opcjonalne buckets obok sprintów; drag, filtrowanie, widoczne punkty i szybka edycja są ważniejsze niż ceremonie. Basic boards nie zmieniają work package przy przeniesieniu, Action boards zmieniają atrybut — to dodatkowy argument za jasnym kontraktem każdego typu tablicy Taskoid. [16: https://www.openproject.org/docs/user-guide/agile-boards/; 17: https://www.openproject.org/docs/user-guide/backlogs-scrum/; dostęp 2026-11-09]

**Estymacja.** Obecność points/czasu potwierdzają Plane i OpenProject. Historyczny changelog Linear wymienia linear, exponential, Fibonacci i T-Shirt; jest dowodem historycznym z 2019, nie wystarczającym potwierdzeniem dzisiejszej konfiguracji. [6,17,18: https://linear.app/changelog/2019-07-04-cycles; dostęp 2026-11-09]

**Co pominąć dla solo.** Planning poker, role-based point contributions, obowiązkowe daily standups, podział na role Scrum, przymus story/task hierarchy, burndown jako cel sam w sobie, porównywanie velocity człowieka i agentów, równoległe sprinty zespołowe i rozbudowane permission schemes. Zachować: sprint goal, jawny zakres, szybkie dzielenie zbyt dużych zadań, capacity review, close-and-carry-over i krótką retrospektywę. To rekomendacja produktu oparta na porównaniu [6,13–17], nie twierdzenie, że formalny Scrum wymaga wszystkich wymienionych mechanik.

### 3. Metody osobiste i potrzebne dane

**GTD — źródła i mapowanie.** Oficjalne pięć kroków to Capture, Clarify, Organize, Reflect, Engage. Clarify rozróżnia actionable i nie-actionable; zadanie wieloetapowe wymaga wyniku projektu i następnego działania. Oficjalny Weekly Review wymienia trzy fazy: Get Clear, Get Current, Get Creative oraz przegląd Action Lists, przeszłego/przyszłego kalendarza, Waiting For, projektów, checklist i Someday/Maybe. [22: https://gettingthingsdone.com/what-is-gtd/; 23: https://gettingthingsdone.com/2009/05/the-gtd-weekly-review/; 24: https://gettingthingsdone.com/wp-content/uploads/2014/10/Weekly_Review_Checklist.pdf; dostęp 2026-11-09; PDF przez wyciąg WebSearch]

Rekomendacja danych Taskoid:

| Potrzeba | Dane | Widok/akcja |
|---|---|---|
| Inbox | `triaged_at = null`, creator, source, captured_at | Szybkie capture; podczas clarify projekt, next action albo someday; bez obowiązkowej daty |
| Next actions | `gtd_bucket = next`, status nie-terminalny, opcjonalny earliest start, blockers | Konteksty jako labels; lista rzeczy możliwych do wykonania teraz |
| Waiting For | `gtd_bucket = waiting`, `waiting_for_actor_id`, `follow_up_on`, powód/blokująca relacja | Osobna kolejka, w tym czekanie na agenta i agent czekający na człowieka |
| Someday/Maybe | `gtd_bucket = someday`, opcjonalny review_on | Poza domyślną listą działania, ale w przeglądzie |
| Projekty | wynik/goal, aktywność, ostatni przegląd, relacje zadań | „Aktywny projekt bez następnego działania" |
| Contexts | labels lub select/multiselect, np. home/calls/deep-work | Filtr po zasobach/kontekście; nie mnożyć projektów |
| Weekly review | `last_reviewed_at` projektu, historia sesji przeglądu; follow-up | Oczyść Inbox, przejrzyj waiting i kalendarz, projekty bez next action, Someday |

`gtd_bucket` i `triaged_at` są propozycją Taskoid, nie polami GTD narzuconymi przez źródła. Nie modelować waiting/someday jako nowych globalnych kategorii workflow. Pole `gtd_bucket` ma wartości `next|waiting|someday|none`; inbox jest stanem przetworzenia wejścia. Ukończenie/anulowanie pozostaje statusem. Waiting można realizować opcjonalnym presetem pól/widoków, nie obowiązkową metodologią.

**Eisenhower.** TickTick dokumentuje cztery kwadranty ważności/pilności; reguły mogą bazować na samym priority albo kombinacji czasu i priority. W drugim wariancie priority odpowiada ważności, a termin pilności. Reguły mogą korzystać także z list, tags i assignee. Przeciągnięcie/tworzenie w kwadrancie może aktualizować atrybuty zadania. [25: https://help.ticktick.com/articles/7055782040439881728 oraz https://help.ticktick.com/articles/7055782055577124864; dostęp 2026-11-09; wyciągi WebSearch]

Taskoid: macierz jest późniejszym layoutem zapisanych filtrów, nie nowym typem zadań. Ważność nie powinna być bezwarunkowo równa pilności. V1 wystarczy priority i deadline; później optional `importance` custom select oraz jawny horyzont pilności. Drag między kwadrantami wymaga podglądu zmian; sam filtr „do końca tygodnia" nie wyznacza jednej poprawnej daty do zapisania.

**Time blocking i kalendarz.** Motion rozdziela duration, earliest start i deadline; autoscheduler uwzględnia priorytet, availability, istniejące wydarzenia i możliwość dzielenia pracy. Sunsama sumuje planned times podczas daily planning i porównuje z limitem obciążenia; timeboxing zamienia listę w plan kalendarza. Akiflow opisuje czas pracy na zadaniach jako bloki, osobne time slots i rytuały daily/weekly. [26: https://www.usemotion.com/help/time-management/auto-scheduling/reference-auto-scheduling; 27: https://help.sunsama.com/docs/daily-planning; 28: https://help.sunsama.com/docs/timeboxing-concepts-and-principles; 29: https://akiflow.com/features/time-blocking oraz https://product.akiflow.com/help/collections/1069791-time-blocking; dostęp 2026-11-09; wyciągi WebSearch]

Taskoid powinno przechowywać osobno:
- `due_on` / `due_at`: planowany dzień/moment zajęcia się zadaniem, kompatybilny z osobistym planowaniem; w języku filtrów `due`.
- `deadline_on` / `deadline_at`: twardy termin wyniku; w filtrach `deadline`. Nie przesuwa się automatycznie podczas replanningu.
- `start_on` / `start_at`: najwcześniejszy dozwolony/pokazywany start, czyli dostępność, nie blok czasu; w filtrach `start`.
- `duration_minutes`: planowany łączny wysiłek czasowy, niezależny od punktów.
- `TimeBlock(task_id, start_at, end_at, timezone, locked, calendar_event_ref?)`: zaplanowane sesje. Wiele bloków dla jednego zadania; przesuwanie bloku nie zmienia deadline.
- `actual_minutes` jako późniejszy, oddzielny pomiar, nie automatyczne „duration".

Dla każdej daty wybór **date-only albo instant**, nigdy arbitralna północ UTC dla daty bez godziny. Timezone konta/projektu i reguła DST muszą być jawne. Today = wybór na dziś + due today + opcjonalnie overdue/deadline signals, a nie automatyczne przepisanie wszystkich deadlines na dziś.

**Rytuał dzienny.** V1: krótka kolejka „co przełożyć / co dziś / co czeka na mnie"; suma planowanego czasu człowieka i oddzielna liczba agent jobs. Limit obciążenia liczyć z ludzkich timeblocks i duration człowieka, nie z punktów ani z czasu równoległych agentów. Weekly Review: Inbox do przetworzenia, waiting/follow-up, projekty bez next action, nadchodzące deadline, zaniedbane zadania, Someday/Maybe. To rekomendacja oparta na [22–29,45–50], nie obowiązkowy wizard do ukończenia każdego tygodnia.

**Rekurencja — porównanie i pułapki.**

| Produkt | Podstawa harmonogramu | Podstawa ukończenia | Tożsamość wystąpień / ważny detal |
|---|---|---|---|
| Todoist | `every 3 months` od zaplanowanej daty | `every! 3 months` od ukończenia; `after 10 days` normalizuje do `every! 10 days` | Dokument opisuje przesunięcie tego samego zadania do następnej daty; nie tworzenie osobnego zadania |
| TickTick | Custom Repeat: `By Due Dates` | `By Completion Date` | Jest też `By Specific Dates`; szczegóły tożsamości instancji i missed-occurrence policy: UNVERIFIED |
| Things | `regularly`, np. daily/weekly/monthly/yearly, wybrane dni | `after completion` | Osobny template i kopie; edycja kopii nie edytuje template; można pause/resume/stop |

Źródła: [19: https://www.todoist.com/help/todoist/features/introduction-to-recurring-dates-YUYVJJAV; 20: https://help.ticktick.com/articles/7055782206349770752; 21: https://culturedcode.com/things/support/articles/2803564/; dostęp 2026-11-09]. [20] zweryfikowane na poziomie oficjalnego wyciągu WebSearch; trzy odczyty WebFetch dały wyłącznie placeholder truncation, więc głębsze detale są UNVERIFIED.

Todoist: po ukończeniu zaległego `every day` następna data jest jutro, nie kolejny zaległy dzień; silnik wybiera przyszłe daty. `every` liczy od planu, `every!` od ukończenia. Rescheduling pojedynczej daty nie musi usuwać reguły: absolutne wzory wracają do kalendarza, relatywne mogą zakotwiczyć się na przesuniętej dacie. `until/ending` kończy włącznie z daną datą. Różne godziny dla różnych dni w jednym wzorze nie są wspierane w tym artykule. [19]

Things: repeating template może mieć deadline równy dacie powtórki i pojawić się kilka dni wcześniej; przykład piątego dnia wcześniej daje start 10. i deadline 15. Można edytować pojedynczą kopię bez zmiany kolejnych. To lepszy fundament audytu agentów niż reset jednego rekordu. [21]

Rekomendacja Taskoid: `RecurrenceSeries` + niezmienne identyfikatory `TaskOccurrence`. `basis = schedule|completion`; `anchor_local_date/time`, `timezone`, `rule`, `until/count`, `missed_policy`, `next_occurrence`, `series_revision`. `occurrence_key` gwarantuje idempotentne tworzenie. Dla schedule domyślnie jedno otwarte wystąpienie i `missed_policy = skip_to_next`, ale historia pominięcia zachowana; świadomy catch-up opcjonalnie później. Dla completion następna instancja powstaje dopiero po ukończeniu, licząc od lokalnej daty/czasu zdarzenia. Zakończenie przez agenta powtarzane z tym samym kluczem idempotency nie może wygenerować kilku kolejnych wystąpień. `skip`, `complete`, `cancel one`, `pause series`, `stop series` to różne akcje; UI pyta „to wystąpienie / cała seria".

### 4. Widoki tabelaryczne i pola niestandardowe

**Notion.** Dokumentacja wymienia Text, Number, Select, Status, Multi-Select, Date, Formula, Relation, Rollup, Person, File, Checkbox, URL, Email, Phone, Created time/by, Last edited time/by, Button, ID, Place. Formula oblicza wartości; Relation łączy rekordy; Rollup agreguje właściwości relacji. Date obsługuje zakres, godzinę i timezone. Metadata utworzenia/edycji jest automatyczna. Limit opisany na stronie: **500 properties per database**. To fakt porównawczy, nie proponowany limit Taskoid. [30: https://www.notion.com/help/database-properties; dostęp 2026-11-09]

Każdy widok Notion ma własne Layout, Property visibility, Filter, Sort, Group/Sub-group. Zaawansowane AND/OR mogą być zagnieżdżone do trzech warstw. `Save for everyone` rozdziela wspólny filtr/sort od osobistego. Można stosować wiele sortów z kolejnością priorytetu, zamrażać kolumny, ukrywać puste grupy i ustawiać sposób otwierania rekordu. Strona opisuje tabelę jako rekordy w wierszach i properties w kolumnach; szczegółowy kontrakt edycji inline nie był osobno pobrany. [31: https://www.notion.com/help/views-filters-and-sorts; dostęp 2026-11-09]

**Airtable.** Typy obejmują Single line text/Long text, Number/Currency/Percent/Duration/Rating, Single select/Multiple select, Date & Time, Checkbox, User, Linked record, Lookup, Rollup, Count, Formula, Attachment, URL/Email/Phone, Autonumber oraz created/modified metadata. To mocny katalog referencyjny, ale formuły/lookup/rollup tworzą silnik zależności, nie tylko komponent formularza. Szczegóły per-view persistence Airtable nie były osobno pobrane — **UNVERIFIED**. [32: https://support.airtable.com/docs/field-types-overview; dostęp 2026-11-09]

**Linear.** Aktualna strona `Display options` opisuje List i Board dla issues oraz List/Timeline dla projektów/inicjatyw; properties na wierszach/kartach są konfigurowalne. Tabele w Insights to tabele wyników analitycznych. Nie należy w PRD pisać, że to równoważnik tabeli Notion/Airtable albo potwierdzonej tabeli z dowolnymi custom columns. Bieżące pełne custom field types Linear i pełna tabela issues: **UNVERIFIED**. [3,47: https://linear.app/docs/display-options; https://linear.app/docs/insights; dostęp 2026-11-09]

**Height.** Próby odczytu https://height.app zakończyły się `read ECONNRESET`, również po dwóch powtórzeniach. Wyniki wtórne opisują zakończenie usługi w 2025, ale nie udało się potwierdzić komunikatu i historycznych funkcji ze źródła pierwotnego. Nie używać Height jako aktualnego benchmarku dostępności funkcji; table/attributes/overview Height pozostają **UNVERIFIED**. [52; dostęp 2026-11-09]

**Rekomendacja tabeli Taskoid.** V1: kolumny systemowe i proste custom fields, keyboard navigation, edycja komórki bez otwierania modala, wielokrotny wybór/bulk edit, zmiana szerokości/kolejności/visibility, sort wielopolowy, filtrowanie przez ten sam AST, grupowanie i sumy/liczniki dla sensownych typów. View zapisuje definicję wspólną, a osobne preferencje użytkownika obejmują width/scroll/collapsed groups; agent nie zmienia osobistego layoutu przypadkowo. Formuły i pivoty nie są warunkiem v1.

**Typy custom fields Taskoid.** V1: `text`, `number` (opcjonalnie integer/decimal + unit), `single_select`, `multi_select`, `date` (date-only albo datetime), `checkbox`, `url`, `actor` (human lub agent), `task_relation`. Opcjonalny `date_range` później; systemowe due/start/deadline istnieją niezależnie. `actor` nie jest zwykłym tekstem „Claude", lecz referencją do principal. `task_relation` to typowana relacja do istniejącego zadania, nie dowolna relacyjna baza. Later: rich text, attachment, duration custom, email/phone, formula, rollup/lookup, relation do innych encji. Systemowe `created_at/by`, `updated_at/by` i ID nie są edytowalnymi custom fields. Checkbox jest dwuwartościowy; niezdefiniowane pole bool interpretować jako false tylko według jawnie ustalonej reguły, nie przypadkowej konwersji SQL. Typy i sort/select order muszą być częścią schematu, a nie zawartości kart.

### 5. Filtry i języki zapytań: źródła porównawcze

#### Todoist — pełny zakres operatorów i rodzin filtrów z pobranej dokumentacji

Źródło dla całej poniższej listy: [1: https://www.todoist.com/help/articles/introduction-to-filters-V98wIH; dostęp 2026-11-09]. „Pełny" oznacza wszystkie udokumentowane w pobranej stronie rodziny i symbole, nie nieoficjalne/ukryte aliasy silnika.

| Rodzina | Dokładna składnia / operatory | Znaczenie / uwagi |
|---|---|---|
| Boolean | `&`, `|`, `!`, `(...)` | AND, OR, NOT i grupowanie |
| Wiele list | `query1, query2` | Osobne listy w jednym widoku; przecinek **nie jest OR** |
| Escape / wildcard | `\`, `*` | Escape znaków specjalnych/spacji; wildcard w obsługiwanych nazwach, np. `%home*`, `#*Work`, `/*Work*`, nazwach assignee |
| Tekst | `search: Meeting`, `search: send email` | W drugim przykładzie wszystkie słowa w dowolnej kolejności; można szukać też linków przez `search: http` |
| Hierarchia | `subtask`, `!subtask` | Podzadania / tylko rodzice i standalone |
| Data planowana | `date: Jan 3`, `date before: May 5`, `date after: May 5` | Pole daty, nie hard deadline; wartości absolutne i relatywne |
| Brak daty/godziny | `no date`, `!no date`, `no time`, `!no time` | Brak daty / ma datę / brak godziny / ma godzinę |
| Zaległość | `overdue`, `over due`, `od` | Udokumentowane aliasy zaległości |
| Termin ostateczny | `deadline: today`, `deadline before: today`, `deadline after: yesterday`, `no deadline`, `!no deadline` | Osobna rodzina deadline |
| Efektywne due | `due: yesterday`, `due before: May 5`, `due after: May 5` i same daty jak `Jan 3`, `today`, `tomorrow`, `yesterday` | `due` bierze date, a przy jego braku deadline; jeśli są oba, **date ma pierwszeństwo** |
| Horyzont | `5 days`, `next 5 days`, `14 days`, `7 days` | Wiele nadchodzących dni, składane z innymi warunkami |
| Rekurencja | `recurring`, `!recurring` | Powtarzalne / niepowtarzalne |
| Priorytet | `p1`, `p2`, `p3`, `p4`, `No priority` | `p4` = brak priorytetu; `No priority` nie jest tokenem Quick Add |
| Labels | `%email`, `no labels`, `!%languages` | `@` nadal działa, ale dokumentacja planuje wycofanie do końca 2026 |
| Projekty | `#Work`, `##Work` | Sam projekt / projekt z podprojektami; `##Design team` może obejmować zawartość folderu |
| Sekcje | `/Meetings`, `#Work & /Meetings`, `!/*` | Sekcja, sekcja w projekcie, brak sekcji |
| Workspace | `workspace: My projects`, `workspace: Doist` | Workspace/folder scope; można łączyć OR |
| Data utworzenia | `created: today`, `created: Jan 3 2023`, `created before: -365 days`, `created after: -365 days` | Nie ma w tej stronie rodziny updated/modified |
| Przydzielenie | `assigned to: me`, `assigned to: others`, `assigned to: Becky`, `assigned` i `!assigned` | Osoba po pełnym imieniu/nazwie lub emailu; wildcards także w nazwach |
| Kto przydzielił | `assigned by: me`, `assigned by: Steve Gray` | Nie to samo co autor zadania |
| Autor | `added by: me`, `added by: Becky` | Kto dodał zadanie |
| Współdzielenie | `shared`, `shared & !assigned` | Zadania w projektach współdzielonych |
| Całość aktywnych | `view all` | Wszystkie aktywne zadania |
| Nieukończalne | `uncompletable` | Zadania nieprzeznaczone do ukończenia |

Daty w dokumentacji obejmują daty kalendarzowe (`10/5/2022`, `Oct 5th 2022`), godziny, `today`, `tomorrow`, `yesterday`, `3 days`, `-3 days`, nazwy dni tygodnia i bardziej złożone wyrażenia, np. `1 week after next week`, `+4 hours`. Wartość `next week` może zależeć od ustawienia konta. Strona pokazuje również starsze przykłady `no due date`/`All`; nie rekomenduję budować kontraktu nowego parsera na niejednoznacznym aliasie bez oddzielnych testów kompatybilności. [1]

Ograniczenia jawne w dokumentacji: brak completed tasks w filter views; brak filtrów komentarzy; `assigned to: nobody` jest nieobsługiwane, zamiast tego `!assigned`. Filtry względne przeliczają się przy otwarciu/odświeżeniu i nie są gwarantowanie live-co-minute. Zmiana nazwy projektu może zepsuć filtr tekstowy odwołujący się do starej nazwy. To argument za AST ze stabilnymi ID w Taskoid. [1]

**Linear.** Główny kontrakt to builder właściwości, nie publiczny DSL w stylu Todoist. Filtry obejmują team, status, assignee, created by, priority, labels, content, cycle, project, subscriber, dates i wybrane relacje/integracje. Operatory zależą od typu: `is`, `is not`, warianty any/all/none dla zbiorów i before/after dla dat. Advanced filter daje zagnieżdżone grupy AND/OR. Main filters są kodowane w URL, ale view options, quick filters i Insights filters nie są tym samym stanem URL. Dla Taskoid warto połączyć tę ergonomię ze stabilnym tekstem/AST dostępnym agentom. [4: https://linear.app/docs/filters; dostęp 2026-11-09]

**Jira JQL — podzbiór wart przejęcia.** Pola, typowane operatory, jawne `IS EMPTY`/`IS NOT EMPTY`, `currentUser()`, `startOfDay()`/`endOfWeek()` i końcowy `ORDER BY` są dobrym wzorcem. Dokumentacja operatorów potwierdza `=`, `!=`, relacje porządkowe oraz tekstowe `~`/`!~`; strona keywords potwierdza AND/OR/NOT, EMPTY/NULL i wielopolowe ORDER BY na końcu. Pułapka JQL: `component != fred` nie łapie elementów bez component, trzeba dodać `OR component IS EMPTY`. Taskoid powinno mieć własną jawną semantykę missing values, zamiast przypadkowo odziedziczyć tę pułapkę. Nie kopiować całego ekosystemu WAS/CHANGED, funkcji dodatków ani nieograniczonego silnika wykonywania. Pełnych opisów `IN`/`NOT IN` z długiej strony operatorów nie udało się odczytać ze względu na truncation; operator IN jest potwierdzony referencją keywords jako alternatywa dla OR, a własne `IN/NOT IN` Taskoid to projekt gramatyki, nie deklaracja pełnej zgodności JQL. [33: https://support.atlassian.com/jira-software-cloud/docs/jql-operators/; 34: https://support.atlassian.com/jira-software-cloud/docs/jql-functions/; 35: https://support.atlassian.com/jira-software-cloud/docs/jql-keywords/; dostęp 2026-11-09]

**Plane PQL — ważniejszy bezpośredni benchmark niż samo JQL.** Aktualna dokumentacja oferuje `Field Operator Value`, AND/OR/NOT, nawiasy, `ORDER BY`, `LIMIT n` (maksymalnie **1000**). Pola obejmują `state`, `stateGroup`, `priority`, `project`, `assignee`, `createdBy`, `startDate`, `dueDate`, `createdAt`, `updatedAt` i kontekstowe custom properties. Są `= != ~ IN NOT IN < <= > >= BETWEEN IS NULL IS NOT NULL`, funkcje dat i current user, relacje oraz guided editor. Nie przejmować całego ogromnego zestawu funkcji na v1. To jednak dowód, że „UI + tekst + typowane fields + saved view" jest istniejącym wzorcem, a nie ryzykownym eksperymentem Taskoid. [51: https://docs.plane.so/core-concepts/issues/plane-query-language; dostęp 2026-11-09]

**Obsidian Tasks.** Blok `tasks` ma po jednej instrukcji w wierszu; osobne filtry są domyślnie AND. Daty mają rodziny due/done/scheduled/starts/created/cancelled/happens, `no ... date`, before/after/on, zakresy i daty względne. `happens` obejmuje dowolne start/scheduled/due. Boolean wewnątrz wiersza wymaga kapitalizowanych AND/OR/NOT; obsługuje także XOR i zagnieżdżanie. `sort by <property> [reverse]`, wielokrotne sort by oraz limit są bardzo czytelne dla ludzi. Są też własne funkcje JavaScript — Taskoid nie powinno wykonywać takiego kodu z filtrów, szczególnie pochodzących od agentów. [36: https://publish.obsidian.md/tasks/Queries/About+Queries; 37: https://publish.obsidian.md/tasks/Queries/Filters; 38: https://publish.obsidian.md/tasks/Queries/Combining+Filters; 39: https://publish.obsidian.md/tasks/Queries/Sorting; dostęp 2026-11-09]

**GitHub.** Dobrze znany model `field:value`: `repo:`, `project:`, `is:open`, `is:closed`, `label:`, `assignee:`, `author:`, `created:`, `updated:`, `no:assignee`. Daty przyjmują ISO, porównania i `..`; wielowyrazowe labels są cytowane. Powtarzane label qualifiers mają semantykę AND, comma list label = OR. `-label:bug` jest negacją. Dokumentacja rozróżnia pełne zaawansowane wyszukiwanie issue views od starszych kontekstów wyszukiwarki; nie należy twierdzić, że wszędzie działa identyczny boolean parser. [40: https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests; dostęp 2026-11-09]

**Things i TickTick smart lists.** Things dokumentuje w URL scheme `when=today|tomorrow|evening|anytime|someday|date`, osobny deadline i tags; automatyzacja/Quick Find nie jest tym samym co dowolny zapisany DSL. TickTick ma Today, Tomorrow, Next 7 Days, Inbox, Assigned to Me oraz filtry po listach/tags/datach/priority/keyword; oficjalny wynik wskazuje Normal i Advanced filtering. Dokładna liczba zagnieżdżeń/grup AND/OR TickTick: **UNVERIFIED** — nie podawać spotykanego w recenzjach „3" jako bieżącego faktu. [41: https://help.ticktick.com/articles/7055782240994721792 oraz https://help.ticktick.com/articles/7055782283059396608; 42: https://culturedcode.com/things/support/articles/2803573/; dostęp 2026-11-09; [41,42] wyciągi WebSearch]

### 6. Natural-language Quick Add: angielski i polski

**chrono-node.** README dokumentuje `parse(text, ref?, option?)`, `ParsingReference.instant`, `timezone`, `forwardDate`, daty z godziną i zakresy oraz rozszerzenia Parser/Refiner. Obsługiwane locale wymienione w README obejmują English, Arabic, Finnish, French, Indonesian, Italian, Japanese, Dutch, Russian, Ukrainian, Vietnamese i częściowe kolejne locale; lista nie obejmuje `pl`. To stwierdzenie o jawnej liście, nie wynik pełnego audytu repo. README nie dokumentuje rekurencji. [43: https://github.com/wanasit/chrono; dostęp 2026-11-09]

**Aktualne Todoist Quick Add.** `%label`, `#project`, `/section` po projekcie, `+assignee` po wybraniu shared project, `p1/p2/p3`, `!time` reminder, `{march 30}` deadline oraz daty w języku naturalnym. `@` dla labels nadal działa, ale jest zapowiedziane do wycofania do końca 2026. Token `p4` jako reset priority jest potwierdzony tabelą keyboard shortcuts, choć główny artykuł Quick Add wymienia tylko p1–p3. Duration `for 45min` pojawia się w innych oficjalnych materiałach/What's New, ale nie w pobranym artykule Quick Add; dokładne aktualne ograniczenia duration Todoist pozostają poza potwierdzonym zakresem tego źródła. [44: https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhpzz i https://www.todoist.com/help/todoist/features/use-keyboard-shortcuts-in-todoist-Wyovn2; dostęp 2026-11-09; drugi URL przez WebSearch]

KOREKTA jednostki (po bezpośrednim fetchu strony języków Todoist): Polish jest wymieniony jako język INTERFEJSU; artykuł mówi, że Smart Date używa wybranego języka, lecz fallback do EN występuje dla niewspieranych. Polski parser dat Todoist i zakres polskich recurrence phrases pozostają UNVERIFIED.

**Wniosek Taskoid.** Parser deterministyczny w shared TS core; to nie zadanie wymagające modelu LLM na ścieżce zapisu. Chrono jako moduł EN, osobny ograniczony moduł PL, osobny parser recurrence. Obsługiwany PL v1 to jawny słownik/formalna gramatyka: `dziś/dzisiaj`, `jutro`, `pojutrze`, `za 3 dni`, `w poniedziałek`, `w przyszły poniedziałek`, nazwy miesięcy w użytecznych odmianach, `o 14:30`, `na 30 min`, `co dzień`, `co tydzień`, `co 2 tygodnie`, `co poniedziałek`, `3 dni po ukończeniu`. Nie obiecywać całej polskiej składni, nie podmieniać locale na rosyjski/ukraiński. Gotowa alternatywna biblioteka PL o odpowiednim zakresie: **UNVERIFIED**; trzeba zrobić mały osobny spike przed zobowiązaniem produktu.

Wymagane testy: Europe/Warsaw DST, miesiące i koniec miesiąca, leap year, `03/04` przy locale PL/EN, data z przeszłości, nazwa taska zawierająca „jutro", literalny `p1`, tokeny w URL/code/email, powtarzalny klient referencyjnego `now`, edycja chipów i undo parse. Data bez roku i „next Monday" nie mogą zależeć od innego `now` po stronie serwera niż w preview.

### 7. Overview przekrojowe: co warto pokazać solo operatorowi agentów

**Linear My Issues** ma Assigned, Created, Subscribed, Activity. Focus grouping wyróżnia pilne, SLA, blockers, cycle work, active, triage, backlog i completed. **Inbox** jest centrum powiadomień, nie inboxem GTD; ma Priority, read/unread, snooze i reminder. Aktualizacja zadania i decyzja wymagająca człowieka nie są automatycznie tym samym. [45: https://linear.app/docs/my-issues; 46: https://linear.app/docs/inbox; dostęp 2026-11-09]

**Linear Insights** rozróżnia Issue count, Effort, Cycle Time (start → completion), Lead Time (creation → completion), Triage Time i Issue Age. Dostępne są slice/segment, wykresy i tabela drill-down, burn-up/cumulative flow. To dobry słownik metryk, ale nie powód, by budować wszystkie w v1. [47: https://linear.app/docs/insights; dostęp 2026-11-09]

**Plane Your Work** łączy Summary/Assigned/Created/Subscribed oraz recent activity w skali workspace/projektów. **Jira** ma Assigned To Me, Filter Results, Created vs Resolved i Pie Chart gadgets. **Todoist Upcoming** pokazuje zadania ze wszystkich projektów na kolejne dni i dalej; list/board pokazują następne wystąpienie recurring, calendar może pokazywać przyszłe. Plan sidebar zbiera zadania do zaplanowania, w tym overdue, all-day i bez przypisanego terminu pracy, lecz z deadline. [48: https://docs.plane.so/your-work; 49: https://support.atlassian.com/jira-cloud-administration/docs/use-dashboard-gadgets/; 50: https://www.todoist.com/help/articles/360012582940; dostęp 2026-11-09; [48,49] wyciągi WebSearch]

Height overview: **UNVERIFIED**, jak wyżej. [52]

**Panele Taskoid według użyteczności, rekomendacja:**
1. Needs my decision: zgody, pytania, wymagany review, blocked-by-human; każda pozycja prowadzi do kontekstu i następnej akcji.
2. Today/Next: ludzki plan dnia, overdue i zbliżające się deadlines; sygnał przekroczenia ludzkiego capacity.
3. Agents working: agent identity, task, last heartbeat/update, blocked reason; oddzielić running od jedynie `status=started`.
4. Agent output awaiting review: zakończony run, link do PR/diff/artifact i data; „agent zrobił" nie znaczy accepted/completed.
5. Stalled/blocked: brak update przez konfigurowany czas, broken dependencies, waiting-for i follow-up.
6. Project health: next action, najbliższy milestone/deadline, started count i WIP, ostatnia aktywność/przegląd.
7. Upcoming 7/30 days i Inbox do przetworzenia.
8. Recent changes/audit: kto zmienił co, source/run, undo lub wskazanie follow-up; bez zalewania każdą techniczną zmianą.
9. Later: throughput, aging WIP, lead/cycle time, scope creep i rolling sprint velocity. Każdy metric musi mieć definicję, okno i drill-down; nie robić rankingów agentów na podstawie samych ukończonych tasków.

To układ decyzyjny, nie specyfikacja wizualnego wykresu. Human attention queue i GTD Inbox to oddzielne zakładki/encje; alerty można snooze, a zadania pozostają widoczne w swoim workflow.

## Comparison tables (where applicable)

### Kanban: potwierdzone mechanizmy i luki

| Produkt | Kolumny / semantyka | WIP | Swimlanes / grouping | Karty / porządek / filtry |
|---|---|---|---|---|
| Linear | Status domyślnie, także inne properties; statusy w kolejności workflow [2] | UNVERIFIED [2,3] | Group i sub-group / poziome pasy [2,3] | Wybierane display properties; manual order wspólny z listą; advanced filters [2–4] |
| Plane | Własne nazwy + pięć semantycznych state groups [5] | UNVERIFIED | Pełna lista board swimlanes UNVERIFIED | Kolejność stanów po grupie i pozycji; pola/custom filter PQL potwierdzone, pełne card layout settings UNVERIFIED [5,51] |
| Focalboard/Boards | Kolumny po Select; drag zmienia wartość [10] | UNVERIFIED | Dowolne Select grouping; drugi wymiar UNVERIFIED | Properties na karcie; manual lub field sort; parytet standalone build UNVERIFIED [10] |
| Trello | Elastyczne listy; wiele widoków na te same karty [8] | Oficjalny wzorzec List Limits Power-Up, żółte ostrzeżenie [9] | Timeline group by opisany w materiałach views; natywne board swimlanes UNVERIFIED | Table filter/sort; Workspace Table/Calendar [8] |
| Jira | Wiele statusów do kolumny; rightmost=complete dla sprintu [7,14] | Min/max, count lub excluding subtasks, pełny count mimo quick filter [7] | Oficjalny tutorial opisuje JQL swimlanes | Mapped workflow i board filter; dokładne limity card fields UNVERIFIED [7] |

### Scrum / cykle

| Produkt | Daty i status cyklu | Carry-over | Metryki / istotna różnica |
|---|---|---|---|
| Linear | Powtarzane 1–8 tygodni, cooldown, do 15 przyszłych [13] | Automatyczne otwarte → następny [13] | Capacity na poprzednich 3; zamrożone wykresy/live lista [13] |
| Plane | Title, obie daty lub brak; Draft/Upcoming/Active/Completed [6] | Zostaw albo transfer; także automatyzacja [6] | Count/points/time; cancelled poza scope; freeze [6] |
| Jira | Bieżący zestaw pól API niezweryfikowany | Backlog / future / new sprint [14] | Ukończenie zależy od prawej kolumny, nie samej etykiety statusu [14] |
| Taiga | Nazwa + start/end [15] | Transfer do otwartego sprintu [15] | Wszystkie tasks zamknięte mogą zamknąć story dla metryk [15] |
| OpenProject | Osobny Sprint, name/start/finish/goal/status [17] | Inbox top/bottom lub inny sprint [17] | Story points i osobno godziny task burndown; nie version [17] |

### Feature matrix Taskoid: v1 kontra later

Wszystkie komórki Taskoid poniżej są rekomendacją. Nie oznaczają istniejącego produktu ani faktów o konkurencji.

| Obszar | v1 — decyzja | Later — świadomie odłożone | Dlaczego |
|---|---|---|---|
| List | Szybka lista, sekcje/group, keyboard, bulk edit, hierarchia opcjonalna | Rozbudowane outline/inline content | Najmniejszy koszt codziennego sterowania [3,45] |
| Kanban | Status columns, drag, manual order, filtrowanie, collapse done, licznik, miękki WIP | Twarde workflow guards, wiele mapowań statusów do jednej kolumny w UI | Wspólna semantyka przed rozbudowanymi regułami [5,7] |
| Swimlanes | Jedno sub-group po project/assignee/priority/label/status category, wybór sensowny dla głównego group | Więcej niż dwa wymiary, query-defined lanes | Czytelny przekrój człowiek/agent [2–4] |
| Table | Typowane system/custom columns, inline edit, multiselect, multi-sort, visibility/width/order | Pivoty, formuły/rollup, bogata baza relacyjna | Wydajna obsługa wielu projektów [30–32] |
| Today | Ręczny wybór + planned due + overdue/deadline signals, dzienna kolejność i duration total | Rozbudowany coach/ritual automation | Chroni uwagę człowieka [27,45,50] |
| Upcoming | Agenda 7/30 dni, unscheduled sidebar, rozdzielone deadline i plan | Zaawansowane prognozy capacity | Plan dnia nie jest deadline [21,26,50] |
| Calendar | Day/week + all-day; drag timeblocks i duration; bloki w modelu, deadline jako marker | Pełne dwukierunkowe kalendarze i automatyczny scheduler, conflict optimization | Model gotowy bez udawania Motion [26–29] |
| Timeline | Tylko model start/deadline i zakresy; nie pełne UI Gantta | Project/milestone timeline, dependencies/critical path | Mniejsza wartość solo niż list/board/calendar [3,8] |
| Scrum-lite | Opcjonalne sprinty: goal, plan/active/complete, backlog, scope, estimate, close dialog | Parallel/team sprints, role ceremony, portfolio capacity | Bez formalnego narzucania Scrum [6,13–17] |
| Sprint metrics | Count albo points/duration, scope events, prosty burnup/burndown, velocity po zamknięciu | Percentile forecasting, zaawansowane cumulative flow | Poprawna historia ważniejsza niż liczba wykresów [6,13,47] |
| GTD | Inbox/Next/Waiting/Someday jako presety, contexts labels, follow-up/review views | Rozbudowany wizard metody i energy model | Brak mnożenia statusów [22–24] |
| Eisenhower | Można złożyć z filtrów; brak dedykowanego layoutu | Macierz 2×2 z edytowalnymi regułami | Korzysta z istniejących danych [25] |
| Recurrence | Schedule/completion, single occurrence identity, pause/skip/end, podstawowe EN/PL wzory | Zaawansowany catch-up, wyjątki/holiday calendars/import pełnego RRULE | Chroni historię i idempotency [19–21] |
| Filters | UI builder + tekst + AST, boolean/typed fields, actor provenance, stable IDs, saved views | Historia `WAS/CHANGED`, regex, analityczne agregaty | Agent-native, ale nie programowalny interpreter [4,33–40,51] |
| Quick Add | p1–p4, #project, @label i %label alias, dates EN/PL subset, preview, explicit recurrence | Pełna polska swobodna mowa, opcjonalne AI assist | Źródła nie dają gotowego PL Chrono [43,44] |
| Overview | Needs me, review queue, agents active/stalled, Today/Upcoming, project next action | Rozbudowany konfigurowalny dashboard i BI | Człowiek potrzebuje decyzji, nie KPI ściany [45–50] |

Założenie wieloplatformowe: shared TypeScript core definiuje date/recurrence/query/ranking semantics; native macOS, iOS i web mogą mieć różne kontrolki, lecz ten sam wynik operacji. Tabela i pozioma tablica na iPhone wymagają touch UX, nie identycznego desktopowego layoutu. Zakres pixel/interaction parity nie był przedmiotem tego badania.

## Recommendation for Taskoid (decide; give rationale and the alternatives rejected)

### A. Jeden model i zapisany widok

`SavedView = { id, name, scope, filter_ast, query_version, layout, group_by, subgroup_by, sort, visible_fields, column_settings, card_fields, completed_visibility, owner_id, sharing }`.

Dodatkowo `ViewPreference(user_id, view_id)` dla prywatnych collapsed groups, widths/scroll i ewentualnych display overrides. Nie mieszać osobistej preferencji z domenową kolejnością zadań. Ten sam SavedView może zmienić layout bez zmiany zbioru wyników. Gdy layout nie wspiera ustawienia (np. swimlane w kalendarzu), przechować je, ale nie udawać, że obowiązuje. Query URL niesie view/AST revision, nie surowe nieograniczone pole SQL.

Odrzucone: kopie kart dla każdej tablicy; inny silnik dat/filter na każdej platformie; osobny model GTD task i Scrum issue; „wszystko JSON bez typów". Uzasadnienie: [3,10,31,51].

### B. Status-workflow model

```ts
type StatusCategory =
  | 'backlog'
  | 'unstarted'
  | 'started'
  | 'completed'
  | 'cancelled';

type WorkflowState = {
  id: string;
  workflowId: string;
  name: string;
  category: StatusCategory;
  color: string;
  rank: string;
  isDefault: boolean;
  archivedAt: string | null;
};
```

- Workflow template przypisany projektowi; stabilne ID statusów i wspólna semantyka kategorii. Przekrojowe widoki mogą grupować po category albo po konkretnym state; dwa stany „Review" w różnych projektach nie są tym samym ID.
- Domyślnie Backlog / Todo / In progress / Review / Done / Cancelled; Review należy do `started`, dopóki człowiek nie zaakceptuje wyniku. Nazwy są edytowalne/lokalizowane; kategorie nie.
- Dokładnie jeden aktywny default state na workflow. Task odwołuje się do state ID zgodnego z projektem; category jest rozstrzygana z niego, a nie swobodnie zapisywana równolegle.
- `blocked` to flaga/relacja + reason, nie szósta kategoria; waiting-for i agent-running są ortogonalne. Workflow „Waiting for review" jest dozwolonym stanem started.
- Ukończenie i anulowanie są różne: cancelled nie zwiększa velocity ani done. Reopen ma jawne zdarzenie i politykę timestampów; zachować historię wszystkich przejść.
- Usuwanie używanego stanu wymaga jawnego mapowania zadań do następcy; prostszy default to archive. Zmiana kategorii już używanego stanu jest operacją migracyjną z podglądem wpływu na analitykę; nie cichy rename.
- V1 nie wymusza grafu dozwolonych przejść, ale każda zmiana przez UI/API podlega temu samemu walidatorowi. Późniejsze transition guards nie mogą działać tylko na froncie.

Decyzja: przejąć semantyczne grupy Plane [5], nie prawej kolumny Jira [7,14]. Triage jest intake/disposition, nie obowiązkową szóstą kategorią statusu. Zwijanie Done/Cancelled zmienia widoczność, nie wynik biznesowy ani uprawnienia.

### C. Ordering i WIP

`TaskOrder(ordering_scope_id, task_id, rank)`; ordering scope jest logicznym zakresem widoku/kolejki, nie konkretnym layoutem. List i board tego samego widoku dzielą kolejność; niezależne saved views mogą mieć własny scope. API przyjmuje `before_task_id`/`after_task_id` i scope, nie każe agentom wymyślać ranków.

Serwer wylicza string rank między sąsiadami i atomowo zapisuje także zmianę właściwości grupującej. Scope ma revision, idempotency key i deterministyczny tie-breaker `task_id`. Równoczesne operacje rozstrzyga jedna serwerowa transakcja/retry; lokalny klient może pokazać optimistic order, ale nie jest arbitrem. Zmiany są synchronizowane jako domain events. Rebalance tylko danego scope po osiągnięciu przetestowanego progu długości kluczy, bez zmiany kolejności logicznej. Porównania bajtowe i zgodna collation w Postgres; nie `localeCompare` ani midpoint double. Odrzucone: pozycje 1..N z aktualizacją całej listy, floaty i timestamp jako kolejność. [11,12]

Przy field sort drag do innej grupy zmienia pole, ale drop wewnątrz grupy nie udaje ręcznego sortu. Drop do multi-select group wymaga polityki add/remove tag; v1: dodaje target i oferuje jawne usunięcie source, bez kasowania innych wartości. Nie można przeciągać do pochodnego group, np. formuły lub „overdue", bez zdefiniowanej transformacji.

WIP policy: `scope + column/status set + max_count + count_subtasks + mode=warn`. Count bierze pełny bazowy zbiór tablicy, nie chwilowe osobiste quick filters. Pokazać np. „3 visible / 7 WIP · limit 5". WIP blokujący later może rozróżnić człowieka/agenta, ale dopiero jako wspólna reguła API. Domyślny miękki limit rozpoczętych prac ma wspomagać uwagę, nie hamować awaryjnego zadania. [7,9]

### D. Sprint model i poprawna arytmetyka

```text
Sprint:
  id, workspace_id, name, goal?, timezone
  start_on, end_on
  state: planned | active | completed | cancelled
  started_at?, completed_at?
  estimate_mode: count | points | duration | tshirt
  estimate_scale_snapshot, capacity?
  rollover_policy: review | backlog | next_sprint
  created_by_actor_id, created_at

SprintMembership:
  sprint_id, task_id, added_at, removed_at?
  planned_at_start, estimate_at_entry

SprintEvent:
  sprint_id, task_id?, at, actor_id, event_type, payload

SprintSnapshot:
  sprint_id, closed_at, scope_at_start, final_scope
  completed_effort, cancelled_effort, carried_effort
  daily_series, scale_snapshot
```

Jedna aktywna membership taska w czasie; historyczne memberships pozostają, więc transfer nie usuwa dowodu poprzedniego sprintu. Dla solo jeden opcjonalny workspace planning cadence, który może zbierać kilka projektów; projekt nie musi mieć osobnego sprintu. Przypisanie przyszłego sprintu nie oznacza równoległego aktualnego udziału. Cel sprintu to wynik, nie automatycznie suma tasków.

V1: count lub numeryczne points, opcjonalnie duration jako oddzielny tryb. T-shirt nadaje się do coarse refinement, lecz bez jawnego numerycznego mapowania nie sumować S+M+L ani nie liczyć z tego velocity. Nie mieszać points z godzinami i nie robić automatycznej konwersji. Scale snapshot utrzymuje znaczenie historycznych punktów. Capacity proponuję jako ręczną wartość z podpowiedzią mediany ostatnich trzech porównywalnych zakończonych sprintów — to decyzja Taskoid, nie potwierdzona formuła Linear. Przy mniej niż trzech sprintach pokazać „mało danych".

**Matematyka, definicja Taskoid.** Dla czasu t niech `I(t)` będzie zbiorem jednostek estymacji należących wtedy do sprintu, `e_i(t)` ich estymacją według zdarzeń do t. Jednostka jest liczbą 1 w count, punktami w points, minutami w duration. Nie sumować jednocześnie estymowanego rodzica i jego estymowanych dzieci: zakres sprintu wybiera planning unit, a rozbicie nie zwiększa effort podwójnie.

- `S(t) = Σ e_i(t)` po `I(t)` bez cancelled: całkowity bieżący scope.
- `C(t) = Σ e_i(t)` dla zadań completed w `I(t)`: accepted work, nie tylko zakończony run agenta.
- `R(t) = S(t) − C(t)`: pozostała praca, burndown actual.
- Burnup pokazuje `C(t)` i osobno `S(t)`; zmiana scope nie może udawać produktywności.
- Idealny burnup `I_up(t) = S(0) × w(t)/W`; idealny burndown `I_down(t) = S(0) × (1 − w(t)/W)`, gdzie `w(t)` to miniony czas roboczy, `W` całość czasu roboczego sprintu. Poza zakresem przyciąć udział do [0,1]; dla W=0 nie liczyć linii, tylko błąd konfiguracji. Można wybrać kalendarzowe dni, ale opis musi powiedzieć, który kalendarz stosujemy.
- Dodanie zadania lub zwiększenie estymacji podnosi scope; cancelled/wyjęcie obniża scope, ale nie zwiększa C. Reopen przed zamknięciem obniża C i podnosi R. Brak estimate oznacza unknown, nie zero; w count nadal 1. Przy wykresie effort pokazać coverage i unknown count.
- Velocity zakończonego sprintu = completed effort w zamrożonej migawce przy close. Bez partial credit; carried work nie liczy się jako done. Przy ponownym otwarciu po zamknięciu migawka się nie przelicza; rework wskazać jawnie/nowym zadaniem lub metryką rework, nie niepostrzeżenie naliczać tej samej akceptacji po raz drugi.
- Daily series rekonstruować z eventów/migawek as-of, nigdy z dzisiejszego statusu/estimate wszystkich zadań. Wykres i live task list mają opisane różne semantyki. [uzasadnienie historycznych migawek: 6,13]

Close dialog: wyniki i scope changes → lista nieukończonych → dla każdego backlog/next sprint/target sprint → opcjonalny split z zachowaniem linku → potwierdzenie → atomowa migawka i transfer. Default `review`, a nie obowiązkowy auto-rollover. Odrzucone: automatyczne zakończenie zadań przy zakończeniu sprintu; kopiowanie całych zadań przy carry-over; kasowanie starego membership; przymus cykli u użytkownika GTD. [6,13–17]

### E. Custom fields: kontrakt domenowy

`FieldDefinition(id, key, name, type, config, scope, schema_version, archived_at)` oraz `FieldValue(task_id, field_id, typed_value)`. Definicje mogą być workspace-wide i włączane w projektach; identyczna nazwa w dwóch definicjach nie gwarantuje tego samego pola. `cf.<key>` wiąże się przy zapisie widoku ze stabilnym ID. Options Select mają własne ID, label/color/rank; rename nie niszczy filtrów. Zmiana type wymaga migracji/podglądu, nie reinterpretacji istniejących wartości.

V1 type list: text, number, single_select, multi_select, date/datetime, checkbox, url, actor, task_relation. `actor` oznacza principal human/agent, nie token i nie dowolny model LLM. Creator/updater są automatycznym audit metadata. Relacje blockers/parent mogą mieć własne systemowe typy, a custom task_relation rozszerza je bez niejawnej kaskady usunięć.

Later formula/rollup: sandboxowana typowana funkcja z limitem złożoności, wykrywaniem cykli i zależności; zero arbitrary JS/SQL i zero sieci. Odrzucone: „formula v1" rozumiana jako eval tekstu. Rationale: użyteczność typów [30,32], ryzyko zakresu i brak potrzeby pełnej Notion/Airtable dla solo.

### F. Filter language Taskoid — decyzja i EBNF

Poniższa gramatyka jest **propozycją Taskoid**, nie odtworzeniem Todoist/JQL. Nazwa robocza: TQL. Cel: jeden typowany AST dla UI buildera, zapisanych widoków i API, bez dostępu do SQL ani wykonywania kodu. Inspiracje: Linear advanced filters [4], PQL [51], JQL [33–35], GitHub [40], Obsidian Tasks [36–39].

```ebnf
query          = [ expression ], [ sort_clause ] ;
expression     = or_expr ;
or_expr        = and_expr, { ("OR" | "|"), and_expr } ;
and_expr       = unary_expr, { ("AND" | "&"), unary_expr } ;
unary_expr     = { "NOT" | "!" }, primary ;
primary        = "(", expression, ")" | predicate ;
predicate      = field, comparison, scalar
               | field, [ "NOT" ], "IN", set_value
               | field, "IS", [ "NOT" ], "EMPTY"
               | field, "~", string
               | string ;
comparison     = "=" | ":" | "!=" | "<" | "<=" | ">" | ">=" ;
set_value      = "(", scalar, { ",", scalar }, ")"
               | "projectTree", "(", string, ")" ;
scalar         = string | number | boolean | iso_date | iso_datetime
               | relative_date | identifier | date_function ;
relative_date  = "today" | "tomorrow" | "yesterday" | "now"
               | "overdue" | "next7d" | signed_duration ;
signed_duration = ("+" | "-"), positive_integer, duration_unit ;
duration_unit  = "m" | "h" | "d" | "w" | "M" | "y" ;
date_function  = function_name, "(", [ scalar, { ",", scalar } ], ")" ;
function_name  = "today" | "now" | "startOfDay" | "startOfWeek"
               | "endOfWeek" | "daysAgo" | "daysFromNow" ;
field          = identifier, { ".", identifier }
               | "cf", "[", string, "]" ;
sort_clause    = "ORDER", "BY", sort_key, { ",", sort_key } ;
sort_key       = field, [ "ASC" | "DESC" ] ;
boolean        = "true" | "false" ;
number         = [ "-" ], digit, { digit }, [ ".", digit, { digit } ] ;
positive_integer = nonzero_digit, { digit } ;
identifier     = letter_or_underscore, { letter_or_digit_or_underscore } ;
string         = '"', { escaped_char | non_quote_char }, '"' ;
```

Lexical contract: whitespace oddziela tokeny; keywords case-insensitive, poza rozróżnieniem `M` miesiąc / `m` minuta. `iso_date` to walidowany `YYYY-MM-DD`, a `iso_datetime` walidowany RFC3339 z offset/Z; błędne daty są błędem, nie tekstowym identifier. `string` używa JSON-compatible escaping. Bare identifiers służą krótkim enumom/slugom, a nazwy ze spacjami i IDs z dwukropkiem/myślnikiem są cytowane. V1 wymaga jawnego AND; **nie ma domyślnego AND między dowolnymi słowami**, by nie ukrywać błędów. Goły quoted string jest skrótem `text ~ string`. Przecinek występuje w IN i ORDER BY, nigdy nie tworzy wielu list jak w Todoist. Wiele paneli to osobne zapisane zapytania.

Precedence: NOT > AND > OR; nawiasy dowolnie zagnieżdżone w ramach limitu złożoności implementacji. `:` jest wyłącznie aliasem `=`, nie operatorem języka naturalnego. Function names są zamkniętą whitelistą z kontrolą argumentów i typów; rekurencja składni `scalar` nie oznacza dostępu do dowolnych funkcji. Parser zwraca pozycję błędu i oczekiwane tokeny.

**Rejestr pól v1 i semantyka:**
- `status`: stable state ID albo rozstrzygnięta nazwa/slug; `status.category`: pięć kategorii workflow.
- `project`, `workspace`, `section`, `label`, `priority` (`p1` urgent, `p2` high, `p3` normal, `p4` none). `project IN projectTree("Work")` obejmuje wskazany projekt i potomków; zapis wiąże stabilny project ID. Nie stosować text-prefix do struktury projektów.
- `assignee` i alias `actor`: odpowiedzialny principal; `assignee.kind` / `actor.kind` = human|agent; `assignee.agent` / `actor.agent` = agent integration slug, np. claude_code, t3_code, codex. Dokładna instancja przez `assignee = "agent:claude-code:main"`. Agent integration slug nie jest modelem, nazwą tokenu ani obecnie działającym runem.
- `created.by`, `created.by.kind`, `created.by.agent`, `created.at`; analogicznie `updated.by`, `updated.by.kind`, `updated.by.agent`, `updated.at`. Updater to autor ostatniej domenowej zmiany zadania, nie technicznego heartbeat; szczegóły każdego zdarzenia pozostają w audit log. Pola audit ustala serwer, nie payload klienta.
- `due`, `deadline`, `start`, `scheduled.start`, `duration`, `estimate`, `cycle`, `parent`, `recurring`, `triaged.at`, `gtd_bucket`, `waiting_for`, `follow_up`, `text`, `title`, `cf.<key>` i `cf["Name with spaces"]`. Pola query spoza allowlist są błędem; `field` w EBNF nie otwiera dowolnej ścieżki JSON.
- `me` to **uwierzytelniony actor**, nie zawsze właściciel konta. Dla tokenu agenta `me` jest agentem; nie wolno ukrywać autora zmian pod human owner. Przy imporcie filtra Todoist `me` trzeba związać z człowiekiem źródłowym i utrwalić to mapowanie.
- Zbiorowe `label = bug` oznacza zawiera label; `label IN (bug,security)` = dowolny z nich, a wszystkie to `label = bug AND label = security`. Ta sama reguła dla multi-select. Brak label = `label IS EMPTY`.
- Porównania uporządkowane działają tylko dla sensownych typów. `~` to case-insensitive wyszukiwanie słów/frazy w tekście, nie regex; na `text` obejmuje title+description, nie sekrety, załączniki ani komentarze bez jawnej późniejszej funkcji. Exact `title = "..."` to równość, nie full-text.
- Missing value: `IS EMPTY` jawnie testuje brak. TQL ma logikę dwuwartościową: `field = x` dla missing = false, `field != x` jest logicznym dopełnieniem i dla missing = true; `NOT IN` także jest dopełnieniem IN. Nie kopiować SQL/JQL pułapki null. Aby wymagać wartości różnej od x: `field IS NOT EMPTY AND field != x`. Uporządkowane `<`/`>` przy missing są false. Checkbox ma jawny default; nie używać go do trójstanowego wyboru.
- Bazowy zbiór = wszystkie niezarchiwizowane zadania dostępne dla tokenu/użytkownika, również terminalne. Domyślne widoki dopisują warunek aktywności, ale parser nie ukrywa go. Dzięki temu `status.category = completed` działa bez specjalnego include flag. Archive visibility jest jawnym parametrem zakresu API/view, nie sposobem obchodzenia permission scope.

**Daty i sortowanie:**
- Query ma jeden `evaluated_at` i IANA timezone; ten sam snapshot czasu trafia do serwera i wszystkich stron paginacji.
- `due = today` to dzień lokalny `[start(today), start(tomorrow))`, nie równość z midnight UTC. Dla date-only porównujemy daty kalendarzowe; dla timestamp rozstrzygamy granice lokalnego dnia.
- `next7d` = dziś i następne sześć dni, półotwarty przedział `[start(today), start(today+7d))`. „Następne 7 dni" jest etykietą UI tej jawnej definicji; nie obejmuje ósmego dnia.
- `due = overdue` / `deadline = overdue` rozwijają się do odpowiedniej przeszłej daty + warunku nie-terminalnego. Date-only staje się overdue dopiero po końcu dnia; timestamp po przekroczeniu instant. Same porównania `due < today` nie dodają statusu.
- `due` w TQL oznacza **planned due**, nie kombinację due/deadline jak aktualny Todoist. `deadline` jest zawsze oddzielne. Import Todoist effective-due wymaga jawnego złożenia warunków.
- `+/-Nd` i `w/M/y` to lokalna arytmetyka kalendarzowa; na date-only od today, na timestamp od evaluated_at z zachowaniem lokalnego czasu. `h/m` to upływ czasu. `-48h` nie jest synonimem „dwa dni kalendarzowe" w weekend zmiany DST.
- `startOfWeek()` używa jawnej preferencji pierwszego dnia tygodnia w kontekście query; `endOfWeek()` jest górną granicą wyłączną, nie „23:59:59.999". Walidator pozwala tym funkcjom tylko w porównaniach dat. Tekst UI i dokumentacja muszą wyjaśniać różnicę względem funkcji JQL o tej samej nazwie.
- ORDER BY ma wiele kluczy; priority ASC = p1,p2,p3,p4, status według kategorii/rank, select według option rank. Empty zawsze na końcu, niezależnie od ASC/DESC; końcowy stabilny tie-breaker ID. Multi-select nie jest domyślnie sortable, dopóki produkt nie zdefiniuje jednej deterministycznej reguły.
- Shared TS parser emituje AST z wersją i referencjami stable IDs. Nazwy są warstwą prezentacji; rename nie psuje zapisanego filtra. UI builder renderuje dokładnie ten sam AST, bez innego języka „prawie takiego samego". SQL kompilowany z whitelisty i parametrów, z permission scope dodawanym przed query; filter nigdy nie daje uprawnień. Nie ma arbitrary JS/SQL/regex v1.

#### 20 przykładów TQL

```text
1. status.category IN (unstarted, started)
2. project = "Taskoid" AND status.category != completed AND status.category != cancelled
3. label = bug AND label = security
4. priority IN (p1, p2) ORDER BY priority ASC, deadline ASC
5. due = today
6. due = tomorrow AND assignee = me
7. due = next7d ORDER BY due ASC
8. due = overdue OR deadline = overdue
9. due IS EMPTY AND deadline IS EMPTY
10. deadline < tomorrow AND status.category NOT IN (completed, cancelled)
11. assignee.kind = human AND status.category = started
12. assignee.kind = agent AND assignee.agent = claude_code
13. assignee = "agent:codex:main" AND status.category = started
14. created.by.kind = agent AND created.at >= -7d ORDER BY created.at DESC
15. updated.by = "agent:t3-code:main" AND updated.at >= today
16. updated.at < -48h AND status.category = started
17. cf.risk IN (high, critical) AND cf.cost > 1000
18. cf["Customer URL"] IS NOT EMPTY AND text ~ "login failure"
19. (project = "Taskoid" OR project = "Fleet") AND NOT label = someday
20. (assignee.kind = agent OR created.by.kind = agent) AND status = "Review" ORDER BY updated.at DESC, priority ASC
```

Przykłady 12/13 ilustrują różnicę między rodzajem integracji a konkretnym agent principal. Przykład 20 z niejednoznacznym `Review` musi w builderze wskazać projekt/state ID albo zostać zastąpiony filtrem po wspólnej kategorii; parser nie może arbitralnie wybrać pierwszej pasującej nazwy. Zamiast akceptować wieloznaczność, UI prosi o wybór, a API zwraca błąd resolution. W workspace z jednym takim stanem przykład jest poprawny.

#### Todoist → Taskoid: typowe translacje i pułapki

W tabeli `date` Todoist mapuje się na planned `due` Taskoid, a effective `due` Todoist wymaga fallbacku do deadline. `active` poniżej jest opisem: `status.category NOT IN (completed, cancelled)`; w samym TQL należy zapisać warunek, nie niezdefiniowane makro.

| Todoist | Taskoid TQL | Uwaga |
|---|---|---|
| `p1` | `priority = p1` | Widok aktywnych dodaje warunek active |
| `p4` / `No priority` | `priority = p4` | p4 = none |
| `#Work` | `project = "Work"` | Saved AST przechowuje project ID |
| `##Work` | `project IN projectTree("Work")` | Obejmuje descendants |
| `%waiting` / legacy `@waiting` | `label = waiting` | Nie mylić z gtd_bucket waiting |
| `!%waiting` | `NOT label = waiting` | Logiczne dopełnienie |
| `no labels` | `label IS EMPTY` | Bez parsowania pustego stringa |
| `date: today` | `due = today` | Planned date tylko |
| `deadline: today` | `deadline = today` | Termin ostateczny tylko |
| `today` / `due: today` | `due = today OR (due IS EMPTY AND deadline = today)` | Zachowuje pierwszeństwo date nad deadline z dokumentacji Todoist |
| `today \| overdue` | `(due = today OR (due IS EMPTY AND deadline = today) OR due = overdue OR (due IS EMPTY AND deadline = overdue)) AND status.category NOT IN (completed, cancelled)` | Nawiasy są konieczne przy łączeniu z dalszym AND |
| `no date` | `due IS EMPTY` | Nie oznacza automatycznie braku deadline |
| `no date & no deadline` | `due IS EMPTY AND deadline IS EMPTY` | Oba niezależne pola |
| `assigned to: me` | `assignee = "human:owner"` | Import wiąże konkretnego człowieka; interaktywny human może użyć me |
| `added by: me` | `created.by = "human:owner"` | Nie assignee i nie updated.by |
| `created after: -30 days` | `created.at > -30d` | Uzgodnić dokładną granicę dnia i timezone podczas importu |
| `search: send email` | `text ~ "send" AND text ~ "email"` | Zachowuje all-words, nie narzuca frazy |
| `!subtask` | `parent IS EMPTY` | Root i standalone |
| `recurring` | `recurring = true` | Obejmuje occurrence z serii |
| `p1 & overdue, p4 & today` | Dwa panele z osobnymi AST | Nie zamieniać comma na OR |

Pełny importer kompatybilności Todoist jest later; v1 ma jawnie dokumentowane powyższe translacje, zgłasza ostrzeżenia semantyczne i nie akceptuje po cichu nieznanego operatora. Źródło oryginalnej składni i effective-due: [1].

### G. Quick-add token spec Taskoid

To odrębny parser capture, a nie tryb TQL. Rdzeń jest deterministyczny i lokalny; NLP to transformacja z widocznym preview do zwykłych pól. Można wspierać starszy nawyk `@label`, ale nie przedstawiać go jako jedynego aktualnego tokenu Todoist. [43,44]

| Token/forma Taskoid | Wynik | Reguła |
|---|---|---|
| `p1`, `p2`, `p3`, `p4` | priority urgent/high/normal/none | Tylko osobny token poza quotes/code/URL; powtórzenie różnych wartości = konflikt w preview, nie ciche nadpisanie |
| `#project`, `#"Project name"` | project | Autocomplete i stabilny ID; brak/duplikat nazwy wymaga wyboru, bez automatycznego tworzenia |
| `@label`, `@"deep work"` | labels | Wielokrotne, add do zbioru; nie assignee |
| `%label` | label alias | Współczesna zgodność nawyku Todoist; UI może wyświetlać @ jako własny styl Taskoid |
| `/section`, `/"Section name"` | section | Dopiero po ustaleniu projektu; nie czytać ścieżki/URL jako tokenu |
| `assignee:me`, `assignee:"agent:codex:main"` | assignee principal | Jawny namespace unika konfliktu @label; autocomplete human/agent |
| `due:2026-11-10`, `due:"jutro o 14:30"` | planned due | Jawna forma zawsze ma pierwszeństwo przed rozpoznawaniem luźnego tekstu |
| `{2026-11-15}`, `deadline:"15 listopada"` | deadline | Curly alias dla znajomego Todoist; date-only zachowane jako date-only |
| `start:"za 3 dni"` | earliest start | Nie ustawia timeblock i nie zmienia deadline |
| `for:45m`, `for:"2h 30m"` | duration_minutes | Dodatni czas; ustalony rozsądny limit implementacji przed release |
| `today 14:00`, `tomorrow`, `next Monday` | EN natural date | Moduł chrono-node z ustalonym reference/timezone i preview |
| `dziś`, `jutro`, `za 3 dni`, `w piątek o 14:30`, `na 30 min` | PL date/duration subset | Własny zamknięty słownik i gramatyka; nie dowolne NLP |
| `repeat:"every Monday"`, `repeat:"co poniedziałek"` | schedule-based series | Calendar rule z timezone |
| `repeat:"every! 3 days"`, `repeat:"3 dni po ukończeniu"` | completion-based series | `basis=completion`; `!` działa wewnątrz recurrence, nie jako globalny operator |
| `until:2026-12-31`, `count:10` | koniec recurrence | Tylko z repeat; wzajemne konflikty pokazane w preview |
| `!"30m before"` | reminder | Opcjonalny v1; wymaga daty/godziny, inaczej unresolved; nie mylić z every! |
| `--` | koniec rozpoznawania metadata | Reszta jest literalnym tytułem |
| `\#`, `\@`, `\%`, quoted literal | escape | Nie zamieniać literalnego tokenu w metadata |

Proponowana kolejność parsowania: (1) segmenty literal/code/URL/email/escape; (2) jawne namespace/tokeny; (3) projekt/section/actor resolution; (4) recurrence i jej termin końcowy; (5) daty/godziny EN/PL; (6) duration; (7) preview chipów i konfliktów; (8) finalny zwykły task payload. Daty wewnątrz rozpoznanej recurrence nie mogą zostać ponownie przejęte jako pojedynczy due. Parser nie zamienia URL fragment `#id`, emaila `a@b.pl`, issue ID i tekstu code w metadata. Nieznany tag/project pozostaje nierozstrzygnięty lub literalny; utworzenie encji jest osobną jawną akcją.

Przykłady:
```text
Napraw logowanie #Taskoid @bug p1 jutro o 14:30 na 45 min {15 listopada}
Review backup #Fleet assignee:me repeat:"every! 7 days" for:15m
Przegląd tygodnia #Personal repeat:"co piątek" for:30m
Prepare release #Taskoid due:2026-11-12 deadline:2026-11-15 start:2026-11-10
Investigate parser -- literal tokens p1 #not-a-project and @not-a-label
```

Warunek akceptacji: preview pokazuje title, project, labels, priority, assignee, planned date, deadline, start, duration i recurrence basis, zanim zapis stanie się skuteczny. Każdy chip można usunąć/edytować; kliknięcie nie może wymagać ponownego wpisania całego capture. Dla API agentów preferowany jest strukturalny payload i jawne ISO/timezone; Quick Add jest wygodą, nie jedynym sposobem tworzenia zadań.

### H. Priorytet realizacji i alternatywy odrzucone

1. Najpierw shared task/status/actor/date/query/recurrence semantics + list/board/table i podstawowy calendar. Następnie opcjonalny Scrum-lite na tej samej historii zdarzeń. Nie zaczynać od Gantta, formula engine ani Motion-like autoscheduler.
2. Przyjąć oddzielne due/deadline/start i TimeBlock. Odrzucić jeden `date` pełniący cztery role oraz zmianę deadline przy przeciąganiu sesji pracy.
3. Przyjąć occurrence IDs i series template. Odrzucić reset tego samego task ID jako jedyny model powtórek, bo utrudnia audyt, analytics i idempotentne completion.
4. Przyjąć stable-ID AST i dwa interfejsy: builder + TQL. Odrzucić trzy niezależne języki dla UI/API/agentów oraz tekstowe nazwy jako trwałe klucze filtrów.
5. Przyjąć miękki WIP i jawny sprint close. Odrzucić przymus sprintów, ceremonii, estymacji i auto-rollover dla użytkownika GTD.
6. Przyjąć ograniczony PL parser z testami. Odrzucić deklarację pełnego Polish NLP przez sam chrono-node albo LLM jako autorytet bez preview.
7. Przyjąć overview z kolejką decyzji człowieka i review. Odrzucić dashboard, który liczy taski agentów, ale nie pokazuje ich blokad i konkretnego wyniku do zaakceptowania.

Uzasadnienie porównawcze: [1–7,10–17,19–32,43–51]. Wszystkie decyzje są w zakresie projektu PRD; do implementacji trzeba jeszcze osobnej akceptacji zakresu.

Korekta jednostki do sekcji velocity (D): reopen po zamknięciu sprintu zachowuje historyczny snapshot; powtórne ukończenie tego samego taska jest oznaczone rework i domyślnie nie zwiększa drugi raz lifetime unique-delivered count. Sprint completion-event count i unique-delivered count muszą być nazwane oddzielnie. Recurring occurrences mają odrębne occurrence IDs.

## Open questions / UNVERIFIED items

### Ustalenia wymagające decyzji produktu, nie blokujące tego researchu

1. Nazewnictwo pola planned date: API `due` jest znajome dla Todoist, ale UI powinno jasno mówić „Planowany dzień", a nie udawać, że jest to zawsze termin ostateczny. Alternatywa: API `planned_on` z aliasem query due. Rekomendacja raportu: API może mieć jednoznaczne `due_on/due_at`, a UI oddziela deadline.
2. Czy scope sprintów jest workspace-wide dla jednej osoby czy per-project? Rekomendacja: jeden opcjonalny workspace cadence z zadaniami wielu projektów; bez obowiązkowych zespołów.
3. Czy v1 ma table/timeblocking/sprinty we wszystkich trzech klientach od dnia pierwszego? Rekomendacja logiczna jest wspólna, ale koszty native UX i sekwencja wydań wymagają osobnej decyzji PRD.
4. Czy domyślny workflow ma stan Review? Rekomenduję tak, w category started; completed wymaga acceptance, a nie samego agent-run exit.
5. Czy `actor` to użytkownik/agenta-instalacja, czy pojedynczy uruchomiony run? Rekomendacja: actor jest trwałym principal, run/session jest audit source. Nie utożsamiać tokenu i modelu z osobą odpowiedzialną.
6. Jak obsłużyć serię miesięczną zakotwiczoną 29–31 dnia: clamp do ostatniego dnia czy skip? Trzeba wybrać i przetestować, podobnie DST nonexistent/ambiguous time.
7. Jak długo przechowywać occurrence history i sprint event history w self-hosted/hosted? Model potrzebuje historii; retencja jest oddzielnym kontraktem produktu.
8. Czy checkbox ma zawsze default false, czy pole może być unset? Rekomendacja v1: dwuwartościowy checkbox, a select dla trójstanu. Query null semantics trzeba utrwalić w shared core przed migracjami.
9. Jak mapować projekty o powtarzających się nazwach i duplikaty state names w zapytaniach tekstowych? Rekomendacja: resolution po ID, brak cichego wyboru, AST nie zmienia znaczenia po rename.
10. Czy Taskoid chce pełnego importu query Todoist czy tylko pomocnika translacji? Rekomendacja v1: wspierany jawny podzbiór z ostrzeżeniami, szczególnie effective-due, comma-multilist i `me`.

### Rzeczy niezweryfikowane i ograniczenia źródeł

- **Native WIP Linear, Plane i Focalboard** oraz pełne native board swimlanes Trello: UNVERIFIED. Nie deklarować „nie obsługuje".
- **Linear current full estimate scales / custom field type list / true issue table**: UNVERIFIED. URL `https://linear.app/docs/estimates` i `https://linear.app/docs/issue-status` dawały HTTP 404 (3 próby). Semantykę pięciu kategorii oparto na dokumentacji Plane.
- **Focalboard standalone parity**: `https://www.focalboard.com/guide/user/` HTTP 530 (3 próby). Użyto oficjalnej dokumentacji Mattermost Boards.
- **Height**: `https://height.app` `read ECONNRESET` (3 próby). Bieżąca dostępność, data zamknięcia, historyczne custom attributes i overview: UNVERIFIED.
- **TickTick recurrence**: nazwy By Due Dates/By Completion Date/By Specific Dates oraz end date potwierdzone WebSearch; WebFetch truncated. Missed occurrence behavior, DST: UNVERIFIED.
- **TickTick advanced filter limits/grammar**: Normal/Advanced filters potwierdzone; liczba grup/zagnieżdżeń i DSL nie.
- **Jira JQL full operator reference**: ucinane; opieramy się na potwierdzonych operators/keywords/functions. Błędny URL `.../jql-keyword-reference/` 404; właściwy `.../jql-keywords/` odczytany.
- **Trello card field cap, collapse-completed, per-board filter persistence**: niezweryfikowane. Błędny URL `https://support.atlassian.com/trello/docs/changing-views/` 404; `https://trello.com/views` dostępne.
- **Jira sprint API schema, pełne estimate settings, card-layout limity**: UNVERIFIED; Taskoid sprint schema jest świadomą propozycją.
- **Gotowa biblioteka NLP z pełnym językiem polskim**: UNVERIFIED. Oddzielny spike dla bounded parsera.
- **Airtable dokładny view persistence/inline edit contract**: pobrano katalog field types, nie dokumentację każdego widoku.
- Przykłady TQL, EBNF, ranking concurrency protocol i wzory metryk są **projektem specyfikacji**, nie wynikiem implementacji/testów. Przed „ready" trzeba parser round-trip tests, query evaluator tests, date/DST tests, recurrence idempotency tests i race tests dla kolejności.

### Stan dostarczenia

Research wykonano read-only. Raport przekazano orkiestratorowi w sześciu częściach (plus krótszy czteroczęściowy strumień zapisany jako `--draft-a`), ponieważ nadrzędna instrukcja workera zabrania zapisu report files, a StructuredOutput nie był dostępny. Status researchu: **partial**; żadna akcja właściciela ani sekret nie jest potrzebny. Served model: **gpt-6.1-sol**.

## Sources (numbered list of URLs with access date)

Wszystkie źródła odczytane lub wyszukane **2026-11-09**. `WebFetch` oznacza odczytaną treść; `WebSearch` — oficjalny wynik/wyciąg z wyszukiwania.

1. Todoist — Introduction to filters. https://www.todoist.com/help/articles/introduction-to-filters-V98wIH — WebFetch; potwierdzono `%`, migrację `@`, effective due i ograniczenia completed.
2. Linear — Board layout. https://linear.app/docs/board-layout — WebFetch.
3. Linear — Display options. https://linear.app/docs/display-options — WebFetch.
4. Linear — Filters. https://linear.app/docs/filters — WebFetch.
5. Plane — Work Item States. https://docs.plane.so/core-concepts/issues/states — WebFetch.
6. Plane — Cycles. https://docs.plane.so/core-concepts/cycles — WebFetch; plan/tier assertions nie są verified.
7. Atlassian — Configure columns, Jira Cloud. https://support.atlassian.com/jira-software-cloud/docs/configure-columns/ — WebFetch.
8. Trello — Views. https://trello.com/views — WebFetch. Dodatkowo https://trello.com/guide/activate-views — WebSearch.
9. Atlassian — The Kanban way (Trello). https://www.atlassian.com/blog/trello/kanban-data-nave — WebFetch; historyczny artykuł o List Limits Power-Up.
10. Mattermost — Work with cards. https://docs.mattermost.com/end-user-guide/project-management/work-with-cards — WebFetch.
11. Rocicorp — fractional-indexing README. https://github.com/rocicorp/fractional-indexing — WebFetch.
12. Atlassian — Managing LexoRank (Server/DC). https://confluence.atlassian.com/adminjiraserver/managing-lexorank-938847803.html — WebSearch; uzupełnienie https://support.atlassian.com/jira/kb/understanding-and-managing-lexorank-in-jira-server/ — WebSearch.
13. Linear — Use cycles. https://linear.app/docs/use-cycles — WebFetch.
14. Atlassian — Complete a sprint. https://support.atlassian.com/jira-software-cloud/docs/complete-a-sprint/ — WebFetch.
15. Taiga — Quick intro to Scrum module. https://community.taiga.io/t/quick-intro-to-scrum-module/124 — WebFetch.
16. OpenProject — Agile boards. https://www.openproject.org/docs/user-guide/agile-boards/ — WebFetch.
17. OpenProject — Backlogs (Scrum). https://www.openproject.org/docs/user-guide/backlogs-scrum/ — WebFetch; osobne sprint objects od 17.3.
18. Linear — Cycles changelog 2019. https://linear.app/changelog/2019-07-04-cycles — WebFetch; historyczne.
19. Todoist — Introduction to recurring dates. https://www.todoist.com/help/todoist/features/introduction-to-recurring-dates-YUYVJJAV — WebFetch.
20. TickTick — Set Up Recurring Tasks. https://help.ticktick.com/articles/7055782206349770752 — WebSearch extract; WebFetch niedostępne. Historyczne: https://blog.ticktick.com/2013/10/29/repeat-your-tasks-upon-completion-date/ — WebSearch.
21. Cultured Code — Repeating To-Dos. https://culturedcode.com/things/support/articles/2803564/ — WebFetch.
22. David Allen Company — What is GTD? https://gettingthingsdone.com/what-is-gtd/ — WebFetch.
23. David Allen Company — The GTD Weekly Review. https://gettingthingsdone.com/2009/05/the-gtd-weekly-review/ — WebFetch.
24. GTD Weekly Review checklist. https://gettingthingsdone.com/wp-content/uploads/2014/10/Weekly_Review_Checklist.pdf — WebSearch extract.
25. TickTick — Eisenhower rules and usage. https://help.ticktick.com/articles/7055782040439881728 ; https://help.ticktick.com/articles/7055782055577124864 — WebSearch extracts.
26. Motion — Reference: Auto-scheduling. https://www.usemotion.com/help/time-management/auto-scheduling/reference-auto-scheduling — WebSearch; task reference https://www.usemotion.com/help/project-management/task — WebSearch.
27. Sunsama — Daily Planning. https://help.sunsama.com/docs/daily-planning — WebSearch.
28. Sunsama — Timeboxing. https://help.sunsama.com/docs/timeboxing-concepts-and-principles — WebSearch; https://help.sunsama.com/docs/user-settings — WebSearch.
29. Akiflow — Time Blocking. https://akiflow.com/features/time-blocking ; https://product.akiflow.com/help/collections/1069791-time-blocking ; https://product.akiflow.com/help/articles/5397877-how-to-plan-a-perfect-week — WebSearch.
30. Notion — Database properties. https://www.notion.com/help/database-properties — WebFetch.
31. Notion — Views, filters and sorts. https://www.notion.com/help/views-filters-and-sorts — WebFetch.
32. Airtable — Field types overview. https://support.airtable.com/docs/field-types-overview — WebFetch.
33. Atlassian — JQL operators. https://support.atlassian.com/jira-software-cloud/docs/jql-operators/ — WebFetch; treść ucinana.
34. Atlassian — JQL functions. https://support.atlassian.com/jira-software-cloud/docs/jql-functions/ — WebSearch.
35. Atlassian — JQL keywords. https://support.atlassian.com/jira-software-cloud/docs/jql-keywords/ — WebFetch.
36. Obsidian Tasks — About Queries. https://publish.obsidian.md/tasks/Queries/About+Queries — WebFetch.
37. Obsidian Tasks — Filters. https://publish.obsidian.md/tasks/Queries/Filters — WebFetch.
38. Obsidian Tasks — Combining Filters. https://publish.obsidian.md/tasks/Queries/Combining+Filters — WebFetch.
39. Obsidian Tasks — Sorting. https://publish.obsidian.md/tasks/Queries/Sorting — WebFetch.
40. GitHub — Searching issues and pull requests. https://docs.github.com/en/search-github/searching-on-github/searching-issues-and-pull-requests — WebFetch.
41. TickTick — Filters. https://help.ticktick.com/articles/7055782240994721792 — WebSearch; Smart lists https://help.ticktick.com/articles/7055782283059396608 — WebSearch.
42. Cultured Code — Things URL Scheme. https://culturedcode.com/things/support/articles/2803573/ — WebSearch; https://culturedcode.com/things/support/articles/9596775/ — WebSearch.
43. Chrono — chrono-node README. https://github.com/wanasit/chrono — WebFetch.
44. Todoist — Use Task Quick Add. https://www.todoist.com/help/articles/use-task-quick-add-in-todoist-va4Lhpzz — WebFetch; keyboard tokens https://www.todoist.com/help/todoist/features/use-keyboard-shortcuts-in-todoist-Wyovn2 — WebSearch.
45. Linear — My Issues. https://linear.app/docs/my-issues — WebFetch.
46. Linear — Inbox. https://linear.app/docs/inbox — WebFetch.
47. Linear — Insights. https://linear.app/docs/insights — WebFetch.
48. Plane — Your Work. https://docs.plane.so/your-work — WebSearch; https://docs.plane.so/introduction/tutorials/organize-and-view-work — WebSearch.
49. Atlassian — Dashboard gadgets. https://support.atlassian.com/jira-cloud-administration/docs/use-dashboard-gadgets/ — WebSearch.
50. Todoist — Plan your week with Upcoming. https://www.todoist.com/help/articles/360012582940 — WebFetch.
51. Plane — Plane Query Language. https://docs.plane.so/core-concepts/issues/plane-query-language — WebFetch.
52. Height — https://height.app — 3× `read ECONNRESET`; profil https://x.com/height_app?lang=en — WebSearch; wtórny trop https://alternativeto.net/news/2025/3/height-project-management-tool-to-shut-down-by-september-2025/ — WebSearch.
53. Atlassian — Kanban tutorial with Jira. https://www.atlassian.com/agile/tutorials/how-to-do-kanban-with-jira — WebSearch.
54. Todoist — Time blocking. https://www.todoist.com/help/todoist/get-started/time-blocking-in-todoist-d6Pf1uTpc — WebSearch; Plan sidebar i drop dodający date/time/duration.
