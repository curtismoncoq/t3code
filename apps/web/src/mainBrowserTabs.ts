import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";
import { usePreviewMiniPlayerStore } from "./previewMiniPlayerStore";
import { readThreadPreviewState } from "./previewStateStore";
import { useRightPanelStore } from "./rightPanelStore";

export interface MainBrowser {
  key: string;
  owner: string;
  tabId: string;
  unread: boolean;
  /** The page to reopen when the server that held this tab's session restarts. */
  restore?: { url: string; epoch: string; profileId?: string } | undefined;
}
interface BrowserTabs {
  tabs: Record<string, MainBrowser>;
  put: (tab: MainBrowser) => void;
  remove: (key: string) => void;
}
export const useMainBrowsers = create<BrowserTabs>()(
  persist(
    (set) => ({
      tabs: {},
      put: (tab) => set((state) => ({ tabs: { ...state.tabs, [tab.key]: tab } })),
      remove: (key) =>
        set((state) => {
          if (!state.tabs[key]) return state;
          const tabs = { ...state.tabs };
          delete tabs[key];
          return { tabs };
        }),
    }),
    {
      name: "t3code:main-browsers:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);

export function browserKey(ref: ScopedThreadRef, tabId: string) {
  return "browser:" + JSON.stringify([scopedThreadKey(ref), tabId]);
}
/** The main tab showing a thread's browser session; a restored tab keeps its first key. */
export function mainBrowserFor(ref: ScopedThreadRef, tabId: string) {
  const owner = scopedThreadKey(ref);
  return Object.values(useMainBrowsers.getState().tabs).find(
    (tab) => tab.owner === owner && tab.tabId === tabId,
  );
}
export function placeMainBrowser(ref: ScopedThreadRef, tabId: string, unread = false) {
  const existing = mainBrowserFor(ref, tabId);
  const key = existing?.key ?? browserKey(ref, tabId);
  const owner = scopedThreadKey(ref);
  useMainBrowsers.getState().put({ ...existing, key, owner, tabId, unread });
  leaveOtherSurfaces(ref, tabId);
  return key;
}
/** Points a main tab at a reopened session, keeping its key and so its place in the layout. */
export function rebindMainBrowser(ref: ScopedThreadRef, key: string, tabId: string) {
  const tab = useMainBrowsers.getState().tabs[key];
  if (!tab) return;
  const epoch = readThreadPreviewState(ref).serverEpoch;
  const restore = tab.restore && epoch ? { ...tab.restore, epoch } : undefined;
  useMainBrowsers.getState().put({ ...tab, tabId, restore });
  leaveOtherSurfaces(ref, tabId);
}
function leaveOtherSurfaces(ref: ScopedThreadRef, tabId: string) {
  const owner = scopedThreadKey(ref);
  const panel = useRightPanelStore.getState();
  if (panel.byThreadKey[owner]?.surfaces.some((s) => s.id === "browser:" + tabId))
    panel.closeSurface(ref, "browser:" + tabId);
  const mini = usePreviewMiniPlayerStore.getState();
  const source = mini.byThreadKey[owner]?.source;
  if (source?.kind === "browser" && !source.threadId && source.tabId === tabId) mini.close(ref);
}

/** The tab id of the main-pane browser page holding the document's focus. */
export function focusedMainBrowserTabId(doc: Document) {
  const tabId = doc.activeElement?.getAttribute("data-preview-server-tab");
  return tabId && Object.values(useMainBrowsers.getState().tabs).some((tab) => tab.tabId === tabId)
    ? tabId
    : null;
}

// Blank pages the user just opened from a pane's new tab menu, with the element focused then.
const urlFocusRequests = new Map<string, Element>();
export function requestBrowserUrlFocus(tabId: string, from: Element) {
  urlFocusRequests.set(tabId, from);
}
/** Whether the page's URL field should take focus now; focus the user moved since then stays. */
export function takeBrowserUrlFocus(tabId: string, active: Element | null) {
  if (!urlFocusRequests.has(tabId)) return false;
  const from = urlFocusRequests.get(tabId);
  urlFocusRequests.delete(tabId);
  return (
    !active ||
    active === active.ownerDocument.body ||
    active === from ||
    active.closest("[data-new-tab-trigger]") !== null
  );
}
