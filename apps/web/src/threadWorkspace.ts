import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import * as Schema from "effect/Schema";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "./hooks/useLocalStorage";
import { Atom } from "effect/reactivity";
import { FocusedTab, PaneLayout, paneFocusStorageKey, panesStorageKey } from "./paneLayout";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentThreadShells } from "./state/threads";
import type { MainBrowser } from "./mainBrowserTabs";
import type { MainTerminal } from "./mainTerminalTabs";
import type { ThreadShell } from "./types";

export const groupMembers = Atom.family((groupId: string | undefined) =>
  Atom.withEquality(
    Atom.make((get): readonly ThreadShell[] => {
      if (!groupId) return [];
      return get(environmentThreadShells.quietThreadShellsAtom)
        .filter((thread) => thread.group?.id === groupId && thread.archivedAt === null)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    }),
    arrayElementsEqual,
  ),
);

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
) {
  const owners = new Map(members.map((thread) => [threadShellKey(thread), thread]));
  const items: Array<{
    key: string;
    thread: ThreadShell;
    title: string;
    terminal?: MainTerminal;
    browser?: MainBrowser;
  }> = members.map((thread) => ({ key: threadShellKey(thread), thread, title: thread.title }));
  for (const terminal of Object.values(terminals)) {
    const thread = owners.get(terminal.owner);
    if (thread) items.push({ key: terminal.key, thread, title: terminal.title, terminal });
  }
  for (const browser of Object.values(browsers)) {
    const thread = owners.get(browser.owner);
    if (thread) items.push({ key: browser.key, thread, title: "", browser });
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
      .get(groupMembers(id))
      .filter((member) => workspaceSection(member, now) === "active"),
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
