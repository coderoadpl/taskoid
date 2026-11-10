<!-- Delivered inline in the structured result of research unit 05 (gpt-6-astra); the unit could not write files. Written to file by the orchestrator. Status: partial. -->
# One shared core for web, native macOS and native iOS, plus local-first/real-time sync with bring-your-own Postgres

## Key findings (as returned by the unit)

# One shared core for web, native macOS and native iOS, plus local-first/real-time sync with bring-your-own Postgres

## Summary

Stan źródeł: odczyt 2026-11-09. Odwołania [S…] prowadzą do listy Sources w ostatnim elemencie. Wnioski projektowe i estymacje są moją oceną, nie faktami obiecywanymi przez dostawców.

- Rekomenduję SwiftUI na Apple, wygenerowany klient OpenAPI i GRDB; TypeScript pozostaje autorytatywnym rdzeniem serwera oraz współdzielonym rdzeniem webu. To NIE oznacza wykonywania tego samego TypeScriptu w Swift. Ten kompromis trzeba nazwać w PRD, zamiast obiecywać „100% jeden core”. [S1, S2, S42]
- Jeżeli jeden wykonywalny rdzeń domenowy jest wymaganiem bezwzględnym, wariantem rezerwowym jest mały, czysty kernel TS osadzony w JavaScriptCore, przy zachowaniu natywnego UI, SQLite i transportu w Swift. To własna integracja, nie gotowy framework współdzielenia aplikacji. [S3, S4]
- Tauri 2 obsługuje iOS i macOS; stabilny rdzeń nie oznacza pełnej zgodności wszystkich pluginów mobilnych ani automatycznych widgetów. UI pozostaje webview. [S5–S7]
- Capacitor jest sensowną ścieżką web+iOS, ale sam nie rozwiązuje pierwszorzędnego natywnego macOS. Swiftowe rozszerzenia pozostają dodatkową pracą. [S8, S9]
- Istotna aktualizacja na 2026: Expo SDK 58 nie obsługuje macOS; dokumentacja uzależnia powrót wsparcia od react-native-macos co najmniej 0.86. Nie wolno planować jednolitego Expo iOS+macOS jako gotowej ścieżki. [S10, S12]
- PowerSync jest najmocniejszym kandydatem synchronizacji v2 dla Swift+web+Postgres: aktualna strona podaje Apache-2.0 dla serwisu i SDK. Integracja PowerSyncGRDB jest jednak oznaczona ALPHA. [S18–S20]
- Electric jest obecnie read-path sync engine, nie dawnym automatycznym dwukierunkowym Postgres↔SQLite. TanStack DB nie usuwa potrzeby zaprojektowania write path, trwałego outboxa i klienta Swift. [S21, S22]
- Zero jest self-hostowalny i Apache-2.0, ale dochodzi zero-cache, logiczna replikacja, lokalne repliki SQLite, a przy topologii wielowęzłowej także backup obiektowy. [S23, S24]
- Replicache jest oficjalnie w maintenance mode. Jazz 2 jest alpha. Instant Cloud ma ogłoszone wyłączenie 31 sierpnia 2027; dostępny kod nie jest równoznaczny z gwarantowanym dalszym utrzymaniem. [S25, S29, S31]
- V1 powinno używać autorytatywnego serwera, trwałego outboxa, idempotentnych komend, kursora zmian i SSE jako sygnału. Samo „optimistic UI + SSE” nie daje offline ani niezawodnej synchronizacji. To rekomendacja ograniczająca zależności wobec złożoności [S20, S21, S24].
- Na webie IndexedDB jest rozsądnym początkiem; SQLite WASM/OPFS warto wdrożyć dopiero przy realnej potrzebie wspólnego SQL lub wybraniu silnika sync. COOP/COEP zależą od VFS: opfs-sahpool ich nie wymaga. [S44]
- Istotna aktualizacja na 2026: Vercel Functions mają WebSocket w public beta. Zarówno SSE, jak i WebSocket są ograniczone czasem funkcji; stare „Vercel nie obsługuje WebSocketów” jest nieaktualne. [S45, S46]
- iOS nie gwarantuje dostarczenia silent push ani ciągłego działania aplikacji w tle. Remote push dla oficjalnego bundle ID wymaga pośrednictwa infrastruktury posiadającej klucze wydawcy; pełni self-hosterzy mogą używać własnego builda i własnych kluczy. [S48, S49, S52, S53]
- Universal Links wymagają relacji domena–podpisana aplikacja. Dowolny adres self-hostera nie staje się obsługiwaną domeną przez samą zmianę ustawienia aplikacji. Trzeba zapewnić custom URL scheme i opcjonalną domenę linków Taskoid. [S60, S61]
- Xcode Cloud obejmuje 25 godzin miesięcznie w członkostwie Apple Developer; TestFlight ma 90-dniową ważność buildów i do 10 000 testerów zewnętrznych. Direct macOS wymaga osobnego procesu podpisywania/notaryzacji i aktualizacji, np. Sparkle. [S56–S59]

Nie wykonano instalacji, buildów ani zmian konfiguracji. Część ostatnich sprawdzeń została przerwana przez HTTP 429. Nie nazywam nieodnalezionych funkcji „nieistniejącymi”; poniżej oznaczam je UNVERIFIED.

## Findings — 1a–1b. SwiftUI, OpenAPI i TypeScript w JavaScriptCore

### (a) SwiftUI + swift-openapi-generator

Co współdzielimy: specyfikację HTTP, wire models, nazwy operacji, semantykę błędów, fixture’y kontraktowe; nie implementację domeny TS. Generator ma wydanie 1.0 od 31.01.2024. Oficjalny materiał opisuje OpenAPI 3.0/3.1, odseparowanie transportu oraz pakiety swift-openapi-runtime i swift-openapi-urlsession. Nie ma potrzeby przepisywania backendu na Swift, aby generować klienta Swift. [S1, S2]

Natywność: SwiftUI, z punktowym AppKit/UIKit dla zachowania systemowego; widgety, powiadomienia, App Intents/Shortcuts, deep links oraz Live Activities mogą korzystać bezpośrednio z API Apple. Nie zakładać identycznej dostępności każdej funkcji na wszystkich wersjach iOS/macOS. Offline wymaga własnej warstwy SQLite/outbox; generator nie zapewnia sync. Na M1 jest to względnie najmniej wielojęzykowy toolchain spośród natywnych wariantów: Xcode+SwiftPM oraz Node/TS dla backendu. Zgodność aktualnego Xcode z konkretnym systemem właściciela pozostaje UNVERIFIED.

Pułapki: generowane DTO to nie model UI ani model DB; jawnie mapować nullable/optional, daty, pieniądze/liczniki i enumy. Nie wyprowadzać autoryzacji z wygenerowanego typu. Stosować testy kompatybilności starego klienta z nowym serwerem. W offline kliencie niewielka duplikacja reguł prezentacji jest realnym kosztem; autorytatywna walidacja nadal musi być po stronie TS.

Przykłady: Apple publikuje przykład i prezentację generatora; nie zweryfikowano w tej sesji znanej aplikacji konsumenckiej używającej dokładnie tej konfiguracji. Nie utożsamiać popularności SwiftUI z potwierdzonym wdrożeniem generatora. [S1, S2]

### (b) SwiftUI + czysty TS wykonywany przez JavaScriptCore

Apple udostępnia JSContext do wykonywania JavaScriptu z Swift/Objective-C i udostępniania obiektów między światami. esbuild obsługuje platform: 'neutral' oraz format: 'iife'; neutral domyślnie wybiera ESM, więc format należy ustawić jawnie. Projektowany bundle może eksportować pojedyncze globalne API kernela. [S3, S4]

Współdzielony zakres: deterministyczne walidatory, przeliczanie terminów przy jawnie przekazanym czasie/strefie, reduktory komend, wyliczanie projekcji. NIE przenosić do JSC Node, DOM, UI, SQL driverów, fetch ani całego SDK webowego bez osobnego portowania. JSC jest silnikiem JS, nie przeglądarką i nie Node. Swift pozostaje właścicielem DB, sieci, Keychain, cyklu życia aplikacji i rozszerzeń.

Projekt bridge: jedno serializowane środowisko wykonania na kontekst; gruboziarniste wywołania JSON, wersjonowane wejścia/wyjścia, kontrolowane błędy; brak callbacku per pole/per rekord. Testy golden vectors uruchamiane w Node oraz prawdziwym JSC. Trzeba kontrolować referencje JS↔Swift i utrzymanie kontekstu. Wydajności, cold startu, RAM i kosztu dużych boardów nie zmierzono: UNVERIFIED. Nie podaję mnożników szybkości ani obietnicy JIT.

JSC nie wydłuża czasu działania aplikacji w tle; te same ograniczenia iOS dotyczą Swift, RN, Tauri i JSC. Bundle powinien być dostarczany z aplikacją, bez pobierania zamiennego kodu biznesowego jako obejścia App Review. Wytyczna 2.5.2 ogranicza pobierany kod zmieniający funkcjonalność; nie jest to gwarancja akceptacji konkretnego builda. [S47, S48]

Widget może czytać gotową projekcję z App Group; uruchamianie pełnego silnika JS w każdym odświeżeniu widgetu byłoby nieuzasadnionym kosztem. Interaktywne operacje rozszerzeń muszą korzystać z jasno określonej ścieżki komend/outboxa. Znana aplikacja produkcyjna z dokładnie TS/esbuild/JSC/SwiftUI oraz miarodajne benchmarki: UNVERIFIED.

