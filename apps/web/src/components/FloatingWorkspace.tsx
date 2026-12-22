import { useAtomValue } from "@effect/atom-react";
import { type EnvironmentId, type ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import {
  findProjectByPath,
  floatingWorkspaceRoot,
  inferProjectTitleFromPath,
} from "@t3tools/client-runtime/state/projects";
import { Schema } from "effect";
import { T, useGT } from "gt-react";
import {
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  PlusIcon,
  SquareTerminalIcon,
  XIcon,
} from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "../appearanceFonts";
import { type FloatingRect, useFloatingWorkspaceStore } from "../floatingWorkspaceStore";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { useViewportSize } from "../hooks/useViewportSize";
import { cn, newProjectId } from "../lib/utils";
import { useMacWindowButtonsVisible } from "../lib/windowControlsOverlay";
import { usePrimaryEnvironmentId } from "../state/environments";
import { projectEnvironment } from "../state/projects";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { environmentSnapshotAtom } from "../state/shell";
import { terminalEnvironment } from "../state/terminal";
import { useAtomCommand } from "../state/use-atom-command";
import { TerminalViewport } from "./ThreadTerminalDrawer";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuShortcut, MenuTrigger } from "./ui/menu";
import { PanelTabCloseButton } from "./ui/panel-tab-close-button";

// Floating terminals live outside any thread; the server keys their sessions by this id.
const FLOATING_THREAD_ID = ThreadId.make("floating-workspace");
const MARGIN = 8;
// The h-9 header plus the window's borders: all that shows when minimized.
const MINIMIZED_HEIGHT = 38;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 220;
const DEFAULT_WIDTH = 640;
const DEFAULT_HEIGHT = 400;

function fitRect(
  rect: FloatingRect | null,
  viewport: { width: number; height: number },
  minimized: boolean,
) {
  const width = Math.max(
    MIN_WIDTH,
    Math.min(rect?.width ?? DEFAULT_WIDTH, viewport.width - MARGIN * 2),
  );
  const height = Math.max(
    MIN_HEIGHT,
    Math.min(rect?.height ?? DEFAULT_HEIGHT, viewport.height - MARGIN * 2),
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

  const expanded = store.expanded && !store.minimized;
  const rect = fitRect(store.rect, viewport, store.minimized);
  const readyRoot = folder.state.status === "ready" ? folder.state.root : null;
  const threadRef: ScopedThreadRef = { environmentId, threadId: FLOATING_THREAD_ID };

  const closeTab = (id: string) => {
    store.closeTab(id);
    void closeTerminal({
      environmentId,
      input: { threadId: FLOATING_THREAD_ID, terminalId: id, deleteHistory: true },
    });
  };

  const newTerminal = () => {
    setMenuOpen(false);
    store.addTerminal();
  };

  const handleDragPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (expanded) return;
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
        window.innerHeight - MARGIN - start.rect.y,
      ),
    });
  };

  const handleMenuKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key.toLowerCase() === "t" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      newTerminal();
    }
  };

  return (
    <div
      aria-label={gt`Floating workspace`}
      className={cn(
        // Electron hit-tests the title bar's drag region through this window without no-drag.
        "dialog-glass fixed z-[60] flex flex-col overflow-hidden rounded-xl border text-popover-foreground shadow-lg [-webkit-app-region:no-drag]",
        expanded && "inset-2",
      )}
      data-floating-workspace
      ref={panelRef}
      role="dialog"
      style={
        expanded
          ? undefined
          : {
              left: rect.x,
              top: rect.y,
              width: rect.width,
              ...(store.minimized ? {} : { height: rect.height }),
            }
      }
    >
      <div
        className={cn(
          "flex h-9 shrink-0 touch-none select-none items-center gap-1 pe-1.5 ps-1",
          !expanded && "cursor-grab active:cursor-grabbing",
        )}
        onDoubleClick={(event) => {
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
            const active = tab.id === store.activeTabId;
            return (
              <div
                aria-label={gt`Terminal ${{ number: tab.number }}`}
                aria-selected={active}
                className={cn(
                  "group/tab flex h-7 shrink-0 cursor-default items-center gap-1.5 ps-1.5 pe-2 text-xs",
                  active
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                key={tab.id}
                onClick={() => store.selectTab(tab.id)}
                onMouseDown={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    closeTab(tab.id);
                  }
                }}
                role="tab"
                // Concentric with the window corner: its radius less the 1px border and 4px gap.
                style={{ borderRadius: "calc(var(--radius-xl) - 5px)" }}
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") store.selectTab(tab.id);
                }}
              >
                <PanelTabCloseButton
                  label={gt`Close terminal ${{ number: tab.number }}`}
                  onClick={() => closeTab(tab.id)}
                >
                  <SquareTerminalIcon className="size-3" />
                </PanelTabCloseButton>
                <span className="truncate">{gt`Terminal ${{ number: tab.number }}`}</span>
              </div>
            );
          })}
        </div>
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            render={
              <Button aria-label={gt`New tab`} size="icon-xs" variant="ghost-muted">
                <PlusIcon />
              </Button>
            }
          />
          <MenuPopup align="start" className="min-w-44" onKeyDown={handleMenuKeyDown}>
            <MenuItem onClick={newTerminal}>
              <SquareTerminalIcon />
              <T>Terminal</T>
              <MenuShortcut>T</MenuShortcut>
            </MenuItem>
          </MenuPopup>
        </Menu>
        <div className="min-w-2 flex-1" />
        <Button
          aria-label={store.minimized ? gt`Restore` : gt`Minimize`}
          onClick={() => store.setMinimized(!store.minimized)}
          size="icon-xs"
          variant="ghost-muted"
        >
          <MinusIcon />
        </Button>
        <Button
          aria-label={expanded ? gt`Exit full size` : gt`Expand to full size`}
          onClick={() => store.setExpanded(!expanded)}
          size="icon-xs"
          variant="ghost-muted"
        >
          {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
        </Button>
        <Button
          aria-label={gt`Close floating workspace`}
          onClick={() => store.setOpen(false)}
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
            return (
              <div
                className={cn("absolute inset-0 p-1", !active && "invisible")}
                data-thread-terminal-drawer
                key={tab.id}
              >
                <TerminalViewport
                  advancedTypography={advancedTypography}
                  autoFocus={active}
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
        {store.tabs.length === 0 && readyRoot !== null ? (
          <div className="flex h-full items-center justify-center">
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
