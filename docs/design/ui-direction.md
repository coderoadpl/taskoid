# Taskoid UI direction — the `taskoid` theme (M2)

Status: proposed for M2 (US-024..031). Scope: the web app shell, sidebar, list,
board, task detail, quick add, command palette, empty states and toasts.
Product contract: [PRD §7](../PRD.md#7-views-and-the-human-overview),
[§7.10](../PRD.md#710-keyboard-first-and-command-palette),
[§7.11](../PRD.md#711-quick-add-pl--en), [§16](../PRD.md#16-ux-and-visual-direction).
Current theme code: [`web/src/theme.ts`](../../web/src/theme.ts),
[`web/src/theme-mode.tsx`](../../web/src/theme-mode.tsx).

Reference mockups (static HTML, kept outside the repository in the agent
scratch area `claude-tmp/taskoid-m2-design/`) and their renders:

- `mockups/{list,board,detail,palette}.html` — self-contained, `?theme=dark`
  or the system scheme switches `data-theme`
- `shots/*.png` — 1440×900 light and dark for every mockup, list at 390×844
- `contrast.ts` — reads the tokens straight from the mockup stylesheet and
  checks every pair in §9.1; `build.ts` and `shoot.mjs` rebuild and re-render

## 1. Direction in one paragraph

A calm, warm editorial personal task manager: a quiet warm-stone sidebar on the left, a warm alabaster canvas with crisp elevated white cards and serif display headings, round checkboxes whose ring carries priority, a single small meta line under each title, and actions that appear only on hover or focus. Color is semantic (priority, due urgency, labels, agents). The brand color is a **warm terracotta accent** (`#c2410c` light / `#f07c4a` dark, approved by the owner 2026-12-15 as Option B) used for the primary action, the selected navigation item, links and focus. Dark mode is a first-class deep warm charcoal twin, not an inversion.

Taskoid borrows the interaction patterns of mainstream personal task managers (layout, density, inline quick add, hover actions) and none of their brand: no third-party logo, wordmark, icon set or brand red. The brand accent is warm orange-terracotta (`#c2410c` light / `#f07c4a` dark, distinct from red task-manager brands `#db4c3f`, `#e44332`, `#dc4c3e` at hue ≈ 5°); semantic reds (p1 `#cc2f55` at 345°, overdue `#c1293f` at 351°) remain at least 13° of hue away from those brand reds.

## 2. Principles

1. **Content first, chrome quiet.** The sidebar and top bar use neutral greys;
   the only saturated pixels on a list screen are checkbox rings, due dates,
   labels and the one accent button.
2. **One line of meta.** A task row is title + at most one meta line (+ an
   optional one-line description). Anything more lives in the detail panel.
3. **Reveal on intent.** Drag handles, row actions, section menus and column
   menus are hidden until hover or keyboard focus; nothing is hidden from
   keyboard or screen readers.
4. **Color always has a second signal.** Priority = ring color + ring fill +
   the `P1..P4` text in pickers; due urgency = color + words ("Today",
   "Tomorrow", "26 Nov"); WIP over limit = amber + the text "Over the WIP limit
   by 1".
5. **Agents are visible, never loud.** Agent work shows as a rounded-square
   monogram and a small pulsing dot in the agent-kind tint (PRD §16.4).
6. **Motion only for state change** (PRD §7.1): 120–180 ms, honoring reduced
   motion.

### 2.1 Where this amends PRD §16

| PRD §16 rule | This spec | Why |
|---|---|---|
| §16.4 type scale 12/13/15/18/24 | 12/13/14/16/20/26 (§4.3) | 14 px base is the density the owner asked for; 26 px page title gives the large-title look |
| §16.6 comfortable row 36 px / compact 28 px | comfortable single-line row 44 px, two-line 62 px; compact 32 px | rows carry a meta line; 36 px leaves no air around it |
| §16.5 "no centered single-column layouts on wide screens" | list views use a centered 800 px column inside the shell; board, table, calendar and Overview use the full width | the rule targets marketing-style single columns; a list beside a sidebar and an inspector is the reading pattern the owner asked for |
| §16.2 sidebar order (before this PR: Overview · Inbox · Today · Upcoming · Agents · Favorites · Projects · Views · Settings) | Add task · Search · Overview · Inbox · Today · Upcoming · Filters & Labels · Epics · Agents · (Favorites views) · Projects · Saved views · Settings, written into PRD §16.2 in the same PR | adds Add task, Search, Filters & Labels and Epics; keeps Overview, Agents and Favorites |

## 3. Theme modes

- `ThemeMode` becomes `'taskoid' | 'logbook' | 'material'`; **`taskoid` is the
  default** for every visitor with no explicit choice.
- Color scheme (`light | dark | system`, default `system`) is a separate,
  orthogonal setting. Only `taskoid` defines a dark scheme; `logbook` and
  `material` stay light-only and ignore it.
- The current `ThemeModeProvider` writes the mode to `localStorage` on every
  mount, so every existing browser already holds `'logbook'` and would never
  see the new default. The storage must move to a new key (`taskoid-theme`,
  holding `{ mode, scheme }`) written **only** on an explicit change; the old
  `taskoid-theme-mode` key is ignored.
- The fixed top-right `ThemeSwitcher` collides with the new top bar. It moves
  into the workspace menu as an **Appearance** section (Theme: Taskoid /
  Logbook / Material; Color: System / Light / Dark) and onto the Settings
  page. Its `aria-label="theme"` group and test ids carry over.
- The shell layout (sidebar + main + inspector) is the same in all three
  modes; a mode only changes tokens and component overrides.
- The per-tenant accent hue (`tenantHue(slug)`) no longer drives `primary` in
  `taskoid`; it colors the workspace avatar in the sidebar header
  (`hsl(<hue> 42% 52%)`, white initial). `logbook` and `material` keep it as
  their primary.

## 4. Design tokens

Tokens live in one object in `web/src/theme/taskoid-tokens.ts` (light and dark
records with identical keys) and reach components through MUI's CSS-variables
theme (`createTheme({ cssVariables: …, colorSchemes: { light, dark } })`), so a
scheme switch is a CSS-variable swap with no React re-render of the tree.
Every color below is also a key under a typed `palette.taskoid` (module
augmentation of `Palette`/`PaletteOptions` in `web/src/theme/augment.d.ts`).

### 4.1 Color — surfaces, text, lines, accent

| Token | Light | Dark | MUI slot |
|---|---|---|---|
| `bg.canvas` | `#f8f6ef` | `#171614` | `background.default` |
| `bg.sidebar` | `#f3f0e8` | `#1c1b18` | `taskoid.bg.sidebar` |
| `bg.board` | `#f4f1e9` | `#151411` | `taskoid.bg.board` |
| `bg.raised` (cards, menus, quick add, palette) | `#ffffff` | `#23211d` | `background.paper` |
| `bg.hover` | `rgba(51,40,26,.045)` | `rgba(255,241,220,.05)` | `action.hover` |
| `bg.hoverStrong` (neutral button, active tab) | `rgba(51,40,26,.08)` | `rgba(255,241,220,.09)` | `taskoid.bg.hoverStrong` |
| `bg.selected` (sidebar item, palette row) | `#fbe4d4` | `#492a1c` | `action.selected` |
| `bg.rowSelected` (list row open in inspector) | `#fff0e6` | `#36241b` | `taskoid.bg.rowSelected` |
| `bg.input` (input fill; same values as `bg.raised`) | `#ffffff` | `#23211d` | `taskoid.bg.input` |
| `scrim` | `rgba(47,35,21,.32)` | `rgba(0,0,0,.5)` | `MuiBackdrop` |
| `text.primary` | `#26231f` | `#faf5e9` | `text.primary` |
| `text.secondary` | `#554f46` | `#c7c0b4` | `text.secondary` |
| `text.tertiary` (meta, counts, refs) | `#655e54` | `#b1aa9c` | `taskoid.text.tertiary` |
| `text.disabled` | `#a7a093` | `#797266` | `text.disabled` |
| `divider` (row and section rules) | `#e6e1d6` | `#37342d` | `divider` |
| `border` (decorative: chips whose label identifies them, card rings) | `#dcd6c9` | `#454037` | `taskoid.border` |
| `borderStrong` (input outline at rest, focused card; ≥ 3:1 on every surface, §9.1) | `#847d72` | `#837b6d` | `taskoid.borderStrong` |
| `accent` | `#c2410c` | `#f07c4a` | `primary.main` |
| `accentHover` | `#b43b0b` | `#ea6b35` | `primary.dark` |
| `accentInk` (accent-colored text) | `#9d340d` | `#ffad82` | `taskoid.accentInk` |
| `accentSoft` | `#fbe4d4` | `#492a1c` | `primary.light` |
| `onAccent` | `#ffffff` | `#23160e` | `primary.contrastText` |
| `warn.text` / `warn.wash` / `warn.line` | `#8a4b00` / `#fdf1dc` / `#e9a23b` | `#f2b866` / `#33291a` / `#a8721f` | `warning.dark` / `warning.light` / `warning.main` |
| `toast.bg` / `toast.text` / `toast.action` | `#302a23` / `#fffaf1` / `#ffad82` | `#f6efe3` / `#26231f` / `#9d340d` | `MuiSnackbarContent` |

### 4.2 Color — semantic

**Priority** (checkbox ring, fill at 10 % light / 14 % dark, `-ink` for text on
the fill):

| | Ring light | Ring dark | Fill | Ink light | Ink dark |
|---|---|---|---|---|---|
| p1 | `#cc2f55` | `#f0607d` | ring @ 10 % / 14 % | `#b0224a` | `#f27d95` |
| p2 | `#d9651a` | `#f2944e` | ring @ 10 % / 14 % | `#a24a0c` | `#f5a668` |
| p3 | `#4763d6` | `#8199f2` | ring @ 10 % / 14 % | `#3651bd` | `#98abf5` |
| p4 | `#7d838b` | `#757c84` | none | — | — |

**Due urgency** (text + calendar icon, no background in rows):

| | Light | Dark | Rule |
|---|---|---|---|
| overdue | `#c1293f` | `#f2667c` | non-terminal and before today; also a passed deadline |
| today | `#1d7a43` | `#4fc27f` | due today (time shown when set) |
| tomorrow | `#a8560a` | `#eea04d` | due tomorrow |
| this week | `#7046c2` | `#b399f0` | next 6 days, shown as `Wed 2 Dec` |
| later | `#535a63` | `#a4a9b0` | anything later, shown as `12 Jan` |

**Label / project / status / epic palette** (nine named hues; project dots use
the hue, label text uses it directly, epic chips use it on a 10 % / 16 % tint):
gray `#5f6670`/`#9ca2a9`, rose `#b4234f`/`#f27a9b`, orange `#b0500f`/`#f3a467`,
amber `#8f6400`/`#e5bd4f`, green `#2f7a2f`/`#7fcf7f`, cyan `#0f6f86`/`#5fc6df`,
blue `#3157c4`/`#8fa6f5`, violet `#7444c4`/`#bb9cf3`, slate `#56606b`/`#a9b1ba`
(light/dark). The domain stores the hue name, never a hex. `gray` is the domain
default (`colorTokenSchema.default('gray')` for projects and labels, the status
seed and the epic default), so every existing row renders without a migration;
any other token the palette does not know (the schema accepts any lowercase
slug) renders as `gray`.

**Actors** (PRD §16.4): human = circle, `#e8e7e3` / `#3d434a` initials
(dark `#34363b` / `#d4d6da`); agent = rounded square (radius 5 at 20 px, 7 at
28 px) — Claude Code `#fbefd9`/`#915800` (dark `#3a2e1b`/`#f0b45a`), Codex
`#e9e9fb`/`#4b4fc4` (dark `#2a2b45`/`#a3a6f5`), T3 Code `#ddf3f2`/`#0b6a67`
(dark `#1b3534`/`#5fd0cb`), other agents slate.

**Status dots** (column dots, status pill): the **category** gives the shape —
backlog = dashed ring, unstarted = empty ring, started = half-filled ring,
completed = filled ring, cancelled = filled ring with a strikethrough title.
The **status's own `color` token** (`packages/domain/src/status.ts`) gives the
hue from the palette above. A status left at the default `gray` uses its
category's default instead: backlog `text.disabled`, unstarted
`text.tertiary`, started p3 blue, completed due-today green, cancelled
`text.disabled`. A "Review" status is therefore violet only because its
`color` is `violet`, never by matching its name. Blocked is a red inset bar on
cards and a lock + reason (manual flag) or "Blocked by TSK-27" (open blocker,
PRD §6.19) in meta, never a status color (PRD §16.4).

### 4.3 Typography

Font stack: `-apple-system, BlinkMacSystemFont, "Segoe UI Variable Text",
"Segoe UI", "Inter Variable", Inter, Roboto, "Helvetica Neue", Arial,
sans-serif`. macOS gets SF Pro, Windows Segoe UI; Linux and the CI runner (which
renders the visual baselines) get **Inter Variable**, bundled as a latin +
latin-ext woff2 (~133 KB, OFL) through `@fontsource-variable/inter`, loaded
with `font-display: swap`. Monospace only for TQL and CLI commands:
`ui-monospace, "SF Mono", Menlo, Consolas, monospace`. Numbers that line up
(counts, refs, times) use `font-variant-numeric: tabular-nums`.

| Role | Size / line | Weight | Tracking | MUI variant |
|---|---|---|---|---|
| Page title | 26 / 34 (24 / 32 under 900 px) | 600 | −0.015em | `h1` |
| Detail title | 20 / 28 | 600 | −0.01em | `h2` |
| Section header, column header, sidebar group | 14 / 20 | 600 | 0 | `h3` |
| Mobile bar title, palette input, quick-add title | 16 / 24 (quick add 15 / 24, 500) | 500 | 0 | `subtitle1` |
| Body, task title, sidebar item | 14 / 21 | 400 (active item 500) | 0 | `body1` |
| Controls, secondary text, description in detail | 13 / 20 | 400–500 | 0 | `body2`, `button` |
| Meta line, counts, refs, captions, kbd | 12 / 18 | 400–500 | 0 | `caption` |

`button` has `textTransform: 'none'`. `overline` is not used in `taskoid`.

### 4.4 Spacing, sizing, radii

- Base grid 4 px. Layout spacing uses the PRD scale **4, 8, 12, 16, 24, 32,
  48**; 2, 6 and 10 are allowed only inside a component for optical alignment
  (row padding 10/9, card padding 10/12). `theme.spacing` keeps MUI's stock
  8 px unit in all three modes, so existing `sx` values (`py: 2`,
  `spacing={1}`) keep their size; the 4 px steps are written as halves
  (`theme.spacing(0.5)` = 4, `1.5` = 12) and the optical 2/6/10 values as
  pixels inside components.
- Control heights: 20 (kbd, epic chip), 24 (status pill), 28 (chips, small
  icon buttons, segmented options), 32 (buttons, icon buttons), 34 (sidebar
  items), 36 (section/column headers, inputs), 44 (single-line row, toast),
  52 (top bar, palette input), 56 (FAB).
- Radii: 4 (kbd, inline tokens), **6 (controls, default `shape.borderRadius`)**,
  8 (segmented container, menus, toast, column header), **10 (cards, quick-add
  card, WorkLog card)**, 12 (palette, sheets), 50 % (checkbox, human avatar).
  PRD §16.4 radii 6/10/14 hold; 14 is used by the mobile bottom sheet.

### 4.5 Elevation

| Token | Light | Dark | Use / MUI `shadows[i]` |
|---|---|---|---|
| `shadow1` | `0 1px 2px rgba(17,19,22,.06), 0 0 0 1px rgba(17,19,22,.05)` | `0 1px 2px rgba(0,0,0,.4), 0 0 0 1px rgba(255,255,255,.06)` | board card, selected segment; `shadows[1]` |
| `shadow2` | `0 4px 12px rgba(17,19,22,.08), 0 0 0 1px rgba(17,19,22,.06)` | `0 6px 16px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.07)` | hovered card, focused quick add; `shadows[2..7]` |
| `shadow3` | `0 12px 32px rgba(17,19,22,.14), 0 0 0 1px rgba(17,19,22,.06)` | `0 16px 40px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.08)` | dragged card, menus, palette, toast, FAB; `shadows[8..24]` |
| `shadowPanel` | `-8px 0 24px rgba(17,19,22,.06), -1px 0 0 rgba(17,19,22,.08)` | `-8px 0 24px rgba(0,0,0,.35), -1px 0 0 rgba(255,255,255,.07)` | right inspector |

The 1 px ring inside each shadow replaces borders on raised surfaces, so dark
mode keeps edges without a second border token.

### 4.6 Motion

| Token | Value | Use |
|---|---|---|
| `duration.fast` | 120 ms | hover/press color, reveal of row actions (opacity) |
| `duration.base` | 150 ms | menus, palette open, quick add expand |
| `duration.move` | 180 ms | card drop, row reorder, inspector slide (translateX 24 px → 0 + fade) |
| `easing.standard` | `cubic-bezier(0.2, 0, 0, 1)` | everything |
| complete | ring fills 120 ms, checkmark draws 120 ms, row collapses 180 ms after 300 ms hold | task completion |

Map to `theme.transitions.duration.{shortest:120, shorter:150, short:180}` and
`easing.easeOut`. Under `prefers-reduced-motion: reduce` every transform
becomes an instant change; opacity fades stay at 120 ms; the agent pulse ring
stops (static dot).

## 5. Layout grid

```
┌──────────── 280 ───────────┬───────────────── fluid ─────────────────┬──── 560 ────┐
│ sidebar (bg.sidebar)       │ top bar 52                               │ inspector   │
│ header 56                  │ ┌──────── content max 800 ───────┐      │ (optional)  │
│ nav items 34               │ │ page title 26/34, mt 12, mb 20 │      │             │
│ groups mt 16               │ │ sections, rows                 │      │             │
│ footer pinned              │ └────────────────────────────────┘      │             │
└────────────────────────────┴──────────────────────────────────────────┴─────────────┘
```

- Sidebar 280 px, padding 0 12 12; resizable 220–360 px later (not in M2).
- List content: `max-width: 800px; margin: 0 auto; padding: 4px 40px 96px`
  (the 40 px gutter holds the drag handle at −48 px and the twist chevron at
  −26 px). With the inspector open the column keeps 48 px left / 32 px right
  padding and needs at least 600 px including that padding (520 px of text),
  which sets the persistent-inspector breakpoint below.
- Board: full width, `padding: 0 24px 24px`, columns 280 px with 8 px gaps
  (PRD §16.3), horizontal scroll when wider than the viewport.
- Breakpoints: `≥1440` sidebar + content + persistent inspector
  (280 + 600 + 560); `900–1439` sidebar + content, inspector overlays with
  scrim;
  `<900` sidebar becomes a temporary drawer (hamburger in a 52 px mobile bar),
  content padding 16, detail is a full-screen dialog, quick add is a bottom
  sheet opened by a 56 px FAB at right 16 / bottom 24. MUI breakpoints:
  `sm: 600, md: 900, lg: 1200, xl: 1536` (stock values); the inspector uses
  `theme.breakpoints.up(1440)`.

## 6. Components

Each entry: anatomy with exact values, then the MUI mapping —
**[T]** theme override (palette/typography/`components`), **[N]** a new
presentational component in `web/src/components/ui/` (styled from MUI
primitives, no hand-rolled CSS files).

### 6.1 Sidebar — **[N] `Sidebar`** on MUI `Drawer`

- `Drawer variant="permanent"` ≥900 px, `variant="temporary"` below; paper
  `bg.sidebar`, no border (the color step is the edge), width 280.
- Header 56: workspace button (avatar 24 radius 6, name 14/600, chevron 14
  tertiary; height 36, radius 6, hover `bg.hover`), spacer, notification and
  collapse icon buttons 32.
- Nav item: `ListItemButton` height 34, padding 0 8, radius 6, gap 10, icon 18
  stroke 1.6 `text.secondary`, label 14/21, count 12 tabular `text.tertiary`
  right-aligned. Selected: `bg.selected` background, `accentInk` label, icon
  and count, weight 500. 1 px gap between items.
- **Add task** item: accent-filled 22 px circle with a white plus, label
  `accentInk` 14/600. **Search** item shows a `⌘K` kbd (20 high, radius 4,
  12 px, inset 1 px `border`).
- Fixed entries (PL in parentheses, for the i18n catalog): Add task (Dodaj
  zadanie), Search (Szukaj), Overview (Przegląd), Inbox (Skrzynka), Today
  (Dziś), Upcoming (Nadchodzące), Filters & Labels (Filtry i etykiety),
  **Epics (Epiki)** with open-epic count, Agents (Agenci) with a live count in
  the Claude amber + 6 px pulse dot.
- Group header ("Projects", "Saved views"): height 32, 14/600
  `text.secondary`, hover reveals add (+) and collapse buttons 24. Collapse
  state persists per user (localStorage convenience).
- Project row: same item metrics with an 18 px slot holding a 9 px color dot;
  children indent 20 px (padding-left 28); count = open tasks.
- Footer pinned: Settings item; the Appearance section lives in the workspace
  menu (§3).
- Only entries backed by a route render; unbuilt ones are omitted, not
  disabled.

### 6.2 Top bar — **[N] `TopBar`**

- Height 52, padding 0 16 0 24, transparent over the canvas, no divider.
- Left: breadcrumb (13–14 px `text.secondary`, separators `text.disabled`, each
  crumb a 6 px-radius hover target). Right: view switcher, **Display** button
  (opens grouping/sorting/density), overflow `⋯`.
- View switcher: `ToggleButtonGroup` **[T]** — container `bg.hover`, padding 2,
  radius 8; options height 28, padding 0 10, 13/500 `text.secondary`, icon 15;
  selected option `bg.raised` + `shadow1`, `text.primary`.
- Under 900 px: 52 px mobile bar with hamburger, spacer, search, display,
  overflow (each 32 icon buttons) and a 1 px bottom `divider`.

### 6.3 Task row — **[N] `TaskRow`** (+ **[N] `TaskCheckbox`**, **[N] `TaskMeta`**)

- Container: flex, gap 10, padding 10 0 9, min-height 44, bottom rule 1 px
  `divider`. Sub-task rows indent 32 px. Rows are not cards: no background
  until hover, selection or keyboard cursor.
- **Checkbox** = MUI `Checkbox` **[T]** with custom `icon`/`checkedIcon`
  components: 18 px circle, 1.5 px ring in the priority color, priority fill
  (p1–p3), margin-top 2; hover shows a 11 px checkmark in the ring color;
  checked = solid fill + checkmark in `bg.canvas`. The hit area is 32 × 32
  (padding 7) so the target meets WCAG 2.5.8. `aria-label="Complete <title>"`.
- Title 14/21 `text.primary`, wraps (`overflow-wrap: anywhere`); completed =
  `text.tertiary` + strikethrough in `text.disabled`.
- Optional description: 12/18 `text.secondary`, one line, ellipsis.
- Meta line: margin-top 3, 12/18 `text.tertiary`, items gap 12 (row-gap 2,
  wraps on narrow screens), each item = 13 px icon + text with 4 px gap, in this
  order: due (urgency color), deadline (target icon, overdue color when <3
  days), recurrence, sub-task progress `1/3`, comments, attachments, labels
  (tag icon + name in the label hue), **epic chip**, live agent ("Claude Code is
  working" with pulse, agent amber 500).
- **Epic chip**: height 20, padding 0 7 0 6, radius 6, 12/500, the epic hue on
  its 10 %/16 % tint, a 7 px diamond (rotated square, radius 1.5) before the
  name. Same chip on board cards and in the detail panel.
- Right cluster (min-height 24, margin-left 8): the ref (`KAM-14`, 12
  tabular `text.tertiary`) or the assignee avatar (20). On hover/focus the ref
  is replaced by actions — edit, due date, comment, `⋯` — 28 px icon buttons in
  `text.tertiary` (hover `text.primary`).
- Drag handle: 22 × 24 at left −48, six-dot grip, visible on hover/focus only.
  Twist chevron for rows with sub-tasks at left −26.
- States: hover = actions + handle + checkmark preview (no background);
  keyboard cursor (`j/k`) = `bg.hover` plus the focus ring (§9.2); selected
  (open in inspector or multi-select `x`) = `bg.rowSelected` extended 12 px
  each side; dragging = `shadow3`, `bg.raised`, radius 6, 2 px slot line in
  `accent` where it will land.
- Density `compact` (PRD §16.6): padding 6 0 5, min-height 32, description
  hidden, meta inline after the title when it fits.

### 6.4 Quick add — **[N] `QuickAdd`** (inline) and **[N] `QuickAddSheet`** (mobile)

- Collapsed: the **+ Add task** row — height 40, 18 px accent plus, 14 px
  `text.secondary`; hover turns the plus into a filled accent circle and the
  label `accentInk`. `q` anywhere opens the editor in the current list.
- Expanded editor card: radius 10, `bg.raised`, ring `0 0 0 1px border` +
  soft `0 2px 8px` shadow; focused ring `borderStrong` + `shadow2`; margin 8 0 4.
  - Body padding 12 14 10. Title line 15/24/500 is a single contenteditable /
    `InputBase` with **live token highlighting**: date tokens on the due-today
    tint, `#project` on `accentSoft` with `accentInk`, `p1..p4` on the priority
    fill with priority ink, unrecognized recurrence on `warn.wash` with a wavy
    `warn.line` underline (PRD §7.11). Radius 4, padding 1 3.
  - Description placeholder 13/20 `text.disabled`.
  - Preview chips row (margin-top 10, gap 6): chips height 28, padding 0 9,
    radius 6, 13 px, 14 px icon. Set values are filled (due tint, priority
    fill) with a 12 px × to clear; unset pickers are outlined (inset 1 px
    `border`): Labels, Epic, Deadline, `⋯`. The not-recognized chip reads
    **"Repeat not recognized"** on `warn.wash` (US-025).
  - Footer: 1 px top `divider`, padding 10 12. Left: project / section picker
    (color dot + "Kamper / Trasa: Bałkany" + chevron, 13/500, 28 high).
    Right: **Cancel** (neutral, `bg.hoverStrong`) and **Add task** (primary,
    accent, 600), both height 32.
  - Keys: Enter adds and keeps the editor open for the next task, Esc closes,
    Tab moves to chips, ⌘Enter adds and opens the detail.
- MUI: `InputBase` **[T]** for the field, `Chip` **[T]** (`size="small"`,
  variants `filled` / `outlined`; the stock `color="warning"` restyled with
  `warn.*`), `Button` **[T]**,
  `Popover` for pickers. Mobile: `Drawer anchor="bottom"` radius 14 14 0 0,
  same contents, keyboard-safe padding.

### 6.5 Section header — **[N] `SectionHeader`**

- Height 36, flex gap 8, bottom rule 1 px `divider`, margin-top 28 between
  sections (0 for the first).
- Name 14/20/600, count 12 tabular `text.tertiary`, `⋯` menu (28) on hover.
- Collapse chevron 24 at left −30, 16 px icon, `text.tertiary`; collapsed
  sections show only the header and its rule.
- Each section ends with its own **+ Add task** row (§6.4).

### 6.6 Board column and card — **[N] `BoardColumn`**, **[N] `BoardCard`**

- Board canvas `bg.board` (light `#f3f2ef`, dark `#131416`) behind the top bar,
  title and filters too.
- Board header: page title row (title 26 + 14 px `text.tertiary` subtitle with
  key, sprint and end date), then the filter row (gap 6, padding-bottom 14):
  TQL field (width 340, height 28, radius 6, `bg.canvas`, inset
  `borderStrong`, 12 px mono), filter chips (28), active chip `accentSoft`/`accentInk`, result count
  12 px right-aligned ("10 of 12 open tasks").
- Column: width 280, header height 36, padding 0 4 0 8, radius 8: status dot
  10 px (§4.2), name 14/600, count 12 tabular, hover actions add (+) and `⋯`
  (28). Cards stack with gap 8, padding-top 8. **+ Add task** at the end
  (height 36, radius 8).
- **WIP over limit** (US-026): header gets `warn.wash` + inset 1 px
  `warn.line`; the count shows `visible / full · limit` (`4 / 4 · 3`) in
  `warn.text` 600; a 12 px line under the header reads "Over the WIP limit by 1".
  Nothing is blocked (PRD §7.3).
- Done rail: collapsed completed/cancelled columns are a 48 px rail
  (`bg.hover`, radius 10) with dot, count and the vertical name (PRD §7.3).
- Card: `bg.raised`, radius 10, padding 10 12, `shadow1`; hover `shadow2`.
  Top row: 16 px priority checkbox + title 14/20 (weight 450, wraps). Optional
  2-line description 12/17 `text.secondary`. Meta line (§6.3) indented 24.
  Footer (margin-top 8, indent 24): ref, sub-task progress bar (36 × 4, radius
  2, accent) with `2/3`, comment count, spacer, live pulse, assignee avatar.
  Blocked card: inset 3 px left bar in overdue red + lock line in meta.
- Drag: the lifted card rotates 2°, `shadow3`, cursor grabbing; the drop slot is
  a 1.5 px dashed `borderStrong` box with a 6 % accent wash at the card's
  height. Drop animates 180 ms; one request writes status + rank (US-026).
- MUI: `Card`/`Paper` **[T]** (`elevation={1}` → `shadow1`), `LinearProgress`
  **[T]** (height 4, radius 2), `Avatar` **[T]**, `Chip` for epic.

### 6.7 Task detail — **[N] `TaskInspector`** on MUI `Drawer`

- ≥1440 px: `Drawer variant="persistent" anchor="right"`, width 560,
  `bg.canvas`, `shadowPanel`; the list reflows beside it and the open row is
  `bg.rowSelected`. 900–1439: `variant="temporary"` over a scrim. <900:
  full-screen `Dialog`. PRD §16.2 "right-hand inspector"; no modal on modal.
- Header 52 (1 px bottom `divider`, padding 0 12 0 20): location crumbs
  (project dot 8 + project / section, 13 px), ref pill (12 px, `bg.hover`,
  radius 4, padding 0 6), spacer, previous `k` / next `j` / `⋯` / close `Esc`
  icon buttons 30.
- Body (scrolls; padding 18 24 24): 20 px checkbox + title 20/28/600 (inline
  edit); description 14/22 `text.secondary` indented 32 (Markdown).
- Properties: definition grid at indent 32, columns `112px 1fr`, row 32: label
  13 px `text.tertiary` with a 15 px icon; values are 28 px ghost buttons
  (hover `bg.hover`, radius 6) opening pickers. Order: Status (pill: 24 high,
  radius 12, 12/500, category color ink on its fill, status dot), Priority,
  Due (+ recurrence), Deadline, Labels (+ add), **Epic** (epic chip + 48 × 4
  progress in the epic hue + "4 / 9 · target 1 Apr"), Assignee (avatar + name),
  Estimate, then custom fields.
- Sub-tasks block (margin-top 22): header 32 (14/600, `1/3`, 64 × 4 progress),
  rows 38 with 16 px checkboxes, bottom rules, ref or live agent on the right,
  "+ Add sub-task" (36, 13 px).
- Activity block: header with pill tabs All / Comments / History (MUI `Tabs`
  **[T]**: height 26, padding 0 9, 12/500, indicator hidden, selected
  `bg.hoverStrong`). Timeline (US-027) is chronological, oldest first, on a
  1 px `divider` spine at x = 13:
  - Comment: 28 px avatar, name 13/600 + time `text.tertiary`, body 14/21.
  - Audit event: 8 px hollow dot on the spine, one 12 px line ("Claude Code set
    due to Today 18:00 and 2 more fields · 1 h ago · Show"), collapsed by
    default (PRD §16.3).
  - WorkLog: agent avatar + "Claude Code · thinkcentre-m700 started a work
    session", then a card (radius 10, inset 1 px `border`, padding 12 14):
    status (pulse + "Active" in agent amber 600), duration, ref; summary
    13/20; artifact chips (26); resume command row (32 high, `bg.hover`,
    12 px mono, ellipsis, **Copy** button).
- Composer pinned at the bottom (1 px top `divider`, padding 12 20 14): 28 px
  avatar + 38 px field (radius 8, inset `borderStrong`) with attach button.

### 6.8 Command palette — **[N] `CommandPalette`** on MUI `Dialog`

- `⌘K` / `Ctrl+K` (and `/` focuses search scope). Dialog top 96 px, centered,
  width 640 (max `100vw − 32`), radius 12, `bg.raised`, `shadow3`, scrim
  `scrim`. Opens in 150 ms (fade + 4 px rise).
- Input row 52: 18 px search icon, query 16 px, scope label right ("Everything"
  / "Tasks" / "Commands", `Tab` cycles), 1 px bottom `divider`.
- Results (padding 6, max-height 420): group labels 12/600 `text.tertiary`
  (padding 10 10 4) — Tasks, Commands, Go to, Projects. Rows 38, padding 0 10,
  radius 8, 16 px icon or priority checkbox, label with the match underlined
  and 600, secondary text 12 px (`KAM-14 · Kamper`), shortcut kbds right.
  Active row `bg.selected` / `accentInk` with an `↵` kbd.
- Footer 40 (`bg.sidebar`, 1 px top `divider`, 12 px): ↑ ↓ navigate, ↵ open,
  Tab scope, Esc close.
- ARIA: `role="dialog"` + combobox input + `listbox`/`option`,
  `aria-activedescendant` for the active row; focus returns to the invoker.

### 6.9 Empty states — **[N] `EmptyState`**

- One sentence + one primary action (PRD §16.6), centered in the content
  column, 96 px from the title: 48 px line icon in `text.disabled`, sentence
  14/21 `text.secondary` (max 360 px), action as a text button in `accentInk`
  or the **+ Add task** row.
- Copy (EN / PL): Inbox "Inbox zero. Capture with Q." / "Skrzynka pusta.
  Zapisz coś klawiszem Q."; Today "Nothing due today." + Upcoming shortcut /
  "Na dziś nic." ; project "No tasks yet." + Add task / "Brak zadań."; filter
  "No tasks match this filter." + Edit filter / "Żadne zadanie nie pasuje do
  filtra."; Agents "No agent is working." / "Żaden agent teraz nie
  pracuje." — no command in M2, because the CLI `login` takes only
  `--email`/`--password` today; the `taskoid login --agent claude-code` hint
  joins the copy with agent login (PRD §9.5, M4).
- No illustrations, no emoji (PRD §16.5).

### 6.10 Toasts — `Snackbar` **[T]**

- One at a time (PRD §16.5), bottom center of the main region, 24 px from the
  bottom; height 44, padding 0 8 0 16, radius 8, `toast.bg`/`toast.text`
  14 px, `shadow3`; action text button in `toast.action` 600 (height 30);
  dismiss icon 28 at 70 % opacity.
- Undo toasts stay 10 s (FR-117, PRD §6.17, ADR-0005) and the timer pauses
  while the toast is hovered or focused; `role="status"`, `aria-live="polite"`. `⌘Z` triggers the latest
  Undo while its toast is visible.
- The existing `RefreshSnackbar` adopts the same look.

### 6.11 Small parts — theme overrides **[T]**

| MUI component | Override |
|---|---|
| `MuiCssBaseline` | body `bg.canvas`, `text.primary`, 14/21, font smoothing antialiased; `color-scheme` per scheme |
| `MuiButton` | `disableElevation`, `disableRipple`; height 32, padding 0 12, radius 6, 13/500, no uppercase; `contained` = accent / onAccent (hover `accentHover`); `text` = `text.secondary` with `bg.hover` hover; new `color="neutral"` = `bg.hoverStrong` background, `text.primary` text, which needs `palette.neutral` (`main` `bg.hoverStrong`, `contrastText` `text.primary`) and `ButtonPropsColorOverrides { neutral: true }` in `augment.d.ts` beside `palette.taskoid` |
| `MuiIconButton` | 32 (size `small` 28), radius 6, `text.secondary`, hover `bg.hover` + `text.primary` |
| `MuiChip` | height 28 (small 20), radius 6, 13 px (small 12/500); `outlined` = inset 1 px `border` |
| `MuiOutlinedInput` | height 36, radius 6, `bg.input`, rest outline `borderStrong` (3:1 boundary), hover `text.tertiary`, focused 2 px `accent` |
| `MuiMenu` / `MuiPopover` | radius 8, `shadow3`, padding 4; `MuiMenuItem` height 32, radius 6, 13 px, gap 10, selected `bg.selected` |
| `MuiTooltip` | `toast.bg` / `toast.text`, 12/18, padding 4 8, radius 6, delay 500 ms, shortcut kbd inside |
| `MuiAvatar` | 20 / 28; circular = human, `variant="rounded"` = agent |
| `MuiDivider` | `divider` |
| `MuiLinearProgress` | height 4, radius 2, track `divider`, bar accent (or epic hue) |
| `MuiBackdrop` | `scrim` |
| `MuiFab` | 56, accent, `shadow3`, only under 900 px |

## 7. Icons

Line icons at 18 px (14/12 small), stroke 1.6, round caps and joins, drawn on a
24 grid — Lucide's geometry ([PRD §16.5](../PRD.md#165-patterns-not-to-use)
names Lucide). Use `lucide-react` (ISC) in `web/` only; the mockups inline
hand-drawn equivalents. No emoji in chrome; no third-party product icons.

## 8. Dark mode

- Same layout and token keys; surfaces step up in lightness with elevation
  (board `#131416` < canvas `#18191b` < sidebar `#1f2023` < raised `#232427`).
- Semantic colors use lighter, less saturated twins (§4.2) and tints rise from
  10 % to 16 % so chips stay visible.
- Shadows get darker and every raised surface keeps a 1 px white 6–8 % ring.
- The toast inverts (light toast on dark canvas) for contrast with the canvas.
- `system` follows `prefers-color-scheme` live; a manual choice overrides it.

## 9. Accessibility

### 9.1 Contrast (WCAG 2.1 AA, computed by `contrast.ts` from the mockup tokens)

All pairs checked by `contrast.ts` pass. Minimum 4.5:1 for text, 3:1 for
non-text (rings, input boundaries, focus) on every surface the element sits on,
including selected rows. The rows marked † were added after the review of this
spec (the `gray` hue, the darker p4, input boundaries) and are computed with the
same WCAG formula; `contrast.ts` gains them in PR 1, and PR 1 also moves the
mockup's light `borderStrong` from `#8d939b` (2.77:1 on the board) to
`#80868e`. Selected numbers:

| Pair | Light | Dark |
|---|---|---|
| text.primary on canvas | 15.80 | 14.35 |
| text.secondary on canvas / sidebar | 6.98 / 6.45 | 7.44 / 6.89 |
| text.tertiary on canvas / sidebar / board / card / selected row | 5.24 / 4.85 / 4.68 / 5.24 / 4.80 | 5.54 / 5.13 / 5.80 / 4.88 / 4.79 |
| accentInk on canvas / on selected item | 7.89 / 6.77 | 10.54 / 7.92 |
| onAccent on accent (primary button) | 5.66 | 6.65 |
| accent on canvas (focus ring, non-text) | 5.66 | 6.86 |
| p1 / p2 / p3 ring on canvas (non-text) | 5.12 / 3.60 / 5.22 | 5.59 / 7.64 / 6.51 |
| † p4 ring on canvas / sidebar / selected item / selected row (non-text) | 3.82 / 3.54 / 3.28 / 3.51 | 4.17 / 3.86 / 3.13 / 3.61 |
| p1 / p2 / p3 ink on its fill | 5.69 / 5.32 / 5.98 | 5.70 / 6.95 / 6.36 |
| due overdue / today / tomorrow / week on canvas | 5.74 / 5.36 / 5.25 / 6.28 | 5.84 / 7.84 / 8.19 / 7.31 |
| due overdue on card / selected row | 5.74 / 5.27 | 5.15 / 5.06 |
| due today on its tint (quick-add chip) | 4.68 | 5.88 |
| warn.text on warn.wash | 6.09 | 8.03 |
| toast text / action | 13.59 / 8.96 | 13.12 / 6.55 |
| agent Claude text on canvas / on its avatar wash | 5.83 / 5.13 | 9.53 / 7.17 |
| tag hues on canvas (min of 9) / on tint (min of 9) | 5.25 / 4.58 | 6.73 / 5.20 |
| † gray hue on canvas / on its tint | 5.80 / 5.08 | 6.83 / 5.21 |
| † borderStrong on canvas / `bg.input` (= `bg.raised`) / board / sidebar (input outline, non-text) | 3.67 / 3.67 / 3.28 / 3.40 | 3.83 / 3.38 / 4.01 / 3.54 |

The `divider` (`#e9e8e4`, 1.23:1) and `border` (`#dcdad5`, 1.40:1) are
decorative: no information depends on them, and no input uses `border` as its
only boundary. An input outline sits against its own fill and against the
surface around it (the board's TQL field on `bg.board`, inputs on the canvas,
the inspector and the raised menus), so `borderStrong` is checked on each of
them; the lowest is 3.28:1, light, on the board. Priority p4 is the quietest
ring on purpose and still meets the
non-text minimum on every surface it sits on (lowest 3.13:1, dark, on a
selected palette row).

### 9.2 Focus

- `:focus-visible` everywhere: `outline: 2px solid accent; outline-offset: 2px`
  on controls; rows and cards use an inset ring `box-shadow: inset 0 0 0 2px
  accent` with radius 6 (rows) / 10 (cards) so it never clips in scroll
  containers. Never `outline: none` without this replacement.
- Revealed-on-hover controls (row actions, drag handle, section menu) also
  appear on `:focus-within` of their row.
- Dialogs (palette, mobile detail, quick-add sheet) trap focus and restore it
  to the invoker on close; the persistent inspector does not trap focus —
  `F6` cycles sidebar → content → inspector.

### 9.3 Keyboard

The shortcut table of PRD §7.10 is the source (`shortcuts.ts`); the visual
contract: `j/k` moves a visible row cursor (§6.3 states) and scrolls it into
view with 48 px margin; `Enter` opens the inspector; `e` completes with the
checkbox animation and an Undo toast; `x` toggles selection; `?` opens a
cheat-sheet dialog (two columns of kbd + label rows, 640 px). Every menu item
shows its shortcut in a kbd on the right. Drag-and-drop has a keyboard path:
`Space` lifts the focused card or row, arrows move, `Space` drops, `Esc`
cancels, with live-region announcements.

### 9.4 Other

- Targets ≥ 24 × 24 (checkbox hit area 32, icon buttons 28–32).
- `lang` follows the UI language (PL/EN); Polish strings are ~25 % longer —
  sidebar items, chips and buttons never truncate at 280 px sidebar width
  (longest: "Filtry i etykiety").
- Status and priority are announced as text (`aria-label="Priority 1"`, column
  header "In progress, 4 tasks, over WIP limit 3").
- `prefers-reduced-motion` honored (§4.6); `forced-colors: active` keeps rings
  and focus with system colors (`CanvasText`, `Highlight`).

## 10. Implementation slicing (story-sized PRs)

Each PR ships `check` + `smoke` + `e2e` green. The `visual` suite is not a
required check (CLAUDE.md §visual), and the `visual-baselines` workflow that
renders baselines on the linux runner is deferred (FOUNDATION.md, CI baseline):
it is not in `.github/workflows/`, and agents cannot add it there. PR 1
therefore stages `visual-baselines.yml` (adapted from the foundation copy) in
`.github/workflows-staged/` for the owner to move, and commits no baselines.
Until the owner moves it, pixel-changing PRs merge on the required checks and
leave `visual/__screenshots__/` untouched. The first dispatch with
`update: true` after the move regenerates every baseline in its own PR,
replacing the foundation-brand ones; from then on any PR that changes pixels on
purpose dispatches it and commits the new PNGs in the same PR. PR 9 stages
`approve-visuals.yml` the same way. PRD §19 records the same exception for
story acceptance: until the move, a UI story (US-024..030, US-092, US-093) is
accepted on the required checks plus its Playwright and browser verification
without committed PNGs, and the owner's approval of the M2 matrix stays in
US-031 (PR 9).

| # | PR | Stories | Contents | Done when |
|---|---|---|---|---|
| 1 | **Theme tokens + app shell + list rows on existing routes** | US-024 (shell) | `taskoid-tokens.ts`, palette augmentation, CSS-variables theme with light/dark schemes, `ThemeMode` `taskoid` default + storage fix (§3), Appearance switcher in the workspace menu, Inter Variable fallback; new `AppShell` = `Sidebar` (routes that exist today: tasks/todos list, board, team board, members, settings) + `TopBar`; `TaskRow`, `TaskCheckbox`, `TaskMeta`, `SectionHeader`, `EmptyState`, toast restyle applied to the current `/app` and `/app/tasks` lists; logbook and material still selectable | the current routes render in the new look in light and dark; ThemeSwitcher, theme-mode and AppShell tests updated; `visual-baselines.yml` staged in `.github/workflows-staged/` |
| 2 | Sidebar data + i18n + mobile shell | US-024 (rest) | project tree with color dots and counts, collapse persistence, PL/EN strings for every shell string (no hard-coded strings lint), `<900` drawer + mobile bar | switching PL/EN changes all shell strings; 390 px layout has no horizontal scroll |
| 3 | Quick add + Inbox / Today / Upcoming lists | US-025 | `QuickAdd` with token highlighting and preview chips (parser from the shared core), mobile sheet + FAB, Today/Inbox/Upcoming pages with due grouping and empty states | the two US-025 acceptance checks pass in Playwright |
| 4 | Board | US-026 | `BoardColumn`, `BoardCard`, WIP header, done rail, drag visuals + keyboard drag, filter row (TQL field as display + builder entry), Undo toast | the two US-026 checks pass |
| 5 | Task inspector | US-027 | `TaskInspector` responsive (persistent / overlay / full screen), properties grid, sub-tasks, activity timeline with comment / audit / WorkLog items, composer | US-027 timeline check passes |
| 6 | Command palette + shortcuts + focus system | US-030 | `CommandPalette`, cheat sheet, row cursor, focus rings audit | every shortcut has an e2e test |
| 7 | Live presence | US-028 | agent pulse in rows/cards/sidebar count, live insert animation (180 ms) | CLI write appears within 2 s, visibly |
| 8 | Overview in the same language | US-029 | panels as sections with headers and rows from §6.3; no hero numbers | eight panels render in order |
| 9 | Visual baseline matrix | US-031 | baselines for M2 screens × light/dark × PL/EN, rendered by `visual-baselines` once the owner has moved it; `approve-visuals.yml` staged | approved via `/approve-visuals` after the owner moves that workflow |

Epic chips (§6.3, §6.6) and the Epics sidebar entry landed with the epics
resource (US-092 web, m2-03b): the chip links to the epic page from list rows
and board cards, and until the task inspector (§6.7, US-027) brings the
metadata-grid picker, a task's epic is set or cleared from the epic menu in the
row's hover actions (always visible under 900 px). The tasks page carries a
List / Board switch whose board groups tasks by status category; the board of
US-026 replaces it.

Row 3 (US-025, m2-05b) ships `QuickAdd` on every task list, in a dialog for the
sidebar entry and `q` where no list editor is on screen, and in the bottom sheet
behind the FAB under 900 px. The browser runs the domain parser for instant
highlighting; the server preview (`POST /tasks/quick`, `mode: preview`) is the
truth for chips and blockers, and the footer picker sends the list's project,
section and epic as the request's default destination; Today's editor (and the
dialog or sheet opened from Today) adds "today" to the request only when the
text names no date of its own. What waits: the
description line (the quick-add API takes text only), the Epic and `⋯` pickers
(US-027 inspector), ⌘Enter opening the detail (US-027), dragging a task onto an
Upcoming day (US-026 drag), Upcoming's unscheduled-with-deadline column, and
Today's human scope, manual day order and planned-minutes total against capacity
(PRD §7.2; US-058, FR-37 "Today (with capacity)"): the web has no actor
directory to tell an agent assignee apart yet, so Today lists every open task
due today, overdue or with a deadline today. The Inbox is a fixed sidebar entry, so the Projects group no longer lists it; the
fixed entries render as Add task, Inbox, Today, Upcoming, Epics, then the
pre-M2 Tasks, Ledger and Members; Board and Team board sit in the Legacy
section since row 4.

Row 4 (US-026, m2-06) replaces that read-only category board. The route stays
`/app/tasks?project=…&view=board`, where the sidebar's project links and the
List / Board switch already land; without `project` it is the cross-project
board grouped by status category. Columns are the project's live statuses in
rank order; an archived status still holding a card shows as a read-only column
(no drop or reorder into it, and its cards move out to a live status of the
target category with no Undo, since the archived status takes no task back). A status carries a nullable soft `wipLimit` (set with
`taskoid status-set update --wip-limit`); until saved views (US-055, PRD §6.6
`View.wip`) exist, the limit lives on the status. The header then reads
`visible / full · limit`: `full` counts every live top-level task in the status,
the same count the server warns on (in a completed or cancelled column it
includes cards closed before the recent window and, on an epic-filtered board,
cards outside the epic), `visible` the cards the column shows after the epic
filter, the recent window and the personal quick filter, and the header
turns amber once `full` passes the limit. `PATCH /api/v1/tasks/:id` (and the
complete, cancel and reopen intents) answer a move past the limit (a project move without `statusId` included) with
`warnings: [{code: "wip_exceeded", statusId, count, limit}]` and the Undo toast
says so; nothing is blocked. v1 warns on moves only: creating or restoring a
task straight into a full status answers no warning, and only the task change
routes carry `warnings` in their output schema. Completed and cancelled columns start as
48 px rails and show only cards closed in the last 7 days
(`completedPolicy.recentDays` default). Cards are top-level tasks with their
sub-task progress, labels and estimate. A drop is one `PATCH` with `statusId`
and `position {after, before}` (the nearest same-project neighbours) under
`If-Match` (ADR-0015); the `tasks` island core (rung 2: optimistic writes and
undo) holds the move in flight, rolls it back on an error and offers a 10 s
Undo that puts the card back in its old status next to its old rank neighbour
in the project (taken from every loaded task, not only the filtered cards); the
10 s window starts when the server confirms the move. A refused move refetches
the board so a retry carries the current version; a refused Undo closes its own
offer (its saved version is stale), and dismissing an error brings back the Undo
of a newer move with the time the error hid it added back to its window.
Drag needs no library: pointer events (mouse and pen after 5 px, touch after a
250 ms hold) and the keyboard path of §9.3 with live-region announcements; a
keyboard lift ends on a pointer press or focus outside the card, a pointer
released off every legal column or outside the board's visible scroll area
cancels (the target is taken from where it is released), and a keyboard drop into a collapsed
column expands it and keeps focus on the card.
Targets the shared transition table refuses (completed ↔ cancelled), or a
category the task's project has no status for, are dimmed and skipped; on the
cross-project board a card stays put until its project's statuses have loaded. The
filter row is a plain quick filter over title and ref until the query language
(PRD §7.9) ships its field. What waits: the column `+ Add task` and `⋯`,
assignee avatars (no actor directory yet), swimlanes, a column field other than
status, field-sorted mode and the live pulse (US-028). The pre-M2 Board and Team
board moved into a collapsed Legacy section at the end of the sidebar; their
routes and specs stay.

On the epic page, "Add task to this epic" is the same `QuickAdd`, whose footer
picker (PRD §7.12) starts on the project most of the epic's linked tasks belong
to, or the Inbox when the epic has none. A deleted epic's Undo lives in the `epics` island
core at rung 2 (`web/src/features/epics/core/`, `@xstate/store`): the
graduation triggers are state that survives component unmount (the epic page
unmounts as it navigates to the index that shows the toast) and undo. The core
keeps the deletion time, so the 10 s window counts from the delete, not from
whenever the index mounts, and a failed restore keeps its toast open with the
error until it is dismissed.