## Findings — 1c–1e. Tauri, Capacitor i React Native/Expo

| Opcja | Współdzielony kod | Jakość natywna i rozszerzenia | Offline | Koszt integracji / stan |
|---|---|---|---|---|
| Tauri 2 | TS domeny, web UI, część kodu pluginów; Rust shell | UI HTML/CSS w systemowym webview, nie kontrolki SwiftUI. Swift plugin nie tworzy automatycznie Widget Extension ani App Intent | SQLite przez natywną warstwę/plugin; web storage tylko przy świadomej obsłudze trwałości | Node+Rust+Xcode. Core stabilny; wsparcie mobilnych pluginów trzeba sprawdzać indywidualnie |
| Capacitor/Ionic | TS, web UI; Ionic to opcjonalna warstwa komponentów, nie synonim Capacitor | WKWebView; natywne możliwości przez Swift/Obj-C. Widgety/Live Activities/App Intents to dodatkowe targety/pluginy | Natywny SQLite przez sprawdzony plugin albo własny adapter; nie zakładać zgodności pluginów desktopowych | Node+Xcode, zależnie od pluginów SPM/CocoaPods. macOS nie jest równoważnym pierwszorzędnym targetem dokumentacji iOS |
| RN/Expo iOS + RN macOS | TS domeny i część komponentów/logiki React; web przez osobne mapowanie React Native Web/Router | Lepsza baza kontrolek natywnych niż webview, ale desktopowe menu, okna, skróty i drag/drop nadal wymagają pracy | Natywny SQLite w mobilnym runtime; osobny adapter webowy | Zależności RN/Expo/RN-macOS muszą pasować wersjami; najważniejszy blocker: SDK 58 bez macOS |

Tauri 2.0 ogłoszono jako stable 02.10.2024 z iOS i Androidem. W tym ogłoszeniu zespół zaznaczał słabsze mobile DX i niepełne pluginy; to datowana deklaracja, a nie dowód, że wszystkie te braki nadal istnieją. Aktualne dokumenty pluginów opisują Swift dla iOS, a dystrybucji — publikację iOS/macOS w App Store. Nie znaleziono potwierdzenia gotowej, kompletnej integracji WidgetKit/App Intents; wykonalność wymaga osobnego proof of concept i utrzymania dodatkowych targetów Xcode. [S5–S7]

Dokumentacja Capacitor iOS opisuje WKWebView, Swift/Obj-C oraz w aktualnie pobranej wersji iOS 15+ i Xcode 26+. To wymagania strony dokumentacji, nie dowód zgodności wszystkich zależności Taskoid. Wspólna aplikacja macOS mogłaby oznaczać Catalyst, inną powłokę albo drugi frontend; zgodności obecnego Capacitor z taką ścieżką nie zweryfikowano. [S8, S9]

Expo SDK 58, opublikowane 15.10.2026, używa RN 0.88 i mówi dokładnie: „SDK 58 does not support macOS yet. Support will return when react-native-macos is updated to at least React Native 0.86.” expo-app-intents jest alpha, z deklaracjami w Swift inline modules. Nie przypisywać gotowości produkcyjnej całemu zestawowi na podstawie pojedynczego pluginu. [S10]

expo-widgets ma obecnie udokumentowane widgety i Live Activities; dokumentacja wymienia m.in. groupIdentifier, enablePushNotifications i frequentUpdates. Stare twierdzenie, że Expo zawsze wymaga ręcznego pisania całego widgetu w Swift, jest nieaktualne. To nadal nie rozwiązuje przerwy macOS w SDK 58. [S11]

App Store: każda z tych technologii może być podstawą aplikacji, ale nie ma automatycznej akceptacji. Wytyczna 4.2 wymaga czegoś więcej niż przepakowana witryna; realne offline, systemowe interakcje i integracja platformowa są sensowną odpowiedzią produktową, nie „certyfikatem zgodności”. [S47]

Znane aplikacje: nie zdążyłem potwierdzić źródłami pierwotnymi konkretnych aplikacji produkcyjnych Tauri/Capacitor/RN-macOS. Ostatnie zapytanie o showcase Tauri dostało 429. Nie podaję z pamięci nazw jako dowodu.

## Findings — 1f–1g. Kotlin Multiplatform, Rust/UniFFI i Swift na serwerze

### Kotlin Multiplatform

Może współdzielić domenę, sieć i storage, pozostawiając SwiftUI na Apple. Jest to jednak przepisanie rdzenia TS, nie sposób jego uruchamiania. KMP ma produkcyjne wdrożenia wymieniane przez JetBrains/Kotlin, m.in. McDonald’s; nie należy utożsamiać użycia KMP do logiki z użyciem Compose do całego UI. Compose Multiplatform 1.8.0 ogłosił stabilność iOS w maju 2025. [S13, S14]

Natywne SwiftUI+KMP nadal potrzebuje Swiftowych widgetów, App Intents, Live Activities i konfiguracji capabilities. Local DB może być Kotlinowa albo Swiftowa, ale podwójne zarządzanie tym samym plikiem SQLite wymaga rozmyślnego projektu. M1: Gradle/JDK+Kotlin/Native+Xcode, dochodzi Node dla zachowanego TS web/server. Odrzucam dla Taskoid: zwiększa liczbę języków i koszt ABI/buildów, nie realizując narzuconego TS core.

### Rust + UniFFI

UniFFI generuje bindingi do Rust; oficjalnie obsługuje m.in. Swift i Kotlin. Mozilla używa tej technologii do współdzielenia komponentów Firefoksa, w tym synchronizacji kart między desktopem i mobile. To wiarygodny przykład produkcyjny. [S15, S16]

Rust może współdzielić domenę, SQLite i protokół synchronizacji z Apple, a na webie przez WASM — ale ścieżka web/WASM wymaga własnych bindingów i adapterów; UniFFI nie zamienia automatycznie TS w uniwersalny kernel. Widgets i inne rozszerzenia pozostają natywne. M1: Cargo, targety Apple, XCFramework/SwiftPM, Xcode i WASM toolchain. App Store nie jest zasadniczą przeszkodą wynikającą z samego języka; znaczenie mają podpisywanie, używane API i reguły sklepu. [S15, S47]

Odrzucam rewrite jako v1. Rust jest sensowny później dla konkretnego komponentu, np. CRDT, bez przepisywania domeny całej aplikacji.

### Swift server: Vapor/Hummingbird

Oficjalny swift.org wskazuje oba frameworki jako serwerowe; jako przykład produkcyjny podaje usługi Cultured Code wspierające Things, przeniesione na Swift. To dowód użycia Swift na serwerze, nie dowód, że wszystkie te usługi używają konkretnego Vapor/Hummingbird. [S17]

Można wtedy współdzielić Swift Package między backendem i Apple, lecz web nadal wymaga innego UI i zwykle osobnego klienta. Przeniesienie web-core do Swift/WASM byłoby kolejną decyzją architektoniczną, nie darmowym skutkiem migracji serwera. Wprost narusza obecne założenie pure-TS server/web core, dlatego odrzucam tę opcję.

Ocena natywności: SwiftUI z dowolnym z tych rdzeni może być w pełni natywne; współdzielony język nie zapewnia dobrego desktop UX. Ocena buildów: wszystkie ścieżki Apple wymagają Xcode/signingu; nie potwierdzono aktualnych czasów buildów, zużycia RAM ani zgodności toolchainów na konkretnym M1.

## Findings — 2. Silniki najbliższe BYO Postgres

| Silnik | Licencja i stan źródeł | Swift | Infrastruktura ponad Postgres | Ocena dla Taskoid |
|---|---|---|---|---|
| PowerSync | Aktualna strona: Apache-2.0 service+SDK; open-core z wyjątkami Enterprise. Nie powtarzać dawnego FSL jako bieżącego stanu | Oficjalny powersync-swift; PowerSyncGRDB ALPHA | Serwis sync; logiczna replikacja; bucket storage. Może być PostgreSQL, więc Mongo nie jest obowiązkowe | Najlepszy kandydat v2; najpierw proof of concept natywnego SQLite i policy scope |
| Electric | Bieżący produkt read-path HTTP/Shapes; serwis opisywany jako Apache-2.0 | Intro wymienia TS i Elixir; oficjalny Swift pozostaje UNVERIFIED | Electric service, logiczna replikacja, własny write API i autoryzujący proxy | Dobre dla webu; za mało gotowych klocków dla natywnego Swift v1 |
| Zero | Client i server Apache-2.0 | Oficjalny natywny Swift UNVERIFIED | zero-cache, logical WAL, lokalny SQLite, DB stanu synchronizacji; multi-node także Litestream/S3 | Mocna opcja JS, ale wysoka cena operacyjna i luka Swift |
| Replicache | Oficjalnie open-source/free, maintenance mode; dokładny SPDX konkretnej wersji pakietu wymaga weryfikacji | Oficjalny Swift UNVERIFIED | Własny push/pull backend, DB według wyboru | Nie wybierać na nowy strategiczny fundament; wzorzec protokołu jest pouczający |

