# ADR-0007: Fractional rank keys instead of contiguous integer positions (D7)

Status: Accepted 2026-11-18, M0

Amends: the foundation's ordering model — a contiguous, 0-based integer
`position` per column, rewritten on every move, under last-write-wins —
[architecture.md §Data conventions](../foundation/architecture.md#data-conventions)
(the `cards` row shape in the invariant placement matrix and the concurrency
rule) and the index-clamping requirement in
[ADR-0005 §Decision](../foundation/decisions/0005-client-application-state.md#decision).

Divergence: D7 of [PRD §11.2](../PRD.md)

## Context and why

The foundation's boards order cards with integer positions and rewrite the
column on every move. That is fine at the demo's scale, with one human dragging
cards. Taskoid has several agents and a human reordering the same lists at once:

- a move rewrites every row after the insertion point, so two concurrent moves
  conflict on rows neither of them meant to touch, and last-write-wins loses one
  of them;
- every rewritten row is an audit event (ADR-0005) and a change-feed entry
  (ADR-0002), so one drag would flood the feed;
- a client index (`toIndex`) is only meaningful against the list the client saw,
  which is why ADR-0005 had to require clamping.

R07 recommends fractional keys with anchor-based moves
[R07 Recommendation C](../research/07-views-methodologies-and-filters.md).

## Decision

1. Order lives in `task_orders(orderingScopeId, taskId, rank)`, with `rank` as
   text under byte-order collation (`COLLATE "C"`) and unique per scope.
   Sections use the same key scheme.
2. Clients send anchors, never indices: `{before?: tsk_…, after?: tsk_…}`. The
   server computes the key with `generateKeyBetween` semantics.
3. The grouping change (status, section, project) and the new rank are written
   in one statement; a unique-key collision is retried with a fresh key.
4. A move touches one row, so it produces one audit event and one change.
5. Ranks are opaque to clients; no client does arithmetic on them.

## Consequences

- The demo `cards` aggregate keeps integer positions until the exemplar boards
  are retired; new Taskoid aggregates use ranks only.
- Keys grow when many inserts land in one gap; a rebalance job is a named
  follow-up if measured key length warrants it.

## Enforcement

| Milestone | Enforcer |
|---|---|
| M0 | Nothing changes: no Taskoid ordering exists yet, and the demo boards keep their position checks. |
| M1 (US-013) | Domain property tests: a generated key sorts strictly between its anchors and is never equal to either. DB invariant per the foundation's placement matrix: a unique `(orderingScopeId, rank)` index and a `CHECK` on the rank alphabet. An integration test runs two concurrent moves into one gap and expects two distinct ranks. A contract test asserts that no move input accepts a numeric position or index. |

US-009–010 (m1-06): statusy i sekcje używają bezbibliotecznych kluczy base-62.
Klucz nie kończy się zerem alfabetu, dzięki czemu między poprawnymi granicami
zawsze istnieje kolejny klucz. Test właściwości obejmuje 24 000 deterministycznych
wstawień i skrajne zagęszczenia. Kolumny mają `COLLATE "C"`, CHECK alfabetu
i unikalny `(project_id, rank)` dla nieusuniętych wierszy. Kursor tych kolekcji
niesie rank i identyfikator; projektów — datę utworzenia i identyfikator.
Rewizja katalogu workspace jest blokowana i porównywana w tej samej instrukcji
co zapis encji, audyt i receipt. Nieaktualna rewizja lub kolizja ranku powoduje
ponowne planowanie (najwyżej cztery próby), nie powtórzenie starego zapisu.

Dopisanie na krańcu zwiększa lub zmniejsza część całkowitą o zmiennej długości;
część ułamkowa służy wstawianiu pomiędzy kotwice. Test wykonuje po 10 000
wstawień na obu krańcach, także od rang zapisanych przez wcześniejsze migracje.
Nie ma migracji istniejących rang ani zmiany ich kolejności. Porównania SQL
kursora projektu obcinają datę do milisekund tak samo jak serializacja daty.

## US-013: domyślny porządek zadań (m1-08)

Domyślny scope to projekt: pozostaje `tasks.rank` z istniejącym unikalnym
indeksem `(project_id, rank)`, `COLLATE "C"` i CHECK alfabetu. Osobne
`task_orders` będzie potrzebne dopiero przy dodatkowych scope'ach widoków.
PATCH zapisuje pola grupujące i rank w tym samym UPSERT, w tym samym execute
co audyt, receipt i rewizję katalogu. Kolizja ranku lub rewizji powoduje
ponowny odczyt i planowanie; limit 128 prób obejmuje falę 50 ruchów. Test
PostgreSQL uruchamia równocześnie pięciu klientów po dziesięć ruchów.

`position.before` znaczy „umieść przed wskazanym zadaniem”, `position.after`
— „za wskazanym zadaniem”; obie kotwice muszą należeć do projektu docelowego.
Dwa równoległe ruchy w tę samą lukę zachowują różne rangi. Kolejność ruchów
na tym samym zadaniu rozstrzyga ostatni skuteczny zapis.

Decyzje podjęte za Ciebie: pozostawienie `tasks.rank` dla scope'u projektu
(cofnij rank w tabeli zadań). Przy przenoszeniu projektu bez `statusId`
wybierany jest aktywny default tej samej kategorii, a gdy go nie ma — pierwszy
aktywny status tej kategorii według rank. Brak kategorii odrzuca cały ruch.
Sekcja bez jawnego `sectionId` jest czyszczona; podzadania zachowują drzewo,
zmieniają projekt, status zgodnie z kategorią, ref i rank w jednej transakcji
(cofnij mapowanie statusu przy zmianie projektu). Podzadanie przenoszone bez
rodzica wymaga jawnego `parentId: null` albo wskazania nowego rodzica.
Korzeń ma głębokość 0; dopuszczalne są cztery krawędzie w dół
(cofnij głębokość podzadań liczoną od zera).

Założenie PRD §23: Q9 ★A — sześć domyślnych statusów, bez nowej zmiany
konfiguracji projektu. Cofnij założenie Q9 dla m1-08.

## Korekta granic katalogu (m1-08 review)

Status i sekcja przyjmują teraz `position: {before?, after?}` o tej samej
semantyce co zadanie. CLI tłumaczy `--before` i `--after` na ten obiekt.
Starsze pola katalogu na najwyższym poziomie pozostają zgodne: `before`
wyznacza dolną granicę, `after` górną. OpenAPI oznacza je jako deprecated;
nie wolno łączyć ich z `position`. Wewnętrzne nazwy to `lower` i `upper`.
To jawna migracja CLI na jednoznaczne pole, nie odwrócenie starego API.
Puste `position: {}` oznacza przeniesienie na koniec. Pusty PATCH i puste
operatory etykiet są odrzucane bez nowej wersji i audytu.

Decyzje podjęte za Ciebie: zgodność starszych granic API z migracją CLI na
`position` (cofnij migrację kotwic CLI); jawny pusty `position` jako koniec
listy i odrzucenie pustych operatorów etykiet (cofnij semantykę pustych zmian).
`reopen` preferuje `unstarted`, a bez niego nieterminalny default, następnie
pierwszy aktywny status nieterminalny według rank
(cofnij fallback statusu reopen). `cascade` jest dostępne tylko podczas
rzeczywistego przejścia rodzica do Completed, zgodnie z PRD §6.5.
