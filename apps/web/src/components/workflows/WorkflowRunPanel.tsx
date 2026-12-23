import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  workflowReferenceIssue,
  workflowReferencePullRequest,
  workflowReferenceThreadId,
} from "@t3tools/client-runtime/workflows";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { WorkflowRunReference } from "@t3tools/contracts/workflow";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";

import { openLinkedThreadRead, openSideThread } from "../../lib/sideChatPane";
import { type RightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { useConnectedEnvironmentIds } from "../../state/environments";
import { useLinkedEnvironments } from "../../state/peerLinks";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { buildThreadRouteParams } from "../../threadRoutes";
import { WorkflowRunFeed, type WorkflowThreadTarget } from "./WorkflowRunFeed";
import { WorkflowsEmpty } from "./WorkflowsEmpty";

/** A workflow run as a tab of `threadRef`'s panel, where what it links to opens too. */
export function WorkflowRunPanel({
  threadRef,
  surface,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly surface: Extract<RightPanelSurface, { kind: "workflow-run" }>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = surface.environmentId as EnvironmentId;
  const connectedIds = useConnectedEnvironmentIds();
  const linkedLabels = useLinkedEnvironments(environmentId);
  const detail = useEnvironmentQuery(
    serverEnvironment.workflowRun({ environmentId, input: { runId: surface.runId } }),
  );
  const parentRunId = detail.data?.run.parentRunId ?? null;
  const parent = useEnvironmentQuery(
    parentRunId === null
      ? null
      : serverEnvironment.workflowRun({ environmentId, input: { runId: parentRunId } }),
  );
  if (detail.data === null) {
    return detail.error === null ? (
      <p className="p-4 text-xs text-muted-foreground" role="status">
        <T>Loading the run…</T>
      </p>
    ) : (
      <WorkflowsEmpty title={gt`This run is not here`} description={detail.error} />
    );
  }
  const { run, children = [], questions = [] } = detail.data;
  const node = allWorkflowRunNodes(groupWorkflowRuns([], [run, ...children], questions)).find(
    (entry) => entry.run.runId === run.runId,
  )!;
  const parentRun = parent.data?.run ?? null;

  const openRun = (runId: string | null) => {
    const target = [...(parentRun === null ? [] : [parentRun]), ...children].find(
      (entry) => entry.runId === runId,
    );
    if (target !== undefined) {
      useRightPanelStore
        .getState()
        .openWorkflowRun(threadRef, { environmentId, runId: target.runId, title: target.title });
    }
  };
  const openThread = (thread: WorkflowThreadTarget) => {
    const target = scopeThreadRef(
      (thread.environmentId ?? environmentId) as EnvironmentId,
      ThreadId.make(thread.threadId),
    );
    const label = connectedIds.includes(target.environmentId)
      ? undefined
      : linkedLabels.get(target.environmentId);
    if (label !== undefined) {
      openLinkedThreadRead({
        panelRef: threadRef,
        target: { viaEnvironmentId: environmentId, ...target, label, title: null },
        intent: "primary",
        navigate,
      });
      return;
    }
    openSideThread({
      threadRef: target,
      role: "linked",
      panelRef: threadRef,
      intent: "primary",
      navigate: (ref) =>
        void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) }),
    });
  };
  const openReference = (reference: WorkflowRunReference) => {
    const panel = useRightPanelStore.getState();
    // The thread's linked items carry no environment, so one of them opens the tab it already has.
    const elsewhere = environmentId === threadRef.environmentId ? {} : { environmentId };
    const item = <Ref extends { readonly host?: string | undefined }>({ host, ...ref }: Ref) => ({
      ...elsewhere,
      ...ref,
      ...(host === undefined ? {} : { host }),
      ...(reference.url === null ? {} : { url: reference.url }),
    });
    const issue = workflowReferenceIssue(reference);
    const pullRequest = workflowReferencePullRequest(reference);
    const threadId = workflowReferenceThreadId(reference);
    if (issue !== null) panel.openIssue(threadRef, item(issue));
    else if (pullRequest !== null) panel.openPullRequest(threadRef, item(pullRequest));
    else if (threadId !== null) openThread({ threadId, environmentId: null });
    else if (reference.url !== null) window.open(reference.url, "_blank", "noopener,noreferrer");
  };

  return (
    <div className="@container/feed min-h-0 flex-1 overflow-y-auto">
      <WorkflowRunFeed
        environmentId={environmentId}
        node={node}
        parent={parentRun}
        shownTab={null}
        embedded
        onSelect={openRun}
        onOpenThread={openThread}
        onOpenReference={openReference}
      />
    </div>
  );
}