PowerSync: dokumentacja self-hostingu wyraźnie rozdziela source database od bucket storage. Przy PostgreSQL 14+ mogą być na jednym serwerze, nawet w jednej bazie z odrębnymi schematami, z zastrzeżeniem kosztu CPU. To nie oznacza, że można podłączyć dowolny tani managed Postgres bez praw do replikacji. W pobranej dokumentacji jest pojedyncze source connection, a wiele połączeń jest roadmapą. [S18–S20]

PowerSyncGRDB ma jawne ograniczenia: API może się znacząco zmienić, updateSchema nie jest w pełni obsługiwane z połączeniami GRDB, wymagane statyczne linkowanie oraz powielanie deklaracji schematu. Sam README podstawowego Swift SDK nie daje jawnej etykiety GA; nie należy rozszerzać ALPHA GRDB na cały SDK ani na odwrót. [S19]

Electric: do odczytu używa Shapes, do zapisów własnego API. TanStack DB daje reaktywne zapytania i optimistic mutations, nie gwarantuje sam z siebie trwałej kolejki offline. Nie mieszać opisów legacy Electric/Postgres↔SQLite z bieżącym Electric. Oficjalna domena electric-sql.com przekierowała podczas odczytu na electric.ax. Nie traktuję starszych komunikatów marketingowych jako dowodu aktualnego dwukierunkowego sync. [S21, S22]

Zero: upstream wymaga bezpośredniego połączenia, nie PgBouncera. Dokumentacja używa ZERO_UPSTREAM_DB, ZERO_CVR_DB, ZERO_CHANGE_DB, ZERO_REPLICA_FILE, ZERO_QUERY_URL, ZERO_MUTATE_URL. To role/connection strings, nie automatycznie trzy osobne serwery Postgres. Replication manager nie powinien być publiczny; view syncers utrzymują WebSockety. Przy multi-node backup SQLite do S3 służy uruchamianiu kolejnych węzłów. [S24]

„BYO Postgres” należy więc specyfikować dwustopniowo: podstawowy v1 wymaga zwykłego SQL, a opcjonalny przyspieszony sync może wymagać logical replication, publikacji, slotów, direct connection i operacyjnej obsługi WAL.

## Findings — 2. Pozostałe silniki i ich dopasowanie

| Silnik | Licencja / dojrzałość potwierdzona teraz | Postgres i self-host | Swift | Decyzja |
|---|---|---|---|---|
| Triplit | Repo AGPL-3.0; brak jawnej deklaracji GA/maintenance w pobranym README. Nie potwierdzono odrębnych licencji wszystkich pakietów | Własna pełnostackowa baza/sync server Node; wymienione storage SQLite/IndexedDB/LevelDB. Nie potwierdzono adaptera zwykłych tabel PG | TS/JS i RN; natywny Swift UNVERIFIED | Odrzucić dla v1: inny model danych, licencję trzeba sprawdzić również po stronie klienta |
| LiveStore | Apache-2.0; SQLite+event sourcing; bieżący README nie deklaruje poziomu production readiness | Własny provider sync lub istniejący. Provider Electric przechowuje w PG event log, nie mapuje dowolnej istniejącej relacyjnej domeny | Expo udokumentowane; Swift UNVERIFIED | Dobre dla lokalnego event-sourcingu JS, nie prosty dodatek do relacyjnego Taskoid |
| Jazz 2 | Alpha; podstawowy Jazz MIT, Pro source-available. Nie mieszać z Classic Jazz | SQLite/shards, własny model współdzielonych danych, blob storage; nie BYO relacyjne PG | RN/Expo; natywny Swift UNVERIFIED | Odrzucić: alpha i rozjazd modelu storage |
| InstantDB | Repo Apache-2.0; Cloud zamykany 31.08.2027, brak zobowiązania do dalszego utrzymania OSS w ogłoszeniu | Self-host jest opisany; Clojure sync server, dane jako triples w PG i tailing WAL, nie zwykłe domenowe tabele | Istnieje community instant-swift-sdk; status produkcyjny wymaga audytu | Odrzucić dla nowego produktu z powodu niepewnego stewardingu i modelu danych |
| Convex | Backend FSL, konwersja kodu do Apache-2.0 po dwóch latach; nie nazywać bieżącego FSL licencją OSI | Self-host Docker, domyślnie SQLite, opcjonalnie PG; to backend Convex, nie transparentny sync dowolnych tabel PG | Oficjalny ConvexMobile iOS/macOS | Rozważyć tylko przy zgodzie na zastąpienie architektury backendu; nie jest potwierdzonym offline-first rozwiązaniem v1 |

Źródła tabeli: [S26–S34].

Triplit: nie wyciągać wniosku „AGPL dotyczy tylko serwera”. W odczytanym repo nie ma potwierdzenia takiego rozdzielenia. Zgodność dystrybucji Apple i zależności klienta wymaga osobnego sprawdzenia licencyjnego; nie jest to opinia prawna. [S26]

LiveStore/Electric: dokumentacja wprost mówi, że istniejąca baza musi już odpowiadać formatowi event logu danego adaptera, inaczej nie jest łatwo jej użyć. To zasadnicza różnica względem CDC istniejących tabel. [S28]

Jazz 2: pobrana strona podaje MIT dla pojedynczego serwera; Pro source-available z limitem 4 GB RAM łącznie dla shardów; Scale $200/mies. za 1000 Peak Active Sessions i +$50/mies. za kolejne 1000. Te ceny nie są rekomendacją zakupu. Potwierdzają, że „Jazz jest MIT” nie opisuje całej oferty skalowania. [S29]

Instant: ogłoszenie zamyka nowe rejestracje, zapowiada wyłączenie cloud apps 31.08.2027 i dostęp do backupów do 31.08.2028. Nie napisano w nim wprost, że repo już jest nieutrzymywane — dlatego nie powtarzam tego silniejszego twierdzenia z porównywarek. [S30, S31]

Convex Swift: dokumentacja opisuje automatyczne ponawianie połączenia i subskrypcje oraz bazowanie na kliencie Rust, ale nie potwierdza trwałego lokalnego cache/outboxa. „Reconnect” nie jest dowodem działania po restarcie offline. Nie potwierdzono też, że użycie Postgresa pod Convex daje zwykły, wygodny SQL do tabel domenowych. [S33, S34]

## Findings — 2. cr-sqlite, Automerge, Yjs i Loro

| Narzędzie | Licencja | Swift / Apple | Co zapewnia i czego nie zapewnia |
|---|---|---|---|
| cr-sqlite | MIT w repo | W pobranym README brak potwierdzonego Swift package; dystrybucja rozszerzenia na Apple wymaga osobnej weryfikacji | CRDT dla SQLite/libSQL, crsql_changes do pobierania/aplikowania zmian. Transport i autoryzacja są po stronie integratora; nie jest adapterem Postgres |
| Automerge | automerge-swift MIT | Oficjalne repo Swift, companion repo z adapterami storage/network; testowana interoperacyjność z JS | CRDT dokumentów, merge i protokół sync. Nie zastępuje relacyjnego authorization/query layer ani projekcji PG |
| Yjs/Yrs/YSwift | MIT | YSwift w organizacji y-crdt jest WIP, część możliwości nie jest wystawiona; Rust/UniFFI/XCFramework | Bardzo dobry model współedycji tekstu, ale potrzebuje providerów, persistence, dostępu i projekcji; webowe edytory nie stają się automatycznie natywnymi Swiftowymi edytorami |
| Loro | Core/Swift/protocol MIT według źródeł | loro-swift opisuje bindingi jako experimental | CRDT i własny protokół WebSocket; Swift API oraz bezpieczeństwo całego deploymentu wymagają audytu. E2EE protokołu oznaczone experimental |

Źródła: [S35–S41].

Nie mieszajmy trzech poziomów dojrzałości: stabilności algorytmu CRDT, dojrzałości konkretnego bindingu Swift i kompletności produkcyjnego serwera sync. Popularna biblioteka JS nie potwierdza dwóch pozostałych.

Automerge ma publiczny serwer demonstracyjny, ale oficjalny tutorial każe dla produkcji uruchomić własny; usługa demonstracyjna nie daje gwarancji bezpieczeństwa danych ani niezawodności. [S37]

cr-sqlite README opisuje LWW, fractional index i observe-remove sets; tekstowe CRDT/counter są nadal wskazane jako rozwijane. Nie traktuję ostatniej daty indeksu wyszukiwarki jako dowodu porzucenia projektu; recency utrzymania pozostaje UNVERIFIED. [S35]

Rekomendacja: v1 nie synchronizuje całej domeny zadaniowej jako CRDT. W v2 można użyć CRDT wyłącznie dla description/body, z materializowaną projekcją tekstową w PG, oddzielnym version/hash dokumentu i jasno określoną semantyką zapisów agentów. Uprawnienie do workspace/task musi być sprawdzane przed przyjęciem update’u CRDT, nie tylko przy pierwszym WebSocket handshake.

## Findings — 3. Local storage Apple i web

### Apple

GRDB jako preferowany adapter: jawny SQL, migracje, transakcje, obserwacja oraz DatabasePool/WAL. To pasuje do trwałego outboxa, kursora, tombstones i atomowego commitowania projekcji z metadanymi sync. GRDB jest MIT. [S42]

SwiftData: dobra integracja z SwiftUI i modelem Apple, a od WWDC24 opisane są custom data stores. Nie wynika z tego gotowy adapter do BYO Postgres. Domyślnego CloudKit sync nie należy dodawać obok Taskoid sync jako drugiego arbitra tego samego stanu. Własny DataStore mógłby ukryć SQLite, ale dodaje warstwę abstrakcji bez rozwiązania protokołu offline. [S43]

