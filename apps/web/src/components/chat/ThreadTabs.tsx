import { useMainBrowsers, type MainBrowser } from "~/mainBrowserTabs";
import {
  useThreadPreviewState,
  readThreadPreviewState,
  previewNavStatus,
  setActivePreviewTab,
} from "~/previewStateStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewEnvironment } from "~/state/preview";
import { readLocalApi } from "~/localApi";
import { closePreviewSession } from "../preview/closePreviewSession";
import { agentControlledBrowserCloseConfirmation } from "../ChatView.logic";
import { PreviewFavicon, previewFaviconOf } from "../RightPanelTabs";
import { PierreEntryIcon } from "./PierreEntryIcon";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { useTheme } from "~/hooks/useTheme";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import type { MessageResolver } from "~/i18n/messages";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { formatFilePathForClipboard } from "@t3tools/client-runtime/media-actions";
import { resolveWorkspaceFilePath } from "@t3tools/shared/path";
import { useMainFiles, type MainFile } from "~/mainFileTabs";
import { useMainTerminals } from "~/mainTerminalTabs";
import { useTerminalUiStateStore } from "~/terminalUiStateStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { focusTerminal } from "~/lib/terminalFocus";
import { requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { knownTerminalSessionsAtom } from "~/state/terminalSessions";
import { confirmTerminalClose, isTerminalCloseConfirmPending } from "~/lib/terminalCloseConfirm";
import { useThreadTerminalActions } from "../terminal/useThreadTerminalActions";
import {
  AuthTerminalOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalReadScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { useClosedViewStore } from "~/closedViewStore";
import { contextMenuSourceOf, openContextMenuFromKeyboard } from "~/contextMenuSource";
import { isElectron } from "~/env";
import { showContextMenuFallback } from "~/contextMenuFallback";
import { isMacPlatform } from "@t3tools/shared/keybindings";
import { readEnvironmentScope } from "~/state/session";
import { ThreadPaneContext } from "./threadPaneContext";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./composerFocusRedirect";
import { useNavigate } from "@tanstack/react-router";
import { readProject, useProject } from "~/state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { msg, useGT, useMessages } from "gt-react";
import { BotIcon, PinIcon, TerminalIcon } from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent,
  type RefObject,
  type ReactNode,
} from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentProviders } from "~/state/environments";
import {
  workspaceTabs,
  revealTab,
  useTabLayout,
  threadShellKey,
  useThreadWorkspace,
} from "~/threadWorkspace";
import { buildThreadRouteParams } from "~/threadRoutes";
import type { ThreadShell } from "~/types";
import { useUiStateStore } from "~/uiStateStore";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { resolveThreadStatusPresentation, TopStatusIcon } from "../sidebar/SidebarThreadRow";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { PanelTabCloseButton } from "../ui/panel-tab-close-button";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

function ThreadTabIcon({
  thread,
  showProject,
  terminal,
  subagent = false,
  toolIcon,
}: {
  thread: ThreadShell;
  showProject: boolean;
  terminal: boolean;
  subagent?: boolean;
  toolIcon?: ReactNode;
}) {
  const project = useProject(
    showProject ? scopeProjectRef(thread.environmentId, thread.projectId) : null,
  );
  const provider = useEnvironmentProviders()
    .get(thread.environmentId)
    ?.find((entry) => entry.instanceId === thread.providerInstanceId);
  return (
    <>
      {project && <ProjectFavicon project={project} className="size-3.5 shrink-0" />}
      {subagent && <BotIcon aria-hidden className="size-3.5 shrink-0" />}
      {toolIcon ??
        (terminal ? (
          <TerminalIcon className="size-3.5 shrink-0" />
        ) : provider ? (
          <ProviderInstanceIcon
            driverKind={provider.driver}
            displayName={resolveProviderInstanceDisplayName(provider)}
            accentColor={provider.accentColor}
            acpRegistryIconUrl={provider.iconUrl}
            size="compact"
          />
        ) : subagent ? null : (
          <BotIcon className="size-3.5 shrink-0" />
        ))}
    </>
  );
}

