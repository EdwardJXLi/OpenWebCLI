import chalk from 'chalk';
import { marked, type Token, type Tokens } from 'marked';

const SGR_OR_OSC_RE = /\x1b\[[0-9;]*m|\x1b\]8;(?:id=(\d+|click-only))?;([^\x07\x1b]*)(?:\x07|\x1b\\)/g;
const ANSI_OR_CHAR_RE = new RegExp(String.raw`${SGR_OR_OSC_RE.source}|[\s\S]`, 'gu');
const BARE_URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;

export interface MarkdownLinkSpan {
  startCol: number;
  endCol: number;
  url: string;
  linkIndex?: number;
  clickOnly?: true;
}

export interface RenderedMarkdownLine {
  text: string;
  links: MarkdownLinkSpan[];
  copyButton?: MarkdownCopyButton;
}

export interface MarkdownCopyButton {
  startCol: number;
  endCol: number;
  content: string;
}

type MarkdownBlockLine = string | Pick<RenderedMarkdownLine, 'text' | 'copyButton'>;
type RenderLink = (text: string, url: string, urlLabel?: string) => string;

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

export function wrapOsc8(text: string, url: string, linkId?: number | 'click-only'): string {
  if (!isClickableUrl(url) || !text) {
    return text;
  }
  const params = linkId === undefined ? '' : `id=${linkId}`;
  return `\x1b]8;${params};${url}\x07${text}\x1b]8;;\x07`;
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

export function wrapAnsiLines(text: string, width: number): string[] {
  const limit = Math.max(2, width);
  const lines: string[] = [];
  const styles = new Map<string, string>();
  let linkOpen = '';
  let line = '';
  let columns = 0;
  const flush = () => {
    lines.push(line + (linkOpen ? '\x1b]8;;\x07' : '') + (styles.size ? '\x1b[0m' : ''));
    line = [...styles.values()].join('') + linkOpen;
    columns = 0;
  };
  for (const match of text.matchAll(ANSI_OR_CHAR_RE)) {
    const token = match[0];
    if (match[2] !== undefined) {
      linkOpen = match[2] ? token : '';
      line += token;
    } else if (token.startsWith('\x1b[')) {
      const codes = token.slice(2, -1).split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i]!;
        if (code === 0) {
          styles.clear();
          continue;
        }
        if (code === 22) {
          styles.delete('bold');
          styles.delete('dim');
          continue;
        }
        const category = code === 1 ? 'bold' : code === 2 ? 'dim'
          : code === 3 || code === 23 ? 'italic'
          : code === 4 || code === 24 ? 'underline'
          : code === 7 || code === 27 ? 'inverse'
          : code === 9 || code === 29 ? 'strike'
          : (code >= 30 && code <= 39) || (code >= 90 && code <= 97) ? 'foreground'
          : (code >= 40 && code <= 49) || (code >= 100 && code <= 107) ? 'background'
          : String(code);
        if ([22, 23, 24, 27, 29, 39, 49].includes(code)) {
          styles.delete(category);
        } else {
          const count = code === 38 || code === 48 ? (codes[i + 1] === 2 ? 5 : 3) : 1;
          const value = codes.slice(i, i + count).join(';');
          styles.set(category, `\x1b[${value}m`);
          i += count - 1;
        }
      }
      line += token;
    } else if (token === '\n') {
      flush();
    } else {
      const tokenWidth = displayWidth(token);
      if (columns > 0 && columns + tokenWidth > limit) flush();
      line += token;
      columns += tokenWidth;
    }
  }
  lines.push(line + (linkOpen ? '\x1b]8;;\x07' : '') + (styles.size ? '\x1b[0m' : ''));
  return lines;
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

export function extractLineLinkSpans(line: string): MarkdownLinkSpan[] {
  const spans: MarkdownLinkSpan[] = [];
  const tokenRe = new RegExp(SGR_OR_OSC_RE);
  let lastIndex = 0;
  let col = 0;
  let activeUrl = '';
  let linkId: string | undefined;
  let activeStartCol = 0;
  const finishSpan = () => {
    if (activeUrl && col > activeStartCol) {
      spans.push({
        startCol: activeStartCol,
        endCol: col,
        url: activeUrl,
        ...(linkId === 'click-only'
          ? { clickOnly: true }
          : linkId === undefined ? {} : { linkIndex: Number(linkId) }),
      });
    }
  };

  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      col += displayWidth(line.slice(lastIndex, match.index));
    }
    if (match[2] !== undefined) {
      finishSpan();
      activeUrl = match[2];
      linkId = match[1];
      activeStartCol = col;
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    col += displayWidth(line.slice(lastIndex));
  }
  finishSpan();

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

  const tokenRe = new RegExp(SGR_OR_OSC_RE);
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