Bezpośredni SQLite z TS/JSC: TS kernel powinien emitować komendy/projekcje, a nie zarządzać natywnymi połączeniami. Jedna odpowiedzialna warstwa Swift wykonuje transakcje. Przy wyborze PowerSync użyć jego wspieranego sposobu dostępu do DB; nie otwierać niezależnego GRDB i zakładać, że obserwacje/schematy będą poprawnie współpracować. Dokumentacja PowerSyncGRDB pokazuje, że ta integracja nie jest trywialna. [S19]

Widgety: App Group z małą projekcją i/lub współdzielonym DB, ostrożne transakcje między procesami, wersjonowanie danych zgodne z opóźnionymi aktualizacjami rozszerzeń. Nie oczekiwać, że zwykła obserwacja GRDB w procesie aplikacji sama odświeży widget w innym procesie. Szczegółowe współdzielenie powiadomień międzyprocesowych i Keychain accessibility — do prototypu.

### Web

V1: IndexedDB z atomowym zapisem projekcji/outboxa/cursora, migracjami i mechanizmem pojedynczego lidera synchronizacji albo inną jawną koordynacją kart. Service worker zapewnia uruchomienie UI offline, ale nie jest gwarancją nieprzerwanego procesu synchronizacji.

SQLite WASM/OPFS: sensowne dla wspólnego SQL, PowerSync albo większych lokalnych zapytań. Oficjalny SQLite odróżnia opfs VFS wymagający SharedArrayBuffer i COOP/COEP od opfs-sahpool, który tych nagłówków nie wymaga. Wybór wpływa na współbieżność i osadzenia/zasoby cross-origin. Nie pisać ogólnie „SQLite w przeglądarce wymaga COOP/COEP”. [S44]

Trwałość przeglądarki nie jest kopią zapasową: dane mogą zostać usunięte przez użytkownika lub ograniczenia storage. Niewysłane operacje wymagają widocznego stanu i opcjonalnego eksportu ratunkowego. Dokładne aktualne limity quota/eviction Safari i private mode pozostają UNVERIFIED, więc nie podaję liczbowych gwarancji.

Na obu platformach rozdzielić confirmed server state od pending mutations. Aplikowanie nowego snapshotu nie może nadpisywać niezależnie niewysłanych zmian użytkownika.

## Findings — 3. Konflikty i minimalny, ale poprawny protokół v1

Poniżej projekt, nie opis istniejącej biblioteki.

1. Serwer TS jest jedynym autorytetem autoryzacji, invariantów i kolejności zaakceptowanych operacji. Agenci, web, Swift, import i zadania okresowe przechodzą przez te same use cases; nie zapisują tabel bokiem.
2. Komenda ma clientMutationId, workspaceId, deviceId, entityId, operation, jawny patch oraz baseRevision/per-field revisions. Nazwy są propozycją kontraktu Taskoid, nie polami dostawcy.
3. Unique idempotency key i wynik operacji są zapisane atomowo ze zmianą domeny. Duplikat po timeout zwraca ten sam rezultat. Utworzenie zadania i jego ID jest możliwe offline.
4. Projekcja lokalna i outbox zapisują się w jednej transakcji. Po restarcie klient ponawia niewysłane komendy, zachowując kolejność zależnych operacji. Nie usuwa wpisu tylko dlatego, że rozpoczęto request.
5. W tej samej transakcji co zmiana domeny serwer zapisuje trwały changelog/outbox. Kursorem nie może być dowolny sequence/created_at przy założeniu, że kolejność alokacji równa się kolejności commitów. Dla małego v1 proponuję licznik workspace blokowany w transakcji i serializację commitów tego workspace albo równoważny protokół gwarantujący brak pomijania późnych commitów.
6. API pull zwraca uporządkowane zmiany, nextCursor i granice snapshotu. Po wygaśnięciu retencji wymusza reset snapshotu. Snapshot i granica kursora muszą być spójne; klient zachowuje pending operations i nakłada je ponownie.
7. SSE zawiera id/kursor lub tylko bezpieczny sygnał invalidation. Odtwarzanie zawsze pochodzi z trwałego pull endpointu. Postgres LISTEN/NOTIFY może budzić proces, ale nie jest trwałym changelogiem.
8. Różne pola można łączyć niezależnie; konkurencyjny zapis tego samego pola może stosować server-ordered LWW. Nie stosować ślepo czasu z zegara klienta. Opóźniona komenda sprzed wielu dni nie powinna bez komunikatu wymazać nowszej treści.
9. Dla description v1: pełny tekst + expected revision, konflikt zwraca obie wersje lub tworzy kopię konfliktową. Rich-text CRDT w v2 dopiero przy realnej równoczesnej edycji. Dla etykiet operacje add/remove zamiast nadpisania całej tablicy; dla completion jawne complete/uncomplete zamiast nietrwałego „toggle”.
10. Kolejność Kanbana wymaga move z anchorami/rankiem i polityką kolizji. Rebalance ranków jest serwerową operacją, nie przypadkowym skutkiem client clocks. Delete używa tombstone; stale edit nie wskrzesza zadania. Recurrence completion jest idempotentna i tworzy kolejny occurrence tylko raz.
11. Zmiana uprawnień musi unieważniać strumień i filtrować pull oraz snapshot. Offline nie da się fizycznie odwołać już skopiowanych danych na odłączonym urządzeniu; to jawna granica bezpieczeństwa produktu.

Wnioski te są uzasadnieniem wyboru prostego silnika, a nie twierdzeniem, że sam SSE rozwiązuje distributed systems. PowerSync/Zero również wymagają poprawnego write path i polityki dostępu. [S19–S24]

## Findings — 4. SSE vs WebSocket na Node, Vercel i Swift

| Cecha | SSE + HTTP mutations | WebSocket |
|---|---|---|
| Przepływ | Jednokierunkowe server→client; komendy zwykłym HTTP | Dwukierunkowy kanał |
| Dopasowanie v1 | Bardzo dobre: człowiek ma szybko zobaczyć zmianę wykonaną przez agenta | Lepsze dla presence, intensywnej współedycji, dedykowanego sync protocol |
| Reconnect | Browser EventSource ma mechanizm reconnect, ale auth/kursor i trwały replay nadal projektuje aplikacja | Reconnect, backoff i resync trzeba zapewnić w kliencie/protokole |
| Swift | URLSession streaming/AsyncSequence + parser SSE, cancellation, retry i cursor | URLSessionWebSocketTask albo SDK wybranego silnika |
| iOS background | Po zawieszeniu aplikacji strumień nie zastępuje APNs | Tak samo |
| Node self-host | Długowieczny proces, proxy bez niepożądanego buforowania, heartbeat, backpressure | Długowieczny proces, upgrade, heartbeat, backpressure |

Dokładnych aktualnych ograniczeń poszczególnych API URLSession nie pobrano — nazwy są wskazaniem implementacyjnym, a ich minimalne systemy i niuanse pozostają UNVERIFIED.

Vercel: oficjalny KB, aktualizacja 01.10.2026, opisuje WebSocket public beta od 22.06.2026 oraz wymóg Fluid Compute. Next.js używa experimental_upgradeWebSocket() z @vercel/functions. Połączenie jest przypięte do jednej instancji; broadcast w pamięci nie dociera do innych instancji. Reconnect może wylądować gdzie indziej. [S45]

Limity Fluid Compute: Hobby default/max 300 s; Pro/Enterprise default 300 s, max GA 800 s, extended max 1800 s beta dla odpowiednich runtime Node/Bun/Python i konfiguracji per function. Limity obejmują streaming; „idle nie kosztuje CPU” nie oznacza zerowego kosztu provisioned memory. Edge musi rozpocząć odpowiedź w 25 s i może streamować do 300 s. [S45, S46]

Rekomendacja: statyczny/web frontend może być na Vercel, ale API, scheduler, durable outbox delivery i sync stream powinny mieć przenośny kontener Node jako podstawowy deployment. Adapter Vercel może być opcją, bez uzależniania v1 od beta WebSocketów i bez nieprawdziwego zakazu ich użycia.

Auth: w webowym SSE preferować same-origin cookie albo krótko żyjący, dedykowany bilet streamu; nie wkładać długowiecznego scoped API tokena w URL. Native może używać nagłówków. Strumień jest tenant-scoped, a anulowanie sesji lub revocation kończy połączenie.

## Findings — 4. APNs: czego rzeczywiście wymaga self-hosting

Apple dokumentuje komunikację providera z APNs przez HTTP/2 i uwierzytelnianie kluczem powiązanym z kontem wydawcy. Token urządzenia i apns-topic muszą odpowiadać aplikacji/środowisku. Self-hoster używający oficjalnego builda nie dostaje prywatnego klucza Taskoid. [S49]

Nie jest prawdą, że każda aplikacja OSS z APNs musi używać zewnętrznego płatnego SaaS. Potrzebny jest provider posiadający właściwe credentials. Dla oficjalnego wspólnego bundle ID praktycznym rozwiązaniem jest relay operatora Taskoid; dla własnego builda użytkownik może uruchomić provider z własnym Apple developer identity. [S49, S52, S53]

