import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { resolveStorage } from "./lib/storage";

declare module "@tanstack/react-router" {
  interface HistoryState {
    mainToolKey?: string;
  }
}
export interface MainTerminal {
  key: string;
  owner: string;
  terminalId: string;
  title: string;
  launch?: boolean;
}
interface MainTerminals {
  tabs: Record<string, MainTerminal>;
  put: (tab: MainTerminal) => void;
  remove: (keys: readonly string[]) => void;
}

export const useMainTerminals = create<MainTerminals>()(
  persist(
    (set) => ({
      tabs: {},
      put: (tab) => set((state) => ({ tabs: { ...state.tabs, [tab.key]: tab } })),
      remove: (keys) =>
        set((state) => {
          const tabs = { ...state.tabs };
          for (const key of keys) delete tabs[key];
          return { tabs };
        }),
    }),
    {
      name: "t3code:main-terminals:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      // Restored tabs can only attach to a surviving session.
      partialize: (state) => ({
        tabs: Object.fromEntries(
          Object.entries(state.tabs).map(([key, tab]) => [key, { ...tab, launch: false }]),
        ),
      }),
    },
  ),
);

export function mainTerminalIds(owner: string, tabs: Record<string, MainTerminal>) {
  return Object.values(tabs)
    .filter((tab) => tab.owner === owner)
    .map((tab) => tab.terminalId);
}
