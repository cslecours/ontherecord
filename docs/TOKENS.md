# Design Token Reference

> Auto-generated from [`web/tokens/ontherecord.resolver.json`](../web/tokens/ontherecord.resolver.json) (W3C DTCG 2025.10).
> Do not edit manually — run `npm run tokens:build` in `web/` after modifying `web/tokens/`.

See [`docs/DESIGN_SYSTEM.md`](./DESIGN_SYSTEM.md) for usage guidelines, theme behavior, and component patterns.

## Themes

| Theme | `data-theme` | `color-scheme` | Description |
| --- | --- | --- | --- |
| **Dark** | `dark` | `dark` | Classic studio slate dark |
| **Light** | `light` | `light` | Crisp daylight studio slate |
| **On Air** | `on-air` | `dark` | Late-night FM booth & warm VU glow |
| **Synthwave** | `synthwave` | `dark` | 80s neon cassette & midnight violet |
| **Phosphor** | `phosphor` | `dark` | Retro CRT oscilloscope & P31 green |
| **Newsprint** | `newsprint` | `light` | Archival broadsheet & press-ink warmth |
| **Matcha** | `matcha` | `light` | Warm oat ceramic & whisked botanical green |
| **Bubblegum** | `bubblegum` | `light` | Playful pop-candy pink & plum ink |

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
| `--color-bg-header-glass` | `color.bg.headerGlass` | `rgb(20 25 35 / 0.62)` | `rgb(255 255 255 / 0.66)` | Translucent sticky header and transcript toolbar background. |
| `--color-bg-dock-glass` | `color.bg.dockGlass` | `rgb(15 20 30 / 0.68)` | `rgb(255 255 255 / 0.72)` | Translucent fixed bottom player dock background. |
| `--color-bg-tooltip` | `color.bg.tooltip` | `#0b0e14` (`palette.slate.975`) | `#0f172a` (`palette.slate.910`) | Floating timeline hover tooltip background. |
| `--color-border-default` | `color.border.default` | `#262f42` (`palette.slate.700`) | `#cbd5e1` (`palette.slate.300`) | Default structural border for cards, tables, and inputs. |
| `--color-border-subtle` | `color.border.subtle` | `rgb(38 47 66 / 0.65)` | `rgb(203 213 225 / 0.7)` | Low-emphasis internal dividers (show bar, transcript legend). |
| `--color-border-button` | `color.border.button` | `#2a354b` (`palette.slate.675`) | `#cbd5e1` (`palette.slate.300`) | Default button border. |
| `--color-border-hover` | `color.border.hover` | `#3b4c6e` (`palette.slate.575`) | `#94a3b8` (`palette.slate.450`) | Interactive border hover state. |
| `--color-border-chip` | `color.border.chip` | `#2e3b52` (`palette.slate.650`) | `#cbd5e1` (`palette.slate.300`) | Compact clip chip border. |
| `--color-border-tooltip` | `color.border.tooltip` | `#334155` (`palette.slate.600`) | `#334155` (`palette.slate.600`) | Timeline tooltip border. |
| `--color-border-tick` | `color.border.tick` | `#334155` (`palette.slate.600`) | `#94a3b8` (`palette.slate.450`) | Timeline axis tick mark. |
| `--color-border-control` | `color.border.control` | `rgb(148 168 201 / 0.68)` | `rgb(82 99 125 / 0.78)` | WCAG 2.2 AA (>=3:1) translucent boundary border for interactive controls and form inputs. |
| `--color-text-primary` | `color.text.primary` | `#e8ecf5` (`palette.slate.150`) | `#1e293b` (`palette.slate.825`) | Default UI body and control text. |
| `--color-text-strong` | `color.text.strong` | `#f8fafc` (`palette.slate.50`) | `#0f172a` (`palette.slate.910`) | High-emphasis titles, clocks, and active values. |
| `--color-text-emphasis` | `color.text.emphasis` | `#ffffff` (`palette.neutral.white`) | `#0f172a` (`palette.slate.910`) | Maximum-contrast text for active tabs, nav links, and active transcript segments. |
| `--color-text-prose` | `color.text.prose` | `#e2e8f0` (`palette.slate.200`) | `#1e293b` (`palette.slate.825`) | Long-form transcript and search hit reading text. |
| `--color-text-soft` | `color.text.soft` | `#cbd5e1` (`palette.slate.300`) | `#334155` (`palette.slate.600`) | Secondary body copy such as show pills, checkboxes, and timestamps. |
| `--color-text-muted` | `color.text.muted` | `#8c96ad` (`palette.slate.400`) | `#475569` (`palette.slate.550`) | Labels, section headings, table headers, and metadata. |
| `--color-text-muted-dim` | `color.text.mutedDim` | `#74849c` (`palette.slate.475`) | `#64748b` (`palette.slate.500`) | Lowest-emphasis decorative text such as pause tags and break dividers. |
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
| `--color-status-success-soft` | `color.status.successSoft` | `#4ade80` (`palette.green.400`) | `#166534` (`palette.green.800`) | Success feedback copy (.ok). |
| `--color-status-success-bg` | `color.status.successBg` | `rgb(34 197 94 / 0.16)` | `rgb(22 163 74 / 0.13)` | Success badge surface. |
| `--color-status-warning` | `color.status.warning` | `#f59e0b` (`palette.amber.500`) | `#d97706` (`palette.amber.600`) | Warning, preview, trim selection, and reconnecting indicator. |
| `--color-status-warning-soft` | `color.status.warningSoft` | `#fbbf24` (`palette.amber.400`) | `#92400e` (`palette.amber.800`) | Amber button text, trim drawer labels, and clip chips. |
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
| `--color-glass-surface` | `color.glass.surface` | `rgb(20 25 35 / 0.58)` | `rgb(255 255 255 / 0.66)` | Translucent liquid glass fill for primary cards and panels. |
| `--color-glass-surface-raised` | `color.glass.surfaceRaised` | `rgb(27 34 48 / 0.56)` | `rgb(255 255 255 / 0.76)` | Translucent raised glass fill for interactive buttons, pills, and controls. |
| `--color-glass-surface-hover` | `color.glass.surfaceHover` | `rgb(35 45 64 / 0.72)` | `rgb(255 255 255 / 0.9)` | Luminous frosted glass hover fill for interactive controls. |
| `--color-glass-surface-inner` | `color.glass.surfaceInner` | `rgb(15 20 30 / 0.48)` | `rgb(246 248 252 / 0.54)` | Recessed translucent glass fill for nested cards, inputs, and wells. |
| `--color-glass-floating` | `color.glass.floating` | `rgb(20 25 35 / 0.72)` | `rgb(255 255 255 / 0.8)` | High-clarity frosted glass fill for floating chrome, dialogs, and popovers. |
| `--color-glass-specular` | `color.glass.specular` | `rgb(235 245 255 / 0.22)` | `rgb(255 255 255 / 0.92)` | Crisp top-edge specular light reflection tint for liquid glass rims. |
| `--color-glass-specular-soft` | `color.glass.specularSoft` | `rgb(235 245 255 / 0.07)` | `rgb(255 255 255 / 0.52)` | Soft liquid glass surface sheen gradient highlight. |
| `--color-glass-rim` | `color.glass.rim` | `rgb(199 219 255 / 0.15)` | `rgb(107 128 163 / 0.2)` | Luminous refractive glass border for cards and controls. |
| `--color-glass-rim-strong` | `color.glass.rimStrong` | `rgb(209 230 255 / 0.25)` | `rgb(92 115 158 / 0.3)` | Stronger refractive glass rim for floating chrome, dialogs, and hovered surfaces. |