Proponowana architektura:
- Oficjalne appki rejestrują token APNs bez ujawniania go nieuprawnionym instancjom; backend dostaje ograniczony identyfikator/zgodę kierowania do urządzenia.
- Relay posiada klucz APNs, rejestruje/revokuje instancje, limituje nadużycia i oddziela production od sandbox.
- Powiadomienie domyślnie nie zawiera tytułu zadania; można przesłać szyfrogram lub opaque wake-up hint, z jawnym modelem prywatności.
- Klient pobiera zmiany przez autoryzowany API sync. Dostarczenie push nie jest potwierdzeniem synchronizacji.
- Self-host bez relaya: aplikacja działa offline i synchronizuje się po otwarciu; lokalnie zaplanowane przypomnienia mogą działać z zapisanych danych. Zdalne zmiany nie gwarantują natychmiastowego przeliczenia tych przypomnień.
- Zaawansowany wariant: własny build + własne APNs credentials + własny relay. Nie obiecywać, że użytkownik podmieni sam URL relaya i przejmie możliwość push do oficjalnego bundle ID.

Apple opisuje background pushes jako niskopriorytetowe i niedające gwarancji dostarczenia; archiwalna oficjalna dokumentacja mówi o maksymalnie 30 sekundach wykonania po obudzeniu. Nie traktować tego jako harmonogramu SLA. [S48]

Odczyt aktualnej strony Pushing background updates zwrócił tylko tytuł, a pomocniczy ekstraktor zaczął dopowiadać treść z pamięci. Odrzuciłem te dopowiedzenia jako niezweryfikowane; nie opieram raportu na rzekomym sztywnym limicie „2–3 pushe na godzinę”. Obecne detale force-quit, throttling i odpowiednich nagłówków trzeba jeszcze odczytać z aktualnej pełnej dokumentacji.

## Findings — 4. Jak robią to projekty OSS

| Projekt | Potwierdzony wzorzec | Granica potwierdzenia |
|---|---|---|
| Home Assistant | Oficjalna infrastruktura push używa FCM także dla iOS; API integracji opisuje push_url/push_token oraz lokalny WebSocket push | Local push nie jest ogólnym obejściem zawieszania iOS dla dowolnej aplikacji. Dokumentacja prywatności podaje 500 powiadomień/dzień/urządzenie, reset o północy UTC |
| Bitwarden | Self-host rejestruje urządzenie i wysyła przez relay Bitwarden do infrastruktury powiadomień; oficjalna architektura opisuje /push/register i push.bitwarden.com | Własny URL nie daje kluczy oficjalnej aplikacji. Brak push oznacza konieczność manual/foreground sync, nie utratę dostępu do vaulta |
| Mattermost | MPNS pomiędzy serwerem a APNs/FCM; hosted HPNS, testowy TPNS lub własny proxy | Własny proxy wymaga własnego skompilowanego mobile app z pasującymi kluczami. TPNS nie jest produkcyjnym SLA |
| Ente | Potwierdzono dokumentację SMTP i self-hostingu | Mechanizm oficjalnego APNs/FCM relaya dla self-hosterów UNVERIFIED. Dyskusja o push-based 2FA nie dowodzi jego istnienia ani braku |
| Immich | Oficjalna dokumentacja opisuje powiadomienia email przez SMTP; znaleziono dyskusje z prośbami o mobile push | Aktualna, kompletna implementacja relaya APNs UNVERIFIED. Nie przedstawiać Immich jako potwierdzonego wzorca gotowego push relaya |

Źródła: [S50–S55].

Wniosek: Home Assistant, Bitwarden i Mattermost pokazują koszt operacyjny wspólnego oficjalnego klienta mobilnego dla self-hosterów. Relay to produktowa odpowiedzialność: abuse prevention, privacy, rotacja kluczy, monitoring, unieważnianie device tokenów i warunki bezpłatnego/hosted użycia. Nie jest detalem, który można odłożyć na ostatni dzień release’u.

## Findings — 5. Build i dystrybucja

Xcode Cloud: Apple potwierdza 25 compute hours miesięcznie w Apple Developer Program; niewykorzystane godziny nie przechodzą na kolejny miesiąc. To gotowy signing/TestFlight CI, ale integracja pnpm/esbuild/Rust/Kotlin wymaga osobnego przygotowania środowiska i cache. Nie zakładam, że 25 h pokryje intensywne buildy agenta. Nie uruchomiono płatnych usług ani buildów. [S56]

fastlane na M1: sensowny kandydat do automatyzacji lokalnego xcodebuild, signing, TestFlight i dystrybucji; nie zastępuje Xcode ani wymagań Apple. Wyszukiwanie aktualnej oficjalnej konfiguracji fastlane zostało przerwane przez 429, więc kompatybilność bieżących Ruby/Xcode, konkretne akcje i zalecana konfiguracja są UNVERIFIED. Nie należy wpisywać niepotwierdzonych wersji do PRD.

Rekomendowany podział: lokalny M1 do developmentu i krótkiego feedback loop; Xcode Cloud do odtwarzalnego builda Apple/TestFlight, o ile mieszczą się koszty i możliwości bootstrapu; fastlane/local runner jako kontrolowana alternatywa. Serializować ciężkie buildy/test suites. Dostępne RAM/dysk i czasy kompilacji M1 nie zostały zmierzone.

TestFlight: buildy są aktywne 90 dni, do 10 000 external testers na aplikację. Beta review i public App Review są osobnymi etapami; poprawny upload nie dowodzi akceptacji. [S57]

macOS direct: Developer ID signing, Hardened Runtime z odpowiednimi entitlements, notarytool, sprawdzenie wyniku notaryzacji i stapling ticketu. Apple podkreśla, że notarization to nie App Review. Testować dystrybucję na czystym urządzeniu/profilu, nie wyłącznie build z lokalnego Xcode. [S58]

Sparkle: dla bezpośredniej dystrybucji macOS, appcast HTTPS i podpisy EdDSA/ed25519 aktualizacji; dystrybucja sandboxed ma dodatkowe wymagania podpisania helperów/XPC. Klucz aktualizacji przechowywać poza repo. [S59]

Mac App Store: wytyczne 2.4.5 wymagają odpowiedniego sandboxingu i używania sklepu do aktualizacji; nie dołączać działającego alternatywnego updatera Sparkle do wersji sklepowej. Utrzymywać osobne konfiguracje capabilities/update channel, a nie dwa ręcznie rozjeżdżające się projekty. [S47]

Rekomendacja rollout: iOS przez TestFlight→App Store; macOS początkowo podpisana/notaryzowana dystrybucja direct, potem Mac App Store jeśli warto dla discovery/zaufania. Mac direct nie zwalnia z analizy uprawnień widgetów/App Groups/push i zgodności dystrybucji. Konkretna konfiguracja capabilities na obu kanałach wymaga prototypu. App Store purchase rules dla płatnego hosted planu to osobna bramka, nie rozstrzygnięto jej w tej jednostce.

## Findings — 5. Deep links i domeny self-hosterów

Universal Links: serwer publikuje apple-app-site-association bez rozszerzenia .json, typowo pod /.well-known/apple-app-site-association, przez HTTPS bez redirectu; aplikacja ma Associated Domains z applinks. Apple opisuje pobieranie AASA przez swój CDN od iOS 14/macOS Big Sur. VPN-only host może być niedostępny dla CDN. [S60, S61]

Zasada architektoniczna: nie obiecywać, że wpisanie dowolnego https://tasks.customer.tld w ustawieniach dopisze tę domenę do podpisanych entitlements. Wildcard obejmuje kontrolowaną przestrzeń domenową, nie dowolne domeny klientów. Szczegółową aktualną semantykę wyjątków/managed domains trzeba jeszcze zweryfikować; bieżąca strona Supporting associated domains zwróciła tylko tytuł.

Projekt Taskoid:
- Własny scheme, np. taskoid://task/<id>, z bezpiecznym wskazaniem znanej instancji — propozycja produktu, nie obecny standard.
- Opcjonalne HTTPS linki pod domeną operatora Taskoid jako Universal Links. Domena i format do ustalenia, nie twierdzę, że adres już istnieje.
- Publiczny link self-hostera zawsze ma działający web fallback; można pokazać „Otwórz w aplikacji” przez custom scheme.
- Klient przed dodaniem nieznanej instancji pokazuje origin i wymaga świadomego potwierdzenia. Nie przekazuje obecnego tokena do hosta z deep linka.
- Link nigdy nie zawiera długowiecznego API tokena. Login callback ma state/nonce i ochronę przed podmianą instancji.
- Dedykowany build self-hostera może zawierać jego własne entitlements i domeny.

Ta decyzja jest niezależna od SwiftUI/Tauri/Expo: ograniczenie dotyczy podpisanej aplikacji i platformowego mechanizmu, nie frameworka UI.

## Recommendation for Taskoid — decyzja główna i fallback

### Wybór główny

Server/web: TypeScript, czysta domena, use cases, ports, kontrakt OpenAPI, typed TS client, cienkie HTTP/DB/S3 adapters. Natywne Apple: SwiftUI, małe adaptery AppKit/UIKit, SwiftPM, wygenerowany klient OpenAPI, GRDB, natywny synchronizer/outbox, WidgetKit/App Intents/notifications/deep links. Web: TS core, IndexedDB na v1, reaktywne projekcje UI. [S1, S2, S42]

