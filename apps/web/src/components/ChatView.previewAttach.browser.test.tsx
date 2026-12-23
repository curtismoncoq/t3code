import { PreviewSessionLookupError } from "@t3tools/contracts/preview";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import { browserKey, useMainBrowsers } from "~/mainBrowserTabs";
import { useMainTerminals } from "~/mainTerminalTabs";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { AppRoot } from "~/AppRoot";
import { getRouter } from "~/router";
import { reconcilePreviewServerSessions } from "~/previewStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// A 1x1 PNG: screenshots go through image intake, which decodes them.
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

const desktop = vi.hoisted(() => {
  // Any bridge call the panel makes that this test does not care about resolves to a stub.
  const stub = (): unknown =>
    new Proxy(() => stub(), { get: (_target, key) => (key === "then" ? undefined : stub()) });
  const preview = {
    captureScreenshot: vi.fn(),
    readArtifact: vi.fn<(id: string, maxBytes: number) => Promise<Uint8Array>>(),
    revealArtifact: vi.fn(async () => undefined),
    recording: stub(),
  };
  const bridge = new Proxy(preview, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : stub()),
  });
  return {
    bridge,
    preview,
    recordingRuntimeTabId: null as string | null,
    stopBrowserRecording: vi.fn(),
    // While set, image compression waits on it, as a large screenshot would.
    compression: null as { started: boolean; gate: Promise<void> } | null,
  };
});

// Lets a test take the environment offline and back, as a dropped connection would.
const connection = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let offline = false;
  return {
    offlineRenders: 0,
    offline: () => offline,
    set(next: boolean) {
      offline = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
});
vi.mock(import("~/state/environments"), async (original) => {
  const [actual, { useSyncExternalStore }] = await Promise.all([original(), import("react")]);
  return {
    ...actual,
    useConnectedEnvironmentIds: () => {
      const ids = actual.useConnectedEnvironmentIds();
      if (!useSyncExternalStore(connection.subscribe, connection.offline)) return ids;
      connection.offlineRenders++;
      return [];
    },
  };
});

// The socket is the only fake layer of the app; the desktop preview host is stubbed above.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Only the Electron preview host is stubbed; the rest of the app runs as on the web.
vi.mock(import("~/components/preview/previewBridge"), async (original) => ({
  ...(await original()),
  previewBridge: desktop.bridge as never,
}));
// The desktop host owns tab state; every thread here shows one loaded desktop tab.
vi.mock(import("~/previewStateStore"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isPreviewSupportedInRuntime: () => true,
    useThreadPreviewState: ((ref: { threadId: string } | null | undefined) => {
      if (!ref) return actual.useThreadPreviewState(ref as never);
      return {
        ...actual.useThreadPreviewState(ref as never),
        activeTabId: "tab-1",
        desktopByTabId: {
          "tab-1": {
            hasWebContents: true,
            navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
            canGoBack: false,
            canGoForward: false,
            loading: false,
            zoomFactor: 1,
            pictureInPicture: false,
            colorScheme: "system",
            audioMuted: false,
            audible: false,
            controller: "none",
          },
        },
        sessions: {
          "tab-1": {
            threadId: ref.threadId,
            tabId: "tab-1",
            runtime: "desktop",
            navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
            canGoBack: false,
            canGoForward: false,
            updatedAt: "2026-07-13T00:00:00.000Z",
          },
        },
      };
    }) as never,
  };
});
vi.mock(import("~/components/preview/usePreviewSession"), async (original) => ({
  ...(await original()),
  usePreviewSession: () => {},
}));
vi.mock(import("~/lib/imageCompression"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    prepareImageForAttachment: async (
      ...args: Parameters<typeof actual.prepareImageForAttachment>
    ) => {
      const held = desktop.compression;
      if (held) {
        held.started = true;
        await held.gate;
      }
      return actual.prepareImageForAttachment(...args);
    },
  };
});
vi.mock(import("~/browser/browserRecording"), async (original) => ({
  ...(await original()),
  findActiveBrowserRecordingRuntimeTabId: () => desktop.recordingRuntimeTabId,
  stopBrowserRecording: desktop.stopBrowserRecording,
}));

