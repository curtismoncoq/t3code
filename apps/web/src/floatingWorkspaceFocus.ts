import { useFloatingWorkspaceStore } from "./floatingWorkspaceStore";
import { isElementOfAnyWindow } from "./lib/ownerWindow";
import {
  canReturnFocusTo,
  requestWorkspaceContentFocus,
  requestWorkspaceFocus,
} from "./lib/workspaceFocus";

const TAB_AREA = "floating-tab";

/** Marks the element showing the active tab, or what stands in for one. */
export const FLOATING_TAB_AREA_PROPS = {
  "data-workspace-area": TAB_AREA,
  // After the main window's own areas in the F6 cycle.
  "data-workspace-order": 90,
} as const;

const TAB_INPUT = {
  terminal: "textarea",
  markdown: '.composer-tiptap[contenteditable="true"], textarea',
  chat: '[data-workspace-area="composer"] [contenteditable="true"]',
};

/** The main view's element that had focus before the window took it. */
let returnTarget: HTMLElement | null = null;

export function isInFloatingWorkspace(target: EventTarget | null): boolean {
  return isElementOfAnyWindow(target) && target.closest("[data-floating-workspace]") !== null;
}

export function isFloatingWorkspaceFocused(): boolean {
  return isInFloatingWorkspace(document.activeElement);
}

export function rememberFloatingReturnFocus(element: EventTarget | null): void {
  if (element instanceof HTMLElement && canReturnFocusTo(element)) returnTarget = element;
}

/** Moves focus into the shown tab, once it is there. */
export function focusFloatingTab(): void {
  const { tabs, activeTabId } = useFloatingWorkspaceStore.getState();
  const tab = tabs.find(({ id }) => id === activeTabId);
  requestWorkspaceFocus({ area: TAB_AREA, ...(tab ? { selector: TAB_INPUT[tab.kind] } : {}) });
}

/** Gives focus back to the main view, unless it is there already. */
function returnFloatingFocus(): void {
  if (!isFloatingWorkspaceFocused()) return;
  if (returnTarget && canReturnFocusTo(returnTarget)) returnTarget.focus({ preventScroll: true });
  else requestWorkspaceContentFocus();
}

export function toggleFloatingWorkspace(): void {
  const { open, toggle } = useFloatingWorkspaceStore.getState();
  if (open) returnFloatingFocus();
  else {
    returnTarget = null;
    rememberFloatingReturnFocus(document.activeElement);
  }
  toggle();
  if (!open) focusFloatingTab();
}

export function setFloatingWorkspaceMinimized(minimized: boolean): void {
  if (minimized) returnFloatingFocus();
  useFloatingWorkspaceStore.getState().setMinimized(minimized);
  if (!minimized) focusFloatingTab();
}
