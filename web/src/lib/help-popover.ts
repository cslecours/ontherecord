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

  const closeAll = (except?: HTMLDetailsElement) => {
    for (const details of root.querySelectorAll<HTMLDetailsElement>('.help-tip-inline[open]')) {
      if (details !== except) details.open = false;
    }
  };

  // `<details>` `toggle` does not bubble, so capture phase is required.
  root.addEventListener(
    'toggle',
    (event) => {
      const details = event.target;
      if (!(details instanceof HTMLDetailsElement) || !details.matches('.help-tip-inline')) return;
      if (details.open) {
        closeAll(details);
        positionOpenPopovers();
        return;
      }
      const body = details.querySelector<HTMLElement>('.help-tip-body');
      if (body) body.removeAttribute('style');
    },
    { capture: true, signal },
  );

  // Listen on window with composedPath() so clicks outside this ShadowRoot also dismiss popovers.
  window.addEventListener(
    'click',
    (event) => {
      const path = event.composedPath();
      const clickedInsidePopover = path.some(
        (node) => node instanceof HTMLDetailsElement && node.matches('.help-tip-inline'),
      );
      if (!clickedInsidePopover) closeAll();
    },
    { signal },
  );

  window.addEventListener(
    'keydown',
    (event) => {
      if (event.key === 'Escape') closeAll();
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