## Fun Themes — Semantic Colors

| CSS Variable | On Air | Synthwave | Phosphor | Newsprint | Matcha | Bubblegum |
| --- | --- | --- | --- | --- | --- | --- |
| `--color-bg-canvas` | `#120e0d` | `#0d0818` | `#050c07` | `#f3ede2` | `#f4f3ea` | `#fdf2f8` |
| `--color-bg-surface` | `#1b1513` | `#160f29` | `#0b160e` | `#fcf9f2` | `#fdfcf7` | `#ffffff` |
| `--color-bg-surface-raised` | `#251d1a` | `#20163b` | `#112216` | `#ebe3d5` | `#e8eadb` | `#fce7f3` |
| `--color-bg-surface-hover` | `#312622` | `#2c1f50` | `#18301f` | `#dfd5c3` | `#dce0cc` | `#fbcfe8` |
| `--color-bg-surface-deep` | `#140f0e` | `#100a1f` | `#07100a` | `#eee7da` | `#edf0e4` | `#faf0f6` |
| `--color-bg-surface-inner` | `#171210` | `#130c24` | `#09130c` | `#f6f1e7` | `#f6f7ef` | `#fef7fb` |
| `--color-bg-surface-pill` | `#1e1715` | `#1a1230` | `#0e1c12` | `#ece5d8` | `#ebeee1` | `#fbe9f4` |
| `--color-bg-bar-track` | `#2c221e` | `#281c47` | `#162b1c` | `#dfd5c3` | `#dce0cc` | `#f5d0e6` |
| `--color-bg-header-glass` | `rgb(27 21 19 / 0.62)` | `rgb(22 15 41 / 0.62)` | `rgb(11 22 14 / 0.62)` | `rgb(252 249 242 / 0.66)` | `rgb(253 252 247 / 0.66)` | `rgb(255 255 255 / 0.66)` |
| `--color-bg-dock-glass` | `rgb(23 18 16 / 0.68)` | `rgb(19 12 36 / 0.68)` | `rgb(9 19 12 / 0.68)` | `rgb(252 249 242 / 0.72)` | `rgb(253 252 247 / 0.72)` | `rgb(255 255 255 / 0.72)` |
| `--color-bg-tooltip` | `#0d0a09` | `#090512` | `#030804` | `#1f1b16` | `#18261c` | `#2e1036` |
| `--color-border-default` | `#382b26` | `#35255e` | `#1c3b25` | `#cfc4b0` | `#c5ccb9` | `#ebb8d6` |
| `--color-border-subtle` | `rgb(56 43 38 / 0.65)` | `rgb(53 37 94 / 0.65)` | `rgb(28 59 37 / 0.65)` | `rgb(207 196 176 / 0.7)` | `rgb(197 204 185 / 0.7)` | `rgb(235 184 214 / 0.7)` |
| `--color-border-button` | `#41322c` | `#402d70` | `#23472d` | `#c7baa4` | `#bdc5b0` | `#e6a8cc` |
| `--color-border-hover` | `#5e483f` | `#6647ad` | `#367047` | `#9c8d74` | `#8c997c` | `#c773a6` |
| `--color-border-chip` | `#473630` | `#48337d` | `#285234` | `#c7baa4` | `#bdc5b0` | `#e6a8cc` |
| `--color-border-tooltip` | `#523e36` | `#583e99` | `#2f613e` | `#4a4137` | `#384f3f` | `#5c2869` |
| `--color-border-tick` | `#523e36` | `#583e99` | `#2f613e` | `#9c8d74` | `#8c997c` | `#c773a6` |
| `--color-border-control` | `rgb(174 150 138 / 0.68)` | `rgb(168 145 219 / 0.68)` | `rgb(102 176 122 / 0.7)` | `rgb(100 89 74 / 0.78)` | `rgb(82 104 88 / 0.78)` | `rgb(128 69 115 / 0.75)` |
| `--color-text-primary` | `#f5ede8` | `#f2ebff` | `#d8f7e0` | `#26211b` | `#1f2e24` | `#2e1036` |
| `--color-text-strong` | `#fff9f5` | `#fbf8ff` | `#edfff2` | `#14110e` | `#111c15` | `#1d0824` |
| `--color-text-emphasis` | `#ffffff` | `#ffffff` | `#ffffff` | `#14110e` | `#111c15` | `#1d0824` |
| `--color-text-prose` | `#efe5de` | `#e9dfff` | `#ccefd5` | `#26211b` | `#1f2e24` | `#2e1036` |
| `--color-text-soft` | `#d6c6bc` | `#cbbce8` | `#a3d6b1` | `#473f35` | `#3b4f41` | `#542961` |
| `--color-text-muted` | `#ad998e` | `#a38fd1` | `#6fab80` | `#63594b` | `#516657` | `#6e3e7d` |
| `--color-text-muted-dim` | `#927f74` | `#8d78bf` | `#588f67` | `#756a5b` | `#5c7062` | `#845594` |
| `--color-text-on-accent` | `#120e0d` | `#0d0818` | `#050c07` | `#ffffff` | `#ffffff` | `#ffffff` |
| `--color-text-tooltip` | `#fff9f5` | `#fbf8ff` | `#edfff2` | `#fcf9f2` | `#fdfcf7` | `#fdf2f8` |
| `--color-text-mark` | `#fef08a` | `#fef08a` | `#fef08a` | `#5c2808` | `#5c2808` | `#78350f` |
| `--color-accent-default` | `#ff6b4a` | `#ff5cd6` | `#39e577` | `#b83b14` | `#2d7447` | `#c41e6e` |
| `--color-accent-soft` | `#ff967d` | `#ff8ee3` | `#75f2a2` | `#962e0d` | `#215936` | `#9f1457` |
| `--color-accent-dim` | `rgb(255 107 74 / 0.22)` | `rgb(255 92 214 / 0.22)` | `rgb(57 229 119 / 0.22)` | `rgb(184 59 20 / 0.2)` | `rgb(45 116 71 / 0.2)` | `rgb(196 30 110 / 0.2)` |
| `--color-accent-tint-subtle` | `rgb(255 107 74 / 0.08)` | `rgb(255 92 214 / 0.08)` | `rgb(57 229 119 / 0.08)` | `rgb(184 59 20 / 0.06)` | `rgb(45 116 71 / 0.06)` | `rgb(196 30 110 / 0.06)` |
| `--color-accent-tint` | `rgb(255 107 74 / 0.18)` | `rgb(255 92 214 / 0.18)` | `rgb(57 229 119 / 0.18)` | `rgb(184 59 20 / 0.12)` | `rgb(45 116 71 / 0.12)` | `rgb(196 30 110 / 0.12)` |
| `--color-accent-tint-strong` | `rgb(255 107 74 / 0.3)` | `rgb(255 92 214 / 0.3)` | `rgb(57 229 119 / 0.3)` | `rgb(184 59 20 / 0.2)` | `rgb(45 116 71 / 0.2)` | `rgb(196 30 110 / 0.2)` |
| `--color-status-success` | `#34d399` | `#2ee89a` | `#4ade80` | `#1f7a4c` | `#237a45` | `#0d8a58` |
| `--color-status-success-soft` | `#6ee7b7` | `#70f5be` | `#86efac` | `#165e3a` | `#1a5e34` | `#086942` |
| `--color-status-success-bg` | `rgb(52 211 153 / 0.16)` | `rgb(46 232 154 / 0.16)` | `rgb(74 222 128 / 0.16)` | `rgb(31 122 76 / 0.13)` | `rgb(35 122 69 / 0.13)` | `rgb(13 138 88 / 0.13)` |
| `--color-status-warning` | `#fbbf24` | `#facc15` | `#f59e0b` | `#b45309` | `#b8620b` | `#c26308` |
| `--color-status-warning-soft` | `#fde047` | `#fde047` | `#fbbf24` | `#92400e` | `#924c08` | `#9a4b06` |
| `--color-status-warning-bg-subtle` | `rgb(251 191 36 / 0.09)` | `rgb(250 204 21 / 0.09)` | `rgb(245 158 11 / 0.09)` | `rgb(180 83 9 / 0.08)` | `rgb(184 98 11 / 0.08)` | `rgb(194 99 8 / 0.08)` |
| `--color-status-warning-bg` | `rgb(251 191 36 / 0.18)` | `rgb(250 204 21 / 0.18)` | `rgb(245 158 11 / 0.18)` | `rgb(180 83 9 / 0.14)` | `rgb(184 98 11 / 0.14)` | `rgb(194 99 8 / 0.14)` |
| `--color-status-warning-bg-strong` | `rgb(251 191 36 / 0.24)` | `rgb(250 204 21 / 0.24)` | `rgb(245 158 11 / 0.24)` | `rgb(180 83 9 / 0.22)` | `rgb(184 98 11 / 0.22)` | `rgb(194 99 8 / 0.22)` |
| `--color-status-warning-border` | `rgb(251 191 36 / 0.45)` | `rgb(250 204 21 / 0.45)` | `rgb(245 158 11 / 0.45)` | `rgb(180 83 9 / 0.45)` | `rgb(184 98 11 / 0.45)` | `rgb(194 99 8 / 0.45)` |
| `--color-status-danger` | `#f43f5e` | `#ff4d6d` | `#f87171` | `#b91c1c` | `#c23636` | `#cc2147` |
| `--color-status-danger-soft` | `#fda4af` | `#ff8fa3` | `#fca5a5` | `#991b1b` | `#9b2626` | `#a31736` |
| `--color-status-danger-bg` | `rgb(244 63 94 / 0.16)` | `rgb(255 77 109 / 0.16)` | `rgb(248 113 113 / 0.16)` | `rgb(185 28 28 / 0.11)` | `rgb(194 54 54 / 0.11)` | `rgb(204 33 71 / 0.11)` |
| `--color-status-danger-bg-hover` | `rgb(244 63 94 / 0.24)` | `rgb(255 77 109 / 0.24)` | `rgb(248 113 113 / 0.24)` | `rgb(185 28 28 / 0.18)` | `rgb(194 54 54 / 0.18)` | `rgb(204 33 71 / 0.18)` |
| `--color-status-danger-border` | `rgb(244 63 94 / 0.45)` | `rgb(255 77 109 / 0.45)` | `rgb(248 113 113 / 0.45)` | `rgb(185 28 28 / 0.4)` | `rgb(194 54 54 / 0.4)` | `rgb(204 33 71 / 0.4)` |
| `--color-status-muted-bg` | `rgb(173 153 142 / 0.16)` | `rgb(163 143 209 / 0.16)` | `rgb(111 171 128 / 0.16)` | `rgb(99 89 75 / 0.13)` | `rgb(81 102 87 / 0.13)` | `rgb(110 62 125 / 0.13)` |
| `--color-status-idle-dot` | `#827066` | `#7a66ab` | `#4b7d59` | `#9c8d74` | `#8c997c` | `#c773a6` |
| `--color-status-mark-bg` | `rgb(245 158 11 / 0.3)` | `rgb(250 204 21 / 0.3)` | `rgb(245 158 11 / 0.3)` | `rgb(245 158 11 / 0.34)` | `rgb(245 158 11 / 0.34)` | `rgb(245 158 11 / 0.34)` |
| `--color-transcript-band-a` | `#ff6b4a` | `#ff5cd6` | `#39e577` | `#b83b14` | `#2d7447` | `#c41e6e` |
| `--color-transcript-band-a-bg` | `rgb(255 107 74 / 0.04)` | `rgb(255 92 214 / 0.04)` | `rgb(57 229 119 / 0.04)` | `rgb(184 59 20 / 0.04)` | `rgb(45 116 71 / 0.04)` | `rgb(196 30 110 / 0.04)` |
| `--color-transcript-band-a-bg-active` | `rgb(255 107 74 / 0.1)` | `rgb(255 92 214 / 0.1)` | `rgb(57 229 119 / 0.1)` | `rgb(184 59 20 / 0.1)` | `rgb(45 116 71 / 0.1)` | `rgb(196 30 110 / 0.1)` |
| `--color-transcript-band-a-border` | `rgb(255 107 74 / 0.58)` | `rgb(255 92 214 / 0.58)` | `rgb(57 229 119 / 0.58)` | `rgb(184 59 20 / 0.6)` | `rgb(45 116 71 / 0.6)` | `rgb(196 30 110 / 0.6)` |
| `--color-transcript-band-a-border-cont` | `rgb(255 107 74 / 0.26)` | `rgb(255 92 214 / 0.26)` | `rgb(57 229 119 / 0.26)` | `rgb(184 59 20 / 0.25)` | `rgb(45 116 71 / 0.25)` | `rgb(196 30 110 / 0.25)` |
| `--color-transcript-band-a-swatch` | `rgb(255 107 74 / 0.75)` | `rgb(255 92 214 / 0.75)` | `rgb(57 229 119 / 0.75)` | `rgb(184 59 20 / 0.78)` | `rgb(45 116 71 / 0.78)` | `rgb(196 30 110 / 0.78)` |
| `--color-transcript-band-b` | `#2dd4bf` | `#22d3ee` | `#38bdf8` | `#1d5d8a` | `#b85630` | `#0284c7` |
| `--color-transcript-band-b-soft` | `#5eead4` | `#67e8f9` | `#7dd3fc` | `#144568` | `#944122` | `#0369a1` |
| `--color-transcript-band-b-bg` | `rgb(45 212 191 / 0.04)` | `rgb(34 211 238 / 0.04)` | `rgb(56 189 248 / 0.04)` | `rgb(29 93 138 / 0.05)` | `rgb(184 86 48 / 0.05)` | `rgb(2 132 199 / 0.05)` |
| `--color-transcript-band-b-bg-active` | `rgb(45 212 191 / 0.1)` | `rgb(34 211 238 / 0.1)` | `rgb(56 189 248 / 0.1)` | `rgb(29 93 138 / 0.11)` | `rgb(184 86 48 / 0.11)` | `rgb(2 132 199 / 0.11)` |
| `--color-transcript-band-b-border` | `rgb(45 212 191 / 0.58)` | `rgb(34 211 238 / 0.58)` | `rgb(56 189 248 / 0.58)` | `rgb(29 93 138 / 0.6)` | `rgb(184 86 48 / 0.6)` | `rgb(2 132 199 / 0.6)` |
| `--color-transcript-band-b-border-cont` | `rgb(45 212 191 / 0.26)` | `rgb(34 211 238 / 0.26)` | `rgb(56 189 248 / 0.26)` | `rgb(29 93 138 / 0.25)` | `rgb(184 86 48 / 0.25)` | `rgb(2 132 199 / 0.25)` |
| `--color-transcript-band-b-seg-active` | `rgb(45 212 191 / 0.26)` | `rgb(34 211 238 / 0.26)` | `rgb(56 189 248 / 0.26)` | `rgb(29 93 138 / 0.2)` | `rgb(184 86 48 / 0.2)` | `rgb(2 132 199 / 0.2)` |
| `--color-transcript-band-b-seg-ring` | `rgb(45 212 191 / 0.22)` | `rgb(34 211 238 / 0.22)` | `rgb(56 189 248 / 0.22)` | `rgb(29 93 138 / 0.18)` | `rgb(184 86 48 / 0.18)` | `rgb(2 132 199 / 0.18)` |
| `--color-transcript-band-b-swatch` | `rgb(45 212 191 / 0.75)` | `rgb(34 211 238 / 0.75)` | `rgb(56 189 248 / 0.75)` | `rgb(29 93 138 / 0.78)` | `rgb(184 86 48 / 0.78)` | `rgb(2 132 199 / 0.78)` |
| `--color-transcript-show-divider` | `rgb(255 107 74 / 0.24)` | `rgb(255 92 214 / 0.24)` | `rgb(57 229 119 / 0.24)` | `rgb(184 59 20 / 0.24)` | `rgb(45 116 71 / 0.24)` | `rgb(196 30 110 / 0.24)` |
| `--color-transcript-break-divider` | `rgb(94 72 63 / 0.42)` | `rgb(102 71 173 / 0.42)` | `rgb(54 112 71 / 0.42)` | `rgb(156 141 116 / 0.45)` | `rgb(140 153 124 / 0.45)` | `rgb(199 115 166 / 0.45)` |
| `--color-timeline-playhead` | `#fff9f5` | `#fbf8ff` | `#edfff2` | `#14110e` | `#111c15` | `#1d0824` |
| `--color-timeline-hover-line` | `rgb(255 249 245 / 0.35)` | `rgb(251 248 255 / 0.35)` | `rgb(237 255 242 / 0.35)` | `rgb(20 17 14 / 0.35)` | `rgb(17 28 21 / 0.35)` | `rgb(29 8 36 / 0.35)` |
| `--color-timeline-trim-grip` | `#120e0d` | `#0d0818` | `#050c07` | `#ffffff` | `#ffffff` | `#ffffff` |
| `--color-timeline-show-1` | `#ff6b4a` | `#ff5cd6` | `#39e577` | `#b83b14` | `#2d7447` | `#c41e6e` |
| `--color-timeline-show-2` | `#f59e0b` | `#22d3ee` | `#38bdf8` | `#1d5d8a` | `#b85630` | `#0284c7` |
| `--color-timeline-show-3` | `#2dd4bf` | `#a855f7` | `#a3e635` | `#2d7447` | `#2b7a8c` | `#8b5cf6` |
| `--color-timeline-show-4` | `#a78bfa` | `#facc15` | `#f59e0b` | `#8a4b9e` | `#7d5ba6` | `#0d8a58` |
| `--color-timeline-show-5` | `#fb7185` | `#2ee89a` | `#2dd4bf` | `#c27803` | `#b88414` | `#ea580c` |
| `--color-timeline-show-6` | `#38bdf8` | `#fb7185` | `#c084fc` | `#475569` | `#5c7a38` | `#ec4899` |
| `--color-glass-surface` | `rgb(27 21 19 / 0.58)` | `rgb(22 15 41 / 0.58)` | `rgb(11 22 14 / 0.58)` | `rgb(252 249 242 / 0.66)` | `rgb(253 252 247 / 0.66)` | `rgb(255 255 255 / 0.66)` |
| `--color-glass-surface-raised` | `rgb(37 29 26 / 0.56)` | `rgb(32 22 59 / 0.56)` | `rgb(17 34 22 / 0.56)` | `rgb(252 249 242 / 0.76)` | `rgb(253 252 247 / 0.76)` | `rgb(255 255 255 / 0.76)` |
| `--color-glass-surface-hover` | `rgb(49 38 34 / 0.72)` | `rgb(44 31 80 / 0.72)` | `rgb(24 48 31 / 0.72)` | `rgb(252 249 242 / 0.9)` | `rgb(253 252 247 / 0.9)` | `rgb(255 255 255 / 0.9)` |
| `--color-glass-surface-inner` | `rgb(23 18 16 / 0.48)` | `rgb(19 12 36 / 0.48)` | `rgb(9 19 12 / 0.48)` | `rgb(246 241 231 / 0.54)` | `rgb(246 247 239 / 0.54)` | `rgb(254 247 251 / 0.54)` |
| `--color-glass-floating` | `rgb(27 21 19 / 0.72)` | `rgb(22 15 41 / 0.72)` | `rgb(11 22 14 / 0.72)` | `rgb(252 249 242 / 0.8)` | `rgb(253 252 247 / 0.8)` | `rgb(255 255 255 / 0.8)` |
| `--color-glass-specular` | `rgb(255 240 224 / 0.2)` | `rgb(250 219 255 / 0.22)` | `rgb(184 255 209 / 0.18)` | `rgb(255 252 247 / 0.86)` | `rgb(255 255 250 / 0.88)` | `rgb(255 250 252 / 0.92)` |
| `--color-glass-specular-soft` | `rgb(255 240 224 / 0.06)` | `rgb(250 219 255 / 0.08)` | `rgb(184 255 209 / 0.06)` | `rgb(255 252 247 / 0.44)` | `rgb(255 255 250 / 0.48)` | `rgb(255 250 252 / 0.52)` |
| `--color-glass-rim` | `rgb(255 209 184 / 0.15)` | `rgb(230 184 255 / 0.18)` | `rgb(107 242 153 / 0.18)` | `rgb(122 107 87 / 0.22)` | `rgb(97 117 92 / 0.22)` | `rgb(194 102 153 / 0.24)` |
| `--color-glass-rim-strong` | `rgb(255 217 191 / 0.25)` | `rgb(242 199 255 / 0.28)` | `rgb(122 250 166 / 0.28)` | `rgb(112 97 77 / 0.32)` | `rgb(82 107 77 / 0.32)` | `rgb(184 82 140 / 0.34)` |

