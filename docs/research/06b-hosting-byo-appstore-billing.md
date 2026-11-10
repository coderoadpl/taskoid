# 06b — Hosting, BYO, App Store and billing (gap fill for 06)

Status: partial. Served model: gpt-6.1-sol. Date of access for all sources: 2026-11-09. The unit could not write this file itself; the orchestration (PRD reviser unit) saved its inline output verbatim below. Language of the unit's report: Polish.

## Key findings (as returned by the unit)

# Taskoid — uzupełnienie: hosting, BYO, App Store i rozliczenia

## Summary

Data dostępu wszystkich źródeł i stan badania: **2026-11-09**. Model: **gpt-6.1-sol**. Przeczytany materiał wejściowy: `/Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/06-open-core-business-and-byo.md`. Niniejszy dokument uzupełnia wyłącznie pięć wskazanych luk. Jest materiałem do PRD, nie opinią prawną, podatkową ani gwarancją dostawcy.

**Ograniczenie przekazania:** nie utworzyłem pliku `/Users/chomamateusz/repositories/claude-tmp/taskoid-prd/research/06b-hosting-byo-appstore-billing.md`, ponieważ nadrzędna instrukcja tej sesji zabrania zapisywania raportów `.md`. Pełny raport przekazuję poniżej, w kolejnych elementach `key_findings`, do zapisania przez orkiestratora. To ograniczenie formy wyjścia, nie potrzeba zgody właściciela.

1. **Zmiana rekomendacji infrastruktury:** dla wymogu jednego stale działającego procesu Node z SSE i zadaniami w tle lepiej pasuje **Fly Machines + Neon Frankfurt + R2 z jurysdykcją UE** niż Vercel jako domyślny wybór. Modelowy dolny rachunek wynosi około **$33.18/mies.**, przy dokładnie opisanych założeniach, bez HA aplikacji i bez kosztów zależnych od ruchu. Nie jest to oferta ani benchmark pojemności. [H2–H4,H9,H11]
2. Nie należy powtarzać starych twierdzeń „Vercel nie ma workers ani WebSockets”. Aktualne dokumenty opisują **Daemons public beta** oraz **natywne WebSockets public beta**. HTTP/SSE/WebSocket nadal podlegają jednak limitowi wywołania Functions: **800 s GA albo 1800 s beta na Pro**. To nie równoważnik jednego bezterminowego, publicznie routowanego kontenera Node. [H1,H12–H14]
3. Supabase Pro ma dzienne backupy przez siedem dni, ale **PITR kosztuje dodatkowo około $100/mies. za siedem dni retencji**. Backup SQL nie obejmuje obiektów Storage. Cennik „$25 za wszystko z PITR” byłby błędny. [H5,H15]
4. Railway obsługuje kontenery i WebSockets bez limitu czasu połączenia; **SSE podlega limitowi HTTP 15 minut**. Snapshoty wolumenów nie są dowodem dostępności WAL/PITR. [H6–H8]
5. Hetzner daje jawne lokalizacje DE/FI i S3, ale tania VM nie dostarcza automatycznie zarządzanego Postgresa z PITR. Ponadto odczytane CPX22/CPX32 były oznaczone jako niedostępne — nie wolno ich przedstawiać jako gotowej do zamówienia oferty. [H10,H16,H17]
6. **D1 nie jest zamiennikiem BYO Postgres**: limit pojedynczej bazy wynosi 10 GB; baza o rozmiarze około 10 GB nie miałaby zapasu. D1 ma 30 dni Time Travel na planie płatnym, ale Workers nie realizują dosłownie wymogu stale działającego kontenera Node. [H18–H21]
7. W BYO nie ma jednej konwencji `DATABASE_URL`: Vikunja używa prefiksowanych pól, Plane wspiera URL lub pola, Immich nazywa URL **`DB_URL`**, Gitea stosuje `GITEA__database__...`. [B1,B4,B9,B16]
8. Zweryfikowane SQLite: **Vikunja, Vaultwarden, Gitea**. Gitea ostrzega przed skalowaniem i słabo przetestowaną zmianą silnika później. Nie ma podstaw do kopiowania SQLite do Taskoid tylko dlatego, że oferują je te projekty. [B1–B3,B13–B18]
9. Ważny szczegół storage: **Plane wymaga S3-compatible**, a lokalny wariant realizuje MinIO. Nie jest to zwykły filesystem fallback. Vikunja i Gitea dokumentują prawdziwe local/S3. Vaultwarden ma w bieżącym szablonie S3 zależne od funkcji kompilacji. [B1,B4,B13,B16]
10. Apple nie publikuje prostego zakazu „open source/GPL”. DPLA wymaga przestrzegania licencji FOSS i zakazuje przenoszenia ich obowiązków na nie-FOSS części Apple Software. Historyczny konflikt FSF dotyczył dodatkowych ograniczeń dystrybucji. [A1–A4]
11. Precedensy są różne: **Nextcloud: GPLv3 + App Store exception; Element X: AGPLv3-or-later lub komercyjna licencja; Home Assistant iOS: Apache-2.0; Bitwarden: oficjalne sklepowe buildy komercyjne, GPLv3 nadal na GitHub**. Oficjalny post Bitwarden jest datowany **9 października 2026**, nie 2025 jak sugerował wynik wyszukiwania. [A5–A10]
12. **Apache-2.0 dla klientów Apple Taskoid** pozostaje najprostszą rekomendacją. Alternatywą jest GPL/AGPL z prawidłowo przyznanym wyjątkiem App Store albo dual licensing, ale nie dowolne włączenie obcego kodu copyleft. [A1–A10]
13. **Paddle obsługuje sprzedawców z Polski** według swojej reguły globalnej z listą wyłączeń; stawka **5% + $0.50**, poniżej $10 można negocjować. Wypłaty są miesięczne, próg minimalny **$100/€100/£100**, wysłanie do 15. dnia miesiąca. KYC konkretnej spółki pozostaje osobnym warunkiem. [P1–P3]
14. Polar wymienia Polskę na liście krajów payout, ale jego bieżący Starter to **5% + $0.50**, do tego **1.5% za karty spoza USA** oraz opłaty wypłat. Nie należy porównywać go z Paddle za pomocą historycznego 4% + $0.40. [P6–P7]
15. KSeF w 2026: **1 lutego** duzi podatnicy, **1 kwietnia** pozostali, przejściowe ułatwienie do końca 2026 dla faktur do **10 000 zł brutto miesięcznie**. **Faktury konsumenckie nadal nie są obowiązkowe w KSeF**. [P12–P13]
16. Amerykańskie linki zakupowe są dozwolone w Guidelines, ale spór Apple–Epic nadal trwa: oficjalny docket wskazuje argumentację ustną **11 stycznia 2027**. Nie należy projektować finansów na założeniu „USA na zawsze bez prowizji”. UE ma opisane przez Apple warunki od **1 października 2026**, a nie dawny model z 2025. [A1,I1–I3]
17. Todoist i Notion dokumentują zakup przez IAP. Linear opisuje mobilny produkt jako darmowego companion wymagającego istniejącego konta. **Bieżący tekst paywalli i CTA w konkretnych storefrontach nie został obejrzany w działających aplikacjach**; nie zastępuję tego domysłem z listingów. [I4–I8]

## Findings

### 1. Hosting płatnego planu — ceny, UE, backupy i połączenia

**Metoda wyceny.** Wszystkie liczby poniżej odczytano 2026-11-09 z odnośników H. Obliczenia są własne i jawnie oddzielone od cenników. Miesiąc = 730 godzin, chyba że dostawca pokazuje miesięczną cenę przykładową. To mały system bez HA aplikacji: jeden proces Node około 1 GB RAM, background loop w tym samym kontenerze, baza około 10 GB, obiekty 50 GB. Nie jest to pomiar wystarczalności zasobów. Brakuje danych o liczbie SSE, egress, CPU, tempie zmian WAL, liczbie operacji S3 i ruchu użytkowników, więc nie istnieje jedna prawdziwa stała cena całkowita.

**Wspólny storage porównawczy.** R2 Standard: $0.015/GB-mies., pierwsze 10 GB-mies. bez opłaty; 50 GB daje **$0.60/mies. za samą pojemność**. Class A: $4.50/mln ponad 1 mln darmowych, Class B: $0.36/mln ponad 10 mln; egress z R2 bez opłaty. Wymaga utworzenia bucketu z **jurysdykcją `eu`**, nie samego location hint `weur`/`eeur`. Endpoint jurysdykcyjny S3: `https://<ACCOUNT_ID>.eu.r2.cloudflarestorage.com`. To ograniczenie przechowywania, nie geoblokada użytkowników. [H9,H11; dostęp 2026-11-09]

