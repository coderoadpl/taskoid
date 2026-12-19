import type { Locale } from './copy.js';

type Direction = 'left' | 'right' | 'up' | 'down';
type Mark = 'open' | 'completed' | 'cancelled';

const englishMark = { open: '', completed: ', completed', cancelled: ', cancelled' };
const polishMark = { open: '', completed: ', ukończone', cancelled: ', anulowane' };
const polishDirection = { left: 'w lewo', right: 'w prawo', up: 'w górę', down: 'w dół' };

type HueName = 'gray' | 'rose' | 'orange' | 'amber' | 'green' | 'cyan' | 'blue' | 'violet' | 'slate';
const englishHue: Record<HueName, string> = {
  gray: 'Gray', rose: 'Rose', orange: 'Orange', amber: 'Amber', green: 'Green', cyan: 'Cyan', blue: 'Blue', violet: 'Violet', slate: 'Slate',
};
const polishHue: Record<HueName, string> = {
  gray: 'Szary', rose: 'Różowy', orange: 'Pomarańczowy', amber: 'Bursztynowy', green: 'Zielony', cyan: 'Turkusowy', blue: 'Niebieski', violet: 'Fioletowy', slate: 'Grafitowy',
};

const polishPlural = (count: number, one: string, few: string, many: string) => {
  if (count === 1) return one;
  const tens = count % 100;
  const units = count % 10;
  return units >= 2 && units <= 4 && (tens < 12 || tens > 14) ? few : many;
};

const durationText = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours === 0 ? `${rest} min` : rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
};

const englishField: Record<string, string> = {
  title: 'title', description: 'description', statusId: 'status', priority: 'priority', due: 'due date', deadline: 'deadline',
  labelIds: 'labels', epicId: 'epic', assigneeActorId: 'assignee', estimate: 'estimate', projectId: 'project', sectionId: 'section',
  parentId: 'parent', blocked: 'blocked', blockedReason: 'blocked reason', rank: 'position',
};
const polishField: Record<string, string> = {
  title: 'tytuł', description: 'opis', statusId: 'status', priority: 'priorytet', due: 'termin', deadline: 'termin ostateczny',
  labelIds: 'etykiety', epicId: 'epik', assigneeActorId: 'osoba', estimate: 'estymacja', projectId: 'projekt', sectionId: 'sekcja',
  parentId: 'zadanie nadrzędne', blocked: 'blokada', blockedReason: 'powód blokady', rank: 'pozycja',
};
const fieldList = (fields: readonly string[], names: Record<string, string>) => fields.map((field) => names[field] ?? field).join(', ');

