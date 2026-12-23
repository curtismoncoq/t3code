export type MarkdownBlock =
  | "paragraph"
  | "heading1"
  | "heading2"
  | "heading3"
  | "bullet"
  | "ordered"
  | "task"
  | "quote"
  | "code"
  | "rule";

export interface MarkdownEdit {
  readonly value: string;
  readonly start: number;
  readonly end: number;
}

interface ListLine {
  readonly indent: string;
  readonly marker: string;
  readonly prefix: string;
}

const BLOCK_PREFIX =
  /^([ \t]*)(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+\[[ xX]\](?:[ \t]+|$)|[-*+][ \t]+|\d{1,9}[.)][ \t]+)?/;
const LIST_BLOCKS: ReadonlySet<MarkdownBlock> = new Set(["bullet", "ordered", "task"]);

function lineStartOf(value: string, offset: number): number {
  return value.lastIndexOf("\n", offset - 1) + 1;
}

function lineEndOf(value: string, offset: number): number {
  const end = value.indexOf("\n", offset);
  return end === -1 ? value.length : end;
}

/** The kind of block a Markdown line starts. */
function markdownBlockOf(line: string): MarkdownBlock {
  const prefix = BLOCK_PREFIX.exec(line)?.[2] ?? "";
  if (/^#{1,3}[ \t]/.test(prefix)) {
    return `heading${prefix.trimEnd().length as 1 | 2 | 3}`;
  }
  if (prefix.startsWith(">")) return "quote";
  if (/^[-*+][ \t]+\[/.test(prefix)) return "task";
  if (/^[-*+]/.test(prefix)) return "bullet";
  if (/^\d/.test(prefix)) return "ordered";
  return "paragraph";
}

/** Rewrites whole lines and keeps the selection on the text it was on. */
function replaceLines(
  { value, start, end }: MarkdownEdit,
  rewrite: (lines: readonly string[]) => readonly string[],
): MarkdownEdit {
  const from = lineStartOf(value, start);
  const to = lineEndOf(value, end);
  const lines = value.slice(from, to).split("\n");
  const next = rewrite(lines);
  // Prefixes change at the start of a line, so an offset keeps its distance to the line's end.
  const move = (offset: number) => {
    let oldStart = from;
    let newStart = from;
    for (const [index, line] of lines.entries()) {
      const rewritten = next[index] ?? "";
      if (offset <= oldStart + line.length) {
        return newStart + Math.max(0, rewritten.length - (oldStart + line.length - offset));
      }
      oldStart += line.length + 1;
      newStart += rewritten.length + 1;
    }
    return newStart;
  };
  return {
    value: value.slice(0, from) + next.join("\n") + value.slice(to),
    start: move(start),
    end: move(end),
  };
}

/** Turns the selected lines into `block`, or back into paragraphs when they already are one. */
export function setMarkdownBlock(edit: MarkdownEdit, block: MarkdownBlock): MarkdownEdit {
  const { value, start, end } = edit;
  if (block === "rule") {
    const at = lineEndOf(value, end);
    const emptyLine = lineStartOf(value, end) === at;
    const inserted = `${emptyLine ? "" : "\n"}---\n`;
    const caret = at + inserted.length;
    return {
      value: value.slice(0, at) + inserted + value.slice(at),
      start: caret,
      end: caret,
    };
  }
  if (block === "code") {
    const from = lineStartOf(value, start);
    const to = lineEndOf(value, end);
    return {
      value: `${value.slice(0, from)}\`\`\`\n${value.slice(from, to)}\n\`\`\`${value.slice(to)}`,
      start: start + 4,
      end: end + 4,
    };
  }
  return replaceLines(edit, (lines) => {
    const single = lines.length === 1;
    const skips = (line: string) => !single && line.trim() === "";
    const target =
      block !== "paragraph" && lines.every((line) => skips(line) || markdownBlockOf(line) === block)
        ? "paragraph"
        : block;
    let number = 0;
    return lines.map((line) => {
      if (skips(line)) return line;
      const match = BLOCK_PREFIX.exec(line)!;
      const text = line.slice(match[0].length);
      const indent =
        LIST_BLOCKS.has(target) && LIST_BLOCKS.has(markdownBlockOf(line)) ? match[1]! : "";
      number += 1;
      switch (target) {
        case "heading1":
          return `# ${text}`;
        case "heading2":
          return `## ${text}`;
        case "heading3":
          return `### ${text}`;
        case "bullet":
          return `${indent}- ${text}`;
        case "ordered":
          return `${indent}${number}. ${text}`;
        case "task":
          return `${indent}- [ ] ${text}`;
        case "quote":
          return `> ${text}`;
        default:
          return text;
      }
    });
  });
}

function parseListLine(line: string): ListLine | null {
  const match = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+/.exec(line);
  return match ? { indent: match[1]!, marker: match[2]!, prefix: match[0] } : null;
}

/** Numbers every ordered level in sequence; a nested level starts at 1. */
function renumberList(lines: string[], from: number, to: number): void {
  const levels: { indent: number; marker: string }[] = [];
  for (let index = from; index <= to; index += 1) {
    const item = parseListLine(lines[index]!)!;
    while (levels.length > 0 && levels.at(-1)!.indent > item.indent.length) levels.pop();
    const level = levels.at(-1)?.indent === item.indent.length ? levels.at(-1)! : null;
    let marker = item.marker;
    if (/^\d/.test(marker)) {
      const previous = level && /^\d/.test(level.marker) ? Number.parseInt(level.marker, 10) : null;
      const number =
        previous !== null ? previous + 1 : levels.length === 0 ? Number.parseInt(marker, 10) : 1;
      marker = `${number}${marker.slice(-1)}`;
      lines[index] =
        item.indent + marker + lines[index]!.slice(item.indent.length + item.marker.length);
    }
    if (level) level.marker = marker;
    else levels.push({ indent: item.indent.length, marker });
  }
}

/** Nests the list items the selection touches one level deeper or shallower; null outside a list. */
export function indentMarkdownList(
  { value, start, end }: MarkdownEdit,
  direction: "in" | "out",
): MarkdownEdit | null {
  const lineOf = (offset: number) => value.slice(0, offset).split("\n").length - 1;
  const lines = value.split("\n");
  const first = lineOf(start);
  const last = lineOf(end);
  const firstItem = parseListLine(lines[first]!);
  if (!firstItem || !parseListLine(lines[last]!)) return null;

  let above: ListLine | null = null;
  for (let index = first - 1; index >= 0; index -= 1) {
    const item = parseListLine(lines[index]!);
    if (!item) break;
    if (
      direction === "in"
        ? item.indent.length <= firstItem.indent.length
        : item.indent.length < firstItem.indent.length
    ) {
      above = item;
      break;
    }
  }
  const unchanged = { value, start, end };
  let shift: number;
  if (direction === "in") {
    // The first item of a level has no sibling to nest under.
    if (!above || above.indent.length < firstItem.indent.length) return unchanged;
    shift = above.marker.length + 1;
  } else {
    if (firstItem.indent.length === 0) return unchanged;
    shift = (above?.indent.length ?? 0) - firstItem.indent.length;
  }

  // Items nested under the moved ones move with them.
  let through = last;
  const depth = parseListLine(lines[last]!)!.indent.length;
  while (through + 1 < lines.length) {
    const item = parseListLine(lines[through + 1]!);
    if (!item || item.indent.length <= depth) break;
    through += 1;
  }
  const next = [...lines];
  for (let index = first; index <= through; index += 1) {
    const item = parseListLine(lines[index]!);
    if (!item) return unchanged;
    const indent = Math.max(0, item.indent.length + shift);
    next[index] = " ".repeat(indent) + lines[index]!.slice(item.indent.length);
  }
  let runStart = first;
  while (runStart > 0 && parseListLine(lines[runStart - 1]!)) runStart -= 1;
  let runEnd = through;
  while (runEnd + 1 < lines.length && parseListLine(lines[runEnd + 1]!)) runEnd += 1;
  renumberList(next, runStart, runEnd);

  const move = (offset: number) => {
    const index = lineOf(offset);
    const fromEnd = lines.slice(0, index + 1).join("\n").length - offset;
    return next.slice(0, index + 1).join("\n").length - fromEnd;
  };
  return { value: next.join("\n"), start: move(start), end: move(end) };
}

export interface MarkdownLink {
  readonly from: number;
  readonly to: number;
  /** Where the visible label sits; for an image, its alt text. */
  readonly labelFrom: number;
  readonly labelTo: number;
  readonly url: string;
  readonly image: boolean;
}

const LINK =
  /(!?)\[((?:\\.|[^\]\\\n])*)\]\(<?([^()\s<>]+(?:\([^()\s]*\)[^()\s<>]*)*)>?(?:[ \t]+"[^"\n]*")?\)/g;
const BARE_URL = /https?:\/\/[^\s<>()[\]"'`]+[^\s<>()[\]"'`.,;:!?]/g;

export function findMarkdownLinks(text: string): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  for (const match of text.matchAll(LINK)) {
    const image = match[1] === "!";
    const labelFrom = match.index + match[1]!.length + 1;
    links.push({
      from: match.index,
      to: match.index + match[0].length,
      labelFrom,
      labelTo: labelFrom + match[2]!.length,
      url: match[3]!,
      image,
    });
  }
  for (const match of text.matchAll(BARE_URL)) {
    const from = match.index;
    const to = from + match[0].length;
    if (links.some((link) => from < link.to && to > link.from)) continue;
    links.push({ from, to, labelFrom: from, labelTo: to, url: match[0], image: false });
  }
  return links.toSorted((left, right) => left.from - right.from);
}

/** Splits a folder into the longest writable root that holds it and the path below that root. */
export function splitWritableFolder(
  folder: string,
  roots: readonly string[],
): { readonly cwd: string; readonly relativePath: string } | null {
  const cwd = roots
    .filter((root) => folder === root || /^[\\/]/.test(folder.slice(root.length)))
    .filter((root) => folder.startsWith(root))
    .toSorted((left, right) => right.length - left.length)[0];
  if (cwd === undefined) return null;
  const separators = /^[\\/]+|[\\/]+$/g;
  return { cwd, relativePath: folder.slice(cwd.length).replace(separators, "") };
}
