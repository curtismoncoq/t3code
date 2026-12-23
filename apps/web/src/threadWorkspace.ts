import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import { useSnoozeWakeClock } from "./components/Sidebar.logic";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import * as Atom from "effect/reactivity/Atom";
import { FocusedTab, PaneLayout, paneFocusStorageKey, panesStorageKey } from "./paneLayout";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentThreadShells } from "./state/threads";
import type { MainBrowser } from "./mainBrowserTabs";
import { mainFileName, type MainFile } from "./mainFileTabs";
import type { MainTerminal } from "./mainTerminalTabs";
import type { ThreadShell } from "./types";

/** The thread whose tabs `thread` joins when it has no group of its own, if it is a subagent. */
function parentThreadKey(thread: ThreadShell) {
  const { parentThreadId, relationshipToParent, sideChat } = thread.lineage;
  if (thread.group || sideChat) return null;
  if (relationshipToParent === "subagent" && parentThreadId !== null)
    return scopedThreadKey(scopeThreadRef(thread.environmentId, parentThreadId));
  return thread.delegatedFrom ? scopedThreadKey(thread.delegatedFrom) : null;
}

/** The thread whose workspace `thread` shows in: itself, or the one that started a subagent. */
export function resolveWorkspaceOwner(
  thread: ThreadShell,
  threads: ReadonlyMap<string, ThreadShell>,
) {
  const seen = new Set<string>();
  let owner = thread;
  for (let key = parentThreadKey(owner); key && !seen.has(key); key = parentThreadKey(owner)) {
    seen.add(key);
    const parent = threads.get(key);
    if (!parent || parent.archivedAt !== null) break;
    owner = parent;
  }
  return owner;
}

