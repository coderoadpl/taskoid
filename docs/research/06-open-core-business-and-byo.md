# Open-core licensing, hosted-plan pricing, payments for a Polish company, and bring-your-own database/storage conventions

Data dostępu wszystkich źródeł: **2026-11-09**. Model jednostki: **gpt-6.1-sol**. Dokument badawczy wejściowy do PRD; nie jest opinią prawną ani podatkową.

**Status: PARTIAL.** Badanie zatrzymano zgodnie z regułą jednostki po odpowiedzi `HTTP 429 Too Many Requests` przy pobieraniu tekstu AGPL z GNU. Dokładny komunikat: `The server returned HTTP 429 Too Many Requests. Retry-After: 4`. To odpowiedź witryny źródłowej, nie potwierdzony limit planu/modelu. Nie ponawiano kwerend po tym zdarzeniu. Szczególnie nieukończone są porównanie infrastruktury, wzorce BYO oraz analiza dystrybucji GPL w App Store. Rekomendacje projektowe poniżej są wyraźnie oddzielone od ustaleń źródłowych.

## Summary (10–20 bullet key findings, each with a source reference)

1. Hipoteza „Cal.com, Twenty, Formbricks i Documenso = MIT/Apache + komercyjne `/ee`” nie jest poprawnym opisem całej grupy. Pobrany główny `LICENSE` Cal.com zawiera MIT; Twenty ma AGPLv3 z wyjątkami MIT i Enterprise, a Formbricks oraz Documenso opisują rdzeń AGPL. Nie należy przypisywać licencji na podstawie kategorii „open core”. [20–23]
2. Twenty ma istotny precedens dla agent-native: jawny wyjątek dla aplikacji używających REST/GraphQL, webhooków i SDK; samo użycie interfejsów nie wymusza licencji AGPL aplikacji integrującej. [22]
3. FSL-1.1 to **Fair Source, nie obecne Open Source**; każda wersja po dwóch latach uzyskuje dodatkową licencję MIT albo Apache-2.0. Zakaz `Competing Use` obejmuje komercyjny zamiennik i zasadniczo podobną funkcjonalność. Nie rekomenduję FSL przy obietnicy produktu open-source. [25–26]
4. Rekomenduję AGPL-3.0-only dla serwera, Apache-2.0 dla współdzielonej biblioteki domenowej/SDK i własnych aplikacji, a oddzielne komercyjne moduły wyłącznie dla operacji hostingu. To decyzja projektowa oparta na rozdzieleniu obowiązków i precedensie Twenty; nie zweryfikowana opinia o zgodności konkretnego pakietu iOS. [22,24,37]
5. Todoist Pro kosztuje **$7/mies. albo $60/rok**; TickTick pokazuje **$49.99/rok**, bez odrębnej miesięcznej ceny w pobranej stronie. [1–2]
6. Vikunja Cloud Personal kosztuje **€4/mies. albo €40/rok** i obejmuje hosting z aktualizacjami oraz backupami; self-host jest bez opłaty licencyjnej. To najbliższy zweryfikowany punkt odniesienia dla „płać za wygodę”. [8–9]
7. Proponuję Taskoid Hosted **$6/mies. lub $48/rok** jako cenę bazową przed właściwą lokalizacją podatkową; brak rozliczania każdego tokena agenta jako miejsca użytkownika. To rekomendacja, nie cena rynkowa Taskoid. Punkt odniesienia: Todoist, TickTick, Vikunja. [1–2,9]
8. Sunsama **$22/mies. lub $204/rok** i Akiflow **$34/mies. lub promocyjnie $228/rok** reprezentują inny, premium segment planowania dnia; nie powinny wyznaczać ceny początkowej Taskoid. [12,14]
9. Paddle podaje **5% + 50¢** za transakcję Checkout i zachęca do indywidualnej wyceny produktów poniżej $10; rekomenduję ten MoR jako pierwszy wariant do oceny onboardingowej dla polskiej spółki. Akceptacja polskiej spółki wymaga jeszcze weryfikacji. [28]
10. Lemon Squeezy dolicza do **5% + $0.50** m.in. **0.5% za subskrypcję, 1.5% za transakcję międzynarodową i 1.5% za PayPal**; dla rachunku bankowego poza USA dokumentuje **1% opłaty wypłatowej**. To nie jest uniwersalne „5% all-in”. [29–30]
11. Lemon Squeezy w aktualizacji z 28.01.2026 potwierdza działanie i budowę Stripe Managed Payments, przyznając wolniejszy support i rzadsze aktualizacje. Nie podaje daty zamknięcia ani gwarantowanej daty migracji. [31]
12. Stripe Polska: standardowa karta EOG **1.5% + 1 zł**, Billing **0.7%**, Tax Basic przez Checkout/Billing **0.5%**. Stripe Tax Basic nie oznacza automatycznie rejestracji i składania deklaracji. [34–36]
13. Dla bezpośredniej sprzedaży B2C e-usług polskiej spółki próg **€10 000** jest łączny dla kwalifikowanych transgranicznych dostaw; Union OSS jest kwartalny, a sprzedaż krajowa pozostaje w krajowym rozliczeniu. Faktury B2C w KSeF są dobrowolne. [39–40]
14. Task manager nie jest „reader app”: lista Apple obejmuje magazyny, gazety, książki, audio, muzykę i wideo. Ogólna reguła multiplatform wymaga dostępności tych samych uprawnień również w IAP. Wyjątku dla darmowego companion nie należy bez dodatkowej interpretacji rozciągać na task manager. [37]
15. Apple dopuszcza CTA/linki zakupowe w amerykańskim storefront bez entitlement. Aktualna strona UE opisuje nowe warunki od **01.10.2026**, a nie dawny zestaw opłat z 2025 r.: link-out **15% / 10% obniżone**, okno **7 dni**. Reguły trzeba ponownie sprawdzić przed premierą. [37–38]
16. BYO Postgres + S3/local disk oraz Vercel Pro + zarządzany Postgres są poniżej propozycjami architektury, nie zakończonym porównaniem dostawców. Kwoty hostingu, regiony, retencja backupów, wersje baz i minima sprzętowe pozostają **UNVERIFIED** po przerwaniu badania. Brakującej części nie zastąpiono danymi z pamięci. [41 — przyczyna zatrzymania]

## Findings (detailed, grouped by question; exact names/numbers; URL + access date per fact)

### 1. Licencje, konkurencja, wkład społeczności i App Store

#### Ustalenia o konkretnych projektach

