import type { RunId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadLinkedPullRequest } from "@t3tools/contracts/threadPullRequest";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { sideThreadComposer, sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import { useEffect, useRef } from "react";
import { useDiffPanelStore } from "../diffPanelStore";
import {
  selectActiveRightPanelSurface,
  selectThreadRightPanelState,
  pullRequestSurface,
  showsIconList,
  useRightPanelStore,
  withPullRequestUrlHost,
} from "../rightPanelStore";
import { readThreadShell } from "../state/entities";
import { isThreadPoppedOut } from "../threadPopoutStore";
import type { TurnDiffSummary } from "../types";
import {
  observeProactivePanelUserChoice,
  resolveProactiveSubagentsOfferRevision,
  resolveProactiveTurnDiffAction,
  resolveProactiveTurnDiffRevision,
  shouldOpenProactivePullRequest,
  shouldOpenProactiveSubagents,
  shouldOpenProactiveTurnDiff,
} from "../components/ChatView.logic";

// Diffs waiting for their checkpoint, by thread; see resolveProactiveTurnDiffRevision.
const deferredTurnDiffRevisions = new Map<string, { turnId: RunId; revision: number }>();

/**
 * Opens the right panel on its own when there is something new to look at:
 * subagents, a change request linked to the thread, or the diff of a turn that
 * just completed. A panel the user opened or closed since wins; see
 * observeProactivePanelUserChoice.
 */
export function useProactivePanels(input: {
  // Null for drafts and while the thread is unavailable.
  readonly threadRef: ScopedThreadRef | null;
  readonly enabled: boolean;
  /** The thread is in its own window, which shows no side chat or subagent tabs. */
  readonly poppedOut: boolean;
  readonly settingsHydrated: boolean;
  readonly threadDetailLoading: boolean;
  readonly runningTurnId: RunId | null;
  readonly latestRun: { readonly runId: RunId; readonly status: string } | null;
  readonly latestRunSettled: boolean;
  readonly turnDiffSummaries: ReadonlyArray<TurnDiffSummary>;
  readonly isGitRepo: boolean | undefined;
  /** What the Pull request icon shows. */
  readonly pullRequestPanelTarget: ThreadLinkedPullRequest | null;
  readonly hasLinkedPullRequestDetail: boolean;
  readonly pullRequestsKey: string | null;
  readonly pullRequestsCapabilityKnown: boolean;
  readonly supportsPullRequests: boolean;
  readonly pullRequestsSurfaceAvailable: boolean;
  readonly visiblePullRequestCount: number;
  readonly subagentsKey: string | null;
  readonly activeSubagentsKey: string | null;
  readonly hasActiveSubagents: boolean;
  readonly onDiffPanelOpen: (() => void) | undefined;
}) {
  const {
    threadRef,
    enabled: proactivePanelsEnabledSetting,
    poppedOut,
    settingsHydrated: clientSettingsHydrated,
    threadDetailLoading,
    runningTurnId: activeRunningTurnId,
    latestRun: activeLatestRun,
    latestRunSettled,
    turnDiffSummaries,
    isGitRepo,
    pullRequestPanelTarget,
    hasLinkedPullRequestDetail,
    pullRequestsKey: proactivePullRequestsKey,
    pullRequestsCapabilityKnown,
    supportsPullRequests,
    pullRequestsSurfaceAvailable,
    visiblePullRequestCount,
    subagentsKey: proactiveSubagentsKey,
    activeSubagentsKey: proactiveActiveSubagentsKey,
    hasActiveSubagents,
    onDiffPanelOpen,
  } = input;
  const proactivePanelObservationRef = useRef<ReturnType<
    typeof observeProactivePanelUserChoice
  > | null>(null);
  const threadKey = threadRef ? scopedThreadKey(threadRef) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens proactive surfaces in the right panel store as runs, subagents, and linked PRs change
  useEffect(() => {
    if (threadKey === null || threadRef === null) {
      proactivePanelObservationRef.current = null;
      return;
    }
    const panels = useRightPanelStore.getState();
    const observation = observeProactivePanelUserChoice(proactivePanelObservationRef.current, {
      threadKey: threadKey,
      runningTurnId: activeRunningTurnId,
      userActionRevision: panels.getUserActionRevision(threadRef),
    });
    proactivePanelObservationRef.current = observation;
    const {
      runningTurnId: previousRunningTurnId,
      targetKey: previousTargetKey,
      subagentsKey: previousSubagentsKey,
      userActionRevision,
    } = observation;
    const openSurface = selectActiveRightPanelSurface(panels.byThreadKey, threadRef);
    const ownPullRequest =
      pullRequestPanelTarget &&
      pullRequestSurface({ ...withPullRequestUrlHost(pullRequestPanelTarget), own: true });
    const followSelectedPullRequest =
      ownPullRequest !== null &&
      openSurface?.kind === "pull-request" &&
      openSurface.own === true &&
      openSurface.id !== ownPullRequest.id;
    // The icon stands for the thread's current PR, so its open view follows even with proactive
    // panels off or after the user chose it.
    if (followSelectedPullRequest) {
      panels.openProactive(
        threadRef,
        ownPullRequest,
        panels.getUserActionRevision(threadRef),
        true,
      );
    }
    if (!clientSettingsHydrated) return;

    const proactivePanelsEnabled = proactivePanelsEnabledSetting;
    const hasSupportedPullRequest =
      proactivePullRequestsKey !== null &&
      (!pullRequestsCapabilityKnown || supportsPullRequests || pullRequestsSurfaceAvailable);
    const eligibleLink =
      proactivePanelsEnabled &&
      shouldOpenProactivePullRequest(previousTargetKey, proactivePullRequestsKey);
    const shouldDeferLink = eligibleLink && (!pullRequestsCapabilityKnown || hasActiveSubagents);
    const eligibleSubagents =
      proactivePanelsEnabled &&
      shouldOpenProactiveSubagents(previousSubagentsKey, proactiveSubagentsKey);
    // Defer subagents while thread detail loads (so transient shell keys cannot preempt projection ids),
    // and while PR capability loads when a linked PR would take precedence over settled subagents.
    const shouldDeferSubagents =
      proactivePanelsEnabled &&
      (threadDetailLoading ||
        (eligibleSubagents &&
          proactiveSubagentsKey !== null &&
          !hasActiveSubagents &&
          proactivePullRequestsKey !== null &&
          !pullRequestsCapabilityKnown));
    proactivePanelObservationRef.current = {
      ...observation,
      targetKey: shouldDeferLink ? (previousTargetKey ?? null) : proactivePullRequestsKey,
      subagentsKey: shouldDeferSubagents ? previousSubagentsKey : proactiveSubagentsKey,
    };
    let openedProactive = false;
    const openSubagentsFirst =
      eligibleSubagents &&
      proactiveSubagentsKey !== null &&
      !shouldDeferSubagents &&
      (hasActiveSubagents || !hasSupportedPullRequest);
    if (openSubagentsFirst) {
      // A newly spawned active subagent reopens a closed panel mid-turn without stealing focus from an open tab.
      const subagentsOfferRevision = resolveProactiveSubagentsOfferRevision({
        previousSubagentsKey,
        nextSubagentsKey: proactiveSubagentsKey,
        activeSubagentsKey: proactiveActiveSubagentsKey,
        panelIsOpen:
          openSurface !== null ||
          showsIconList(selectThreadRightPanelState(panels.byThreadKey, threadRef)),
        observedUserActionRevision: userActionRevision,
        currentUserActionRevision: panels.getUserActionRevision(threadRef),
      });
      const activeChildRef =
        openSurface?.kind === "thread"
          ? scopeThreadRef(threadRef.environmentId, openSurface.threadId)
          : null;
      const activeThreadKind =
        activeChildRef === null
          ? null
          : sideThreadKindOf(readThreadShell(activeChildRef)?.source ?? null);
      openedProactive = panels.openProactive(
        threadRef,
        {
          kind: "subagents",
          key: proactiveSubagentsKey,
          // A pop-out shows no conversation tabs, and a child in its own window leaves a placeholder here.
          activeThreadYields:
            poppedOut ||
            (activeChildRef !== null && isThreadPoppedOut(activeChildRef)) ||
            (activeThreadKind !== null && sideThreadComposer(activeThreadKind) === "read-only"),
        },
        subagentsOfferRevision,
      );
    }
    if (
      !openedProactive &&
      eligibleLink &&
      proactivePullRequestsKey !== null &&
      !shouldDeferLink &&
      pullRequestsCapabilityKnown
    ) {
      if (
        !followSelectedPullRequest &&
        pullRequestsSurfaceAvailable &&
        (visiblePullRequestCount > 1 || !hasLinkedPullRequestDetail || !supportsPullRequests)
      ) {
        openedProactive = panels.openProactive(
          threadRef,
          { kind: "linked-items", key: proactivePullRequestsKey },
          userActionRevision,
        );
      } else if (!followSelectedPullRequest && supportsPullRequests && ownPullRequest !== null) {
        openedProactive = panels.openProactive(threadRef, ownPullRequest, userActionRevision);
      }
    }
    if (threadDetailLoading) return;

    const settledTurnId = latestRunSettled ? (activeLatestRun?.runId ?? null) : null;
    const newlyCompletedTurnId = shouldOpenProactiveTurnDiff({
      previousRunningTurnId,
      runningTurnId: activeRunningTurnId,
      settledTurnId,
      turnCompleted: activeLatestRun?.status === "completed",
    })
      ? settledTurnId
      : null;
    const shouldDeferCompletionForSubagents =
      proactivePanelsEnabled &&
      newlyCompletedTurnId !== null &&
      hasActiveSubagents &&
      !hasSupportedPullRequest;
    const eligibleCompletion =
      proactivePanelsEnabled &&
      newlyCompletedTurnId !== null &&
      !hasActiveSubagents &&
      !hasSupportedPullRequest;
    const completedCheckpoint = eligibleCompletion
      ? turnDiffSummaries.find((checkpoint) => checkpoint.runId === newlyCompletedTurnId)
      : undefined;
    const diffAction = eligibleCompletion
      ? resolveProactiveTurnDiffAction({
          checkpoint: completedCheckpoint,
          isGitRepo,
        })
      : "ignore";
    proactivePanelObservationRef.current = {
      ...proactivePanelObservationRef.current,
      // Preserve first-entry eligibility while capabilities, active subagents, checkpoint or repository load.
      runningTurnId:
        diffAction === "defer" || shouldDeferLink || shouldDeferCompletionForSubagents
          ? previousRunningTurnId
          : activeRunningTurnId,
    };
    if (newlyCompletedTurnId === null) return;
    const diff = resolveProactiveTurnDiffRevision({
      deferral: deferredTurnDiffRevisions.get(threadKey),
      completedTurnId: newlyCompletedTurnId,
      diffAction,
      userActionRevision,
    });
    if (diff.deferral === undefined) deferredTurnDiffRevisions.delete(threadKey);
    else deferredTurnDiffRevisions.set(threadKey, diff.deferral);
    if (diffAction !== "open") return;
    if (
      !panels.openProactive(
        threadRef,
        { kind: "diff", turnId: newlyCompletedTurnId },
        diff.revision,
      )
    ) {
      return;
    }
    useDiffPanelStore.getState().selectDefaultScope(threadRef);
    onDiffPanelOpen?.();
  }, [
    activeLatestRun?.runId,
    activeLatestRun?.status,
    activeRunningTurnId,
    clientSettingsHydrated,
    hasActiveSubagents,
    hasLinkedPullRequestDetail,
    isGitRepo,
    latestRunSettled,
    pullRequestPanelTarget,
    onDiffPanelOpen,
    poppedOut,
    proactivePanelsEnabledSetting,
    proactivePullRequestsKey,
    proactiveActiveSubagentsKey,
    proactiveSubagentsKey,
    pullRequestsCapabilityKnown,
    pullRequestsSurfaceAvailable,
    supportsPullRequests,
    threadDetailLoading,
    threadKey,
    threadRef,
    turnDiffSummaries,
    visiblePullRequestCount,
  ]);
}