Co dokładnie jest wspólne: autorytatywna implementacja reguł domeny między serwerem i webem; kontrakt, JSON fixtures, golden tests, identyfikatory i semantyka komend między wszystkimi klientami. Co nie jest wspólne: wykonanie TS w Swift, UI, lokalny DB driver, lifecycle, integracje systemowe oraz mała logika optimistic projection w Swift.

To moja rekomendacja koszt/ryzyko dla solo deva: mniej niestandardowej infrastruktury runtime, pełne natywne UX i jedna autorytatywna implementacja reguł po stronie serwera. Nie spełnia literalnego „ten sam kod wykonuje się na każdym kliencie”. PRD musi przyjąć tę definicję albo wybrać poniższy fallback; nie wolno przejść nad różnicą milcząco.

### Jedyny fallback architektoniczny

Zachować SwiftUI, OpenAPI i GRDB, ale wydzielić mały pure-TS domain-kernel osadzony w JSC. Swift wywołuje go przy walidacji/optimistic projection, web/server importują ten sam pakiet. Native adapters, transport, DB i UI pozostają Swift. To wariant na bezwzględne wymaganie wspólnej wykonywalnej domeny, nie sposób współdzielenia całego use-case graph i wszystkich adapterów. [S3, S4]

Bramka przed wdrożeniem fallbacku: 1–2 agent-tygodnie prototypu z generacją bundle, crash/error mapping, JSC golden tests, scenariuszem cold start, dużym boardem, datami/strefami i działaniem rozszerzeń. Nie zmierzono go w tej jednostce. Jeżeli próba się nie powiedzie, wrócić do głównego wyboru i formalnie zawęzić znaczenie „one core”, zamiast po cichu przepisywać aplikację w trzecim języku.

### Sync v1

Własny niewielki protokół: idempotentne komendy HTTP, trwały outbox na kliencie i serwerze, snapshot+cursor, jawne konflikty, tombstones, SSE jako sygnał i polling jako fallback. Jeden kontener Node plus BYO Postgres/S3, bez obowiązkowego CDC ani relaya do działania podstawowej aplikacji. Hosted relay potrzebny tylko dla push oficjalnego app bundle. APNs jest optymalizacją dostarczenia informacji, nie źródłem prawdy.

### Sync v2

PowerSync jako pierwszy kandydat do ograniczenia własnego kodu read replication; zachować ten sam command API oraz autoryzację. Sprawdzić Swift SDK i GRDB integration przed migracją. Istniejący outbox nie może równocześnie wysyłać tych samych zmian drugą kolejką silnika. CRDT ewentualnie tylko dla opisów. [S18–S20]

Odrzucone na v1: Tauri/Capacitor — koszt jakości natywnej i rozszerzeń; Expo all-platform — potwierdzona luka macOS; Electric/Zero — brak zweryfikowanego gotowego Swift path i dodatkowe infra; Triplit/Jazz/Instant/Convex/LiveStore — zmiana modelu backendu, dojrzałość/licencje lub niedopasowanie do PG; Kotlin/Rust/Swift server rewrite — naruszenie fundamentu TS.

## Recommendation for Taskoid — proponowany układ monorepo

Poniższy layout jest projektem, nie istniejącymi plikami. Taskoid nie ma w tym zadaniu wskazanego checkoutu, więc nie przypisuję mu fikcyjnej ścieżki absolutnej.

taskoid/
  apps/
    api/                     Node composition root i HTTP adapter
    worker/                  scheduler, server outbox delivery, reminders
    web/                     web UI i browser composition root
    apple/                   Xcode workspace/project; targets iOS, macOS, widgets
    push-relay/              opcjonalny operator service; bez kluczy w repo
  packages/
    domain/                  pure TS entities, invariants, value objects
    application/             use cases i ports, bez frameworków
    api-contract/            jedyny wire contract + OpenAPI emit
    client-ts/               typed HTTP client
    sync-contract/           envelopes, cursors, errors, protocol versions
    sync-client/             TS outbox/reconciliation; adapter storage jako port
    storage-postgres/        DB adapter i migracje serwera
    storage-s3/              attachments adapter
    storage-web/             IndexedDB; później ewentualnie SQLite WASM
    domain-kernel/           tylko gdy wybrany fallback JSC
    test-fixtures/           współdzielone JSON fixtures i scenariusze konfliktów
  apple-packages/
    TaskoidAPI/                wygenerowane OpenAPI DTO/client + URLSession transport
    TaskoidStore/              GRDB schema, migrations, local projections
    TaskoidSync/               durable queue, pull/push, reconnect, auth binding
    TaskoidFeatures/           wspólne modele prezentacji SwiftUI
    TaskoidSystem/             App Intents, notifications, links, app-group adapter
    TaskoidJSKernel/           tylko fallback; host JSC i wersjonowany bundle
  tests/
    contract/                TS↔Swift wire/golden tests
    sync-scenarios/          chaos, clocks, offline, revoke, snapshot, duplicates
    migration/              stare lokalne DB i stare wersje klienta
  deployment/
    self-host/              kontenery, migracje, backup/restore, health checks
    hosted/                 oddzielne composition/deployment adapters

Nie generować kontraktu równolegle z kilku konkurujących schematów TS/SQL/Swift. Wybór konkretnego emitera OpenAPI to osobna zamknięta decyzja techniczna. Sprawdzać wygenerowany Swift w CI.

„Shared Swift” między macOS i iOS jest pełnoprawnym drugim poziomem reuse: storage, sync, API i część widoków można współdzielić między Apple bez udawania, że cały produkt ma jeden język. Rozszerzenia mają osobne targets i capabilities.

Code comments — hard gate: default zero. Never comment what code does; only a non-obvious WHY, justified eslint-disable/TODO. To zalecenie należy przenieść do przyszłych promptów implementacyjnych; ta jednostka nie zmieniała kodu.

## Recommendation for Taskoid — lista ryzyk i testy odcinające

1. Semantyka „one core”: największe ryzyko kontraktu produktowego. Ustalić, czy chodzi o jeden autorytet domeny, czy tę samą wykonywalną bibliotekę offline na wszystkich platformach.
2. Własny sync: koszt nie siedzi w SSE, lecz w snapshot/cursor, commit order, resetach, idempotency, tombstones, schema evolution i revocation. Bramka: testy losowego rozłączania i restartów z porównaniem końcowego stanu urządzeń.
3. Bezpieczeństwo agentów: scope tokenów wymuszany w use cases i query layer; batch, SSE, attachment URLs oraz eksport muszą respektować scope. Nie dawać agentom DB credentials do obchodzenia API. Audyt source/device/token metadata bez przechowywania sekretów.
4. Wiele tenantów/instancji: lokalny cache i tokeny kluczować origin+account+workspace; zmiana serwera nie może wysłać dawnych pending mutations do nowej instancji.
5. Revoke offline: dane już pobrane nie znikają magicznie z odłączonego urządzenia. Po powrocie połączenia purge i unieważnienie kolejki zgodnie z polityką; konieczny jasny komunikat prywatności.
6. Push: oficjalny bundle uzależnia zdalne powiadomienia od dostępności relaya operatora i APNs. Bramka: self-host bez relaya musi nadal poprawnie działać po foreground sync.
7. Terminy/recurrence: DST, time-zone changes, all-day date vs instant, końce miesiąca, opóźnione complete i ponowienia agentów. Wspólne fixture’y mają większą wartość niż marketingowy procent code reuse.
8. Relacyjność vs CRDT: merge nie gwarantuje invariantów, np. przynależności do projektu czy pojedynczego następnego occurrence. Nie przyjmować dowolnego CRDT update jako autoryzowanej komendy.
9. BYO PG: wymagania CDC i direct connections ograniczają dostawców; sloty WAL mogą zwiększać storage podczas awarii sync service. Własny v1 bez CDC redukuje tę zależność. [S20, S24]
10. Swift/JS bridge: custom runtime surface, JSON precision, błędy iOS JS engine, retain cycles, cold start widgetów. Bramka dotyczy wyłącznie fallbacku JSC; bez benchmarku nie uznawać go za tani.
11. Powierzchnia App Store: sandbox, background modes, alternatywne aktualizacje, checkout hosted planu, privacy disclosures i szyfrowanie. Konkretnego builda nie można zatwierdzić samą analizą technologii. [S47]
12. Biblioteki i governance: PowerSyncGRDB alpha; Expo gap; Jazz alpha; Replicache maintenance; Instant cloud shutdown; potencjalne obowiązki AGPL/FSL. Licencje pinowanych artefaktów trzeba sprawdzić przed wyborem, nie tylko marketingową stronę produktu. [S10, S19, S25, S26, S29, S31, S33]
13. Web storage: quota/eviction i wielokartowość; test uruchomienia po storage reset oraz odzyskiwania niewysłanych zmian.
14. Łańcuch dystrybucji: klucze APNs, Developer ID i Sparkle mają różne role; osobne procedury rotacji, brak kluczy w repo/logach i osobne kanały sklep/direct. [S49, S58, S59]

## Recommendation for Taskoid — estymaty w agent-tygodniach

To estymacja planistyczna, nie pomiar ani benchmark agenta. 1 agent-tydzień oznacza około 5 dni pracy jednej jednostki implementacyjnej z uruchamianiem testów i poprawkami; czas właściciela na ocenę UX, Apple review oraz oczekiwanie na zewnętrzne akceptacje jest dodatkowy. Nie zakładać liniowego przyspieszenia przez równoległe agentów.