function linkifyCodeLine(line: string, renderLink: RenderLink): string {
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
      out += renderLink(chalk.green.underline(url), url);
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
        current = part.trimStart();
      }
    }
    if (current) {
      out.push(current);
    }
  }
  return wrapAnsiLines(out.join('\n'), maxWidth);
}

function renderInlineTokens(tokens: Token[] | undefined, renderLink: RenderLink): string {
  if (!tokens || tokens.length === 0) {
    return '';
  }

  return tokens
    .map((token) => {
      switch (token.type) {
        case 'text': {
          const t = token as Tokens.Text;
          return t.tokens ? renderInlineTokens(t.tokens, renderLink) : t.text;
        }
        case 'strong':
          return chalk.bold(renderInlineTokens((token as Tokens.Strong).tokens, renderLink));
        case 'em':
          return chalk.italic(renderInlineTokens((token as Tokens.Em).tokens, renderLink));
        case 'del':
          return chalk.strikethrough(renderInlineTokens((token as Tokens.Del).tokens, renderLink));
        case 'codespan': {
          const codeText = (token as Tokens.Codespan).text;
          if (isClickableUrl(codeText)) {
            return renderLink(chalk.cyan.underline(`\`${codeText}\``), codeText);
          }
          return chalk.cyan(`\`${codeText}\``);
        }
        case 'link': {
          const l = token as Tokens.Link;
          const label = renderInlineTokens(l.tokens, renderLink) || l.href;
          if (l.href && label !== l.href) {
            return renderLink(chalk.underline.blue(label), l.href, chalk.dim(`(${l.href})`));
          }
          return renderLink(chalk.underline.blue(label), l.href);
        }
        case 'image': {
          const img = token as Tokens.Image;
          const text = chalk.dim(`[image: ${img.text || img.href}]`);
          return img.href ? renderLink(text, img.href) : text;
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

function renderList(token: Tokens.List, width: number, renderLink: RenderLink, depth = 0): MarkdownBlockLine[] {
  const lines: MarkdownBlockLine[] = [];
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
    const nestedLines: MarkdownBlockLine[] = [];

    for (const child of itemTokens) {
      if (child.type === 'list') {
        nestedLines.push(...renderList(child as Tokens.List, width, renderLink, depth + 1));
      } else if (child.type === 'text' || child.type === 'paragraph') {
        const sub = (child as Tokens.Text | Tokens.Paragraph).tokens;
        inlineParts.push(sub ? renderInlineTokens(sub, renderLink) : (child as Tokens.Text).text);
      } else {
        nestedLines.push(...renderBlockTokens([child], Math.max(20, width - 4), renderLink));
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

function renderTable(token: Tokens.Table, width: number, renderLink: RenderLink): string[] {
  const headers = token.header.map((cell) => renderInlineTokens(cell.tokens, renderLink).trim());
  const rows = token.rows.map((row) =>
    row.map((cell) => renderInlineTokens(cell.tokens, renderLink).trim()),
  );

  const naturalWidths = headers.map((h, i) => {
    const rowMax = rows.reduce((max, r) => Math.max(max, visibleLength(r[i] ?? '')), 0);
    return Math.max(visibleLength(h), rowMax, 3);
  });

  const available = width - headers.length * 3 - 1;
  if (available < headers.length * 2) {
    return rows.flatMap((row) => [
      ...row.flatMap((cell, i) => wrapLine(`${headers[i]}: ${cell}`, width)), '',
    ]);
  }
  const widths = naturalWidths.map(() => 2);
  let remaining = available - widths.length * 2;
  while (remaining > 0) {
    let grew = false;
    for (let i = 0; i < widths.length && remaining > 0; i++) {
      if (widths[i]! < naturalWidths[i]!) {
        widths[i]! += 1;
        remaining -= 1;
        grew = true;
      }
    }
    if (!grew) break;
  }

  const padVisible = (str: string, target: number) =>
    str + ' '.repeat(Math.max(0, target - visibleLength(str)));

  const formatRow = (cols: string[]) => {
    const cells = cols.map((cell, i) => wrapAnsiLines(cell, widths[i] ?? 1));
    const height = Math.max(...cells.map((cell) => cell.length));
    return Array.from({ length: height }, (_, row) =>
      `| ${cells.map((cell, i) => padVisible(cell[row] ?? '', widths[i] ?? 1)).join(' | ')} |`);
  };

  const sep = `|-${widths.map((w) => '-'.repeat(w)).join('-|-')}-|`;
  return [
    ...formatRow(headers).map((row) => chalk.bold(row)),
    chalk.dim(sep),
    ...rows.flatMap(formatRow),
  ];
}

function renderBlockTokens(tokens: Token[], width: number, renderLink: RenderLink): MarkdownBlockLine[] {
  const lines: MarkdownBlockLine[] = [];

  for (const token of tokens) {
    switch (token.type) {
      case 'space':
        break;
      case 'heading': {
        const h = token as Tokens.Heading;
        const text = renderInlineTokens(h.tokens, renderLink);
        const prefix = '#'.repeat(h.depth);
        const styled =
          h.depth === 1
            ? chalk.bold.cyan(`${prefix} ${text}`)
            : h.depth === 2
              ? chalk.bold.blue(`${prefix} ${text}`)
              : chalk.bold(`${prefix} ${text}`);
        lines.push(...wrapLine(styled, width), '');
        break;
      }
      case 'paragraph': {
        const p = token as Tokens.Paragraph;
        const rendered = renderInlineTokens(p.tokens, renderLink);
        lines.push(...wrapLine(rendered, width), '');
        break;
      }
      case 'code': {
        const c = token as Tokens.Code;
        const codeLines = c.text.split('\n');
        const language = c.lang ? ` ${c.lang} ` : '';
        const borderWidth = width;
        const buttonLabel = '[COPY]';
        const lang = wrapAnsiLines(language, borderWidth - buttonLabel.length - 5)[0]!;
        const rule = '─'.repeat(borderWidth - displayWidth(lang) - buttonLabel.length - 4);
        const codeWidth = borderWidth - 4;
        lines.push({
          text: `${chalk.dim(`┌─${lang}${rule}`)}${chalk.bold(buttonLabel)}${chalk.dim('─┐')}`,
          copyButton: {
            startCol: borderWidth - buttonLabel.length - 2,
            endCol: borderWidth - 2,
            content: c.text,
          },
        });
        for (const rawCodeLine of codeLines) {
          for (const codeLine of wrapAnsiLines(linkifyCodeLine(rawCodeLine, renderLink), codeWidth)) {
            const padding = ' '.repeat(Math.max(0, codeWidth - displayWidth(codeLine)));
            lines.push(`${chalk.dim('│')} ${codeLine}${padding} ${chalk.dim('│')}`);
          }
        }
        lines.push(chalk.dim(`└${'─'.repeat(borderWidth - 2)}┘`), '');
        break;
      }
      case 'blockquote': {
        const b = token as Tokens.Blockquote;
        const inner = renderBlockTokens(b.tokens, Math.max(20, width - 2), renderLink);
        for (const line of inner) {
          if (line === '' && inner[inner.length - 1] === line) {
            continue;
          }
          const rendered = typeof line === 'string' ? { text: line } : line;
          lines.push({
            text: `${chalk.dim('▎')} ${chalk.italic(rendered.text)}`,
            copyButton: rendered.copyButton ? {
              ...rendered.copyButton,
              startCol: rendered.copyButton.startCol + 2,
              endCol: rendered.copyButton.endCol + 2,
            } : undefined,
          });
        }
        lines.push('');
        break;
      }
      case 'list': {
        lines.push(...renderList(token as Tokens.List, width, renderLink), '');
        break;
      }
      case 'table': {
        lines.push(...renderTable(token as Tokens.Table, width, renderLink), '');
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
  // Carry link identities and click targets through wrapping.
  let nextLinkIndex = 0;
  const renderLink: RenderLink = (text, url, urlLabel) => {
    const linkIndex = nextLinkIndex++;
    const label = wrapOsc8(text, url, linkIndex);
    return urlLabel === undefined ? label : `${label} ${wrapOsc8(urlLabel, url, 'click-only')}`;
  };
  const lines = renderBlockTokens(tokens, Math.max(20, width), renderLink);
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.flatMap((line) => {
    const rendered = typeof line === 'string' ? { text: line } : line;
    let offset = 0;
    return wrapAnsiLines(rendered.text, Math.max(20, width)).map((text) => {
      const endCol = offset + displayWidth(text);
      const button = rendered.copyButton;
      const copyButton = button && button.startCol >= offset && button.endCol <= endCol ? {
        ...button,
        startCol: button.startCol - offset,
        endCol: button.endCol - offset,
      } : undefined;
      offset = endCol;
      return {
        text: text.replace(/\x1b\]8;id=(?:\d+|click-only);/g, '\x1b]8;;'),
        links: extractLineLinkSpans(text),
        copyButton,
      };
    });
  });
}

export function renderMarkdown(markdown: string, width = 80): string {
  return renderMarkdownLines(markdown, width)
    .map((line) => line.text)
    .join('\n');
}