## Elevation & Glow Shadows (Light & Dark)

| CSS Variable | DTCG Token | Dark | Light | Description |
| --- | --- | --- | --- | --- |
| `--shadow-dock` | `shadow.dock` | `0 -10px 30px 0 rgb(0 0 0 / 0.45)` | `0 -8px 24px 0 rgb(15 23 42 / 0.1)` | Upward elevation shadow for the fixed bottom player dock. |
| `--shadow-trim-handle` | `shadow.trimHandle` | `0 2px 8px 0 rgb(0 0 0 / 0.45)` | `0 2px 6px 0 rgb(15 23 42 / 0.2)` | Shadow beneath draggable timeline trim handles. |
| `--shadow-playhead` | `shadow.playhead` | `0 0 8px 0 rgb(248 250 252 / 0.8)` | `0 0 6px 0 rgb(15 23 42 / 0.35)` | Halo glow around the timeline playhead. |
| `--shadow-dot-success` | `shadow.dotSuccess` | `0 0 8px 0 rgb(34 197 94 / 0.75)` | `0 0 6px 0 rgb(22 163 74 / 0.45)` | Glow around active recording and playing status dots. |
| `--shadow-dot-warning` | `shadow.dotWarning` | `0 0 8px 0 rgb(245 158 11 / 0.75)` | `0 0 6px 0 rgb(217 119 6 / 0.45)` | Glow around clip preview status dot. |
| `--shadow-dot-danger` | `shadow.dotDanger` | `0 0 8px 0 rgb(239 68 68 / 0.8)` | `0 0 6px 0 rgb(220 38 38 / 0.5)` | Glow around active live radio status dot. |
| `--shadow-glass-card` | `shadow.glassCard` | `inset 0 1px 0 0 rgb(235 245 255 / 0.16), inset 0 -1px 0 0 rgb(235 245 255 / 0.04), 0 12px 32px -10px rgb(0 0 0 / 0.45)` | `inset 0 1px 0 0 rgb(255 255 255 / 0.92), inset 0 -1px 0 0 rgb(107 128 163 / 0.14), 0 12px 32px -10px rgb(15 23 42 / 0.1), 0 2px 6px 0 rgb(15 23 42 / 0.04)` | Specular rim and soft ambient elevation shadow for liquid glass cards. |
| `--shadow-glass-floating` | `shadow.glassFloating` | `inset 0 1px 0 0 rgb(235 245 255 / 0.24), inset 1px 0 0 0 rgb(235 245 255 / 0.09), inset 0 -1px 0 0 rgb(235 245 255 / 0.05), 0 20px 50px -12px rgb(0 0 0 / 0.6), 0 4px 14px -2px rgb(0 0 0 / 0.34)` | `inset 0 1px 0 0 rgb(255 255 255 / 0.96), inset 1px 0 0 0 rgb(255 255 255 / 0.55), inset 0 -1px 0 0 rgb(107 128 163 / 0.18), 0 18px 44px -12px rgb(15 23 42 / 0.16), 0 4px 12px -2px rgb(15 23 42 / 0.07)` | Multi-edge refractive bevel and deep floating shadow for docks, sidebars, dialogs, and popovers. |
| `--shadow-glass-control` | `shadow.glassControl` | `inset 0 1px 0 0 rgb(235 245 255 / 0.16), 0 2px 8px -2px rgb(0 0 0 / 0.34)` | `inset 0 1px 0 0 rgb(255 255 255 / 0.9), 0 2px 6px -1px rgb(15 23 42 / 0.08)` | Tactile specular bevel and subtle lift for liquid glass buttons and pills. |
| `--shadow-glass-control-hover` | `shadow.glassControlHover` | `inset 0 1px 0 0 rgb(235 245 255 / 0.25), 0 6px 16px -4px rgb(0 0 0 / 0.45)` | `inset 0 1px 0 0 rgb(255 255 255 / 0.98), 0 6px 16px -4px rgb(15 23 42 / 0.13)` | Elevated specular bevel and hover shadow for liquid glass controls. |
| `--shadow-glass-inset` | `shadow.glassInset` | `inset 0 1px 3px 0 rgb(0 0 0 / 0.42), inset 0 -1px 0 0 rgb(235 245 255 / 0.07)` | `inset 0 1px 3px 0 rgb(15 23 42 / 0.09), inset 0 -1px 0 0 rgb(255 255 255 / 0.78)` | Recessed inner depth with subtle bottom glass lip for inputs, tracks, and segmented trays. |

