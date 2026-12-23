import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  findProjectByPath,
  floatingWorkspaceRoot,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  FileTextIcon,
  FolderOpenIcon,
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  PlusIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import {
  type FocusEvent as ReactFocusEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../appearanceFonts";
import {
  FLOATING_TAB_AREA_PROPS,
  focusFloatingTab,
  isFloatingWorkspaceFocused,
  isInFloatingWorkspace,
  rememberFloatingReturnFocus,
  setFloatingWorkspaceMinimized,
  toggleFloatingWorkspace,
} from "../floatingWorkspaceFocus";
import {
  FLOATING_DEFAULT_HEIGHT,
  type FloatingRect,
  type FloatingTab,
  useFloatingWorkspaceStore,
} from "../floatingWorkspaceStore";
import type { ProviderInstanceEntry } from "../providerInstances";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useViewportSize } from "../hooks/useViewportSize";
import { surfaceShortcutKey } from "../lib/surfaceShortcutKey";
import { cn, newProjectId } from "../lib/utils";
import { useMacWindowButtonsVisible } from "../lib/windowControlsOverlay";
import { registerCommands } from "../shortcuts/dispatcher";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { environmentSnapshotAtom } from "../state/shell";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import {
  FloatingChat,
  FloatingChatTitle,
  FloatingProviderIcon,
  useCloseFloatingChat,
  useFloatingChatProviders,
  useNewFloatingChat,
} from "./FloatingChat";
import {
  fileNameOf,
  FloatingMarkdownTab,
  OpenMarkdownForm,
  useNewMarkdown,
} from "./FloatingMarkdown";
import {
  TYPE_TO_FOCUS_EDITABLE_SELECTOR,
  TYPE_TO_FOCUS_INTERACTIVE_SELECTOR,
} from "./chat/composerFocusRedirect";
import { STATUS_BAR_HEIGHT } from "./StatusBar";
import { TerminalViewport } from "./ThreadTerminalDrawer";
import { Button } from "./ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuShortcut,
  MenuTrigger,
} from "./ui/menu";
import { PanelTabCloseButton } from "./ui/panel-tab-close-button";

// Floating terminals live outside any thread; the server keys their sessions by this id.
const FLOATING_THREAD_ID = ThreadId.make("floating-workspace");
const MARGIN = 8;
// The h-9 header plus the window's borders: all that shows when minimized.
const MINIMIZED_HEIGHT = 38;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 220;
const DEFAULT_WIDTH = 640;

function fitRect(
  rect: FloatingRect | null,
  windowSize: { width: number; height: number },
  minimized: boolean,
) {
  const viewport = { width: windowSize.width, height: windowSize.height - STATUS_BAR_HEIGHT };
  const width = Math.max(
    MIN_WIDTH,
    Math.min(rect?.width ?? DEFAULT_WIDTH, viewport.width - MARGIN * 2),
  );
  const height = Math.max(
    MIN_HEIGHT,
    Math.min(rect?.height ?? FLOATING_DEFAULT_HEIGHT, viewport.height - MARGIN * 2),
  );
  const x = rect?.x ?? viewport.width - width - MARGIN * 2;
  const y = rect?.y ?? viewport.height - height - MARGIN * 2;
  const shownHeight = minimized ? MINIMIZED_HEIGHT : height;
  return {
    width,
    height,
    x: Math.min(Math.max(x, MARGIN), Math.max(MARGIN, viewport.width - width - MARGIN)),
    y: Math.min(Math.max(y, MARGIN), Math.max(MARGIN, viewport.height - shownHeight - MARGIN)),
  };
}

const AGENT_KEYS: Readonly<Record<string, string>> = {
  codex: "G",
  claudeAgent: "C",
  antigravity: "A",
};

