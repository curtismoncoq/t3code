import { describe, expect, it } from "vite-plus/test";

import { resolveExternalWebLinkHref, resolvePaneLinkPlacement } from "./externalLinkContextMenu";

describe("external chat link context menu", () => {
  it.each([
    [
      "https://example.com/docs?topic=security#links",
      "https://example.com/docs?topic=security#links",
    ],
  ])("resolves the safe external web-link href for %s as %s", (href, expected) => {
    expect(resolveExternalWebLinkHref(href)).toBe(expected);
  });

  it.each([
    "javascript:alert(document.domain)",
    " \nJaVaScRiPt:alert(document.domain)",
    "/relative/path",
  ])("rejects unsafe external web-link href %s", (href) => {
    expect(resolveExternalWebLinkHref(href)).toBeNull();
  });
});

describe("pane link placement", () => {
  const click = { metaKey: false, ctrlKey: false };
  it.each([
    ["a plain click with in-app links", click, "app", "beside"],
    ["a plain click with system links", click, "system", "system"],
    ["⌘-click", { ...click, metaKey: true }, "system", "here"],
    ["Ctrl-click", { ...click, ctrlKey: true }, "app", "here"],
    ["Shift-click", { ...click, shiftKey: true }, "app", "system"],
    ["Alt-click", { ...click, altKey: true }, "app", "system"],
    ["a middle click", { ...click, button: 1 }, "app", "system"],
  ] as const)("routes %s", (_name, event, preference, expected) => {
    expect(resolvePaneLinkPlacement({ event, preference, canOpenInApp: true })).toBe(expected);
  });

  it("falls back to the system browser when the in-app browser is unavailable", () => {
    expect(
      resolvePaneLinkPlacement({
        event: { ...click, metaKey: true },
        preference: "app",
        canOpenInApp: false,
      }),
    ).toBe("system");
  });
});
