# ontherecord Design System

A lightweight, zero-dependency design system built on **W3C DTCG 2025.10** design tokens, native CSS custom properties, and Shadow DOM Web Components (`OtrElement`).

For the full generated table of every token, CSS variable, and dark/light value, see [`docs/TOKENS.md`](./TOKENS.md).

---

## 1. Design Principles

1. **Broadcast & Studio Clarity**: Information density favors rapid scanning of live stream status, wall-clock timestamps, and long-form transcripts without visual clutter.
2. **Tabular Numerals Everywhere**: All clocks, durations, percentages, byte sizes, and queue metrics use `font-variant-numeric: tabular-nums` so live updates never jitter.
3. **Semantic-First Theming**: Components consume *purpose-named* semantic tokens (`--color-bg-surface`, `--color-text-muted`, `--color-status-warning`)—never raw palette values—so dark and light themes stay coherent automatically.
4. **WCAG 2.2 AA Accessible by Default**: Every theme is automatically tested in `web/tests/tokens.test.ts` for WCAG 2.2 AA text contrast (≥ 4.5:1 across composited glass surfaces and status badges) and non-text UI contrast (≥ 3.0:1 for `--color-border-control`, focus rings, and status graphics). Controls maintain ≥ 24×24 CSS px target sizes (`2.5.8`), skip-to-content navigation (`2.4.1`), `scroll-padding` focus clearance above the fixed dock (`2.4.11`), single-pointer alternatives for dragging (`2.5.7`), plus `prefers-reduced-motion`, `prefers-reduced-transparency`, and `forced-colors` support.
5. **Zero Runtime Dependencies & On-Demand Theme Splitting**: Base scale + Light/Dark tokens compile into `web/src/tokens.generated.css` inherited cleanly across every Shadow DOM boundary, while each fun theme compiles into its own standalone CSS chunk (`web/src/themes/<id>.generated.css`) loaded lazily on demand via `web/src/lib/theme-loader.ts`.

---

## 2. Token Architecture (W3C DTCG 2025.10)

All design tokens live under [`web/tokens/`](../web/tokens/) and conform to the **W3C Design Tokens Community Group (DTCG) 2025.10** Format, Color, and Resolver modules:

```text
web/tokens/
├── ontherecord.resolver.json   # DTCG 2025.10 Resolver (sets + theme modifier + resolutionOrder)
├── primitives.tokens.json      # Internal sRGB palette + scale tokens (font, space, radius, duration, z, layout)
└── themes/
    ├── dark.tokens.json        # Semantic color & shadow tokens for Dark theme
    ├── light.tokens.json       # Semantic color & shadow tokens for Light theme
    ├── on-air.tokens.json      # Late-night FM booth & warm VU glow (dark)
    ├── synthwave.tokens.json   # 80s neon cassette & midnight violet (dark)
    ├── phosphor.tokens.json    # Retro CRT oscilloscope & P31 green (dark)
    ├── newsprint.tokens.json   # Archival broadsheet & press-ink warmth (light)
    ├── matcha.tokens.json      # Warm oat ceramic & whisked botanical green (light)
    └── bubblegum.tokens.json   # Playful pop-candy pink & plum ink (light)
```

### Layering Rules
- **Primitives (`palette.*`)** define raw sRGB color values (`colorSpace: "srgb"`, normalized `components`, optional `hex`). They are **internal** and intentionally **not emitted** as CSS custom properties.
- **Scale Tokens (`font.*`, `space.*`, `radius.*`, `duration.*`, `z.*`, `layout.*`)** define defaults on `:root` and may be overridden per theme (for example, sharp `0px` CRT corners and monospace UI in **Phosphor**, broadsheet corners and serif prose in **Newsprint**, or bubbly rounded radii in **Bubblegum**).
- **Semantic Theme Tokens (`color.*`, `shadow.*`)** alias primitives (`"{palette.slate.850}"`) or define translucent sRGB values and composite `shadow` objects. Every theme file **must** expose identical token keys and declare `$extensions["ontherecord.theme"]` (`label`, `colorScheme`, `tagline`).

### Compiler & Generated Artifacts
Run inside `web/`:

