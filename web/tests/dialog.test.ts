import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type DialogElementLike, ModalDialog } from '../src/lib/dialog';

class FakeDialogElement extends EventTarget implements DialogElementLike {
  public open = false;
  public showModalCalls = 0;
  public closeCalls = 0;

  public showModal(): void {
    this.showModalCalls += 1;
    this.open = true;
  }

  public close(): void {
    this.closeCalls += 1;
    if (!this.open) return;
    this.open = false;
    this.dispatchEvent(new Event('close'));
  }

  public clickBackdrop(): void {
    this.dispatchEvent(new Event('click'));
  }

  public clickInnerChild(): void {
    const ev = new Event('click');
    Object.defineProperty(ev, 'target', { value: new EventTarget() });
    this.dispatchEvent(ev);
  }
}

describe('ModalDialog', () => {
  it('suspends global keys on open, restores on close, and invokes onClose', () => {
    const dialog = new FakeDialogElement();
    const keyStates: boolean[] = [];
    let closeCount = 0;

    const modal = new ModalDialog(dialog, {
      setGlobalKeysSuspended: (s) => keyStates.push(s),
      onClose: () => {
        closeCount += 1;
      },
    });

    assert.equal(modal.isOpen, false);
    modal.open();
    assert.equal(modal.isOpen, true);
    assert.equal(dialog.showModalCalls, 1);
    assert.deepEqual(keyStates, [true]);

    // Calling open() while already open is idempotent.
    modal.open();
    assert.equal(dialog.showModalCalls, 1);
    assert.deepEqual(keyStates, [true]);

    modal.close();
    assert.equal(modal.isOpen, false);
    assert.equal(closeCount, 1);
    assert.deepEqual(keyStates, [true, false]);
  });

  it('closes on backdrop click by default, ignores inner clicks, and respects closeOnBackdrop=false', () => {
    const dialog = new FakeDialogElement();
    const modal = new ModalDialog(dialog, { setGlobalKeysSuspended: () => {} });

    modal.open();
    dialog.clickInnerChild();
    assert.equal(modal.isOpen, true);

    dialog.clickBackdrop();
    assert.equal(modal.isOpen, false);

    const lockedDialog = new FakeDialogElement();
    const lockedModal = new ModalDialog(lockedDialog, {
      closeOnBackdrop: false,
      setGlobalKeysSuspended: () => {},
    });
    lockedModal.open();
    lockedDialog.clickBackdrop();
    assert.equal(lockedModal.isOpen, true);
    lockedModal.close();
  });

  it('reference-counts global key suspension across overlapping dialogs', () => {
    const firstEl = new FakeDialogElement();
    const secondEl = new FakeDialogElement();
    const keyStates: boolean[] = [];
    const setSuspended = (s: boolean) => keyStates.push(s);

    const first = new ModalDialog(firstEl, { setGlobalKeysSuspended: setSuspended });
    const second = new ModalDialog(secondEl, { setGlobalKeysSuspended: setSuspended });

    first.open();
    second.open();
    assert.deepEqual(keyStates, [true]);

    // Closing the first dialog while the second is still open keeps keys suspended.
    first.close();
    assert.deepEqual(keyStates, [true]);

    // Closing the last open dialog restores keys.
    second.close();
    assert.deepEqual(keyStates, [true, false]);
  });

  it('releases key lock and detaches listeners on dispose() or AbortSignal abort', () => {
    const dialog = new FakeDialogElement();
    const ac = new AbortController();
    const keyStates: boolean[] = [];
    let closeCount = 0;

    const modal = new ModalDialog(dialog, {
      setGlobalKeysSuspended: (s) => keyStates.push(s),
      onClose: () => {
        closeCount += 1;
      },
      signal: ac.signal,
    });

    modal.open();
    assert.deepEqual(keyStates, [true]);

    ac.abort();
    assert.equal(modal.isOpen, false);
    assert.equal(closeCount, 0);
    assert.deepEqual(keyStates, [true, false]);

    // Opening after dispose is a safe no-op.
    modal.open();
    assert.equal(modal.isOpen, false);
    assert.deepEqual(keyStates, [true, false]);
  });
});
