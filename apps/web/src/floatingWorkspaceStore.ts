import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";

export interface FloatingTab {
  readonly id: string;
  readonly kind: "terminal";
  readonly number: number;
}

export interface FloatingRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface FloatingWorkspaceState {
  open: boolean;
  minimized: boolean;
  expanded: boolean;
  rect: FloatingRect | null;
  tabs: readonly FloatingTab[];
  activeTabId: string | null;
  toggle: () => void;
  setOpen: (open: boolean) => void;
  setMinimized: (minimized: boolean) => void;
  setExpanded: (expanded: boolean) => void;
  setRect: (rect: FloatingRect) => void;
  addTerminal: () => void;
  selectTab: (id: string) => void;
  closeTab: (id: string) => void;
}

function withNewTerminal(state: Pick<FloatingWorkspaceState, "tabs">) {
  const number = Math.max(0, ...state.tabs.map((tab) => tab.number)) + 1;
  const tab: FloatingTab = { id: `floating-terminal-${number}`, kind: "terminal", number };
  return { tabs: [...state.tabs, tab], activeTabId: tab.id, minimized: false };
}

export const useFloatingWorkspaceStore = create<FloatingWorkspaceState>()(
  persist(
    (set) => {
      const openWith = (state: FloatingWorkspaceState) =>
        state.tabs.length > 0 ? {} : withNewTerminal(state);
      return {
        open: false,
        minimized: false,
        expanded: false,
        rect: null,
        tabs: [],
        activeTabId: null,
        toggle: () =>
          set((state) => ({
            open: !state.open,
            minimized: false,
            ...(state.open ? {} : openWith(state)),
          })),
        setOpen: (open) =>
          set((state) => ({ open, minimized: false, ...(open ? openWith(state) : {}) })),
        setMinimized: (minimized) => set({ minimized }),
        setExpanded: (expanded) => set({ expanded, minimized: false }),
        setRect: (rect) => set({ rect }),
        addTerminal: () => set(withNewTerminal),
        selectTab: (id) =>
          set((state) =>
            state.tabs.some((tab) => tab.id === id) ? { activeTabId: id, minimized: false } : state,
          ),
        closeTab: (id) =>
          set((state) => {
            const index = state.tabs.findIndex((tab) => tab.id === id);
            if (index === -1) return state;
            const tabs = state.tabs.filter((tab) => tab.id !== id);
            const activeTabId =
              state.activeTabId === id
                ? (tabs[Math.min(index, tabs.length - 1)]?.id ?? null)
                : state.activeTabId;
            return { tabs, activeTabId };
          }),
      };
    },
    {
      name: "t3code:floating-workspace:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ open, minimized, expanded, rect, tabs, activeTabId }) => ({
        open,
        minimized,
        expanded,
        rect,
        tabs,
        activeTabId,
      }),
    },
  ),
);