## Fun Themes — Elevation & Glow Shadows

| CSS Variable | On Air | Synthwave | Phosphor | Newsprint | Matcha | Bubblegum |
| --- | --- | --- | --- | --- | --- | --- |
| `--shadow-dock` | `0 -10px 30px 0 rgb(0 0 0 / 0.5)` | `0 -10px 30px 0 rgb(0 0 0 / 0.5)` | `0 -10px 30px 0 rgb(0 0 0 / 0.5)` | `0 -8px 24px 0 rgb(31 27 22 / 0.12)` | `0 -8px 24px 0 rgb(24 38 28 / 0.12)` | `0 -8px 24px 0 rgb(46 16 54 / 0.12)` |
| `--shadow-trim-handle` | `0 2px 8px 0 rgb(0 0 0 / 0.48)` | `0 2px 8px 0 rgb(0 0 0 / 0.48)` | `0 2px 8px 0 rgb(0 0 0 / 0.48)` | `0 2px 6px 0 rgb(31 27 22 / 0.2)` | `0 2px 6px 0 rgb(24 38 28 / 0.2)` | `0 2px 6px 0 rgb(46 16 54 / 0.2)` |
| `--shadow-playhead` | `0 0 10px 0 rgb(255 107 74 / 0.8)` | `0 0 10px 0 rgb(255 92 214 / 0.8)` | `0 0 10px 0 rgb(57 229 119 / 0.8)` | `0 0 6px 0 rgb(20 17 14 / 0.35)` | `0 0 6px 0 rgb(17 28 21 / 0.35)` | `0 0 6px 0 rgb(29 8 36 / 0.35)` |
| `--shadow-dot-success` | `0 0 9px 0 rgb(52 211 153 / 0.8)` | `0 0 9px 0 rgb(46 232 154 / 0.8)` | `0 0 9px 0 rgb(74 222 128 / 0.8)` | `0 0 6px 0 rgb(31 122 76 / 0.45)` | `0 0 6px 0 rgb(35 122 69 / 0.45)` | `0 0 6px 0 rgb(13 138 88 / 0.45)` |
| `--shadow-dot-warning` | `0 0 9px 0 rgb(251 191 36 / 0.8)` | `0 0 9px 0 rgb(250 204 21 / 0.8)` | `0 0 9px 0 rgb(245 158 11 / 0.8)` | `0 0 6px 0 rgb(180 83 9 / 0.45)` | `0 0 6px 0 rgb(184 98 11 / 0.45)` | `0 0 6px 0 rgb(194 99 8 / 0.45)` |
| `--shadow-dot-danger` | `0 0 10px 0 rgb(244 63 94 / 0.85)` | `0 0 10px 0 rgb(255 77 109 / 0.85)` | `0 0 10px 0 rgb(248 113 113 / 0.85)` | `0 0 6px 0 rgb(185 28 28 / 0.5)` | `0 0 6px 0 rgb(194 54 54 / 0.5)` | `0 0 6px 0 rgb(204 33 71 / 0.5)` |
| `--shadow-glass-card` | `inset 0 1px 0 0 rgb(255 240 224 / 0.16), inset 0 -1px 0 0 rgb(255 240 224 / 0.04), 0 12px 32px -10px rgb(0 0 0 / 0.45)` | `inset 0 1px 0 0 rgb(250 219 255 / 0.16), inset 0 -1px 0 0 rgb(250 219 255 / 0.04), 0 12px 32px -10px rgb(5 0 20 / 0.45)` | `inset 0 1px 0 0 rgb(184 255 209 / 0.16), inset 0 -1px 0 0 rgb(184 255 209 / 0.04), 0 12px 32px -10px rgb(0 10 5 / 0.45)` | `inset 0 1px 0 0 rgb(255 252 247 / 0.92), inset 0 -1px 0 0 rgb(122 107 87 / 0.14), 0 12px 32px -10px rgb(41 33 23 / 0.1), 0 2px 6px 0 rgb(41 33 23 / 0.04)` | `inset 0 1px 0 0 rgb(255 255 250 / 0.92), inset 0 -1px 0 0 rgb(97 117 92 / 0.14), 0 12px 32px -10px rgb(28 41 28 / 0.1), 0 2px 6px 0 rgb(28 41 28 / 0.04)` | `inset 0 1px 0 0 rgb(255 250 252 / 0.92), inset 0 -1px 0 0 rgb(194 102 153 / 0.14), 0 12px 32px -10px rgb(82 20 56 / 0.1), 0 2px 6px 0 rgb(82 20 56 / 0.04)` |
| `--shadow-glass-floating` | `inset 0 1px 0 0 rgb(255 240 224 / 0.24), inset 1px 0 0 0 rgb(255 240 224 / 0.09), inset 0 -1px 0 0 rgb(255 240 224 / 0.05), 0 20px 50px -12px rgb(0 0 0 / 0.6), 0 4px 14px -2px rgb(0 0 0 / 0.34)` | `inset 0 1px 0 0 rgb(250 219 255 / 0.24), inset 1px 0 0 0 rgb(250 219 255 / 0.09), inset 0 -1px 0 0 rgb(250 219 255 / 0.05), 0 20px 50px -12px rgb(5 0 20 / 0.6), 0 4px 14px -2px rgb(5 0 20 / 0.34)` | `inset 0 1px 0 0 rgb(184 255 209 / 0.24), inset 1px 0 0 0 rgb(184 255 209 / 0.09), inset 0 -1px 0 0 rgb(184 255 209 / 0.05), 0 20px 50px -12px rgb(0 10 5 / 0.6), 0 4px 14px -2px rgb(0 10 5 / 0.34)` | `inset 0 1px 0 0 rgb(255 252 247 / 0.96), inset 1px 0 0 0 rgb(255 252 247 / 0.55), inset 0 -1px 0 0 rgb(122 107 87 / 0.18), 0 18px 44px -12px rgb(41 33 23 / 0.16), 0 4px 12px -2px rgb(41 33 23 / 0.07)` | `inset 0 1px 0 0 rgb(255 255 250 / 0.96), inset 1px 0 0 0 rgb(255 255 250 / 0.55), inset 0 -1px 0 0 rgb(97 117 92 / 0.18), 0 18px 44px -12px rgb(28 41 28 / 0.16), 0 4px 12px -2px rgb(28 41 28 / 0.07)` | `inset 0 1px 0 0 rgb(255 250 252 / 0.96), inset 1px 0 0 0 rgb(255 250 252 / 0.55), inset 0 -1px 0 0 rgb(194 102 153 / 0.18), 0 18px 44px -12px rgb(82 20 56 / 0.16), 0 4px 12px -2px rgb(82 20 56 / 0.07)` |
| `--shadow-glass-control` | `inset 0 1px 0 0 rgb(255 240 224 / 0.16), 0 2px 8px -2px rgb(0 0 0 / 0.34)` | `inset 0 1px 0 0 rgb(250 219 255 / 0.16), 0 2px 8px -2px rgb(5 0 20 / 0.34)` | `inset 0 1px 0 0 rgb(184 255 209 / 0.16), 0 2px 8px -2px rgb(0 10 5 / 0.34)` | `inset 0 1px 0 0 rgb(255 252 247 / 0.9), 0 2px 6px -1px rgb(41 33 23 / 0.08)` | `inset 0 1px 0 0 rgb(255 255 250 / 0.9), 0 2px 6px -1px rgb(28 41 28 / 0.08)` | `inset 0 1px 0 0 rgb(255 250 252 / 0.9), 0 2px 6px -1px rgb(82 20 56 / 0.08)` |
| `--shadow-glass-control-hover` | `inset 0 1px 0 0 rgb(255 240 224 / 0.25), 0 6px 16px -4px rgb(0 0 0 / 0.45)` | `inset 0 1px 0 0 rgb(250 219 255 / 0.25), 0 6px 16px -4px rgb(5 0 20 / 0.45)` | `inset 0 1px 0 0 rgb(184 255 209 / 0.25), 0 6px 16px -4px rgb(0 10 5 / 0.45)` | `inset 0 1px 0 0 rgb(255 252 247 / 0.98), 0 6px 16px -4px rgb(41 33 23 / 0.13)` | `inset 0 1px 0 0 rgb(255 255 250 / 0.98), 0 6px 16px -4px rgb(28 41 28 / 0.13)` | `inset 0 1px 0 0 rgb(255 250 252 / 0.98), 0 6px 16px -4px rgb(82 20 56 / 0.13)` |
| `--shadow-glass-inset` | `inset 0 1px 3px 0 rgb(0 0 0 / 0.42), inset 0 -1px 0 0 rgb(255 240 224 / 0.07)` | `inset 0 1px 3px 0 rgb(5 0 20 / 0.42), inset 0 -1px 0 0 rgb(250 219 255 / 0.07)` | `inset 0 1px 3px 0 rgb(0 10 5 / 0.42), inset 0 -1px 0 0 rgb(184 255 209 / 0.07)` | `inset 0 1px 3px 0 rgb(41 33 23 / 0.09), inset 0 -1px 0 0 rgb(255 252 247 / 0.78)` | `inset 0 1px 3px 0 rgb(28 41 28 / 0.09), inset 0 -1px 0 0 rgb(255 255 250 / 0.78)` | `inset 0 1px 3px 0 rgb(82 20 56 / 0.09), inset 0 -1px 0 0 rgb(255 250 252 / 0.78)` |