// The vi.mock factories read this shared state, so each test starts from a clean copy.
function setup(recordingRuntimeTabId: string | null = null) {
  desktop.preview.captureScreenshot.mockReset();
  desktop.preview.readArtifact.mockReset();
  desktop.preview.revealArtifact.mockClear();
  desktop.stopBrowserRecording.mockReset();
  desktop.recordingRuntimeTabId = recordingRuntimeTabId;
  desktop.compression = null;
}

async function openThreadWithBrowser(
  threadIds: ReadonlyArray<string>,
  openPanel = true,
  answerSuffix = "",
  settings?: Record<string, unknown>,
) {
  // Wide enough for the docked right panel, as on a desktop window.
  await page.viewport(1600, 1000);
  await using stack = new AsyncDisposableStack();
  const threads = threadIds.map((id) => {
    const thread = threadWithHistory(id, 1);
    return {
      ...thread,
      items: thread.items.map((item) =>
        item.type === "assistant_message" ? { ...item, text: item.text + answerSuffix } : item,
      ),
    };
  });
  stack.use(
    installFakeEnvironment(threads, { acceptCommands: true, ...(settings && { settings }) }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    browserLinkTarget: "app",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText(`Answer 0 for ${threadIds[0]}.`)).toBeVisible();
  if (openPanel)
    useRightPanelStore
      .getState()
      .openBrowser(scopeThreadRef(ENVIRONMENT_ID, threads[0]!.id), "tab-1");
  // Unmounts the app, then the fake environment, as the tests' own bindings did.
  return { app: stack.move(), router, threads };
}

const draftOf = (threadId: string) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, threadId as never));

const saved = (kind: "screenshot" | "recording") =>
  kind === "screenshot"
    ? {
        id: "shot",
        path: "/artifacts/shot.png",
        mimeType: "image/png",
        sizeBytes: PNG_BYTES.length,
      }
    : { id: "clip", path: "/artifacts/clip.webm", mimeType: "video/webm", sizeBytes: 3 };

async function saveCapture(kind: "screenshot" | "recording") {
  const artifact = saved(kind);
  if (kind === "recording") {
    desktop.stopBrowserRecording.mockResolvedValue(artifact);
    desktop.preview.readArtifact.mockResolvedValue(new Uint8Array([1, 2, 3]));
    await userEvent.click(page.getByRole("button", { name: "Stop recording" }));
  } else {
    desktop.preview.captureScreenshot.mockResolvedValue(artifact);
    desktop.preview.readArtifact.mockResolvedValue(PNG_BYTES);
    await userEvent.click(page.getByRole("button", { name: "Capture screenshot" }));
  }
  await expect
    .element(page.getByText(kind === "screenshot" ? "Screenshot saved" : "Recording saved"))
    .toBeVisible();
  return artifact;
}

it.each(["screenshot", "recording"] as const)(
  "Attach to chat stages a saved %s in the open thread's composer",
  async (kind) => {
    setup(kind === "recording" ? "recording" : null);
    const { app, threads } = await openThreadWithBrowser([`thread-attach-${kind}`]);
    await using _app = app;
    const artifact = await saveCapture(kind);

    await userEvent.click(page.getByRole("button", { name: "Attach to chat" }));

    await vi.waitFor(() => {
      const draft = draftOf(threads[0]!.id);
      const staged = kind === "screenshot" ? draft?.images : draft?.files;
      expect(staged?.map((attachment) => attachment.name)).toEqual([
        artifact.path.slice(artifact.path.lastIndexOf("/") + 1),
      ]);
    });
    expect(desktop.preview.readArtifact).toHaveBeenLastCalledWith(artifact.id, expect.any(Number));
    await expect.element(page.getByText("Unable to add to chat")).not.toBeInTheDocument();
  },
);

