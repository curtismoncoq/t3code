import type { PointerEvent as ReactPointerEvent } from "react";
import { suspendBrowserSurfacePointerEvents } from "~/browser/browserSurfaceStore";
import { dropEdge, siblingSide, type PaneTree } from "~/paneLayout";
import type { TabDrop } from "./threadPaneContext";

function measure(root: HTMLElement) {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-thread-pane]"), (pane) => {
    const rect = pane.getBoundingClientRect();
    const header = pane.querySelector("[data-chat-header]")?.getBoundingClientRect();
    const strip = pane.querySelector("[data-thread-tabs]")?.getBoundingClientRect();
    const tabs = Array.from(pane.querySelectorAll<HTMLElement>("[data-thread-tab]"), (tab) => ({
      key: tab.dataset.threadTab!,
      rect: tab.getBoundingClientRect(),
    }));
    return { id: pane.dataset.threadPane!, rect, top: header?.bottom ?? rect.top, strip, tabs };
  });
}

function targetAt(
  panes: ReturnType<typeof measure>,
  x: number,
  y: number,
  origin: string,
  last: boolean,
  tree: PaneTree,
): { drop: TabDrop; marker?: { left: number; top: number; height: number } } | null {
  let target;
  let distance = panes.length > 1 ? 6 : 0;
  for (const pane of panes) {
    const r = pane.rect;
    const delta = Math.hypot(
      Math.max(r.left - x, 0, x - r.right),
      Math.max(r.top - y, 0, y - r.bottom),
    );
    if (delta <= distance) {
      target = pane;
      distance = delta;
      if (!delta) break;
    }
  }
  if (!target) return null;
  const { id, rect, top, tabs, strip } = target;
  if (y < top) {
    if (!strip || !tabs.length) return null;
    const next = tabs.find((tab) => x < tab.rect.left + tab.rect.width / 2);
    const marker = {
      left: Math.max(
        strip.left,
        Math.min(strip.right, next ? next.rect.left - 2 : tabs[tabs.length - 1]!.rect.right + 2),
      ),
      top: strip.top + 2,
      height: strip.height - 4,
    };
    return { drop: { pane: id, direction: null, ...(next ? { before: next.key } : {}) }, marker };
  }
  if (id === origin && (last || y < top + 18)) return null;
  const direction = dropEdge((x - rect.left) / rect.width, (y - top) / (rect.bottom - top));
  if (!direction) return id === origin ? null : { drop: { pane: id, direction: null } };
  const side = last ? siblingSide(tree, origin, id) : null;
  if (!side) return { drop: { pane: id, direction } };
  if (side === direction) return null;
  const swap =
    (side === "left" || side === "right") === (direction === "left" || direction === "right");
  return { drop: { pane: id, direction, swap, parent: !swap } };
}