## Fun Themes — Shape & Typography

| CSS Variable | Default | On Air | Synthwave | Phosphor | Newsprint | Matcha | Bubblegum |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `--font-family-sans` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif` | `ui-monospace, SFMono-Regular, Menlo, Consolas, monospace` | `"Iowan Old Style", "Palatino Linotype", Georgia, "Times New Roman", serif` | `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif` | `ui-rounded, "Avenir Next Rounded", -apple-system, sans-serif` |
| `--radius-2xs` | `2px` | `2px` | `1px` | `0` | `0` | `3px` | `4px` |
| `--radius-xs` | `4px` | `3px` | `2px` | `0` | `1px` | `6px` | `8px` |
| `--radius-sm` | `7px` | `4px` | `3px` | `0` | `2px` | `8px` | `12px` |
| `--radius-md` | `10px` | `5px` | `4px` | `0` | `2px` | `11px` | `16px` |
| `--radius-lg` | `14px` | `6px` | `5px` | `0` | `3px` | `14px` | `20px` |
| `--radius-xl` | `20px` | `8px` | `6px` | `0` | `4px` | `18px` | `24px` |
| `--radius-2xl` | `26px` | `26px` | `26px` | `0` | `6px` | `26px` | `28px` |
| `--radius-full` | `999px` | `6px` | `4px` | `2px` | `3px` | `999px` | `999px` |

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

## Control & Target Sizes

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--size-checkbox` | `size.checkbox` | `dimension` | `18px` | Standard checkbox control dimension. |
| `--size-target-min` | `size.targetMin` | `dimension` | `24px` | WCAG 2.2 AA (2.5.8) minimum interactive target size for chips, icon actions, close buttons, and segmented options. |
| `--size-control-sm` | `size.controlSm` | `dimension` | `28px` | Compact control height for small buttons, tabs, station pills, show pills, and inline help triggers. |
| `--size-control-md` | `size.controlMd` | `dimension` | `32px` | Standard square icon button and toolbar control size. |
| `--size-control-lg` | `size.controlLg` | `dimension` | `36px` | Large compact pill/trigger dimension (such as sidebar scroll-hint width). |