function TabStatus({ thread, active }: { thread: ThreadShell; active: boolean }) {
  const gt = useGT();
  const key = threadShellKey(thread);
  const localVisit = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const row = {
    ...thread,
    lastVisitedAt: resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisit),
  };
  const status = resolveThreadStatusPresentation(gt, {
    status: resolveThreadListRowStatus(row),
    goal: thread.goal?.status === "active",
    woke: false,
    unread: !active && hasUnseenCompletion(row),
  });
  return status ? (
    <>
      <TopStatusIcon icon={status.icon} className={cn("size-3", status.className)} />
      <span className="sr-only">{status.label}</span>
    </>
  ) : null;
}

function WorkspaceTab({
  id,
  active,
  compact,
  disabled,
  onClose,
  onMenu,
  onRename,
  children,
}: {
  id: string;
  active: boolean;
  compact: boolean;
  disabled: boolean;
  onClose: () => void;
  onMenu: (event: MouseEvent) => void;
  onRename: () => void;
  children: ReactNode;
}) {
  const pane = use(ThreadPaneContext);
  return (
    <div
      data-thread-tab={id}
      onPointerDown={(event) => {
        if (!disabled) pane?.beginDrag(id, event);
      }}
      aria-current={active ? "page" : undefined}
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          onClose();
        }
      }}
      onKeyDown={openContextMenuFromKeyboard}
      onContextMenu={(event) => {
        event.stopPropagation();
        if (!(event.target as Element).closest("input")) {
          event.preventDefault();
          onMenu(event);
        }
      }}
      onDoubleClick={(event) => {
        if (
          event.metaKey ||
          event.ctrlKey ||
          event.shiftKey ||
          event.altKey ||
          (event.target as Element).closest("input,.group\\/close")
        )
          return;
        onRename();
      }}
      className={cn(
        "group/tab flex h-8 min-w-0 w-max shrink-0 items-center gap-1.5 rounded-lg pl-2.5 pr-1.5 text-sm",
        compact ? "max-w-36" : "max-w-56",
        active
          ? "bg-foreground/10 text-foreground"
          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        "data-dragging:opacity-30",
      )}
    >
      {children}
    </div>
  );
}

function tabView(thread: ThreadShell) {
  return { kind: "agent-tab", threadRef: scopeThreadRef(thread.environmentId, thread.id) } as const;
}

function BrowserLabel({
  browser,
  thread,
  showProject,
  onClick,
  onClose,
  active,
}: {
  browser: MainBrowser;
  thread: ThreadShell;
  showProject: boolean;
  onClick: () => void;
  onClose: () => void;
  active: boolean;
}) {
  const gt = useGT();
  const { sessions, desktopByTabId } = useThreadPreviewState(tabView(thread).threadRef);
  const id = browser.tabId;
  const nav = previewNavStatus(sessions[id] ?? null, desktopByTabId[id] ?? null);
  const title =
    nav._tag === "Idle"
      ? (browser.restore && URL.parse(browser.restore.url)?.host) || gt`Browser`
      : nav.title.trim() || URL.parse(nav.url)?.host || gt`Browser`;
  const favicon = previewFaviconOf(
    { kind: "preview", resourceId: id, id: `browser:${id}` },
    sessions,
    desktopByTabId,
  );
  return (
    <>
      <SharedTooltipTrigger
        label={title}
        render={
          <button
            type="button"
            className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={onClick}
          />
        }
      >
        <ThreadTabIcon
          thread={thread}
          terminal={false}
          showProject={showProject}
          toolIcon={<PreviewFavicon {...favicon} />}
        />
        <span dir="auto" className="truncate">
          {title}
        </span>
      </SharedTooltipTrigger>
      <PanelTabCloseButton label={gt`Close ${{ title }}`} onClick={onClose}>
        {browser.unread && !active && (
          <span className="size-1.5 shrink-0 rounded-full bg-primary" />
        )}
      </PanelTabCloseButton>
    </>
  );
}

