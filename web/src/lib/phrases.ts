import type { Locale } from './copy.js';

type Direction = 'left' | 'right' | 'up' | 'down';
type Mark = 'open' | 'completed' | 'cancelled';

const englishMark = { open: '', completed: ', completed', cancelled: ', cancelled' };
const polishMark = { open: '', completed: ', ukończone', cancelled: ', anulowane' };
const polishDirection = { left: 'w lewo', right: 'w prawo', up: 'w górę', down: 'w dół' };

const en = {
  refreshFailure: (detail: string) => `couldn't refresh — ${detail}`,
  cliWorkspace: (slug: string) => `open via the CLI (--tenant ${slug})`,
  unverifiedEmail: (email: string) => `${email} is not confirmed yet. Everything here works without it — confirming only unlocks creating your own tenant.`,
  resetForHost: (host: string) => `reset password · tenant ${host}`,
  signInForHost: (host: string) => `sign in · tenant ${host}`,
  newPasswordForHost: (host: string) => `choose a new password · tenant ${host}`,
  passwordRequirement: (min: number) => `At least ${min} characters, the same as during registration.`,
  passwordMaximum: (max: number) => `Use no more than ${max} characters`,
  passwordLength: (min: number) => `Use at least ${min} characters`,
  newCardIn: (column: string) => `New card in ${column}`,
  moveCard: (card: string, direction: Direction, saving: boolean) => `Move ${card} ${direction}${saving ? ' (saving)' : ''}`,
  moveCardTo: (card: string, column: string, saving: boolean, reason?: string) =>
    `Move ${card} to ${column}${reason === undefined ? saving ? ' (saving)' : '' : ` (blocked: ${reason})`}`,
  ruleBlocked: (rule: string) => `Move blocked by rule "${rule}".`,
  blocked: (reason: string) => `blocked: ${reason}`,
  wip: (column: string, count: number, limit?: number) => `${column} work-in-progress ${count}${limit === undefined ? '' : ` of ${limit}`}`,
  noEntries: (tenant: string) => `No entries yet for ${tenant}.`,
  newEntry: (tenant: string) => `New entry for ${tenant}`,
  priorityMark: (priority: number, state: Mark) => `Priority ${priority}${englishMark[state]}`,
  complete: (title: string) => `Complete ${title}`,
  addedOn: (date: string) => `added ${date}`,
  removeStaff: (name: string) => `Remove ${name}'s admin access to this tenant? They keep their account but lose staff access here.`,
  removeDomain: (domain: string) => `Detach ${domain} from this tenant? Visitors on that domain will no longer reach it.`,
  dnsCname: (cname: string) => `Create a CNAME record pointing your domain at ${cname}.`,
  dnsIp: (ip: string) => `Create an A record pointing your domain at ${ip}.`,
  expand: (name: string) => `Expand ${name}`,
  collapse: (name: string) => `Collapse ${name}`,
  openTaskCount: (count: number) => `Open tasks: ${new Intl.NumberFormat('en').format(count)}`,
};

const pl: typeof en = {
  refreshFailure: (detail) => `Nie udało się odświeżyć danych — ${detail}`,
  cliWorkspace: (slug) => `otwórz w wierszu poleceń (--tenant ${slug})`,
  unverifiedEmail: (email) => `Adres ${email} nie jest jeszcze potwierdzony. Możesz korzystać z aplikacji. Potwierdzenie adresu jest potrzebne tylko do utworzenia własnej przestrzeni.`,
  resetForHost: (host) => `Resetowanie hasła · ${host}`,
  signInForHost: (host) => `Logowanie · ${host}`,
  newPasswordForHost: (host) => `Ustaw nowe hasło · ${host}`,
  passwordRequirement: (min) => `Co najmniej ${min} znaków, tak jak przy rejestracji.`,
  passwordMaximum: (max) => `Użyj najwyżej ${max} znaków`,
  passwordLength: (min) => `Użyj co najmniej ${min} znaków`,
  newCardIn: (column) => `Nowa karta w kolumnie „${column}”`,
  moveCard: (card, direction, saving) => `Przenieś „${card}” ${polishDirection[direction]}${saving ? ' (zapisywanie)' : ''}`,
  moveCardTo: (card, column, saving, reason) =>
    `Przenieś „${card}” do kolumny „${column}”${reason === undefined ? saving ? ' (zapisywanie)' : '' : ` (zablokowane: ${reason})`}`,
  ruleBlocked: (rule) => `Nie można przenieść karty: ${rule}.`,
  blocked: (reason) => `Zablokowano: ${reason}`,
  wip: (column, count, limit) => `${column}, prace w toku: ${count}${limit === undefined ? '' : ` z ${limit}`}`,
  noEntries: (tenant) => `Nie ma jeszcze wpisów w przestrzeni „${tenant}”.`,
  newEntry: (tenant) => `Nowy wpis w przestrzeni „${tenant}”`,
  priorityMark: (priority, state) => `Priorytet ${priority}${polishMark[state]}`,
  complete: (title) => `Ukończ „${title}”`,
  addedOn: (date) => `Dodano ${date}`,
  removeStaff: (name) => `Odebrać uprawnienia administratora użytkownikowi „${name}”? Konto pozostanie aktywne.`,
  removeDomain: (domain) => `Odłączyć domenę ${domain} od tej przestrzeni? Nie będzie już dostępna pod tym adresem.`,
  dnsCname: (cname) => `Dodaj rekord CNAME wskazujący na ${cname}.`,
  dnsIp: (ip) => `Dodaj rekord A wskazujący na ${ip}.`,
  expand: (name) => `Rozwiń: ${name}`,
  collapse: (name) => `Zwiń: ${name}`,
  openTaskCount: (count) => `Otwarte zadania: ${new Intl.NumberFormat('pl').format(count)}`,
};

const phrases = { en, pl };
export const phrasesFor = (locale: Locale) => phrases[locale];