| Projekt | Co potwierdzono teraz | Ograniczenia ustalenia | Źródło |
|---|---|---|---|
| Vikunja | Oficjalna strona: AGPLv3, bezpłatne self-hosting; Cloud płatny | Nie pobrano repozytoryjnego tekstu i wariantu `-only`/`-or-later` | [8], dostęp 2026-11-09 |
| Plane | Cennik deklaruje open source/self-hosting | Próba `makeplane/plane/master/LICENSE` zwróciła 404; **dokładna licencja core UNVERIFIED**. Nie utożsamiać produktu Cloud Pro z licencją rdzenia | [7,42], dostęp 2026-11-09 |
| Cal.com | `main/LICENSE` w pobranym adresie to standardowy MIT, copyright Cal.com, Inc. | To ustalenie o tym pliku, nie audyt całego drzewa. Nie potwierdzono aktualnych wyjątków, `/ee`, daty ewentualnych zmian ani CLA | [21], dostęp 2026-11-09 |
| Twenty | Większość AGPLv3; pliki z `/* @license Enterprise */` komercyjne; wyszczególnione pakiety MIT; wyjątek dla integracji przez Application Interfaces | Warunki Enterprise zależą również od osobnego regulaminu. Nie sprawdzono CLA | [22], dostęp 2026-11-09 |
| Formbricks | Core AGPLv3; komercyjne `/apps/web/modules/ee`; kod EE w obrazach Docker, aktywacja kluczem | Marketingowa tabela „private forks not allowed” nie zastępuje wykładni AGPL; nie stosować jej do prywatnych, niewystawianych zmian bez analizy tekstu licencji | [20], dostęp 2026-11-09 |
| Documenso | Community AGPL-3.0; Enterprise komercyjny, bez wymogu ujawniania modyfikacji zgodnie z opisem produktu | Pobrana strona nie daje kompletnego kontraktu EE; nie potwierdzono wszystkich granic API vs linking | [23], dostęp 2026-11-09 |
| GitButler | Wynik wyszukania oficjalnego repo wskazuje `FSL-1.1-MIT` | Nie pobrano pliku repo po 429; traktować jako **potwierdzenie wyszukiwarkowe, niższa pewność** | [27], dostęp 2026-11-09 |
| Sentry | FSL ma oficjalne źródła/template w organizacji getsentry | Aktualny plik licencji Sentry i dokładny wariant **UNVERIFIED**; samo autorstwo FSL nie dowodzi licencji każdego repo Sentry | [25–26], dostęp 2026-11-09 |

Twenty wymienia pakiety MIT: CLI, `twenty-sdk`, `twenty-client-sdk`, `create-twenty-app`, `twenty-shared`, `twenty-ui` i aplikacje w `packages/twenty-apps`. Wyjątek AGPL §7 obejmuje aplikacje używające wyłącznie „Application Interfaces”: REST/GraphQL, webhooki, formaty manifestów, logic functions, front components i SDK. Nie obejmuje zmian samego Twenty. Enterprise: produkcja wymaga ważnej subskrypcji na odpowiednią liczbę hostów i miejsc; rozwój/testy dozwolone bez subskrypcji, z dalszymi ograniczeniami komercyjnej licencji. [22], dostęp 2026-11-09.

#### Porównanie opcji licencyjnych

| Opcja | Co może konkurent | Obowiązki / granice | Ocena dla Taskoid |
|---|---|---|---|
| MIT | Używać, kopiować, modyfikować, dystrybuować, sublicencjonować i sprzedawać; tekst nie zakazuje konkurencyjnej usługi | Zachować copyright i permission notice w kopiach/istotnych częściach; disclaimer | Prosta opcja dla aplikacji/SDK; nie daje ochrony przed zamkniętym forkiem. Ustalenie z pobranego tekstu MIT [21] |
| Apache-2.0 | Tworzyć i sprzedawać również własne pochodne wersje; brak zakazu konkurencyjnego SaaS w pobranym tekście | Kopia licencji; oznaczenie zmienionych plików; zachowanie istotnych notices i NOTICE, jeśli istnieje; jawny grant patentowy z klauzulą zakończenia przy pozwie patentowym; brak ogólnego grantu znaków towarowych | Preferowana dla shared core/SDK/klientów z powodu patentów i jasnej redystrybucji [24] |
| AGPL-3.0 | Roboczo: nie traktować AGPL jako zakazu konkurencyjnego hostingu; jest licencją copyleft, nie non-compete | Bezpośredni tekst GNU niedostępny po 429. Dokładny zakres §13 i Corresponding Source, copyleft przy łączeniu, wyjątki App Store **UNVERIFIED** w tej jednostce. Nie twierdzić, że każda prywatna zmiana albo klient HTTP automatycznie musi być publiczny | Rekomendowany dla serwera, ale wymaga zamknięcia kontroli prawnej tekstu przed wydaniem. Precedensy [8,20,22–23]; nie pełna weryfikacja [41] |
| FSL-1.1-ALv2 / FSL-1.1-MIT | Dozwolony cel inny niż `Competing Use`; m.in. użytek wewnętrzny, niekomercyjna edukacja/badania i usługi profesjonalne dla innego licencjobiorcy. Komercyjny zamiennik/prawie ta sama funkcjonalność ograniczone | Dodatkowy MIT lub Apache-2.0 po drugiej rocznicy udostępnienia **konkretnej wersji**; nie „cała firma staje się open source po dwóch latach” | Odrzucona przy deklaracji open-source. Możliwa tylko po świadomej zmianie obietnicy na Fair Source [25–26] |
| BSL/BUSL-1.1 | **UNVERIFIED**: nie pobrano pierwotnego tekstu ani konkretnego Additional Use Grant | Nie zakładać identycznych praw w projektach używających tej samej nazwy; dokładna data zmiany i grant wymagają sprawdzenia | Nie rekomenduję bez pełnej analizy konkretnego tekstu |
| ELv2 | **UNVERIFIED**: nie pobrano tekstu Elastic License 2.0 | Brak źródłowej weryfikacji ograniczeń managed service, obchodzenia kluczy i notices w tej jednostce | Nie rekomenduję dla produktu określanego jako open-source |
| SSPL | **UNVERIFIED**: nie pobrano tekstu ani interpretacji service-source obligations | Nie utożsamiać z AGPL ani zakładać, że wystarczy opublikować tylko poprawki serwera | Odrzucona do czasu analizy; zbyt niejasne zobowiązania dla obecnego PRD |
| Permissive core + komercyjne `/ee` | Uprawnienia do core nie dają automatycznie praw do EE; konkurent może korzystać z core w granicach MIT/Apache | Separacja plików/pakietów i jawny scope licencji. Aktualne zbadane precedensy Twenty/Formbricks to głównie **AGPL + EE**, nie dowód na MIT + EE | Alternatywa dla AGPL server, gdy dystrybucja/integracje mają pierwszeństwo przed wzajemnością [20,22] |

**CLA / dual licensing.** Nie zbadano aktualnych CLA żadnego z wymienionych projektów. Projektowo: od pierwszego PR jasno ustalić prawa wkładowe, jeśli Taskoid ma oferować alternatywną komercyjną licencję na kod przyjęty od innych autorów. Sam nagłówek `CLA` ani DCO nie jest dowodem przyznania praw do relicencjonowania; konieczna analiza konkretnego grantu. Proponowany mechanizm to jasno opisany, nieekskluzywny grant potrzebny do publikowania pod licencją społecznościową i alternatywną komercyjną, nie niejasne „oddanie praw”. To rekomendacja do zatwierdzenia przez prawnika, **nie zweryfikowana konstrukcja prawna**. Apache §5 opisuje domyślne warunki wkładu, lecz nie jest kompletnym wzorcem osobnego CLA. [24], dostęp 2026-11-09.

**iOS App Store / GPL.** Nie ukończono źródłowej analizy konfliktów GPL/AGPL z warunkami dystrybucji Apple, DRM i dodatkowymi ograniczeniami. Nie potwierdzono sposobu działania **Bitwarden, Nextcloud ani Element**, ich aktualnych wyjątków/dual licensing ani licencji wszystkich komponentów mobilnych. Obecność podobnej aplikacji w App Store nie stanowi dowodu, że dowolna aplikacja AGPL jest zgodna. Nie wciągać kodu serwerowego AGPL do binarnego klienta przed ustaleniem praw. Rekomendacja rozdzielnych Apache klientów zmniejsza ten konkretny obszar niepewności, ale nie zastępuje audytu zależności i App Store EULA. [37] dotyczy reguł płatności, **nie** dowodzi zgodności licencyjnej.

