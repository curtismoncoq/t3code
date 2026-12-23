import { describe, expect, it } from "vite-plus/test";

import {
  findMarkdownLinks,
  indentMarkdownList,
  type MarkdownBlock,
  setMarkdownBlock,
  splitWritableFolder,
} from "./floatingMarkdown";

/** `|` marks the selection's ends. */
function selected(source: string) {
  const start = source.indexOf("|");
  const end = source.lastIndexOf("|");
  return { value: source.replaceAll("|", ""), start, end: end > start ? end - 1 : start };
}

function shown({ value, start, end }: { value: string; start: number; end: number }) {
  return start === end
    ? `${value.slice(0, start)}|${value.slice(start)}`
    : `${value.slice(0, start)}|${value.slice(start, end)}|${value.slice(end)}`;
}

describe("setMarkdownBlock", () => {
  it.each<[string, MarkdownBlock, string]>([
    ["one\ntw|o\nthree", "heading2", "one\n## tw|o\nthree"],
    ["## tw|o", "heading2", "tw|o"],
    ["- [x] do|ne", "bullet", "- do|ne"],
    ["|one\n\ntwo|", "ordered", "1. |one\n\n2. two|"],
    ["  - nes|ted", "task", "  - [ ] nes|ted"],
    ["  - nes|ted", "heading1", "# nes|ted"],
    ["a|b\nc", "rule", "ab\n---\n|\nc"],
    ["let| x", "code", "```\nlet| x\n```"],
  ])("%j as %s", (source, block, expected) => {
    expect(shown(setMarkdownBlock(selected(source), block))).toBe(expected);
  });
});

describe("indentMarkdownList", () => {
  it.each<[string, "in" | "out", string]>([
    // A child must reach past its parent's marker, or Markdown reads it as a sibling.
    ["1. a\n2. b|\n3. c", "in", "1. a\n   1. b|\n2. c"],
    ["1. a\n   1. b|\n2. c", "out", "1. a\n2. b|\n3. c"],
    ["- a\n- b|\n  - c", "in", "- a\n  - b|\n    - c"],
    ["- a\n  - b\n    - c|", "out", "- a\n  - b\n  - c|"],
    ["- a|\n- b", "in", "- a|\n- b"],
    ["- a|", "out", "- a|"],
  ])("%j %s", (source, direction, expected) => {
    expect(shown(indentMarkdownList(selected(source), direction)!)).toBe(expected);
  });

  it("leaves Tab alone outside a list", () => {
    expect(indentMarkdownList(selected("te|xt"), "in")).toBeNull();
  });
});

it("finds links, images and bare URLs once each", () => {
  const text = "[a](https://a.dev/x_(y)) ![pic](img.png) https://b.dev/z. [x] (no)";
  expect(
    findMarkdownLinks(text).map(({ from, to, url, image }) => [text.slice(from, to), url, image]),
  ).toEqual([
    ["[a](https://a.dev/x_(y))", "https://a.dev/x_(y)", false],
    ["![pic](img.png)", "img.png", true],
    ["https://b.dev/z", "https://b.dev/z", false],
  ]);
});

it("saves only below a folder the server can write to", () => {
  const roots = ["/w/app", "/w/app/packages/ui", "/t3/floating-workspace"];
  expect(splitWritableFolder("/w/app/packages/ui/docs", roots)).toEqual({
    cwd: "/w/app/packages/ui",
    relativePath: "docs",
  });
  expect(splitWritableFolder("/w/app", roots)).toEqual({ cwd: "/w/app", relativePath: "" });
  expect(splitWritableFolder("/w/app-notes", roots)).toBeNull();
});