```bash
npm run tokens:build   # Compiles DTCG tokens -> tokens.generated.css + tokens-preview.generated.css + src/themes/*.generated.css + docs/TOKENS.md
npm run tokens:check   # Fails if generated CSS or docs are out of sync with web/tokens/
```

`npm run build` automatically runs `tokens:build` before typechecking and bundling with Vite.

---

## 3. Themes

`ontherecord` supports standard (`Auto`, `Dark`, `Light`) and curated fun themes managed by [`web/src/lib/theme.ts`](../web/src/lib/theme.ts) and selected from the Theme Picker dialog in `<otr-app>`:

| Mode | `localStorage` (`otr-theme`) | `html[data-theme]` | `color-scheme` | Behavior |
| --- | --- | --- | --- | --- |
| **Auto** (default) | *(unset)* | *(unset)* | `light dark` | Follows OS `prefers-color-scheme` (dark fallback if unsupported). |
| **Dark** | `"dark"` | `"dark"` | `dark` | Forces classic studio slate dark palette. |
| **Light** | `"light"` | `"light"` | `light` | Forces crisp daylight slate light palette. |
| **On Air** | `"on-air"` | `"on-air"` | `dark` | Late-night FM booth & warm VU glow. |
| **Synthwave** | `"synthwave"` | `"synthwave"` | `dark` | 80s neon cassette & midnight violet. |
| **Phosphor** | `"phosphor"` | `"phosphor"` | `dark` | Retro CRT oscilloscope & P31 green. |
| **Newsprint** | `"newsprint"` | `"newsprint"` | `light` | Archival broadsheet & press-ink warmth. |
| **Matcha** | `"matcha"` | `"matcha"` | `light` | Warm oat ceramic & whisked botanical green. |
| **Bubblegum** | `"bubblegum"` | `"bubblegum"` | `light` | Playful pop-candy pink & plum ink. |

### Implementation Details
- **Zero Flash of Wrong Theme (FOUC)**: An inline `<script>` in [`web/index.html`](../web/index.html) applies `document.documentElement.dataset.theme` synchronously before first paint for every built-in and fun theme, paired with `<meta name="color-scheme" content="dark light" />`.
- **Native Control Adaptation**: Setting `color-scheme` on `:root[data-theme="..."]` ensures scrollbars, checkboxes, `<select>` menus, and `<input type="date" | "time">` pickers match the active theme.
- **Live Theme Previews Without Raw Colors**: `tokens-preview.generated.css` emits compact `[data-theme-preview="<id>"]` blocks so the lazy-loaded Theme Picker (`<otr-theme-dialog>`) renders accurate mini-UI swatches using semantic CSS variables alone.
- **Cross-Tab Sync**: `<otr-app>` listens to `window` `storage` events so switching themes updates all open tabs immediately.
- **Surface Elevation Hierarchy**:
  - **Dark mode**: Deeper surfaces are darker (`--color-bg-surface-deep` < `--color-bg-canvas` < `--color-bg-surface` < `--color-bg-surface-raised` < `--color-bg-surface-hover`).
  - **Light mode**: Primary cards sit on crisp white (`--color-bg-surface`) over a subtle cool-slate canvas (`--color-bg-canvas`), with recessed inputs/tracks slightly tinted (`--color-bg-surface-deep`) and clear structural borders (`--color-border-default`).

---

## 4. Strict Token Usage Rules

Strict token usage is **automatically enforced** by [`web/tests/tokens.test.ts`](../web/tests/tokens.test.ts) on every `npm test`:

1. **No raw color literals** (`#hex`, `rgb()`, `rgba()`, `hsl()`, `hsla()`, `oklch()`, etc.) in any file under `web/src/` outside `tokens.generated.css` and `tokens-preview.generated.css`.
2. **No fallback values on design tokens** inside `var(--...)` (e.g. write `var(--color-text-muted)`, never `var(--color-text-muted, #8c96ad)`). Only runtime-measured layout variables (`--header-height`, `--dock-height`) may carry fallbacks.
3. **No undefined CSS variables**: Every `var(--...)` used in `web/src/` must exist in `tokens.generated.css` or the runtime layout allowlist.
4. **No raw `font-family`, `font-weight`, `line-height`, `border-radius`, `blur()`, `z-index`, spacing (`padding`/`margin`/`gap`), or duration literals**: Always use `--font-*`, `--radius-*`, `--blur-*`, `--z-*`, `--space-*`, `--size-*`, and `--duration-*`.
5. **No dead design tokens**: Every emitted CSS custom property must be actively referenced in `web/src/`.
6. **No hardcoded color arrays in TypeScript**: Dynamic visual categories (such as timeline show segments in `otr-timeline.ts`) reference semantic CSS variables (`var(--color-timeline-show-1)` .. `var(--color-timeline-show-6)`) so theme switches apply instantaneously without re-rendering.