### 2. Cenniki hostowanych aplikacji i monetyzacja wygody

Ceny są stanem treści pozyskanej 2026-11-09, a nie ofertą handlową Taskoid. Nie przeliczano USD na PLN po kursie z pamięci. Brak cen lokalnych oznacza brak w pobranej stronie, nie brak na całym rynku. „Miesięcznie przy płatności rocznej” to nie to samo co subskrypcja opłacana co miesiąc. Nie wyliczano brakujących cen z marketingowego procentu rabatu.

| Produkt | Płatność miesięczna | Płatność roczna / jednorazowa | Waluta lokalna / uwagi | Źródło |
|---|---:|---:|---|---|
| Todoist Pro | $7 | $60/rok = $5/mies. | Strona USD; PLN/EUR nie pokazano | [1] |
| TickTick Premium | **UNVERIFIED** | $49.99/rok | „less than US$4.17/month” to ekwiwalent roczny, nie osobny plan miesięczny | [2] |
| Things 3 Mac | Nie dotyczy | $49.99 jednorazowo, wynik indeksu App Store | Oficjalne strony producenta nie zwróciły kwoty; niższa pewność niż bezpośrednio pobrany cennik | [3–5] |
| Things 3 iPhone/Watch | Nie dotyczy | **UNVERIFIED** | Wyszukiwanie źródeł wtórnych podaje $9.99, ale nie sprawdzono listingów Apple; nie przyjmować jako zatwierdzone | [3–5] |
| Things 3 iPad | Nie dotyczy | **UNVERIFIED** | Źródła wtórne podają $19.99; nie sprawdzono listingów Apple | [3–5] |
| Linear Basic | **UNVERIFIED** | $10/użytk./mies. przy płatności rocznej; arytmetycznie $120/użytk./rok | Pobrana strona nie pokazała odrębnej miesięcznej stawki | [6] |
| Linear Business | **UNVERIFIED** | $16/użytk./mies. rocznie; $192/użytk./rok, wyliczenie | Nie przepisywać $16 jako ceny bez zobowiązania rocznego | [6] |
| Plane Cloud Pro | $8/użytk. | $6/użytk./mies. rocznie; $72/użytk./rok, wyliczenie | 500 AI credits/seat na Cloud; free do 12 użytkowników | [7] |
| Vikunja Cloud Personal | €4 | €40/rok | Roczny ekwiwalent €3.33, wyliczenie. Nie rozstrzygnięto prezentacji podatku | [9] |
| Vikunja Cloud Family | €10 | €99/rok | Do 5 użytkowników | [9] |
| Vikunja Cloud Organization | €5/użytk. | €50/użytk./rok | Nie mylić z Personal | [9] |
| Huly Rare | $19.99/workspace | **UNVERIFIED** | Unlimited users, 100 GB storage i 100 GB video/audio traffic | [10] |
| Huly pozostałe | Common $0; Epic $99.99; Legendary $399.99 /workspace/mies. | **UNVERIFIED** | Epic: 1 TB/500 GB; Legendary: 10 TB/2 TB; roczne ceny nie pokazane | [10] |
| Height | Brak zweryfikowanej aktualnej oferty | **UNVERIFIED** | Domena zwróciła `read ECONNRESET`. Wyszukiwanie wtórne wskazuje zakończenie 24.09.2025; brak potwierdzenia pierwotnego, nie przedstawiać historycznego planu jako obecnej oferty | [11] |
| Sunsama | $22/os. | $204/rok = $17/mies. | 14 dni trial bez karty | [12] |
| Motion | **UNVERIFIED — stan toggle** | **UNVERIFIED — stan toggle** | Widoczne Pro AI `$19/seat/mo`, Business AI `$29/seat/mo`, lecz ekstrakcja nie identyfikuje stanu monthly/yearly ani individual/team. Nie przypisano tych kwot do konkretnej opcji | [13] |
| Akiflow Pro | $34 | Promocyjne $228/rok = $19/mies. | Jawnie oznaczyć promocję, nie gwarantowaną cenę odnowienia | [14] |
| Amie | **UNVERIFIED** | **UNVERIFIED** | Plany Pro/Business, 7 dni trial, „20% off yearly”; ceny nie wyrenderowały się | [15] |
| Notion Plus | **UNVERIFIED — stan toggle** | **UNVERIFIED — stan toggle** | Strona pokazała **€9.50/member/month**, ale nie pełną parę monthly/yearly. USD nie pokazano | [16] |
| Superlist Basic | **UNVERIFIED — stan toggle** | $59/rok; na karcie $5/mies. | Nie traktować $5 jako zweryfikowanej ceny miesiąc-do-miesiąca. To spójne z zaokrąglonym ekwiwalentem rocznym | [17] |
| Superlist Super | **UNVERIFIED — stan toggle** | $249/rok; na karcie $21/mies. | Ten sam problem ekstrakcji toggle; nie wyprowadzono miesięcznej ceny z „-20%” | [17] |
| Structured Pro | **UNVERIFIED** | **UNVERIFIED** | `/pricing` 404. Wyniki wtórne wskazują $6.99/mies., $29.99/rok, $99.99 lifetime, ale listing ma wiele legacy tiers; nie potwierdzono aktualnego paywall | [18,43] |
| Godspeed | **UNVERIFIED** | **UNVERIFIED** | Oficjalna strona zwróciła tylko nazwę. Wtórnie $6/mies. i $149 z ograniczonym okresem aktualizacji, lecz brak pierwotnego potwierdzenia; nie nazywać „lifetime” | [19] |

#### „Self-host free, pay for convenience”

**Potwierdzone:** Vikunja deklaruje darmowe AGPL self-hosting, a Cloud sprzedaje automatyczne aktualizacje, backupy i brak utrzymania; deklaruje hosting w UE. Cennik wskazuje również osobny płatny add-on Pro dla self-host, będący w private beta. Nie zakładać, że cały przyszły katalog funkcji pozostanie darmowy. [8–9], dostęp 2026-11-09.

**Formbricks/Documenso:** potwierdzony komercyjny zakres EE oznacza nie tylko zapłatę za hosting; dochodzą funkcje lub alternatywne prawa do kodu. To inny model niż „cały produkt darmowy, płatny jedynie operator”. [20,23], dostęp 2026-11-09.

**Bitwarden, Ente, Immich/FUTO, Plausible, Umami, Cal.com:** nie ukończono bieżących porównań cen i zakresów. Hosting, push relay, sync relay, backupy, AI, wsparcie i prawa licencyjne są **UNVERIFIED dla każdego z tych projektów**. W szczególności nie twierdzić bez sprawdzenia, że płatność za Immich kupuje zamknięte funkcje, że relay jest płatny, albo że plan self-host Cal.com odpowiada bieżącemu MIT w głównym pliku. Pozyskany plik Cal.com [21] nie jest cennikiem usług.

### 3. Płatności polskiej sp. z o.o., VAT i Apple

#### MoR kontra operator płatności

