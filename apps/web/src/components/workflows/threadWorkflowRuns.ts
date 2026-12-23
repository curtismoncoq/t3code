import { useAtomValue } from "@effect/atom-react";
import {
  allWorkflowRunNodes,
  groupWorkflowRuns,
  type WorkflowRunNode,
} from "@t3tools/client-runtime/workflows";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadIssueLink } from "@t3tools/contracts/issue";
import type { OrchestrationV2WorkflowOrigin } from "@t3tools/contracts/orchestrationV2";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import type { WorkflowRunsAbout, WorkflowRunsAboutInput } from "@t3tools/contracts/workflow";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { serverEnvironment } from "../../state/server";
import { workflowEnvironmentIdsAtom } from "./useWorkflowEnvironmentIds";

/** What a thread's workflow runs are found by. */
export interface ThreadWorkflowRunsSource {
  readonly environmentId: EnvironmentId;
  /** The thread itself and the issues and pull requests linked to it. */
  readonly items: ReadonlyArray<WorkflowRunsAboutInput>;
  /** The run the thread is an agent step of, which can be in another environment. */
  readonly origin: OrchestrationV2WorkflowOrigin | null;
}

export interface ThreadWorkflowRun {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowRunNode;
}

export interface ThreadWorkflowRuns {
  readonly status: "off" | "loading" | "failed" | "ready";
  /** Newest first. */
  readonly runs: ReadonlyArray<ThreadWorkflowRun>;
}

export function threadWorkflowRunsSource(thread: {
  readonly threadRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  /** The one its Pull request view shows, which need not be linked. */
  readonly pullRequest: (Omit<PullRequestRef, "projectId"> & { readonly url: string }) | null;
  readonly issues: ReadonlyArray<ThreadIssueLink> | undefined;
  readonly workflowRun: OrchestrationV2WorkflowOrigin | null | undefined;
}): ThreadWorkflowRunsSource {
  const { threadRef, projectId, pullRequest } = thread;
  const pullRequests = new Map(
    [...thread.pullRequests, ...(pullRequest === null ? [] : [pullRequest])].map(
      ({ url, host, repository, number }) => [
        url,
        { subject: url, pullRequest: { projectId, host, repository, number } },
      ],
    ),
  );
  return {
    environmentId: threadRef.environmentId,
    items: [
      { subject: threadRef.threadId },
      ...pullRequests.values(),
      ...(thread.issues ?? []).map(({ url, projectId, tracker, host, scope, key }) => ({
        subject: url,
        issue: { projectId, tracker, host, scope, key },
      })),
    ],
    origin: thread.workflowRun ?? null,
  };
}

// A menu lists them; the Workflows page has the rest.
const RUNS_SHOWN = 50;
const NOT_READ = Atom.make<ThreadWorkflowRuns>({ status: "loading", runs: [] });

function runsIn(
  environmentId: EnvironmentId,
  results: ReadonlyArray<AsyncResult.AsyncResult<WorkflowRunsAbout, unknown>>,
): ReadonlyArray<ThreadWorkflowRun> {
  const read = results.flatMap((result) => AsyncResult.getOrElse(result, () => []));
  // One run can be about the thread and touch several of its items.
  const runs = new Map(read.flatMap((about) => about.runs.map((run) => [run.runId, run])));
  const questions = read.flatMap((about) => about.questions);
  return allWorkflowRunNodes(groupWorkflowRuns([], [...runs.values()], questions)).map((node) => ({
    environmentId,
    node,
  }));
}

// Keyed by the source as JSON, so a render that rebuilds an equal one reads nothing again.
const threadWorkflowRunsAtom = Atom.family((sourceKey: string) => {
  const { environmentId, items, origin } = JSON.parse(sourceKey) as ThreadWorkflowRunsSource;
  return Atom.make((get): ThreadWorkflowRuns => {
    const enabled = get(workflowEnvironmentIdsAtom);
    const about = enabled.includes(environmentId)
      ? items.map((input) => get(serverEnvironment.workflowRunsAbout({ environmentId, input })))
      : [];
    const own =
      origin !== null && enabled.includes(origin.environmentId)
        ? [
            AsyncResult.map(
              get(
                serverEnvironment.workflowRun({
                  environmentId: origin.environmentId,
                  input: { runId: origin.runId },
                }),
              ),
              (detail) => ({ runs: [detail.run], questions: detail.questions ?? [] }),
            ),
          ]
        : [];
    const results = [...about, ...own];
    const runs = (
      origin === null || origin.environmentId === environmentId
        ? runsIn(environmentId, results)
        : [...runsIn(environmentId, about), ...runsIn(origin.environmentId, own)]
    )
      .toSorted((left, right) => right.node.run.startedAt.localeCompare(left.node.run.startedAt))
      .slice(0, RUNS_SHOWN);
    const status =
      results.length === 0
        ? "off"
        : results.some(AsyncResult.isInitial)
          ? "loading"
          : results.some(AsyncResult.isFailure)
            ? "failed"
            : "ready";
    return { status, runs };
  }).pipe(Atom.withLabel(`thread-workflow-runs:${sourceKey}`));
});

/** The runs that concern a thread. Reads nothing while `source` is null. */
export function useThreadWorkflowRuns(source: ThreadWorkflowRunsSource | null): ThreadWorkflowRuns {
  return useAtomValue(source === null ? NOT_READ : threadWorkflowRunsAtom(JSON.stringify(source)));
}