| Wariant | Odczytane składniki i model miesięczny | Regiony UE | Backup/PITR | SSE/WebSocket i zadania w tle |
|---|---|---|---|---|
| **Vercel Pro + Neon** | Pro **$20/developer seat/mies.**, $20 kredytu usage. Daemon od **$0.0212/GB-h RAM + $0.128/active CPU-h**. Neon Launch **$0.106/CU-h**, storage **$0.35/GB-mies.**, history **$0.20/GB-mies.**. Model: Pro $20 + Neon 0.25 CU × 730 h = $19.35 + DB $3.50 + R2 $0.60 = **$43.45 + historia/usage**; przy założeniu 10 GB rozliczanej historii: **$45.45**. Nie dublować $20 kredytu. | Neon **Frankfurt**; London nie jest UE. Vercel wymaga jawnego wyboru regionu Functions/daemon; pełna residency logów/CDN/support **UNVERIFIED**. | Neon Launch do **7 dni** history, Scale do **30 dni**; retencja i wielkość rozliczanej historii zależne od użycia. Eksport poza dostawcę i restore test osobno. | Daemons są public beta i działają stale jako background workers. Publiczne HTTP nadal przez Functions: SSE i WS kończą się z maxDuration **800 s**, **1800 s beta**. Natywne WS public beta na wszystkich planach. **Nie spełnia dosłownie modelu jednego bezterminowego publicznego kontenera**. |
| **Vercel Pro + Supabase Postgres** | Pro Supabase **$25/mies.**, $10 compute credit na Micro, 8 GB DB w cenie, nadwyżka **$0.125/GB**; 10 GB = **$25.25**. Z Vercel i R2: **$45.85/mies.** z dziennymi backupami; z PITR 7 dni: około **$145.85/mies.**. Supabase zawiera również 100 GB Storage; ewentualne użycie zamiast R2 wymaga osobnego testu adaptera i jego warunków. | Jawnie wybierać Frankfurt, Ireland, Paris lub Stockholm. Ogólny region Europe obejmuje również London/Zurich, więc nie jest sam w sobie wyborem UE. | Pro: dzienne kopie 7 dni. PITR **$0.137/h ≈ $100/mies. za 7 dni**, 14 dni ≈ $200, 28 dni ≈ $400. PITR dostępny na wszystkich compute sizes; po włączeniu zastępuje daily backups. Obiekty Storage nie są w backupie DB. | Ograniczenia Vercel identyczne jak wyżej. Supabase nie zmienia limitu długości połączenia Functions. |
| **Fly Machines + Managed Postgres** | Odczytany przykład FRA: shared-cpu-1x/1 GB **$7.73/mies.** przy 30 dniach. MPG Basic **$38/mies. + $0.28/GB-mies.**; przy 10 GB: $40.80. Z R2: około **$49.13/mies.** plus ruch/operacje. Ceny Fly podane w jego przykładzie 30-dniowym, nie przeliczone arbitralnie z 730 h. | Machines: m.in. Frankfurt, Amsterdam, Paris, Stockholm. MPG: **Frankfurt i Amsterdam**. | Wszystkie MPG plany deklarują HA, failover, backups i pooling. Fly opisuje PITR w materiałach produktowych, lecz konkretna retencja i formalne miejsce kopii dla FRA/AMS **UNVERIFIED**. Nie przyjmować jako faktu 10 dni z bloga zewnętrznego. Snapshoty zwykłych wolumenów: odrębny produkt, domyślnie dziennie/5 dni; nie utożsamiać z MPG. | Model stale działających Machines pasuje do Node i background loop. Streaming/WS wymagają heartbeat, reconnect i prawidłowej konfiguracji proxy; dokładny aktualny globalny limit czasu połączenia Fly **UNVERIFIED** w pobranych stronach. Wyłączyć autostop dla wymaganego always-on procesu. |
| **Fly Machines + Neon** | Machine FRA $7.73 + Neon $19.35 compute + $3.50 storage + R2 $0.60 = **$31.18 + historia**. Przy modelowych 10 GB rozliczanej historii: **$33.18/mies.**. | Machine Frankfurt + Neon Frankfurt + R2 `eu`. | Neon Launch do 7 dni; osobno obiekty i eksport/restore. Brak HA pojedynczej Machine. | Naturalniejszy kontenerowy model niż Functions; reconnect nadal obowiązkowy przy deployu/awarii. |
| **Railway Pro** | Pro **$20/workspace/mies. z $20 usage credit**, RAM około **$10/GB-mies.**, CPU około **$20/vCPU-mies. rzeczywistego użycia**, wolumen **$0.15/GB-mies.**, egress $0.05/GB. Model app 1 GB + PG 1 GB + 10 GB wolumenu: `max($20, $20 RAM + $20 × c + $1.50 disk) + $0.60 R2`, gdzie c to średnie łączne vCPU. Dla c=0.1: **$24.10**, dla c=2: **$62.10**, przed backupami/egress. To scenariusze obciążenia, nie przewidywany rachunek. | **Amsterdam**, `europe-west4-drams3a`; wolumen razem z usługą. | Daily 6 dni, weekly 27 dni, monthly 89 dni; incremental/COW backup storage rozliczany jak wolumen. **PITR niepotwierdzony** w tej dokumentacji. Usunięcie/wipe wolumenu usuwa kopie; restore tylko w tym samym project/environment. Przy wymaganym PITR rozważyć Neon zamiast templated PG — koszt około $45.45 w modelu app mieszczącej się w kredycie Pro i 10 GB historii Neon. | WebSockets jawnie bez limitu duration/idle. HTTP/SSE: **15 min przy transmisji, 5 min bez danych**. Wymagany automatyczny reconnect i Last-Event-ID/resume. Background procesy kontenerowe pasują do architektury. |
| **Hetzner + Coolify/Dokku** | Odczytany CPX12: 1 vCPU/2 GB/40 GB **€11.99/mies.**; CPX22: 2 vCPU/4 GB/80 GB **€19.99**. Object Storage **€6.49/mies.** obejmuje 1 TB storage i 1 TB egress. VM+S3: **€18.48** dla 2 GB albo **€26.48** dla 4 GB, bez offsite strategii DB, administracji i dodatkowych kopii. Cena obejmuje IPv4, kwoty bez VAT. CPX22/32 były oznaczone jako niedostępne; dostępność konkretnej konfiguracji przed zakupem do ponownego sprawdzenia. | Falkenstein, Nuremberg, Helsinki; CPX22 w odczytanej tabeli NBG1/HEL1. Bucket również FSN1/NBG1/HEL1. | Cloud backups: siedem codziennych slotów; attached Volumes nie są objęte. Brak dowodu application consistency/PITR. Konieczne własne pg_dump + ciągła archiwizacja WAL, retencja, monitoring i odtworzenia. Stawka procentowa backupu **UNVERIFIED** — nie wyprowadzać jej z ceny „starting at €1.1980”. | Własny serwer/proxy daje kontrolę nad SSE/WS, ale wymaga konfiguracji buforowania, timeoutów i graceful shutdown. Dokku dokumentuje `wait-to-retire` domyślnie 60 s i obsługę długich HTTP przy deployu. Konkretne ustawienia Coolify i pełny koszt operacji **UNVERIFIED**. |
| **Workers + Hyperdrive + Neon** | Workers Paid **$5/mies.**, Hyperdrive pooling/cache w cenie; origin PG płatny osobno. Model $5 + Neon $19.35 + DB $3.50 + R2 $0.60 = **$28.45 + historia**; z modelowym $2 historii **$30.45**. Nie uwzględnia nadwyżek request/CPU/Durable Objects. | Neon Frankfurt i R2 EU są ustawialne. Globalne wykonanie Workers/Hyperdrive nie daje automatycznie twardej rezydencji przetwarzania w UE; potrzebna walidacja Regional Services/DPA. | PITR po stronie Neon; Hyperdrive nie jest bazą ani backupem. | Workers wspierają streaming i WS; brak naliczania wall duration standardowego requestu, ale CPU ma limit. **Brak stale działającego kontenera Node**; background trzeba przeprojektować na Queues/Cron/Durable Objects. |
| **Workers + D1** | Workers $5 + D1 `(10−5) GB × $0.75` = $3.75 + R2 $0.60 = **$9.35/mies.** przed nadwyżkami. To wyłącznie arytmetyczny model storage, **nie rekomendowana konfiguracja dla 10 GB danych**. | D1 `--jurisdiction=eu` to twarda lokalizacja danych; location hint nie jest gwarancją. | D1 Paid: Time Travel **30 dni**. **10 GB twardego limitu pojedynczej DB**, obejmującego tabele/indeksy; brak zapasu. | Streaming/WS dostępne, lecz runtime nie jest always-on Node i model DB nie odpowiada Postgres-only BYO. |

Źródła cen i parametrów tabeli: [H1–H21], dostęp 2026-11-09. **Koszty nie obejmują**: podatków, domeny, maila, telemetry, staging, drugiej repliki aplikacji, pracy operatora, nieznanego egress, wzrostu WAL/history ani osobnej kopii obiektów. S3 bucket nie jest backupem sam siebie.

**SIL-3 / separate commercial team.** To warunek projektowy: płatny plan dostawcy, osobny komercyjny workspace/org/team i billing, MFA, role najmniejszych uprawnień, production/staging separation, DPA, procedura incydentu i restore. Sam wybór regionu EU nie potwierdza rezydencji logów, telemetry, backupów, support access ani wszystkich podprocesorów. Pełna zgodność z lokalną doktryną SIL-3 nie była przedmiotem audytu tej jednostki.

### 2. Konwencje BYO w aplikacjach OSS

Wszystkie poniższe odczyty: **2026-11-09**. „Nie podano na stronie” oznacza ograniczenie wskazanego źródła, nie twierdzenie o całym projekcie. Wersja obrazu w Compose jest przykładem deploymentu, nie pełną macierzą wspieranych wersji.

#### 2.1. Baza danych, SQLite, storage

