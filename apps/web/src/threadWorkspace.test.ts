import { describe, expect, it } from "vite-plus/test";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { defaultPanes, PaneLayout, panesStorageKey } from "./paneLayout";
import { carryWorkspaceLayout } from "./threadWorkspace";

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
