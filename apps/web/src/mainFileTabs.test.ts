import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { openMainFile, openMainFolder, registerMainFileView, useMainFiles } from "./mainFileTabs";
import { hostRightPanel, showPanelOnPage } from "./rightPanelStore";

const ref = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-A"));
const sideChat = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-B"));

let shown: string | undefined;
let unregister: () => void;
beforeEach(() => {
  vi.stubGlobal("window", { document: {}, matchMedia: () => ({ matches: false }) });
  useMainFiles.setState({ tabs: {}, pending: new Set() });
  shown = undefined;
  unregister = registerMainFileView({
    shows: (owner) => owner === scopedThreadKey(ref),
    paneKeys: () => Object.keys(useMainFiles.getState().tabs),
    open: (key) => {
      shown = key;
    },
  });
});
afterEach(() => {
  unregister();
  vi.unstubAllGlobals();
});

const tabs = () => Object.values(useMainFiles.getState().tabs);
const paths = () => tabs().map((tab) => (tab.preview ? `${tab.path} (preview)` : tab.path));
const shownFile = () => tabs().find((tab) => tab.key === shown)!;

describe("mainFileTabs", () => {
  it("replaces the preview tab, and never a file the user kept, edited or opened for good", () => {
    openMainFile(ref, "src/index.ts", { preview: true });
    openMainFile(ref, "README.md", { preview: true });
    expect(paths()).toEqual(["README.md (preview)"]);

    openMainFile(ref, "README.md");
    openMainFile(ref, "src/app.ts", { preview: true });
    openMainFile(ref, "README.md", { preview: true });
    expect(paths()).toEqual(["README.md", "src/app.ts (preview)"]);
    expect(shownFile().path).toBe("README.md");

    openMainFile(ref, "package.json", { preview: true });
    useMainFiles.getState().keep(shown!);
    openMainFile(ref, "src/edited.ts", { preview: true });
    useMainFiles.getState().setPending(shown!, true);
    openMainFile(ref, "src/other.ts", { preview: true });
    expect(paths()).toEqual([
      "README.md",
      "package.json",
      "src/edited.ts",
      "src/other.ts (preview)",
    ]);
  });

  it("opens one tab per file, apart from attachments, in the thread that hosts a side chat", () => {
    const unhost = hostRightPanel(sideChat, ref);
    try {
      openMainFile(sideChat, "README.md/");
      openMainFile(ref, "README.md");
      openMainFile(ref, "README.md", {
        attachment: {
          type: "file",
          id: "att-readme",
          name: "README.md",
          mimeType: "text/markdown",
          sizeBytes: 12,
        },
      });
    } finally {
      unhost();
    }
    expect(tabs().map((tab) => [tab.owner, tab.path, tab.attachment?.id])).toEqual([
      [scopedThreadKey(ref), "README.md", undefined],
      [scopedThreadKey(ref), "README.md", "att-readme"],
    ]);
  });

  it("asks again for a line each time an open file is opened at one", () => {
    openMainFile(ref, "src/index.ts", { line: 42 });
    const first = shownFile();
    openMainFile(ref, "src/index.ts", { line: 87 });
    expect(shownFile()).toMatchObject({ key: first.key, revealLine: 87 });
    expect(shownFile().revealRequestId).toBeGreaterThan(first.revealRequestId);
    openMainFile(ref, "src/index.ts");
    expect(shownFile().revealLine).toBeNull();
  });

  it("leads to the thread's own page, showing the file, from a workflow run", () => {
    const show = vi.fn();
    const stop = showPanelOnPage(ref, show);
    openMainFile(ref, "src/index.ts");
    stop();
    expect(show).toHaveBeenCalledExactlyOnceWith(tabs()[0]!.key);
  });

  it("walks a folder up and back down in one tab", () => {
    openMainFile(ref, "README.md");
    openMainFile(ref, "apps/web/src");
    const folder = shown!;

    openMainFolder(folder, "apps", "apps/web/src", false);
    expect(shownFile()).toMatchObject({ key: folder, path: "apps", folderTrail: "apps/web/src" });
    openMainFolder(folder, "", "apps/web/src", false);
    expect(shownFile()).toMatchObject({ key: folder, path: "", folderTrail: "apps/web/src" });
    openMainFolder(folder, "apps/web/src", "apps/web/src", false);
    expect(shownFile().folderTrail).toBeUndefined();
    expect(paths()).toEqual(["README.md", "apps/web/src"]);
  });
});
