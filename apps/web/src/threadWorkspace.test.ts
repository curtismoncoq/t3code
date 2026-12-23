import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { defaultPanes, PaneLayout, panesStorageKey } from "./paneLayout";
import { makeThreadFixture } from "./test-fixtures";
import {
  carryWorkspaceLayout,
  resolveWorkspaceMembers,
  resolveWorkspaceOwner,
  threadShellKey,
  workspaceThreads,
} from "./threadWorkspace";
import type { ThreadShell } from "./types";

const panes = {
  tree: { id: "split", vertical: false, ratio: 0.4, first: "main", second: "side" },
  placement: { "env:source": "main", "env:draft": "side", "terminal:x": "side" },
  selections: { main: "env:source", side: "env:draft" },
};
const readPanes = (workspace: string) =>
  readLocalStorageValue(panesStorageKey(workspace), defaultPanes, PaneLayout);

describe("carryWorkspaceLayout", () => {
  it("moves a standalone layout to its new group and undoes only its own copy", () => {
    writeLocalStorageValue(panesStorageKey("env:source"), panes, defaultPanes, PaneLayout);

    const undo = carryWorkspaceLayout("env:source", "group:g1:active");
    expect(readPanes("group:g1:active")).toEqual(panes);

    undo();
    expect(readPanes("group:g1:active")).toEqual(defaultPanes);
    expect(readPanes("env:source")).toEqual(panes);
  });

  it("never overwrites a layout the group already has", () => {
    const existing = { tree: "other", placement: { a: "other" }, selections: {} };
    writeLocalStorageValue(panesStorageKey("env:source"), panes, defaultPanes, PaneLayout);
    writeLocalStorageValue(panesStorageKey("group:g2:active"), existing, defaultPanes, PaneLayout);

    carryWorkspaceLayout("env:source", "group:g2:active")();
    expect(readPanes("group:g2:active")).toEqual(existing);
  });
});

describe("workspace threads", () => {
  const now = "2026-01-02T00:00:00.000Z";
  const thread = (id: string, parent?: string, extra: Partial<ThreadShell> = {}): ThreadShell => ({
    ...makeThreadFixture({
      id: ThreadId.make(id),
      lineage: {
        rootThreadId: ThreadId.make(parent ?? id),
        parentThreadId: parent ? ThreadId.make(parent) : null,
        relationshipToParent: parent ? "subagent" : null,
      },
    }),
    ...extra,
  });
  const tabsOf = (
    viewed: string,
    section: "active" | "settled",
    ...threads: readonly ThreadShell[]
  ) => {
    const byKey = new Map(threads.map((item) => [threadShellKey(item), item]));
    const source = threads.find((item) => item.id === viewed)!;
    const members = resolveWorkspaceMembers(resolveWorkspaceOwner(source, byKey), byKey);
    return workspaceThreads(source, members, section, now).map((item) => item.id);
  };
  const settled = { settledOverride: "settled" } as const;
  const group = { id: "g", name: "Group" };

  it("shows an ungrouped thread with its unsettled subagents, whichever of them is open", () => {
    const threads = [
      thread("root"),
      thread("child", "root"),
      thread("nested", "child"),
      thread("done", "root", settled),
      thread("other"),
    ];
    expect(tabsOf("root", "active", ...threads)).toEqual(["root", "child", "nested"]);
    expect(tabsOf("nested", "active", ...threads)).toEqual(["root", "child", "nested"]);
    expect(tabsOf("done", "active", ...threads)).toEqual(["root", "child", "nested", "done"]);
  });

  it("adds subagents started before their parent joined a group", () => {
    const threads = [
      thread("root", undefined, { group }),
      thread("peer", undefined, { group }),
      thread("child", "root"),
    ];
    expect(tabsOf("peer", "active", ...threads)).toEqual(["root", "peer", "child"]);
    expect(tabsOf("child", "active", ...threads)).toEqual(["root", "peer", "child"]);
  });

  it("keeps finished subagents out of a settled thread's tabs", () => {
    const threads = [thread("root", undefined, settled), thread("done", "root", settled)];
    expect(tabsOf("root", "settled", ...threads)).toEqual(["root"]);
  });
});
