import chalk from 'chalk';
import { marked, type Token, type Tokens } from 'marked';

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function visibleLength(str: string): number {
  return str.replace(ANSI_RE, '').length;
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
        if (visibleLength(part) > maxWidth && !ANSI_RE.test(part)) {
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
  return out;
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
        case 'codespan':
          return chalk.cyan(`\`${(token as Tokens.Codespan).text}\``);
        case 'link': {
          const l = token as Tokens.Link;
          const label = renderInlineTokens(l.tokens) || l.href;
          return l.href && label !== l.href
            ? `${chalk.underline.blue(label)} ${chalk.dim(`(${l.href})`)}`
            : chalk.underline.blue(label);
        }
        case 'image': {
          const img = token as Tokens.Image;
          return chalk.dim(`[image: ${img.text || img.href}]`);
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
            lines.push(`${chalk.dim('│')} ${chalk.green(codeLine)}`);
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

export function renderMarkdown(markdown: string, width = 80): string {
  if (!markdown) {
    return '';
  }
  const tokens = marked.lexer(markdown);
  const lines = renderBlockTokens(tokens, Math.max(20, width));
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.join('\n');
}
