import type { MainBrowser } from "~/mainBrowserTabs";
import type { MainTerminal } from "~/mainTerminalTabs";
import { createContext } from "react";
import type { Direction } from "~/paneLayout";
export interface TabDrop {
  pane: string;
  direction: Direction | null;
  before?: string;
  swap?: boolean;
  parent?: boolean;
}
export const ThreadPaneContext = createContext<{
  id: string;
  column: HTMLDivElement | null;
  panelRow: HTMLDivElement | null;
  focused: boolean;
  split: boolean;
  keys: readonly string[];
  ownerKey: string;
  browser: MainBrowser | undefined;
  /**
   * "beside" adds the tab to a new right split, or the most recently focused other pane. With
   * `focusUrlFrom`, its URL field takes focus if focus is still there, on the body, or on +.
   */
  placeBrowser: (tabId: string, placement?: "here" | "beside", focusUrlFrom?: Element) => void;
  terminal: MainTerminal | undefined;
  select: (key: string) => void;
  /** Opens the tab source's next agent draft in this pane. */
  /** Returns a release for when no draft took the slot. */
  placeAgent: (tabSourceKey: string) => () => void;
  placeTerminal: (id: string, title: string, launch?: "tab" | "right" | "down") => void;
  move: (key: string, drop: TabDrop) => void;
  beginDrag: (key: string, event: import("react").PointerEvent<HTMLDivElement>) => void;
  focusOther: () => void;
  merge: () => void;
} | null>(null);
