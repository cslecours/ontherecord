// Shared constructable stylesheet adopted by all Shadow DOM Web Components (zero dependencies).
const sharedCSS = `
  :host { display: block; }
  *, *::before, *::after { box-sizing: border-box; }
  .stack { display: grid; gap: 1rem; }
  .card {
    background: var(--surface, #141923);
    border: 1px solid var(--border, #262f42);
    border-radius: 12px;
    padding: 1.15rem 1.25rem;
  }
  h2 {
    margin: 0 0 0.85rem;
    font-size: 0.88rem;
    color: var(--muted, #8c96ad);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }
  .head-row {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    align-items: center;
    gap: 0.65rem;
    margin-bottom: 0.85rem;
  }
  .head-row h2 { margin: 0; }
  .stats-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
    gap: 0.95rem;
    margin-bottom: 0.95rem;
  }
  .val { font-size: 1.42rem; font-weight: 700; font-variant-numeric: tabular-nums; }
  .val.green { color: var(--green, #22c55e); }
  .val.blue { color: var(--accent, #60a5fa); }
  .val.amber { color: var(--amber, #f59e0b); }
  .val.red { color: var(--red, #ef4444); }
  .lbl { font-size: 0.79rem; color: var(--muted, #8c96ad); }
  .bar { height: 9px; background: var(--bar-track, #1f2737); border-radius: 999px; overflow: hidden; }
  .fill { height: 100%; background: var(--accent, #60a5fa); transition: width 0.3s ease; }
  .fill.green { background: var(--green, #22c55e); }
  .fill.amber { background: var(--amber, #f59e0b); }
  .btn {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    background: var(--surface-2, #1b2230);
    border: 1px solid var(--border-btn, #2a354b);
    border-radius: 8px;
    padding: 0.44rem 0.78rem;
    cursor: pointer;
    font: inherit;
    font-size: 0.86rem;
    font-weight: 500;
    color: var(--text, #e8ecf5);
    line-height: 1.2;
    transition: background 0.12s, border-color 0.12s;
  }
  .btn:hover { background: var(--surface-hover, #232d40); }
  .btn:disabled { opacity: 0.5; cursor: not-allowed; }
  .btn.primary {
    background: var(--accent, #60a5fa);
    border-color: var(--accent, #60a5fa);
    color: #0b0e14;
    font-weight: 700;
  }
  .btn.primary:hover { background: var(--accent-soft, #93c5fd); border-color: var(--accent-soft, #93c5fd); }
  .btn.amber, .btn.active {
    background: rgba(245, 158, 11, 0.18);
    border-color: var(--amber, #f59e0b);
    color: var(--amber-soft, #fbbf24);
  }
  .btn.danger {
    background: rgba(239, 68, 68, 0.14);
    border-color: rgba(239, 68, 68, 0.45);
    color: var(--red-soft, #fca5a5);
  }
  .btn.danger:hover { background: rgba(239, 68, 68, 0.24); }
  .btn.sm { padding: 0.3rem 0.56rem; font-size: 0.78rem; }
  .btn svg { width: 14px; height: 14px; flex-shrink: 0; }
  .group { display: flex; flex-wrap: wrap; gap: 0.4rem; align-items: center; }
  select, input[type="time"], input[type="date"], input[type="text"], input[type="search"], input[type="url"], input[type="number"], textarea {
    background: var(--surface-deep, #0e131d);
    border: 1px solid var(--border, #262f42);
    border-radius: 8px;
    padding: 0.42rem 0.65rem;
    font: inherit;
    font-size: 0.88rem;
    color: var(--text, #e8ecf5);
  }
  select:focus, input:focus, textarea:focus {
    outline: none;
    border-color: var(--accent, #60a5fa);
  }
  :is(button, a, select, input, textarea, [tabindex]):focus-visible {
    outline: 2px solid var(--accent, #60a5fa);
    outline-offset: 2px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 0.89rem; }
  th, td {
    text-align: left;
    padding: 0.62rem 0.55rem;
    border-bottom: 1px solid var(--border, #262f42);
    vertical-align: middle;
  }
  th {
    color: var(--muted, #8c96ad);
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  tr:last-child td { border-bottom: none; }
  .badge {
    display: inline-block;
    padding: 0.18rem 0.55rem;
    border-radius: 999px;
    font-size: 0.72rem;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .badge.green { background: rgba(34, 197, 94, 0.16); color: var(--green, #22c55e); }
  .badge.blue { background: rgba(96, 165, 250, 0.16); color: var(--accent-soft, #93c5fd); }
  .badge.muted { background: rgba(140, 150, 173, 0.16); color: var(--muted, #8c96ad); }
  .badge.amber { background: rgba(245, 158, 11, 0.18); color: var(--amber, #f59e0b); }
  .badge.red { background: rgba(239, 68, 68, 0.16); color: var(--red, #ef4444); }
  .meta { color: var(--muted, #8c96ad); font-size: 0.8rem; }
  .err { color: var(--red, #ef4444); font-size: 0.8rem; max-width: 280px; word-break: break-word; }
  .ok { color: var(--green-soft, #4ade80); font-size: 0.84rem; }
  mark {
    background: rgba(245, 158, 11, 0.3);
    color: #fde68a;
    padding: 0.05rem 0.2rem;
    border-radius: 4px;
    font-weight: 600;
  }
`;

export const sharedStyles = new CSSStyleSheet();
sharedStyles.replaceSync(sharedCSS);

export function createSheet(cssText: string): CSSStyleSheet {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  return sheet;
}