| Projekt | Dokładny kontrakt DB i Postgres | SQLite / decyzja | S3-compatible i local |
|---|---|---|---|
| **Vikunja** | `VIKUNJA_DATABASE_TYPE=postgres`; `VIKUNJA_DATABASE_USER`, `VIKUNJA_DATABASE_PASSWORD`, `VIKUNJA_DATABASE_HOST`, `VIKUNJA_DATABASE_DATABASE`, `VIKUNJA_DATABASE_SSLMODE`; także `..._SSLCERT`, `..._SSLKEY`, `..._SSLROOTCERT`, `..._SCHEMA`. Nie jest to kontrakt `DATABASE_URL`. Docs: PostgreSQL **9.5 jako najstarszy, który powinien działać**, ale tylko **18 testowany w CI**; rekomendowana wersja nadal utrzymywana. Nie rekomendować PG9.5 do nowego systemu. | `VIKUNJA_DATABASE_TYPE=sqlite` jest default, `VIKUNJA_DATABASE_PATH`, w oficjalnym Dockerze `/db/vikunja.db`. Uzasadnienie źródłowe: SQLite jest już w binary/image, nic nie trzeba instalować. Nie dopisuję nieudokumentowanego progu użytkowników. | `VIKUNJA_FILES_TYPE=local|s3`, local default; `VIKUNJA_FILES_BASEPATH`. S3: **`VIKUNJA_FILES_S3_ENDPOINT`, `..._BUCKET`, `..._REGION`, `..._ACCESSKEY`, `..._SECRETKEY`, `..._USEPATHSTYLE`, `..._DISABLESIGNING`**. Docs jawnie wymieniają MinIO/B2. [B1–B3] |
| **Plane CE** | `DATABASE_URL=postgresql://...` albo `PGHOST`, `PGDATABASE`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`, `PGDATA`. URL zastępuje pola. Strona external services podaje bundled **PG15.5**, nie pełny zakres wspieranych major. | Dokumentowana ścieżka wymaga Postgresa; SQLite i powód niewspierania **UNVERIFIED**. | `USE_MINIO=1` domyślnie, `0` dla external; **`AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_S3_ENDPOINT_URL`, `AWS_S3_BUCKET_NAME`**. Dla lokalnego MinIO: `MINIO_ROOT_USER`, `MINIO_ROOT_PASSWORD`, `BUCKET_NAME`. Docs: „currently supports only S3 compatible storages”. **MinIO z wolumenem to nie plain local-disk fallback aplikacji**. [B4–B6] |
| **Umami** | **`DATABASE_URL`**; opcjonalny **`DIRECT_DATABASE_URL`** dla bezpośredniego połączenia migracyjnego zamiast poolera; `DATABASE_TYPE=postgresql` dla builda Docker. Minimum **PostgreSQL12.14**; przykładowe Compose ma `postgres:15-alpine`. | Installation wymienia Postgres. SQLite i oficjalna motywacja wyboru backendu **UNVERIFIED**; nie kopiować starych porad o innych silnikach do obecnego v3. | W odczytanej referencji env nie ma kontraktu uploadów S3. Dla tego produktu analytics nie należy wymyślać nazw `S3_*`; storage załączników/local fallback jako funkcja aplikacji **UNVERIFIED / nieporównywalne**. [B7–B8,B20–B22] |
| **Plausible CE** | **`DATABASE_URL` + `CLICKHOUSE_DATABASE_URL`** — PostgreSQL nie jest całą bazą danych analityki. Odczytany Compose v3.2.1: `postgres:16-alpine`, `clickhouse/clickhouse-server:24.12-alpine`. To pinned examples, zakres wspieranych wersji **UNVERIFIED**. | SQLite nie jest udokumentowaną ścieżką w pobranym deploymentcie; motywacja i ewentualny inny tryb **UNVERIFIED**. | Compose używa `db-data`, `event-data`, `event-logs`, `plausible-data`. Brak zweryfikowanego kontraktu S3 uploadów aplikacji; nie utożsamiać ewentualnego zdalnego dysku ClickHouse z generalnym storage Taskoid. [B23–B25] |
| **Immich** | **`DB_URL`** albo `DB_HOSTNAME`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_DATABASE_NAME`, `DB_SSL_MODE`; URL ma pierwszeństwo. `DB_*_FILE` dla wskazanych sekretów; `DB_SKIP_MIGRATIONS=false`. PostgreSQL **>=14,<20**. VectorChord **>=0.3,<2.0**, pgvector **>=0.7,<0.9**; pgvecto.rs usunięte w v3.0. | Dokumentowana ścieżka to Postgres z rozszerzeniami. SQLite i oficjalne uzasadnienie jego braku **UNVERIFIED**. | `UPLOAD_LOCATION` = ścieżka hosta Compose; `DB_DATA_LOCATION` = dane PG; `IMMICH_MEDIA_LOCATION=/data` wewnątrz kontenera i zasadniczo nie należy go przestawiać. Udokumentowano lokalny/POSIX filesystem. **Bieżący natywny backend S3 i jego vars UNVERIFIED** — FAQ/env nie dostarczyły takiego kontraktu. [B9–B12,B26] |
| **Vaultwarden** | **`DATABASE_URL`**, PG `postgresql://...`; SQLite default `sqlite://%DATA_FOLDER%/db.sqlite3`; także MySQL. Minimum wspieranego PG **UNVERIFIED**. Wiki testuje określone migracje na PG16.10 i15.8, co nie jest pełną macierzą wsparcia. | Domyślny SQLite, `ENABLE_DB_WAL=true`; projekt adresuje osoby, rodziny, mniejsze organizacje i mniejszy narzut niż official server. Nie jest to Bitwarden Server. | Local `DATA_FOLDER=data`, `ATTACHMENTS_FOLDER`, `SENDS_FOLDER`, `ICON_CACHE_FOLDER`, `RSA_KEY_FILENAME`. Bieżący template dokumentuje **`DATA_FOLDER=s3://bucket-name/path/to/folder` tylko z funkcją kompilacji `s3`**. `TMP_FOLDER` i `TEMPLATES_FOLDER` muszą pozostać local; DB local lub remote. Dokładne AWS credential/endpoint vars i obecność feature w standardowym obrazie **UNVERIFIED**; template ich nie opisuje. [B13–B15,B27] |
| **Gitea** | Docker **`GITEA__database__DB_TYPE=postgres`**, `...__HOST`, `...__NAME`, `...__USER`, `...__PASSWD`, `...__SSL_MODE`, opcjonalnie `...__SCHEMA`. Sekret plikowy np. `GITEA__database__PASSWD__FILE`. Minimum PG **>=12**. Wzorzec ogólny `GITEA__<section>__<KEY>` przepisuje się do `app.ini`. | `DB_TYPE=sqlite3`, `GITEA__database__PATH`; SQLite builtin. Docs ostrzegają: „SQLite does not scale”; gdy oczekiwany wzrost, wybrać inny backend już na starcie, bo późniejsza konwersja nie jest dobrze przetestowana. | `[storage] STORAGE_TYPE=local` default albo `minio`; env **`GITEA__storage__STORAGE_TYPE`**, `...__MINIO_ENDPOINT`, `...__MINIO_ACCESS_KEY_ID`, `...__MINIO_SECRET_ACCESS_KEY`, `...__MINIO_BUCKET`, `...__MINIO_LOCATION`, `...__MINIO_USE_SSL`, `...__MINIO_BUCKET_LOOKUP_TYPE`. Per attachment analogicznie `GITEA__attachment__...`; lokalnie `PATH=attachments`. To obsługuje attachments/LFS itp.; nie znaczy automatycznie, że repozytoria Git przestają wymagać dysku. [B16–B18] |

#### 2.2. Migracje, health, backup, upgrade, minima

| Projekt | Migracje i health | Backup i upgrade | Zasoby podane przez upstream |
|---|---|---|---|
| **Vikunja** | Automatyczne migracje po restarcie nowego binary; jawne `vikunja migrate`, `migrate list`, `migrate rollback`. Health **`/health` i `/api/v2/health`**, opcjonalny basic auth `VIKUNJA_HEALTH_USERNAME/PASSWORD`; `vikunja doctor` sprawdza m.in. DB/storage. | `vikunja dump` obejmuje config/version/files/DB; `vikunja restore <zip>`, `--preserve-config` do przeprowadzki. Przed upgradem backup i changelog. Nie ma potwierdzonej z tych stron kadencji pg_dump. Istnienie rollback CLI nie daje gwarancji odwracalności każdej migracji i deployu. | Minimum RAM/CPU **UNVERIFIED** — installing go nie podaje. [B1–B3] |
| **Plane** | Docs wymieniają osobny **`migrator`** container; dokładny przebieg/warunek blokowania startu CE wymaga odczytu release Compose. Nie utożsamiać `PI_MIGRATOR_REPLICAS` z migracjami core — to Plane AI. Health endpoint core **UNVERIFIED**. | CE: `./setup.sh` → opcja7 Backup Data; kopie pgdata/redisdata/uploads oraz **osobna kopia `plane.env`**. Commercial prime-cli: `sudo prime-cli backup/restore`. Zalecenie oddzielnej lokalizacji kopii, bez liczbowej kadencji na stronie. To nie dowód PITR. | Docker Compose CE **2 cores,4 GB minimum;8 GB zalecane production**. AIO tylko evaluation/PoC; production Compose/K8s. [B5–B6,B28] |
| **Umami** | `start:docker` uruchamia `check:db`, a ten domyślnie wykonuje **`prisma migrate deploy`**; `SKIP_DB_CHECK`/`SKIP_DB_MIGRATION` mogą to pominąć. Migracja wybiera `DIRECT_DATABASE_URL || DATABASE_URL`. Health **`/api/heartbeat`** w upstream Compose. | Upgrade źródeł pull/install/build/start; Docker pull/recreate. Po dużych migracjach docs zalecają **`ANALYZE;`** dla statystyk PG. Oficjalna kadencja backupu z odczytanych stron **UNVERIFIED**. | Minimum RAM/CPU **UNVERIFIED**; installation podaje Node >=20.19, rekomendowane22 LTS, nie sizing. [B7–B8,B20–B22,B29] |
| **Plausible CE** | Compose command **`/entrypoint.sh db createdb && /entrypoint.sh db migrate && /entrypoint.sh run`**. PG health `pg_isready`, ClickHouse `/ping`; health samej aplikacji **UNVERIFIED**, w odczytanym Compose nie zdefiniowano. | Backup musi uwzględniać **Postgres i ClickHouse**, nie tylko pg_dump. Producent zaleca działający backup przed aktualizacją, CE wydaje długoterminowo dwa razy w roku. Konkretna procedura/kadencja odtworzenia obu DB **UNVERIFIED**. | README zaleca **co najmniej2 GB RAM**, CPU z **SSE4.2 albo NEON**. Nie podaje liczby cores; to zalecenie przeciw OOM, nie zmierzone minimum dla każdego ruchu. [B23–B25] |
| **Immich** | Start wykonuje migracje, można pominąć przez `DB_SKIP_MIGRATIONS`; health endpoint HTTP **UNVERIFIED** w odczytanej referencji. Restore UI wykonuje restore→migration→health i ma rollback restore point. | Wbudowane dumpy DB domyślnie **codziennie02:00,ostatnie14 kopii**, w `UPLOAD_LOCATION/backups`. **Media nie są w dumpie**. Backup DB przed kopiowaniem plików; najlepiej zatrzymać server. Upgrade czytać release notes, matching extensions i image tags; **downgrade niewspierany**. | **6 GB RAM minimum,8 GB zalecane;2 cores minimum,4 zalecane**. Przy4 GB można wyłączyć ML. DB lokalny SSD, nie network share; PG przy narzuconych limits co najmniej2 GB. [B9–B12] |
| **Vaultwarden** | Diesel automatycznie zakłada/migruje schemat przy starcie. Health **`/alive`** potwierdzony upstream `docker/healthcheck.sh`, uwzględniający base path. | SQLite `.backup` albo od1.32.1 **`/vaultwarden backup`**, cron **najlepiej co najmniej raz dziennie**. Kopiować attachments, config i klucze; Send według potrzeby; szyfrować offsite. PG dump osobno — wiki nie podaje komendy/kadencji PG. Nie kopiować aktywnej SQLite bez uwzględnienia WAL. Testować restore. | Twarde minimum RAM/CPU **UNVERIFIED**. [B13–B15,B27,B30] |
| **Gitea** | `GITEA__database__AUTO_MIGRATION=true` default. Docker przepisuje env do INI przed startem. Server health **`/api/healthz` wymaga dalszej weryfikacji upstream**; nie mylić z `/healthz` i `/readyz` z dokumentacji osobnego Gitea Runner. | **`gitea dump -c ...`**, ale docs ostrzegają o problemach dump XORM i zalecają natywne **`pg_dump`**. Dla spójności repo/files/DB docs wymagają **zatrzymania Gitea podczas backupu**. Restore manualny; po zmianie ścieżek regenerować hooks. Kadencja niepodana. | Docs homepage: **2 CPU cores i1 GB RAM zwykle wystarczają małym zespołom**; RaspberryPi3 dla małych obciążeń. To sizing guidance, nie gwarancja. [B16–B19,B31] |

