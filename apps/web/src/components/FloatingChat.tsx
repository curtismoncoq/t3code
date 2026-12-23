import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { type EnvironmentId, type ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { T, useGT } from "gt-react";
import { BotIcon } from "lucide-react";
import { type ReactNode, useEffect } from "react";

import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { ComposerHandleContext } from "../composerHandleContext";
import { focusFloatingTab } from "../floatingWorkspaceFocus";
import { type FloatingChatTab, useFloatingWorkspaceStore } from "../floatingWorkspaceStore";
import { useActiveThreadRef } from "../hooks/useActiveThreadRef";
import { useEnvironmentSettings } from "../hooks/useSettings";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import { refreshArchivedThreadsForEnvironment } from "../lib/archivedThreadsState";
import { releaseComposerDraftUploads } from "../lib/composerDraftUploads";
import { newThreadId } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { resolveAppModelSelectionForInstance } from "../modelSelection";
import {
  isProviderInstancePickerReady,
  type ProviderInstanceEntry,
  providerInstanceEntriesFor,
} from "../providerInstances";
import { hostRightPanel, useRightPanelStore } from "../rightPanelStore";
import { readThreadShell, useQuietThreadShell, waitForThreadShell } from "../state/entities";
import { useEnvironmentProviders } from "../state/environments";
import { useEnvironmentShellHasSnapshot } from "../state/shell";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../types";
import ChatView from "./ChatView";
import { BackgroundThreadContext } from "./chat/backgroundThread";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { toastManager } from "./ui/toast";

function chatRef(environmentId: EnvironmentId, tab: FloatingChatTab): ScopedThreadRef {
  return scopeThreadRef(environmentId, ThreadId.make(tab.threadId));
}

/** The providers a chat can start with, in the model picker's order. */
export function useFloatingChatProviders(
  environmentId: EnvironmentId,
  projectId: ProjectId | null,
): readonly ProviderInstanceEntry[] {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  return providerInstanceEntriesFor(providers, settings, projectId).filter(
    isProviderInstancePickerReady,
  );
}

/** Starts an empty chat with a provider, on the model last used with it, and opens its tab. */
export function useNewFloatingChat(environmentId: EnvironmentId, projectId: ProjectId | null) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders().get(environmentId) ?? [];
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  return async (instanceId: ProviderInstanceId) => {
    if (projectId === null) return;
    const lastUsed =
      useComposerDraftStore.getState().stickyModelSelectionByProvider[instanceId] ?? null;
    const model = resolveAppModelSelectionForInstance(
      instanceId,
      settings,
      providers,
      lastUsed?.model,
    );
    const fail = () => toastManager.add({ type: "error", title: gt`Could not start the chat.` });
    if (model === null) return void fail();
    const threadId = newThreadId();
    const created = await createThread({
      environmentId,
      input: {
        threadId,
        projectId,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- the server replaces this exact title after the first message
        title: "New thread",
        modelSelection: lastUsed?.model === model ? lastUsed : { instanceId, model },
        runtimeMode: resolveProjectSettings(settings, projectId).settings.defaultRuntimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
      },
    });
    if (created._tag === "Failure") {
      if (!isAtomCommandInterrupted(created)) fail();
      return;
    }
    await waitForThreadShell(scopeThreadRef(environmentId, threadId));
    useFloatingWorkspaceStore.getState().openChat(threadId);
    focusFloatingTab();
  };
}

/** Closes a chat's tab: an unused chat is deleted, any other stops and moves to the archive. */
export function useCloseFloatingChat(environmentId: EnvironmentId) {
  const gt = useGT();
  const archiveThread = useOrchestrationCommand(threadEnvironment.archive, {
    reportFailure: false,
  });
  const deleteThread = useOrchestrationCommand(threadEnvironment.delete, { reportFailure: false });
  return async (tab: FloatingChatTab) => {
    const ref = chatRef(environmentId, tab);
    const shell = readThreadShell(ref);
    const store = useFloatingWorkspaceStore.getState();
    if (shell === null) {
      store.closeTab(tab.id);
      return focusFloatingTab();
    }
    const used = shell.latestUserMessageAt !== null;
    if (shell.runtime?.activeRunId != null) {
      const confirmed = await readLocalApi()?.dialogs.confirm(
        gt`This chat is still working. Stop it and close the tab?`,
      );
      if (!confirmed) return;
    }
    store.closeTab(tab.id);
    focusFloatingTab();
    const target = { environmentId, input: { threadId: ref.threadId } };
    const result = used
      ? await archiveThread(target)
      : await deleteThread({ ...target, input: { ...target.input, onlyIfUnused: true } });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      useFloatingWorkspaceStore.getState().openChat(ref.threadId);
      toastManager.add({ type: "error", title: gt`Could not close the chat.` });
      return;
    }
    if (used) return refreshArchivedThreadsForEnvironment(environmentId);
    releaseComposerDraftUploads(ref);
    useComposerDraftStore.getState().clearDraftThread(ref);
  };
}