/** One letter per agent in the "+" menu: its own, or else the first free one of its name. */
function floatingAgentKeys(entries: readonly ProviderInstanceEntry[]) {
  // The menu's other items and every fixed agent key.
  const taken = new Set(["M", "O", "T", ...Object.values(AGENT_KEYS)]);
  const keys = new Map<ProviderInstanceId, string>();
  for (const { driverKind, displayName, instanceId } of entries) {
    const own = AGENT_KEYS[driverKind];
    const key =
      own && ![...keys.values()].includes(own)
        ? own
        : [...displayName.toUpperCase()].find((char) => /[A-Z]/.test(char) && !taken.has(char));
    if (key === undefined) continue;
    taken.add(key);
    keys.set(instanceId, key);
  }
  return keys;
}

type FolderState =
  | { readonly status: "pending" }
  | { readonly status: "ready"; readonly root: string }
  | { readonly status: "failed"; readonly message: string };

// The folder is registered as a project so the server lets terminals and files use it,
// and storage cleanup never treats it as unused. Project lists hide it.
function useFloatingWorkspaceFolder(environmentId: EnvironmentId): {
  readonly state: FolderState;
  readonly retry: () => void;
} {
  const gt = useGT();
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const snapshot = useAtomValue(environmentSnapshotAtom(environmentId));
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<string | null>(null);
  const root = floatingWorkspaceRoot(config?.newProjectsRoot);
  const registered =
    root !== null && snapshot !== null && findProjectByPath(snapshot.projects, root) !== undefined;
  const needsProject = root !== null && snapshot !== null && !registered;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the floating folder as a project on the server once, when it is missing
  useEffect(() => {
    if (!needsProject || root === null) return;
    let cancelled = false;
    void createProject({
      environmentId,
      input: {
        projectId: newProjectId(),
        title: inferProjectTitleFromPath(root),
        workspaceRoot: root,
        createWorkspaceRootIfMissing: true,
        defaultModelSelection: null,
      },
    }).then((result) => {
      if (!cancelled && result._tag === "Failure") {
        setFailure(gt`Could not create the floating workspace folder.`);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Retry bumps attempt to register the folder again.
    attempt,
    createProject,
    environmentId,
    gt,
    needsProject,
    root,
  ]);

  const retry = () => {
    setFailure(null);
    setAttempt((value) => value + 1);
  };
  if (registered) return { state: { status: "ready", root }, retry };
  if (failure !== null) return { state: { status: "failed", message: failure }, retry };
  if (config !== null && root === null) {
    return {
      state: {
        status: "failed",
        message: gt`This server does not support the floating workspace.`,
      },
      retry,
    };
  }
  return { state: { status: "pending" }, retry };
}

export function FloatingWorkspace() {
  const environmentId = usePrimaryEnvironmentId();
  return environmentId === null ? null : <FloatingWorkspaceWindow environmentId={environmentId} />;
}

function FloatingTabButton(props: {
  readonly title: string;
  readonly icon: ReactNode;
  readonly active: boolean;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { title, active, onSelect, onClose } = props;
  return (
    <div
      aria-label={title}
      aria-selected={active}
      className={cn(
        "group/tab flex h-7 shrink-0 cursor-default items-center gap-1.5 ps-1.5 pe-2 text-xs",
        active
          ? "bg-accent text-foreground"
          : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
      onClick={onSelect}
      onMouseDown={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          onClose();
        }
      }}
      role="tab"
      // Concentric with the window corner: its radius less the 1px border and 4px gap.
      style={{ borderRadius: "calc(var(--radius-xl) - 5px)" }}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") onSelect();
      }}
    >
      <PanelTabCloseButton label={gt`Close ${{ title }}`} onClick={onClose}>
        {props.icon}
      </PanelTabCloseButton>
      <span className="max-w-40 truncate">{title}</span>
    </div>
  );
}

function FloatingWorkspaceWindow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const store = useFloatingWorkspaceStore();
  const folder = useFloatingWorkspaceFolder(environmentId);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });
  const [advancedTypography] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const viewport = useViewportSize();
  const macWindowButtonsVisible = useMacWindowButtonsVisible();
  const panelRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ dx: number; dy: number; width: number; height: number } | null>(null);
  const resizeRef = useRef<{ x: number; y: number; rect: FloatingRect } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [openingFile, setOpeningFile] = useState(false);

  const expanded = store.expanded && !store.minimized;
  const rect = fitRect(store.rect, viewport, store.minimized);
  const readyRoot = folder.state.status === "ready" ? folder.state.root : null;
  const threadRef: ScopedThreadRef = { environmentId, threadId: FLOATING_THREAD_ID };
  const snapshot = useAtomValue(environmentSnapshotAtom(environmentId));
  const writableRoots = snapshot?.projects.map((project) => project.workspaceRoot) ?? [];
  const createMarkdown = useNewMarkdown(environmentId, readyRoot);

  const projectId =
    readyRoot === null
      ? null
      : (findProjectByPath(snapshot?.projects ?? [], readyRoot)?.id ?? null);
  const providers = useFloatingChatProviders(environmentId, projectId);
  const createChat = useNewFloatingChat(environmentId, projectId);
  const closeChat = useCloseFloatingChat(environmentId);

  const closeTab = (tab: FloatingTab) => {
    if (tab.kind === "chat") return void closeChat(tab);
    const { id } = tab;
    store.closeTab(id);
    focusFloatingTab();
    if (tab.kind !== "terminal") return;
    void closeTerminal({
      environmentId,
      input: { threadId: FLOATING_THREAD_ID, terminalId: id, deleteHistory: true },
    });
  };

  const newTerminal = () => {
    setOpeningFile(false);
    store.addTerminal();
    focusFloatingTab();
  };
  const newMarkdown = () => {
    setOpeningFile(false);
    void createMarkdown().then(focusFloatingTab);
  };
  const newChat = (instanceId: ProviderInstanceId) => {
    setOpeningFile(false);
    void createChat(instanceId);
  };
  const newTabActions = [
    { key: "M", label: gt`New markdown`, icon: FileTextIcon, run: newMarkdown, needsFolder: true },
    {
      key: "O",
      label: gt`Open file`,
      icon: FolderOpenIcon,
      run: () => setOpeningFile(true),
      needsFolder: true,
    },
    {
      key: "T",
      label: gt`Terminal`,
      icon: SquareTerminalIcon,
      run: newTerminal,
      needsFolder: false,
    },
  ];
  const agentKeys = floatingAgentKeys(providers);

  const cycleTab = (offset: number) => {
    const { tabs } = store;
    const index = tabs.findIndex((tab) => tab.id === store.activeTabId);
    const next = tabs[(index + offset + tabs.length) % tabs.length];
    if (next) selectTab(next.id);
  };
  const selectTab = (id: string) => {
    setOpeningFile(false);
    store.selectTab(id);
    focusFloatingTab();
  };
  const openNewTabMenu = useEffectEvent((event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) setMenuOpen(true);
  });
  const closeActiveTab = useEffectEvent((event: KeyboardEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    if (openingFile) {
      setOpeningFile(false);
      return focusFloatingTab();
    }
    const active = store.tabs.find((tab) => tab.id === store.activeTabId);
    if (active) closeTab(active);
    else toggleFloatingWorkspace();
  });
  const onCycleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Tab" || !event.ctrlKey || event.metaKey || event.altKey) return false;
    event.preventDefault();
    event.stopPropagation();
    cycleTab(event.shiftKey ? -1 : 1);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- takes the tab shortcuts from the main view while focus is in this window
  useEffect(
    () =>
      registerCommands(
        { "rightPanel.new": openNewTabMenu, "rightPanel.close": closeActiveTab },
        {
          capture: true,
          when: isFloatingWorkspaceFocused,
          // The window's tabs take the main view's tab keys, over a terminal too.
          context: () => ({ rightPanelOpen: true, terminalFocus: false }),
          onKeyDown: onCycleKey,
        },
      ),
    [],
  );

  const handleFocus = (event: ReactFocusEvent) => {
    if (!isInFloatingWorkspace(event.target)) return;
    if (!isInFloatingWorkspace(event.relatedTarget)) {
      rememberFloatingReturnFocus(event.relatedTarget);
    }
    // A press on the window itself, such as its header, is for the shown tab.
    if (event.target === event.currentTarget && !openingFile) focusFloatingTab();
  };
  const tookFocusRef = useRef(false);
  // A first click on a chat's text or a note's margin also lets the tab take input.
  const handleClick = (event: ReactMouseEvent) => {
    if (!tookFocusRef.current || !isInFloatingWorkspace(event.target) || openingFile) return;
    if (
      (event.target as Element).closest(
        `${TYPE_TO_FOCUS_EDITABLE_SELECTOR},${TYPE_TO_FOCUS_INTERACTIVE_SELECTOR}`,
      )
    )
      return;
    if (window.getSelection()?.isCollapsed !== false) focusFloatingTab();
  };

  const handleDragPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (expanded) return;
    // React also bubbles presses from the "+" menu, which is outside this element in the page.
    if (!event.currentTarget.contains(event.target as Node)) return;
    if ((event.target as HTMLElement).closest("button, input, a, [role=tab]")) return;
    dragRef.current = {
      dx: event.clientX - rect.x,
      dy: event.clientY - rect.y,
      width: rect.width,
      height: rect.height,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handleDragPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    store.setRect(
      fitRect(
        {
          x: event.clientX - drag.dx,
          y: event.clientY - drag.dy,
          width: drag.width,
          height: drag.height,
        },
        { width: window.innerWidth, height: window.innerHeight },
        store.minimized,
      ),
    );
  };
  const handleResizePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    resizeRef.current = { x: event.clientX, y: event.clientY, rect };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handleResizePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = resizeRef.current;
    if (!start) return;
    store.setRect({
      x: start.rect.x,
      y: start.rect.y,
      width: Math.min(
        Math.max(MIN_WIDTH, start.rect.width + event.clientX - start.x),
        window.innerWidth - MARGIN - start.rect.x,
      ),
      height: Math.min(
        Math.max(MIN_HEIGHT, start.rect.height + event.clientY - start.y),
        window.innerHeight - STATUS_BAR_HEIGHT - MARGIN - start.rect.y,
      ),
    });
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const pressed = surfaceShortcutKey(event)?.toUpperCase();
    const agent = providers.find(({ instanceId }) => agentKeys.get(instanceId) === pressed);
    if (pressed && agent) {
      event.preventDefault();
      if (projectId === null) return;
      setMenuOpen(false);
      return newChat(agent.instanceId);
    }
    const action = newTabActions.find(({ key }) => key === pressed);
    if (!action || (action.needsFolder && readyRoot === null)) return;
    event.preventDefault();
    setMenuOpen(false);
    action.run();
  };

  return (
    <div
      aria-label={gt`Floating workspace`}
      className={cn(
        // The title bar's controls and the dialogs share this layer: the window comes after the
        // first and before the second in the page, so it covers one and stays under the other.
        // Electron hit-tests the title bar's drag region through this window without no-drag.
        "dialog-glass fixed z-50 flex flex-col overflow-hidden rounded-xl border text-popover-foreground shadow-lg outline-none [-webkit-app-region:no-drag]",
        expanded && "inset-x-2 top-2",
      )}
      data-floating-workspace
      onClick={handleClick}
      onFocus={handleFocus}
      onPointerDownCapture={() => {
        tookFocusRef.current = !isFloatingWorkspaceFocused();
      }}
      ref={panelRef}
      role="dialog"
      style={
        expanded
          ? { bottom: STATUS_BAR_HEIGHT + MARGIN }
          : {
              left: rect.x,
              top: rect.y,
              width: rect.width,
              ...(store.minimized ? {} : { height: rect.height }),
            }
      }
      tabIndex={-1}
    >
      <div
        className={cn(
          "flex h-9 shrink-0 touch-none select-none items-center gap-1 pe-1.5 ps-1",
          !expanded && "cursor-grab active:cursor-grabbing",
        )}
        onDoubleClick={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          if ((event.target as HTMLElement).closest("button, [role=tab]")) return;
          store.setExpanded(!expanded);
        }}
        onPointerCancel={() => (dragRef.current = null)}
        onPointerDown={handleDragPointerDown}
        onPointerMove={handleDragPointerMove}
        onPointerUp={() => (dragRef.current = null)}
        style={
          expanded && macWindowButtonsVisible
            ? { paddingLeft: `calc(var(--desktop-window-controls-inset, 90px) - ${MARGIN}px)` }
            : undefined
        }
      >
        <div className="flex min-w-0 items-center gap-0.5 overflow-x-auto" role="tablist">
          {store.tabs.map((tab) => {
            const render = (title: string, icon: ReactNode) => (
              <FloatingTabButton
                active={tab.id === store.activeTabId}
                icon={icon}
                key={tab.id}
                onClose={() => closeTab(tab)}
                onSelect={() => selectTab(tab.id)}
                title={title}
              />
            );
            if (tab.kind === "chat") {
              return (
                <FloatingChatTitle
                  environmentId={environmentId}
                  key={tab.id}
                  providers={providers}
                  tab={tab}
                >
                  {render}
                </FloatingChatTitle>
              );
            }
            return tab.kind === "terminal"
              ? render(
                  gt`Terminal ${{ number: tab.number }}`,
                  <SquareTerminalIcon className="size-3" />,
                )
              : render(fileNameOf(tab.path), <FileTextIcon className="size-3" />);
          })}
        </div>
        <Menu
          open={menuOpen}
          onOpenChange={(open, details) => {
            setMenuOpen(open);
            if (!open && details.reason === "escape-key") focusFloatingTab();
          }}
        >
          <MenuTrigger
            render={
              <Button aria-label={gt`New tab`} size="icon-xs" variant="ghost-muted">
                <PlusIcon />
              </Button>
            }
          />
          <MenuPopup
            align="start"
            className="min-w-44"
            // Every item moves focus to what it opens.
            finalFocus={false}
            onKeyDown={handleMenuKeyDown}
          >
            {newTabActions.map(({ key, label, icon: Icon, run, needsFolder }) => (
              <MenuItem disabled={needsFolder && readyRoot === null} key={key} onClick={run}>
                <Icon />
                {label}
                <MenuShortcut>{key}</MenuShortcut>
              </MenuItem>
            ))}
            {providers.length > 0 ? (
              <MenuGroup>
                <MenuSeparator />
                <MenuGroupLabel>
                  <T>New chat</T>
                </MenuGroupLabel>
                {providers.map((entry) => (
                  <MenuItem
                    disabled={projectId === null}
                    key={entry.instanceId}
                    onClick={() => newChat(entry.instanceId)}
                  >
                    <FloatingProviderIcon className="size-4" entry={entry} />
                    {entry.displayName}
                    {agentKeys.has(entry.instanceId) ? (
                      <MenuShortcut>{agentKeys.get(entry.instanceId)}</MenuShortcut>
                    ) : null}
                  </MenuItem>
                ))}
              </MenuGroup>
            ) : null}
          </MenuPopup>
        </Menu>
        <div className="min-w-2 flex-1" />
        <Button
          aria-label={store.minimized ? gt`Restore` : gt`Minimize`}
          onClick={() => setFloatingWorkspaceMinimized(!store.minimized)}
          size="icon-xs"
          variant="ghost-muted"
        >
          <MinusIcon />
        </Button>
        <Button
          aria-label={expanded ? gt`Exit full size` : gt`Expand to full size`}
          onClick={() => {
            store.setExpanded(!expanded);
            focusFloatingTab();
          }}
          size="icon-xs"
          variant="ghost-muted"
        >
          {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
        </Button>
        <Button
          aria-label={gt`Close floating workspace`}
          onClick={toggleFloatingWorkspace}
          size="icon-xs"
          variant="ghost-muted"
        >
          <XIcon />
        </Button>
      </div>
      <div
        className={cn(
          "relative min-h-0 flex-1 border-t border-border/70 bg-background",
          store.minimized && "hidden",
        )}
      >
        {readyRoot !== null ? (
          store.tabs.map((tab) => {
            const active = tab.id === store.activeTabId;
            if (tab.kind === "chat") {
              // Its thread runs on the server, so only the shown chat needs a view.
              return active ? (
                <div {...FLOATING_TAB_AREA_PROPS} className="absolute inset-0" key={tab.id}>
                  <FloatingChat environmentId={environmentId} tab={tab} />
                </div>
              ) : null;
            }
            if (tab.kind === "markdown") {
              return (
                <div
                  {...(active ? FLOATING_TAB_AREA_PROPS : {})}
                  className={cn("absolute inset-0", !active && "invisible")}
                  key={tab.id}
                >
                  <FloatingMarkdownTab
                    active={active && !store.minimized}
                    environmentId={environmentId}
                    floatingRoot={readyRoot}
                    key={`${tab.cwd}\n${tab.path}`}
                    tab={tab}
                    writableRoots={writableRoots}
                  />
                </div>
              );
            }
            return (
              <div
                {...(active ? FLOATING_TAB_AREA_PROPS : {})}
                className={cn("absolute inset-0 p-1", !active && "invisible")}
                data-thread-terminal-drawer
                key={tab.id}
              >
                <TerminalViewport
                  advancedTypography={advancedTypography}
                  cwd={readyRoot}
                  keybindings={keybindings}
                  onSessionExited={() => store.closeTab(tab.id)}
                  terminalId={tab.id}
                  terminalLabel={gt`Terminal ${{ number: tab.number }}`}
                  threadId={FLOATING_THREAD_ID}
                  threadRef={threadRef}
                  visible={active && !store.minimized}
                />
              </div>
            );
          })
        ) : folder.state.status === "failed" ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
            <p>{folder.state.message}</p>
            <Button onClick={folder.retry} size="compact" variant="outline">
              <T>Retry</T>
            </Button>
          </div>
        ) : null}
        {openingFile && readyRoot !== null ? (
          <OpenMarkdownForm
            environmentId={environmentId}
            floatingRoot={readyRoot}
            onCancel={() => {
              setOpeningFile(false);
              focusFloatingTab();
            }}
            onOpen={(file) => {
              setOpeningFile(false);
              store.openMarkdown(file);
              focusFloatingTab();
            }}
            writableRoots={writableRoots}
          />
        ) : null}
        {store.tabs.length === 0 && readyRoot !== null ? (
          <div
            {...FLOATING_TAB_AREA_PROPS}
            className="flex h-full items-center justify-center gap-2"
          >
            <Button onClick={newMarkdown} size="compact" variant="outline">
              <FileTextIcon />
              <T>New markdown</T>
            </Button>
            <Button onClick={newTerminal} size="compact" variant="outline">
              <SquareTerminalIcon />
              <T>New terminal</T>
            </Button>
          </div>
        ) : null}
      </div>
      {expanded || store.minimized ? null : (
        <div
          aria-hidden
          className="absolute bottom-0 right-0 z-10 size-4 cursor-se-resize touch-none"
          onPointerCancel={() => (resizeRef.current = null)}
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={() => (resizeRef.current = null)}
        />
      )}
    </div>
  );
}
