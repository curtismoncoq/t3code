import "~/index.css";

import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { resolveHostedBrowserWebviewWrapperStyle } from "~/browser/hostedBrowserWebviewStyle";
import type { PaneTree } from "~/paneLayout";
import type { TabDrop } from "./threadPaneContext";
import { startWorkspaceTabDrag } from "./workspaceTabDrag";

const IFRAME_HTML = `<!doctype html>
<html>
  <body style="margin:0;height:100vh;width:100vw;overflow:hidden;">
    <button id="guest-btn" type="button" style="width:100%;height:100%;border:0;">Guest</button>
  </body>
</html>`;

interface GuestEventRecord {
  readonly type: string;
  readonly buttons: number;
}

async function mouseMove(x: number, y: number, buttons: number) {
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x,
    y,
    button: buttons ? "left" : "none",
    buttons,
  });
}

async function mouseDown(x: number, y: number) {
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x,
    y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
}

async function mouseUp(x: number, y: number) {
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });
}

function DragFixture({
  tree = "pane-a",
  onTabClick,
  onPreview,
  onFinish,
  onStopRef,
  onCanvasPointer,
  surfaceKind,
}: {
  readonly tree?: PaneTree;
  readonly onTabClick?: () => void;
  readonly onPreview: (drop: TabDrop | null) => void;
  readonly onFinish: (drop: TabDrop | null) => void;
  readonly onStopRef?: { current: (() => void) | null };
  readonly onCanvasPointer?: (type: string, buttons: number) => void;
  readonly surfaceKind: "iframe-fixed" | "server-canvas";
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pointerEventsDisabled = useBrowserSurfaceStore(
    (state) => state.pointerSuppressionCount > 0,
  );
  const fixedLayerStyle = resolveHostedBrowserWebviewWrapperStyle({
    active: true,
    renderingActive: true,
    pointerEventsDisabled,
    rect: { x: 40, y: 80, width: 420, height: 320 },
    hiddenSize: { width: 420, height: 320 },
  });

  return (
    <div style={{ width: 520, height: 460, padding: 20 }}>
      <input aria-label="Outside focus target" defaultValue="keep focus" />
      <div ref={rootRef} style={{ position: "fixed", left: 40, top: 40, width: 420, height: 360 }}>
        <div
          data-thread-pane="pane-a"
          style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column" }}
        >
          <div
            data-chat-header=""
            style={{ height: 40, display: "flex", alignItems: "center", gap: 8 }}
          >
            <div data-thread-tabs="" style={{ display: "flex", gap: 6, height: 32 }}>
              <div
                data-thread-tab="tab-1"
                style={{ width: 120, height: 32, display: "flex", alignItems: "center" }}
                onPointerDown={(event) => {
                  if (!rootRef.current) return;
                  event.preventDefault();
                  const stop = startWorkspaceTabDrag(
                    event,
                    rootRef.current,
                    tree,
                    "pane-a",
                    false,
                    onPreview,
                    onFinish,
                  );
                  if (onStopRef) onStopRef.current = stop;
                }}
              >
                <button
                  type="button"
                  onClick={onTabClick}
                  style={{ width: "100%", height: "100%" }}
                >
                  Tab 1
                </button>
              </div>
              <div
                data-thread-tab="tab-2"
                style={{ width: 120, height: 32, display: "flex", alignItems: "center" }}
              >
                <button type="button" style={{ width: "100%", height: "100%" }}>
                  Tab 2
                </button>
              </div>
            </div>
          </div>
          {surfaceKind === "server-canvas" ? (
            <div
              data-server-browser-surface="server-tab"
              className={pointerEventsDisabled ? "pointer-events-none" : undefined}
              style={{ position: "relative", flex: 1 }}
            >
              <canvas
                data-testid="server-canvas"
                width={420}
                height={320}
                style={{ display: "block", width: "100%", height: "100%" }}
                onPointerDown={(event) => onCanvasPointer?.(event.type, event.buttons)}
                onPointerMove={(event) => onCanvasPointer?.(event.type, event.buttons)}
                onPointerUp={(event) => onCanvasPointer?.(event.type, event.buttons)}
                onClick={() => onCanvasPointer?.("click", 0)}
              />
            </div>
          ) : (
            <div style={{ flex: 1 }} />
          )}
        </div>
      </div>
      {surfaceKind === "iframe-fixed" ? (
        <div data-testid="fixed-browser-layer" style={{ position: "fixed", ...fixedLayerStyle }}>
          <iframe
            data-testid="browser-guest"
            title="Guest browser page"
            sandbox="allow-same-origin"
            srcDoc={IFRAME_HTML}
            style={{ width: "100%", height: "100%", border: 0, display: "block" }}
          />
        </div>
      ) : null}
    </div>
  );
}

async function waitForGuestReady(iframe: HTMLIFrameElement): Promise<Array<GuestEventRecord>> {
  let guestDoc: Document | null = null;
  await vi.waitFor(() => {
    const doc = iframe.contentDocument;
    expect(doc?.getElementById("guest-btn")).not.toBeNull();
    guestDoc = doc;
  });
  const events: Array<GuestEventRecord> = [];
  for (const type of ["pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click"]) {
    guestDoc!.addEventListener(
      type,
      (event) => {
        events.push({ type, buttons: "buttons" in event ? Number(event.buttons) : 0 });
      },
      true,
    );
  }
  return events;
}

describe("workspaceTabDrag over browser webpages", () => {
  it("keeps dragging smoothly over a fixed browser iframe without leaking clicks and restores interaction on drop", async () => {
    const onPreview = vi.fn<(drop: TabDrop | null) => void>();
    const onFinish = vi.fn<(drop: TabDrop | null) => void>();
    // Isolated drag fixture without route dependencies.
    await using screen = await render(
      <DragFixture surfaceKind="iframe-fixed" onPreview={onPreview} onFinish={onFinish} />,
      { router: false },
    );

    const outsideInput = screen
      .getByLabelText("Outside focus target")
      .element() as HTMLInputElement;
    outsideInput.focus();
    expect(document.activeElement).toBe(outsideInput);

    const iframe = screen.getByTestId("browser-guest").element() as HTMLIFrameElement;
    const guestEvents = await waitForGuestReady(iframe);

    // Start on Tab 1 (centered around x=100, y=56) and drag down across the fixed iframe (y=80..400).
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(100, 74, 1);
    await mouseMove(100, 140, 1);

    await vi.waitFor(() => {
      expect(document.querySelector("[data-tab-drag-overlay]")).not.toBeNull();
    });
    expect(document.querySelector("[data-tab-drag-shield]")).not.toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(1);

    // Move across the iframe to its left, bottom, and right split zones.
    await mouseMove(70, 220, 1);
    await vi.waitFor(() => {
      expect(onPreview).toHaveBeenLastCalledWith({ pane: "pane-a", direction: "left" });
    });

    await mouseMove(240, 380, 1);
    await vi.waitFor(() => {
      expect(onPreview).toHaveBeenLastCalledWith({ pane: "pane-a", direction: "down" });
    });

    await mouseMove(430, 220, 1);
    await vi.waitFor(() => {
      expect(onPreview).toHaveBeenLastCalledWith({ pane: "pane-a", direction: "right" });
    });

    const ghostBeforeDrop = document.querySelector<HTMLElement>("[data-tab-drag-overlay]")!;
    expect(ghostBeforeDrop.style.transform).toBe("translate3d(330px, 164px, 0px)");

    // Drop over the iframe's right split zone.
    await mouseUp(430, 220);

    await vi.waitFor(() => {
      expect(onFinish).toHaveBeenCalledWith({ pane: "pane-a", direction: "right" });
    });
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    expect(guestEvents).toEqual([]);
    expect(document.activeElement).toBe(outsideInput);

    // Normal browser interaction must work again immediately after drop.
    await mouseMove(240, 220, 0);
    await mouseDown(240, 220);
    await mouseUp(240, 220);
    await vi.waitFor(() => {
      expect(guestEvents.some((entry) => entry.type === "click")).toBe(true);
    });
  });

  it("blocks pointer forwarding to a server preview canvas during drag and restores canvas clicks", async () => {
    const onPreview = vi.fn<(drop: TabDrop | null) => void>();
    const onFinish = vi.fn<(drop: TabDrop | null) => void>();
    const canvasEvents: Array<{ type: string; buttons: number }> = [];
    // Isolated drag fixture without route dependencies.
    await using screen = await render(
      <DragFixture
        surfaceKind="server-canvas"
        onPreview={onPreview}
        onFinish={onFinish}
        onCanvasPointer={(type, buttons) => canvasEvents.push({ type, buttons })}
      />,
      { router: false },
    );

    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    // Jump straight onto the canvas in one move, then cross the right split edge and drop.
    await mouseMove(180, 160, 1);
    await mouseMove(430, 220, 1);
    await mouseUp(430, 220);

    await vi.waitFor(() => {
      expect(onFinish).toHaveBeenCalledWith({ pane: "pane-a", direction: "right" });
    });
    expect(canvasEvents).toEqual([]);

    // Clicking the canvas afterwards works normally.
    await userEvent.click(screen.getByTestId("server-canvas"));
    expect(canvasEvents.some((entry) => entry.type === "click")).toBe(true);
  });

  it("releases drag lock and restores guest interaction on Escape, blur, and cleanup", async () => {
    const onPreview = vi.fn<(drop: TabDrop | null) => void>();
    const onFinish = vi.fn<(drop: TabDrop | null) => void>();
    const stopRef: { current: (() => void) | null } = { current: null };
    // Isolated drag fixture without route dependencies.
    await using screen = await render(
      <DragFixture
        surfaceKind="iframe-fixed"
        onPreview={onPreview}
        onFinish={onFinish}
        onStopRef={stopRef}
      />,
      { router: false },
    );

    const iframe = screen.getByTestId("browser-guest").element() as HTMLIFrameElement;
    const guestEvents = await waitForGuestReady(iframe);

    // 1. Escape cancel
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(100, 74, 1);
    await mouseMove(240, 220, 1);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-tab-drag-overlay]")).not.toBeNull();
    });
    await userEvent.keyboard("{Escape}");
    expect(onFinish).toHaveBeenLastCalledWith(null);
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    await mouseUp(240, 220);

    // 2. Window blur cancel
    onFinish.mockClear();
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(100, 74, 1);
    await mouseMove(240, 220, 1);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-tab-drag-overlay]")).not.toBeNull();
    });
    window.dispatchEvent(new Event("blur"));
    expect(onFinish).toHaveBeenLastCalledWith(null);
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    await mouseUp(240, 220);

    // 3. Pointer cancel
    onFinish.mockClear();
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(100, 74, 1);
    await mouseMove(240, 220, 1);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-tab-drag-overlay]")).not.toBeNull();
    });
    document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }));
    expect(onFinish).toHaveBeenLastCalledWith(null);
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    await mouseUp(240, 220);

    // 4. Direct stop() cleanup (e.g. unmount)
    onFinish.mockClear();
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(100, 74, 1);
    await mouseMove(240, 220, 1);
    await vi.waitFor(() => {
      expect(document.querySelector("[data-tab-drag-overlay]")).not.toBeNull();
    });
    stopRef.current?.();
    expect(onFinish).not.toHaveBeenCalled();
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    await mouseUp(240, 220);

    // Guest iframe is interactive again after all cancel/cleanup paths.
    guestEvents.length = 0;
    await mouseMove(240, 220, 0);
    await mouseDown(240, 220);
    await mouseUp(240, 220);
    await vi.waitFor(() => {
      expect(guestEvents.some((entry) => entry.type === "click")).toBe(true);
    });
  });

  it("preserves normal tab click, drag threshold, and active focus", async () => {
    const onTabClick = vi.fn();
    const onPreview = vi.fn<(drop: TabDrop | null) => void>();
    const onFinish = vi.fn<(drop: TabDrop | null) => void>();
    // Isolated drag fixture without route dependencies.
    await using screen = await render(
      <DragFixture
        surfaceKind="iframe-fixed"
        onTabClick={onTabClick}
        onPreview={onPreview}
        onFinish={onFinish}
      />,
      { router: false },
    );

    const outsideInput = screen
      .getByLabelText("Outside focus target")
      .element() as HTMLInputElement;
    outsideInput.focus();
    expect(document.activeElement).toBe(outsideInput);

    // Click with small jitter under the 12px drag threshold.
    await mouseMove(100, 56, 0);
    await mouseDown(100, 56);
    await mouseMove(106, 60, 1);
    await mouseUp(106, 60);

    expect(onTabClick).toHaveBeenCalledTimes(1);
    expect(onPreview).not.toHaveBeenCalled();
    expect(onFinish).toHaveBeenCalledWith(null);
    expect(document.querySelector("[data-tab-drag-overlay]")).toBeNull();
    expect(document.querySelector("[data-tab-drag-shield]")).toBeNull();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
    expect(document.activeElement).toBe(outsideInput);
  });
});