| Dostawca | Bieżąca publiczna stawka | Dodatki i zakres | Weryfikacja polskiej spółki |
|---|---|---|---|
| Paddle | **5% + 50¢/Checkout transaction**, brak miesięcznego abonamentu | MoR: pobór/rozliczanie podatków, subskrypcje, fraud, chargebacks, billing support. Dla produktu < $10: indywidualna oferta, brak publicznej niższej stawki | **UNVERIFIED** lista krajów i wymagania onboardingu [28] |
| Lemon Squeezy | **5% + $0.50** | +1.5% international, +1.5% PayPal, +0.5% subscription. Poza-US rachunek bankowy: 1% payout; PayPal poza US: 3%, max $30. Przykładowe international PayPal subscription: 8.5% + $0.50 przed payout fee | **UNVERIFIED** onboarding Polski [29–30] |
| Polar Starter | **$0/mies. + 5% + $0.50** | +1.5% non-US cards. Brak odrębnej subscription fee w obecnych planach | **UNVERIFIED** Polska i settlement [32] |
| Polar Pro | **$20/mies. + 3.8% + $0.40** | Growth $100 + 3.6% + $0.35; Scale $400 + 3.4% + $0.30; non-US dodatek pozostaje | **UNVERIFIED** Polska i settlement [32] |
| FastSpring | **Custom quote** | Flat-rate revenue sharing zależny od transakcji i wolumenu; MoR pobiera/odprowadza VAT/sales tax; brak publicznej uniwersalnej stawki | **UNVERIFIED** Polska i warunki oferty [33] |
| Stripe Payments + Billing + Tax Basic | Dla standardowej karty EOG: **1.5% + 1 zł + 0.7% Billing + 0.5% Tax no-code** | Spółka pozostaje sprzedawcą. Nie jest to automatycznie MoR; Tax Basic nie obejmuje registration/filing | Dostępny polski cennik; kwalifikacja konkretnej spółki nadal wymaga KYC [34–36] |

Polar ma również historyczną taryfę Early Member dla organizacji sprzed 27.05.2026: 4% + 40¢ oraz 0.5% subscription, z utratą tej taryfy po przejściu na płatny plan. Nie ma zastosowania do nowej organizacji Taskoid. Udokumentowane opłaty payout: $2 za miesiąc z aktywną wypłatą, 0.25% + $0.25/payout, cross-border conversion 0.25% w UE do 1% poza nią; disputes $15 niezależnie od wyniku; fee pierwotnej płatności nie jest zwracane przy refundzie. [32], dostęp 2026-11-09. Nie powtarzam marketingowych progów break-even Polar bez wskazania liczby i kwoty transakcji — stałe centy mają istotny wpływ.

Stripe Payments Polska: premium EOG 1.9% + 1 zł, UK 2.5% + 1 zł, inne międzynarodowe 3.25% + 1 zł; dodatkowe 2% przy wymaganej konwersji w opisanych transakcjach UK/international. BLIK 1.6% + 1 zł, Przelewy24 1.9% + 1 zł. Dostępność danej metody dla **automatycznych odnowień subskrypcji** nie została sprawdzona; nie utożsamiać obsługi checkout jednorazowego z recurring mandate. [34], dostęp 2026-11-09.

Billing pay-as-you-go to 0.7% Billing volume. Tax Basic no-code to 0.5% per transaction. Alternatywne Tax API: 2 zł/transaction z 10 calculation calls, potem 0.20 zł/call. Tax Complete startuje od 360 zł/mies. z rocznym kontraktem; początkowy zakres 2 registrations/rok, 200 transactions/mies., 2000 calculation calls/mies., 4 filings/rok. Oficjalna strona wymienia bezpośrednie filing dla EU **non-Union OSS**, a nie automatycznie Union OSS polskiej spółki. Partner fees mogą dojść osobno. [35–36], dostęp 2026-11-09.

**Lemon Squeezy po przejęciu:** wpis z 28.01.2026 oraz powiązany komunikat potwierdzają przejęcie przez Stripe w 2024 r. (komunikat 26.07.2024). Zespół buduje Stripe Managed Payments; wpis opisuje invite/waitlist oraz 35+ krajów i zamiar łatwej migracji. To nie dowód stanu dostępności Managed Payments w listopadzie ani jego bieżących cen. Nie opieram decyzji na niepobranych wtórnych doniesieniach o GA. Brak daty zamknięcia Lemon Squeezy we wpisie nie oznacza gwarancji dalszej działalności. [31], dostęp 2026-11-09.

#### VAT OSS i polscy klienci

- Dla kwalifikowanych B2C TBE/e-services i wewnątrzunijnej sprzedaży na odległość próg **€10 000 bez VAT** jest wspólny, nie na kraj i nie osobno na towary/usługi. Dotyczy warunków obejmujących ustanowienie dostawcy w jednym państwie UE oraz nieprzekroczenie progu w bieżącym i poprzednim roku. Poniżej progu może obowiązywać kraj dostawcy; dobrowolny wybór kraju konsumenta wiąże przez dwa lata kalendarzowe. [39], dostęp 2026-11-09.
- Po przekroczeniu stosuje się kraj konsumenta. Union OSS pozwala rozliczać kwalifikowaną sprzedaż w jednym państwie identyfikacji, kwartalnie. Nie zastępuje krajowej deklaracji VAT; usługi opodatkowane w kraju, w którym dostawca ma siedzibę/stałe miejsce, pozostają w rozliczeniu krajowym. [39], dostęp 2026-11-09.
- Faktury B2C w KSeF są dobrowolne również po 01.02.2026. B2B ma odrębne etapowe obowiązki; nie stosować zasady B2C do klienta kupującego na spółkę. [40], dostęp 2026-11-09.
- **UNVERIFIED:** terminy wystawienia faktury na żądanie konsumenta, obowiązek kasy fiskalnej i zwolnienia dla płatności online, stawka VAT dla konkretnej usługi, procedura polskich dokumentów wystawianych klientowi przez zagranicznego MoR, KSeF po stronie rozrachunku spółka–MoR, sprzedaż B2B reverse charge, raportowanie walut i traktowanie chargebacks. Potrzebne uzgodnienie z księgową; nie zakładać, że Stripe PDF automatycznie rozwiązuje polskie wymogi.
- Rekomendowane rozdzielenie domen: `customer entitlement` w Taskoid vs rozliczenie sprzedaży u sprzedawcy/MoR. Dokument klientowi powinien wystawiać rzeczywisty sprzedawca danej transakcji; szczegóły kontraktowe i podatkowe **do weryfikacji**, nie dublować faktur bez uzgodnienia.

#### Apple: co dotyczy task managera

**Aktualne Guidelines:**

- 3.1.1(a): dla United States storefront przyciski, linki i inne CTA do zewnętrznego zakupu nie wymagają entitlement. To reguła storefront, nie obywatelstwa ani samego adresu IP użytkownika. Pozostałe szczegóły opłat/atrybucji w USA nie zostały osobno zweryfikowane; nie utożsamiać „no entitlement” z automatycznie „zero obowiązków”. [37], dostęp 2026-11-09.
- 3.1.3(a) Reader: wyliczone są magazines, newspapers, books, audio, music, video. **Task manager nie mieści się w tej liście.** Nie planować reader entitlement dla Taskoid. [37], dostęp 2026-11-09.
- 3.1.3(b) Multiplatform: można honorować zakupy z innych platform/strony, „provided those items are also available as in-app purchases within the app”. Sam web signup nie daje ogólnego zwolnienia z IAP. [37], dostęp 2026-11-09.
- 3.1.3(f): darmowy companion płatnego narzędzia webowego wymienia VoIP, Cloud Storage, Email Services, Web Hosting; brak zakupu w aplikacji i CTA zakupu zewnętrznego. Brak podstawy, by automatycznie podciągnąć todo app pod ten wyjątek. [37], dostęp 2026-11-09.

**UE — ważna aktualizacja względem materiałów z 2025:** oficjalna strona Apple podaje aktualizację DPLA 18.08.2026 i obowiązywanie od **01.10.2026**, z zastąpieniem wcześniejszych addenda przez Attachment 14. [38], dostęp 2026-11-09.

