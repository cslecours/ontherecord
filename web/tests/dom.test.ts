import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { esc, sanitizeHeadline } from '../src/dom';

describe('esc', () => {
  it('escapes HTML special characters', () => {
    assert.equal(
      esc(`<script>alert("x" & 'y')</script>`),
      '&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;',
    );
  });

  it('handles nullish and primitive values safely', () => {
    assert.equal(esc(null), '');
    assert.equal(esc(undefined), '');
    assert.equal(esc(42), '42');
  });
});

describe('sanitizeHeadline', () => {
  it('preserves balanced <mark> tags while escaping other HTML', () => {
    assert.equal(
      sanitizeHeadline('Bonjour <mark>Montréal</mark> & <script>evil()</script>'),
      'Bonjour <mark>Montréal</mark> &amp; &lt;script&gt;evil()&lt;/script&gt;',
    );
  });

  it('escapes <mark> tags with attributes and closes unclosed <mark>', () => {
    assert.equal(
      sanitizeHeadline('<mark onclick="x()">bad</mark> and <mark>unclosed'),
      '&lt;mark onclick=&quot;x()&quot;&gt;bad&lt;/mark&gt; and <mark>unclosed</mark>',
    );
  });

  it('escapes stray closing tags and nested <mark> tags', () => {
    assert.equal(
      sanitizeHeadline('</mark>hello <mark>a <mark>b</mark></mark>'),
      '&lt;/mark&gt;hello <mark>a &lt;mark&gt;b</mark>&lt;/mark&gt;',
    );
  });

  it('normalizes uppercase <MARK> tags', () => {
    assert.equal(sanitizeHeadline('test <MARK>word</MARK>!'), 'test <mark>word</mark>!');
  });
});