## Border Radius

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--radius-2xs` | `radius.2xs` | `dimension` | `2px` | Tiny indicators and compact timeline segments. |
| `--radius-xs` | `radius.xs` | `dimension` | `4px` | Inline highlights, focus rings, and transcript segments. |
| `--radius-sm` | `radius.sm` | `dimension` | `7px` | Chips, tooltips, segmented inner buttons, and trim handles. |
| `--radius-md` | `radius.md` | `dimension` | `10px` | Buttons, inputs, selects, tabs, nav links, and segmented trays. |
| `--radius-lg` | `radius.lg` | `dimension` | `14px` | Nested cards, popovers, recessed wells, timeline track, and trim drawer. |
| `--radius-xl` | `radius.xl` | `dimension` | `20px` | Top-level glass surfaces (cards, floating sidebar, dock, hero, dialogs). |
| `--radius-2xl` | `radius.2xl` | `dimension` | `26px` | Floating glass chrome such as the player dock island, sidebar rail, and modal dialogs. |
| `--radius-full` | `radius.full` | `dimension` | `999px` | Pills, badges, progress bars, and status dots. |

## Glass Blur

| CSS Variable | DTCG Token | Type | Value | Description |
| --- | --- | --- | --- | --- |
| `--blur-sm` | `blur.sm` | `dimension` | `10px` | Subtle frosted blur for compact buttons, pills, and tooltips. |
| `--blur-md` | `blur.md` | `dimension` | `18px` | Standard liquid glass blur for cards and nested panels. |
| `--blur-lg` | `blur.lg` | `dimension` | `28px` | Deep refractive glass blur for floating dock, sidebar, topbar, dialogs, and popovers. |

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

Primitives live in [`web/tokens/primitives.tokens.json`](../web/tokens/primitives.tokens.json) and are referenced by semantic theme tokens via DTCG `{alias}` pointers. They are intentionally **not** emitted as CSS custom properties so components cannot bypass theme resolution.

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
| `palette.slate.475` | `#74849c` |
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
| `palette.green.300` | `#86efac` |
| `palette.green.400` | `#4ade80` |
| `palette.green.500` | `#22c55e` |
| `palette.green.600` | `#16a34a` |
| `palette.green.700` | `#15803d` |
| `palette.green.800` | `#166534` |
| `palette.emerald.300` | `#6ee7b7` |
| `palette.emerald.400` | `#34d399` |
| `palette.emerald.500` | `#10b981` |
| `palette.emerald.600` | `#059669` |
| `palette.emerald.700` | `#047857` |
| `palette.amber.200` | `#fde68a` |
| `palette.amber.300` | `#fcd34d` |
| `palette.amber.400` | `#fbbf24` |
| `palette.amber.500` | `#f59e0b` |
| `palette.amber.600` | `#d97706` |
| `palette.amber.700` | `#b45309` |
| `palette.amber.800` | `#92400e` |
| `palette.amber.900` | `#78350f` |
| `palette.red.300` | `#fca5a5` |
| `palette.red.400` | `#f87171` |
| `palette.red.500` | `#ef4444` |
| `palette.red.600` | `#dc2626` |
| `palette.red.700` | `#b91c1c` |
| `palette.cyan.300` | `#67e8f9` |
| `palette.cyan.400` | `#22d3ee` |
| `palette.cyan.500` | `#06b6d4` |
| `palette.cyan.600` | `#0891b2` |
| `palette.violet.500` | `#8b5cf6` |
| `palette.violet.600` | `#7c3aed` |
| `palette.pink.500` | `#ec4899` |
| `palette.pink.600` | `#db2777` |
| `palette.indigo.500` | `#6366f1` |
| `palette.indigo.600` | `#4f46e5` |
| `palette.espresso.50` | `#fff9f5` |
| `palette.espresso.100` | `#f5ede8` |
| `palette.espresso.150` | `#efe5de` |
| `palette.espresso.200` | `#d6c6bc` |
| `palette.espresso.300` | `#ad998e` |
| `palette.espresso.350` | `#927f74` |
| `palette.espresso.400` | `#827066` |
| `palette.espresso.500` | `#5e483f` |
| `palette.espresso.550` | `#523e36` |
| `palette.espresso.600` | `#473630` |
| `palette.espresso.650` | `#41322c` |
| `palette.espresso.700` | `#382b26` |
| `palette.espresso.750` | `#312622` |
| `palette.espresso.775` | `#2c221e` |
| `palette.espresso.800` | `#251d1a` |
| `palette.espresso.825` | `#1e1715` |
| `palette.espresso.850` | `#1b1513` |
| `palette.espresso.875` | `#171210` |
| `palette.espresso.900` | `#140f0e` |
| `palette.espresso.950` | `#120e0d` |
| `palette.espresso.975` | `#0d0a09` |
| `palette.coral.300` | `#ff967d` |
| `palette.coral.400` | `#ff6b4a` |
| `palette.plum.50` | `#fbf8ff` |
| `palette.plum.100` | `#f2ebff` |
| `palette.plum.150` | `#e9dfff` |
| `palette.plum.200` | `#cbbce8` |
| `palette.plum.300` | `#a38fd1` |
| `palette.plum.350` | `#8d78bf` |
| `palette.plum.400` | `#7a66ab` |
| `palette.plum.500` | `#6647ad` |
| `palette.plum.550` | `#583e99` |
| `palette.plum.600` | `#48337d` |
| `palette.plum.650` | `#402d70` |
| `palette.plum.700` | `#35255e` |
| `palette.plum.750` | `#2c1f50` |
| `palette.plum.775` | `#281c47` |
| `palette.plum.800` | `#20163b` |
| `palette.plum.825` | `#1a1230` |
| `palette.plum.850` | `#160f29` |
| `palette.plum.875` | `#130c24` |
| `palette.plum.900` | `#100a1f` |
| `palette.plum.950` | `#0d0818` |
| `palette.plum.975` | `#090512` |
| `palette.magenta.300` | `#ff8ee3` |
| `palette.magenta.400` | `#ff5cd6` |
| `palette.crt.50` | `#edfff2` |
| `palette.crt.100` | `#d8f7e0` |
| `palette.crt.150` | `#ccefd5` |
| `palette.crt.200` | `#a3d6b1` |
| `palette.crt.300` | `#6fab80` |
| `palette.crt.350` | `#588f67` |
| `palette.crt.400` | `#4b7d59` |
| `palette.crt.500` | `#367047` |
| `palette.crt.550` | `#2f613e` |
| `palette.crt.600` | `#285234` |
| `palette.crt.650` | `#23472d` |
| `palette.crt.700` | `#1c3b25` |
| `palette.crt.750` | `#18301f` |
| `palette.crt.775` | `#162b1c` |
| `palette.crt.800` | `#112216` |
| `palette.crt.825` | `#0e1c12` |
| `palette.crt.850` | `#0b160e` |
| `palette.crt.875` | `#09130c` |
| `palette.crt.900` | `#07100a` |
| `palette.crt.950` | `#050c07` |
| `palette.crt.975` | `#030804` |
| `palette.phosphor.300` | `#75f2a2` |
| `palette.phosphor.400` | `#39e577` |
| `palette.paper.25` | `#fcf9f2` |
| `palette.paper.50` | `#f6f1e7` |
| `palette.paper.75` | `#f3ede2` |
| `palette.paper.100` | `#eee7da` |
| `palette.paper.125` | `#ece5d8` |
| `palette.paper.150` | `#ebe3d5` |
| `palette.paper.200` | `#dfd5c3` |
| `palette.paper.300` | `#cfc4b0` |
| `palette.paper.350` | `#c7baa4` |
| `palette.paper.450` | `#9c8d74` |
| `palette.paper.500` | `#756a5b` |
| `palette.paper.550` | `#63594b` |
| `palette.paper.600` | `#4a4137` |
| `palette.paper.650` | `#473f35` |
| `palette.paper.825` | `#26211b` |
| `palette.paper.900` | `#1f1b16` |
| `palette.paper.950` | `#14110e` |
| `palette.vermilion.600` | `#b83b14` |
| `palette.vermilion.700` | `#962e0d` |
| `palette.oat.25` | `#fdfcf7` |
| `palette.oat.50` | `#f6f7ef` |
| `palette.oat.75` | `#f4f3ea` |
| `palette.oat.100` | `#edf0e4` |
| `palette.oat.125` | `#ebeee1` |
| `palette.oat.150` | `#e8eadb` |
| `palette.oat.200` | `#dce0cc` |
| `palette.oat.300` | `#c5ccb9` |
| `palette.oat.350` | `#bdc5b0` |
| `palette.oat.450` | `#8c997c` |
| `palette.oat.500` | `#667a6c` |
| `palette.oat.525` | `#5c7062` |
| `palette.oat.550` | `#516657` |
| `palette.oat.600` | `#3b4f41` |
| `palette.oat.650` | `#384f3f` |
| `palette.oat.825` | `#1f2e24` |
| `palette.oat.900` | `#18261c` |
| `palette.oat.950` | `#111c15` |
| `palette.matcha.600` | `#2d7447` |
| `palette.matcha.700` | `#215936` |
| `palette.candy.25` | `#fef7fb` |
| `palette.candy.50` | `#fdf2f8` |
| `palette.candy.75` | `#fbe9f4` |
| `palette.candy.100` | `#faf0f6` |
| `palette.candy.150` | `#fce7f3` |
| `palette.candy.200` | `#fbcfe8` |
| `palette.candy.250` | `#f5d0e6` |
| `palette.candy.300` | `#ebb8d6` |
| `palette.candy.350` | `#e6a8cc` |
| `palette.candy.450` | `#c773a6` |
| `palette.candy.500` | `#845594` |
| `palette.candy.550` | `#6e3e7d` |
| `palette.candy.600` | `#5c2869` |
| `palette.candy.650` | `#542961` |
| `palette.candy.825` | `#2e1036` |
| `palette.candy.950` | `#1d0824` |
| `palette.berry.600` | `#c41e6e` |
| `palette.berry.700` | `#9f1457` |
| `palette.teal.300` | `#5eead4` |
| `palette.teal.400` | `#2dd4bf` |
| `palette.teal.600` | `#2b7a8c` |
| `palette.sky.300` | `#7dd3fc` |
| `palette.sky.400` | `#38bdf8` |
| `palette.sky.600` | `#0284c7` |
| `palette.sky.700` | `#0369a1` |
| `palette.yellow.200` | `#fef08a` |
| `palette.yellow.300` | `#fde047` |
| `palette.yellow.400` | `#facc15` |
| `palette.lime.400` | `#a3e635` |
| `palette.mint.300` | `#70f5be` |
| `palette.mint.400` | `#2ee89a` |
| `palette.rose.300` | `#fda4af` |
| `palette.rose.400` | `#fb7185` |
| `palette.rose.450` | `#ff8fa3` |
| `palette.rose.500` | `#f43f5e` |
| `palette.rose.550` | `#ff4d6d` |
| `palette.rose.600` | `#cc2147` |
| `palette.rose.700` | `#a31736` |
| `palette.purple.300` | `#c084fc` |
| `palette.purple.400` | `#a78bfa` |
| `palette.purple.500` | `#a855f7` |
| `palette.purple.600` | `#8a4b9e` |
| `palette.purple.650` | `#7d5ba6` |
| `palette.terracotta.600` | `#b85630` |
| `palette.terracotta.700` | `#944122` |
| `palette.prussian.600` | `#1d5d8a` |
| `palette.prussian.700` | `#144568` |
| `palette.ochre.600` | `#c27803` |
| `palette.ochre.650` | `#b88414` |
| `palette.ochre.700` | `#92400e` |
| `palette.ochre.900` | `#5c2808` |
| `palette.orange.600` | `#ea580c` |
| `palette.orange.650` | `#b8620b` |
| `palette.orange.675` | `#c26308` |
| `palette.orange.700` | `#924c08` |
| `palette.orange.750` | `#9a4b06` |
| `palette.forest.600` | `#1f7a4c` |
| `palette.forest.650` | `#237a45` |
| `palette.forest.700` | `#165e3a` |
| `palette.forest.750` | `#1a5e34` |
| `palette.forest.800` | `#5c7a38` |
| `palette.jade.600` | `#0d8a58` |
| `palette.jade.700` | `#086942` |
| `palette.crimson.600` | `#c23636` |
| `palette.crimson.700` | `#9b2626` |
| `palette.crimson.750` | `#991b1b` |
