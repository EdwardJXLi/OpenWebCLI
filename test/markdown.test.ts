import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  highlightAnsiSpan,
  isClickableUrl,
  renderMarkdown,
  renderMarkdownLines,
} from '../src/tui/utils/markdown.js';
import { findClickedLink } from '../src/tui/components/ChatView.js';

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

  it('extracts accurate link spans and OSC 8 sequences for markdown and code URLs', () => {
    const sample = [
      'Visit [Docs](https://example.com/docs) or https://openwebui.com',
      '',
      '```bash',
      'curl https://api.example.com/v1.',
      '```',
    ].join('\n');

    const lines = renderMarkdownLines(sample, 80);
    assert.equal(lines[0]?.links.length, 3);
    assert.deepEqual(lines[0]?.links[0], {
      startCol: 6,
      endCol: 10,
      url: 'https://example.com/docs',
    });
    assert.deepEqual(lines[0]?.links[1], {
      startCol: 11,
      endCol: 37,
      url: 'https://example.com/docs',
    });
    assert.deepEqual(lines[0]?.links[2], {
      startCol: 41,
      endCol: 62,
      url: 'https://openwebui.com',
    });
    assert.ok(lines[0]?.text.includes('\x1b]8;;https://example.com/docs\x07'));

    const codeLine = lines.find((l) => l.text.includes('curl'));
    assert.ok(codeLine);
    assert.deepEqual(codeLine.links, [
      {
        startCol: 7,
        endCol: 33,
        url: 'https://api.example.com/v1',
      },
    ]);
  });

  it('balances OSC 8 hyperlinks across wrapped lines', () => {
    const sample = 'See [very long documentation link](https://example.com/guide)';
    const lines = renderMarkdownLines(sample, 24);
    assert.ok(lines.length >= 2);
    assert.ok(lines[0]?.links.some((l) => l.url === 'https://example.com/guide'));
    assert.ok(lines[1]?.links.some((l) => l.url === 'https://example.com/guide'));
    for (const line of lines) {
      const opens = (line.text.match(/\x1b\]8;;https:\/\/[^\x07]+\x07/g) ?? []).length;
      const closes = (line.text.match(/\x1b\]8;;\x07/g) ?? []).length;
      assert.equal(opens, closes);
    }
  });

  it('validates external URLs and hit-tests ChatView click coordinates', () => {
    assert.equal(isClickableUrl('https://example.com'), true);
    assert.equal(isClickableUrl('http://localhost:3000'), true);
    assert.equal(isClickableUrl('mailto:test@example.com'), true);
    assert.equal(isClickableUrl('javascript:alert(1)'), false);
    assert.equal(isClickableUrl('/relative/path'), false);
    assert.equal(isClickableUrl('https://bad\x07url.com'), false);

    const mdLine = renderMarkdownLines('Click https://example.com here', 60)[0]!;
    const renderedLine = {
      links: mdLine.links.map((s) => ({
        startCol: s.startCol + 4,
        endCol: s.endCol + 4,
        url: s.url,
      })),
    };
    // Border (1) + padding (1) + "  │ " (4) + "Click " (6) = localX 12
    assert.equal(findClickedLink(renderedLine, 11), undefined);
    assert.equal(findClickedLink(renderedLine, 12)?.url, 'https://example.com');
    assert.equal(findClickedLink(renderedLine, 30)?.url, 'https://example.com');
    assert.equal(findClickedLink(renderedLine, 31), undefined);
  });

  it('applies hover background highlight cleanly without breaking OSC 8 or SGR spans', () => {
    const mdLine = renderMarkdownLines('Visit [Docs](https://example.com) now', 80)[0]!;
    const link = mdLine.links[0]!;
    const highlighted = highlightAnsiSpan(mdLine.text, link.startCol, link.endCol);
    assert.ok(highlighted.includes('\x1b[7m'));
    assert.ok(highlighted.includes('\x1b[27m'));
    assert.ok(highlighted.includes('\x1b]8;;https://example.com\x07'));
    assert.deepEqual(
      renderMarkdownLines('Visit [Docs](https://example.com) now', 80)[0]!.links,
      [link, mdLine.links[1]!],
    );
    // Stripping ANSI/OSC 8 leaves exact original visible text
    const stripped = highlighted.replace(/\x1b\[[0-9;]*m|\x1b\]8;;[^\x07]*\x07/g, '');
    assert.equal(stripped, 'Visit Docs (https://example.com) now');
  });
});