function FileLabel({
  file,
  title,
  thread,
  showProject,
  onClick,
  onClose,
}: {
  file: MainFile;
  title: string;
  thread: ThreadShell;
  showProject: boolean;
  onClick: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const pending = useMainFiles((state) => state.pending.has(file.key));
  return (
    <>
      <SharedTooltipTrigger
        label={file.path || title}
        render={
          <button
            type="button"
            className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={onClick}
          />
        }
      >
        <ThreadTabIcon
          thread={thread}
          terminal={false}
          showProject={showProject}
          toolIcon={
            <PierreEntryIcon
              pathValue={file.path || title}
              kind={file.path ? "file" : "directory"}
              theme={resolvedTheme}
              className="size-3.5"
            />
          }
        />
        <span dir="auto" className={cn("truncate", file.preview && "italic")}>
          {title}
        </span>
      </SharedTooltipTrigger>
      <PanelTabCloseButton label={gt`Close ${{ title }}`} onClick={onClose}>
        {pending && (
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-current"
            data-file-pending
          />
        )}
      </PanelTabCloseButton>
    </>
  );
}

function copyFilePath(file: MainFile, thread: ThreadShell, m: MessageResolver) {
  const cwd =
    thread.worktreePath ??
    readProject(scopeProjectRef(thread.environmentId, thread.projectId))?.workspaceRoot;
  void writeTextToClipboard(
    formatFilePathForClipboard(cwd ? resolveWorkspaceFilePath(file.path, cwd) : file.path),
  ).then(undefined, (error: unknown) => {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Failed to copy path")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  });
}

export function ThreadTabs({
  thread,
  draft,
  draftSource,
  onEmpty,
  children,
  titleButtonRef,
  closeMainTabRef,
  onRenameActive,
  onRename,
}: {
  thread: ThreadShell;
  /** `thread` is not sent yet, so its tab cannot be renamed, hidden or reopened. */
  draft: boolean;
  draftSource: ThreadShell | null;
  onEmpty: (() => void) | undefined;
  children: ReactNode;
  titleButtonRef: RefObject<HTMLButtonElement | null>;
  closeMainTabRef: RefObject<(() => void) | null> | undefined;
  onRenameActive: () => void;
  onRename: (title: string, target: ThreadShell) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const pane = use(ThreadPaneContext);
  const source = draftSource ?? thread;
  const { workspace: threadWorkspace, grouped, section, threads } = useThreadWorkspace(source);
  const workspace = pane?.workspace ?? threadWorkspace;
  const [layout, setLayout] = useTabLayout(workspace);
  const terminals = useMainTerminals((state) => state.tabs);
  const browsers = useMainBrowsers((state) => state.tabs);
  const files = useMainFiles((state) => state.tabs);
  const closePreview = useAtomCommand(previewEnvironment.close, "preview close");
  const terminalActions = useThreadTerminalActions(null);
  const mainTool = pane?.browser ?? pane?.terminal ?? pane?.file;
  const chatTab = threadShellKey(thread);
  const draftTab = draft ? chatTab : null;
  // A pop-out, or a new thread without a source, has no other way back to its chat.
  const fixedTab = pane?.filesOnly || (draft && !draftSource) ? chatTab : null;
  const current = mainTool?.key ?? chatTab;
  const strip = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const candidates = draftSource ? [...threads, thread] : threads;
  const allTabs = workspaceTabs(candidates, layout, current, terminals, browsers, files);
  const showProject =
    pane?.split ||
    allTabs.some(
      (member) =>
        member.thread.projectId !== thread.projectId ||
        member.thread.environmentId !== thread.environmentId,
    );
  const tabs = allTabs.filter((member) => !pane || pane.keys.includes(member.key));
  type Tab = (typeof tabs)[number];
  const keys = tabs.map((item) => item.key);
  const selectedIndex = keys.indexOf(current);
  const pinned = new Set(layout.pinned);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sidebar and history navigation reopen a previously hidden tab.
  useLayoutEffect(() => {
    if (mainTool) return;
    revealTab(workspace, current);
    useClosedViewStore
      .getState()
      .forget({ kind: "agent-tab", threadRef: scopeThreadRef(thread.environmentId, thread.id) });
  }, [current, workspace, thread.environmentId, thread.id, mainTool]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the selected tab in the scroll viewport after navigation or a pin change.
  useLayoutEffect(() => {
    const selected = strip.current?.children[selectedIndex];
    if (selected?.getAttribute("data-thread-tab") === current)
      selected.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, selectedIndex]);

  function open(target: Tab) {
    if (pane) pane.select(target.key);
    else
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(tabView(target.thread).threadRef),
      });
  }
  const canOperate = (tab: Tab) =>
    readEnvironmentScope(tab.thread.environmentId, AuthTerminalOperateScope);
  async function close(requested: Tab[]) {
    const closing = requested.filter((item) => item.key !== fixedTab);
    if (!closing.length) return;
    const pages = closing.flatMap(({ thread, browser }) =>
      browser ? [{ ref: tabView(thread).threadRef, browser }] : [],
    );
    for (const { ref, browser } of pages) {
      if (!readEnvironmentScope(ref.environmentId, AuthPreviewOperateScope)) return;
      const message = agentControlledBrowserCloseConfirmation(
        [{ kind: "preview", id: `browser:${browser.tabId}`, resourceId: browser.tabId }],
        readThreadPreviewState(ref).desktopByTabId,
      );
      if (message && !(await readLocalApi()?.dialogs.confirm(message, { variant: "destructive" })))
        return;
    }
    const tools = closing.filter((item) => item.terminal);
    if (tools.length) {
      if (isTerminalCloseConfirmPending(window) || !tools.every(canOperate)) return;
      const running = tools.some(({ thread, terminal }) => {
        if (!readEnvironmentScope(thread.environmentId, AuthTerminalReadScope)) return true;
        const known = appAtomRegistry.get(
          knownTerminalSessionsAtom(thread.environmentId, thread.id),
        );
        const session = known?.find((s) => s.target.terminalId === terminal?.terminalId);
        // A restored tab whose session did not survive a server restart has nothing to stop.
        if (known && !session && !terminal?.launch) return false;
        return session?.state.summary?.hasRunningSubprocess !== false;
      });
      if (
        running &&
        !(await confirmTerminalClose(
          [tools[0]!.title, ...tools.slice(1).map((item) => item.title)],
          window,
          true,
        ))
      )
        return;
      const latest = useMainTerminals.getState();
      if (!tools.every((item) => canOperate(item) && latest.tabs[item.key] === item.terminal))
        return;
      for (const item of tools) {
        const ref = tabView(item.thread).threadRef;
        terminalActions.closeTerminalSession(item.terminal!.terminalId, ref);
        useTerminalUiStateStore.getState().closeTerminal(ref, item.terminal!.terminalId);
      }
      latest.remove(tools.map((item) => item.key));
    }
    for (const { ref, browser } of pages) {
      const { tabId, key } = browser;
      if (
        !useMainBrowsers.getState().tabs[key] ||
        !readEnvironmentScope(ref.environmentId, AuthPreviewOperateScope)
      )
        continue;
      const state = readThreadPreviewState(ref);
      // A tab waiting to reopen after a server restart has no session left to close.
      if (state.listLoaded && !state.sessions[tabId]) {
        useMainBrowsers.getState().remove(key);
        continue;
      }
      void closePreviewSession({
        main: true,
        threadRef: ref,
        tabId,
        closePreview,
        snapshot: state.sessions[tabId] ?? null,
      }).then((result) => {
        if (result._tag === "Success") useMainBrowsers.getState().remove(key);
      });
    }
    for (const { thread, file } of closing)
      if (file)
        useClosedViewStore.getState().remember({
          kind: "file-tab",
          threadRef: tabView(thread).threadRef,
          file: {
            path: file.path,
            revealLine: file.revealLine,
            ...(file.attachment && { attachment: file.attachment }),
            ...(file.folderTrail && { folderTrail: file.folderTrail }),
          },
        });
    useMainFiles.getState().remove(closing.flatMap(({ file }) => file?.key ?? []));
    const ids = new Set(closing.map((item) => item.key));
    const agents = closing.filter((item) => !item.terminal && !item.browser && !item.file);
    const closed = agents.filter((item) => item.key !== current).reverse();
    const selected = agents.find((item) => item.key === current);
    if (selected) closed.unshift(selected);
    if (closed.length)
      useClosedViewStore
        .getState()
        .rememberAgentTabs(closed.map((item) => tabView(item.thread).threadRef));
    const hidden = agents.map((item) => item.key).filter((key) => key !== draftTab);
    if (hidden.length)
      setLayout((prev) => ({ ...prev, hidden: [...new Set([...prev.hidden, ...hidden])] }));
    if (!ids.has(current)) return;
    const neighbour =
      tabs.slice(selectedIndex + 1).find((item) => !ids.has(item.key)) ??
      tabs.slice(0, selectedIndex).findLast((item) => !ids.has(item.key));
    // New files go last, so the neighbour may belong to a thread the user was not in.
    const file = tabs[selectedIndex]?.file;
    const next =
      file && neighbour && threadShellKey(neighbour.thread) !== file.owner
        ? (tabs.find((item) => item.key === file.owner && !ids.has(item.key)) ?? neighbour)
        : neighbour;
    if (next) {
      open(next);
      if (next.file) requestWorkspaceFocus({ area: next.key }, strip.current?.ownerDocument);
    } else if (pane?.split) pane.focusOther();
    else if (!mainTool) onEmpty?.();
  }
  useImperativeHandle(closeMainTabRef, () => () => {
    const active = tabs[selectedIndex];
    if (active) void close([active]);
  });

  const cycle = useEffectEvent((event: KeyboardEvent) => {
    if (
      pane?.focused === false ||
      !isElectron ||
      event.defaultPrevented ||
      event.isComposing ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      event.key !== "Tab" ||
      strip.current?.closest("[inert]") ||
      document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) ||
      (event.target instanceof Element &&
        event.target.closest(
          '[data-workspace-area="panel"],[data-thread-terminal-drawer]:not([data-terminal-owner="main"]),[data-side-chat-pane],[data-keybinding-capture]',
        ))
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    const next = tabs[(selectedIndex + (event.shiftKey ? -1 : 1) + tabs.length) % tabs.length];
    if (next && tabs.length > 1) open(next);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The focused composer and the tab strip share the desktop cycling shortcut.
  useEffect(() => {
    window.addEventListener("keydown", cycle, true);
    return () => window.removeEventListener("keydown", cycle, true);
  }, []);

  const canRename = (member: Tab) =>
    member.browser || member.file
      ? false
      : member.terminal
        ? true
        : member.key !== draftTab &&
          readEnvironmentScope(member.thread.environmentId, AuthOrchestrationOperateScope);
  function rename(member: Tab) {
    if (member.file) return useMainFiles.getState().keep(member.key);
    if (!canRename(member)) return;
    if (!member.terminal && member.key === current) onRenameActive();
    else setEditing(member.key);
  }
  async function menu(event: MouseEvent, member: Tab, index: number) {
    const key = member.key;
    const unpinned = (item: Tab) => !pinned.has(item.key);
    const others = tabs.filter((item, i) => i !== index && unpinned(item));
    const right = tabs.slice(index + 1).filter(unpinned);
    const action = await showContextMenuFallback(
      [
        ...(pane
          ? [
              {
                id: "split",
                label: gt`Move tab to split`,
                icon: "split",
                disabled: tabs.length < 2,
                children: [
                  { id: "right-pane", label: gt`Right`, icon: "arrow-right" },
                  { id: "left", label: gt`Left`, icon: "arrow-left" },
                  { id: "down", label: gt`Down`, icon: "arrow-down" },
                  { id: "up", label: gt`Up`, icon: "arrow-up" },
                ],
              },
            ]
          : []),
        ...(member.browser
          ? [
              {
                id: "browser-panel",
                label: gt`Move to right panel`,
                disabled: !readEnvironmentScope(
                  member.thread.environmentId,
                  AuthPreviewOperateScope,
                ),
              },
            ]
          : []),
        ...(member.terminal
          ? [
              { id: "drawer", label: gt`Move to terminal drawer`, disabled: !canOperate(member) },
              { id: "panel", label: gt`Move to right panel`, disabled: !canOperate(member) },
            ]
          : []),
        ...(member.file?.preview ? [{ id: "keep-open", label: gt`Keep open`, icon: "check" }] : []),
        ...(member.file && !member.file.attachment
          ? [{ id: "copy-path", label: gt`Copy path`, icon: "copy" }]
          : []),
        {
          id: "rename",
          separatorBefore: !!pane,
          label: gt`Rename`,
          icon: "pencil",
          disabled: !canRename(member),
        },
        {
          id: "pin",
          label: pinned.has(key) ? gt`Unpin` : gt`Pin`,
          icon: pinned.has(key) ? "pin-off" : "pin",
        },
        {
          id: "close",
          label: gt`Close`,
          icon: "x",
          separatorBefore: true,
          disabled: key === fixedTab,
          ...(isElectron && key === current
            ? { detail: isMacPlatform(navigator.platform) ? "⌘W" : "Ctrl+W" }
            : {}),
        },
        { id: "others", label: gt`Close others`, icon: "close-others", disabled: !others.length },
        {
          id: "right",
          label: gt`Close to the right`,
          icon: "close-right",
          disabled: !right.length,
        },
        ...(pane?.split
          ? [{ id: "merge", label: gt`Close split pane`, icon: "x", separatorBefore: true }]
          : []),
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    switch (action) {
      case "keep-open":
        useMainFiles.getState().keep(key);
        break;
      case "copy-path":
        if (member.file) copyFilePath(member.file, member.thread, messages);
        break;
      case "browser-panel": {
        if (
          !member.browser ||
          !readEnvironmentScope(member.thread.environmentId, AuthPreviewOperateScope) ||
          !useMainBrowsers.getState().tabs[key]
        )
          return;
        const ref = tabView(member.thread).threadRef;
        useMainBrowsers.getState().remove(key);
        useRightPanelStore.getState().openBrowser(ref, member.browser.tabId);
        setActivePreviewTab(ref, member.browser.tabId);
        pane?.select(member.browser.owner);
        break;
      }
      case "drawer":
      case "panel": {
        if (!member.terminal || !canOperate(member) || !useMainTerminals.getState().tabs[key])
          return;
        const ref = tabView(member.thread).threadRef;
        const id = member.terminal.terminalId;
        if (action === "drawer")
          useTerminalUiStateStore.getState().ensureTerminal(ref, id, { open: true, active: true });
        else useRightPanelStore.getState().openTerminal(ref, id);
        useMainTerminals.getState().remove([key]);
        pane?.select(member.terminal.owner);
        focusTerminal(ref, id);
        break;
      }
      case "merge":
        pane?.merge();
        break;
      case "left":
      case "right-pane":
      case "up":
      case "down":
        if (pane)
          pane.move(key, { pane: pane.id, direction: action === "right-pane" ? "right" : action });
        break;
      case "rename":
        rename(member);
        break;
      case "pin":
        useMainFiles.getState().keep(key);
        setLayout((prev) => ({
          ...prev,
          pinned: prev.pinned.includes(key)
            ? prev.pinned.filter((item) => item !== key)
            : [...prev.pinned, key],
        }));
        break;
      case "close":
        close([member]);
        break;
      case "others":
        close(others);
        break;
      case "right":
        close(right);
        break;
    }
  }

  return (
    <>
      {grouped && section !== "active" && (
        <span className="mr-2 shrink-0 text-xs text-muted-foreground">
          {section === "settled"
            ? gt({ context: "sidebar section" })`Settled`
            : gt({ context: "sidebar section" })`Snoozed`}
        </span>
      )}
      <div
        ref={strip}
        data-drag-region-clipped-no-drag
        data-thread-tabs
        onWheel={(event) => {
          if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
          event.currentTarget.scrollLeft +=
            event.deltaY *
            (event.deltaMode === 1
              ? 16
              : event.deltaMode === 2
                ? event.currentTarget.clientWidth
                : 1);
        }}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
      >
        {tabs.map((member, index) => {
          const key = member.key;
          const active = key === current;
          const subagent =
            !member.terminal &&
            !member.browser &&
            !member.file &&
            (member.thread.lineage.relationshipToParent === "subagent" ||
              member.thread.delegatedFrom != null);
          return (
            <WorkspaceTab
              key={key}
              id={key}
              active={active}
              compact={subagent}
              disabled={(!pane?.split && tabs.length < 2) || editing !== null}
              onClose={() => close([member])}
              onMenu={(event) => void menu(event, member, index)}
              onRename={() => rename(member)}
            >
              {pinned.has(key) && (
                <PinIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
              )}
              {member.browser ? (
                <BrowserLabel
                  thread={member.thread}
                  browser={member.browser}
                  active={active}
                  showProject={showProject}
                  onClick={() => open(member)}
                  onClose={() => close([member])}
                />
              ) : member.file ? (
                <FileLabel
                  thread={member.thread}
                  file={member.file}
                  title={member.title || gt`Files`}
                  showProject={showProject}
                  onClick={() => open(member)}
                  onClose={() => close([member])}
                />
              ) : active && !member.terminal && children ? (
                children
              ) : editing === key ? (
                <input
                  autoFocus
                  aria-label={gt`Thread title`}
                  dir="auto"
                  defaultValue={member.title}
                  className="min-w-0 w-36 rounded-sm bg-transparent outline-none ring-1 ring-ring"
                  onFocus={(event) => event.currentTarget.select()}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setEditing(null);
                    } else if (event.key === "Enter") {
                      event.preventDefault();
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={(event) => {
                    setEditing(null);
                    if (member.terminal) {
                      const title = event.currentTarget.value.trim();
                      if (title) useMainTerminals.getState().put({ ...member.terminal, title });
                    } else onRename(event.currentTarget.value, member.thread);
                  }}
                />
              ) : (
                <SharedTooltipTrigger
                  label={member.title}
                  render={
                    <button
                      type="button"
                      className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      ref={active ? titleButtonRef : undefined}
                      onClick={() => {
                        if (!active || pane?.focused === false) open(member);
                      }}
                    />
                  }
                >
                  <ThreadTabIcon
                    showProject={showProject}
                    thread={member.thread}
                    terminal={!!member.terminal}
                    subagent={subagent}
                  />
                  <span dir="auto" className="truncate">
                    {member.title}
                  </span>
                </SharedTooltipTrigger>
              )}
              {!member.browser && !member.file && key !== fixedTab && (
                <PanelTabCloseButton
                  label={gt`Close ${{ title: member.title }}`}
                  onClick={() => close([member])}
                >
                  {!member.terminal && <TabStatus thread={member.thread} active={active} />}
                </PanelTabCloseButton>
              )}
            </WorkspaceTab>
          );
        })}
      </div>
    </>
  );
}
