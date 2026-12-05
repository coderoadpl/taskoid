# Prywatne API Taskoid przez Tailscale Serve

Tryb `tailscale-single-owner` jest opcjonalny. Używaj go wyłącznie na zaufanym hoście, na którym działają razem Taskoid i `tailscaled`. Zaufaj też wszystkim lokalnym procesom mającym dostęp do portu loopback. Na tym porcie nie może być żadnego innego proxy HTTP; nie włączaj Funnel ani przekierowań portu. W polityce tailnetu dopuść do usługi tylko zatwierdzone urządzenia właściciela. Wszystkie urządzenia uwierzytelnione jako to samo konto mają uprawnienia **jednego właściciela**, nie oddzielne role lub tożsamości bezpieczeństwa. Etykieta hosta i identyfikator sesji w audycie są deklaracją klienta, a nie poświadczeniem urządzenia.

## Przygotowanie bazy

1. Na dotychczasowym, standardowym trybie przygotuj konto i workspace. Ustal zapisany identyfikator użytkownika (`"user".id`) oraz publiczne `wsp_…` z `GET /api/v1/me`. Konto musi już być `owner` tego workspace'u i mieć w nim aktywnego aktora `human`; tryb prywatny niczego nie założy automatycznie.
2. Zrób kopię bazy i zastosuj migracje poleceniem `pnpm run db:migrate`. Jeśli baza ma już własne rekordy agentów, przed migracją sprawdź nietypowe duplikaty przez `SELECT tenant_id, agent_kind, host_label, count(*) FROM actors WHERE kind = 'agent' GROUP BY 1, 2, 3 HAVING count(*) > 1;`. Ustal z administratorem sposób rozdzielenia ich etykiet przed migracją; nie usuwaj rekordów powiązanych z audytem.
3. Przed pierwszym zapisem każdego agenta utwórz rekord dla dokładnej pary `(rodzaj, host)`. W poniższym przykładzie `tenant_id` to wewnętrzne `tenants.id` wskazanego workspace'u, **nie** `wsp_…`. Wstaw wartości w swojej sesji administracyjnej `psql`; to operacja konfiguracyjna, nie endpoint HTTP. Wybierz `claude-code`, `codex`, `t3-code` albo `antigravity`. Powtórzenie nie zmienia istniejącego rekordu ani nie włącza wyłączonego aktora.

```sql
\set tenant_id 'example-workspace'
\set owner_user_id 'example-owner-id'
\set agent_kind 'codex'
\set host_label 'example-agent-host'

INSERT INTO actors (id, tenant_id, kind, display_name, agent_kind, host_label)
SELECT taskoid_uuid_v7(), t.id, 'agent', left(:'agent_kind' || ' @ ' || :'host_label', 120), :'agent_kind', :'host_label'
FROM tenants t
JOIN tenant_admins g ON g.tenant_id = t.id AND g.user_id = :'owner_user_id' AND g.role = 'owner'
JOIN "user" u ON u.id = g.user_id
JOIN actors h ON h.tenant_id = t.id AND h.user_id = u.id AND h.kind = 'human' AND h.disabled_at IS NULL
WHERE t.id = :'tenant_id'
ON CONFLICT (tenant_id, agent_kind, host_label) WHERE kind = 'agent' DO NOTHING;

SELECT id, agent_kind, host_label, disabled_at
FROM actors
WHERE tenant_id = :'tenant_id' AND kind = 'agent' AND agent_kind = :'agent_kind' AND host_label = :'host_label';
```

Oczekiwany wynik: jeden rekord z pustym `disabled_at`. Nie twórz drugiego aktora `human` dla tego samego konta.

## Uruchomienie

Ustaw poniższe zmienne dla natywnego procesu Node i uruchom go przez menedżer usług poleceniem `pnpm exec tsx server/app/entry.node.ts`. Wartości są przykładami, a nie prawdziwymi adresami ani poświadczeniami.

```dotenv
TASKOID_AUTH_MODE=tailscale-single-owner
TASKOID_TAILSCALE_OWNER_LOGIN=owner@example.test
TASKOID_TAILSCALE_OWNER_USER_ID=example-owner-id
TASKOID_TAILSCALE_WORKSPACE_ID=wsp_01kc000000e008000000000022
APP_BASE_URL=https://task-server.example-tailnet.ts.net
DOMAIN_PROVISIONER=noop
PORT=46317
ROLE=all
```

`APP_BASE_URL` musi być dokładnym originem Serve: HTTPS, nazwa `.ts.net`, bez końcowego `/`, bez ścieżki, query ani fragmentu. Jeśli Serve używa niestandardowego portu HTTPS, uwzględnij go w originie. `TASKOID_TAILSCALE_OWNER_LOGIN` to dokładna wartość identyfikatora konta Tailscale; może różnić się od adresu konta Taskoid. Nie ustawiaj `INTERNAL_PORT`, `INTERNAL_BACKFILL_SECRET` ani zmiennych platformy Vercel. Nie używaj konfiguracji Caddy lub Vercel ani `ROLE=worker`.

