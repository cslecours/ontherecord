# Design Token Reference

> Auto-generated from [`web/tokens/ontherecord.resolver.json`](../web/tokens/ontherecord.resolver.json) (W3C DTCG 2025.10).
> Do not edit manually — run `npm run tokens:build` in `web/` after modifying `web/tokens/`.

See [`docs/DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) for usage guidelines, theme behavior, and component patterns.

## Semantic Colors (Light & Dark)

| CSS Variable | DTCG Token | Dark | Light | Description |
| --- | --- | --- | --- | --- |
| `--color-bg-canvas` | `color.bg.canvas` | `#0c0f16` (`palette.slate.950`) | `#f6f8fc` (`palette.slate.25`) | Page root background. |
| `--color-bg-surface` | `color.bg.surface` | `#141923` (`palette.slate.850`) | `#ffffff` (`palette.neutral.white`) | Primary card background. |
| `--color-bg-surface-raised` | `color.bg.surfaceRaised` | `#1b2230` (`palette.slate.800`) | `#eef2f9` (`palette.slate.75`) | Secondary controls, buttons, and station pills. |
| `--color-bg-surface-hover` | `color.bg.surfaceHover` | `#232d40` (`palette.slate.750`) | `#e2e8f0` (`palette.slate.200`) | Hover state for raised controls. |
| `--color-bg-surface-deep` | `color.bg.surfaceDeep` | `#0e131d` (`palette.slate.925`) | `#f1f5f9` (`palette.slate.100`) | Recessed containers such as form inputs, timeline track, and speed group. |
| `--color-bg-surface-inner` | `color.bg.surfaceInner` | `#0f141e` (`palette.slate.900`) | `#f6f8fc` (`palette.slate.25`) | Nested cards inside primary cards (search hits, station config cards). |
| `--color-bg-surface-pill` | `color.bg.surfacePill` | `#101520` (`palette.slate.875`) | `#f1f5f9` (`palette.slate.100`) | Subtle pills, filter tabs, and legend strips. |
| `--color-bg-bar-track` | `color.bg.barTrack` | `#1f2737` (`palette.slate.775`) | `#e2e8f0` (`palette.slate.200`) | Unfilled progress bar track. |
| `--color-bg-header-glass` | `color.bg.headerGlass` | `rgb(20 25 35 / 0.94)` | `rgb(255 255 255 / 0.92)` | Translucent sticky header and transcript toolbar background. |
| `--color-bg-dock-glass` | `color.bg.dockGlass` | `rgb(15 20 30 / 0.96)` | `rgb(255 255 255 / 0.95)` | Translucent fixed bottom player dock background. |
| `--color-bg-tooltip` | `color.bg.tooltip` | `#0b0e14` (`palette.slate.975`) | `#0f172a` (`palette.slate.910`) | Floating timeline hover tooltip background. |
| `--color-border-default` | `color.border.default` | `#262f42` (`palette.slate.700`) | `#cbd5e1` (`palette.slate.300`) | Default structural border for cards, tables, and inputs. |
| `--color-border-subtle` | `color.border.subtle` | `rgb(38 47 66 / 0.65)` | `rgb(203 213 225 / 0.7)` | Low-emphasis internal dividers (show bar, transcript legend). |
| `--color-border-button` | `color.border.button` | `#2a354b` (`palette.slate.675`) | `#cbd5e1` (`palette.slate.300`) | Default button border. |
| `--color-border-hover` | `color.border.hover` | `#3b4c6e` (`palette.slate.575`) | `#94a3b8` (`palette.slate.450`) | Interactive border hover state. |
| `--color-border-chip` | `color.border.chip` | `#2e3b52` (`palette.slate.650`) | `#cbd5e1` (`palette.slate.300`) | Compact clip chip border. |
| `--color-border-tooltip` | `color.border.tooltip` | `#334155` (`palette.slate.600`) | `#334155` (`palette.slate.600`) | Timeline tooltip border. |
| `--color-border-tick` | `color.border.tick` | `#334155` (`palette.slate.600`) | `#94a3b8` (`palette.slate.450`) | Timeline axis tick mark. |
| `--color-text-primary` | `color.text.primary` | `#e8ecf5` (`palette.slate.150`) | `#1e293b` (`palette.slate.825`) | Default UI body and control text. |
| `--color-text-strong` | `color.text.strong` | `#f8fafc` (`palette.slate.50`) | `#0f172a` (`palette.slate.910`) | High-emphasis titles, clocks, and active values. |
| `--color-text-emphasis` | `color.text.emphasis` | `#ffffff` (`palette.neutral.white`) | `#0f172a` (`palette.slate.910`) | Maximum-contrast text for active tabs, nav links, and active transcript segments. |
| `--color-text-prose` | `color.text.prose` | `#e2e8f0` (`palette.slate.200`) | `#1e293b` (`palette.slate.825`) | Long-form transcript and search hit reading text. |
| `--color-text-soft` | `color.text.soft` | `#cbd5e1` (`palette.slate.300`) | `#334155` (`palette.slate.600`) | Secondary body copy such as show pills, checkboxes, and timestamps. |
| `--color-text-muted` | `color.text.muted` | `#8c96ad` (`palette.slate.400`) | `#475569` (`palette.slate.550`) | Labels, section headings, table headers, and metadata. |
| `--color-text-muted-dim` | `color.text.mutedDim` | `#64748b` (`palette.slate.500`) | `#64748b` (`palette.slate.500`) | Lowest-emphasis decorative text such as pause tags and break dividers. |
| `--color-text-on-accent` | `color.text.onAccent` | `#0b0e14` (`palette.slate.975`) | `#ffffff` (`palette.neutral.white`) | Text rendered on top of solid primary accent buttons. |
| `--color-text-tooltip` | `color.text.tooltip` | `#f1f5f9` (`palette.slate.100`) | `#f8fafc` (`palette.slate.50`) | Timeline hover tooltip text. |
| `--color-text-mark` | `color.text.mark` | `#fde68a` (`palette.amber.200`) | `#78350f` (`palette.amber.900`) | Highlighted search match text inside <mark>. |
| `--color-accent-default` | `color.accent.default` | `#60a5fa` (`palette.blue.400`) | `#2563eb` (`palette.blue.600`) | Primary brand accent, links, focus rings, and primary buttons. |
| `--color-accent-soft` | `color.accent.soft` | `#93c5fd` (`palette.blue.300`) | `#1d4ed8` (`palette.blue.700`) | Soft accent text and primary button hover fill. |
| `--color-accent-dim` | `color.accent.dim` | `rgb(96 165 250 / 0.22)` | `rgb(37 99 235 / 0.2)` | Medium translucent accent tint for active rings and highlights. |
| `--color-accent-tint-subtle` | `color.accent.tintSubtle` | `rgb(96 165 250 / 0.08)` | `rgb(37 99 235 / 0.06)` | Subtle hover tint for clickable table rows and dock links. |
| `--color-accent-tint` | `color.accent.tint` | `rgb(96 165 250 / 0.18)` | `rgb(37 99 235 / 0.12)` | Active selection fill for tabs, station pills, speed controls, and badges. |
| `--color-accent-tint-strong` | `color.accent.tintStrong` | `rgb(96 165 250 / 0.3)` | `rgb(37 99 235 / 0.2)` | Active spoken transcript segment highlight. |
| `--color-status-success` | `color.status.success` | `#22c55e` (`palette.green.500`) | `#16a34a` (`palette.green.600`) | Success/recording indicator, progress fill, and positive KPI values. |
| `--color-status-success-soft` | `color.status.successSoft` | `#4ade80` (`palette.green.400`) | `#15803d` (`palette.green.700`) | Success feedback copy (.ok). |
| `--color-status-success-bg` | `color.status.successBg` | `rgb(34 197 94 / 0.16)` | `rgb(22 163 74 / 0.13)` | Success badge surface. |
| `--color-status-warning` | `color.status.warning` | `#f59e0b` (`palette.amber.500`) | `#d97706` (`palette.amber.600`) | Warning, preview, trim selection, and reconnecting indicator. |
| `--color-status-warning-soft` | `color.status.warningSoft` | `#fbbf24` (`palette.amber.400`) | `#b45309` (`palette.amber.700`) | Amber button text, trim drawer labels, and clip chips. |
| `--color-status-warning-bg-subtle` | `color.status.warningBgSubtle` | `rgb(245 158 11 / 0.09)` | `rgb(217 119 6 / 0.08)` | Active job card and trim drawer surface. |
| `--color-status-warning-bg` | `color.status.warningBg` | `rgb(245 158 11 / 0.18)` | `rgb(217 119 6 / 0.14)` | Amber badge, active toggle button, and trimmed transcript segment fill. |
| `--color-status-warning-bg-strong` | `color.status.warningBgStrong` | `rgb(245 158 11 / 0.24)` | `rgb(217 119 6 / 0.22)` | Timeline trim selection fill and chip hover fill. |
| `--color-status-warning-border` | `color.status.warningBorder` | `rgb(245 158 11 / 0.45)` | `rgb(217 119 6 / 0.45)` | Active job card, trim drawer, and trimmed segment underline border. |
| `--color-status-danger` | `color.status.danger` | `#ef4444` (`palette.red.500`) | `#dc2626` (`palette.red.600`) | Error text, failed KPI values, and error badges. |
| `--color-status-danger-soft` | `color.status.dangerSoft` | `#fca5a5` (`palette.red.300`) | `#b91c1c` (`palette.red.700`) | Danger button text. |
| `--color-status-danger-bg` | `color.status.dangerBg` | `rgb(239 68 68 / 0.16)` | `rgb(220 38 38 / 0.11)` | Danger button and error badge fill. |
| `--color-status-danger-bg-hover` | `color.status.dangerBgHover` | `rgb(239 68 68 / 0.24)` | `rgb(220 38 38 / 0.18)` | Danger button hover fill. |
| `--color-status-danger-border` | `color.status.dangerBorder` | `rgb(239 68 68 / 0.45)` | `rgb(220 38 38 / 0.4)` | Danger button border. |
| `--color-status-muted-bg` | `color.status.mutedBg` | `rgb(140 150 173 / 0.16)` | `rgb(100 116 139 / 0.13)` | Neutral/muted badge background. |
| `--color-status-idle-dot` | `color.status.idleDot` | `#475569` (`palette.slate.550`) | `#94a3b8` (`palette.slate.450`) | Inactive/idle status dot. |
| `--color-status-mark-bg` | `color.status.markBg` | `rgb(245 158 11 / 0.3)` | `rgb(245 158 11 / 0.34)` | Search match highlight background inside <mark>. |
| `--color-transcript-band-a` | `color.transcript.bandA` | `#60a5fa` (`palette.blue.400`) | `#2563eb` (`palette.blue.600`) | Speaker band A dot and dialogue dash color. |
| `--color-transcript-band-a-bg` | `color.transcript.bandABg` | `rgb(96 165 250 / 0.04)` | `rgb(37 99 235 / 0.04)` | Speaker band A resting turn surface. |
| `--color-transcript-band-a-bg-active` | `color.transcript.bandABgActive` | `rgb(96 165 250 / 0.1)` | `rgb(37 99 235 / 0.1)` | Speaker band A active turn surface. |
| `--color-transcript-band-a-border` | `color.transcript.bandABorder` | `rgb(96 165 250 / 0.58)` | `rgb(37 99 235 / 0.6)` | Speaker band A turn-change left accent bar. |
| `--color-transcript-band-a-border-cont` | `color.transcript.bandABorderCont` | `rgb(96 165 250 / 0.26)` | `rgb(37 99 235 / 0.25)` | Speaker band A continuation left accent bar. |
| `--color-transcript-band-a-swatch` | `color.transcript.bandASwatch` | `rgb(96 165 250 / 0.75)` | `rgb(37 99 235 / 0.78)` | Speaker band A legend swatch. |
| `--color-transcript-band-b` | `color.transcript.bandB` | `#34d399` (`palette.emerald.400`) | `#059669` (`palette.emerald.600`) | Speaker band B dot and dialogue dash color. |
| `--color-transcript-band-b-soft` | `color.transcript.bandBSoft` | `#6ee7b7` (`palette.emerald.300`) | `#047857` (`palette.emerald.700`) | Speaker band B active timestamp text. |
| `--color-transcript-band-b-bg` | `color.transcript.bandBBg` | `rgb(52 211 153 / 0.04)` | `rgb(5 150 105 / 0.05)` | Speaker band B resting turn surface. |
| `--color-transcript-band-b-bg-active` | `color.transcript.bandBBgActive` | `rgb(52 211 153 / 0.1)` | `rgb(5 150 105 / 0.11)` | Speaker band B active turn surface. |
| `--color-transcript-band-b-border` | `color.transcript.bandBBorder` | `rgb(52 211 153 / 0.58)` | `rgb(5 150 105 / 0.6)` | Speaker band B turn-change left accent bar. |
| `--color-transcript-band-b-border-cont` | `color.transcript.bandBBorderCont` | `rgb(52 211 153 / 0.26)` | `rgb(5 150 105 / 0.25)` | Speaker band B continuation left accent bar. |
| `--color-transcript-band-b-seg-active` | `color.transcript.bandBSegActive` | `rgb(52 211 153 / 0.26)` | `rgb(5 150 105 / 0.2)` | Speaker band B active spoken segment highlight. |
| `--color-transcript-band-b-seg-ring` | `color.transcript.bandBSegRing` | `rgb(52 211 153 / 0.22)` | `rgb(5 150 105 / 0.18)` | Speaker band B active spoken segment outer ring. |
| `--color-transcript-band-b-swatch` | `color.transcript.bandBSwatch` | `rgb(52 211 153 / 0.75)` | `rgb(5 150 105 / 0.78)` | Speaker band B legend swatch. |
| `--color-transcript-show-divider` | `color.transcript.showDivider` | `rgb(96 165 250 / 0.24)` | `rgb(37 99 235 / 0.24)` | Horizontal rule beside transcript show headers. |
| `--color-transcript-break-divider` | `color.transcript.breakDivider` | `rgb(71 85 105 / 0.38)` | `rgb(148 163 184 / 0.45)` | Horizontal rule beside transcript gap dividers. |
| `--color-timeline-playhead` | `color.timeline.playhead` | `#f8fafc` (`palette.slate.50`) | `#0f172a` (`palette.slate.910`) | Timeline vertical playhead bar and knob. |
| `--color-timeline-hover-line` | `color.timeline.hoverLine` | `rgb(255 255 255 / 0.35)` | `rgb(15 23 42 / 0.35)` | Timeline pointer hover vertical hairline. |
| `--color-timeline-trim-grip` | `color.timeline.trimGrip` | `#1c1917` (`palette.stone.900`) | `#ffffff` (`palette.neutral.white`) | Grip bar inside amber timeline trim handles. |
| `--color-timeline-show-1` | `color.timeline.show1` | `#3b82f6` (`palette.blue.500`) | `#2563eb` (`palette.blue.600`) | Categorical timeline segment color 1. |
| `--color-timeline-show-2` | `color.timeline.show2` | `#06b6d4` (`palette.cyan.500`) | `#0891b2` (`palette.cyan.600`) | Categorical timeline segment color 2. |
| `--color-timeline-show-3` | `color.timeline.show3` | `#8b5cf6` (`palette.violet.500`) | `#7c3aed` (`palette.violet.600`) | Categorical timeline segment color 3. |
| `--color-timeline-show-4` | `color.timeline.show4` | `#10b981` (`palette.emerald.500`) | `#059669` (`palette.emerald.600`) | Categorical timeline segment color 4. |
| `--color-timeline-show-5` | `color.timeline.show5` | `#ec4899` (`palette.pink.500`) | `#db2777` (`palette.pink.600`) | Categorical timeline segment color 5. |
| `--color-timeline-show-6` | `color.timeline.show6` | `#6366f1` (`palette.indigo.500`) | `#4f46e5` (`palette.indigo.600`) | Categorical timeline segment color 6. |

## Elevation & Glow Shadows (Light & Dark)

| CSS Variable | DTCG Token | Dark | Light | Description |
| --- | --- | --- | --- | --- |
| `--shadow-dock` | `shadow.dock` | `0 -10px 30px 0 rgb(0 0 0 / 0.45)` | `0 -8px 24px 0 rgb(15 23 42 / 0.1)` | Upward elevation shadow for the fixed bottom player dock. |
| `--shadow-trim-handle` | `shadow.trimHandle` | `0 2px 8px 0 rgb(0 0 0 / 0.45)` | `0 2px 6px 0 rgb(15 23 42 / 0.2)` | Shadow beneath draggable timeline trim handles. |
| `--shadow-playhead` | `shadow.playhead` | `0 0 8px 0 rgb(248 250 252 / 0.8)` | `0 0 6px 0 rgb(15 23 42 / 0.35)` | Halo glow around the timeline playhead. |
| `--shadow-dot-success` | `shadow.dotSuccess` | `0 0 8px 0 rgb(34 197 94 / 0.75)` | `0 0 6px 0 rgb(22 163 74 / 0.45)` | Glow around active recording and playing status dots. |
| `--shadow-dot-warning` | `shadow.dotWarning` | `0 0 8px 0 rgb(245 158 11 / 0.75)` | `0 0 6px 0 rgb(217 119 6 / 0.45)` | Glow around clip preview status dot. |
| `--shadow-dot-danger` | `shadow.dotDanger` | `0 0 8px 0 rgb(239 68 68 / 0.8)` | `0 0 6px 0 rgb(220 38 38 / 0.5)` | Glow around active live radio status dot. |

## Typography

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--font-family-sans` | `font.family.sans` | `fontFamily` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif` | Primary UI and transcript reading sans-serif stack. |
| `--font-family-mono` | `font.family.mono` | `fontFamily` | `ui-monospace, SFMono-Regular, Menlo, monospace` | Monospace stack for glossary editing and code-like values. |
| `--font-size-2xs` | `font.size.2xs` | `dimension` | `0.68rem` | Micro labels such as compact timeline ticks and pause tags. |
| `--font-size-xs` | `font.size.xs` | `dimension` | `0.74rem` | Badges, table headers, uppercase field labels, and speed pills. |
| `--font-size-sm` | `font.size.sm` | `dimension` | `0.8rem` | Secondary metadata, small buttons, tab pills, and timestamps. |
| `--font-size-md` | `font.size.md` | `dimension` | `0.88rem` | Default control, button, input, table cell, and section heading size. |
| `--font-size-base` | `font.size.base` | `dimension` | `0.96rem` | Body copy, transcript prose, search hit text, and card titles. |
| `--font-size-lg` | `font.size.lg` | `dimension` | `1.1rem` | Brand wordmark and prominent trim readouts. |
| `--font-size-xl` | `font.size.xl` | `dimension` | `1.2rem` | Now-playing wall-clock display in the player dock. |
| `--font-size-2xl` | `font.size.2xl` | `dimension` | `1.42rem` | Primary KPI stat numbers in status and jobs cards. |
| `--font-weight-regular` | `font.weight.regular` | `fontWeight` | `400` | Default body and input text weight. |
| `--font-weight-medium` | `font.weight.medium` | `fontWeight` | `500` | Buttons, station pills, and subtle labels. |
| `--font-weight-semibold` | `font.weight.semibold` | `fontWeight` | `600` | Navigation links, highlighted marks, field labels, and show names. |
| `--font-weight-bold` | `font.weight.bold` | `fontWeight` | `700` | KPI values, badges, primary actions, and active titles. |
| `--font-weight-extrabold` | `font.weight.extrabold` | `fontWeight` | `800` | Application brand wordmark. |
| `--font-line-height-tight` | `font.lineHeight.tight` | `number` | `1.15` | Compact readouts and wall-clock displays. |
| `--font-line-height-snug` | `font.lineHeight.snug` | `number` | `1.25` | Buttons, chips, and compact controls. |
| `--font-line-height-normal` | `font.lineHeight.normal` | `number` | `1.45` | Default UI body copy and tables. |
| `--font-line-height-relaxed` | `font.lineHeight.relaxed` | `number` | `1.55` | Search result snippets. |
| `--font-line-height-prose` | `font.lineHeight.prose` | `number` | `1.72` | Long-form transcript paragraphs. |
| `--font-letter-spacing-tight` | `font.letterSpacing.tight` | `dimension` | `-0.015rem` | Tight tracking for large tabular clocks. |
| `--font-letter-spacing-normal` | `font.letterSpacing.normal` | `dimension` | `0` | Default text tracking. |
| `--font-letter-spacing-subtle` | `font.letterSpacing.subtle` | `dimension` | `0.01rem` | Subtle tracking for brand and prose legibility. |
| `--font-letter-spacing-wide` | `font.letterSpacing.wide` | `dimension` | `0.04rem` | Uppercase badges and table headers. |
| `--font-letter-spacing-wider` | `font.letterSpacing.wider` | `dimension` | `0.06rem` | Uppercase section headings and show dividers. |

## Spacing

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--space-0` | `space.0` | `dimension` | `0` |  |
| `--space-1` | `space.1` | `dimension` | `0.25rem` | 4px tight gap. |
| `--space-2` | `space.2` | `dimension` | `0.5rem` | 8px compact spacing. |
| `--space-3` | `space.3` | `dimension` | `0.75rem` | 12px standard group gap. |
| `--space-4` | `space.4` | `dimension` | `1rem` | 16px stack gap and section spacing. |
| `--space-5` | `space.5` | `dimension` | `1.25rem` | 20px card horizontal padding and container gutter. |
| `--space-6` | `space.6` | `dimension` | `1.5rem` | 24px generous section padding. |
| `--space-8` | `space.8` | `dimension` | `2rem` | 32px empty state vertical padding. |
| `--space-0-5` | `space.0-5` | `dimension` | `0.125rem` | 2px micro gap. |
| `--space-1-5` | `space.1-5` | `dimension` | `0.375rem` | 6px control gap. |
| `--space-2-5` | `space.2-5` | `dimension` | `0.625rem` | 10px table cell and toolbar spacing. |
| `--space-3-5` | `space.3-5` | `dimension` | `0.875rem` | 14px card inner padding. |

## Border Radius

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--radius-2xs` | `radius.2xs` | `dimension` | `2px` | Tiny indicators and compact timeline segments. |
| `--radius-xs` | `radius.xs` | `dimension` | `4px` | Inline highlights, focus rings, and transcript segments. |
| `--radius-sm` | `radius.sm` | `dimension` | `6px` | Chips, tooltips, speed buttons, and trim handles. |
| `--radius-md` | `radius.md` | `dimension` | `8px` | Buttons, inputs, selects, tabs, and show pills. |
| `--radius-lg` | `radius.lg` | `dimension` | `10px` | Inner cards, timeline track, and trim drawer. |
| `--radius-xl` | `radius.xl` | `dimension` | `12px` | Top-level surface cards. |
| `--radius-full` | `radius.full` | `dimension` | `999px` | Pills, badges, progress bars, and status dots. |

## Motion

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--duration-fast` | `duration.fast` | `duration` | `100ms` | Immediate hover and tooltip opacity transitions. |
| `--duration-normal` | `duration.normal` | `duration` | `140ms` | Standard control background, border, and turn transitions. |
| `--duration-slow` | `duration.slow` | `duration` | `300ms` | Progress bar width transitions. |

## Z-Index Layers

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--z-hover` | `z.hover` | `number` | `9` | Timeline hover cursor line. |
| `--z-playhead` | `z.playhead` | `number` | `12` | Timeline playhead indicator. |
| `--z-trim` | `z.trim` | `number` | `14` | Timeline trim selection box. |
| `--z-trim-handle` | `z.trimHandle` | `number` | `16` | Timeline draggable trim handles. |
| `--z-sticky` | `z.sticky` | `number` | `20` | Sticky toolbars and timeline tooltips. |
| `--z-tooltip-compact` | `z.tooltipCompact` | `number` | `30` | Compact dock timeline floating tooltip. |
| `--z-header` | `z.header` | `number` | `90` | Sticky application header. |
| `--z-dock` | `z.dock` | `number` | `100` | Fixed bottom player dock. |

## Layout

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--layout-content-max` | `layout.contentMax` | `dimension` | `1140px` | Maximum width of main page content container. |
| `--layout-dock-max` | `layout.dockMax` | `dimension` | `1180px` | Maximum width of fixed bottom player dock inner bar. |
| `--layout-prose-max` | `layout.proseMax` | `dimension` | `46rem` | Optimal reading line length (~74 characters) for transcript paragraphs. |
| `--layout-sidebar-width` | `layout.sidebarWidth` | `dimension` | `220px` | Expanded width of the wide-viewport left navigation sidebar. |
| `--layout-sidebar-collapsed-width` | `layout.sidebarCollapsedWidth` | `dimension` | `64px` | Collapsed icon-only width of the wide-viewport left navigation sidebar. |

## Primitive Color Palette (Internal)

Primitives live in [`web/tokens/primitives.tokens.json`](../web/tokens/primitives.tokens.json) and are referenced by semantic theme tokens via DTCG `{alias}` pointers. They are intentionally **not** emitted as CSS custom properties so components cannot bypass light/dark theming.

| DTCG Token | sRGB Hex |
| --- | --- |
| `palette.neutral.black` | `#000000` |
| `palette.neutral.white` | `#ffffff` |
| `palette.slate.25` | `#f6f8fc` |
| `palette.slate.50` | `#f8fafc` |
| `palette.slate.75` | `#eef2f9` |
| `palette.slate.100` | `#f1f5f9` |
| `palette.slate.150` | `#e8ecf5` |
| `palette.slate.200` | `#e2e8f0` |
| `palette.slate.300` | `#cbd5e1` |
| `palette.slate.400` | `#8c96ad` |
| `palette.slate.450` | `#94a3b8` |
| `palette.slate.500` | `#64748b` |
| `palette.slate.550` | `#475569` |
| `palette.slate.575` | `#3b4c6e` |
| `palette.slate.600` | `#334155` |
| `palette.slate.650` | `#2e3b52` |
| `palette.slate.675` | `#2a354b` |
| `palette.slate.700` | `#262f42` |
| `palette.slate.750` | `#232d40` |
| `palette.slate.775` | `#1f2737` |
| `palette.slate.800` | `#1b2230` |
| `palette.slate.825` | `#1e293b` |
| `palette.slate.850` | `#141923` |
| `palette.slate.875` | `#101520` |
| `palette.slate.900` | `#0f141e` |
| `palette.slate.910` | `#0f172a` |
| `palette.slate.925` | `#0e131d` |
| `palette.slate.950` | `#0c0f16` |
| `palette.slate.975` | `#0b0e14` |
| `palette.stone.900` | `#1c1917` |
| `palette.blue.300` | `#93c5fd` |
| `palette.blue.400` | `#60a5fa` |
| `palette.blue.500` | `#3b82f6` |
| `palette.blue.600` | `#2563eb` |
| `palette.blue.700` | `#1d4ed8` |
| `palette.green.400` | `#4ade80` |
| `palette.green.500` | `#22c55e` |
| `palette.green.600` | `#16a34a` |
| `palette.green.700` | `#15803d` |
| `palette.emerald.300` | `#6ee7b7` |
| `palette.emerald.400` | `#34d399` |
| `palette.emerald.500` | `#10b981` |
| `palette.emerald.600` | `#059669` |
| `palette.emerald.700` | `#047857` |
| `palette.amber.200` | `#fde68a` |
| `palette.amber.400` | `#fbbf24` |
| `palette.amber.500` | `#f59e0b` |
| `palette.amber.600` | `#d97706` |
| `palette.amber.700` | `#b45309` |
| `palette.amber.900` | `#78350f` |
| `palette.red.300` | `#fca5a5` |
| `palette.red.500` | `#ef4444` |
| `palette.red.600` | `#dc2626` |
| `palette.red.700` | `#b91c1c` |
| `palette.cyan.500` | `#06b6d4` |
| `palette.cyan.600` | `#0891b2` |
| `palette.violet.500` | `#8b5cf6` |
| `palette.violet.600` | `#7c3aed` |
| `palette.pink.500` | `#ec4899` |
| `palette.pink.600` | `#db2777` |
| `palette.indigo.500` | `#6366f1` |
| `palette.indigo.600` | `#4f46e5` |
