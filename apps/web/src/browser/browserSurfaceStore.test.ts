import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  acquireBrowserSurface,
  suspendBrowserSurfacePointerEvents,
  useBrowserSurfaceStore,
} from "./browserSurfaceStore";

describe("browserSurfaceStore", () => {
  beforeEach(() => {
    useBrowserSurfaceStore.setState({
      activityByTabId: {},
      byTabId: {},
      pointerSuppressionCount: 0,
    });
  });

  it("ignores updates and releases from a stale surface lease", () => {
    const tabId = "leased-browser-surface";
    const staleRect = { x: 0, y: 0, width: 500, height: 700 };
    const liveRect = { x: 10, y: 20, width: 900, height: 640 };
    const staleLease = acquireBrowserSurface(tabId);
    staleLease.present(staleRect, true);

    const liveLease = acquireBrowserSurface(tabId);
    liveLease.present(liveRect, true);
    expect(staleLease.present(staleRect, true)).toBe(false);
    staleLease.release();

    expect(useBrowserSurfaceStore.getState().byTabId[tabId]).toMatchObject({
      rect: liveRect,
      visible: true,
    });
  });

  it("ref-counts browser surface pointer suppression and ignores duplicate releases", () => {
    const first = suspendBrowserSurfacePointerEvents();
    const second = suspendBrowserSurfacePointerEvents();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(2);

    first();
    first();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(1);

    second();
    expect(useBrowserSurfaceStore.getState().pointerSuppressionCount).toBe(0);
  });
});