#### 2.3. Co naprawdę wynika dla Taskoid

- **Rekomendacja, nie fakt o innych projektach:** Postgres-only MVP, jeden canonical `DATABASE_URL`, URL dla migracji bez poolera jako osobne opcjonalne pole, local/S3 storage przez adapter.
- `STORAGE_DRIVER=local|s3` powinien oznaczać jawny wybór; błędny S3 ma powodować błąd readiness, nie cichy zapis na dysk ephemeral.
- Domyślna migracja „przy każdym starcie repliki” jest popularna, ale nie musi być dobrym kontraktem dla hosted. Proponuję **jeden release migration job z lockiem**, a aplikacja sprawdza kompatybilność schematu.
- **Rekomendowana kadencja Taskoid:** nightly logical dump i przed każdym upgradem, a hosted dodatkowo ciągły WAL/PITR; snapshoty obiektów/versioning oraz restore drill co najmniej przed premierą i okresowo. Kadencja jest propozycją, nie wspólną deklaracją wszystkich upstreamów.
- **Litestream:** upstream pozycjonuje go jako continuous SQLite→object storage dla aplikacji na pojedynczym serwerze, z odzyskaniem ostatniej zreplikowanej transakcji. Nie dostarcza multiwriter cluster. Nie znaleziono w odczytanych wskazanych dokumentach potwierdzenia, że wymienione projekty oficjalnie go zalecają; nie należy im tego przypisywać. Jeśli Taskoid kiedyś wybierze SQLite, Litestream należy sprawdzić w osobnym wariancie z restore testem. [B32, dostęp 2026-11-09]
- **Nie przenosić minimów sprzętowych konkurentów do Taskoid.** Dane Plane/Immich obejmują zupełnie inne usługi i rozszerzenia. Minima Taskoid wymagają pomiaru.

### 3. GPL/AGPL w Apple App Store — obecne dokumenty i precedensy

Dostęp wszystkich odnośników A: **2026-11-09**.

#### Obecne teksty Apple

1. **App Review Guidelines 5.2/5.2.1** wymagają własności lub licencji na używane treści/IP oraz uprawnienia submittera. Przeczytano także dalszą część Guidelines po 100000 znaków. Nie uzyskano z tego tekstu reguły „GPL zakazane”. To jednak nie jest audyt każdego kontraktu dystrybucyjnego Apple. [A1]
2. **DPLA 3.3.4(A)(v)**, odczytany w drugiej części aktualnego dokumentu, mówi: „If Your Application or Your Corresponding Product includes any FOSS, You agree to comply with all applicable FOSS licensing terms.” Dalej zakazuje użycia FOSS w sposób przenoszący jego obowiązki na nie-FOSS części Apple Software. Definicja FOSS wymienia GPL/LGPL; nie jest to zakaz dołączenia dowolnego GPL programu jako takiego. [A2]
3. Indeks umów wskazuje aktualizację **DPLA 29.10.2026**, Schedules 2/3 **13.10.2026**; wiążąca jest angielska wersja zaakceptowana na koncie. Nie zamieniać opisu marketingowego w pełny legal sign-off. [A3]
4. **Standard EULA** zawiera nontransferable license i zakazy transferu/redistribution oraz wyjątek dla praw do open-sourced components. Ten wyjątek jest istotny; nie należy ignorować go w dzisiejszym opisie. Sam jego odczyt nie dowodzi jednak zgodności wszystkich praw GPL do całej aplikacji z Usage Rules, signing i pozostałymi umowami. [A4]

#### Historyczne stanowisko FSF i VLC

- **FSF 25.05.2010**, GNU Go: FSF uznała dodatkowe ograniczenia iTunes/App Store za naruszenie zakazu further restrictions z GPLv2 §6. To historyczna analiza konkretnych warunków, nie dzisiejszy wyrok sądu o każdej licencji GPL. [A5]
- **VLC 18.07.2013**, oficjalne ogłoszenie powrotu: aplikację przepisano i wydano **MPLv2 oraz GPLv2-or-later**, z jawnym stwierdzeniem **„The MPLv2 is applicable for distribution on the App Store.”** VideoLAN uzgodnił prawa z głównymi copyright holders. Powrót VLC nie dowodzi, że czysta GPLv2 bez dodatkowych praw jest uniwersalnie zgodna z App Store. [A6]

#### Cztery projekty — nie jedna wspólna metoda

| Projekt | Co potwierdzono | Czego nie należy dopowiadać |
|---|---|---|
| **Bitwarden iOS** | Repo `LICENSE.txt` zawiera GPLv3. Oficjalny post pracownika **RyanL 9.10.2026** „Published version update in app stores” zapowiada, że sklepowe wydania będą komercyjnie licencjonowanymi buildami; GPLv3 będzie nadal aktualizowane/publikowane na GitHub. Również direct downloads przechodzą na wariant komercyjny. | Wynik wyszukiwania błędnie opisywał rok 2025; źródło pierwotne mówi 2026. Nie przedstawiać go jako dowodu, że sklepowa binarka dzisiaj musi być tylko GPL. Pełna macierz buildów/CLA i exact release cutover wymaga sprawdzenia konkretnego tagu. [A7–A8] |
| **Nextcloud iOS** | **GPLv3-or-later z Apple App Store exception** w `COPYING.iOS`. Copyright holders zobowiązują się nie dochodzić naruszeń wynikających wyłącznie z konfliktu GPL z warunkami Apple, pod warunkiem zgodności z GPL w pozostałym zakresie, w tym source i license text. | Nie wymaga na tej podstawie przepisywania całego projektu na permissive ani kupowania odrębnej licencji. Wyjątek musi obejmować prawa do całego relewantnego kodu; nie uzdrawia automatycznie zewnętrznych GPL dependencies. [A9] |
| **Element X iOS** | README: **AGPLv3-or-later albo płatna Element Commercial License**, copyrights Element Creations 2025–2026 i New Vector 2022–2025. Oficjalny blog wyjaśnia CLA pozwalające na commercial licensing, z zobowiązaniem dalszego publikowania wkładu na licencji OSI. | Nie znaleziono w odczytanych źródłach pierwotnych zdania, że konkretny aktualny App Store binary jest dystrybuowany właśnie na commercial option. **To UNVERIFIED**, choć mechanizm dual licensing jest potwierdzony. Nie dopisywać „powodem CLA jest wyłącznie Apple” — blog mówi o modelu biznesowym. [A10–A11] |
| **Home Assistant iOS** | Repo i właściwy plik **`main/LICENSE.md`**: **Apache-2.0**. To permissive app, nie przykład AGPL z magicznym wyjątkiem. | Stary badge prowadzi do nieistniejącego `master/LICENSE`; 404 tam nie oznacza braku licencji. [A12] |

**Wniosek dla Taskoid:** klienci **iOS/macOS mogą mieć Apache-2.0** i pozostać prawdziwym open source. AGPL serwera nie wymusza automatycznie AGPL niezależnego klienta komunikującego się po protokole; konkretny układ zależności trzeba jednak sprawdzić przed publikacją, zwłaszcza kopiowanie implementation code/linkowanie bibliotek. Preferować `server→shared` i `clients→shared`, gdzie shared/SDK są permissive, bez zależności klienta od AGPL implementation serwera.

