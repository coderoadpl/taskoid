# Taskoid w Raycast

Rozszerzenie jest lokalne i prywatne. Nie jest publikowane w Raycast Store.
Kod jest na licencji [Apache 2.0](LICENSE).

Na Macu z zainstalowanymi Raycast i aplikacją Taskoid uruchom z katalogu repozytorium:

```sh
pnpm install --frozen-lockfile
pnpm --filter @taskoid/raycast run dev
```

W ustawieniach rozszerzenia wpisz adres HTTPS prywatnego [listenera Taskoid w Tailscale](../docs/tailscale-single-owner.md) (sam origin, bez ścieżki) oraz slug workspace'u przypiętego do listenera. Pole **Host Label** jest opcjonalne: bez niego audyt używa `raycast-<hostname>`. Rozszerzenie nie potrzebuje tokenu ani logowania. Nie podawaj adresu z danymi uwierzytelniającymi.

- **Quick Add** pokazuje podgląd po krótkiej przerwie w pisaniu. **Show Preview Details** otwiera panel z wykrytymi tokenami i blokerami; tylko **Create Task** zapisuje zadanie. Ponowienie zapisu z tego samego podglądu zachowuje klucz idempotencji. Nierozpoznane nazwy blokują zapis; cykl wymaga potwierdzenia zapisu jako pojedynczego zadania.
- **Overview / Epics** pokazuje epiki bieżącego kwartału według daty workspace'u. Najpierw są przeterminowane, potem zablokowane, z terminem w ciągu siedmiu dni, z późniejszym terminem i bez terminu. **Copy Link** to jedyna akcja zapisująca do schowka.
- **Open in Taskoid** pobiera wszystkie strony otwartych zadań, trzyma listę w lokalnym cache Raycast osobno dla ustawień połączenia i wyszukuje po tytule, referencji, kluczu projektu lub priorytecie. Akcje otwarcia prowadzą bezpośrednio do aplikacji Taskoid przez `taskoid://`.

`pnpm --filter @taskoid/raycast run build` pakuje trzy polecenia do `raycast/dist/` również na Linuksie. Tylko uruchomienie na macOS sprawdza widoki Raycast oraz przejście z linku do aplikacji Taskoid.
