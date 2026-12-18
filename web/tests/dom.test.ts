import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type MarkedPart, renderHeadline } from '../src/dom';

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