Zakres: produkcyjny v1 solo-user/multi-device z projektami/zadaniami/etykietami, scoped agent API, offline, list/Kanban/table/calendar oraz prostą warstwą sprintów, bez enterprise SSO, zaawansowanych raportów i pełnej równoczesnej edycji rich-text.

| Obszar | Szacunek incremental | Co zawiera |
|---|---:|---|
| Wspólny backend TS + API contract + auth + Postgres/S3 | 5–8 | Modele, use cases, migracje, token scopes, attachments, podstawy hosted/self-host |
| Protokół sync + durable outbox + testy konfliktów | 4–7 | Server changelog, cursors/snapshots, idempotency, TS client, migration/chaos cases |
| Web | 5–8 | Widoki, lokalny store, keyboard UX, optimistic state, offline shell |
| Wspólne pakiety Apple | 3–5 | Generated API, GRDB, Swift synchronizer, fixtures, współdzielona część presentation |
| iOS incremental | 4–7 | Native UI, background/notifications, widget, Shortcuts/deep links, testy urządzeń |
| macOS incremental | 4–7 | Desktop UI, multiwindow/menu/keyboard/drag-drop, direct distribution, aktualizacje |
| Cross-platform hardening i release | 3–5 | Restore/migration, security checks, accessibility, packaging, release rehearsal |
| Push relay + lifecycle urządzeń | 1–2 | Registration, auth/rate limit, APNs, observability; bez rozbudowanego E2EE payload UX |

Suma wysiłku: 29–49 agent-tygodni dla dość szerokiego v1. Doliczyć około 20–30% rezerwy przy braku wcześniejszego doświadczenia z Apple/sync; to nie zmienia estymacji w gwarancję daty.

Wariant JSC: prototyp 1–2 i produkcyjne bridge/build/golden testy kolejne 1–3 agent-tygodnie, łącznie około +2–5; potencjalna oszczędność późniejszego utrzymania reguł nie została zmierzona. Nie naliczać osobno pełnego kernel rewrite, jeśli pure-TS domain faktycznie jest czysty.

Alternatywy orientacyjnie: Tauri może oszczędzić część 8–14 tygodni osobnych UI Apple, ale oddaje 3–6 na native integration/polish i nadal nie dostarcza tych samych wrażeń; nie jest równoważną estymacją identycznego produktu. Expo iOS może zmniejszyć koszt iOS do około 3–5 przy kompetencji zespołu, lecz macOS pozostaje osobnym problemem. KMP/Rust rewrite: dodatkowe 4–8+ tygodni i trzeci toolchain; Swift server: 4–7+ tygodni przebudowy fundamentu, bez rozwiązania webu. Te warianty mają większą niepewność niż tabela główna.

Najlepsze cięcie zakresu: web+API+list/Kanban i jeden Apple client, potem drugi Apple target, table/calendar i pełny Scrum. Nie obniżać kosztu v1 przez pominięcie trwałości outboxa i migracji.

## Open questions / UNVERIFIED items

- Decyzja właściciela: czy „one shared core” oznacza wspólny wykonywalny kod offline, czy jeden autorytatywny TS domain i generowane kontrakty? Wybór główny wymaga drugiej interpretacji; fallback JSC realizuje pierwszą dla ograniczonego kernela.
- Aktualne wsparcie Xcode/SDK na konkretnym M1, RAM/dysk, czas buildów i zużycie zasobów: nie mierzono, ponieważ zadanie było read-only research.
- Aktualna oficjalna konfiguracja fastlane: wyszukiwanie zakończyło się 429. Trzeba wznowić to sprawdzenie, nie instalować narzędzi w ramach researchu.
- Aktualna pełna treść Apple Pushing background updates i Supporting associated domains: WebFetch zwrócił tylko tytuły. Nie wykorzystano dopowiedzianych przez ekstraktor informacji z pamięci. Brakuje dokładnej weryfikacji obecnych edge cases background/force-quit i managed associated domains.
- Konkretne produkcyjne appki wykorzystujące dokładnie swift-openapi-generator, TS/esbuild/JSC, Tauri mobile, Capacitor i RN-macOS: nie zweryfikowano. Nie uzupełniać nazw z pamięci.
- Tauri: obecna macierz pluginów mobile, narzędzia do Widget Extension/App Intents i sposób zachowania custom targetów po regeneracji projektu — wymagają aktualnego sprawdzenia/prototypu.
- Expo: trzeba ponownie ocenić, gdy RN-macOS osiągnie wymagany przez aktualne Expo poziom. Dokumentowane minimum z SDK 58 nie jest prognozą daty rozwiązania.
- Swift SDK readiness i minimum deployment targets PowerSync, Automerge, YSwift, Loro, community Instant: źródła pokazały ważne ostrzeżenia, ale nie wykonano instalacji ani testów zgodności wersji.
- Electric/Zero/Replicache/Triplit/LiveStore/Jazz: nie potwierdzono oficjalnych dojrzałych klientów Swift. To oznaczenie luki w tej weryfikacji, nie kategoryczny dowód ich nieistnienia.
- PowerSync: dokładny model uploads/acknowledgements przy v2, retencja offline, schema migrations i zgodność GRDB wymagają dedykowanego spike’u. Nie można zakładać bezkosztowej zamiany własnego sync-client.
- License audit konkretnych tagów: Electric/TanStack DB oraz Replicache — zweryfikować pliki LICENSE wybranych artefaktów; Triplit — osobno client/server; Convex — warunki konkretnej FSL wersji i granicę dozwolonego hosted produktu. Nie wydano opinii prawnej.
- Ente i Immich: nie potwierdzono bieżącej infrastruktury APNs dla self-hosterów. Udokumentowano SMTP i odpowiednie dyskusje; nie stwierdzono globalnie braku funkcji.
- App Store paid-hosted-plan purchasing, account deletion/privacy disclosures oraz uprawnienia widgetów/push/App Groups w direct macOS vs MAS: osobna bramka przed release’em.
- Jaki okres offline wspieramy, jaka retencja changelogu, ilu członków i urządzeń, ile zadań na workspace, maksymalny opis i plik? Bez tego nie należy projektować arbitralnych limitów kursora ani CRDT.
- Czy oficjalny push relay będzie bezpłatny dla self-hosterów i jakie będą zasady prywatności/limity? Nie podejmowałem zobowiązań produktowych ani płatniczych.
- Raport nie został zapisany do /Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/05-shared-core-and-sync.md z powodu nadrzędnego zakazu plików raportowych. Wszystkie materiały są w tym structured output. Nie deklaruję spełnienia warunku istnienia pliku.

## Sources

Wszystkie poniższe źródła odczytano 2026-11-09 przez WebFetch lub WebSearch. Jeśli ustalenie pochodziło tylko z indeksowanego fragmentu oficjalnej strony/repo, nie przedstawiam go jako audytu pełnego pliku LICENSE ani przeprowadzonego testu. Szacunki i proponowana architektura są analizą autora raportu.