Alternatywy: GPL/AGPL z prawidłowym App Store additional permission od wszystkich potrzebnych uprawnionych albo dual license z zapewnionym prawem relicencjonowania. Nie jest prawidłową alternatywą samo „inni mają GPL w sklepie, więc wrzućmy dowolną bibliotekę GPL”. Audyt zależności, notices/source obligations i bieżących umów Apple pozostaje gate przed submission.

### 4. Polski MoR, billing i faktury B2C

Dostęp wszystkich źródeł P: **2026-11-09**. Publiczna obsługa kraju nie jest obietnicą akceptacji konkretnej spółki ani jej produktu po KYC.

| Ścieżka | Opłaty odczytane | Polska sp. z o.o. i payout | Ocena |
|---|---|---|---|
| **Paddle MoR** | **5% + $0.50 / Checkout transaction**, bez miesięcznego abonamentu. Produkty **poniżej $10**: można uzyskać bespoke quote, brak publicznej niższej stawki. | „Works with software businesses anywhere in the world” poza listą krajów wyłączonych; Polska nie jest wyłączona. Payout co miesiąc, próg **$100/€100/£100**, wysłanie do 15. dnia; do 3 dni roboczych po wysłaniu. Wire/Payoneer; możliwe **$15 SWIFT** w określonych krajach i opłaty banku. Dokładne PLN/EUR local payout dla spółki wymaga potwierdzenia. | **Pierwszy wybór**, po KYC i ofercie dla małego AOV. Globalny tax/payment compliance w modelu reseller/MoR ogranicza zakres pracy operatora. [P1–P3] |
| **Lemon Squeezy MoR** | Base **5% + $0.50**; **+1.5% international, +1.5% PayPal, +0.5% subscription**. Bank poza USA **1% payout**; PayPal poza USA **3%, max $30**. | Polska na liście bank payouts. Weryfikacja podmiotu/KYC oddzielnie. Wpis 28.01.2026 potwierdza przejęcie przez Stripe w 2024 i budowę Managed Payments; przyznaje wolniejszy support/updates. | Nadal działa według dostępnych źródeł, **nie ogłoszono w tym wpisie daty zamknięcia ani przymusowej migracji**. Nie wybierałbym jako nowego primary bez potwierdzenia roadmap i SLA supportu. Styczniowego waitlist nie traktować jako stanu Managed Payments w listopadzie. [P4–P5,P14] |
| **Polar MoR** | Starter **5% + $0.50**; Pro **$20/mies. + 3.8% + $0.40**; Growth **$100 + 3.6% + $0.35**; Scale **$400 + 3.4% + $0.30**. **+1.5% non-US cards**. Standardowe plany bez dodatkowego subscription fee. Payout **$2/aktywny miesiąc + 0.25% + $0.25/payout**, conversion/cross-border od 0.25% UE do 1%; disputes $15, fees nieoddawane przy refundzie. | Polska jawnie na liście payout countries, przez Stripe Connect Express. Obsługiwany typ prawny konkretnego polskiego konta należy zweryfikować przez wskazany przez Polar tool Stripe/KYC. | Dobra alternatywa techniczna, ale nie zakładać tańszego TCO. Stary Early Member **4% + $0.40 + 0.5% subscription** dotyczy org sprzed 27.05.2026, nie nowego Taskoid. [P6–P7] |
| **FastSpring MoR** | **Custom quote**, flat-rate revenue share zależny od typu/volume, brak publicznej uniwersalnej stawki. | Formularz HQ country obejmuje Poland, usługa dla software/SaaS globalnie. Classic docs wymieniają Poland dla International ACH, lecz nie dają pewności aktualnych opłat/terminów. Current KYC, reserve, payout schedule **UNVERIFIED**. | Możliwy dostawca, nie klasyfikować jako „droższy” bez oferty. [P8,P15] |
| **Stripe Payments + Billing + Tax** | PL standard EEA **1.5% + 1 zł**, premium EEA 1.9% + 1 zł, UK 2.5% + 1 zł, other international 3.25% + 1 zł; FX +2% gdy wymagane. Billing **0.7%**, Tax Basic no-code **0.5% transakcji tam, gdzie zarejestrowano pobór podatku**. Dla EEA bazowo **2.7% + 1 zł** po zsumowaniu. | Stripe ma polski cennik i onboarding, ale sprzedawcą pozostaje polska spółka. Tax Basic to calculation/collection/monitoring, **nie registration/filing**. Tax Complete od **360 zł/mies., roczny kontrakt**, z limitami i możliwymi opłatami partnerów. | To **non-MoR**. Niższy headline processing nie oznacza niższego całkowitego kosztu globalnego B2C VAT/sales tax. [P9–P11] |

#### Obowiązki polskiej spółki — co jest potwierdzone

1. **Faktury B2C:** portal rządowy opisuje zasadę, że nie ma powszechnego obowiązku faktury dla konsumenta, ale trzeba ją wystawić na żądanie złożone w ciągu **3 miesięcy od końca miesiąca sprzedaży/usługi/zapłaty**. Jeśli żądanie do końca miesiąca transakcji — termin do 15. dnia następnego miesiąca; jeśli później — **15 dni od żądania**. To ogólne zasady, nie pełna interpretacja każdej transgranicznej e-usługi/OSS. [P12]
2. **KSeF 2026:** od **01.02.2026** dla podatników ze sprzedażą brutto > 200 mln zł w 2024; od **01.04.2026** pozostali. Do 31.12.2026 ułatwienie dla sprzedaży udokumentowanej fakturami do **10000 zł brutto/mies.** Odbiór faktur KSeF co do zasady od 01.02.2026. **Faktury konsumenckie wyłączone z obligatoryjnego KSeF, możliwe dobrowolnie.** Nie włączać ich automatycznie do tego obowiązku tylko dlatego, że sprzedawcą jest sp. z o.o. [P13]
3. **Unijne e-usługi B2C:** próg **€10000 bez VAT** łącznie dla kwalifikowanych transgranicznych TBE i distance sales, przy spełnieniu warunków jednego państwa ustanowienia oraz bieżącego i poprzedniego roku. Po przekroczeniu VAT według państwa klienta. **Union OSS kwartalny**, a krajowa sprzedaż usług pozostaje w krajowym rozliczeniu; OSS nie zastępuje krajowego VAT return. [P16]
4. **MoR nie usuwa polskiej księgowości.** Dokument dla konsumenta powinien odpowiadać rzeczywistemu sprzedawcy w danym kanale, a rozliczenie spółka↔MoR trzeba ustawić według kontraktu. **UNVERIFIED:** kwalifikacja konkretnej umowy jako reseller/agency, polski dokument dla MoR, jego KSeF, VAT/reverse charge, waluty/FX, chargebacks, kasa fiskalna i ewentualne zwolnienie online. To warunki odbioru integracji przez księgową, nie powód przerwania researchu.
5. Nie zakładać, że PDF Stripe automatycznie spełnia wszystkie polskie wymogi albo że każda sprzedaż OSS ma obowiązkowo identyczną fakturę jak sprzedaż krajowa. Oficjalna pobrana strona OSS nie rozstrzyga szczegółowo tego obszaru.

**Rekomendacja:** Paddle jako web MoR z rocznym planem eksponowanym obok miesięcznego; negocjować opłatę dla ceny < $10. Entitlements Taskoid niezależne od providera. Przy hipotetycznych $6/mies. i $48/rok headline Paddle daje **$0.80 = 13.33%** oraz **$2.90 = 6.04%** — arytmetyka cennika, bez podatków/FX/indywidualnej oferty. IAP pozostaje odrębnym kanałem Apple, nie „kolejną płatnością przez Paddle”.

### 5. IAP obok web subscription — obecne reguły i praktyka produktów

Dostęp wszystkich źródeł I i A: **2026-11-09**.

#### Aktualne Guidelines

- **3.1.1:** odblokowanie funkcji cyfrowych zasadniczo używa IAP; własne license keys/QR/crypto itp. nie są ogólnym obejściem. [A1]
- **3.1.1(a)** mówi jawnie, że entitlements nie są potrzebne do **buttons, external links, other calls to action** w **United States storefront apps**. Inne storefronty wymagają właściwych wyjątków/warunków. To reguła storefrontu, nie narodowości czy samego IP. [A1]
- **3.1.3(b) Multiplatform Services:** można honorować content/subscriptions/features kupione na innych platformach lub stronie, **„provided those items are also available as in-app purchases within the app.”** To baza dla wspólnego entitlement web+iOS. [A1]
- **3.1.3(f):** darmowy stand-alone companion płatnego web tool dla **VoIP, Cloud Storage, Email Services, Web Hosting** nie wymaga IAP, jeżeli nie ma zakupów w aplikacji ani CTA do zakupu poza nią. Nie ma bezpośredniej podstawy, by task manager automatycznie uznać za ten wyjątek. [A1]
- **3.1.3(a) Reader:** magazines, newspapers, books, audio, music, video. Taskoid nie powinien projektować się jako reader app. [A1]

#### USA po Epic — nie opierać produktu na zamrożonym stanie prawnym

Oficjalne Guidelines pozwalają na linki. To mocne źródło dla bieżącej dozwolonej UI, ale nie zastępuje analizy należności.

