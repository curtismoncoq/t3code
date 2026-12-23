import { threadGroupName } from "@t3tools/client-runtime/state/thread-groups";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import type { DraftSessionState } from "../composerDraftStore";
import {
  readEnvironmentThreadGroupsEnabled,
  readThreadShell,
  readThreadShells,
} from "../state/entities";
import { threadEnvironment } from "../state/threads";
import { carryWorkspaceLayout, threadShellKey, workspaceKey } from "../threadWorkspace";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { randomUUID } from "./utils";

export function useDraftSendGroup() {
  const setGroup = useOrchestrationCommand(threadEnvironment.setGroup);
  return (draft: DraftSessionState | null, environmentId: EnvironmentId) => {
    const proposed = draft?.group;
    if (!proposed || !readEnvironmentThreadGroupsEnabled(environmentId)) return;
    const ref = draft.tabSource;
    if (!ref) {
      const copies = readThreadShells().flatMap((thread) =>
        thread.group?.id === proposed.id ? [thread.group] : [],
      );
      return { group: copies.find((copy) => copy.icon) ?? copies[0] ?? proposed };
    }
    const source = readThreadShell(ref);
    if (!source || !readEnvironmentThreadGroupsEnabled(ref.environmentId)) return;
    if (source.group) return { group: source.group };

    // A provisional group stays local until launch succeeds. Never rejoin a group the source left.
    const group = {
      id: randomUUID(),
      name: threadGroupName(source.title) ?? proposed.name,
    };
    // Before launch: the new thread's shell can arrive, and its route switch, before the result.
    const discardLayout = carryWorkspaceLayout(
      threadShellKey(source),
      workspaceKey(group.id, "active")!,
    );
    let joining: ReturnType<typeof setGroup> | undefined;
    return {
      group,
      onFailed: discardLayout,
      async onStarted(threadId: ThreadId) {
        const current = readThreadShell(ref);
        if (!current) return;
        if (!current.group) {
          if (!joining)
            joining = setGroup({
              environmentId: ref.environmentId,
              input: { threadId: ref.threadId, group, expectedGroup: null },
            });
          await joining;
        }
        // A concurrent grouping wins. Move only a new thread that still has our provisional group.
        const actual = readThreadShell(ref)?.group;
        if (actual && actual.id !== group.id) {
          await setGroup({
            environmentId,
            input: { threadId, group: actual, expectedGroup: group },
          });
        }
      },
    };
  };
}