/** A chat's thread title, or its provider's name until the first message names it. */
export function FloatingChatTitle(props: {
  readonly environmentId: EnvironmentId;
  readonly tab: FloatingChatTab;
  readonly providers: readonly ProviderInstanceEntry[];
  /** Receives the title, for the tab's own labels. */
  readonly children: (title: string, icon: ReactNode) => ReactNode;
}) {
  const gt = useGT();
  const shell = useQuietThreadShell(chatRef(props.environmentId, props.tab));
  const instanceId = shell?.modelSelection.instanceId;
  const provider = props.providers.find((entry) => entry.instanceId === instanceId);
  const title =
    shell !== null && shell.latestUserMessageAt !== null
      ? shell.title
      : (provider?.displayName ?? gt`Chat`);
  return props.children(
    title,
    provider ? <FloatingProviderIcon entry={provider} /> : <BotIcon className="size-3" />,
  );
}

export function FloatingProviderIcon(props: {
  readonly entry: ProviderInstanceEntry;
  readonly className?: string;
}) {
  const { entry, className = "size-3" } = props;
  return (
    <ProviderInstanceIcon
      acpRegistryAgentId={entry.acpRegistryAgentId}
      acpRegistryIconUrl={entry.acpRegistryIconUrl}
      driverKind={entry.driverKind}
      displayName={entry.displayName}
      accentColor={entry.accentColor}
      iconClassName={className}
    />
  );
}

/** The thread in the main view, a draft included, which shows what a floating chat opens. */
function useMainThreadRef(environmentId: EnvironmentId): ScopedThreadRef | null {
  const { shownTarget } = useShownThreadRouteTarget();
  const draftId: DraftId | null = shownTarget?.kind === "draft" ? shownTarget.draftId : null;
  const draft = useComposerDraftStore((store) =>
    draftId === null ? null : store.getDraftSession(draftId),
  );
  const shown = useActiveThreadRef(
    shownTarget?.kind === "server"
      ? { environmentId: shownTarget.threadRef.environmentId, id: shownTarget.threadRef.threadId }
      : draft && { environmentId: draft.environmentId, id: draft.threadId },
  );
  return shown?.environmentId === environmentId ? shown : null;
}

/** The chat itself: the normal thread view without its header, panel and terminal. */
export function FloatingChat(props: {
  readonly environmentId: EnvironmentId;
  readonly tab: FloatingChatTab;
}) {
  const { environmentId, tab } = props;
  const threadId = ThreadId.make(tab.threadId);
  const shell = useQuietThreadShell(chatRef(environmentId, tab));
  const snapshotLoaded = useEnvironmentShellHasSnapshot(environmentId);
  const mainRef = useMainThreadRef(environmentId);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens this chat's file and page links beside the main thread, and uncovers it when the window is full size
  useEffect(() => {
    const ref = scopeThreadRef(environmentId, threadId);
    if (mainRef === null || scopedThreadKey(mainRef) === scopedThreadKey(ref)) return;
    const unhost = hostRightPanel(ref, mainRef);
    const revision = () => useRightPanelStore.getState().getUserActionRevision(mainRef);
    let seen = revision();
    const unsubscribe = useRightPanelStore.subscribe(() => {
      const next = revision();
      if (next === seen) return;
      seen = next;
      const { expanded, setExpanded } = useFloatingWorkspaceStore.getState();
      if (expanded) setExpanded(false);
    });
    return () => {
      unsubscribe();
      unhost();
    };
  }, [environmentId, mainRef, threadId]);

  if (shell === null) {
    return snapshotLoaded ? (
      <p className="p-3 text-xs text-muted-foreground" role="status">
        <T>This chat is no longer available.</T>
      </p>
    ) : null;
  }
  return (
    // `data-side-chat-pane` tells the chat's shortcuts that keys pressed here are its own.
    <div className="flex h-full min-h-0 flex-col" data-side-chat-pane={threadId}>
      <BackgroundThreadContext value>
        <ComposerHandleContext value={null}>
          <ChatView
            embedded={{ hostRef: scopeThreadRef(environmentId, threadId) }}
            environmentId={environmentId}
            routeKind="server"
            threadId={threadId}
          />
        </ComposerHandleContext>
      </BackgroundThreadContext>
    </div>
  );
}
