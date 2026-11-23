# Błędy API Taskoid

Wspólny kontrakt REST i CLI wynika z [ADR-0013](decisions/0013-rfc-9457-problem-details.md)
i [PRD §8.1](PRD.md). Błędy aplikacji mają format RFC 9457 oraz typ
`application/problem+json`: `type`, `title`, `status`, `detail`, `instance`,
`ok: false`, `code`, `requestId`, `retryable` i opcjonalne `details`.

Klient podejmuje decyzje na podstawie `code`, nie tekstu `detail`.
`type` wskazuje sekcję tego dokumentu na GitHubie. `instance` zawiera ścieżkę
żądania bez parametrów zapytania, a `requestId` odpowiada nagłówkowi
`X-Request-Id`. Każdy błąd ma `Cache-Control: no-store`.
CLI `--json` zachowuje problem serwera bez zmian; dla błędu lokalnego tworzy
problem z `instance: "urn:taskoid:cli"` i własnym identyfikatorem.
Sukces pozostaje `{ok: true, data}`.

`retryable: true` oznacza błąd przejściowy; nie zastępuje zasad idempotencji
ani odstępu między próbami. `false` wyklucza automatyczne ponowienie tego samego
żądania bez zmiany warunków. Własne odpowiedzi Better Auth z `/api/auth/*`
nie należą do tego kontraktu.

## validation

- HTTP: 400
- CLI exit: 2
- retryable: false
- Znaczenie: Nieprawidłowe dane wejściowe; pola wskazuje `details.fields`.

## unauthorized

- HTTP: 401
- CLI exit: 3
- retryable: false
- Znaczenie: Brak tokenu, token niepoprawny lub wygasły.

## auth_required

- HTTP: 401
- CLI exit: 3
- retryable: false
- Znaczenie: Wymagane logowanie interaktywne; adres może podać `details.loginUrl`.

## forbidden

- HTTP: 403
- CLI exit: 4
- retryable: false
- Znaczenie: Użytkownik nie ma dostępu do zasobu.

## insufficient_scope

- HTTP: 403
- CLI exit: 4
- retryable: false
- Znaczenie: Token nie ma wymaganego zakresu; wskazuje go `details.required`.

## proposal_required

- HTTP: 403
- CLI exit: 11
- retryable: false
- Znaczenie: Agent musi najpierw złożyć Plan; wskazówkę podaje `details.hint`.

## not_found

- HTTP: 404
- CLI exit: 5
- retryable: false
- Znaczenie: Zasób nie istnieje albo leży poza listą zasobów dozwolonych dla tokenu.

## workspace_not_found

- HTTP: 404
- CLI exit: 7
- retryable: false
- Znaczenie: Nie znaleziono wskazanej przestrzeni roboczej.

## conflict

- HTTP: 409
- CLI exit: 6
- retryable: false
- Znaczenie: Konflikt stanu lub klucza naturalnego; przyczynę podaje `details.reason`.

## idempotency_in_progress

- HTTP: 409
- CLI exit: 6
- retryable: true
- Znaczenie: Żądanie z tym kluczem idempotencji jest jeszcze przetwarzane.

## precondition_failed

- HTTP: 412
- CLI exit: 6
- retryable: false
- Znaczenie: Warunek `If-Match` jest nieaktualny; przed zapisem należy ponownie odczytać zasób.

## cursor_expired

- HTTP: 410
- CLI exit: 6
- retryable: false
- Znaczenie: Kursor zmian jest starszy niż okres retencji; potrzebna jest nowa migawka synchronizacji.

## payload_too_large

- HTTP: 413
- CLI exit: 2
- retryable: false
- Znaczenie: Przekroczony limit rozmiaru żądania lub załącznika.

## idempotency_key_reused

- HTTP: 422
- CLI exit: 2
- retryable: false
- Znaczenie: Ten sam klucz idempotencji został użyty z inną treścią żądania.

## sensitive_content_rejected

- HTTP: 422
- CLI exit: 12
- retryable: false
- Znaczenie: Polityka projektu odrzuciła treść wrażliwą.

## quota_exceeded

- HTTP: 402
- CLI exit: 13
- retryable: false
- Znaczenie: Wyczerpano limit planu hostowanego.

## rate_limited

- HTTP: 429
- CLI exit: 9
- retryable: true
- Znaczenie: Przekroczono limit częstotliwości; przed ponowieniem należy uwzględnić `Retry-After`, jeżeli jest podany.

## unavailable

- HTTP: 503
- CLI exit: 8
- retryable: true
- Znaczenie: Zależność jest niedostępna albo usługa nie jest gotowa.

## internal

- HTTP: 500
- CLI exit: 10
- retryable: false
- Znaczenie: Nieoczekiwany błąd; identyfikator żądania pozwala powiązać zgłoszenie z logami.
