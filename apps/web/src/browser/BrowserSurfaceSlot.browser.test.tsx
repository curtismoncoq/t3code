import "~/index.css";

import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { RightPanelSheet } from "../components/RightPanelSheet";
import { BrowserSurfaceLayoutContext, BrowserSurfaceSlot } from "./BrowserSurfaceSlot";
import { browserSurfaceElementId, useBrowserSurfaceStore } from "./browserSurfaceStore";

it("presents a webview in the right panel sheet above the sheet, and its overlays above the webview", async () => {
  const onFind = vi.fn();
  const onClose = vi.fn();
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      <BrowserSurfaceSlot tabId="sheet-tab" visible className="h-40 w-40">
        <button type="button" className="pointer-events-auto" onClick={onFind}>
          Find in page
        </button>
      </BrowserSurfaceSlot>
    </RightPanelSheet>,
  );
  const sheet = document.querySelector('[data-slot="sheet-viewport"]');
  const sheetZIndex = Number(getComputedStyle(sheet!).zIndex);
  const webviewZIndex = useBrowserSurfaceStore.getState().byTabId["sheet-tab"]?.zIndex ?? 0;

  expect(sheetZIndex).toBe(46);
  expect(webviewZIndex).toBeGreaterThan(sheetZIndex);
  // The sheet aria-hides the webview's fixed layer, so the slot must own it for screen readers.
  expect(sheet!.querySelector("[data-browser-surface-slot]")?.getAttribute("aria-owns")).toBe(
    browserSurfaceElementId("sheet-tab"),
  );

  const find = page.getByRole("button", { name: "Find in page" });
  await expect.element(find).toBeVisible();
  const layer = find.element().closest<HTMLElement>("[data-browser-surface-overlay]");
  expect(Number(layer && getComputedStyle(layer).zIndex)).toBeGreaterThan(webviewZIndex);

  await find.click();
  expect(onFind).toHaveBeenCalledOnce();
  expect(onClose).not.toHaveBeenCalled();
});

// Mirrors ThreadPanes: panes are keyed siblings, so a swap only rewrites their offsets.
function SwappablePanes({ swapped, vertical }: { swapped: boolean; vertical: boolean }) {
  return (
    <div className="relative h-[200px] w-[400px]">
      {["browser", "agent"].map((pane) => {
        const offset = (pane === "browser") === swapped ? 50 : 0;
        const bounds = vertical
          ? { left: 0, top: offset, width: 100, height: 50 }
          : { left: offset, top: 0, width: 50, height: 100 };
        return (
          <div
            key={pane}
            className="absolute"
            style={{
              left: bounds.left + "%",
              top: bounds.top + "%",
              width: bounds.width + "%",
              height: bounds.height + "%",
            }}
          >
            <BrowserSurfaceLayoutContext value={Object.values(bounds).join(":")}>
              {pane === "browser" && (
                <BrowserSurfaceSlot tabId="pane-tab" visible className="h-full w-full" />
              )}
            </BrowserSurfaceLayoutContext>
          </div>
        );
      })}
    </div>
  );
}

it.each([false, true])(
  "follows its pane when equal panes swap without resizing (vertical: %s)",
  async (vertical) => {
    await using screen = await render(<SwappablePanes swapped={false} vertical={vertical} />);
    const slot = document.querySelector<HTMLElement>('[data-browser-surface-slot="pane-tab"]')!;
    const presented = () => useBrowserSurfaceStore.getState().byTabId["pane-tab"]?.rect;
    const measured = () => {
      const rect = slot.getBoundingClientRect();
      return {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      };
    };
    const before = measured();
    expect(presented()).toEqual(before);

    for (const swapped of [true, false]) {
      await screen.rerender(<SwappablePanes swapped={swapped} vertical={vertical} />);
      // Same slot element, so the live webview lease is kept rather than re-acquired.
      expect(document.querySelector('[data-browser-surface-slot="pane-tab"]')).toBe(slot);
      const after = measured();
      expect(after).toEqual(
        swapped
          ? vertical
            ? { ...before, y: before.y + before.height }
            : { ...before, x: before.x + before.width }
          : before,
      );
      expect(presented()).toEqual(after);
    }
  },
);