---

## 5. Typography, Spacing & Motion Guidelines

- **Type Scale**: Use `--font-size-2xs` through `--font-size-2xl`.
  - Section headings (`<h2>`): `--font-size-md`, uppercase, `--font-letter-spacing-wider`, `--color-text-muted`.
  - Transcript prose: `--font-size-base`, `--font-line-height-prose` (`1.72`), capped at `--layout-prose-max` (`46rem` / ~74ch).
  - Monospace inputs (e.g. glossary editor): `--font-family-mono`.
- **Spacing**: Use the 4px-based `--space-*` scale (`--space-0-5` = 2px, `--space-1` = 4px, `--space-2` = 8px, `--space-4` = 16px, `--space-5` = 20px, etc.).
- **Control & Target Sizes**: Use `--size-target-min` (`24px`, WCAG 2.2 AA minimum target), `--size-control-sm` (`28px`, compact buttons/tabs/pills), `--size-control-md` (`32px`, icon buttons), `--size-control-lg` (`36px`), and `--size-checkbox` (`18px`).
- **Border Radius**:
  - Top-level cards: `--radius-xl` (`12px`)
  - Nested cards / timeline track / trim drawer: `--radius-lg` (`10px`)
  - Buttons / inputs / tabs / pills: `--radius-md` (`8px`)
  - Chips / tooltips / trim handles: `--radius-sm` (`6px`)
  - Badges / progress bars / status dots / station pills: `--radius-full` (`999px`)
- **Motion**: Use `--duration-fast` (`100ms`) for hover/tooltip feedback, `--duration-normal` (`140ms`) for standard state transitions, and `--duration-slow` (`300ms`) for progress fills.
- **Z-Index**: Layer exclusively via `--z-*` (`hover` < `playhead` < `trim` < `trim-handle` < `sticky` < `tooltip-compact` < `header` < `dock`).

---

## 6. Shared Component Patterns

Every Shadow DOM component extending `OtrElement` ([`web/src/lib/element.ts`](../web/src/lib/element.ts)) inherits [`web/src/shared-styles.css`](../web/src/shared-styles.css) via Constructable Stylesheets:

- **Containers**: `.stack` (vertical grid with `--space-4` gap), `.card`, `.head-row`, `.group`.
- **Buttons**: `.btn` with modifiers `.primary` (solid accent, `--color-text-on-accent`), `.amber` / `.active` (warning/active toggle), `.danger` (destructive action), and `.sm` (compact size). Always pair icon-only or compact buttons with `aria-label` or visible text.
- **Badges**: `.badge` with semantic tones `.green`, `.blue`, `.amber`, `.red`, `.muted`.
- **Metrics & Progress**: `.stats-grid` with `.val` (`.green`, `.blue`, `.amber`, `.red`) + `.lbl`, paired with `.bar` / `.fill` (`.green`, `.amber`).
- **Icons**: 16×16 inline SVGs in [`web/src/icons.ts`](../web/src/icons.ts) using `currentColor` and `aria-hidden="true"` so icons adapt automatically to light/dark text tokens.

---

## 7. Adding or Updating a Token

1. If introducing a new base color, add it to `palette` in [`web/tokens/primitives.tokens.json`](../web/tokens/primitives.tokens.json) using DTCG 2025.10 sRGB object format (`colorSpace`, `components`, `hex`).
2. Add the semantic token with a clear `$description` to **every** theme file under [`web/tokens/themes/`](../web/tokens/themes/) (or to `primitives.tokens.json` for a theme-invariant scale token).
3. Regenerate CSS and documentation and run checks:
   ```bash
   cd web
   npm run tokens:build
   npm test
   npm run lint
   npm run typecheck
   ```
