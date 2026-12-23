import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";

interface FloatingTerminalTab {
  readonly id: string;
  readonly kind: "terminal";
  readonly number: number;
}

/** A Markdown file: `path` is relative to `cwd`, a folder the server can write to. */
export interface FloatingFile {
  readonly cwd: string;
  readonly path: string;
}

export interface FloatingMarkdownTab extends FloatingFile {
  readonly id: string;
  readonly kind: "markdown";
}

/** A thread of the floating workspace's project. */
export interface FloatingChatTab {
  readonly id: string;
  readonly kind: "chat";
  readonly threadId: string;
}

export type FloatingTab = FloatingTerminalTab | FloatingMarkdownTab | FloatingChatTab;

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
  /** Opens the file, or its tab when it already has one. */
  openMarkdown: (file: FloatingFile) => void;
  /** Points a Markdown tab at another file, after Save as. */
  moveMarkdown: (id: string, file: FloatingFile) => void;
  /** Shows the window on a chat, opening its tab when it has none. */
  openChat: (threadId: string) => void;
  selectTab: (id: string) => void;
  closeTab: (id: string) => void;
}

export const FLOATING_DEFAULT_HEIGHT = 600;

function withNewTerminal(state: Pick<FloatingWorkspaceState, "tabs">) {
  const numbers = state.tabs.flatMap((tab) => (tab.kind === "terminal" ? [tab.number] : []));
  const number = Math.max(0, ...numbers) + 1;
  const tab: FloatingTab = { id: `floating-terminal-${number}`, kind: "terminal", number };
  return { tabs: [...state.tabs, tab], activeTabId: tab.id, minimized: false };
}

function isTabOf(file: FloatingFile) {
  return (tab: FloatingTab): tab is FloatingMarkdownTab =>
    tab.kind === "markdown" && tab.cwd === file.cwd && tab.path === file.path;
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
        openMarkdown: ({ cwd, path }) =>
          set((state) => {
            const open = state.tabs.find(isTabOf({ cwd, path }));
            if (open) return { activeTabId: open.id, minimized: false };
            const tab: FloatingTab = {
              id: `markdown-${randomUUID()}`,
              kind: "markdown",
              cwd,
              path,
            };
            return { tabs: [...state.tabs, tab], activeTabId: tab.id, minimized: false };
          }),
        moveMarkdown: (id, { cwd, path }) =>
          set((state) => ({
            // The file may already be open in another tab, which would edit it twice.
            tabs: state.tabs.flatMap((tab): FloatingTab[] => {
              if (tab.id === id && tab.kind === "markdown") return [{ ...tab, cwd, path }];
              return isTabOf({ cwd, path })(tab) ? [] : [tab];
            }),
          })),
        openChat: (threadId) =>
          set((state) => {
            const shown = { open: true, minimized: false };
            const open = state.tabs.find((tab) => tab.kind === "chat" && tab.threadId === threadId);
            if (open) return { ...shown, activeTabId: open.id };
            const tab: FloatingTab = { id: `chat-${threadId}`, kind: "chat", threadId };
            return { ...shown, tabs: [...state.tabs, tab], activeTabId: tab.id };
          }),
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
      version: 1,
      // Moving the window saved the default height with its position, and that default grew.
      migrate: (persisted) => {
        const state = persisted as Pick<FloatingWorkspaceState, "rect">;
        return state.rect?.height === 400
          ? { ...state, rect: { ...state.rect, height: FLOATING_DEFAULT_HEIGHT } }
          : state;
      },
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
