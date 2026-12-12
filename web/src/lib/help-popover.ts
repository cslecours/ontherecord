export function bindHelpPopovers(root: ShadowRoot, signal: AbortSignal): void {
  const positionOpenPopovers = () => {
    for (const details of root.querySelectorAll<HTMLDetailsElement>('.help-tip-inline[open]')) {
      const summary = details.querySelector('summary');
      const body = details.querySelector<HTMLElement>('.help-tip-body');
      if (!summary || !body) continue;

      const triggerRect = summary.getBoundingClientRect();
      const width = Math.max(0, Math.min(340, window.innerWidth - 32));
      const maxLeft = Math.max(16, window.innerWidth - width - 16);
      const left = Math.max(16, Math.min(triggerRect.left, maxLeft));
      const top =
        triggerRect.bottom + body.scrollHeight > window.innerHeight - 16
          ? Math.max(16, triggerRect.top - body.scrollHeight - 8)
          : triggerRect.bottom + 8;

      body.style.position = 'fixed';
      body.style.left = `${left}px`;
      body.style.right = 'auto';
      body.style.top = `${top}px`;
      body.style.width = `${width}px`;
    }
  };

  root.addEventListener(
    'click',
    (event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest('details.help-tip-inline > summary')) {
        return;
      }
      requestAnimationFrame(() => {
        if (!signal.aborted) positionOpenPopovers();
      });
    },
    { signal },
  );
  window.addEventListener('resize', positionOpenPopovers, { signal });
  window.addEventListener('scroll', positionOpenPopovers, {
    capture: true,
    passive: true,
    signal,
  });
}