const englishAction: Record<string, string> = {
  'task.create': 'Task created', 'task.completed': 'Task completed', 'task.delete': 'Moved to the trash',
  'task.restore': 'Restored from the trash', 'task.revert': 'Change reverted',
};
const polishAction: Record<string, string> = {
  'task.create': 'Utworzono zadanie', 'task.completed': 'Ukończono zadanie', 'task.delete': 'Przeniesiono do kosza',
  'task.restore': 'Przywrócono z kosza', 'task.revert': 'Cofnięto zmianę',
};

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
  grantDates: (created: string, expires: string) => `connected ${created} · expires ${expires}`,
  removeStaff: (name: string) => `Remove ${name}'s admin access to this tenant? They keep their account but lose staff access here.`,
  removeDomain: (domain: string) => `Detach ${domain} from this tenant? Visitors on that domain will no longer reach it.`,
  dnsCname: (cname: string) => `Create a CNAME record pointing your domain at ${cname}.`,
  dnsIp: (ip: string) => `Create an A record pointing your domain at ${ip}.`,
  expand: (name: string) => `Expand ${name}`,
  collapse: (name: string) => `Collapse ${name}`,
  openTaskCount: (count: number) => `Open tasks: ${new Intl.NumberFormat('en').format(count)}`,
  openEpicCount: (count: number) => `Open epics: ${new Intl.NumberFormat('en').format(count)}`,
  epicProgressLabel: (completed: number, scope: number) => `Progress: ${completed} of ${scope} tasks done`,
  epicProgressValue: (completed: number, scope: number, percent: number | null) =>
    percent === null ? 'No tasks counted yet' : `${percent}% — ${completed} of ${scope} tasks done`,
  epicProgressCount: (completed: number, scope: number) => `${completed} / ${scope}`,
  percent: (value: number) => `${value}%`,
  epicPoints: (completed: number, total: number) => `${completed} / ${total} pts`,
  cancelledCount: (count: number) => `${count} cancelled`,
  hueName: (hue: HueName) => englishHue[hue],
  openTasksQuestion: (count: number) => count === 1 ? '1 task in this epic is still open.' : `${count} tasks in this epic are still open.`,
  closeEpicTitle: (intent: 'complete' | 'cancel', name: string) => `${intent === 'complete' ? 'Complete' : 'Cancel'} “${name}”?`,
  epicDeleted: (name: string) => `Deleted “${name}”`,
  manualBlockedReason: (reason: string) => `Blocked: ${reason}`,
  blockedBy: (ref: string) => `Blocked by ${ref}`,
  relationsFor: (title: string) => `Relations for ${title}`,
  removeRelation: (ref: string, kind: string) => `Remove relation to ${ref}: ${kind}`,
  setEpicFor: (title: string) => `Set epic for ${title}`,
  epicTarget: (date: string) => `target ${date}`,
  tasksInEpic: (ref: string) => `Tasks in ${ref}`,
  removeToken: (label: string) => `Remove ${label}`,
  unknownName: (text: string) => `${text} not found`,
  ambiguousName: (text: string, count: number) => `${text} matches ${count}`,
  dateNotRecognized: (text: string) => `Date not recognized: ${text}`,
  assigneeNotRecognized: (text: string) => `Assignee not recognized: ${text}`,
  duplicateToken: (text: string) => `Ignored: ${text}`,
  repeats: (text: string) => `Repeats ${text}`,
  durationChip: (minutes: number) => durationText(minutes),
  priorityChip: (priority: number) => `P${priority}`,
  wipCount: (visible: number, full: number, limit: number) => `${visible} / ${full} · ${limit}`,
  wipCountLabel: (visible: number, full: number, limit: number) => `${visible} shown of ${full} tasks, WIP limit ${limit}${full > limit ? ', over the limit' : ''}`,
  overWipLimit: (by: number) => `Over the WIP limit by ${by}`,
  expandColumn: (name: string, count: number) => `Expand ${name}, ${count} ${count === 1 ? 'task' : 'tasks'}`,
  subtaskProgress: (done: number, total: number) => `Sub-tasks: ${done} of ${total} done`,
  estimateChip: (estimate: number) => `${estimate} pt`,
  boardResultCount: (visible: number, total: number) => `${visible} of ${total} ${total === 1 ? 'task' : 'tasks'}`,
  cardPickedUp: (title: string, column: string, position: number, total: number) => `Picked up ${title}. ${column}, position ${position} of ${total}. Use the arrow keys to move it, Space to drop it, Escape to cancel.`,
  cardOver: (column: string, position: number, total: number) => `${column}, position ${position} of ${total}.`,
  cardDropped: (title: string, column: string, position: number, total: number) => `Dropped ${title} in ${column}, position ${position} of ${total}.`,
  cardDropCancelled: (title: string) => `Move of ${title} cancelled.`,
  cardMovedTo: (title: string, column: string) => `Moved “${title}” to ${column}`,
  cardMovedOverWip: (title: string, column: string) => `Moved “${title}” to ${column} — over the WIP limit`,
  inspectorTitle: (ref: string) => `Task ${ref}`,
  auditSummary: (action: string, fields: readonly string[]) =>
    englishAction[action] ?? (fields.length === 0 ? action : `Changed ${fieldList(fields, englishField)}`),
  auditChange: (field: string) => englishField[field] ?? field,
  subtaskCount: (done: number, total: number) => `${done}/${total}`,
  estimateValue: (estimate: number) => `${estimate} pt`,
  commentFrom: (name: string) => `Comment from ${name}`,
  tasksToast: (verb: string, refs: readonly string[]) => `${verb} ${refs.join(', ')}`,
  taskInProject: (ref: string, project: string) => `${ref} · ${project}`,
  editProjectNamed: (name: string) => `Edit ${name}`,
  projectArchivedNamed: (name: string) => `Archived “${name}”`,
  startedCount: (count: number) => `${count} in progress`,
  openCount: (count: number) => `${count} open`,
  averagePercent: (value: number | null) => (value === null ? 'no progress yet' : `avg ${value}%`),
  nextDue: (date: string) => `next due ${date}`,
  addSubprojectTo: (name: string) => `Add a subproject to ${name}`,
  epicCount: (count: number) => (count === 1 ? '1 epic' : `${count} epics`),
  workLogCount: (count: number) => (count === 1 ? '1 agent session' : `${count} agent sessions`),
  dateSpan: (start: string, end: string) => `${start} → ${end}`,
  portfolioBarLabel: (ref: string, name: string, percent: number | null, end: string) =>
    `${ref} ${name}, ${percent === null ? 'no tasks counted yet' : `${percent}% done`}, ends ${end}`,
  agentTick: (agent: string, host: string, day: string) => `${agent} on ${host}, ${day}`,
  agentTickGroup: (count: number, from: string, to: string) => `${count} agent sessions, ${from === to ? from : `${from} – ${to}`}`,
  tokenExpiresOn: (date: string) => `expires ${date}`,
  tokenLastUsed: (date: string | null) => (date === null ? 'never used' : `last used ${date}`),
  tokenProjectCount: (count: number) => `${count} ${count === 1 ? 'project' : 'projects'}`,
  tokenExpiryDays: (days: number) => `${days} days`,
  tokenScopeCount: (count: number) => `${count} ${count === 1 ? 'scope' : 'scopes'}`,
  rotateTokenNamed: (name: string) => `Rotating ${name} issues a new token with the same access and shows it once.`,
  revokeTokenNamed: (name: string) => `Revoke ${name}? Scripts and agents that use it lose access immediately.`,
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
  grantDates: (created, expires) => `Połączono ${created} · wygasa ${expires}`,
  removeStaff: (name) => `Odebrać uprawnienia administratora użytkownikowi „${name}”? Konto pozostanie aktywne.`,
  removeDomain: (domain) => `Odłączyć domenę ${domain} od tej przestrzeni? Nie będzie już dostępna pod tym adresem.`,
  dnsCname: (cname) => `Dodaj rekord CNAME wskazujący na ${cname}.`,
  dnsIp: (ip) => `Dodaj rekord A wskazujący na ${ip}.`,
  expand: (name) => `Rozwiń: ${name}`,
  collapse: (name) => `Zwiń: ${name}`,
  openTaskCount: (count) => `Otwarte zadania: ${new Intl.NumberFormat('pl').format(count)}`,
  openEpicCount: (count) => `Otwarte epiki: ${new Intl.NumberFormat('pl').format(count)}`,
  epicProgressLabel: (completed, scope) => `Postęp: ukończono ${completed} z ${scope} zadań`,
  epicProgressValue: (completed, scope, percent) =>
    percent === null ? 'Brak zadań do policzenia' : `${percent}% — ukończono ${completed} z ${scope} zadań`,
  epicProgressCount: (completed, scope) => `${completed} / ${scope}`,
  percent: (value) => `${value}%`,
  epicPoints: (completed, total) => `${completed} / ${total} pkt`,
  cancelledCount: (count) => `anulowane: ${count}`,
  hueName: (hue) => polishHue[hue],
  openTasksQuestion: (count) =>
    `${count} ${polishPlural(count, 'zadanie w tym epiku jest', 'zadania w tym epiku są', 'zadań w tym epiku jest')} wciąż ${polishPlural(count, 'otwarte', 'otwarte', 'otwartych')}.`,
  closeEpicTitle: (intent, name) => `${intent === 'complete' ? 'Zakończyć' : 'Anulować'} epik „${name}”?`,
  epicDeleted: (name) => `Usunięto epik „${name}”`,
  manualBlockedReason: (reason) => `Zablokowane: ${reason}`,
  blockedBy: (ref) => `Blokowane przez ${ref}`,
  relationsFor: (title) => `Relacje zadania „${title}”`,
  removeRelation: (ref, kind) => `Usuń relację z ${ref}: ${kind}`,
  setEpicFor: (title) => `Ustaw epik zadania „${title}”`,
  epicTarget: (date) => `termin ${date}`,
  tasksInEpic: (ref) => `Zadania w ${ref}`,
  removeToken: (label) => `Usuń: ${label}`,
  unknownName: (text) => `Nie znaleziono: ${text}`,
  ambiguousName: (text, count) => `${text} pasuje do ${count}`,
  dateNotRecognized: (text) => `Nie rozpoznano daty: ${text}`,
  assigneeNotRecognized: (text) => `Nie rozpoznano osoby: ${text}`,
  duplicateToken: (text) => `Pominięto: ${text}`,
  repeats: (text) => `Powtarza się: ${text}`,
  durationChip: (minutes) => durationText(minutes),
  priorityChip: (priority) => `P${priority}`,
  wipCount: (visible, full, limit) => `${visible} / ${full} · ${limit}`,
  wipCountLabel: (visible, full, limit) => `Widoczne ${visible} z ${full} zadań, limit prac w toku ${limit}${full > limit ? ', limit przekroczony' : ''}`,
  overWipLimit: (by) => `Limit prac w toku przekroczony o ${by}`,
  expandColumn: (name, count) => `Rozwiń kolumnę „${name}”, ${count} ${polishPlural(count, 'zadanie', 'zadania', 'zadań')}`,
  subtaskProgress: (done, total) => `Podzadania: ukończono ${done} z ${total}`,
  estimateChip: (estimate) => `${estimate} pkt`,
  boardResultCount: (visible, total) => `${visible} z ${total} ${polishPlural(total, 'zadania', 'zadań', 'zadań')}`,
  cardPickedUp: (title, column, position, total) => `Podniesiono „${title}”. ${column}, pozycja ${position} z ${total}. Strzałki przesuwają kartę, Spacja ją upuszcza, Escape anuluje.`,
  cardOver: (column, position, total) => `${column}, pozycja ${position} z ${total}.`,
  cardDropped: (title, column, position, total) => `Upuszczono „${title}” w kolumnie ${column}, pozycja ${position} z ${total}.`,
  cardDropCancelled: (title) => `Anulowano przenoszenie „${title}”.`,
  cardMovedTo: (title, column) => `Przeniesiono „${title}” do kolumny ${column}`,
  cardMovedOverWip: (title, column) => `Przeniesiono „${title}” do kolumny ${column} — limit prac w toku przekroczony`,
  inspectorTitle: (ref) => `Zadanie ${ref}`,
  auditSummary: (action, fields) =>
    polishAction[action] ?? (fields.length === 0 ? action : `Zmieniono: ${fieldList(fields, polishField)}`),
  auditChange: (field) => polishField[field] ?? field,
  subtaskCount: (done, total) => `${done}/${total}`,
  estimateValue: (estimate) => `${estimate} pkt`,
  commentFrom: (name) => `Komentarz: ${name}`,
  tasksToast: (verb, refs) => `${verb}: ${refs.join(', ')}`,
  taskInProject: (ref, project) => `${ref} · ${project}`,
  editProjectNamed: (name) => `Edytuj: ${name}`,
  projectArchivedNamed: (name) => `Zarchiwizowano projekt „${name}”`,
  startedCount: (count) => `w toku: ${count}`,
  openCount: (count) => `otwarte: ${count}`,
  averagePercent: (value) => (value === null ? 'bez postępu' : `śr. ${value}%`),
  nextDue: (date) => `najbliższy termin ${date}`,
  addSubprojectTo: (name) => `Dodaj podprojekt do ${name}`,
  epicCount: (count) => `${count} ${polishPlural(count, 'epika', 'epiki', 'epik')}`,
  workLogCount: (count) => `${count} ${polishPlural(count, 'sesja agenta', 'sesje agentów', 'sesji agentów')}`,
  dateSpan: (start, end) => `${start} → ${end}`,
  portfolioBarLabel: (ref, name, percent, end) =>
    `${ref} ${name}, ${percent === null ? 'brak policzonych zadań' : `ukończono ${percent}%`}, koniec ${end}`,
  agentTick: (agent, host, day) => `${agent} na ${host}, ${day}`,
  agentTickGroup: (count, from, to) => `${count} ${polishPlural(count, 'sesja agenta', 'sesje agentów', 'sesji agentów')}, ${from === to ? from : `${from} – ${to}`}`,
  tokenExpiresOn: (date) => `wygasa ${date}`,
  tokenLastUsed: (date) => (date === null ? 'nieużywany' : `ostatnio użyty ${date}`),
  tokenProjectCount: (count) => `${count} ${polishPlural(count, 'projekt', 'projekty', 'projektów')}`,
  tokenExpiryDays: (days) => `${days} ${polishPlural(days, 'dzień', 'dni', 'dni')}`,
  tokenScopeCount: (count) => `${count} ${polishPlural(count, 'uprawnienie', 'uprawnienia', 'uprawnień')}`,
  rotateTokenNamed: (name) => `Rotacja tokenu ${name} wyda nowy token z tym samym dostępem i pokaże go jeden raz.`,
  revokeTokenNamed: (name) => `Unieważnić token ${name}? Skrypty i agenci, którzy go używają, od razu stracą dostęp.`,
};

const phrases = { en, pl };
export const phrasesFor = (locale: Locale) => phrases[locale];
