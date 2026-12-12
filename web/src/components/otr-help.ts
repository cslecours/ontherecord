import { esc } from '../dom';
import { iconBook, iconCopy } from '../icons';
import { buildDeepLinkExamples, buildWorkerSnippets } from '../lib/docs';
import { OtrElement } from '../lib/element';
import { sharedStyles } from '../shared-styles';

export class OtrHelp extends OtrElement {
  private feedbackEl!: HTMLElement;

  constructor() {
    super([sharedStyles]);
  }

  protected renderShell(): void {
    const snippets = buildWorkerSnippets(window.location.origin);
    const examples = buildDeepLinkExamples(window.location.origin);
    this.root.innerHTML = `
      <div class="stack">
        <section class="card">
          <h1>${iconBook} Quick Reference</h1>
          <p class="meta">Keyboard shortcuts and practical ways to get more from on the record.</p>
          <div class="help-shortcut-list">
            <div class="help-shortcut-row"><span><kbd>Space</kbd></span><span>Play or pause audio.</span></div>
            <div class="help-shortcut-row"><span><kbd>←</kbd></span><span>Skip back 10 seconds.</span></div>
            <div class="help-shortcut-row"><span><kbd>Shift</kbd> + <kbd>←</kbd></span><span>Skip back 60 seconds.</span></div>
            <div class="help-shortcut-row"><span><kbd>→</kbd></span><span>Skip forward 10 seconds.</span></div>
            <div class="help-shortcut-row"><span><kbd>Shift</kbd> + <kbd>→</kbd></span><span>Skip forward 60 seconds.</span></div>
            <div class="help-shortcut-row"><span><kbd>?</kbd></span><span>Open or close the shortcuts modal.</span></div>
          </div>
        </section>

        <section class="card" id="workers">
          <h2>Connect a Worker</h2>
          <p class="meta">Run a worker on a machine with a supported transcription backend. Replace <code>&lt;WORKER_TOKEN&gt;</code> with the configured token.</p>
          <div class="help-worker-grid">
            ${snippets
              .map(
                (snippet) => `
                  <article class="help-worker-card" id="worker-${esc(snippet.id)}">
                    <div class="head-row">
                      <div>
                        <h3>${esc(snippet.label)}</h3>
                        <p class="meta">${esc(snippet.subtitle)}</p>
                      </div>
                      <button type="button" class="btn sm" data-copy-worker="${esc(snippet.id)}">${iconCopy} Copy</button>
                    </div>
                    <div class="code-block">
                      <div class="code-head"><span>${esc(snippet.shell)}</span><span>${snippet.id === 'mlx' ? 'Apple Silicon' : snippet.id === 'openvino' ? 'Docker' : 'GPU'}</span></div>
                      <pre><code>${esc(snippet.command)}</code></pre>
                    </div>
                    <p class="meta">${esc(snippet.notes)}</p>
                  </article>
                `,
              )
              .join('')}
          </div>
          <p id="help-feedback" class="feedback" role="status" aria-live="polite"></p>
        </section>

        <section class="card">
          <h2>Useful Links</h2>
          <div class="help-link-list">
            ${examples
              .map(
                (example) => `
                  <a class="help-link-card" href="${esc(example.url)}">
                    <strong>${esc(example.label)}</strong>
                    <span class="meta">${esc(example.description)}</span>
                  </a>
                `,
              )
              .join('')}
          </div>
        </section>
      </div>
    `;
    this.feedbackEl = this.$('#help-feedback');
  }

  protected bindEvents(): void {
    this.root.addEventListener('click', async (e) => {
      const button = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>(
        '[data-copy-worker]',
      );
      if (!button) return;
      const snippet = buildWorkerSnippets(window.location.origin).find(
        (item) => item.id === button.dataset.copyWorker,
      );
      if (!snippet) return;
      try {
        await navigator.clipboard.writeText(snippet.command);
        this.feedbackEl.textContent = `${snippet.label} instructions copied.`;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.feedbackEl.textContent = `Could not copy instructions: ${message}`;
      }
    });
  }

  protected onConnect(): void {
    if (window.location.hash === '#workers') {
      requestAnimationFrame(() => this.$('#workers').scrollIntoView({ block: 'start' }));
    }
  }
}

customElements.define('otr-help', OtrHelp);
