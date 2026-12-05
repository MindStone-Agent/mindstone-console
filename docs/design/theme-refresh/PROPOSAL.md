# Console visual refresh: proposal

**Status:** step 1, a proposal for Clint. Nothing is implemented. Step 2 starts only once the direction is agreed.

**Goal:** someone used to Copilot Studio, ChatGPT, Claude.ai or Gemini should find the Console modern and familiar, not dated or amateurish.

**Method:** screenshots of every main page, in light and dark, on desktop and phone, taken from a fresh install of `main` (`before/`). The same pages were then shot again with a small mock stylesheet injected into the running Console (`after/`, from [`mock.css`](mock.css)). The mock is only a preview: it changes theme values and a few classes. The real change would be made in the theme and shared components (see [Step 2](#step-2-how-it-would-be-built)).

## What we have now

The **chat** is LibreChat's, and already close to ChatGPT: a left rail, a chat list, a pill composer and suggestion chips. It doesn't look dated, but it reads as borrowed. It uses LibreChat's green for every primary action, and the login is a near copy of ChatGPT's.

The **MindStone pages** (settings, setup, personas, skills, approvals, memory, providers) are where it looks amateurish:

- **Cards:** every section is a heavy bordered box, often with boxes inside it, and the boxes carry no hierarchy.
- **Links:** they are underlined text standing in for actions ("Back to settings", "Change", "Model providers"). On a settings page these read as a 2005 web form.
- **Buttons:** about 7 hand-written variants (`rounded px-3 py-1` and so on). They are small, square-ish and grey-bordered, with no consistent primary or secondary.
- **Values:** ordinary values (a model, a memory setup, a persona) are in monospace, which reads as config, not product.
- **Empty states:** a whole empty card says "None."
- **Setup steps:** a plain run of text ("1. Access 2. Model provider …").
- **Dark mode:** cards are darker than the page around them (`surface-primary` is near-black), so they look like holes, not raised surfaces. Disabled primary buttons turn a muddy green.

| Before | |
|---|---|
| ![Settings, light](before/light-desktop-settings.png) | ![Settings, dark](before/dark-desktop-settings.png) |
| ![Skills, light](before/light-desktop-skills.png) | ![Setup, dark](before/dark-desktop-setup.png) |

## What the benchmarks do

| | Copilot Studio (Fluent 2) | ChatGPT | Claude.ai | Gemini |
|---|---|---|---|---|
| Type | Segoe UI; semibold titles; 14 px UI | system sans; 14–16 px; few weights | sans UI with a serif display face; generous line height | Google Sans; large friendly greeting |
| Color | neutral greys with one brand blue | near-monochrome; black primary buttons | warm off-white; one orange accent | neutral with a blue/gradient accent |
| Surfaces | cards with a soft shadow, 4–8 px radius, hairline borders | almost no borders; spacing does the grouping | soft cards, 12 px or more radius | rounded pills and soft containers |
| Admin pages | page header (title, description, actions on the right), command bar, cards, tables | settings dialog: label left, control right, plain rows | settings as simple rows and sections | settings as plain rows |
| Empty states | icon, one line, one action | short line, one action | short line, one action | illustration or icon, one action |

**What they share:**
- one accent color;
- hairline borders or none, with soft elevation;
- radius 8 to 12;
- buttons that look like buttons;
- sans for values (monospace only for code);
- room to breathe;
- a page header pattern on admin pages.

## The proposal

### 1. Typography
- **Font:** keep **Inter** (already loaded); no new font to ship.
- **Headings:** semibold (600), not bold (700), with slight negative tracking: page title 24 px, section 18 px, card title 16 px.
- **Body:** 14 px for UI and 15–16 px for chat text, both at line height 1.5.
- **Monospace:** only for code, ids and file contents (USER.md), never for ordinary values (`ollama/glm-5.3-flash:cloud` stays mono because it is an id; "General Companion" doesn't).

### 2. Spacing and density
- 4 px grid.
- Card padding 20–24 px.
- 16 px between cards and 32 px between page sections.
- Admin content width up to 960 px, as now.
- List rows 44–48 px high, with a hover state.

### 3. Color tokens and accent
- **Accent:** one brand accent from the MindStone logo, **amber**. Primary buttons use amber-700 (`#B45309`): white text on it is 5.0:1 (WCAG AA). Links use amber-700 in light (5.0:1 on white) and amber-500 in dark (6.9:1 on the dark card surface). Focus rings use amber-600, which as a non-text outline needs only 3:1 (it is 3.2:1 on white; it would fail as link text). This replaces LibreChat's green and gives the Console its own look, the way Claude has its orange.
- **Neutrals:** keep the grey scale, with lighter hairline borders in light (`#E5E5E5`).
- **Dark surfaces:** cards *lighter* than the page (`#282828` on `#212121`), so they lift.
- **Status colors** (success, warning, error, neutral) stay as the shared tokens the Approvals page already uses.

### 4. Radius and shadows
- **Radius scale:** 8 px for inputs and buttons, 12 px for cards, full for pills and the composer (as now).
- **Light:** cards get a 1 px hairline plus a very soft shadow (`0 1px 2px rgb(0 0 0 / .04)`).
- **Dark:** no shadow; the lighter surface carries the elevation.

### 5. Sidebar and composer
- **Sidebar:**
  - the active item gets a soft pill highlight with an amber marker;
  - the "MindStone" group heading becomes a small muted label;
  - one item height (32–36 px) and 16 px icons at one stroke width.
- **Composer:**
  - amber focus ring and a soft shadow;
  - the send button turns amber when there is text (grey when empty, as now);
  - the suggestion chips get the 8 px radius and a hover fill.
- **Chat:** otherwise left as it is. It is already the most familiar part, and the journey covers it heavily.

### 6. Admin pages: one layout
- **Page header:**
  - the title, then a one-line description (long help moves into an "About this page" disclosure);
  - actions on the right as buttons;
  - "Back to settings" becomes a breadcrumb ("Settings › Skills").
- **Cards:**
  - the card title row holds the title, a count badge (`Active skills · 0`) and the card's actions on the right;
  - rows inside a card are dividers, not cards inside cards.
- **Buttons:** three kinds everywhere.
  - **Primary:** amber, one per card at most.
  - **Secondary:** quiet fill.
  - **Destructive:** red.
- **Links:** underlined links that mean an action become buttons or row links. Links inside sentences stay links.
- **Setup:** the step list becomes a stepper (numbered dots on a line, the current step highlighted, done steps ticked).

### 7. Icons and empty states
- **Icons:** keep Lucide (already used), at one size (16 px in rows, 20 px in headers) and one stroke.
- **Empty states:** "None." becomes an empty state: an icon, one line saying what the thing is, and the action that fills it. For example, "No active skills yet. Build one from a built-in skill, or from scratch." with **Build a skill**.

| After (mock: theme values and a few classes only) | |
|---|---|
| ![Settings, light](after/light-settings.png) | ![Settings, dark](after/dark-settings.png) |
| ![Skills, light](after/light-skills.png) | ![Chat, dark](after/dark-chat.png) |

The mock shows items 3 and 4 and part of item 6, through tokens alone: the accent, lifted dark cards, lighter borders, softer cards and accent links. The structural items need the shared components below: page headers, buttons instead of links, empty states and the stepper.

## Step 2: how it would be built

Once the direction is agreed, the change goes in layers, lowest risk first:

1. **Theme tokens** (`client/src/style.css`, `:root` and `.dark`): accent, borders, dark surfaces, ring. One file; every page follows.
2. **Tailwind theme** (`client/tailwind.config.cjs`): the radius scale and the type scale.
3. **Shared MindStone styles:** one module (for example `components/MindStone/ui.ts`) exporting `card`, `cardHeader`, `primary`, `secondary`, `destructive`, `link` and `badge`. Today 13 pages define the same `card` string and about 7 button variants; each switches to the shared one. Only class strings change; no markup, roles, test ids or labels.
4. **Three small shared components:** `PageHeader` (title, description, actions, breadcrumb), `EmptyState` (icon, line, action) and `Stepper` (setup). These are adopted page by page, keeping every heading text, label and test id the journey uses.

**Guardrails:**
- J1–J13 select by role, label, test id and section `aria-labelledby`, never by style classes, so layers 1–3 can't move them. Layer 4 keeps every one of those names.
- Before sending:
  - the full stack journey runs on the branch;
  - the same screenshot script reruns for a before/after set in light and dark;
  - the specs, `tsc`, ESLint, Prettier and import sorting pass.
- Contrast is checked for AA on every token pair that changes.

**Open questions for Clint:**
1. **Accent:** amber from the logo (proposed), or a neutral black/white primary like ChatGPT's?
2. **Display face:** keep Inter for headings too (proposed), or add a serif display face for page titles, the way Claude does?
3. **Chat:** leave the chat page as it is apart from the accent and composer polish (proposed), or bring it into scope?