export function resolveWorkspaceMembers(
  owner: ThreadShell,
  threads: ReadonlyMap<string, ThreadShell>,
) {
  return [...threads.values()]
    .filter((thread) => {
      if (thread.archivedAt !== null) return false;
      const other = resolveWorkspaceOwner(thread, threads);
      return owner.group ? other.group?.id === owner.group.id : other === owner;
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

const threadsByKey = Atom.make(
  (get): ReadonlyMap<string, ThreadShell> =>
    new Map(
      get(environmentThreadShells.quietThreadShellsAtom).map((thread) => [
        threadShellKey(thread),
        thread,
      ]),
    ),
);

const workspaceOwner = Atom.family((key: string | null) =>
  Atom.make((get) => {
    const threads = get(threadsByKey);
    const thread = key === null ? undefined : threads.get(key);
    return thread ? resolveWorkspaceOwner(thread, threads) : null;
  }),
);

const workspaceMembers = Atom.family((key: string | null) =>
  Atom.withEquality(
    Atom.make((get): readonly ThreadShell[] => {
      const owner = get(workspaceOwner(key));
      return owner ? resolveWorkspaceMembers(owner, get(threadsByKey)) : [];
    }),
    arrayElementsEqual,
  ),
);

export function useWorkspaceOwner<T extends ThreadShell | null>(thread: T) {
  return useAtomValue(workspaceOwner(thread && threadShellKey(thread))) ?? thread;
}

interface ThreadWorkspace {
  workspace: string;
  grouped: boolean;
  section: ReturnType<typeof workspaceSection>;
  threads: ThreadShell[];
}

/** The workspace `source` shows in, with the threads that get a tab there. */
export function useThreadWorkspace(source: ThreadShell): ThreadWorkspace;
export function useThreadWorkspace(source: ThreadShell | null): ThreadWorkspace | null;
export function useThreadWorkspace(source: ThreadShell | null) {
  const members = useAtomValue(workspaceMembers(source && threadShellKey(source)));
  const now = new Date(useSnoozeWakeClock(members)).toISOString();
  const owner = useWorkspaceOwner(source);
  if (!source || !owner) return null;
  const section = workspaceSection(owner, now);
  return {
    workspace: workspaceKey(owner.group?.id, section) ?? threadShellKey(owner),
    grouped: !!owner.group,
    section,
    threads: workspaceThreads(source, members, section, now),
  };
}

export function workspaceThreads(
  source: ThreadShell,
  members: readonly ThreadShell[],
  section: ReturnType<typeof workspaceSection>,
  now: string,
) {
  // A thread's own subagents leave its tabs once they settle; a group keeps a settled section.
  const threads = members.filter(
    (member) => workspaceSection(member, now) === section && (section === "active" || member.group),
  );
  if (!threads.some((member) => threadShellKey(member) === threadShellKey(source)))
    threads.push(source);
  return threads;
}

const TabLayout = Schema.Struct({
  order: Schema.Array(Schema.String),
  pinned: Schema.Array(Schema.String),
  hidden: Schema.Array(Schema.String),
});
const emptyLayout: typeof TabLayout.Type = { order: [], pinned: [], hidden: [] };
const storageKey = (workspace: string) => `t3code:thread-tabs:v1:${workspace}`;

export function useTabLayout(workspace: string) {
  return useLocalStorage(storageKey(workspace), emptyLayout, TabLayout);
}

export function revealTab(workspace: string, current: string) {
  const key = storageKey(workspace);
  const layout = readLocalStorageValue(key, emptyLayout, TabLayout);
  if (layout.hidden.includes(current))
    writeLocalStorageValue(
      key,
      { ...layout, hidden: layout.hidden.filter((id) => id !== current) },
      emptyLayout,
      TabLayout,
    );
}

function copyIfAbsent<T, E>(from: string, to: string, schema: Schema.Codec<T, E>) {
  const stored = Schema.NullOr(schema);
  const value = readLocalStorageValue(from, null, stored);
  if (value === null || readLocalStorageValue(to, null, stored) !== null) return () => {};
  writeLocalStorageValue(to, value, null, stored);
  return () => writeLocalStorageValue(to, null, null, stored);
}

/**
 * Carries a workspace's panes and tabs to the one it is about to become, so a standalone thread's
 * layout survives its first agent tab grouping it. Returns an undo for a launch that fails.
 */
export function carryWorkspaceLayout(from: string, to: string) {
  const undo = [
    copyIfAbsent(panesStorageKey(from), panesStorageKey(to), PaneLayout),
    copyIfAbsent(storageKey(from), storageKey(to), TabLayout),
    copyIfAbsent(paneFocusStorageKey(from), paneFocusStorageKey(to), FocusedTab),
  ];
  return () => undo.forEach((run) => run());
}

export function workspaceTabs(
  members: readonly ThreadShell[],
  layout: typeof TabLayout.Type,
  current: string,
  terminals: Record<string, MainTerminal>,
  browsers: Record<string, MainBrowser> = {},
  files: Record<string, MainFile> = {},
) {
  const owners = new Map(members.map((thread) => [threadShellKey(thread), thread]));
  const items: Array<{
    key: string;
    thread: ThreadShell;
    title: string;
    terminal?: MainTerminal;
    browser?: MainBrowser;
    file?: MainFile;
  }> = members.map((thread) => ({ key: threadShellKey(thread), thread, title: thread.title }));
  for (const terminal of Object.values(terminals)) {
    const thread = owners.get(terminal.owner);
    if (thread) items.push({ key: terminal.key, thread, title: terminal.title, terminal });
  }
  for (const browser of Object.values(browsers)) {
    const thread = owners.get(browser.owner);
    if (thread) items.push({ key: browser.key, thread, title: "", browser });
  }
  for (const file of Object.values(files)) {
    const thread = owners.get(file.owner);
    if (thread) items.push({ key: file.key, thread, title: mainFileName(file), file });
  }
  const pinned = new Set(layout.pinned);
  const hidden = new Set(layout.hidden);
  const order = new Map(layout.order.map((key, index) => [key, index]));
  const rank = (key: string) => order.get(key) ?? order.size;
  return items
    .filter(({ key }) => {
      return key === current || !hidden.has(key);
    })
    .sort((a, b) => {
      const left = a.key;
      const right = b.key;
      return Number(pinned.has(right)) - Number(pinned.has(left)) || rank(left) - rank(right);
    });
}

export function threadShellKey(thread: Pick<ThreadShell, "environmentId" | "id">) {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

export function workspaceSection(thread: ThreadShell, now: string) {
  if (effectiveSnoozed(thread, { now })) return "snoozed";
  return thread.settledOverride === "settled" ? "settled" : "active";
}

export function workspaceKey(
  groupId: string | undefined,
  section: ReturnType<typeof workspaceSection>,
) {
  return groupId ? `group:${groupId}:${section}` : undefined;
}

export function activeTabNeighbors(thread: ThreadShell, now: string) {
  const id = thread.group?.id;
  if (!id || workspaceSection(thread, now) !== "active") return [];
  const layout = readLocalStorageValue(storageKey(`group:${id}:active`), emptyLayout, TabLayout);
  const current = threadShellKey(thread);
  const tabs = workspaceTabs(
    appAtomRegistry
      .get(workspaceMembers(threadShellKey(thread)))
      .filter((member) => member.group && workspaceSection(member, now) === "active"),
    layout,
    current,
    {},
  ).map((item) => item.thread);
  const index = tabs.findIndex((member) => threadShellKey(member) === current);
  if (index < 0) return [];
  const neighbors: ThreadShell[] = [];
  for (let distance = 1; distance < tabs.length; distance++) {
    const right = tabs[index + distance];
    const left = tabs[index - distance];
    if (right) neighbors.push(right);
    if (left) neighbors.push(left);
  }
  return neighbors;
}