| Kanał płatności dla App Store w UE | Standard | Obniżona stawka według strony |
|---|---:|---:|
| Apple IAP | 26% | 15% |
| Alternatywny procesor wewnątrz aplikacji | 20% | 10% |
| Oferta poza aplikacją z actionable link | 15% | 10% |

Obniżone stawki: m.in. App Store Small Business Program oraz wskazane inne programy i auto-renewable subscriptions po pierwszym roku. Linki: sprzedaż w ciągu **7 dni** od tap. Wybrane opcje płatności trzeba utrzymać **12 miesięcy**; transakcje alternatywne raportowane miesięcznie do **15 dni** po końcu miesiąca. Dla dystrybucji poza App Store strona opisuje zastąpienie CTF przez **5% Core Technology Commission**, nie opłatę od instalacji. Nie przenosić tej stawki 5% na link-out w aplikacji pobranej z App Store. [38], dostęp 2026-11-09.

**Wniosek:** Taskoid powinien projektować wspólny system uprawnień z niezależnymi providerami web MoR i StoreKit, możliwością restore purchases i obsługą różnic storefront. Propozycja bezpiecznego zakresu wydania: web checkout + IAP dla standardowej ścieżki multiplatform; linki tylko tam, gdzie są jawnie dozwolone i po zaakceptowaniu właściwych warunków. Przed submission ponownie pobrać Guidelines i kontrakt Apple; nie obiecywać „unikamy IAP, bo rejestracja na WWW”. Kompletna analiza Attachment 14, StoreKit implementacji i procesów refundów pozostaje **UNVERIFIED**.

### 4. BYO database/storage i self-hosting

**Stan badania:** nie zdążono pobrać dokumentacji konfiguracyjnej Vikunja, Plane, Umami ani Plausible. Ich aktualnych wersji PostgreSQL, obecności SQLite, dokładnych nazw zmiennych S3, automatycznych migracji ani wymagań RAM nie potwierdzono. Poniższa tabela jest **proponowanym kontraktem Taskoid**, nie ekstrakcją pól innych projektów. Żaden identyfikator z tabeli nie jest dziś zweryfikowanym polem istniejącego Taskoid.

#### Proponowany kontrakt środowiska Taskoid

| Obszar | Proponowane pole / plik | Zasada projektowa | Walidacja przed wdrożeniem |
|---|---|---|---|
| Główna baza | `DATABASE_URL` | Postgres jako jeden produkcyjny backend danych, pełny URL z TLS dla zdalnego serwera; hasło tylko w runtime secret | Parser URL, poprawne escaping, timeout, wymagania SSL, brak logowania sekretu |
| Wersje Postgres | Macierz w dokumentacji release | Jawna dolna i górna przetestowana major; nie „all supported versions” bez CI | **UNVERIFIED** konkretne major i zgodność ORM/migracji |
| Połączenia | `DATABASE_POOL_MAX`, `DATABASE_POOL_IDLE_TIMEOUT_MS` | Jawny mały pool dla małego self-hosta; dla serverless osobne zalecenia poolera | Nazwy/limity proponowane, nie benchmarkowane |
| SQLite | `DATABASE_URL=sqlite:...` tylko jeśli osobna decyzja produktowa | **Nie wdrażać na MVP**: drugi dialect, migracje, FTS i współbieżne zapisy zwiększają zakres. Ewentualnie później single-node bez HA | **UNVERIFIED** adapter i dokładna składnia; nie podawać tego jako gotowej instrukcji |
| Sterownik storage | `STORAGE_DRIVER=local|s3` | Local jako bezpłatny default single-node; S3-compatible dla hosted/multi-node | Brak cichego fallback z błędnego S3 na lokalny dysk |
| Lokalny storage | `STORAGE_LOCAL_PATH` | Persisted volume, poza obrazem kontenera; brak założenia trwałego filesystemu serverless | Restore i uprawnienia, kwoty, traversal/symlink safety |
| S3 endpoint | `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET` | Własny endpoint + jawny region/bucket; nie hardcode AWS | **UNVERIFIED** zgodność MinIO/R2/B2 i podpisy URL |
| S3 access | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Runtime secrets; w managed środowiskach preferować właściwy mechanizm tożsamości po weryfikacji SDK | Brak ekspozycji w frontendzie/logach; minimalny scope bucketu |
| S3 adresowanie | `S3_FORCE_PATH_STYLE` | Przełącznik kompatybilności, nie zgadywanie zachowania endpointu | Test obu trybów w CI/integracji |
| Publiczny adres | `APP_URL` | Jeden kanoniczny HTTPS origin do callbacków/powiadomień | Obsługa reverse proxy i allowlist origin |
| Health | `/healthz`, `/readyz` | Liveness procesu oddzielnie od readiness bazy/migracji/storage | Bez zwracania sekretów, tenant data i stack traces |
| Compose | `compose.yaml`, `.env.example` | Referencja app + Postgres + persistent volumes; storage lokalny default; opcjonalny profil S3 dev | Jawne wersje obrazów; nie `latest`; `.env.example` bez prawdziwych sekretów |
| Migracje | Jawna komenda w release/entrypoint job | Preferować osobny kontrolowany krok przed startem nowych replik; nie każda replika robiąca DDL | **UNVERIFIED** nazwa CLI i narzędzie. Lock, zgodność wsteczna, restart/retry |
| Backup danych | Runbook `pg_dump` + odtworzenie | Zrzut logiczny + spójny backup obiektów i manifest wersji; nie tylko snapshot wolumenu | Procedury i parametry poleceń **UNVERIFIED**, potrzebny test restore |
| SQLite backup | Litestream wyłącznie po wyborze SQLite | Nie obiecywać Litestream jako substytutu wielowęzłowego Postgres | Aktualna wersja, spójność, restore, RPO/RTO **UNVERIFIED** |
| Upgrade | Release notes z sekcją migration/backup | Kolejność backup → migration → app → readiness; zdefiniowany zakres downgrade | Nie obiecywać bezpiecznego rollback DDL bez testu |
| Zasoby | Osobna tabela „tested minimum” | Podać tylko wynik pomiaru przy określonej liczbie zadań/agentów/załączników | **UNVERIFIED** minimalne vCPU/RAM/dysk; brak benchmarku |

Proponowany profil pierwszej walidacji wydajnościowej: jedna aplikacja, jedna baza, mała liczba użytkowników, limitowane załączniki, burst zapisów wielu agentów; pomiar pamięci i latencji zamiast wymyślonego „minimum 512 MB”. Nie jest to potwierdzenie, że taki rozmiar wystarczy.

W szczególności pytania „dlaczego Vikunja/Plane/Umami/Plausible wybierają SQLite lub Postgres”, ich aktualne `DATABASE_URL`, resource minima, endpointy i polityki migracji pozostają **UNVERIFIED — nie pobrano dokumentacji przed zatrzymaniem**. Nie przypisuję żadnemu z nich konfiguracji z tabeli.

### 5. Hosting planu płatnego w ramach SIL-3

**SIL-3 w tej jednostce:** zastosowano warunek zadania „paid tier, separate team”. Nie odczytano pełnej doktryny projektu i nie potwierdzono dodatkowych obowiązków SIL-3. Nie wykonano żadnych operacji na kontach ani wdrożeń.

