import chalk from 'chalk';
import { marked, type Token, type Tokens } from 'marked';

const SGR_OR_OSC_RE = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
const OSC8_TOKEN_RE = /\x1b\]8;;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const BARE_URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;

export interface MarkdownLinkSpan {
  startCol: number;
  endCol: number;
  url: string;
}

export interface RenderedMarkdownLine {
  text: string;
  links: MarkdownLinkSpan[];
}

export function isClickableUrl(raw: string): boolean {
  if (!raw || /[\x00-\x1f\x7f]/.test(raw)) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    );
  } catch {
    return false;
  }
}

export function wrapOsc8(text: string, url: string): string {
  if (!isClickableUrl(url) || !text) {
    return text;
  }
  return `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;
}

function charWidth(cp: number): number {
  if (cp === 0 || cp < 32 || (cp >= 0x7f && cp < 0xa0)) {
    return 0;
  }
  if (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe20 && cp <= 0xfe2f)
  ) {
    return 0;
  }
  if (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x1f300 && cp <= 0x1fbff) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  ) {
    return 2;
  }
  return 1;
}

export function displayWidth(str: string): number {
  const plain = str.replace(SGR_OR_OSC_RE, '');
  let width = 0;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    if (cp !== undefined) {
      width += charWidth(cp);
    }
  }
  return width;
}

function visibleLength(str: string): number {
  return displayWidth(str);
}

export function wrapDisplayWidth(str: string, width: number): string[] {
  const limit = Math.max(1, width);
  const lines: string[] = [];
  for (const rawLine of str.split('\n')) {
    const words = rawLine.match(/\S+\s*/g) ?? [];
    if (words.length === 0) {
      lines.push('');
      continue;
    }
    let current = '';
    let currentWidth = 0;
    const flush = () => {
      lines.push(current.trimEnd());
      current = '';
      currentWidth = 0;
    };
    for (const word of words) {
      const wordWidth = displayWidth(word);
      if (wordWidth > limit) {
        if (current) {
          flush();
        }
        let chunk = '';
        let chunkWidth = 0;
        for (const ch of word) {
          const chWidth = charWidth(ch.codePointAt(0) ?? 0);
          if (chunk && chunkWidth + chWidth > limit) {
            lines.push(chunk);
            chunk = '';
            chunkWidth = 0;
          }
          chunk += ch;
          chunkWidth += chWidth;
        }
        current = chunk;
        currentWidth = chunkWidth;
        continue;
      }
      if (current && currentWidth + wordWidth > limit) {
        flush();
      }
      current += word;
      currentWidth += wordWidth;
    }
    flush();
  }
  return lines;
}

function balanceOsc8Lines(lines: string[]): string[] {
  let activeUrl = '';
  return lines.map((line) => {
    let out = activeUrl ? `\x1b]8;;${activeUrl}\x07${line}` : line;
    OSC8_TOKEN_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = OSC8_TOKEN_RE.exec(line)) !== null) {
      activeUrl = match[1] ?? '';
    }
    if (activeUrl) {
      out += '\x1b]8;;\x07';
    }
    return out;
  });
}

export function extractLineLinkSpans(line: string): MarkdownLinkSpan[] {
  const spans: MarkdownLinkSpan[] = [];
  const tokenRe = /\x1b\[[0-9;]*m|\x1b\]8;;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
  let lastIndex = 0;
  let col = 0;
  let activeUrl = '';
  let activeStartCol = 0;

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      col += displayWidth(line.slice(lastIndex, match.index));
    }
    if (match[1] !== undefined) {
      const nextUrl = match[1];
      if (activeUrl && col > activeStartCol) {
        spans.push({ startCol: activeStartCol, endCol: col, url: activeUrl });
      }
      activeUrl = nextUrl;
      activeStartCol = col;
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    col += displayWidth(line.slice(lastIndex));
  }
  if (activeUrl && col > activeStartCol) {
    spans.push({ startCol: activeStartCol, endCol: col, url: activeUrl });
  }

  return spans;
}

export const LINK_HOVER_OPEN = '\x1b[7m';
export const LINK_HOVER_CLOSE = '\x1b[27m';
export const SELECTION_OPEN = '\x1b[7m';
export const SELECTION_CLOSE = '\x1b[27m';

export function slicePlainColumns(line: string, startCol: number, endCol: number): string {
  if (!line || endCol <= startCol) {
    return '';
  }
  const plain = line.replace(SGR_OR_OSC_RE, '');
  let col = 0;
  let out = '';
  let lastIncluded = false;
  for (const ch of plain) {
    const cp = ch.codePointAt(0);
    const w = cp !== undefined ? charWidth(cp) : 1;
    if (w === 0) {
      if (lastIncluded) {
        out += ch;
      }
      continue;
    }
    if (col >= endCol) {
      break;
    }
    if (col + w > startCol) {
      out += ch;
      lastIncluded = true;
    } else {
      lastIncluded = false;
    }
    col += w;
  }
  return out;
}

export function highlightAnsiSpan(
  line: string,
  startCol: number,
  endCol: number,
  openSeq = LINK_HOVER_OPEN,
  closeSeq = LINK_HOVER_CLOSE,
): string {
  if (!line || endCol <= startCol) {
    return line;
  }

  const tokenRe = /\x1b\[[0-9;]*m|\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)/g;
  let lastIndex = 0;
  let col = 0;
  let out = '';
  let inHighlight = false;

  const emitPlain = (segment: string) => {
    for (const ch of segment) {
      const cp = ch.codePointAt(0);
      const w = cp !== undefined ? charWidth(cp) : 1;
      if (w > 0) {
        if (!inHighlight && col + w > startCol && col < endCol) {
          out += openSeq;
          inHighlight = true;
        } else if (inHighlight && col >= endCol) {
          out += closeSeq;
          inHighlight = false;
        }
      }
      out += ch;
      col += w;
    }
  };

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      emitPlain(line.slice(lastIndex, match.index));
    }
    if (inHighlight && col >= endCol) {
      out += closeSeq;
      inHighlight = false;
    }
    const seq = match[0];
    out += seq;
    if (inHighlight && seq.startsWith('\x1b[')) {
      const params = seq.slice(2, -1).split(';');
      if (
        seq === '\x1b[m' ||
        params.includes('0') ||
        (closeSeq === '\x1b[49m' && params.includes('49')) ||
        (closeSeq === '\x1b[27m' && params.includes('27'))
      ) {
        out += openSeq;
      }
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    emitPlain(line.slice(lastIndex));
  }
  if (inHighlight) {
    out += closeSeq;
  }

  return out;
}

function trimTrailingUrlPunctuation(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = '';
  while (url.length > 0 && /[.,;:!?]$/.test(url)) {
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }
  return { url, trailing };
}

function linkifyCodeLine(line: string): string {
  BARE_URL_RE.lastIndex = 0;
  let lastIndex = 0;
  let out = '';
  let match: RegExpExecArray | null;
  while ((match = BARE_URL_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      out += chalk.green(line.slice(lastIndex, match.index));
    }
    const { url, trailing } = trimTrailingUrlPunctuation(match[0]);
    if (isClickableUrl(url)) {
      out += wrapOsc8(chalk.green.underline(url), url);
    } else {
      out += chalk.green(url);
    }
    if (trailing) {
      out += chalk.green(trailing);
    }
    lastIndex = BARE_URL_RE.lastIndex;
  }
  if (lastIndex < line.length) {
    out += chalk.green(line.slice(lastIndex));
  }
  return out || chalk.green(line);
}

function wrapLine(text: string, maxWidth: number): string[] {
  if (maxWidth <= 8) {
    return [text];
  }
  const paragraphs = text.split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    if (!para) {
      out.push('');
      continue;
    }
    const words = para.split(/(\s+)/);
    let current = '';
    for (const part of words) {
      if (visibleLength(current) + visibleLength(part) <= maxWidth) {
        current += part;
      } else if (part.trim() === '') {
        if (current) {
          out.push(current);
          current = '';
        }
      } else {
        if (current.trimEnd()) {
          out.push(current.trimEnd());
          current = '';
        }
        SGR_OR_OSC_RE.lastIndex = 0;
        if (visibleLength(part) > maxWidth && !SGR_OR_OSC_RE.test(part)) {
          let rest = part;
          while (rest.length > maxWidth) {
            out.push(rest.slice(0, maxWidth));
            rest = rest.slice(maxWidth);
          }
          current = rest;
        } else {
          current = part.trimStart();
        }
      }
    }
    if (current) {
      out.push(current);
    }
  }
  return balanceOsc8Lines(out);
}

function renderInlineTokens(tokens: Token[] | undefined): string {
  if (!tokens || tokens.length === 0) {
    return '';
  }

  return tokens
    .map((token) => {
      switch (token.type) {
        case 'text': {
          const t = token as Tokens.Text;
          return t.tokens ? renderInlineTokens(t.tokens) : t.text;
        }
        case 'strong':
          return chalk.bold(renderInlineTokens((token as Tokens.Strong).tokens));
        case 'em':
          return chalk.italic(renderInlineTokens((token as Tokens.Em).tokens));
        case 'del':
          return chalk.strikethrough(renderInlineTokens((token as Tokens.Del).tokens));
        case 'codespan': {
          const codeText = (token as Tokens.Codespan).text;
          if (isClickableUrl(codeText)) {
            return wrapOsc8(chalk.cyan.underline(`\`${codeText}\``), codeText);
          }
          return chalk.cyan(`\`${codeText}\``);
        }
        case 'link': {
          const l = token as Tokens.Link;
          const label = renderInlineTokens(l.tokens) || l.href;
          if (l.href && label !== l.href) {
            return `${wrapOsc8(chalk.underline.blue(label), l.href)} ${wrapOsc8(chalk.dim(`(${l.href})`), l.href)}`;
          }
          return wrapOsc8(chalk.underline.blue(label), l.href);
        }
        case 'image': {
          const img = token as Tokens.Image;
          const text = chalk.dim(`[image: ${img.text || img.href}]`);
          return img.href ? wrapOsc8(text, img.href) : text;
        }
        case 'br':
          return '\n';
        case 'escape':
          return (token as Tokens.Escape).text;
        default:
          return 'raw' in token ? String(token.raw) : '';
      }
    })
    .join('');
}