Na tym samym hoście ustaw **Serve**, przykładowo `tailscale serve --bg http://127.0.0.1:46317`, i sprawdź `tailscale serve status`. Proxy musi zachować nagłówek `Host` z publicznego originu Serve. Nie ustawiaj nagłówka `Tailscale-User-Login` po stronie klienta; autorytatywną wartość dostarcza Serve. Sprawdź najpierw anonimowy `GET /api/health/live` po loopback, potem uwierzytelnione `GET /api/v1/me` przez Serve z zatwierdzonego urządzenia. `GET /api/health/ready` dodatkowo potwierdza łączność z bazą. Nie uruchamiaj testów na prawdziwym tailnecie: test integracyjny w repo używa tylko `127.0.0.1` i osobnej bazy.

## Klient i audyt

- Do odczytu wystarcza dostęp przez Serve. Jeśli klient wysyła `X-Tenant`, musi to być slug przypiętego workspace'u. Zmiany odczytuj przez `GET /api/v1/changes`; SSE i aplikacja Web nie są w tym trybie wystawione.
- `GET /api/v1/overview` wyznacza `nextDueOn` według dat lokalnych workspace'u. Zachowuje historyczne daty z rokiem `0000`, jeśli można je zwrócić jako `YYYY-MM-DD`. Terminy dające po przeliczeniu datę poza latami `0000–9999` są pomijane; bez daty w tym zakresie wynik to `null`.
- Przed każdym zapisem (także `dryRun`) wyślij `Taskoid-Actor`, `Taskoid-Host` i `Taskoid-Session`. `Taskoid-Actor`: `human`, `claude-code`, `codex`, `t3-code` lub `antigravity`. `Taskoid-Host`: 1–255 znaków ASCII, litery/cyfry plus `._-`. `Taskoid-Session` dopuszcza także `:/@+`. Oba identyfikatory zaczynają się literą lub cyfrą i zachowują wielkość liter. Pisz tylko z tego samego originu, albo z klienta bez nagłówków przeglądarki. Cookies i bearer nie zastępują uwierzytelnienia Serve.
- Używaj wyłącznie audytowanych zapisów `/api/v1`. Po zmianie `GET /api/v1/audit` pokaże `actorId`, `actorUserId`, `host` i `sessionId`; rekord aktora określa rodzaj. Ponowienie operacji z tym samym kluczem idempotencji nie tworzy drugiego wpisu.
- Do zmiany, przywrócenia lub cofnięcia zmiany cudzego komentarza wymagany jest aktor `human` właściciela z `Taskoid-Session`. Agent nie uzyskuje tego wyjątku przez to, że jego zapis jest przypisany do konta właściciela.
- `401` oznacza brak zaufanego wejścia lub niezgodny login; `403` m.in. niezgodny origin/workspace, utratę uprawnień lub brak aktywnego aktora; `400` m.in. brak lub błędny format atrybucji. Nie próbuj omijać błędów innym proxy ani przekierowaniem portu.

### CLI bez logowania

Na zatwierdzonym urządzeniu przypisz tryb Tailscale do dokładnego originu Serve. Nie wywołuj `taskoid login`: CLI nie wyśle zapisanego tokenu Better Auth dla tego profilu.

```bash
taskoid origin use https://task-server.example-tailnet.ts.net --auth-mode tailscale-single-owner
taskoid --origin https://task-server.example-tailnet.ts.net me
taskoid --origin https://task-server.example-tailnet.ts.net --actor human --session terminal-2026-12-05 label create "Przykładowa etykieta"
```

Poza checkoutem można pominąć `--origin`, jeśli zapisany profil jest aktywny i nie nadpisuje go `TASKOID_ORIGIN`. W checkoucie Taskoid domyślnie wybiera lokalne API: użyj tam `--origin` lub `TASKOID_ORIGIN`. Do odczytu nie trzeba podawać aktora ani sesji.

Agent może przekazać rodzaj i identyfikator swojego przebiegu przez `TASKOID_ACTOR` i `TASKOID_SESSION`; flagi `--actor` i `--session` mają pierwszeństwo. CLI nie odgaduje rodzaju aktora ani sesji: brak którejkolwiek wartości przy zapisie kończy polecenie błędem walidacji (kod 2), bez wysłania zapisu. Etykieta hosta pochodzi z nazwy hosta systemu (tylko drukowalne znaki ASCII bez spacji, najwyżej 255 znaków); przy rejestracji agenta użyj dokładnie tej etykiety, zgodnej z formatem `Taskoid-Host` powyżej. Identyfikator sesji służy wyłącznie do audytu — nie wpisuj w niego sekretu.

Aby wrócić do standardowego logowania dla danego originu, wybierz go przez `taskoid origin use <url> --auth-mode better-auth` po przywróceniu trybu Better Auth na serwerze.

## Wycofanie

Wyłącz regułę Serve dla portu tej usługi i zatrzymaj prywatną instancję. Następnie przywróć ustawienia i uruchom standardowo z `TASKOID_AUTH_MODE=better-auth` (albo bez tej zmiennej). Nie przywracaj szerokiego nasłuchiwania, dopóki prywatna reguła Serve jest aktywna. Migracja i rekordy aktorów mogą zostać w bazie; historia audytu pozostaje nienaruszona.
