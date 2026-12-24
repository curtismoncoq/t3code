import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import { placeMainBrowser } from "./mainBrowserTabs";
import { placeMainFile } from "./mainFileTabs";
import type { OpenPreviewMutation } from "./browser/openFileInPreview";
import type { ClosedView, ClosedViewEntry } from "./closedViewStore";
import { openPreviewSession } from "./components/preview/openPreviewSession";
import {
  openPanelInPlace,
  rightPanelHostRef,
  type RightPanelSurface,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";

export interface ReopenOwnerState {
  environmentKnown: boolean;
  catalogReady: boolean;
  ownerExists: boolean;
  /** False only for a side chat tab whose thread is gone. */
  sideChatExists: boolean;
  shellLive: boolean;
  panel: ThreadRightPanelState;
  /** True for a file that has its tab again. */
  fileOpen: boolean;
}

export function planNextReopen(
  entries: readonly ClosedViewEntry[],
  ownerState: (entry: ClosedViewEntry) => ReopenOwnerState,
): { drop: ClosedViewEntry[]; restore: ClosedViewEntry | null } {
  const drop: ClosedViewEntry[] = [];
  for (const entry of entries) {
    const owner = ownerState(entry);
    if (!owner.environmentKnown) {
      if (!owner.catalogReady) break;
      drop.push(entry);
      continue;
    }
    if (!owner.ownerExists || !owner.sideChatExists) {
      if (owner.shellLive) continue;
      break;
    }
    if (entry.kind === "agent-tab") return { drop, restore: entry };
    const alreadyOpen =
      entry.kind === "panel-tab"
        ? owner.panel.isOpen && owner.panel.surfaces.some((s) => s.id === entry.surface.id)
        : entry.kind === "file-tab"
          ? owner.fileOpen
          : owner.panel.surfaces.some(
              (s) => s.kind === "preview" && s.resourceId === entry.snapshot.tabId,
            );
    if (alreadyOpen) {
      drop.push(entry);
      continue;
    }
    return { drop, restore: entry };
  }
  return { drop, restore: null };
}

export function pullRequestsSearchForRestore<S extends object>(
  preferences: S,
  selected: RightPanelSurface | null,
) {
  if (selected?.kind !== "pull-request") return preferences;
  return {
    ...preferences,
    repository: selected.repository,
    number: selected.number,
    selectedProjectId: selected.projectId as ProjectId,
    ...(selected.host === undefined ? {} : { selectedHost: selected.host }),
    ...(selected.environmentId === undefined
      ? {}
      : { selectedEnvironmentId: selected.environmentId as EnvironmentId }),
  };
}

export function issuesSearchForRestore<S extends object>(
  preferences: S,
  selected: RightPanelSurface | null,
) {
  if (selected?.kind !== "issue") return preferences;
  return {
    ...preferences,
    ...(selected.environmentId === undefined
      ? {}
      : { selectedEnvironmentId: selected.environmentId as EnvironmentId }),
    selectedProjectId: selected.projectId as ProjectId,
    ...(selected.host === undefined ? {} : { selectedHost: selected.host }),
    tracker: selected.tracker,
    scope: selected.scope,
    key: selected.key,
  };
}

/** Opens the view where it was and leaves the user in place: going there is the caller's. */
export async function reopenClosedView(
  view: ClosedView,
  options: {
    openPreview: OpenPreviewMutation;
    workspaceAvailable: boolean;
    onMainTab?: (key: string) => void;
  },
): Promise<boolean> {
  if (view.kind === "agent-tab") return true;
  const panels = useRightPanelStore.getState();
  const ref = view.threadRef;

  if (view.kind === "browser") {
    const url = view.snapshot.navStatus._tag === "Idle" ? undefined : view.snapshot.navStatus.url;
    const result = await openPreviewSession({
      openPreview: options.openPreview,
      threadRef: ref,
      ...(url === undefined ? {} : { url }),
      ...(view.snapshot.viewport === undefined ? {} : { viewport: view.snapshot.viewport }),
      ...(view.snapshot.profileId === undefined ? {} : { profileId: view.snapshot.profileId }),
      ...(view.snapshot.zoomFactor === undefined ? {} : { zoomFactor: view.snapshot.zoomFactor }),
      ...(view.snapshot.colorScheme === undefined
        ? {}
        : { colorScheme: view.snapshot.colorScheme }),
    });
    if (result._tag === "Failure") return false;
    if (view.main) {
      const key = placeMainBrowser(ref, result.value.tabId);
      options.onMainTab?.(key);
    } else openPanelInPlace(() => panels.openBrowser(ref, result.value.tabId));
    return true;
  }
  if (view.kind === "file-tab") {
    const { revealLine, ...target } = view.file;
    if (!options.workspaceAvailable && !target.attachment) return false;
    options.onMainTab?.(
      placeMainFile(scopedThreadKey(rightPanelHostRef(ref)), target, {
        line: revealLine ?? undefined,
      }),
    );
    return true;
  }
  return openPanelInPlace(() => reopenPanelTab(view, options.workspaceAvailable));
}

function reopenPanelTab(
  view: Extract<ClosedView, { kind: "panel-tab" }>,
  workspaceAvailable: boolean,
): boolean {
  const panels = useRightPanelStore.getState();
  const ref = view.threadRef;
  const surface = view.surface;
  if (!workspaceAvailable && surface.kind === "files") return false;
  switch (surface.kind) {
    case "preview":
      if (surface.resourceId !== null) return false;
      panels.openBrowser(ref, null);
      break;
    case "device":
      if (surface.target) {
        panels.openDevice(ref, surface.target);
        if (surface.title) panels.renameDevice(ref, surface.id, surface.title, surface.title);
      } else panels.open(ref, "device");
      break;
    case "pull-request":
      panels.openPullRequest(ref, surface);
      break;
    case "issue":
      panels.openIssue(ref, surface);
      break;
    case "thread":
      panels.openThread(ref, surface.threadId, surface.role);
      break;
    case "linked-thread":
      panels.openLinkedThread(ref, surface);
      break;
    case "workflow-run":
      panels.openWorkflowRun(ref, surface);
      break;
    default:
      panels.open(ref, surface.kind);
  }
  return true;
}
