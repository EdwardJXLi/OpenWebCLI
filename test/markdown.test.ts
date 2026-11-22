import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  SELECTION_CLOSE,
  SELECTION_OPEN,
  highlightAnsiSpan,
  isClickableUrl,
  renderMarkdown,
  renderMarkdownLines,
  slicePlainColumns,
  wrapDisplayWidth,
  wrapAnsiLines,
  displayWidth,
  extractLineLinkSpans,
} from '../src/tui/utils/markdown.js';
import {
  extractSelectedText,
  findClickedLink,
  getLineSelectionSpan,
  normalizeSelection,
} from '../src/tui/components/ChatView.js';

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

  it('wraps plain text by display width and preserves explicit line breaks', () => {
    assert.deepEqual(wrapDisplayWidth('abcdefghij', 4), ['abcd', 'efgh', 'ij']);
    assert.deepEqual(wrapDisplayWidth('ab\ncd', 4), ['ab', 'cd']);
    assert.deepEqual(wrapDisplayWidth('日本', 3), ['日', '本']);
    assert.deepEqual(wrapDisplayWidth('ab 日', 4), ['ab', '日']);
    assert.deepEqual(wrapDisplayWidth('hello world', 7), ['hello', 'world']);
  });

  it('fills the available width with aligned closed text and code borders', () => {
    for (const language of ['', 'text', 'md', 'ts']) {
      const lines = renderMarkdownLines(`\`\`\`${language}\n  hello\n\n  日本\n\`\`\``, 60)
        .map((line) => slicePlainColumns(line.text, 0, Infinity));
      const boxWidth = displayWidth(lines[0]!);
      assert.equal(boxWidth, 60);
      assert.ok(lines.every((line) => displayWidth(line) === boxWidth));
      assert.ok(lines[0]!.startsWith('┌') && lines[0]!.endsWith('┐'));
      assert.ok(lines.at(-1)!.startsWith('└') && lines.at(-1)!.endsWith('┘'));
      assert.ok(lines.slice(1, -1).every((line) => line.startsWith('│ ') && line.endsWith(' │')));
      assert.equal(lines[1]!.slice(2, -2).trimEnd(), '  hello');
      assert.equal(lines[2]!.slice(2, -2).trim(), '');
      assert.equal(lines[3]!.slice(2, -2).trimEnd(), '  日本');
    }
  });

  it('keeps code borders intact while wrapping Unicode, indentation, and linked URLs', () => {
    const url = 'https://example.com/long/path/to/documentation';
    const content = `    日本😀  ${url}`;
    for (const width of [20, 24, 40]) {
      const lines = renderMarkdownLines(`\`\`\`very-long-language-label-日本\n${content}\n\`\`\``, width);
      const plain = lines.map((line) => slicePlainColumns(line.text, 0, Infinity));
      assert.ok(plain.every((line) => displayWidth(line) === width));
      assert.ok(plain[0]!.endsWith('┐'));
      assert.ok(plain.at(-1)!.endsWith('┘'));
      assert.ok(plain.slice(1, -1).every((line) => line.startsWith('│ ') && line.endsWith(' │')));
      assert.equal(plain.slice(1, -1).map((line) => line.slice(2, -2).trimEnd()).join(''), content);
      const links = lines.flatMap((line) => line.links);
      assert.ok(links.length > 1);
      assert.ok(links.every((link) => link.url === url && link.startCol >= 2 && link.endCol <= width - 2));
    }
  });

  it('attaches copy buttons to the original block contents across languages and nesting', () => {
    const content = '  日本 **literal**  \n\n' + 'long content '.repeat(8);
    for (const language of ['', 'text', 'markdown', 'ts', 'very-long-language-label-日本']) {
      for (const width of [20, 60]) {
        for (const nesting of ['plain', 'quote', 'list']) {
          const block = `\`\`\`${language}\n${content}\n\`\`\``;
          const sample = nesting === 'list'
            ? '- item\n\n' + block.split('\n').map((line) => `  ${line}`).join('\n')
            : block.split('\n').map((line) => `${nesting === 'quote' ? '> ' : ''}${line}`).join('\n');
          const lines = renderMarkdownLines(sample, width);
          const buttons = lines.filter((line) => line.copyButton);
          assert.equal(buttons.length, 1, sample);
          const header = buttons[0]!;
          const button = header.copyButton!;
          assert.equal(button.content, content);
          assert.equal(slicePlainColumns(header.text, button.startCol, button.endCol), '[COPY]');
          assert.ok(displayWidth(header.text) <= width);
        }
      }
    }
    const blocks = renderMarkdownLines('```text\nfirst\n```\n\n```text\nsecond\n```', 40);
    assert.deepEqual(blocks.flatMap((line) => line.copyButton ? [line.copyButton.content] : []), ['first', 'second']);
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
      linkIndex: 0,
    });
    assert.deepEqual(lines[0]?.links[1], {
      startCol: 11,
      endCol: 37,
      url: 'https://example.com/docs',
      clickOnly: true,
    });
    assert.deepEqual(lines[0]?.links[2], {
      startCol: 41,
      endCol: 62,
      url: 'https://openwebui.com',
      linkIndex: 1,
    });
    assert.ok(lines[0]?.text.includes('\x1b]8;;https://example.com/docs\x07'));

    const codeLine = lines.find((l) => l.text.includes('curl'));
    assert.ok(codeLine);
    assert.deepEqual(codeLine.links, [
      {
        startCol: 7,
        endCol: 33,
        url: 'https://api.example.com/v1',
        linkIndex: 2,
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

  it('wraps styled Unicode text without losing text, styles, or hyperlink targets', () => {
    const label = 'A😀日本B'.repeat(5);
    const url = 'https://example.com/long/path';
    const lines = wrapAnsiLines(`\x1b[1;31m\x1b]8;;${url}\x07${label}\x1b]8;;\x07\x1b[0m`, 7);
    assert.equal(lines.map((line) => slicePlainColumns(line, 0, Infinity)).join(''), label);
    for (const line of lines) {
      assert.ok(displayWidth(line) <= 7);
      assert.equal(line.isWellFormed(), true);
      assert.ok(line.includes('\x1b[31m') || line.includes('\x1b[1;31m'));
      assert.ok(extractLineLinkSpans(line).every((span) => span.url === url));
      assert.equal((line.match(/\x1b\]8;;https:[^\x07]*\x07/g) ?? []).length,
        (line.match(/\x1b\]8;;\x07/g) ?? []).length);
    }
  });

  it('keeps long links, headings, tables, and Unicode words accessible at narrow widths', () => {
    const samples = [
      'Visit [details](https://example.com/some/really/long/path/with/an/important/suffix).',
      '# ' + 'long heading '.repeat(8),
      '| item | description |\n|---|---|\n| abc | ' + 'x'.repeat(80) + ' |',
      '**' + '😀日本'.repeat(20) + '**',
    ];
    for (const sample of samples) {
      const lines = renderMarkdownLines(sample, 30);
      assert.ok(lines.length > 1);
      assert.ok(lines.every((line) => displayWidth(line.text) <= 30), sample);
      assert.ok(lines.every((line) => line.text.isWellFormed()), sample);
    }
    const table = renderMarkdown('| item | description |\n|---|---|\n| abc | ' + 'x'.repeat(80) + ' |', 30);
    assert.equal((table.match(/x/g) ?? []).length, 80);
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

  it('slices plain columns and extracts multiline chat selections without UI gutters', () => {
    const body1 = renderMarkdownLines('Hello [Docs](https://example.com) world', 80)[0]!;
    const body2 = renderMarkdownLines('Second line', 80)[0]!;
    const lines = [
      { ansi: `  │ ${body1.text}`, gutterCols: 4 },
      { ansi: '', gutterCols: 0 },
      { ansi: `  │ ${body2.text}`, gutterCols: 4 },
    ];

    // Single-line slice across OSC 8 link
    assert.equal(slicePlainColumns(lines[0]!.ansi, 4, 14), 'Hello Docs');

    // Selection inverse highlight preserves OSC 8 and resets cleanly
    const selStyled = highlightAnsiSpan(lines[0]!.ansi, 4, 14, SELECTION_OPEN, SELECTION_CLOSE);
    assert.ok(selStyled.includes(SELECTION_OPEN));
    assert.ok(selStyled.includes(SELECTION_CLOSE));

    // Multiline selection skips the 4-col '  │ ' gutter and keeps blank gap lines
    const forward = extractSelectedText(lines, {
      anchorLine: 0,
      anchorCol: 10, // 'Docs' starts at col 4 + 6 = 10
      focusLine: 2,
      focusCol: 9, // 'Second' ends at col 4 + 5 = 9 (inclusive)
    });
    assert.equal(forward, 'Docs (https://example.com) world\n\nSecond');

    // Reversed drag (bottom-to-top, right-to-left) yields identical text
    const reversed = extractSelectedText(lines, {
      anchorLine: 2,
      anchorCol: 9,
      focusLine: 0,
      focusCol: 10,
    });
    assert.equal(reversed, forward);

    // Dragging solely inside the '  │ ' gutter selects nothing
    assert.equal(
      extractSelectedText(lines, {
        anchorLine: 0,
        anchorCol: 0,
        focusLine: 0,
        focusCol: 2,
      }),
      '',
    );

    // Verify helper normalization and span calculation
    assert.deepEqual(
      normalizeSelection({ anchorLine: 3, anchorCol: 5, focusLine: 1, focusCol: 2 }),
      { startLine: 1, startCol: 2, endLine: 3, endCol: 5 },
    );
    assert.deepEqual(
      getLineSelectionSpan({ anchorLine: 0, anchorCol: 1, focusLine: 2, focusCol: 7 }, 1, 4),
      { startCol: 4, endCol: Number.POSITIVE_INFINITY },
    );
  });
});