[S1] [Swift OpenAPI Generator 1.0](https://www.swift.org/blog/swift-openapi-generator-1.0/) — dostęp 2026-11-09.
[S2] [apple/swift-openapi-generator](https://github.com/apple/swift-openapi-generator) — dostęp 2026-11-09.
[S3] [Apple JSContext](https://developer.apple.com/documentation/javascriptcore/jscontext) — dostęp 2026-11-09, dokumentacja odnaleziona przez WebSearch.
[S4] [esbuild API](https://esbuild.github.io/api/) — dostęp 2026-11-09.
[S5] [Tauri 2.0 stable announcement](https://v2.tauri.app/blog/tauri-20/) — dostęp 2026-11-09; sam komunikat datowany 2024-10-02.
[S6] [Tauri plugin development](https://v2.tauri.app/develop/plugins/) — dostęp 2026-11-09.
[S7] [Tauri App Store distribution](https://v2.tauri.app/distribute/app-store/) — dostęp 2026-11-09.
[S8] [Capacitor custom native iOS code](https://capacitorjs.com/docs/ios/custom-code) — dostęp 2026-11-09.
[S9] [Capacitor iOS documentation](https://capacitorjs.com/docs/ios) — dostęp 2026-11-09.
[S10] [Expo SDK 58](https://expo.dev/changelog/sdk-58) — dostęp 2026-11-09.
[S11] [Expo Widgets](https://docs.expo.dev/versions/latest/sdk/widgets/) — dostęp 2026-11-09.
[S12] [Microsoft react-native-macos](https://github.com/microsoft/react-native-macos/) — dostęp 2026-11-09.
[S13] [Kotlin Multiplatform for iOS](https://kotlinlang.org/docs/multiplatform/kmp-for-ios.html) — dostęp 2026-11-09.
[S14] [Compose Multiplatform 1.8.0: iOS stable](https://blog.jetbrains.com/kotlin/2025/05/compose-multiplatform-1-8-0-released-compose-multiplatform-for-ios-is-stable-and-production-ready/) — dostęp 2026-11-09.
[S15] [UniFFI user guide](https://mozilla.github.io/uniffi-rs/) — dostęp 2026-11-09.
[S16] [Mozilla: Rust-JS bindings with UniFFI](https://hacks.mozilla.org/2023/08/autogenerating-rust-js-bindings-with-uniffi/) — dostęp 2026-11-09.
[S17] [Swift cloud services](https://www.swift.org/get-started/cloud-services/) — dostęp 2026-11-09; uzupełniająco [Swift server documentation](https://www.swift.org/documentation/server/) — dostęp 2026-11-09.
[S18] [PowerSync open-source packages](https://powersync.com/open-source) — dostęp 2026-11-09.
[S19] [powersync-swift](https://github.com/powersync-ja/powersync-swift) — dostęp 2026-11-09.
[S20] [PowerSync self-hosted instance configuration](https://docs.powersync.com/configuration/powersync-service/self-hosted-instances) — dostęp 2026-11-09.
[S21] [Electric Sync introduction](https://electric.ax/docs/intro) — dostęp 2026-11-09, po przekierowaniu z electric-sql.com.
[S22] [Electric / TanStack DB](https://electric-sql.com/primitives/tanstack-db) — dostęp 2026-11-09; bieżącą licencję serwisu identyfikowała również stopka strony Electric w wynikach wyszukiwania, nie audyt pinowanego tagu.
[S23] [Zero open-source licensing](https://zero.rocicorp.dev/docs/open-source) — dostęp 2026-11-09.
[S24] [Zero self-hosting](https://zero.rocicorp.dev/docs/self-host) — dostęp 2026-11-09.
[S25] [Replicache](https://replicache.dev/) — dostęp 2026-11-09.
[S26] [Triplit repository](https://github.com/aspen-cloud/triplit) — dostęp 2026-11-09.
[S27] [LiveStore repository](https://github.com/livestorejs/livestore) — dostęp 2026-11-09.
[S28] [LiveStore ElectricSQL provider](https://docs.livestore.dev/reference/syncing/sync-provider/electricsql) — dostęp 2026-11-09.
[S29] [Jazz 2 current website](https://jazz.tools/) — dostęp 2026-11-09.
[S30] [Instant repository](https://github.com/instantdb/instant) — dostęp 2026-11-09.
[S31] [Instant team joins OpenAI / cloud sunset](https://www.instantdb.com/essays/instant_team_joins_openai) — dostęp 2026-11-09.
[S32] [Community Instant Swift SDK](https://github.com/tornikegomareli/instant-swift-sdk) — dostęp 2026-11-09.
[S33] [Convex self-hosting announcement](https://news.convex.dev/self-hosting/) — dostęp 2026-11-09; datowany komunikat nie zastępuje audytu aktualnego LICENSE.
[S34] [Convex Swift client](https://docs.convex.dev/client/swift) — dostęp 2026-11-09.
[S35] [cr-sqlite](https://github.com/vlcn-io/cr-sqlite) — dostęp 2026-11-09.
[S36] [Automerge Swift](https://github.com/automerge/automerge-swift) — dostęp 2026-11-09; [Automerge Repo Swift](https://github.com/automerge/automerge-repo-swift) — dostęp 2026-11-09.
[S37] [Automerge network sync](https://automerge.org/docs/tutorial/network-sync/) — dostęp 2026-11-09.
[S38] [YSwift](https://github.com/y-crdt/yswift) — dostęp 2026-11-09.
[S39] [Yjs](https://github.com/yjs/yjs) — dostęp 2026-11-09.
[S40] [Loro Swift](https://github.com/loro-dev/loro-swift) — dostęp 2026-11-09.
[S41] [Loro Protocol](https://loro.dev/blog/loro-protocol) — dostęp 2026-11-09.
[S42] [GRDB.swift](https://github.com/groue/GRDB.swift) — dostęp 2026-11-09.
[S43] [Apple: What’s new in SwiftData](https://developer.apple.com/videos/play/wwdc2024/10137/) — dostęp 2026-11-09; [Create a custom data store](https://developer.apple.com/videos/play/wwdc2024/10138/) — dostęp 2026-11-09.
[S44] [SQLite WASM persistent storage](https://sqlite.org/wasm/doc/trunk/persistence.md) — dostęp 2026-11-09.
[S45] [Vercel WebSocket support](https://vercel.com/kb/guide/do-vercel-serverless-functions-support-websocket-connections) — dostęp 2026-11-09.
[S46] [Vercel Functions limits](https://vercel.com/docs/functions/limitations) — dostęp 2026-11-09.
[S47] [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) — dostęp 2026-11-09, odczytane sekcje 2.4.5, 2.5.2, 4.2.
[S48] [Apple remote notification payload guide](https://developer.apple.com/library/archive/documentation/NetworkingInternet/Conceptual/RemoteNotificationsPG/CreatingtheNotificationPayload.html) — dostęp 2026-11-09; źródło archiwalne, jawnie tak traktowane.
[S49] [Apple communicating with APNs](https://developer.apple.com/library/archive/documentation/NetworkingInternet/Conceptual/RemoteNotificationsPG/CommunicatingwithAPNs.html) — dostęp 2026-11-09; źródło archiwalne. Uzupełniająco [Meet Push Notifications Console](https://developer.apple.com/videos/play/wwdc2023/10025/) — dostęp 2026-11-09.
[S50] [Home Assistant notification privacy/rate limits](https://companion.home-assistant.io/docs/notifications/notification-details/) — dostęp 2026-11-09.
[S51] [Home Assistant native integration notifications](https://developers.home-assistant.io/docs/api/native-app-integration/notifications/) — dostęp 2026-11-09.
[S52] [Bitwarden mobile push architecture](https://contributing.bitwarden.com/architecture/deep-dives/push-notifications/mobile/) — dostęp 2026-11-09.
[S53] [Mattermost mobile FAQ](https://docs.mattermost.com/deployment-guide/mobile/mobile-faq) — dostęp 2026-11-09.
[S54] [Ente self-host SMTP discussion](https://github.com/ente-io/ente/discussions/4486) — dostęp 2026-11-09; [Ente push-based 2FA discussion](https://github.com/ente-io/ente/discussions/1578) — dostęp 2026-11-09, nie dowód zaimplementowanego relaya.
[S55] [Immich email notifications](https://docs.immich.app/administration/email-notification/) — dostęp 2026-11-09; [mobile push feature discussion](https://github.com/immich-app/immich/discussions/26191) — dostęp 2026-11-09.
[S56] [Apple Xcode Cloud](https://developer.apple.com/xcode-cloud/) — dostęp 2026-11-09.
[S57] [Apple Get started with TestFlight](https://developer.apple.com/videos/play/tech-talks/110343/) — dostęp 2026-11-09.
[S58] [Apple notarizing macOS software](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution.md) — dostęp 2026-11-09.
[S59] [Sparkle documentation](https://sparkle-project.org/documentation/) — dostęp 2026-11-09; [sandboxing](https://sparkle-project.org/documentation/sandboxing/) — dostęp 2026-11-09.
[S60] [Apple Universal Links WWDC20](https://developer.apple.com/videos/play/wwdc2020/10098/) — dostęp 2026-11-09.
[S61] [Apple Universal Links programming guide](https://developer.apple.com/library/archive/documentation/General/Conceptual/AppSearch/UniversalLinks.html) — dostęp 2026-11-09; źródło archiwalne, użyte z nowszą sesją WWDC.

Nieudane odczyty: aktualne [background updates](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) i [associated domains](https://developer.apple.com/documentation/xcode/supporting-associated-domains) — 2026-11-09 zwróciły tylko tytuł, nie są dowodem szczegółowych aktualnych reguł. Ostatnie zapytania WebSearch o fastlane oraz Tauri showcase — 2026-11-09 zwróciły HTTP 429; research zatrzymany zgodnie ze STOP RULE.

## Detailed material / open questions / UNVERIFIED (as returned by the unit)

Czy właściciel zaakceptuje „jeden autorytatywny TS core + wspólne kontrakty” zamiast identycznego wykonywalnego kernela na Swift? Jeśli nie, potrzebny jest ograniczony wariant JavaScriptCore i jego prototyp.

Orkiestrator musi zdecydować o zapisaniu przekazanego materiału do /Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/05-shared-core-and-sync.md; worker nie utworzył pliku ze względu na nadrzędny zakaz raportów .md.

Po odblokowaniu WebSearch uzupełnić fastlane, bieżące Apple background/associated-domains, showcase platform oraz Ente/Immich push; nie ponawiać całego researchu od początku.

Zweryfikować licencje dokładnie wybranych tagów, readiness Swift SDK i PowerSyncGRDB oraz wymagania managed Postgres przed wyborem silnika v2.

Ustalić retencję offline/changelogu, maksymalny workspace i zakres widoków v1, politykę konfliktów opisów oraz warunki oficjalnego push relaya dla self-hosterów.

Estymaty wynoszą około 29–49 agent-tygodni dla szerokiego produkcyjnego v1, przed rezerwą 20–30%; nie są zmierzonymi czasami ani obietnicą terminu.

## Unit note

BLOKER: WebSearch zwrócił dokładnie „API Error: Request rejected (429) · This request would exceed your account's rate limit. Please try again later.” Zgodnie z regułą STOP zakończyłem wyszukiwanie. Obejście: wznowić wyłącznie brakujące sprawdzenia po odblokowaniu WebSearch; nie ma podstaw, by utożsamiać ten błąd z limitem modelu GPT. Drugi blok dotyczy artefaktu: nadrzędna instrukcja tego workera zabrania zapisywania raportów .md, więc nie utworzyłem /Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/05-shared-core-and-sync.md. Materiał przekazuję w key_findings; orkiestrator może zapisać go zgodnie ze swoimi uprawnieniami. Nie potrzeba nowych sekretów ani zgody na operacje produkcyjne.
