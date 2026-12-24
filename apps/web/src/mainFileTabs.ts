import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { readRightPanelSheetLayout } from "./hooks/useRightPanelSheetLayout";
import { resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import { requestWorkspaceFocus } from "./lib/workspaceFocus";
import { rightPanelHostRef, showMainTabOnPage, useRightPanelStore } from "./rightPanelStore";
import { readProject, readThreadShell } from "./state/entities";
import { threadPopoutWindow } from "./threadPopoutStore";
import type { ChatFileAttachment } from "./types";

export type FileTabMode = "preview" | "kept";

export interface MainFileTarget {
  /** Relative to the owner's workspace, or absolute outside it; "" is the workspace folder. */
  path: string;
  attachment?: ChatFileAttachment | undefined;
  /** The deepest path the breadcrumbs left, kept so they lead back down. */
  folderTrail?: string | undefined;
}

export interface MainFile extends MainFileTarget {
  key: string;
  owner: string;
  revealLine: number | null;
  revealRequestId: number;
  /** The next file opened as a preview in the same pane takes this tab over. */
  preview?: boolean | undefined;
}

interface MainFiles {
  tabs: Record<string, MainFile>;
  /** Tabs with edits that are not saved yet. */
  pending: ReadonlySet<string>;
  /** Raised to read every open file again. */
  refreshRevision: number;
  put: (tab: MainFile) => void;
  remove: (keys: readonly string[]) => void;
  keep: (key: string) => void;
  settleReveal: (key: string) => void;
  setPending: (key: string, pending: boolean) => void;
  refresh: () => void;
}

export const useMainFiles = create<MainFiles>()(
  persist(
    (set, get) => ({
      tabs: {},
      pending: new Set<string>(),
      refreshRevision: 0,
      put: (tab) => set((state) => ({ tabs: { ...state.tabs, [tab.key]: tab } })),
      remove: (keys) =>
        set((state) => {
          if (!keys.some((key) => state.tabs[key])) return state;
          const tabs = { ...state.tabs };
          const pending = new Set(state.pending);
          for (const key of keys) {
            delete tabs[key];
            pending.delete(key);
          }
          return { tabs, pending };
        }),
      keep: (key) => {
        const tab = get().tabs[key];
        if (tab?.preview) get().put({ ...tab, preview: false });
      },
      settleReveal: (key) => {
        const tab = get().tabs[key];
        if (tab && tab.revealLine !== null) get().put({ ...tab, revealLine: null });
      },
      setPending: (key, pending) => {
        if (!get().tabs[key] || get().pending.has(key) === pending) return;
        if (pending) get().keep(key);
        set((state) => {
          const next = new Set(state.pending);
          if (pending) next.add(key);
          else next.delete(key);
          return { pending: next };
        });
      },
      refresh: () => set((state) => ({ refreshRevision: state.refreshRevision + 1 })),
    }),
    {
      name: "t3code:main-files:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: ({ tabs }) => ({ tabs }),
    },
  ),
);

// Counts up past closed tabs too, so a reopened file never repeats a reveal its viewer handled.
let lastRevealRequestId = 0;

// Workspace entry paths use '/', including on Windows.
function normalizeWorkspaceFilePath(requestedPath: string): string {
  return /^[A-Za-z]:\/+$/.test(requestedPath)
    ? requestedPath
    : requestedPath.replace(/\/+$/, "") || requestedPath;
}

export function findMainFile(owner: string, { path, attachment }: MainFileTarget) {
  return Object.values(useMainFiles.getState().tabs).find(
    (tab) => tab.owner === owner && tab.path === path && tab.attachment?.id === attachment?.id,
  );
}

interface OpenMainFileOptions {
  line?: number | undefined;
  preview?: boolean | undefined;
  attachment?: ChatFileAttachment | undefined;
}

/** Gives a file its tab without showing it. A preview reuses the preview tab among `paneKeys`. */
export function placeMainFile(
  owner: string,
  target: MainFileTarget,
  { line, preview }: Omit<OpenMainFileOptions, "attachment"> = {},
  paneKeys: readonly string[] = [],
): string {
  const path = normalizeWorkspaceFilePath(target.path);
  const tabs = Object.values(useMainFiles.getState().tabs);
  const open = findMainFile(owner, { ...target, path });
  const replaced = preview && tabs.find((tab) => tab.preview && paneKeys.includes(tab.key));
  const key = open?.key ?? (replaced ? replaced.key : `file:${randomUUID()}`);
  lastRevealRequestId =
    Math.max(lastRevealRequestId, ...tabs.map((tab) => tab.revealRequestId)) + 1;
  useMainFiles.getState().put({
    ...target,
    key,
    owner,
    path,
    revealLine: line === undefined || !Number.isFinite(line) ? null : Math.max(1, Math.trunc(line)),
    revealRequestId: lastRevealRequestId,
    preview: preview === true && (!open || open.preview === true),
  });
  return key;
}

/** The panes of one window, which show the files of the threads they hold. */
interface MainFileView {
  shows: (owner: string) => boolean;
  /** The tabs of the pane where this thread's files open. */
  paneKeys: (owner: string) => readonly string[];
  open: (key: string, owner: string) => void;
}
const views = new Set<MainFileView>();
export function registerMainFileView(view: MainFileView): () => void {
  views.add(view);
  return () => void views.delete(view);
}

function showMainFile(owner: string, place: (paneKeys?: readonly string[]) => string) {
  const view = [...views].find((candidate) => candidate.shows(owner));
  const key = place(view?.paneKeys(owner));
  view?.open(key, owner);
  return key;
}

function threadWorkspaceRoot(ref: ScopedThreadRef): string | undefined {
  const shell = readThreadShell(ref);
  if (shell === null) return undefined;
  if (shell.worktreePath !== null) return shell.worktreePath;
  return readProject({ environmentId: ref.environmentId, projectId: shell.projectId })
    ?.workspaceRoot;
}

/** Opens a file as a tab of the main view, in the focused pane. "." shows the file tree instead. */
export function openMainFile(
  ref: ScopedThreadRef,
  path: string,
  { attachment, ...options }: OpenMainFileOptions = {},
) {
  const host = rightPanelHostRef(ref);
  const panels = useRightPanelStore.getState();
  if (path === ".") return panels.open(host, "files");
  // Tabs read relative paths from the host's folder, which can differ from this thread's.
  const root = host === ref || attachment ? undefined : threadWorkspaceRoot(ref);
  const ownerPath =
    root !== undefined && root !== threadWorkspaceRoot(host)
      ? resolveWorkspaceFilePath(path, root)
      : path;
  panels.markUserAction(host);
  // The tab shows beside the panel, so a panel that covers the main view gives way.
  panels.setMaximized(host, false);
  const view = threadPopoutWindow(host) ?? window;
  if (readRightPanelSheetLayout(view)) panels.close(host);
  const owner = scopedThreadKey(host);
  const key = showMainFile(owner, (paneKeys) =>
    placeMainFile(owner, { path: ownerPath, attachment }, options, paneKeys),
  );
  // A workflow run shows the chat without its tabs, so the file leads to the thread's own page.
  showMainTabOnPage(host, key);
  // Browsing with a preview keeps focus where it is; the tree moves it on a click or Enter.
  if (!options.preview) requestWorkspaceFocus({ area: key }, view.document);
}

/** Moves focus into an open file's text, if it can be edited. */
export function focusMainFile(ref: ScopedThreadRef, path: string) {
  const host = rightPanelHostRef(ref);
  const key = findMainFile(scopedThreadKey(host), { path })?.key;
  if (!key) return;
  requestWorkspaceFocus(
    { area: key, selector: "[data-file-content-focus]" },
    threadPopoutWindow(host)?.document,
  );
}

/** Follows a folder breadcrumb of a tab, in place or beside it when `keepSource`. */
export function openMainFolder(
  key: string,
  path: string,
  folderTrail: string,
  keepSource: boolean,
) {
  const files = useMainFiles.getState();
  const source = files.tabs[key];
  if (!source) return;
  const target: MainFileTarget = folderTrail === path ? { path } : { path, folderTrail };
  const open = findMainFile(source.owner, target);
  if (!open && !keepSource) {
    files.put({ ...source, ...target, folderTrail: target.folderTrail, revealLine: null });
    return;
  }
  const shown = showMainFile(source.owner, () => open?.key ?? placeMainFile(source.owner, target));
  if (!keepSource && shown !== key) files.remove([key]);
  const ref = parseScopedThreadKey(source.owner);
  requestWorkspaceFocus({ area: shown }, ref ? threadPopoutWindow(ref)?.document : undefined);
}

/** Drops a thread's files, or with `attachments` kept, only those that need its workspace. */
export function removeThreadFiles(owner: string, keep?: "attachments") {
  const files = useMainFiles.getState();
  files.remove(
    Object.values(files.tabs)
      .filter((tab) => tab.owner === owner && !(keep && tab.attachment))
      .map((tab) => tab.key),
  );
}

export function mainFileName({ path }: Pick<MainFile, "path">) {
  return path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1) || path;
}
