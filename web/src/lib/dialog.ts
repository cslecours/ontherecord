import { playerController } from '../player-controller';

export interface DialogElementLike extends EventTarget {
  readonly open: boolean;
  showModal(): void;
  close(): void;
}

export interface ModalDialogOptions {
  /** Close when clicking directly on the dialog backdrop. Defaults to `true`. */
  closeOnBackdrop?: boolean;
  /** Runs whenever the native dialog closes via user action or `close()`. */
  onClose?: () => void;
  /** Override global playback key suspension hook (defaults to `playerController`). */
  setGlobalKeysSuspended?: (suspended: boolean) => void;
  /** Optional AbortSignal to automatically close, release keys, and detach listeners. */
  signal?: AbortSignal;
}

const defaultSetGlobalKeysSuspended = (suspended: boolean): void => {
  playerController.setGlobalKeysSuspended(suspended);
};

// Track open modal tokens per suspension callback so overlapping dialogs never
// prematurely re-enable global playback shortcuts while another modal is open.
const activeKeyLocks = new Map<(suspended: boolean) => void, Set<symbol>>();

function acquireKeyLock(setSuspended: (suspended: boolean) => void, token: symbol): void {
  let locks = activeKeyLocks.get(setSuspended);
  if (!locks) {
    locks = new Set();
    activeKeyLocks.set(setSuspended, locks);
  }
  const wasEmpty = locks.size === 0;
  locks.add(token);
  if (wasEmpty) {
    setSuspended(true);
  }
}

function releaseKeyLock(setSuspended: (suspended: boolean) => void, token: symbol): void {
  const locks = activeKeyLocks.get(setSuspended);
  if (!locks?.delete(token)) return;
  if (locks.size === 0) {
    activeKeyLocks.delete(setSuspended);
    setSuspended(false);
  }
}

/**
 * Coordinates native `<dialog>` lifecycle: modal open/close, optional backdrop-click
 * dismissal, and reference-counted suspension of global playback keyboard shortcuts.
 */
export class ModalDialog {
  private readonly dialog: DialogElementLike;
  private readonly closeOnBackdrop: boolean;
  private readonly onCloseCb?: () => void;
  private readonly setKeysSuspended: (suspended: boolean) => void;
  private readonly lockToken = Symbol('modal-dialog');
  private readonly ac = new AbortController();
  private disposed = false;

  constructor(dialog: DialogElementLike, opts: ModalDialogOptions = {}) {
    this.dialog = dialog;
    this.closeOnBackdrop = opts.closeOnBackdrop ?? true;
    this.onCloseCb = opts.onClose;
    this.setKeysSuspended = opts.setGlobalKeysSuspended ?? defaultSetGlobalKeysSuspended;

    const { signal } = this.ac;

    this.dialog.addEventListener(
      'close',
      () => {
        releaseKeyLock(this.setKeysSuspended, this.lockToken);
        if (!this.disposed) {
          this.onCloseCb?.();
        }
      },
      { signal },
    );

    if (this.closeOnBackdrop) {
      this.dialog.addEventListener(
        'click',
        (e) => {
          if (!this.disposed && e.target === this.dialog && this.dialog.open) {
            this.dialog.close();
          }
        },
        { signal },
      );
    }

    if (opts.signal) {
      if (opts.signal.aborted) {
        this.dispose();
      } else {
        opts.signal.addEventListener('abort', () => this.dispose(), { once: true, signal });
      }
    }
  }

  public get isOpen(): boolean {
    return Boolean(this.dialog.open);
  }

  public open(): void {
    if (this.disposed) return;
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    acquireKeyLock(this.setKeysSuspended, this.lockToken);
  }

  public close(): void {
    if (this.dialog.open) {
      this.dialog.close();
    }
    releaseKeyLock(this.setKeysSuspended, this.lockToken);
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ac.abort();
    if (this.dialog.open) {
      this.dialog.close();
    }
    releaseKeyLock(this.setKeysSuspended, this.lockToken);
  }
}