export function startWorkspaceTabDrag(
  event: ReactPointerEvent<HTMLDivElement>,
  root: HTMLElement,
  tree: PaneTree,
  origin: string,
  last: boolean,
  preview: (drop: TabDrop | null) => void,
  finish: (drop: TabDrop | null) => void,
) {
  const tab = event.currentTarget;
  const doc = tab.ownerDocument;
  const view = doc.defaultView!;
  const { clientX, clientY, pointerId, timeStamp } = event;
  const controller = new AbortController();
  const options = { signal: controller.signal, capture: true };
  // Native webviews and server previews steal pointer events unless suppressed for the gesture.
  const releaseSurfacePointerBlock = suspendBrowserSurfacePointerEvents();
  let stopped = false;
  let samples = 0;
  let panes: ReturnType<typeof measure> = [];
  let ghost: HTMLElement | undefined;
  let shield: HTMLElement | undefined;
  let previous: TabDrop | null = null;
  const marker = doc.createElement("div");
  marker.className = "pointer-events-none fixed z-[9998] w-0.5 rounded-full bg-primary";
  marker.dataset.tabInsertion = "";
  function track(e: PointerEvent) {
    if (e.pointerId !== pointerId) return null;
    if (
      e.type === "pointermove" &&
      e.isTrusted &&
      e.pointerType === "mouse" &&
      (e.buttons & 1) === 0
    ) {
      cancel();
      return null;
    }
    const x = e.clientX,
      y = e.clientY;
    if (!ghost) {
      if (e.type === "pointerup") return null;
      const target = e.target;
      const insideTab =
        (target instanceof Node || target instanceof view.Node) && tab.contains(target);
      if (!insideTab) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (Math.hypot(x - clientX, y - clientY) <= 12) {
        samples = 0;
        return null;
      }
      if (++samples < 2 && e.timeStamp - timeStamp < 50) return null;
      panes = measure(root);
      const rect = tab.getBoundingClientRect();
      const clone = tab.cloneNode(true) as HTMLElement;
      clone.removeAttribute("data-thread-tab");
      clone.removeAttribute("aria-current");
      clone.dataset.tabDragOverlay = "";
      clone.inert = true;
      clone.className =
        "pointer-events-none fixed z-[9999] flex items-center gap-1.5 rounded-lg ring-1 ring-border bg-popover pl-2.5 pr-1.5 text-sm text-popover-foreground shadow-lg";
      Object.assign(clone.style, {
        left: rect.left + "px",
        top: rect.top + "px",
        width: rect.width + "px",
        height: rect.height + "px",
      });
      ghost = clone;
      const captureLayer = doc.createElement("div");
      captureLayer.className = "fixed inset-0 z-[9997] select-none touch-none";
      captureLayer.dataset.tabDragShield = "";
      captureLayer.setAttribute("aria-hidden", "true");
      captureLayer.addEventListener(
        "lostpointercapture",
        (lost) => {
          if (lost.pointerId === pointerId) cancel();
        },
        { signal: controller.signal },
      );
      captureLayer.addEventListener("contextmenu", (menu) => menu.preventDefault(), {
        signal: controller.signal,
      });
      shield = captureLayer;
      tab.dataset.dragging = "";
      doc.body.append(shield, ghost, marker);
      try {
        shield.setPointerCapture(pointerId);
      } catch {}
    }
    e.preventDefault();
    e.stopPropagation();
    ghost.style.transform = "translate3d(" + (x - clientX) + "px," + (y - clientY) + "px,0)";
    const result = targetAt(panes, x, y, origin, last, tree);
    marker.hidden = !result?.marker;
    if (result?.marker) {
      const { left, top, height } = result.marker;
      Object.assign(marker.style, { left: left + "px", top: top + "px", height: height + "px" });
    }
    const next = result?.marker ? null : (result?.drop ?? null);
    if (previous?.pane !== next?.pane || previous?.direction !== next?.direction) {
      previous = next;
      preview(next);
    }
    return result?.drop ?? null;
  }
  function stop() {
    if (stopped) return;
    stopped = true;
    controller.abort();
    if (shield) {
      try {
        if (shield.hasPointerCapture?.(pointerId)) shield.releasePointerCapture(pointerId);
      } catch {}
      shield.remove();
      shield = undefined;
    }
    ghost?.remove();
    marker.remove();
    delete tab.dataset.dragging;
    releaseSurfacePointerBlock();
  }
  function cancel() {
    if (stopped) return;
    stop();
    finish(null);
  }
  doc.addEventListener("pointermove", track, options);
  doc.addEventListener(
    "pointerup",
    (e) => {
      if (e.pointerId !== pointerId) return;
      const wasDragging = Boolean(ghost);
      const drop = track(e);
      if (wasDragging) {
        const block = (mouse: MouseEvent) => {
          mouse.preventDefault();
          mouse.stopPropagation();
        };
        const clearBlock = () => {
          doc.removeEventListener("mouseup", block, true);
          doc.removeEventListener("click", block, true);
          doc.removeEventListener("pointerdown", clearBlock, true);
        };
        doc.addEventListener("mouseup", block, { once: true, capture: true });
        doc.addEventListener("click", block, { once: true, capture: true });
        doc.addEventListener("pointerdown", clearBlock, { once: true, capture: true });
        view.setTimeout(clearBlock, 0);
      }
      stop();
      finish(drop);
    },
    options,
  );
  doc.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    },
    options,
  );
  doc.addEventListener(
    "pointercancel",
    (e) => {
      if (e.pointerId === pointerId) cancel();
    },
    options,
  );
  doc.addEventListener("visibilitychange", cancel, options);
  view.addEventListener("blur", cancel, options);
  view.addEventListener("resize", cancel, options);
  return stop;
}
