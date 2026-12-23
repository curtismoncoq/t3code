import { ArrowLeftRightIcon, ArrowUpDownIcon } from "lucide-react";
import { useMainBrowsers, placeMainBrowser, requestBrowserUrlFocus } from "~/mainBrowserTabs";
import { setActivePreviewTab } from "~/previewStateStore";
import { registerMainFileView, useMainFiles } from "~/mainFileTabs";
import { useMainTerminals } from "~/mainTerminalTabs";
import { focusTerminal } from "~/lib/terminalFocus";
import { useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { use, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { T } from "gt-react";
import { startWorkspaceTabDrag } from "./chat/workspaceTabDrag";
import { usePanelNavigationSuppression, usePanelAnimationSettings } from "~/panelAnimations";
import { bindWorkspaceDrawer } from "~/terminalUiStateStore";
import { ComposerHandleContext } from "~/composerHandleContext";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { randomUUID, cn } from "~/lib/utils";
import {
  agentDraftSlot,
  defaultPanes,
  FocusedTab,
  occupiedTree,
  paneIds,
  PaneLayout,
  paneFocusStorageKey,
  panesStorageKey,
  resizePane,
  splitPane,
  type PaneTree,
} from "~/paneLayout";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import { buildThreadRouteParams } from "~/threadRoutes";
import { workspaceTabs, threadShellKey, useTabLayout, useThreadWorkspace } from "~/threadWorkspace";
import type { ThreadShell } from "~/types";
import ChatView from "./ChatView";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { ThreadPaneContext, type TabDrop } from "./chat/threadPaneContext";
import { BrowserSurfaceLayoutContext } from "~/browser/BrowserSurfaceSlot";

function Divider({
  node,
  resize,
}: {
  node: Exclude<PaneTree, string>;
  resize: (ratio: number, commit: boolean) => void;
}) {
  const vertical = node.vertical;
  return (
    <div
      role="separator"
      aria-orientation={vertical ? "horizontal" : "vertical"}
      aria-valuemin={10}
      aria-valuemax={90}
      aria-valuenow={Math.round(node.ratio * 100)}
      tabIndex={0}
      className={cn(
        "pointer-events-auto relative z-20 shrink-0 touch-none select-none bg-border after:absolute after:-inset-1 hover:bg-primary focus-visible:bg-primary",
        vertical ? "h-px cursor-row-resize" : "w-px cursor-col-resize",
      )}
      onKeyDown={(event) => {
        const delta =
          event.key === (vertical ? "ArrowUp" : "ArrowLeft")
            ? -0.05
            : event.key === (vertical ? "ArrowDown" : "ArrowRight")
              ? 0.05
              : 0;
        if (delta) {
          event.preventDefault();
          resize(node.ratio + delta, true);
        }
      }}
      onDoubleClick={() => resize(0.5, true)}
      onPointerDown={(event) => {
        if (event.button === 0) {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        if (box)
          resize(
            vertical
              ? (event.clientY - box.top) / box.height
              : (event.clientX - box.left) / box.width,
            false,
          );
      }}
      onLostPointerCapture={() => resize(node.ratio, true)}
    />
  );
}

// Per router, so per app launch: the tab to focus while the launch entry shows a thread only.
const launchFocus = new WeakMap<
  object,
  { location: string; workspace: string; key: string } | null
>();

/**
 * A restart reopens only the thread's route, so the tool tab that had focus in its workspace is
 * restored from this device's storage. Any later navigation, even to the same thread, wins.
 */
function restoredLaunchFocus(
  router: object,
  location: { readonly __TSR_index: number; readonly __TSR_key?: string | undefined },
  threadOnly: boolean,
  workspace: string,
  owner: string,
  tools: Record<string, { readonly owner: string }>,
) {
  const entry = location.__TSR_key;
  if (!launchFocus.has(router)) {
    const key =
      threadOnly && location.__TSR_index === 0 && entry
        ? readLocalStorageValue(paneFocusStorageKey(workspace), null, FocusedTab)
        : null;
    launchFocus.set(router, key && entry ? { location: entry, workspace, key } : null);
  }
  const saved = launchFocus.get(router);
  if (!threadOnly || !saved || saved.location !== entry || saved.workspace !== workspace)
    return undefined;
  return tools[saved.key]?.owner === owner ? saved.key : undefined;
}

const NO_TOOLS = {};

/**
 * Gives the threads of `source`'s workspace their tabs and panes. `draftKey` is the shown thread
 * while it has no shell of its own: a new agent tab of `source`, or any new thread without one.
 */
export function ThreadPanes({
  source,
  children,
  draftKey,
}: { children: ReactNode } & (
  | { source: ThreadShell; draftKey?: string | undefined }
  | { source: ThreadShell | null; draftKey: string }
)) {
  const view = useThreadWorkspace(source);
  return (
    <PaneGroup
      workspace={view?.workspace ?? draftKey!}
      sourceKey={source ? threadShellKey(source) : draftKey!}
      draftKey={draftKey}
      threads={view?.threads ?? []}
    >
      {children}
    </PaneGroup>
  );
}

/** A thread in its own window: its chat, and the files opened there beside it. */
export function ThreadPopoutChat({
  threadRef,
  shell,
}: {
  threadRef: ScopedThreadRef;
  /** Null until the thread is listed. */
  shell: ThreadShell | null;
}) {
  const key = scopedThreadKey(threadRef);
  return (
    <PaneGroup
      popout
      workspace={`popout:${key}`}
      sourceKey={key}
      draftKey={shell ? undefined : key}
      threads={shell ? [shell] : []}
    >
      <ChatView
        environmentId={threadRef.environmentId}
        threadId={threadRef.threadId}
        routeKind="server"
      />
    </PaneGroup>
  );
}

function PaneGroup({
  popout = false,
  workspace,
  sourceKey,
  draftKey,
  threads,
  children,
}: {
  popout?: boolean;
  workspace: string;
  sourceKey: string;
  draftKey?: string | undefined;
  threads: readonly ThreadShell[];
  children: ReactNode;
}) {
  const navigate = useNavigate();
  const router = useRouter();
  const background = use(BackgroundThreadContext);
  const localComposer = useRef(null);
  const composer = use(ComposerHandleContext) ?? localComposer;
  const [layout, setLayout] = useTabLayout(workspace);
  const [panes, setPanes] = useLocalStorage(panesStorageKey(workspace), defaultPanes, PaneLayout);
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const mainTerminals = useMainTerminals((state) => state.tabs);
  const mainBrowsers = useMainBrowsers((state) => state.tabs);
  // A pop-out keeps these in its panel.
  const terminals: typeof mainTerminals = popout ? NO_TOOLS : mainTerminals;
  const browsers: typeof mainBrowsers = popout ? NO_TOOLS : mainBrowsers;
  const files = useMainFiles((state) => state.tabs);
  const toolOwner = (key: string) => (terminals[key] ?? browsers[key] ?? files[key])?.owner;
  const routeState = useRouterState({ select: (state) => state.location.state });
  // The route is the main window's, so a pop-out selects its tabs itself.
  const [popoutTab, setPopoutTab] = useState<string>();
  const routeTab = popout ? popoutTab : routeState.mainToolKey;
  const owner = draftKey ?? sourceKey;
  const launchTab =
    background || popout
      ? undefined
      : restoredLaunchFocus(router, routeState, !routeTab && !draftKey, workspace, owner, {
          ...terminals,
          ...browsers,
          ...files,
        });
  const current = routeTab && toolOwner(routeTab) === owner ? routeTab : (launchTab ?? owner);
  const candidates = threads.filter((member) => {
    const key = threadShellKey(member);
    return key === sourceKey || !popouts.some((item) => item.key === key);
  });
  const visible = workspaceTabs(candidates, layout, current, terminals, browsers, files).map(
    (item) => item.key,
  );
  if (draftKey) {
    visible.push(draftKey);
    for (const tools of [terminals, browsers, files])
      for (const tool of Object.values(tools)) if (tool.owner === draftKey) visible.push(tool.key);
  }
  if (!visible.includes(current)) visible.push(current);
  const ids = paneIds(panes.tree);
  const primary = ids.includes("main") ? "main" : ids[0]!;
  const draftSlot = draftKey ? panes.placement[agentDraftSlot(sourceKey)] : undefined;
  const placement: Record<string, string> = {};
  for (const key of visible) {
    const pane =
      key === draftKey
        ? (draftSlot ?? panes.placement[key] ?? panes.placement[sourceKey])
        : panes.placement[key];
    placement[key] = pane && ids.includes(pane) ? pane : primary;
  }
  const draftPane = draftKey ? placement[draftKey] : undefined;
  const tree = occupiedTree(panes.tree, new Set(Object.values(placement))) ?? primary;
  const focused = placement[current]!;
  const selections = new Map<string, string>();
  for (const key of visible) {
    const id = placement[key]!;
    if (!selections.has(id) || panes.selections[id] === key) selections.set(id, key);
  }
  selections.set(focused, current);
  const split = typeof tree !== "string";
  const [dragRatio, setDragRatio] = useState<{ id: string; ratio: number } | null>(null);
  const [preview, setPreview] = useState<TabDrop | null>(null);
  // React keys of panes whose content moved to another pane id, so the moved view stays mounted.
  const [mounts, setMounts] = useState<Record<string, string>>({});
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const [panelRow, setPanelRow] = useState<HTMLDivElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef<(() => void) | null>(null);
  const recentPanes = useRef<string[]>([]);
  const keyboardInput = useRef(false);
  const live = useRef<{
    workspace: string;
    current: string;
    focused: string;
    ids: string[];
    placement: Record<string, string>;
    open: (key: string) => void;
  } | null>(null);
  const animations = usePanelAnimationSettings();
  const changingLayout = usePanelNavigationSuppression(
    JSON.stringify([current, focused, paneIds(tree)]),
    animations.active,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore drawer visibility before the incoming thread paints, then follow terminal actions.
  useLayoutEffect(() => {
    const ref = parseScopedThreadKey(owner);
    const unsubscribe =
      ref && !background && !popout ? bindWorkspaceDrawer(workspace, ref) : undefined;
    return () => {
      unsubscribe?.();
      drag.current?.();
      drag.current = null;
    };
  }, [workspace, owner, background, popout]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tracks the last input kind so only keyboard focus moves activate a pane.
  useEffect(() => {
    const doc = root.current?.ownerDocument;
    if (!doc) return;
    const pointer = () => {
      keyboardInput.current = false;
    };
    const keyboard = () => {
      keyboardInput.current = true;
    };
    doc.addEventListener("pointerdown", pointer, true);
    doc.addEventListener("keydown", keyboard, true);
    return () => {
      doc.removeEventListener("pointerdown", pointer, true);
      doc.removeEventListener("keydown", keyboard, true);
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Records a restored launch focus in the route, so selecting the thread itself navigates back to it.
  useLayoutEffect(() => {
    if (launchTab && !routeTab)
      void navigate({
        to: ".",
        state: (prev) => ({ ...prev, mainToolKey: launchTab }),
        replace: true,
      });
  }, [launchTab, routeTab, navigate]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Saves the focused tab so the next launch can restore it.
  useLayoutEffect(() => {
    if (!background && !draftKey && !popout)
      writeLocalStorageValue(paneFocusStorageKey(workspace), current, null, FocusedTab);
  }, [workspace, current, background, draftKey, popout]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Remember pane focus order so links open beside in the pane used last.
  useLayoutEffect(() => {
    recentPanes.current = [focused, ...recentPanes.current.filter((id) => id !== focused)];
  }, [focused]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the selected thread in its pane when sidebar navigation focuses another pane, and settle a new agent draft in the pane that asked for it.
  useLayoutEffect(() => {
    if (draftKey && draftPane && draftSlot !== undefined) {
      setPanes((prev) => {
        const next = { ...prev.placement, [draftKey]: draftPane };
        delete next[agentDraftSlot(sourceKey)];
        return { ...prev, placement: next };
      });
      return;
    }
    if (!split) return;
    if (draftKey && panes.placement[current] !== focused) {
      setPanes((prev) => ({ ...prev, placement: { ...prev.placement, [current]: focused } }));
    } else if (!draftKey && panes.selections[focused] !== current) {
      setPanes((prev) => ({ ...prev, selections: { ...prev.selections, [focused]: current } }));
    }
  }, [
    current,
    focused,
    split,
    draftKey,
    draftPane,
    draftSlot,
    sourceKey,
    panes.placement,
    panes.selections,
    setPanes,
  ]);
  // Tab presses never move DOM focus, so focus left in another pane (or its page) would keep
  // taking keys, and its focus events would pull that pane back.
  function releaseFocus(pane: string | undefined, tabId: string | undefined) {
    // Duck-typed: a thread pop-out's elements come from another window's HTMLElement.
    const active = root.current?.ownerDocument.activeElement as HTMLElement | null | undefined;
    if (!pane || !active) return;
    const page = active.getAttribute("data-preview-server-tab");
    if (page !== null ? page === tabId : !root.current?.contains(active)) return;
    if (!active.closest(`[data-thread-pane="${CSS.escape(pane)}"]`)) active.blur();
  }
  function open(key: string) {
    const tool =
      useMainTerminals.getState().tabs[key] ??
      useMainBrowsers.getState().tabs[key] ??
      useMainFiles.getState().tabs[key];
    const ref = parseScopedThreadKey(tool?.owner ?? key);
    if (!ref) return;
    if (key !== current)
      releaseFocus(placement[key], tool && "tabId" in tool ? tool.tabId : undefined);
    if (tool && "terminalId" in tool) focusTerminal(ref, tool.terminalId);
    else if (tool && "tabId" in tool) {
      setActivePreviewTab(ref, tool.tabId);
      if (tool.unread) useMainBrowsers.getState().put({ ...tool, unread: false });
    }
    if (key === current) return;
    const state = tool ? { mainToolKey: key } : {};
    if (popout) setPopoutTab(tool ? key : undefined);
    else if (draftKey && (tool?.owner ?? key) === draftKey) void navigate({ to: ".", state });
    else
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(ref),
        state,
      });
  }
  /** The pane a thread's file opens in: the focused one, unless only another shows the thread. */
  function filePane(fileOwner: string) {
    if (fileOwner === owner) return focused;
    const showing = [...selections].find(([, key]) => (toolOwner(key) ?? key) === fileOwner);
    return showing?.[0] ?? focused;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Previews and files open from outside this render; place their tabs against the latest committed layout.
  useLayoutEffect(() => {
    live.current = { workspace, current, focused, ids: paneIds(tree), placement, open };
    const unregister = registerMainFileView({
      shows: (fileOwner) =>
        fileOwner === owner || candidates.some((member) => threadShellKey(member) === fileOwner),
      paneKeys: (fileOwner) => visible.filter((key) => placement[key] === filePane(fileOwner)),
      open: (key, fileOwner) => {
        const pane = filePane(fileOwner);
        if (!placement[key])
          setPanes((prev) => ({
            ...prev,
            placement: { ...prev.placement, [key]: pane },
            selections: { ...prev.selections, [pane]: key },
          }));
        open(key);
      },
    });
    return () => {
      live.current = null;
      unregister();
    };
  });
  function move(key: string, drop: TabDrop) {
    const target = drop.pane;
    const origin = placement[key];
    if (!origin || !selections.has(target)) return;
    useMainFiles.getState().keep(key);
    if (!drop.direction) {
      if (drop.before === key) return;
      const order = visible.filter((item) => item !== key);
      const index = drop.before ? order.indexOf(drop.before) : -1;
      order.splice(index < 0 ? order.length : index, 0, key);
      setLayout((prev) => ({
        ...prev,
        order: [...order, ...prev.order.filter((item) => !order.includes(item))],
      }));
      if (origin === target) return;
    }
    if (origin === target && !visible.some((other) => other !== key && placement[other] === origin))
      return;
    if (drop.swap) {
      const swapped = { ...placement };
      for (const tab of visible) {
        if (placement[tab] === target) swapped[tab] = origin;
        else if (placement[tab] === origin) swapped[tab] = target;
      }
      setMounts((prev) => ({
        ...prev,
        [origin]: prev[target] ?? target,
        [target]: prev[origin] ?? origin,
      }));
      setPanes({
        tree,
        placement: swapped,
        selections: {
          ...Object.fromEntries(selections),
          [origin]: selections.get(target)!,
          [target]: key,
        },
      });
      open(key);
      return;
    }
    const destination = drop.direction ? randomUUID() : target;
    const nextTree = drop.direction ? splitPane(tree, target, destination, drop.direction) : tree;
    const nextPlacement = { ...placement, [key]: destination };
    const nextSelections = Object.fromEntries(selections);
    nextSelections[destination] = key;
    if (selections.get(origin) === key && origin !== destination)
      setMounts((prev) => ({
        ...prev,
        [destination]: prev[origin] ?? origin,
        [origin]: randomUUID(),
      }));
    setPanes({
      tree: occupiedTree(nextTree, new Set(Object.values(nextPlacement))) ?? destination,
      placement: nextPlacement,
      selections: nextSelections,
    });
    open(key);
  }
  function beginDrag(key: string, event: React.PointerEvent<HTMLDivElement>) {
    const origin = placement[key];
    if (
      !root.current ||
      !origin ||
      event.button !== 0 ||
      !event.isPrimary ||
      (event.target as Element).closest("input,.group\\/close")
    )
      return;
    event.preventDefault();
    drag.current?.();
    const last = !visible.some((item) => item !== key && placement[item] === origin);
    drag.current = startWorkspaceTabDrag(
      event,
      root.current,
      tree,
      origin,
      last,
      setPreview,
      (drop) => {
        drag.current = null;
        setPreview(null);
        if (drop) move(key, drop);
      },
    );
  }
  function overlay(node: PaneTree) {
    const direction = preview?.swap ? null : preview?.direction;
    const SwapIcon =
      preview?.direction === "up" || preview?.direction === "down"
        ? ArrowUpDownIcon
        : ArrowLeftRightIcon;
    return (
      preview?.pane === node && (
        <div
          data-split-preview={preview.swap ? "swap" : (direction ?? "join")}
          className={cn(
            "pointer-events-none absolute inset-0 z-50 rounded-md border-2 border-primary/70 bg-primary/15",
            direction === "up" && "bottom-1/2",
            direction === "down" && "top-1/2",
            direction === "left" && "right-1/2",
            direction === "right" && "left-1/2",
          )}
        >
          {direction && (
            <span className="absolute bottom-2 left-2 rounded-sm bg-primary/20 px-1.5 py-0.5 text-xs font-medium text-foreground">
              <T>New split</T>
            </span>
          )}
          {preview.swap && (
            <SwapIcon
              aria-hidden="true"
              className="absolute inset-0 m-auto size-9 rounded-lg bg-popover p-2 text-popover-foreground shadow-sm"
            />
          )}
        </div>
      )
    );
  }
  // Panes are flat siblings keyed by pane, so a split changing depth or focus moving between
  // panes keeps every ChatView (and its terminal, browser and panel portals) mounted.
  function renderPane(node: PaneTree, x = 0, y = 0, width = 100, height = 100): ReactNode[] {
    const bounds = { left: x + "%", top: y + "%", width: width + "%", height: height + "%" };
    if (typeof node !== "string") {
      const branch = dragRatio?.id === node.id ? { ...node, ratio: dragRatio.ratio } : node;
      const dx = node.vertical ? 0 : width * branch.ratio;
      const dy = node.vertical ? height * branch.ratio : 0;
      return [
        ...renderPane(node.first, x, y, node.vertical ? width : dx, node.vertical ? dy : height),
        <div
          key={"divider:" + node.id}
          style={bounds}
          className={cn("pointer-events-none absolute flex", node.vertical && "flex-col")}
        >
          <div style={{ flexBasis: branch.ratio * 100 + "%" }} />
          <Divider
            node={branch}
            resize={(ratio, commit) => {
              if (!commit) {
                setDragRatio({ id: node.id, ratio: Math.max(0.1, Math.min(0.9, ratio)) });
                return;
              }
              setDragRatio(null);
              setPanes((prev) => ({ ...prev, tree: resizePane(prev.tree, node.id, ratio) }));
            }}
          />
          {preview?.parent && (overlay(node.first) || overlay(node.second))}
        </div>,
        ...renderPane(node.second, x + dx, y + dy, width - dx, height - dy),
      ];
    }
    const key = selections.get(node)!;
    const terminal = terminals[key];
    const browser = browsers[key];
    const ownerKey = toolOwner(key) ?? key;
    const ref = parseScopedThreadKey(ownerKey);
    if (!ref) return [];
    const active = node === focused;
    const keys = visible.filter((item) => placement[item] === node);
    const leaves = paneIds(tree);
    const index = leaves.indexOf(node);
    const neighbor = leaves[index + 1] ?? leaves[index - 1];
    const other = neighbor ? selections.get(neighbor) : undefined;

    return [
      <div
        key={mounts[node] ?? node}
        style={bounds}
        data-thread-pane={node}
        data-focused={active}
        className="absolute flex min-h-0 min-w-0 overflow-hidden"
        onPointerDownCapture={(event) => {
          if (
            !active &&
            event.button === 0 &&
            !(event.target as Element).closest("[data-thread-tabs]")
          )
            open(key);
        }}
        onFocusCapture={(event) => {
          // Pointer presses activate above; focus a script moves here (a closing popover
          // returning focus, a terminal or composer restoring it) must not take the pane back.
          if (!active && keyboardInput.current && !event.target.closest("[data-thread-tabs]"))
            open(key);
        }}
      >
        <ThreadPaneContext
          value={{
            id: node,
            workspace,
            ownerKey,
            chatVisible: [...selections.values()].includes(ownerKey),
            terminal,
            browser,
            file: files[key],
            filesOnly: popout,
            placeBrowser: (tabId, where = "here", focusUrlFrom) => {
              const toolKey = placeMainBrowser(ref, tabId);
              // This runs after an async open: if the workspace changed or this pane was merged
              // away, the tab stays registered to its thread and only the latest layout is used.
              const latest = live.current;
              if (latest?.workspace !== workspace) return;
              const anchor = latest.ids.includes(node) ? node : latest.placement[key];
              if (!anchor) return;
              if (where === "here") {
                setPanes((prev) => ({
                  ...prev,
                  placement: { ...prev.placement, [toolKey]: anchor },
                  selections: { ...prev.selections, [anchor]: toolKey },
                }));
                if (
                  latest.focused === anchor &&
                  (latest.current === current || latest.current === key)
                ) {
                  if (focusUrlFrom) requestBrowserUrlFocus(tabId, focusUrlFrom);
                  latest.open(toolKey);
                }
                return;
              }
              // Beside keeps focus on the source, so its scroll and composer stay put.
              const index = latest.ids.indexOf(anchor);
              const target =
                recentPanes.current.find((id) => id !== anchor && latest.ids.includes(id)) ??
                latest.ids[index + 1] ??
                latest.ids[index - 1];
              const destination = target ?? randomUUID();
              setPanes((prev) => ({
                tree: target ? prev.tree : splitPane(prev.tree, anchor, destination, "right"),
                placement: { ...prev.placement, [toolKey]: destination },
                selections: { ...prev.selections, [destination]: toolKey },
              }));
            },
            select: open,
            placeAgent: (tabSourceKey) => {
              const slot = agentDraftSlot(tabSourceKey);
              setPanes((prev) => ({ ...prev, placement: { ...prev.placement, [slot]: node } }));
              return () =>
                setPanes((prev) => {
                  if (prev.placement[slot] !== node) return prev;
                  const placement = { ...prev.placement };
                  delete placement[slot];
                  return { ...prev, placement };
                });
            },
            placeTerminal: (terminalId, title, launch) => {
              const toolKey = "terminal:" + JSON.stringify([ownerKey, terminalId]);
              const destination = launch && launch !== "tab" ? randomUUID() : node;
              useMainTerminals
                .getState()
                .put({ key: toolKey, owner: ownerKey, terminalId, title, launch: !!launch });
              setPanes((prev) => ({
                ...prev,
                tree:
                  launch && launch !== "tab"
                    ? splitPane(tree, node, destination, launch)
                    : prev.tree,
                placement: { ...prev.placement, [toolKey]: destination },
                selections: { ...prev.selections, [destination]: toolKey },
              }));
              open(toolKey);
            },
            panelRow,
            column,
            focused: active,
            keys,
            split,
            move,
            beginDrag,
            merge: () => {
              if (!neighbor) return;
              const merged = { ...placement };
              for (const tab of keys) merged[tab] = neighbor;
              if (active) setMounts((prev) => ({ ...prev, [neighbor]: prev[node] ?? node }));
              setPanes({
                ...panes,
                tree: occupiedTree(tree, new Set(Object.values(merged))) ?? neighbor,
                placement: merged,
              });
            },
            focusOther: () => {
              if (other && active) open(other);
            },
          }}
        >
          {/* Hosted webviews sit in a fixed layer, so a swap between equal panes must move them. */}
          <BrowserSurfaceLayoutContext value={`${x}:${y}:${width}:${height}`}>
            <BackgroundThreadContext value={background || !active}>
              <ComposerHandleContext value={active ? composer : null}>
                {active ? (
                  children
                ) : (
                  <ChatView
                    routeKind="server"
                    threadId={ref.threadId}
                    environmentId={ref.environmentId}
                  />
                )}
              </ComposerHandleContext>
            </BackgroundThreadContext>
          </BrowserSurfaceLayoutContext>
        </ThreadPaneContext>
        {!preview?.parent && overlay(node)}
      </div>,
    ];
  }
  return (
    <div
      ref={setPanelRow}
      className={cn(
        "relative flex min-h-0 min-w-0 flex-1 overflow-hidden",
        changingLayout && "[--panel-animation-duration:0ms]",
      )}
    >
      <div
        ref={setColumn}
        data-chat-column
        className="flex min-h-0 min-w-0 flex-1 flex-col [&:has(~[data-preview-panel-maximized=true])]:hidden"
      >
        <div ref={root} className="relative flex min-h-0 min-w-0 flex-1">
          {renderPane(tree)}
        </div>
      </div>
    </div>
  );
}