| Kandydat | Miesięczny koszt małego B2C | EU residency | Backup story | Wniosek projektowy, nie zweryfikowana oferta |
|---|---|---|---|---|
| Vercel Pro + Neon | **UNVERIFIED** opłata za team/seat, compute, transfer i bazę | **UNVERIFIED** funkcje, baza, logi, cache, support i podwykonawcy osobno | **UNVERIFIED** retencja/PITR planu Neon i export/restore | Pierwszy wariant do walidacji dla webowego TypeScript MVP; niski zakres własnego utrzymania, ale background jobs i koszt użycia muszą przejść kontrolę |
| Vercel Pro + Supabase | **UNVERIFIED** | **UNVERIFIED** region projektu i globalne usługi pomocnicze | **UNVERIFIED** backupy DB vs storage objects, PITR jako add-on | Alternatywa, jeśli Supabase Storage/Auth realnie redukują zakres; nie mieszać z wymaganiem przenośności bez adapterów |
| Fly.io | **UNVERIFIED** machines, disks, Postgres, network | **UNVERIFIED** region compute/db/replicas | **UNVERIFIED** rozróżnienie zarządzanej bazy i własnej instancji | Wariant do oceny dla stale działających workers/WebSocket, ale bez potwierdzonego bill of materials |
| Railway | **UNVERIFIED** plan + usage + egress | **UNVERIFIED** dostępne regiony i twarde gwarancje | **UNVERIFIED** backup volumes/database, retencja i odtwarzanie | Potencjalnie prostszy container hosting; nie przypisywać SLA bez źródła |
| Hetzner + Coolify/Dokku | **UNVERIFIED** VPS, IPv4, VAT, backup, offsite objects | **UNVERIFIED** region i przetwarzanie administracyjne | Wymaga zaprojektowania DB+objects+offsite restore; konkretne opcje dostawcy **UNVERIFIED** | Nie pierwszy wybór solo deva dla krytycznych danych klientów wyłącznie na podstawie taniej VM; oszczędność infrastruktury może zamienić się w obowiązek operacyjny |
| Cloudflare Workers + D1 | **UNVERIFIED** paid plan i limity CPU/queries/storage | **UNVERIFIED** locality vs prawna residency i globalne metadane | **UNVERIFIED** Time Travel/export i retencja danego planu | Nie wybierać jako głównej bazy MVP bez świadomej decyzji o odrębnym backendzie od BYO Postgres |
| Cloudflare Workers + Hyperdrive + Postgres | **UNVERIFIED** Workers + Hyperdrive + właściwa baza | **UNVERIFIED** cache/pool i region źródłowej bazy | Backup właściwej bazy trzeba ocenić osobno; nie utożsamiać proxy z backupem | Rozsądny kandydat do dalszego porównania, nie potwierdzona przewaga kosztowa |

Nie podaję orientacyjnych cen z pamięci jako „dziś”. Cały miesięczny rachunek dla małego B2C powinien objąć również bucket/egress, kolejkę/cron, email, telemetry, backup zewnętrzny, środowisko staging i operatora, nie tylko frontend. To lista kosztów do wyceny, nie potwierdzona specyfikacja któregokolwiek dostawcy.

## Comparison tables (where applicable)

Tabele szczegółowe znajdują się przy odpowiednich pytaniach, aby nie dublować liczb. Poniżej porównanie decyzyjne przekrojowe.

| Decyzja | Wariant rekomendowany | Najbliższa alternatywa | Powód wyboru / status dowodów |
|---|---|---|---|
| Server license | AGPL-3.0-only | Apache-2.0 dla wszystkiego | Wzajemność dla modyfikacji serwera zamiast non-compete; pełny tekst AGPL i App Store kontrola wymagają domknięcia [20,22–24,41] |
| Shared core, SDK, aplikacje | Apache-2.0 | MIT | Jawne prawa patentowe; nie zaciągać zobowiązań serwera do aplikacji/integracji [24] |
| Hosted-only | Oddzielny pakiet komercyjny | Komercyjne funkcje w core | Oddzielić billing/provisioning/fleet operations od danych i przydatności self-host. Model oparty na świadomej granicy, nie magicznym folderze [20,22] |
| Hosted cena startowa | $6/mies., $48/rok | $4/mies. lub segment $20+ | Pomiędzy prostym hostingiem Vikunja a Todoist; nie wyceniać jak AI-heavy day planner [1–2,9,12,14] |
| Web płatności | Paddle MoR, warunkowo po potwierdzeniu Polski | Stripe Payments + Billing + Tax | Mniej globalnego compliance operacyjnego na starcie; fixed fee premiuje roczną subskrypcję [28,34–39] |
| iOS płatności | Standardowe IAP + wspólne uprawnienia web | Regionalne link-outs jako pierwszy model | Task manager nie reader; różnice US/UE i aktualne opłaty nie znikają dzięki web signup [37–38] |
| BYO baza | Postgres-only w MVP | SQLite + Postgres od startu | Jeden dialect i ścieżka migracji; **propozycja**, brak ukończonego research wzorców |
| Hosting | Vercel Pro + płatny Neon, osobny team, do walidacji | Fly/Railway albo własny VPS | Preferencja ograniczenia pracy operacyjnej; **nie zatwierdzona rekomendacja kosztowa ani residency** |

## Recommendation for Taskoid (decide; give rationale and the alternatives rejected)

### A. Licencja: rzeczywisty open source i separacja pakietów

**Decyzja do PRD:** serwer w **AGPL-3.0-only**; czysta biblioteka domenowa, typy/protokół, SDK agentów i własne aplikacje web/macOS/iOS w **Apache-2.0**. Własne moduły zarządzania hostingiem — provisioning, billing integracja operatora, admin fleet, obsługa backupów wielu klientów — osobny pakiet komercyjny, bez bycia zależnością konieczną do self-host. Sam backup/export użytkownika nie powinien być płatną blokadą.

Zależności powinny iść `server -> shared` i `apps -> shared`, nie `apps -> AGPL server implementation`. Wszystkie funkcje potrzebne do użytecznego task managera, agent tokens i wszystkie deklarowane widoki powinny pozostać w bezpłatnym self-host zgodnie z obietnicą produktu. Te granice są decyzją projektową, nie ustaleniem o istniejącym repo Taskoid.

**Dlaczego nie FSL/BSL/ELv2/SSPL:** FSL jawnie nie daje obecnego Open Source i ogranicza konkurencję; dla pozostałych nie ukończono analizy tekstu. Nie zmieniam obietnicy „open-source” na „można zobaczyć kod”. **Dlaczego nie MIT/Apache dla całego serwera:** to dopuszczalna alternatywa, ale nie zapewnia założonej wzajemności. **Dlaczego nie AGPL we wszystkich aplikacjach:** niepotrzebnie rozszerza nierozwiązaną analizę dystrybucji App Store i integracji. Źródła podstawy [20–26,37,41].

Przed publikacją: pełny tekst AGPL i audyt dependency/license boundary, aktualna porada App Store, wybór CLA albo modelu bez alternatywnego relicencjonowania. Nie traktować tej rekomendacji jako gotowego legal sign-off.

### B. Cena: tani hosting, nie rachunek od każdego agenta

**Decyzja:** bazowy indywidualny Hosted **$6/mies. albo $48/rok**. Roczny rabat: $72 → $48, czyli **33⅓%**; obie wartości to propozycje, a nie odczytane ceny. Konto obejmuje osobę i jej agentów; token nie jest użytkownikiem rozliczeniowym. Jasne limity storage, uploadu, request rate i nadużyć, bez niesprawdzonych obietnic „unlimited API”. Dodatkowo płatne AI tylko jeśli Taskoid faktycznie kupuje inferencję; zewnętrzne agenty używające własnych subskrypcji nie są kosztem inferencji Taskoid.