- Orzeczenie Ninth Circuit **11.12.2025**, opisane przez Fenwick 22.12.2025, utrzymało istotne ograniczenia anti-steering, ale uznało całkowity bezwarunkowy zakaz jakiejkolwiek prowizji za zbyt szeroki. Dopuściło możliwość opłaty opartej na rzeczywistych, rozsądnie koniecznych kosztach koordynacji linków i przekazało sprawę niżej. [I1]
- **Oficjalny docket Supreme Court 25-1311**: certiorari **30.06.2026**, ograniczone do Question 1; brief Apple 14.09.2026; termin briefu Epic 13.11.2026; wpis 02.11.2026 wyznacza oral argument **11.01.2027**. Wniosek o stay z sierpnia został odrzucony 13.08.2026. **Brak końcowego wyroku Supreme Court na dzień badania.** [I2]
- **UNVERIFIED:** pełny bieżący stan wszystkich nakazów niższej instancji i ewentualnej zatwierdzonej stawki w listopadzie 2026. Na tej podstawie nie deklaruję bezwarunkowo „obowiązuje 0% na zawsze” ani nie przepisuję starego 27% jako obowiązującego cennika. PRD ma przewidzieć zmianę regionalnych opłat bez przebudowy entitlements.

#### UE / DMA — aktualna strona Apple

Strona Apple wskazuje nowe warunki od **01.10.2026**, zastępujące stare Alternative Terms Addendum i External Purchase Link Addendum przez **Attachment 14**. Opisuje:

| Kanał App Store w UE | Standard | Obniżona stawka |
|---|---:|---:|
| Apple IAP | **26%** | **15%** |
| Alternative payment processing in-app | **20%** | **10%** |
| Actionable link do oferty poza app | **15%** | **10%** |

Obniżki obejmują wskazane programy, w tym Small Business Program, oraz auto-renewable subscriptions po pierwszym roku. Link-out ma okno **7 dni od tap**; wybrane payment options trzeba utrzymywać **12 miesięcy**; alternative transactions raportować miesięcznie do **15 dni po końcu miesiąca**. Dla dystrybucji **poza App Store** strona opisuje **5% Core Technology Commission** zamiast per-install CTF. Nie dodawać tego automatycznie do powyższego wiersza App Store link-out i nie stosować dawnych tabel 2025 do listopada 2026. [I3]

To opis źródłowy aktualnej strony Apple. Pełna kwalifikacja konta, definicje taxable base/attribution, zasady wyjątków i zobowiązania konkretnej zaakceptowanej umowy wymagają odczytu Attachment 14 przez prawnika przed wdrożeniem regionalnej ścieżki.

#### Todoist, Linear, Notion — co można uczciwie powiedzieć o aplikacjach

| Produkt | Potwierdzone teraz | Granica dowodu |
|---|---|---|
| **Todoist** | Oficjalna pomoc: iOS **Browse → gear → Subscription → Upgrade to Pro → wybór planu → Continue → Confirm → Subscribe**. Kanał to App Store/IAP; jest też web subscription. Pomoc ostrzega przed podwójnym zakupem w dwóch kanałach. Web w tym artykule $7/mies., $60/rok. | Artykuł nie pokazuje aktualnej lokalnej ceny na iOS paywall ani storefront-specific external links. **Dokładny ekran cen/CTA UNVERIFIED** bez uruchomienia app. [I4] |
| **Linear** | Oficjalny listing **Linear Mobile, id1645587184**: **Free**, wymaga istniejącego konta i opisany jako desktop companion. Oficjalne docs billing: **Settings → Administration → Billing**. | Brak sekcji IAP w odczytanym listingu nie dowodzi braku wszystkich UI/linków we wszystkich regionach. **Aktualny in-app tekst cen/CTA UNVERIFIED**. Nie wywodzić z obecności Linear uniwersalnego wyjątku dla konsumenckiego Taskoid. [I5–I6] |
| **Notion** | Oficjalna pomoc: mobile **••• → Upgrade Plan**, Free → Plus tylko workspace jednoosobowy; zakup przez Apple/Google, plan zarządzany przez store. Inne zmiany i multi-member przez desktop/web. | Pomoc nie podaje ceny mobilnej ani treści regionalnego external-link CTA. **Dokładny aktualny ekran UNVERIFIED**. [I7] |

**Decyzja Taskoid:** wspólne entitlements z providerem `apple` albo `web-mor`, StoreKit restore, obsługa refund/revoke/billing grace i ostrzeżenie o już aktywnej subskrypcji. Dla standardowej ścieżki globalnej przewidzieć **web checkout + IAP**, bez założenia reader/companion exemption. US link-out i UE alternative terms jako świadome regionalne opcje po przeglądzie bieżących kontraktów, nie fundament uniknięcia IAP.

## Comparison tables

### Porównanie decyzji dla Taskoid

| Obszar | Preferencja | Odrzucone założenie | Powód |
|---|---|---|---|
| Compute hosted | **Fly paid commercial org, always-on Machine** | Vercel Functions jako dokładny ekwiwalent bezterminowego kontenera | Runtime/persistent background loop pasują bez przebudowy; limity/proxy nadal do sprawdzenia. |
| Hosted DB | **Neon Launch Frankfurt** na małym starcie | „Supabase $25 obejmuje PITR” | Neon ma płatną historię do 7 dni bez $100 minimum add-on; mała baza i working set wymagają benchmarku. |
| Hosted storage | **R2 jurisdiction EU**, opcjonalnie Hetzner S3 EU | location hint jako gwarancja residency | Twarda jurysdykcja R2 jest osobną opcją; zwykły hint nią nie jest. |
| Container alternative | Railway Pro + managed external PG | Snapshot volume jako gwarancja PITR | Railway ma dobry model runtime i jawne WS; HTTP/SSE 15 min oraz backup scope trzeba uwzględnić. |
| VPS | Hetzner dopiero z operacyjnym ownership | „Tania VM = gotowy SIL-3” | Patch/WAL/restore/incydenty są odpowiedzialnością operatora; odczytane większe CPX niedostępne. |
| DB contract self-host | **Postgres-only** | SQLite i Postgres jako darmowy brakujący checkbox | Jeden dialect i upgrade path; ryzyka drugiego backendu nie uzasadnia sama obecność u konkurencji. |
| Storage self-host | **local default, S3 explicit** | Wymaganie MinIO dla każdej prywatnej instalacji | Plane pokazuje inny model; prosty lokalny self-host powinien mieć mniej komponentów. |
| License Apple clients | **Apache-2.0** | Czyste AGPL bez analizy „bo Nextcloud jest w sklepie” | Nextcloud ma exception, Element dual license, HA permissive, Bitwarden commercial builds. |
| Web billing | **Paddle MoR** po KYC/quote | Sam Stripe Tax jako MoR | Globalne B2C compliance ma realny koszt operacyjny. |
| Apple billing | **StoreKit + wspólne web entitlements** | Task manager automatycznie reader/companion | Guidelines nie dają takiego ogólnego wyjątku. |

### Dostępność wymaganych elementów BYO

| Projekt | PG URL | SQLite potwierdzone | S3/local | Auto migration potwierdzona | Health potwierdzony | Minima upstream |
|---|---|---|---|---|---|---|
| Vikunja | split vars | Tak, default | Tak/tak | Tak | `/health`, `/api/v2/health` | UNVERIFIED |
| Plane | `DATABASE_URL` albo split | UNVERIFIED | Tak/MinIO, zamiast plain local | osobny migrator; orkiestracja UNVERIFIED | UNVERIFIED | 2 cores/4 GB, 8 GB prod |
| Umami | `DATABASE_URL` | UNVERIFIED | upload storage N/A/UNVERIFIED | Tak, check-db | `/api/heartbeat` | UNVERIFIED |
| Plausible | `DATABASE_URL` + ClickHouse URL | UNVERIFIED | data volumes, S3 contract UNVERIFIED | Tak, w Compose | DB health tak, app UNVERIFIED | 2 GB recommended, SSE4.2/NEON |
| Immich | `DB_URL` albo split | UNVERIFIED | local tak, S3 UNVERIFIED | Tak | UNVERIFIED | 6 GB/2 cores, 8 GB/4 recommended |
| Vaultwarden | `DATABASE_URL` | Tak, default | local tak; S3 build feature | Tak | `/alive` | UNVERIFIED |
| Gitea | split INI/env | Tak | Tak/tak | Tak, default | `/api/healthz` UNVERIFIED upstream | 2 cores/1 GB small teams |

Źródła i daty: odpowiednie wiersze sekcji Findings oraz lista Sources, wszystkie 2026-11-09.

## Recommendation for Taskoid

1. **Zmienić warunkowy hosting z wcześniejszego raportu.** Pierwszy wariant do PoC: **Fly Machines Frankfurt + Neon Launch Frankfurt + R2 `eu`**, osobna komercyjna org/billing, płatne plany. Dolny model około **$33.18/mies.** obejmuje 1 GB Machine, 0.25 CU always-on PG, 10 GB DB, 10 GB rozliczanej historii i 50 GB R2; to założenie do pomiaru, nie obietnica kosztu ani mocy. Jeśli working set lub query profile wymuszą większy compute, przeliczyć — docs Neon ostrzegają, że 0.25 CU może mieć problemy już przy kilku GB datasetu.
2. **Brama przed płatnym startem:** potwierdzone EU residency DB, history/backups, objects, logs i support access; minimum 7 dni PITR; niezależny zaszyfrowany export; backup obiektów/versioning; restore drill do czystego środowiska; ustalone RPO/RTO. Ani źródłowa tabela, ani sam płatny plan nie zastępują tych testów.
3. **Alternatywa bez osobnego managed DB:** Fly MPG około $49.13/mies. w podanym modelu, jeśli dostawca potwierdzi wymagane okno PITR i EU backupy. Railway Pro + Neon jako alternatywa runtime; Vercel może być frontendem, ale beta Daemons/WS i czasowe Functions nie są moim pierwszym wyborem dla podstawowej synchronizacji.
4. **Nie wybierać D1 dla tego PRD:** rozjazd z BYO Postgres, limit 10 GB i inna architektura. Workers + Hyperdrive to sensowna osobna implementacja, nie transparentny zamiennik kontenera. Hetzner dopiero, gdy jest jawny właściciel operacji; cena VM nie powinna dominować nad kosztem backup/restore/incydentów.
5. **BYO:** Postgres-only w MVP; `DATABASE_URL`; opcjonalne direct migration URL; explicit release migration job; `/healthz` oraz `/readyz` z różnym znaczeniem; `STORAGE_DRIVER=local|s3`, lokalny volume jako łatwy default; pełny S3 endpoint/region/bucket/credential/path-style contract. Wszystkie te nazwy są **propozycją specyfikacji Taskoid**, nie istniejącym API.
6. **Licencje:** AGPL server jako osobna decyzja repo, Apache-2.0 dla shared/SDK/Apple clients. Audyt dependency graph przed pierwszym store build. Jeżeli wybór padnie na GPL/AGPL clients, formalny App Store exception lub dual licensing z odpowiednimi prawami od początku, a nie dopiero po zebraniu obcych wkładów.
7. **Rozliczenia:** Paddle MoR na WWW po weryfikacji spółki i ofercie < $10, StoreKit na Apple; neutralny entitlement service i webhook ledger, idempotency, reconciliation, restore purchases, brak podwójnego naliczania. Apple i MoR są osobnymi seller/provider kanałami. Księgowa potwierdza dokumenty spółka↔MoR, KSeF i obsługę konsumenckich żądań faktury.
8. **Regionalne checkouty:** nie wpisywać do PRD stałego „USA 0%” ani „UE stare opłaty 2025”. Konfiguracja storefront/payment policy ma być wersjonowana i ponownie sprawdzana przed submission i zmianą umów.

