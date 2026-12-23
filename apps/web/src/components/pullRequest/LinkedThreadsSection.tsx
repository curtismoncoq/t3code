import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { visibleLinkedThreads } from "@t3tools/client-runtime/state/threads";
import { normalizeThreadPullRequestKey } from "@t3tools/client-runtime/thread-pull-requests";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ThreadIssueKey, ThreadIssueLink } from "@t3tools/contracts/issue";
import type {
  PullRequestLinkedThreadsResult,
  PullRequestRef,
} from "@t3tools/contracts/pullRequest";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import { useNavigate } from "@tanstack/react-router";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT } from "gt-react";
import { MessageSquareIcon } from "lucide-react";

import { useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { openSideThread } from "~/lib/sideChatPane";
import { cn } from "~/lib/utils";
import {
  useAnyEnvironmentHiding,
  useEnvironmentThreadRefs,
  useServerConfigs,
} from "~/state/entities";
import { issueEnvironment } from "~/state/issues";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { environmentQueryDataAtom } from "~/state/query";
import { environmentThreadShells } from "~/state/threads";
import { textDirection } from "~/textDirection";
import { buildThreadRouteParams } from "~/threadRoutes";

import { PULL_REQUEST_ROW_CLASS } from "./PullRequestListRow";

/**
 * Every linked item is its own server query over all threads, and a thread that runs a sweep links
 * hundreds, so only this many of them are asked for other threads.
 */
const QUERIED_LINK_LIMIT = 20;

type LinkedThread = PullRequestLinkedThreadsResult["threads"][number];

/** The threads sharing any of the given links, each once. */
const linkedThreadsAtom = Atom.family((key: string) => {
  const [environmentId, issues, pullRequests] = JSON.parse(key) as [
    EnvironmentId,
    ReadonlyArray<ThreadIssueKey>,
    ReadonlyArray<PullRequestRef>,
  ];
  const queries: ReadonlyArray<Atom.Atom<{ threads: ReadonlyArray<LinkedThread> } | null>> = [
    ...issues.map((input) =>
      environmentQueryDataAtom(issueEnvironment.linkedThreads({ environmentId, input })),
    ),
    ...pullRequests.map((input) =>
      environmentQueryDataAtom(pullRequestEnvironment.linkedThreads({ environmentId, input })),
    ),
  ];
  return Atom.make((get): ReadonlyArray<LinkedThread> => {
    const threads = new Map<ThreadId, LinkedThread>();
    for (const query of queries) {
      for (const thread of get(query)?.threads ?? []) threads.set(thread.id, thread);
    }
    return [...threads.values()];
  });
});

/** The other threads linked to this thread's issues and pull requests. */
export function LinkedThreadsSection({
  threadRef,
  issues,
  pullRequests,
  references,
}: {
  threadRef: ScopedThreadRef;
  issues: ReadonlyArray<ThreadIssueLink>;
  pullRequests: ReadonlyArray<ThreadPullRequestLink>;
  references: ReadonlyMap<ThreadPullRequestLink, PullRequestRef | null>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const trigger = useSideThreadTrigger();
  const { environmentId } = threadRef;
  const listsIssueThreads =
    useServerConfigs().get(environmentId)?.environment.capabilities.issueLinkedThreads === true;
  const hiddenKeys = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom);
  const hidingAnywhere = useAnyEnvironmentHiding();
  const loadedThreadRefs = useEnvironmentThreadRefs(environmentId);
  const issueKeys = (listsIssueThreads ? issues : [])
    .slice(0, QUERIED_LINK_LIMIT)
    .map(({ tracker, host, scope, key }) => ({ tracker, host, scope, key }));
  const pullRequestRefs = pullRequests
    .slice(0, QUERIED_LINK_LIMIT - issueKeys.length)
    .flatMap((link) => {
      const reference = references.get(link) ?? null;
      return reference === null ? [] : [{ ...reference, ...normalizeThreadPullRequestKey(link) }];
    });
  const linkedThreads = useAtomValue(
    linkedThreadsAtom(JSON.stringify([environmentId, issueKeys, pullRequestRefs])),
  );
  const threads = visibleLinkedThreads(
    linkedThreads.filter((thread) => thread.id !== threadRef.threadId),
    environmentId,
    loadedThreadRefs,
    hiddenKeys,
    hidingAnywhere,
  );
  if (threads.length === 0) return null;
  return (
    <section
      aria-label={gt`Linked threads`}
      className="mt-2 flex flex-col border-t border-border/60 pt-2"
    >
      <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground">
        <T>Threads</T>
      </h2>
      {threads.map((thread) => {
        const title = thread.title || gt`Untitled thread`;
        return (
          <button
            key={thread.id}
            type="button"
            {...trigger((intent) =>
              openSideThread({
                threadRef: scopeThreadRef(environmentId, thread.id),
                role: "linked",
                panelRef: threadRef,
                intent,
                navigate: (ref) =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(ref),
                  }),
              }),
            )}
            className={cn(
              PULL_REQUEST_ROW_CLASS,
              "cursor-pointer px-2 text-left hover:bg-accent/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
            )}
          >
            <MessageSquareIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm" dir={textDirection(title)}>
              {title}
            </span>
            {thread.archivedAt !== null || thread.settled ? (
              <span className="shrink-0 text-2xs text-muted-foreground">
                {thread.archivedAt === null ? gt`Settled` : gt`Archived`}
              </span>
            ) : null}
          </button>
        );
      })}
    </section>
  );
}
