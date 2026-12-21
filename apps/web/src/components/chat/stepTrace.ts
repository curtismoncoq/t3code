import * as DateTime from "effect/DateTime";
import { workEntryDisplayIndicatesToolFailure, type WorkLogEntry } from "../../session-logic";

export function stepFailed(entry: WorkLogEntry) {
  return (
    entry.toolLifecycleStatus === "failed" ||
    entry.tone === "error" ||
    workEntryDisplayIndicatesToolFailure(entry)
  );
}

export function stepBounds(entry: WorkLogEntry, now?: number) {
  const item = entry.structuredPayload ?? entry.projectedItem?.item;
  const start = item?.startedAt
    ? DateTime.toEpochMillis(item.startedAt)
    : Date.parse(entry.createdAt);
  const end = item?.completedAt
    ? DateTime.toEpochMillis(item.completedAt)
    : entry.toolLifecycleStatus === "inProgress" && now !== undefined
      ? now
      : item?.updatedAt
        ? DateTime.toEpochMillis(item.updatedAt)
        : start;
  return { start, end: Math.max(start, end) };
}

export function stepTrace(
  entries: readonly (WorkLogEntry & { traceParent?: string })[],
  now?: number,
) {
  const agents = new Map<string, string>();
  for (const e of entries) {
    const item = e.structuredPayload;
    if (item?.type === "subagent") agents.set(item.subagentId, e.id);
  }
  const spans = entries.map((entry) => {
    const item = entry.structuredPayload ?? entry.projectedItem?.item;
    const { start, end } = stepBounds(entry, now);
    const kind =
      entry.itemType === "subagent"
        ? "handoff"
        : entry.itemType === "approval_request" || entry.itemType === "user_input_request"
          ? "waiting"
          : entry.itemType === "reasoning" || entry.tone === "thinking"
            ? "model"
            : "tool";
    const parent =
      entry.traceParent ??
      item?.parentItemId ??
      (item?.nodeId ? agents.get(item.nodeId) : undefined);
    return {
      entry,
      start,
      end,
      duration: end - start,
      kind,
      failed: stepFailed(entry),
      parent: parent === entry.id ? undefined : parent,
    } as const;
  });
  let start = Infinity,
    end = now ?? -Infinity;
  let slowest: (typeof spans)[number] | undefined;
  for (const span of spans) {
    start = Math.min(start, span.start);
    end = Math.max(end, span.end);
    if (!slowest || span.duration > slowest.duration) slowest = span;
  }
  const duration = Math.max(0, end - start);
  const ids = new Set(entries.map((e) => e.id));
  return {
    duration,
    slowest: slowest?.entry.id,
    steps: spans.map((span) => ({
      ...span,
      nested: span.parent !== undefined && ids.has(span.parent),
      left: (100 * (span.start - start)) / Math.max(duration, 1),
      width: (100 * span.duration) / Math.max(duration, 1),
    })),
  };
}