USD jest tu tylko bazą porównawczą. **Finalna cena EUR/PLN i komunikowanie VAT są otwarte**: nie proponuję pozornej konwersji po niesprawdzonym kursie. Dla konsumenta w Polsce/UE finalny ekran i komunikację cen należy uzgodnić z obowiązującymi wymogami brutto; dokładne obowiązki konsumenckie nie były badane. Benchmark [1–2,9,12,14].

Przy headline Paddle 5% + $0.50: na $6 opłata wynosi **$0.80 = 13.33%**, a na $48 **$2.90 = 6.04%**. To **wyliczenie z cennika**, przed VAT, przeliczeniami, refundami i ewentualną indywidualną stawką. Różnica uzasadnia eksponowanie rocznej opcji, nie agresywny lock-in. [28]

### C. Płatności: MoR najpierw, ale nie „wybór konta bez weryfikacji”

**Decyzja:** Paddle jako pierwszy dostawca do kompletnej walidacji handlowej i integracyjnej; zapytać o stawkę poniżej $10 oraz potwierdzić onboarding sp. z o.o., payout PLN/EUR, faktury polskim klientom i obsługę subskrypcji. Integracja jako adapter, by stan uprawnienia nie zależał od jednej nazwy dostawcy.

**Odrzucone na start:** sam Stripe+Tax jako rzekomy globalny MoR — nim nie jest. Lemon Squeezy jako pierwszy wybór odrzucony z powodu jawnych surcharge i trwającego kierunku migracji do innego produktu, nie z powodu niepotwierdzonego zamknięcia. Polar pozostaje rezerwą po potwierdzeniu Polski i całkowitego kosztu wypłat. FastSpring wymaga oferty; brak stawki nie uzasadnia arbitralnego „droższy”. [28–36]

Na iOS StoreKit obok web MoR, wspólne entitlements, jawny provider zakupu, bez dwóch aktywnych opłat przez przypadek. Regionalne linki to późniejsza optymalizacja z read-back aktualnego regulaminu, a nie fundament uniknięcia IAP. [37–38]

### D. BYO: prosty, przenośny kontrakt

**Decyzja:** produkcyjny Postgres + storage local/S3-compatible, jedna referencja Docker Compose, readiness i jawny krok migracji. Bez SQLite na MVP. Automatyzacja backupu nie może zastępować testu restore bazy i obiektów. Tabela konfiguracyjna powyżej to specyfikacja proponowana; należy z niej dopiero zrobić testy, nie kopiować do instrukcji instalacji jako gotowy kontrakt.

### E. Hosting: wariant zarządzany, wybór warunkowy

**Decyzja architektoniczna:** najpierw wycenić i zweryfikować **Vercel Pro + płatny Neon w regionie UE, osobny team Taskoid**. Bucket S3-compatible w odpowiednim regionie jako niezależny komponent. Środowisko self-host nie zależy od SDK Vercel/Neon do logiki domenowej. Nie kupować ani wdrażać na podstawie tej jednostki.

**Dlaczego nie od razu VPS/Coolify/Dokku:** solo dev ma ograniczoną gotowość utrzymywania bazy klientów, backupów, aktualizacji i incident response; niska cena VM sama tego nie rozstrzyga. **Dlaczego nie D1 na start:** ryzyko rozjazdu z jednym backendem Postgres BYO. **Alternatywa:** jeśli długie zadania, WebSockets lub koszt platformy nie przejdą walidacji, porównać Fly/Railway z tą samą bazą i storage. To rekomendacja o kierunku minimalizacji utrzymania, **nie zweryfikowany ranking ofert**. Miesięczny koszt, twarda residency, retencja i restore pozostają warunkiem dalszej decyzji.

## Open questions / UNVERIFIED items

1. **Przerwanie badania:** GNU AGPL: `The server returned HTTP 429 Too Many Requests. Retry-After: 4`. Zgodnie z regułą jednostki zakończono kwerendy; dalszy research wymaga wznowienia. Nie zaobserwowano błędu limitu modelu/proxy, więc nie ma dowodu, że właściciel musi resetować swój plan.
2. Pełny tekst AGPL §13 i interpretacja połączeń z kodem aplikacji; aktualne BSL-1.1, ELv2, SSPL wraz z dokładnymi grantami, nazwami użytkowników i statusem OSI. Nie wolno przedstawiać powyższego jako pełnej porady licencyjnej.
3. Aktualne repozytoryjne licencje Plane i Sentry; pełna mapa wyjątków Cal.com. `makeplane/plane/master/LICENSE` 404 nie jest dowodem braku licencji.
4. iOS App Store i GPL/AGPL: Bitwarden, Nextcloud i Element, obecne teksty licencji, exceptions, CLA i kontrakty Apple. Żaden z tych case studies nie został ukończony.
5. Aktualne CLA Cal.com/Twenty/Formbricks/Documenso/Plane, zakres relicencjonowania i zalecany dokument Taskoid.
6. Ceny: TickTick monthly; Things iPhone/iPad bezpośrednio z listingów Apple; Linear monthly; Motion stan toggle; Amie ceny; Notion pełna para w USD/EUR; Superlist monthly; Structured bieżący paywall i region; Godspeed wszystkie ceny.
7. Height: dwa razy jeszcze dozwolona próba po `ECONNRESET` nie została wykonana, ponieważ późniejszy 429 globalnie zakończył badanie. Shutdown date jest tylko corroborated secondary finding, nie potwierdzonym komunikatem pierwotnym.
8. Bitwarden, Ente, Immich/FUTO, Plausible, Umami, Cal.com: bieżące ceny hosted/self-host i dokładnie płatne elementy, w tym relay, backupy, sync i AI.
9. Paddle/Polar/FastSpring/Lemon Squeezy: akceptacja polskiej spółki, warunki payout, rezerwy/holdy, kontrakt i dokumenty klienta. Lemon Squeezy → Stripe Managed Payments: dostępność i ceny w listopadzie, a nie w styczniowej zapowiedzi.
10. Polska: faktury na żądanie, kasa/zwolnienia, KSeF przy rozrachunku MoR, stawka VAT i księgowanie zagranicznego reseller. Stripe Tax bezpośredni Union OSS dla polskiej spółki nie został potwierdzony.
11. Apple: Attachment 14 pełny tekst, eligibility obniżonych stawek, reporting API, opłaty i zasady US poza samym link permission, wymagania StoreKit i refunds. Obowiązkowy kolejny check przed submission.
12. Cały źródłowy benchmark BYO Vikunja/Plane/Umami/Plausible: env fields, wersje Postgres, SQLite, S3/local, health, migration lifecycle, backup/restore, Compose i zasoby. Tabela Taskoid jest specyfikacją, nie dowodem.
13. Cały benchmark cen hostingu: Vercel Pro+Neon/Supabase, Fly, Railway, Hetzner+Coolify/Dokku, Workers+D1/Hyperdrive. Brak zweryfikowanego kosztu, EU residency i backup retention. Nie ma podstaw do deklarowania „koszt $X/mies.”.
14. Pełna doktryna SIL-3 i ewentualne dodatkowe wymagania separacji kont/zespołów, DPA i kontroli operacyjnych.
15. Finalne ceny EUR/PLN brutto, storage/API limits, RPO/RTO oraz mierzone minimum zasobów Taskoid. Nie zatwierdzono zakupów, kont, deployu ani zmian w produkcie.

