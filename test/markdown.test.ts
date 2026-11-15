import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/tui/utils/markdown.js';

describe('markdown renderer', () => {
  it('renders headings, lists, and code blocks cleanly', () => {
    const sample = [
      '# Title',
      '',
      'Hello **world** with `code`.',
      '',
      '- First item',
      '- Second item',
      '',
      '```ts',
      'const x = 1;',
      '```',
    ].join('\n');

    const rendered = renderMarkdown(sample, 70);
    assert.ok(rendered.includes('# Title'));
    assert.ok(rendered.includes('world'));
    assert.ok(rendered.includes('First item'));
    assert.ok(rendered.includes('const x = 1;'));
  });
});