it("moves a browser between a standalone workspace and panel without reopening it", async () => {
  setup();
  const opens = vi.fn((input: { threadId: string }) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: "tab-1",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: "http://example.com/", title: "Example" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    }),
  );
  const closes = vi.fn(() => Effect.void);
  using _open = answerRpc(WS_METHODS.previewOpen, opens);
  using _close = answerRpc(WS_METHODS.previewClose, closes);
  const { app } = await openThreadWithBrowser(["browser-move"], false);
  await using _app = app;

  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Browser/ }).click();
  const header = page.getByRole("navigation", { name: "Thread breadcrumb" });
  const browser = header.getByText("Example", { exact: true });
  const capture = page.getByRole("button", { name: "Capture screenshot" });
  await expect.element(browser).toBeVisible();
  await expect.element(capture).toBeVisible();

  await header.getByText("Thread browser-move").click();
  await expect.element(page.getByText("Answer 0 for browser-move.")).toBeVisible();
  await browser.click();
  await expect.element(capture).toBeVisible();
  await browser.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move to right panel" }).click();
  await expect.element(browser).not.toBeInTheDocument();
  await expect.element(capture).toBeVisible();

  await page.getByText("Example", { exact: true }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Open in main view" }).click();
  await expect.element(browser).toBeVisible();
  await expect.element(capture).toBeVisible();
  expect(opens).toHaveBeenCalledTimes(1);
  expect(opens.mock.calls[0]![0].threadId).toBe("browser-move");
  expect(closes).not.toHaveBeenCalled();
  expect(Object.values(useMainBrowsers.getState().tabs).map((t) => t.tabId)).toEqual(["tab-1"]);
  await header.getByRole("button", { name: "Close Example" }).click();
  await expect.element(browser).not.toBeInTheDocument();
  expect(closes).toHaveBeenCalledTimes(1);
});

it("opens chat web links beside the chat, in its own pane, or from the link menu", async () => {
  setup();
  let next = 0;
  const opens = vi.fn((input: { threadId: string; url?: string }) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: `link-${++next}`,
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    }),
  );
  using _open = answerRpc(WS_METHODS.previewOpen, opens);
  const { app, router } = await openThreadWithBrowser(
    ["link-split"],
    false,
    "\n\nSee [the docs](https://docs.example.com/guide).",
  );
  await using _app = app;
  const link = page.getByRole("link", { name: /the docs/ });
  const panes = () => document.querySelectorAll("[data-thread-pane]");
  const placed = () =>
    Object.values(useMainBrowsers.getState().tabs)
      .map((tab) => tab.tabId)
      .toSorted();

  await link.click();
  await expect.poll(placed).toEqual(["link-1"]);
  expect(opens.mock.calls[0]![0]).toMatchObject({
    threadId: "link-split",
    url: "https://docs.example.com/guide",
  });
  await expect.poll(() => panes().length).toBe(2);
  // The chat keeps focus; the browser opens in the new right split.
  expect(document.querySelector("[data-thread-pane][data-focused=true]")).toBe(panes()[0]);

  // With a split already open, the next link adds a tab to the other pane instead of splitting.
  await link.click();
  await expect.poll(placed).toEqual(["link-1", "link-2"]);
  expect(panes().length).toBe(2);

  await link.click({ button: "right" });
  const menu = page.getByRole("menu");
  await expect.element(menu.getByText("https://docs.example.com/guide")).toBeVisible();
  await expect.element(menu.getByRole("menuitem", { name: /^T3 Browser/ })).toBeVisible();
  await expect.element(menu.getByRole("menuitem", { name: /^System Browser/ })).toBeVisible();
  await menu.getByRole("menuitem", { name: /^Open in new tab/ }).click();
  await expect.poll(placed).toEqual(["link-1", "link-2", "link-3"]);
  expect(panes().length).toBe(2);

  // A browser tab took the chat's pane; return to the chat and ⌘/Ctrl-click the link.
  await page
    .getByRole("navigation", { name: "Thread breadcrumb" })
    .getByText("Thread link-split")
    .click();
  await link.click({ modifiers: ["ControlOrMeta"] });
  await expect.poll(placed).toEqual(["link-1", "link-2", "link-3", "link-4"]);
  expect(panes().length).toBe(2);
  // It opened in the chat's own (left) pane and took focus there.
  await expect.poll(() => router.state.location.state.mainToolKey).toContain("link-4");
  expect(document.querySelector("[data-thread-pane][data-focused=true]")).toBe(panes()[0]);
  expect(opens).toHaveBeenCalledTimes(4);
});

