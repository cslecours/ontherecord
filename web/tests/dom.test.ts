import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { emit, type MarkedPart, navigateTo, onOtrEvent, renderHeadline } from '../src/dom';

function inspectMarked(parts: MarkedPart[]): Array<string | { mark: string }> {
  return parts.map((p) => {
    if (typeof p === 'string') return p;
    assert.deepEqual([...p.strings], ['<mark>', '</mark>']);
    assert.equal(p.values.length, 1);
    assert.equal(typeof p.values[0], 'string');
    return { mark: p.values[0] as string };
  });
}

describe('renderHeadline', () => {
  it('converts balanced <mark> tags to templates while keeping other HTML as plain text', () => {
    assert.deepEqual(
      inspectMarked(renderHeadline('Hello <mark>Café</mark> & <script>evil()</script>')),
      ['Hello ', { mark: 'Café' }, ' & <script>evil()</script>'],
    );
  });

  it('keeps <mark> tags with attributes as plain text and closes unclosed <mark>', () => {
    assert.deepEqual(
      inspectMarked(renderHeadline('<mark onclick="x()">bad</mark> and <mark>unclosed')),
      ['<mark onclick="x()">bad</mark> and ', { mark: 'unclosed' }],
    );
  });

  it('keeps stray closing tags and nested <mark> tags as plain text', () => {
    assert.deepEqual(inspectMarked(renderHeadline('</mark>hello <mark>a <mark>b</mark></mark>')), [
      '</mark>hello ',
      { mark: 'a <mark>b' },
      '</mark>',
    ]);
  });

  it('normalizes uppercase <MARK> tags', () => {
    assert.deepEqual(inspectMarked(renderHeadline('test <MARK>word</MARK>!')), [
      'test ',
      { mark: 'word' },
      '!',
    ]);
  });

  it('handles empty strings and plain text with no marks', () => {
    assert.deepEqual(inspectMarked(renderHeadline('')), []);
    assert.deepEqual(inspectMarked(renderHeadline('plain text')), ['plain text']);
  });
});

describe('typed DOM events (emit / onOtrEvent / navigateTo)', () => {
  it('dispatches bubbling, composed typed CustomEvents and delivers details to onOtrEvent', () => {
    const target = new EventTarget();
    const received: Array<{ ms: number; bubbles: boolean; composed: boolean }> = [];

    const off = onOtrEvent(target, 'seek', (detail, event) => {
      received.push({ ms: detail.ms, bubbles: event.bubbles, composed: event.composed });
    });

    emit(target, 'seek', { ms: 42_000 });
    assert.deepEqual(received, [{ ms: 42_000, bubbles: true, composed: true }]);

    off();
    emit(target, 'seek', { ms: 99_000 });
    assert.equal(received.length, 1);
  });

  it('supports void-detail events, AbortSignal cleanup, and navigateTo', () => {
    const target = new EventTarget();
    const ac = new AbortController();
    const paths: string[] = [];
    let imports = 0;

    onOtrEvent(target, 'navigate', ({ path }) => paths.push(path), ac.signal);
    onOtrEvent(
      target,
      'settings-imported',
      (detail) => {
        assert.equal(detail, null);
        imports += 1;
      },
      ac.signal,
    );

    navigateTo(target, '/clips/abc');
    emit(target, 'settings-imported');
    assert.deepEqual(paths, ['/clips/abc']);
    assert.equal(imports, 1);

    ac.abort();
    navigateTo(target, '/speakers');
    emit(target, 'settings-imported');
    assert.deepEqual(paths, ['/clips/abc']);
    assert.equal(imports, 1);
  });
});