function renderList(token: Tokens.List, width: number, depth = 0): string[] {
  const lines: string[] = [];
  const indent = '  '.repeat(depth);

  token.items.forEach((item, idx) => {
    const bullet = token.ordered
      ? `${Number(token.start || 1) + idx}. `
      : item.task
        ? item.checked
          ? '[x] '
          : '[ ] '
        : '• ';

    const itemTokens = item.tokens ?? [];
    const inlineParts: string[] = [];
    const nestedLines: string[] = [];

    for (const child of itemTokens) {
      if (child.type === 'list') {
        nestedLines.push(...renderList(child as Tokens.List, width, depth + 1));
      } else if (child.type === 'text' || child.type === 'paragraph') {
        const sub = (child as Tokens.Text | Tokens.Paragraph).tokens;
        inlineParts.push(sub ? renderInlineTokens(sub) : (child as Tokens.Text).text);
      } else {
        nestedLines.push(...renderBlockTokens([child], Math.max(20, width - 4)));
      }
    }

    const combined = inlineParts.join(' ').trim();
    const wrapped = wrapLine(combined, Math.max(20, width - indent.length - bullet.length));
    if (wrapped.length === 0) {
      lines.push(`${indent}${chalk.yellow(bullet)}`);
    } else {
      wrapped.forEach((w, lineIdx) => {
        const prefix =
          lineIdx === 0 ? `${indent}${chalk.yellow(bullet)}` : `${indent}${' '.repeat(bullet.length)}`;
        lines.push(`${prefix}${w}`);
      });
    }
    lines.push(...nestedLines);
  });

  return lines;
}