it("places a slow link against the layout and focus it finds when it opens", async () => {
  setup();
  let held: PromiseWithResolvers<void> | null = null;
  let next = 0;
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string; url?: string }) => {
    const result = {
      threadId: input.threadId,
      tabId: `slow-${++next}`,
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    };
    const gate = held?.promise;
    return gate ? Effect.promise(() => gate).pipe(Effect.as(result)) : Effect.succeed(result);
  });
  const { app, router } = await openThreadWithBrowser(
    ["link-race"],
    false,
    "\n\nSee [the docs](https://docs.example.com/guide).",
  );
  await using _app = app;
  const link = page.getByRole("link", { name: /the docs/ });
  const panes = () => document.querySelectorAll("[data-thread-pane]");
  const keyOf = (tabId: string) =>
    Object.values(useMainBrowsers.getState().tabs).find((tab) => tab.tabId === tabId)?.key;
  const layout = () => {
    const key = Object.keys(localStorage).find(
      (item) => item.startsWith("t3code:panes:v1:") && item.includes("link-race"),
    )!;
    return JSON.parse(localStorage.getItem(key)!) as {
      tree: unknown;
      placement: Record<string, string>;
    };
  };

  await link.click();
  await expect.poll(() => panes().length).toBe(2);

  // Closing the split while a link opens beside makes a new split instead of a dead pane.
  held = Promise.withResolvers();
  const second = held;
  await link.click();
  held = null;
  await page
    .elementLocator(document.querySelector('[data-thread-tab*="slow-1"]')!)
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Close split pane" }).click();
  await expect.poll(() => panes().length).toBe(1);
  second.resolve();
  await expect.poll(() => panes().length).toBe(2);
  expect(JSON.stringify(layout().tree)).toContain(layout().placement[keyOf("slow-2")!]!);

  // Focusing the other pane while a link opens "here" keeps focus where the user put it.
  held = Promise.withResolvers();
  const third = held;
  await link.click({ modifiers: ["ControlOrMeta"] });
  held = null;
  await userEvent.click(page.elementLocator(panes()[1]!));
  await expect.poll(() => panes()[1]!.getAttribute("data-focused")).toBe("true");
  const focusedKey = router.state.location.state.mainToolKey;
  third.resolve();
  await expect.poll(() => keyOf("slow-3")).toBeDefined();
  expect(router.state.location.state.mainToolKey).toBe(focusedKey);
  expect(panes()[1]!.getAttribute("data-focused")).toBe("true");
});

it("switches split pane focus with one tab click without remounting either pane", async () => {
  setup();
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string; url?: string }) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: "focus-1",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    }),
  );
  const { app, router } = await openThreadWithBrowser(
    ["pane-focus"],
    false,
    "\n\nSee [the docs](https://docs.example.com/guide).",
  );
  await using _app = app;
  const panes = () => document.querySelectorAll<HTMLElement>("[data-thread-pane]");
  await page.getByRole("link", { name: /the docs/ }).click();
  await expect.poll(() => panes().length).toBe(2);
  const [left, right] = panes();
  const answer = page.getByText("Answer 0 for pane-focus.").element();
  const tab = (pane: HTMLElement, match: string) =>
    page.elementLocator(pane.querySelector(`[data-thread-tab*="${match}"] button`)!);

  for (let round = 0; round < 3; round++) {
    await tab(right!, "focus-1").click();
    await expect.poll(() => right!.dataset.focused).toBe("true");
    expect(router.state.location.state.mainToolKey).toContain("focus-1");
    expect(left!.dataset.focused).toBe("false");
    // Focus left the chat's composer, so nothing there pulls the chat pane back.
    expect(left!.contains(document.activeElement)).toBe(false);

    await tab(left!, "pane-focus").click();
    await expect.poll(() => left!.dataset.focused).toBe("true");
    expect(router.state.location.state.mainToolKey).toBeUndefined();
    expect(right!.dataset.focused).toBe("false");
  }
  // Neither pane remounted: the same elements still show the same content.
  expect([...panes()]).toEqual([left, right]);
  expect(answer.isConnected).toBe(true);
  expect(page.getByText("Answer 0 for pane-focus.").element()).toBe(answer);
});