## Sources (numbered list of URLs with access date)

Wszystkie daty dostępu **2026-11-09**. „Pobrane” oznacza dostępny tekst strony dla WebFetch; ekstrakcja dynamicznych toggle nie gwarantuje kompletu cen. „Wyszukiwanie” oznacza słabszą weryfikację indeksową, nie odczyt pełnego źródła. Błędy zapisano jawnie.

1. [Todoist Pricing](https://www.todoist.com/pricing) — pobrane, 2026-11-09.
2. [TickTick Upgrade](https://ticktick.com/about/upgrade) — pobrane, 2026-11-09.
3. [Things producent](https://culturedcode.com/things/) — pobrane, brak kwot, 2026-11-09.
4. [Things Pricing](https://culturedcode.com/things/pricing/) — pobrane, odsyła do lokalnych App Store bez kwot, 2026-11-09.
5. [Things 3 Mac — US App Store](https://apps.apple.com/us/app/things-3/id904280696) — oficjalny listing w wyniku WebSearch; pełnego listingu nie pobrano, 2026-11-09.
6. [Linear Pricing](https://linear.app/pricing) — pobrane, 2026-11-09.
7. [Plane Pricing](https://plane.so/pricing) — pobrane, 2026-11-09.
8. [Vikunja](https://vikunja.io/) — pobrane po przekierowaniu z `vikunja.cloud`, 2026-11-09.
9. [Vikunja Pricing](https://vikunja.io/pricing) — pobrane, 2026-11-09.
10. [Huly Pricing](https://huly.io/pricing) — pobrane, 2026-11-09.
11. [Height](https://height.app/) — błąd `read ECONNRESET`, 2026-11-09. Pomocnicze, wtórne wyniki wyszukiwania: [Shortcut](https://www.shortcut.com/blog/alternatives-to-height-app/), [Creativerly](https://www.creativerly.com/height-app-is-shutting-down/), 2026-11-09; nie zastępują komunikatu pierwotnego.
12. [Sunsama Pricing](https://www.sunsama.com/pricing) — pobrane, 2026-11-09.
13. [Motion Pricing](https://www.usemotion.com/pricing) — pobrane, nieustalony toggle state, 2026-11-09.
14. [Akiflow Pricing](https://akiflow.com/pricing) — pobrane, oferta roczna oznaczona promo, 2026-11-09.
15. [Amie Pricing](https://amie.so/pricing) — pobrane, bez wyrenderowanych kwot, 2026-11-09.
16. [Notion Pricing](https://www.notion.com/pricing) — pobrane w EUR, niepełny toggle state, 2026-11-09.
17. [Superlist Pricing](https://www.superlist.com/pricing) — pobrane, rozróżnienie monthly/yearly niepełne, 2026-11-09.
18. [Structured — US App Store](https://apps.apple.com/us/app/structured-daily-planner-todo/id1499198946) — adres źródła do dalszej weryfikacji, **nie pobrano**. Wyniki wtórne odczytane 2026-11-09: [TilTaken](https://www.tiltaken.com/articles/structured-app-lifetime-price), [Adapty](https://adapty.io/paywall-library/structured/). Kwoty nie przyjęte jako pierwotnie zweryfikowane.
19. [Godspeed](https://godspeedapp.com/) — pobrane, tylko nazwa bez cennika, 2026-11-09. Pomocniczo wynik wtórny [Webclaw](https://webclaw.io/data/startups/company/godspeedapp.com), 2026-11-09, nie przyjęty jako oficjalna oferta.
20. [Formbricks License](https://formbricks.com/docs/self-hosting/advanced/license) — pobrane, 2026-11-09.
21. [Cal.com main/LICENSE](https://raw.githubusercontent.com/calcom/cal.com/main/LICENSE) — pobrane, MIT w treści pliku, 2026-11-09. Ruchomy branch, nie commit permalink.
22. [Twenty main/LICENSE](https://raw.githubusercontent.com/twentyhq/twenty/main/LICENSE) — pobrane, AGPL/Enterprise/MIT oraz Application Exception, 2026-11-09. Ruchomy branch.
23. [Documenso Licenses](https://docs.documenso.com/docs/policies/licenses) — pobrane, 2026-11-09.
24. [Apache License 2.0](https://www.apache.org/licenses/LICENSE-2.0) — pobrane, 2026-11-09.
25. [Functional Source License](https://fsl.software/) — pobrane, 2026-11-09.
26. [FSL-1.1-ALv2 template](https://fsl.software/FSL-1.1-ALv2.template.md) — pobrane, 2026-11-09.
27. [GitButler LICENSE.md](https://github.com/gitbutlerapp/gitbutler/blob/master/LICENSE.md) i [Opening Up GitButler](https://blog.gitbutler.com/opening-up-gitbutler) — wyniki wyszukiwania oficjalnych źródeł, nie pełne pobranie pliku, 2026-11-09.
28. [Paddle Pricing](https://www.paddle.com/pricing) — pobrane, 2026-11-09.
29. [Lemon Squeezy Pricing](https://www.lemonsqueezy.com/pricing) — pobrane, 2026-11-09.
30. [Lemon Squeezy Fees](https://docs.lemonsqueezy.com/help/getting-started/fees) — pobrane, 2026-11-09.
31. [2026 Update: Lemon Squeezy + Stripe Managed Payments](https://www.lemonsqueezy.com/blog/2026-update) — pobrane, publikacja 2026-01-28, dostęp 2026-11-09. Linkowany komunikat przejęcia z datą 2024-07-26 odczytany jako informacja w stronie, bez osobnego pobrania.
32. [Polar Fees](https://polar.sh/docs/merchant-of-record/fees) — pobrane, 2026-11-09.
33. [FastSpring Pricing](https://fastspring.com/pricing/) — pobrane, 2026-11-09.
34. [Stripe Polska Pricing](https://stripe.com/pl/pricing) — pobrane, 2026-11-09.
35. [Stripe Polska Billing Pricing](https://stripe.com/pl/billing/pricing) — pobrane, 2026-11-09.
36. [Stripe Polska Tax Pricing](https://stripe.com/pl/tax/pricing) — pobrane, 2026-11-09.
37. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/) — pobrane pierwsze 100000 znaków, obejmujące sekcje 3.1; dalszej części nie czytano, 2026-11-09.
38. [Apple Changes for apps in the European Union](https://developer.apple.com/support/apps-in-the-eu/) — pobrane, opis nowych warunków od 2026-10-01, dostęp 2026-11-09.
39. [European Commission — The One Stop Shop](https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en) — pobrane, 2026-11-09.
40. [Ministerstwo Finansów — Konsumenci i osoby fizyczne](https://ksef.podatki.gov.pl/konsumenci-i-osoby-fizyczne/) — pobrane, 2026-11-09.
41. [GNU AGPLv3](https://www.gnu.org/licenses/agpl-3.0.en.html) — **nie pobrano: HTTP 429 Too Many Requests; Retry-After: 4**, 2026-11-09. Źródło przyczyny zatrzymania, nie źródło potwierdzonych szczegółów licencji.
42. [Plane master/LICENSE — próbowany adres](https://raw.githubusercontent.com/makeplane/plane/master/LICENSE) — 404, 2026-11-09; nie wyciągać wniosku o rzeczywistej licencji repo.
43. [Structured /pricing — próbowany adres](https://structured.app/pricing) — 404, 2026-11-09.
44. [Polar /pricing — próbowany adres](https://polar.sh/pricing) — 404, 2026-11-09; właściwe źródło opłat pobrano pod [32].
