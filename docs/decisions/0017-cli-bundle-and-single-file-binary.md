# ADR-0017: CLI jako bundle esbuild i pojedyncza binarka Node SEA (US-021, NFR-6)

Status: Accepted 2026-11-24, M1

Amends: [foundation architecture — Principles](../foundation/architecture.md#principles)
(pętla agenta przez CLI uruchamiane ze źródeł przez `tsx`; smoke prowadzi CLI ze źródeł).

## Kontekst

Fundament uruchamiał CLI ze źródeł TypeScript: `bin/taskoid.js` rejestrował
`tsx` w czasie działania, więc pakiet npm potrzebował `tsx` jako zależności
produkcyjnej, a każdy start kompilował źródła. PRD §8.5 wymaga jednej binarki
`taskoid` dystrybuowanej przez npm i jako pojedynczy plik wykonywalny („bun
compile albo Node SEA; wybór w M1 po pomiarze startu”), a NFR-6 stawia budżet:
`taskoid --version` < 300 ms, typowe `taskoid task list --json` < 700 ms w LAN.

## Pomiar

`pnpm run cli:bench` (skrypt `scripts/cli-startup-bench.ts`) stawia izolowaną
bazę `taskoid_cli_bench` z seedem, uruchamia prawdziwy serwer na porcie
efemerycznym, loguje się kontem demo i mierzy zimny start każdego wariantu:
jeden przebieg rozgrzewający, potem mediana z 10. Host: elitedesk-800-g5,
Node v24.22.2, linux-x64, bun 1.4.4, 2026-11-24.

| Wariant | `--version` (mediana) | `--json task list` (mediana) | NFR-6 |
|---|---:|---:|---|
| (a) obecny launcher `tsx` | 402,5 ms | 488,5 ms | nie (`--version`) |
| (b) bundle esbuild uruchamiany przez `node` | 123 ms | 232 ms | tak |
| (c) Node SEA z tego bundla | 104 ms | 209,5 ms | tak |
| (d) `bun build --compile` | 62 ms | 80,5 ms | tak |

Rozrzut próbek był mały (najwolniejsza próbka (b) 147 ms, (c) 108 ms dla
`--version`), więc smoke może asertywnie sprawdzać czasy z zapasem.

## Decyzja

1. **Pakiet npm uruchamia bundle.** `pnpm run build:cli` buduje esbuildem jeden
   plik CommonJS `packages/cli/dist/taskoid.cjs` (minifikacja, komentarze
   licencyjne na końcu pliku, shebang). `bin/taskoid.js` tylko go ładuje;
   `tsx` zniknął z zależności `@taskoid/cli`, a `files` publikuje `bin` i
   `dist`. Rozwój dalej idzie ze źródeł: `pnpm run cli` = `tsx packages/cli/src/main.ts`.
2. **Pojedynczy plik to Node SEA (c).** `pnpm run build:cli-binary` wstrzykuje ten
   sam bundle do kopii bieżącej binarki `node` (`postject`, MIT; na macOS
   z `codesign`) i zapisuje `dist/taskoid` (gitignored). Wybór (c) zamiast (d):
   spełnia NFR-6 z dużym zapasem, nie wnosi drugiego runtime'u ani zmian
   w `.github/workflows/` (CI ma już Node 24 z setup-node), a npm i binarka
   wykonują bajt w bajt ten sam bundle. Bun jest szybszy, ale wymagałby
   `setup-bun` w CI i testowania drugiego środowiska wykonawczego.
3. **Bez top-level await w `main.ts`.** Node 24 SEA uruchamia tylko skrypt
   CommonJS, więc `main.ts` eksportuje obietnicę `done` zamiast `await` na
   najwyższym poziomie.
4. **Smoke sprawdza binarkę.** `pnpm run smoke` buduje binarkę i uruchamia
   `--version`, `health --json` oraz zalogowane `task list --json`, a potem
   asertywnie sprawdza medianę z 5 zimnych startów względem budżetu NFR-6
   razy 3 (900 ms i 2100 ms) — mierzone wartości są ~4–10× poniżej tego progu.

## Konsekwencje

- Nowe devDependencies: `esbuild@0.28.1` (był już w drzewie przez `tsx`) i
  `postject@1.0.0-alpha.6`; obie przechodzą `minimumReleaseAge`, a
  `license-check` dalej obejmuje tylko produkcyjne zależności pakietów Apache.
- Binarka jest per platforma (kopiuje bieżące `node`); wydania wieloplatformowe
  zbuduje job wydania w M8 na każdym systemie docelowym.
- Złote testy CLI (NFR-17) uruchamiają ten sam bundle przeciw serwerowi
  z seedem w `pnpm run test:integration`.