it("leaves a pane with its thread details popover open in one tab click", async () => {
  setup();
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string; url?: string }) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: "details-1",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    }),
  );
  const { app, threads } = await openThreadWithBrowser(
    ["pane-details"],
    false,
    "\n\nSee [the docs](https://docs.example.com/guide).",
  );
  await using _app = app;
  const panes = () => document.querySelectorAll<HTMLElement>("[data-thread-pane]");
  await page.getByRole("link", { name: /the docs/ }).click();
  await expect.poll(() => panes().length).toBe(2);
  const [left, right] = panes();
  const tab = (pane: HTMLElement, match: string) =>
    page.elementLocator(pane.querySelector(`[data-thread-tab*="${match}"] button`)!);

  for (let round = 0; round < 2; round++) {
    useRightPanelStore
      .getState()
      .setThreadPanelOpen(scopeThreadRef(ENVIRONMENT_ID, threads[0]!.id), "popover", true);
    await expect
      .poll(() => document.querySelector("[data-thread-details-card]") !== null)
      .toBe(true);
    await tab(right!, "details-1").click();
    await expect.poll(() => right!.dataset.focused).toBe("true");
    // The closing details hand focus back to their trigger; that must not pull the pane back.
    await expect.poll(() => document.querySelector("[data-thread-details-card]")).toBeNull();
    expect(right!.dataset.focused).toBe("true");
    await tab(left!, "pane-details").click();
    await expect.poll(() => left!.dataset.focused).toBe("true");
  }
});