function renderTable(token: Tokens.Table): string[] {
  const headers = token.header.map((cell) => renderInlineTokens(cell.tokens).trim());
  const rows = token.rows.map((row) =>
    row.map((cell) => renderInlineTokens(cell.tokens).trim()),
  );

  const widths = headers.map((h, i) => {
    const rowMax = rows.reduce((max, r) => Math.max(max, visibleLength(r[i] ?? '')), 0);
    return Math.max(visibleLength(h), rowMax, 3);
  });

  const padVisible = (str: string, target: number) =>
    str + ' '.repeat(Math.max(0, target - visibleLength(str)));

  const formatRow = (cols: string[]) =>
    `| ${cols.map((c, i) => padVisible(c, widths[i] ?? 3)).join(' | ')} |`;

  const sep = `|-${widths.map((w) => '-'.repeat(w)).join('-|-')}-|`;
  return [
    chalk.bold(formatRow(headers)),
    chalk.dim(sep),
    ...rows.map((r) => formatRow(r)),
  ];
}

function renderBlockTokens(tokens: Token[], width: number): string[] {
  const lines: string[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break;
      case 'heading': {
        const h = token as Tokens.Heading;
        const text = renderInlineTokens(h.tokens);
        const prefix = '#'.repeat(h.depth);
        const styled =
          h.depth === 1
            ? chalk.bold.cyan(`${prefix} ${text}`)
            : h.depth === 2
              ? chalk.bold.blue(`${prefix} ${text}`)
              : chalk.bold(`${prefix} ${text}`);
        lines.push(styled, '');
        break;
      }
      case 'paragraph': {
        const p = token as Tokens.Paragraph;
        const rendered = renderInlineTokens(p.tokens);
        lines.push(...wrapLine(rendered, width), '');
        break;
      }
      case 'code': {
        const c = token as Tokens.Code;
        const lang = c.lang ? ` ${c.lang} ` : '';
        const borderWidth = Math.max(20, width);
        lines.push(chalk.dim(`┌─${lang}${'─'.repeat(Math.max(2, borderWidth - lang.length - 2))}`));
        for (const rawCodeLine of c.text.split('\n')) {
          const wrappedCode = wrapLine(rawCodeLine, Math.max(16, borderWidth - 2));
          for (const codeLine of wrappedCode.length > 0 ? wrappedCode : ['']) {
            lines.push(`${chalk.dim('│')} ${linkifyCodeLine(codeLine)}`);
          }
        }
        lines.push(chalk.dim(`└${'─'.repeat(Math.max(2, borderWidth - 1))}`), '');
        break;
      }
      case 'blockquote': {
        const b = token as Tokens.Blockquote;
        const inner = renderBlockTokens(b.tokens, Math.max(20, width - 2));
        for (const line of inner) {
          if (line === '' && inner[inner.length - 1] === line) {
            continue;
          }
          lines.push(`${chalk.dim('▎')} ${chalk.italic(line)}`);
        }
        lines.push('');
        break;
      }
      case 'list': {
        lines.push(...renderList(token as Tokens.List, width), '');
        break;
      }
      case 'table': {
        lines.push(...renderTable(token as Tokens.Table), '');
        break;
      }
      case 'hr': {
        lines.push(chalk.dim('─'.repeat(Math.max(10, width))), '');
        break;
      }
      case 'html': {
        lines.push(chalk.dim((token as Tokens.HTML).text.trim()), '');
        break;
      }
      default: {
        if ('raw' in token && typeof token.raw === 'string') {
          lines.push(...wrapLine(token.raw.trimEnd(), width), '');
        }
      }
    }
  }

  return lines;
}

export function renderMarkdownLines(markdown: string, width = 80): RenderedMarkdownLine[] {
  if (!markdown) {
    return [];
  }
  const tokens = marked.lexer(markdown);
  const lines = renderBlockTokens(tokens, Math.max(20, width));
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.map((text) => ({
    text,
    links: extractLineLinkSpans(text),
  }));
}

export function renderMarkdown(markdown: string, width = 80): string {
  return renderMarkdownLines(markdown, width)
    .map((line) => line.text)
    .join('\n');
}
