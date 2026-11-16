export interface VisualLine {
  text: string;
  startOffset: number;
  endOffset: number;
  logicalLine: number;
  isLogicalEnd: boolean;
}

export interface CursorLocation {
  row: number;
  col: number;
  logicalLine: number;
}

export function normalizeNewlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

export function prevCodePointOffset(text: string, offset: number): number {
  if (offset <= 0) return 0;
  const clamped = Math.min(offset, text.length);
  if (clamped >= 2) {
    const low = text.charCodeAt(clamped - 1);
    const high = text.charCodeAt(clamped - 2);
    if (low >= 0xdc00 && low <= 0xdfff && high >= 0xd800 && high <= 0xdbff) {
      return clamped - 2;
    }
  }
  return clamped - 1;
}

export function nextCodePointOffset(text: string, offset: number): number {
  if (offset >= text.length) return text.length;
  const clamped = Math.max(0, offset);
  const cp = text.codePointAt(clamped);
  if (cp !== undefined && cp > 0xffff) {
    return Math.min(text.length, clamped + 2);
  }
  return Math.min(text.length, clamped + 1);
}

export function computeVisualLines(rawText: string, wrapWidth: number): VisualLine[] {
  const text = normalizeNewlines(rawText);
  const safeWidth = Math.max(4, wrapWidth);
  const parts = text.split('\n');
  const lines: VisualLine[] = [];

  let offset = 0;
  for (let logicalLine = 0; logicalLine < parts.length; logicalLine++) {
    const part = parts[logicalLine]!;
    const lineStart = offset;
    const lineEnd = lineStart + part.length;

    if (part.length === 0) {
      lines.push({
        text: '',
        startOffset: lineStart,
        endOffset: lineStart,
        logicalLine,
        isLogicalEnd: true,
      });
      offset = lineEnd + 1;
      continue;
    }

    const cps = Array.from(part);
    const cpOffsets = new Array<number>(cps.length + 1);
    let byteOffset = lineStart;
    cpOffsets[0] = byteOffset;
    for (let i = 0; i < cps.length; i++) {
      byteOffset += cps[i]!.length;
      cpOffsets[i + 1] = byteOffset;
    }

    let cpIndex = 0;
    while (cpIndex < cps.length) {
      if (cps.length - cpIndex <= safeWidth) {
        lines.push({
          text: cps.slice(cpIndex).join(''),
          startOffset: cpOffsets[cpIndex]!,
          endOffset: lineEnd,
          logicalLine,
          isLogicalEnd: true,
        });
        break;
      }

      const minBreak = cpIndex + Math.max(1, Math.floor(safeWidth / 2));
      const maxBreak = cpIndex + safeWidth - 1;
      let breakIdx = -1;
      for (let i = maxBreak; i >= minBreak; i--) {
        if (cps[i] === ' ') {
          breakIdx = i + 1;
          break;
        }
      }

      const nextCpIndex = breakIdx > cpIndex ? breakIdx : cpIndex + safeWidth;
      lines.push({
        text: cps.slice(cpIndex, nextCpIndex).join(''),
        startOffset: cpOffsets[cpIndex]!,
        endOffset: cpOffsets[nextCpIndex]!,
        logicalLine,
        isLogicalEnd: false,
      });
      cpIndex = nextCpIndex;
    }

    offset = lineEnd + 1;
  }

  return lines;
}

export function locateCursor(visualLines: VisualLine[], cursorOffset: number): CursorLocation {
  const offset = Math.max(0, cursorOffset);
  for (let row = 0; row < visualLines.length; row++) {
    const line = visualLines[row]!;
    if (offset < line.endOffset || (offset === line.endOffset && line.isLogicalEnd)) {
      const localSlice = line.text.slice(0, Math.max(0, offset - line.startOffset));
      return {
        row,
        col: Array.from(localSlice).length,
        logicalLine: line.logicalLine,
      };
    }
  }

  const lastRow = Math.max(0, visualLines.length - 1);
  const last = visualLines[lastRow];
  return {
    row: lastRow,
    col: last ? Array.from(last.text).length : 0,
    logicalLine: last ? last.logicalLine : 0,
  };
}

export function offsetAtVisualPosition(
  visualLines: VisualLine[],
  row: number,
  col: number,
): number {
  if (visualLines.length === 0) return 0;
  const safeRow = Math.max(0, Math.min(visualLines.length - 1, row));
  const line = visualLines[safeRow]!;
  const cps = Array.from(line.text);
  const maxCol = line.isLogicalEnd ? cps.length : Math.max(0, cps.length - 1);
  const safeCol = Math.max(0, Math.min(maxCol, col));
  return line.startOffset + cps.slice(0, safeCol).join('').length;
}

export function clampScrollTop(
  scrollTop: number,
  cursorRow: number,
  visibleRows: number,
  totalRows: number,
): number {
  const safeVisible = Math.max(1, visibleRows);
  const maxScroll = Math.max(0, totalRows - safeVisible);
  let next = scrollTop;
  if (cursorRow < next) {
    next = cursorRow;
  } else if (cursorRow >= next + safeVisible) {
    next = cursorRow - safeVisible + 1;
  }
  return Math.max(0, Math.min(maxScroll, next));
}