it("focuses a terminal tab in the other pane with one click", async () => {
  setup();
  const { app } = await openThreadWithBrowser(["pane-terminal"], false);
  await using _app = app;
  const panes = () => document.querySelectorAll<HTMLElement>("[data-thread-pane]");
  await page.getByRole("button", { name: "New tab", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Terminal/ }).click();
  const terminalTab = () => document.querySelector<HTMLElement>('[data-thread-tab^="terminal:"]');
  await expect.poll(terminalTab).not.toBeNull();
  await page.elementLocator(terminalTab()!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move tab to split" }).hover();
  await page.getByRole("menuitem", { name: "Right" }).click();
  await expect.poll(() => panes().length).toBe(2);
  // Queried each time: the regression remounted panes, which this must not depend on.
  const left = () => panes()[0]!;
  const right = () => panes()[1]!;
  const chatTab = () =>
    page.elementLocator(left().querySelector('[data-thread-tab*="pane-terminal"] button')!);
  const termTab = () =>
    page.elementLocator(right().querySelector('[data-thread-tab^="terminal:"] button')!);
  const terminalHasFocus = () =>
    !!document.activeElement?.closest('[data-terminal-owner="main"]') &&
    right().contains(document.activeElement);

  for (let round = 0; round < 2; round++) {
    await chatTab().click();
    await expect.poll(() => left().dataset.focused).toBe("true");
    expect(right().contains(document.activeElement)).toBe(false);
    await termTab().click();
    await expect.poll(() => right().dataset.focused).toBe("true");
    await expect.poll(terminalHasFocus).toBe(true);
    expect(right().dataset.focused).toBe("true");
  }
});

it("opens a new agent in the browser or terminal pane that asked for it", async () => {
  setup();
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string; url?: string }) =>
    Effect.succeed({
      threadId: input.threadId,
      tabId: "agent-page",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    }),
  );
  const { app, router } = await openThreadWithBrowser(
    ["agent-pane"],
    false,
    "\n\nSee [the docs](https://docs.example.com/guide).",
    { threadGroupsEnabled: true },
  );
  await using _app = app;
  const panes = () => document.querySelectorAll<HTMLElement>("[data-thread-pane]");
  const answer = "Answer 0 for agent-pane.";
  const addAgent = async (pane: HTMLElement) => {
    await page.elementLocator(pane).getByRole("button", { name: "New tab", exact: true }).click();
    await page.getByRole("menuitem", { name: /^Agent/ }).click();
    await expect.poll(() => router.state.location.pathname).toMatch(/^\/draft\//);
  };
  const expectDraftIn = async (index: number) => {
    await expect.poll(() => panes()[index]?.dataset.focused).toBe("true");
    expect(panes().length).toBe(2);
    expect(panes()[index]!.textContent).not.toContain(answer);
    expect(panes()[1 - index]!.textContent).toContain(answer);
  };

  // The browser opens beside the chat, then the browser-only pane adds an agent.
  await page.getByRole("link", { name: /the docs/ }).click();
  await expect.poll(() => panes().length).toBe(2);
  await page
    .elementLocator(panes()[1]!.querySelector('[data-thread-tab*="agent-page"] button')!)
    .click();
  await expect.poll(() => panes()[1]!.dataset.focused).toBe("true");
  await addAgent(panes()[1]!);
  await expectDraftIn(1);
  expect(panes()[1]!.querySelector('[data-thread-tab*="agent-page"]')).not.toBeNull();

  // Back on the chat, a terminal moved to a split on its left adds an agent there.
  router.history.back();
  await expect.poll(() => router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/agent-pane`);
  await page
    .elementLocator(panes()[0]!.querySelector('[data-thread-tab*="agent-pane"] button')!)
    .click();
  await page
    .elementLocator(panes()[0]!)
    .getByRole("button", { name: "New tab", exact: true })
    .click();
  await page.getByRole("menuitem", { name: /^Terminal/ }).click();
  const terminalTab = () => document.querySelector<HTMLElement>('[data-thread-tab^="terminal:"]');
  await expect.poll(terminalTab).not.toBeNull();
  await page.elementLocator(terminalTab()!).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move tab to split" }).hover();
  await page.getByRole("menuitem", { name: "Left" }).click();
  await expect
    .poll(() => panes()[0]!.querySelector('[data-thread-tab^="terminal:"]'))
    .not.toBeNull();
  await page
    .elementLocator(panes()[0]!.querySelector('[data-thread-tab^="terminal:"] button')!)
    .click();
  await expect.poll(() => panes()[0]!.dataset.focused).toBe("true");
  await addAgent(panes()[0]!);
  await expect.poll(() => panes()[0]!.dataset.focused).toBe("true");
  expect(panes()[0]!.textContent).not.toContain(answer);
  expect([...panes()].some((pane) => pane.textContent?.includes(answer))).toBe(true);
});

it("focuses the URL field of a browser opened from the new tab menu", async () => {
  setup();
  let held: PromiseWithResolvers<void> | null = null;
  let next = 0;
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string }) => {
    const result = {
      threadId: input.threadId,
      tabId: `blank-${++next}`,
      runtime: "desktop",
      navStatus: { _tag: "Idle" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    };
    const gate = held?.promise;
    return gate ? Effect.promise(() => gate).pipe(Effect.as(result)) : Effect.succeed(result);
  });
  const { app } = await openThreadWithBrowser(["url-focus"], false);
  await using _app = app;
  const trigger = page.getByRole("button", { name: "New tab", exact: true });
  const url = () => document.querySelector<HTMLElement>('input[aria-label="Search or enter URL"]');

  await userEvent.click(trigger);
  await userEvent.keyboard("b");
  await expect.poll(url).not.toBeNull();
  await expect.poll(() => document.activeElement).toBe(url());
  expect(url()!.matches(":focus-visible")).toBe(true);

  // A page that opens after the user moved focus out of the pane leaves that focus alone.
  await page
    .getByRole("navigation", { name: "Thread breadcrumb" })
    .getByText("Thread url-focus")
    .click();
  await expect.poll(url).toBeNull();
  held = Promise.withResolvers();
  const slow = held;
  await userEvent.click(trigger);
  await userEvent.keyboard("b");
  held = null;
  const outside = [...document.querySelectorAll<HTMLElement>("button")].find(
    (button) => !button.closest("[data-thread-pane]"),
  )!;
  outside.focus();
  slow.resolve();
  await expect.poll(url).not.toBeNull();
  expect(document.activeElement).toBe(outside);

  // Escape still closes the menu with focus back on its trigger.
  await userEvent.click(trigger);
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  expect(document.activeElement).toBe(trigger.element());
});

it("restores each device's workspace layout after a restart", async () => {
  setup();
  await page.viewport(1600, 1000);
  const ids = ["restore-a", "restore-b", "restore-c"];
  const threads = ids.map((id) => ({
    ...threadWithHistory(id, 1),
    group: { id: "g-restore", name: "Restore" },
  }));
  const ref = (id: string) => scopeThreadRef(ENVIRONMENT_ID, id as never);
  const a = scopedThreadKey(ref("restore-a"));
  const b = scopedThreadKey(ref("restore-b"));
  const c = scopedThreadKey(ref("restore-c"));
  const terminal = "terminal:" + JSON.stringify([a, "term-1"]);
  const browser = browserKey(ref("restore-a"), "tab-1");
  const workspace = "group:g-restore:active";
  const deviceA = {
    [`t3code:thread-tabs:v1:${workspace}`]: {
      order: [c, terminal, a, b, browser],
      pinned: [b],
      hidden: [c],
    },
    [`t3code:panes:v1:${workspace}`]: {
      tree: { id: "split", vertical: false, ratio: 0.3, first: "main", second: "side" },
      placement: { [a]: "main", [b]: "main", [terminal]: "side", [browser]: "side" },
      selections: { main: b, side: browser },
    },
    [`t3code:pane-focus:v1:${workspace}`]: browser,
    "t3code:main-terminals:v1": {
      state: {
        tabs: { [terminal]: { key: terminal, owner: a, terminalId: "term-1", title: "Dev" } },
      },
      version: 0,
    },
    "t3code:main-browsers:v1": {
      state: { tabs: { [browser]: { key: browser, owner: a, tabId: "tab-1", unread: false } } },
      version: 0,
    },
  };
  const deviceB = {
    [`t3code:thread-tabs:v1:${workspace}`]: { order: [b, a, c], pinned: [], hidden: [] },
  };
  // Each launch starts from one device's storage, as a restarted app reads only its own.
  async function launch(storage: Record<string, unknown>, threadId: string) {
    useMainTerminals.setState({ tabs: {} });
    useMainBrowsers.setState({ tabs: {} });
    localStorage.clear();
    for (const [key, value] of Object.entries(storage))
      localStorage.setItem(key, JSON.stringify(value));
    await useMainTerminals.persist.rehydrate();
    await useMainBrowsers.persist.rehydrate();
    const stack = new AsyncDisposableStack();
    stack.use(installFakeEnvironment(threads, { settings: { threadGroupsEnabled: true } }));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threadId}`] }),
    );
    await router.load();
    stack.use(await render(<AppRoot router={router} />, { router: false }));
    // A restored tool focus can leave the routed thread unselected in its pane.
    await expect
      .poll(() => document.querySelector("[data-thread-pane] [data-thread-tab]"))
      .toBeTruthy();
    return stack;
  }
  const panes = () => [...document.querySelectorAll<HTMLElement>("[data-thread-pane]")];
  const tabs = (pane: HTMLElement) =>
    [...pane.querySelectorAll<HTMLElement>("[data-thread-tab]")].map(
      (tab) => tab.dataset.threadTab,
    );
  const selected = (pane: HTMLElement) =>
    pane.querySelector<HTMLElement>('[data-thread-tab][aria-current="page"]')?.dataset.threadTab;

  const first = await launch(deviceA, "restore-a");
  await expect.poll(() => panes().length).toBe(2);
  const [left, right] = panes();
  expect(left!.style.width).toBe("30%");
  // Pinned first, the hidden thread left out, each pane's own selection, and the browser that
  // had focus keeps it although the launch route names only its thread.
  expect(tabs(left!)).toEqual([b, a]);
  expect(tabs(right!)).toEqual([terminal, browser]);
  expect(selected(left!)).toBe(b);
  expect(selected(right!)).toBe(browser);
  await expect.poll(() => right!.dataset.focused).toBe("true");

  // Choosing the browser's own thread in the sidebar focuses the thread.
  await page.getByText("Thread restore-a").first().click();
  await expect.poll(() => panes()[0]!.dataset.focused).toBe("true");
  expect(selected(panes()[0]!)).toBe(a);
  expect(selected(panes()[1]!)).toBe(browser);

  // The sidebar opens a hidden thread in the focused pane and keeps the rest of the layout.
  await page.getByText("Thread restore-c").first().click();
  await expect.poll(() => selected(panes()[0]!)).toBe(c);
  expect(tabs(panes()[0]!)).toEqual([b, c, a]);
  expect(selected(panes()[1]!)).toBe(browser);
  const savedA = Object.fromEntries(
    Object.keys(deviceA).map((key) => [key, JSON.parse(localStorage.getItem(key)!)]),
  );
  expect(savedA[`t3code:thread-tabs:v1:${workspace}`].hidden).toEqual([]);
  await first.disposeAsync();

  // Another device's storage has its own layout for the same group.
  const second = await launch(deviceB, "restore-b");
  await expect.poll(() => tabs(panes()[0]!)).toEqual([b, a, c]);
  expect(panes().length).toBe(1);
  await second.disposeAsync();

  // Relaunching the first device brings back its split, tools and the thread it last revealed.
  const third = await launch(savedA, "restore-c");
  await expect.poll(() => panes().length).toBe(2);
  expect(panes()[0]!.style.width).toBe("30%");
  expect(tabs(panes()[0]!)).toEqual([b, c, a]);
  expect(tabs(panes()[1]!)).toEqual([terminal, browser]);
  expect(selected(panes()[1]!)).toBe(browser);
  expect(panes()[0]!.dataset.focused).toBe("true");
  await third.disposeAsync();

  // A focused terminal comes back too; a saved tab that no longer exists leaves the thread focused.
  const fourth = await launch(
    { ...savedA, [`t3code:pane-focus:v1:${workspace}`]: terminal },
    "restore-a",
  );
  await expect.poll(() => selected(panes()[1]!)).toBe(terminal);
  expect(panes()[1]!.dataset.focused).toBe("true");
  await fourth.disposeAsync();
  const fifth = await launch(
    { ...savedA, [`t3code:pane-focus:v1:${workspace}`]: "terminal:gone" },
    "restore-a",
  );
  await using _fifth = fifth;
  await expect.poll(() => panes()[0]!.dataset.focused).toBe("true");
  expect(selected(panes()[0]!)).toBe(a);
});