## Open questions / UNVERIFIED

1. **Forma wyjścia:** wymagany plik nie powstał z powodu nadrzędnego zakazu zapisywania raportów Markdown przez jednostkę. Pełna treść jest tutaj zapisana przez orkiestrację.
2. **Hosting:** Fly MPG retencja PITR i formalna lokalizacja backupów FRA/AMS; globalny aktualny Fly proxy connection timeout; Hyperdrive/Workers regional processing; pełna residency telemetry/support/backups u każdego dostawcy; DPA/subprocessors; rzeczywiste sizing/load i RPO/RTO. Nie sprawdzono ofert enterprise/SLA.
3. **Koszty:** zmienność CPU, egress, history/WAL, operacji S3, backupów obiektów; aktualna dostępność planów Hetzner; cena Cloud backup nie wyprowadzona z domniemanej 20% stawki. Wszystkie sumy są scenariuszami, nie pomiarami.
4. **BYO:** pełne wspierane PG major Plane/Plausible/Vaultwarden; częściowe health Plane/Plausible/Immich/Gitea server; oficjalne minima vCPU/RAM Vikunja/Umami/Vaultwarden; aktualny natywny S3 Immich; S3 feature/credential vars Vaultwarden w standardowym image; pełna orkiestracja Plane CE migrations; pełne backup/restore Plausible ClickHouse; upstream kadencje PG backupów poza potwierdzonymi.
5. **SQLite:** brak potwierdzonego SQLite dla Plane, Umami, Plausible, Immich ani oficjalnej motywacji niewspierania. Nie zamieniam braku wpisu w categorical support claim. Litestream nie został potwierdzony jako oficjalna rekomendacja któregoś z wymienionych projektów.
6. **Licencje:** dokładna licencja konkretnego bieżącego Element App Store binary; konkretny release cutover Bitwarden; CLA/dependency license audit Taskoid; pełna ocena Apple Usage Rules/umów i praw do wszystkich zależności. Standard EULA open source carve-out nie jest pełnym legal sign-off.
7. **Billing:** KYC konkretnej spółki, rezerwy/holdy, PLN/EUR payout Paddle, Polar legal entity verification, FastSpring quote i payout terms; bieżąca listopadowa dostępność/cena Stripe Managed Payments; dokładny harmonogram migracji Lemon Squeezy.
8. **Polska:** klasyfikacja kontraktu MoR, B2B dokumenty spółka↔MoR, KSeF tego struktury rzeczywistego, podatek stawka i FX, chargebacks, kasa/zwolnienia online, szczególne zasady fakturowania OSS. Ogólne terminy KSeF/B2C/OSS potwierdzone nie zastępują konfiguracji księgowej.
9. **Apple:** pełny aktualny stan remand fees USA; zakres Attachment 14 i obniżonych stawek; rzeczywiste UI pricing/CTA Todoist/Linear/Notion w US/PL/innych storefrontach na konkretnych wersjach. Listing i pomoc nie zastępują oględzin app.
10. **Obsługa błędów źródeł:** w tej jednostce nie wystąpił model/provider usage 429 ani źródłowy 429/5xx wymagający zatrzymania. Występowały 404 oraz cross-host redirects; dla 404 szukano właściwych adresów i korzystano z alternatywnych oficjalnych stron. GNU nie było potrzebne do domknięcia tych pięciu pytań.
11. **404 nie są dowodem braku funkcji/licencji.** Przykłady: Nextcloud `COPYING` → właściwe `COPYING.iOS`; Home Assistant `LICENSE` → `LICENSE.md`; Plane `/govern/backup-and-restore` → `/manage/backup-restore`; Umami `getting-updates` → `updates`. Nierozstrzygnięte szczegóły oznaczono wyżej.

## Sources

Wszystkie poniższe źródła odwiedzono lub odczytano w wyszukiwaniu **2026-11-09**. „Search-only” oznacza słabszy dowód niż pełny odczyt. Ruchome branche GitHub nie zastępują commit permalink przyszłej macierzy wydania.

### Hosting

- **H1** [Vercel pricing](https://vercel.com/pricing) — Pro seat/kredyt, Daemon rates.
- **H2** [Neon pricing](https://neon.com/pricing) — Launch/Scale compute, storage, history.
- **H3** [Neon computes](https://neon.com/docs/manage/computes) — 0.25 CU/1 GB, minima, working-set warning.
- **H4** [Fly pricing](https://docs.fly.io/about/pricing) — FRA example $7.73, MPG $38 + storage, volume snapshots.
- **H5** [Supabase pricing](https://supabase.com/pricing) — Pro, DB quota, storage, PITR.
- **H6** [Railway pricing](https://railway.com/pricing) — Pro, CPU/RAM/volume/egress.
- **H7** [Railway backups](https://docs.railway.com/reference/backups) — retention, cost mechanism, restore limits.
- **H8** [Railway networking specs](https://docs.railway.com/networking/public-networking/specs-and-limits) — HTTP/WS limits.
- **H9** [R2 pricing](https://developers.cloudflare.com/r2/pricing/) — capacity, ops, free allowance, egress.
- **H10** [Hetzner object storage](https://www.hetzner.com/storage/object-storage/) — €6.49, 1 TB, EU locations.
- **H11** [R2 data location](https://developers.cloudflare.com/r2/reference/data-location/) — jurisdiction vs. hint, EU endpoint.
- **H12** [Vercel Daemons](https://vercel.com/docs/daemons) — public beta, persistent workers, ephemeral storage.
- **H13** [Vercel Functions limits](https://vercel.com/docs/functions/limitations) — 800/1800 s, streaming duration.
- **H14** [Vercel WebSocket support](https://vercel.com/kb/guide/do-vercel-serverless-functions-support-websocket-connections) — native public beta, maxDuration.
- **H15** [Supabase backups](https://supabase.com/docs/guides/platform/backups) — daily 7 days, PITR hourly rates, storage object exclusion.
- **H16** [Hetzner regular performance](https://www.hetzner.com/cloud/regular-performance/) — CPX specs/prices/availability.
- **H17** [Hetzner backups and snapshots](https://docs.hetzner.com/cloud/servers/backups-snapshots/overview/) — 7 slots, attached volumes excluded.
- **H18** [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) — $5 minimum, CPU, requests, WS/DO pricing.
- **H19** [Hyperdrive pricing](https://developers.cloudflare.com/hyperdrive/platform/pricing/) — included in Paid, origin bills separately.
- **H20** [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) — 5 GB included, $0.75/GB; [D1 limits](https://developers.cloudflare.com/d1/platform/limits/) — 10 GB single DB, 30 day Time Travel.
- **H21** [D1 data location](https://developers.cloudflare.com/d1/configuration/data-location/) — EU jurisdiction hard constraint.
- **H22** [Neon regions](https://neon.com/docs/introduction/regions) — Frankfurt, project region fixed; [compute lifecycle](https://neon.com/docs/introduction/compute-lifecycle) — paid always-on.
- **H23** [Supabase regions](https://supabase.com/docs/guides/platform/regions) — specific EU vs. Europe group.
- **H24** [Railway regions](https://docs.railway.com/reference/regions) — Amsterdam, volume location.
- **H25** [Fly regions](https://docs.fly.io/reference/regions/) — Machines/MPG in AMS/FRA; [Managed Postgres](https://docs.fly.io/postgres) — HA/backups/pooling.
- **H26** [Dokku zero downtime deploys](https://dokku.com/docs/deployment/zero-downtime-deploys/) — wait-to-retire, readiness, SIGTERM.
- **H27** [Fly Postgres hosting overview](https://fly.io/learn/what-is-the-best-postgres-hosting/) — PITR mentioned in search; search-only, not retention proof.

### BYO

- **B1** [Vikunja config options](https://vikunja.io/docs/config-options/) — exact DB/files/S3/health env.
- **B2** [Vikunja installing](https://vikunja.io/docs/installing/) — PG versions, SQLite, auto migrations.
- **B3** [Vikunja CLI](https://vikunja.io/docs/cli/) — dump/restore/migrate/doctor.
- **B4** [Plane external services](https://developers.plane.so/self-hosting/govern/database-and-storage) — DB fields, S3-only, PG 15.5.
- **B5** [Plane env reference](https://developers.plane.so/self-hosting/govern/environment-variables) — exact env, migrator/PI distinction.
- **B6** [Plane Docker Compose](https://developers.plane.so/self-hosting/methods/docker-compose) — hardware guidance; official search.
- **B7** [Umami env](https://docs.umami.is/docs/environment-variables) — DATABASE_URL, DIRECT_DATABASE_URL, skip flags.
- **B8** [Umami installation](https://docs.umami.is/docs/install) — PG 12.14, Node version.
- **B9** [Immich env](https://docs.immich.app/install/environment-variables/) — DB_URL/split, paths, migration flag.
- **B10** [Immich requirements](https://docs.immich.app/install/requirements/) — RAM/CPU/filesystem.
- **B11** [Immich backup/restore](https://docs.immich.app/administration/backup-and-restore/) — 02:00/14 dumps, media excluded, restore.
- **B12** [Immich upgrading](https://docs.immich.app/install/upgrading/) — no-downgrade, extensions, release compatibility.
- **B13** [Vaultwarden env template](https://raw.githubusercontent.com/dani-garcia/vaultwarden/main/.env.template) — DATABASE_URL, SQLite, S3 build feature, local paths.
- **B14** [Vaultwarden PostgreSQL backend](https://github.com/dani-garcia/vaultwarden/wiki/Using-the-PostgreSQL-Backend) — URL, diesel migration, versioned migration tests.
- **B15** [Vaultwarden backup](https://github.com/dani-garcia/vaultwarden/wiki/Backing-up-your-vault) — SQLite online backup, daily recommendation, attachments.
- **B16** [Gitea config cheat sheet](https://docs.gitea.com/administration/config-cheat-sheet) — env mapping, DB, auto-migration, storage.
- **B17** [Gitea database preparation](https://docs.gitea.com/installation/database-prep/) — PG >= 12, SQLite warning.
- **B18** [Gitea binary installation](https://docs.gitea.com/installation/install-from-binary) — builtin DB support.
- **B19** [Gitea backup and restore](https://docs.gitea.com/administration/backup-and-restore) — dump/native pg_dump/shutdown.
- **B20** [Umami Compose](https://raw.githubusercontent.com/umami-software/umami/master/docker-compose.yml) — PG 15, heartbeat.
- **B21** [Umami package scripts](https://raw.githubusercontent.com/umami-software/umami/master/package.json) — start:docker/check:db/db:migrate.
- **B22** [Umami check-db source](https://raw.githubusercontent.com/umami-software/umami/master/scripts/check-db.js) — actual migrate command, direct URL.
- **B23** [Plausible CE Compose](https://raw.githubusercontent.com/plausible/community-edition/master/compose.yml) — pinned images, env, startup migration.
- **B24** [Plausible CE repo](https://github.com/plausible/community-edition) — 2 GB, SSE4.2/NEON.
- **B25** [Plausible self hosting](https://plausible.io/docs/self-hosting-configuration) — CE cadence/upgrade backup.
- **B26** [Immich pre-existing PG](https://docs.immich.app/administration/postgres-standalone/) — PG >= 14, < 20, vector versions; [FAQ](https://docs.immich.app/FAQ/) — media paths, PG metadata.
- **B27** [Vaultwarden wiki](https://github.com/dani-garcia/vaultwarden/wiki) — targets smaller self-hosted deployments.
- **B28** [Plane backup/restore](https://developers.plane.so/self-hosting/manage/backup-restore) — CE/commercial commands, env, offsite.
- **B29** [Umami updates](https://docs.umami.is/docs/updates) — upgrade and ANALYZE.
- **B30** [Vaultwarden healthcheck source](https://raw.githubusercontent.com/dani-garcia/vaultwarden/main/docker/healthcheck.sh) — `/alive`.
- **B31** [Gitea docs homepage](https://docs.gitea.com/) — 2 cores/1 GB small teams.
- **B32** [Litestream](https://litestream.io/) — single-server SQLite continuous replication.

### Licencje Apple

- **A1** [App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) — 3.1.1/3.1.3/5.2.
- **A2** [DPLA](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) — definitions/3.3.4(A)(v); first 200000 characters read, not the entire 661172-character agreement.
- **A3** [Apple agreements index](https://developer.apple.com/support/terms/) — current version dates/binding English.
- **A4** [Apple Standard EULA](https://www.apple.com/legal/internet-services/itunes/dev/stdeula/) — transfer restrictions/OSS exception.
- **A5** [FSF 2010 compliance position](https://www.fsf.org/news/2010-05-app-store-compliance) — historical GNU Go/GPLv2.
- **A6** [VideoLAN iOS 2.0 press release](https://www.videolan.org/press/ios2out.html) — 2013 dual GPL/MPL App Store.
- **A7** [Bitwarden iOS GPL text](https://raw.githubusercontent.com/bitwarden/ios/main/LICENSE.txt) — GPLv3.
- **A8** [Bitwarden official store build announcement](https://community.bitwarden.com/t/published-version-update-in-app-stores/102750) — RyanL 09.10.2026, commercial/GPL builds.
- **A9** [Nextcloud COPYING.iOS](https://raw.githubusercontent.com/nextcloud/ios/master/COPYING.iOS) — App Store exception.
- **A10** [Element X iOS README](https://raw.githubusercontent.com/element-hq/element-x-ios/develop/README.md) — dual AGPL/commercial.
- **A11** [Element sustainable licensing](https://element.io/blog/sustainable-licensing-at-element-with-agpl/) — CLA/commercial rationale; official search.
- **A12** [Home Assistant iOS LICENSE](https://raw.githubusercontent.com/home-assistant/iOS/main/LICENSE.md) — Apache 2.0; [repo](https://github.com/home-assistant/iOS) — correct file path.

### Płatności i podatki

- **P1** [Paddle pricing](https://www.paddle.com/pricing) — 5% + $0.50, sub-$10 quote.
- **P2** [Paddle supported countries](https://www.paddle.com/help/start/intro-to-paddle/which-countries-are-supported-by-paddle) — seller eligibility/exclusions.
- **P3** [Paddle payouts](https://www.paddle.com/help/manage/get-paid/when-and-how-do-i-get-paid) — monthly, threshold, fees.
- **P4** [Lemon Squeezy countries](https://docs.lemonsqueezy.com/help/getting-started/supported-countries) — Poland bank payouts.
- **P5** [Lemon Squeezy fees](https://docs.lemonsqueezy.com/help/getting-started/fees) — surcharges/payout.
- **P6** [Polar fees](https://polar.sh/docs/merchant-of-record/fees) — current tiers, legacy cutoff, surcharges/payout.
- **P7** [Polar supported countries](https://polar.sh/docs/merchant-of-record/supported-countries) — Poland/Connect Express.
- **P8** [FastSpring pricing](https://fastspring.com/pricing/) — quote/Poland HQ form.
- **P9** [Stripe PL Payments](https://stripe.com/pl/pricing) — card fees/FX.
- **P10** [Stripe PL Billing](https://stripe.com/pl/billing/pricing) — 0.7%.
- **P11** [Stripe PL Tax](https://stripe.com/pl/tax/pricing) — Basic vs. Complete.
- **P12** [Biznes.gov faktury VAT](https://www.biznes.gov.pl/pl/portal/00239) — B2C request/deadlines.
- **P13** [MF zakres obowiązkowego KSeF](https://ksef.podatki.gov.pl/informacje-ogolne-ksef-20/zakres-obowiazkowego-ksef/) — 2026 dates/exclusions.
- **P14** [Lemon Squeezy 2026 update](https://www.lemonsqueezy.com/blog/2026-update) — January 2026 status/migration intent.
- **P15** [FastSpring classic payout methods](https://fastspring.com/docs/classic/available-payment-methods/) — Poland ACH, search-only/legacy; not current contract proof.
- **P16** [European Commission OSS](https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en) — €10000/quarterly/domestic VAT.

### IAP i aktualny spór

- **I1** [Fenwick, Ninth Circuit Epic v Apple](https://www.fenwick.com/insights/publications/ninth-circuit-largely-upholds-ruling-in-epic-v-apple) — 22.12.2025 analysis, remand fees.
- **I2** [Supreme Court official docket 25-1311](https://www.supremecourt.gov/search.aspx?filename=/docket/docketfiles/html/public/25-1311.html) — cert/briefs/argument 11.01.2027.
- **I3** [Apple Apps in the EU](https://developer.apple.com/support/apps-in-the-eu/) — terms from 01.10.2026, fees/reporting.
- **I4** [Todoist set up Pro](https://www.todoist.com/help/account-and-billing/plans/set-up-a-todoist-pro-subscription-PLxdCDaH9) — iOS steps/web prices/double billing warning.
- **I5** [Linear billing docs](https://linear.app/docs/billing-and-plans) — billing location.
- **I6** [Linear Mobile US App Store](https://apps.apple.com/us/app/linear-mobile/id1645587184) — Free/existing account.
- **I7** [Notion plan changes](https://www.notion.com/help/upgrade-or-downgrade-your-plan) — mobile Plus/IAP restrictions.
- **I8** [Todoist US App Store](https://apps.apple.com/us/app/todoist-to-do-list-calendar/id572688855) — listing only in search; not used as proof of current paywall.

## Detailed material / open questions

- Potwierdzić umowne EU residency backupów/logów/support access oraz Fly Managed Postgres PITR retention; przeprowadzić pomiar kosztu i restore drill.
- Domknąć wskazane UNVERIFIED w macierzy BYO, przede wszystkim health endpoints, zakresy PG, Immich S3 i Vaultwarden build-feature S3.
- Prawnik powinien sprawdzić licencje zależności klientów Apple i aktualne umowy; księgowa kontrakt MoR, dokumenty i KSeF rozrachunku spółka–MoR.
- Sprawdzić aktualny remand fee USA i Attachment 14 przed submission; bieżące paywalle/CTA Todoist, Linear i Notion wymagają oględzin aplikacji w konkretnych storefrontach.