it("reopens a workspace browser's page that a server restart closed, in the same tab", async () => {
  setup();
  const ref = scopeThreadRef(ENVIRONMENT_ID, "restore-page" as never);
  const owner = scopedThreadKey(ref);
  const key = browserKey(ref, "tab-gone");
  useMainBrowsers.setState({
    tabs: {
      [key]: {
        key,
        owner,
        tabId: "tab-gone",
        unread: false,
        restore: { url: "http://example.com/docs", epoch: "before-restart", profileId: "work" },
      },
    },
  });
  localStorage.setItem(
    `t3code:panes:v1:${owner}`,
    JSON.stringify({
      tree: { id: "split", vertical: false, ratio: 0.5, first: "main", second: "side" },
      placement: { [owner]: "main", [key]: "side" },
      selections: { side: key },
    }),
  );
  const opened: Array<{ url?: string; profileId?: string }> = [];
  using _open = answerRpc(WS_METHODS.previewOpen, (input: { threadId: string; url?: string }) => {
    opened.push(input);
    // The first reopen fails, as it would while the server is still starting.
    if (opened.length === 1)
      return Effect.fail(new PreviewSessionLookupError({ threadId: input.threadId, tabId: "" }));
    return Effect.succeed({
      threadId: input.threadId,
      tabId: "tab-1",
      runtime: "desktop",
      navStatus: { _tag: "Success", url: input.url ?? "", title: "Docs" },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-07-13T00:00:00.000Z",
    });
  });
  const { app } = await openThreadWithBrowser(["restore-page"], false);
  await using _app = app;
  reconcilePreviewServerSessions(ref, { sessions: [], serverEpoch: "after-restart", revision: 1 });

  await expect.poll(() => opened.length).toBe(1);
  expect(useMainBrowsers.getState().tabs[key]?.tabId).toBe("tab-gone");
  // A reconnect retries the page in the same tab and browser profile.
  connection.set(true);
  await expect.poll(() => connection.offlineRenders).toBeGreaterThan(0);
  connection.set(false);
  await expect.poll(() => useMainBrowsers.getState().tabs[key]?.tabId).toBe("tab-1");
  expect(opened).toEqual([
    expect.objectContaining({ url: "http://example.com/docs", profileId: "work" }),
    expect.objectContaining({ url: "http://example.com/docs", profileId: "work" }),
  ]);
  expect(Object.keys(useMainBrowsers.getState().tabs)).toEqual([key]);
  const side = document.querySelectorAll<HTMLElement>("[data-thread-pane]")[1]!;
  expect(side.querySelector(`[data-thread-tab="${CSS.escape(key)}"]`)).not.toBeNull();
  expect(useRightPanelStore.getState().byThreadKey[owner]?.surfaces ?? []).not.toContainEqual(
    expect.objectContaining({ id: "browser:tab-1" }),
  );
});
