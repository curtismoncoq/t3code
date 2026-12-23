import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { environmentThreadDetails } from "../../state/threads";
import { deriveTimelineEntriesFromVisibleTurnItems, type WorkLogEntry } from "../../session-logic";
import { createContext, use, useRef, useState, useSyncExternalStore } from "react";
import {
  ChartNoAxesGanttIcon,
  ChevronRightIcon,
  BotIcon,
  BrainIcon,
  ClockIcon,
  WrenchIcon,
  ArrowRightLeftIcon,
} from "lucide-react";
import { useGT, useMessages, plural, part } from "gt-react";
import type { OrchestrationV2ProviderTurn } from "@t3tools/contracts/orchestrationV2";
import { secondTick, toServerClock } from "@t3tools/client-runtime/clock";
import { latestRunningWork } from "@t3tools/client-runtime/work-log/presentation";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { tickTextContent } from "~/lib/tickTextContent";
import { cn } from "~/lib/utils";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";
import { liveWorkEntryLabel } from "./MessagesTimeline.logic";
import { stepTrace, stepBounds, stepFailed } from "./stepTrace";

export const TraceTurns = createContext<readonly OrchestrationV2ProviderTurn[]>([]);
type Group = Extract<TimelineRow, { kind: "step-group" }>;

export function StepGroupHeader({
  row,
  toggle,
  error,
}: {
  row: Group;
  toggle: () => void;
  error: string | null;
}) {
  const gt = useGT(),
    m = useMessages();
  const [open, setOpen] = useState(false);
  const ctx = use(TimelineRowCtx);
  const entries = row.groupedEntries;
  if (!entries.length)
    return (
      <button type="button" className="text-sm text-muted-foreground" onClick={toggle}>
        {error ?? gt`Load earlier work`}
      </button>
    );
  const current =
    latestRunningWork(entries, (e) => (e.toolLifecycleStatus === "inProgress" ? e : null)) ??
    entries.at(-1)!;
  let failed = 0,
    start = Infinity,
    end = -Infinity,
    count = 0;
  for (const entry of entries) {
    const bounds = stepBounds(entry);
    start = Math.min(start, bounds.start);
    end = Math.max(end, bounds.end);
    if (stepFailed(entry)) failed++;
    count += entry.projectedItem?.item.deferredWork?.itemCount ?? 1;
  }
  return (
    <div className="group/steps min-w-0 text-sm text-muted-foreground">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={row.expanded}
          data-scroll-anchor-ignore
          onClick={toggle}
          className="flex min-h-7 min-w-0 cursor-pointer flex-wrap items-center gap-1.5 rounded-md px-1 text-muted-foreground/70 tabular-nums hover:bg-muted/60 hover:text-foreground"
        >
          <span className="font-medium">{gt`${plural({ count }, { one: part`${{ count }} step`, other: part`${{ count }} steps` })}`}</span>
          {failed > 0 ? (
            <span className="rounded-full bg-destructive/10 px-1.5 text-xs font-medium text-destructive">{gt`${{ failed }} failed`}</span>
          ) : null}
          {row.active ? (
            <>
              <span>·</span>
              {gt`running`}
            </>
          ) : null}
          <span>·</span>
          {row.active ? (
            <span
              ref={tickTextContent(
                (now) =>
                  formatDuration(
                    Math.max(0, toServerClock(ctx.activeThreadEnvironmentId, now) - start),
                    m,
                  ),
                true,
              )}
            />
          ) : (
            formatDuration(end - start, m)
          )}
          <ChevronRightIcon className={cn("size-3.5", row.expanded && "rotate-90")} />
          {error}
        </button>
        <button
          type="button"
          className={cn(
            "flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-xs hover:bg-muted hover:text-foreground",
            !row.expanded &&
              "opacity-0 group-hover/steps:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
          )}
          onClick={() => {
            if (row.deferredWorkItemIds && !row.expanded) toggle();
            setOpen(true);
          }}
        >
          <ChartNoAxesGanttIcon className="size-3.5" />
          {gt`Trace`}
        </button>
      </div>
      {row.active && !row.expanded ? (
        <div className="truncate px-1 text-xs leading-5">
          {liveWorkEntryLabel(current, ctx.workspaceRoot, true, m, ctx.windowsHost)}
        </div>
      ) : null}
      {open ? (
        <Dialog open onOpenChange={setOpen}>
          <TracePanel row={row} />
        </Dialog>
      ) : null}
    </div>
  );
}

const colors = {
  model: "bg-violet-500",
  tool: "bg-sky-500",
  waiting: "bg-amber-500",
  handoff: "bg-teal-500",
  failed: "bg-destructive",
};
const icons = {
  model: BrainIcon,
  tool: WrenchIcon,
  waiting: ClockIcon,
  handoff: ArrowRightLeftIcon,
};
const idle = () => () => {};
function TracePanel({ row }: { row: Group }) {
  const gt = useGT(),
    m = useMessages();
  const ctx = use(TimelineRowCtx);
  const turns = use(TraceTurns);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const now = useSyncExternalStore(
    row.active ? secondTick.subscribe : idle,
    secondTick.getSnapshot,
  );
  const children = Atom.make((get) => {
    const expanded: (WorkLogEntry & { traceParent?: string })[] = [];
    const seen = new Set(row.groupedEntries.map((entry) => entry.id));
    for (const entry of row.groupedEntries) {
      expanded.push(entry);
      const item = entry.structuredPayload;
      if (item?.type !== "subagent" || !ctx.threadRef) continue;
      const ref = item.childThreadId
        ? scopeThreadRef(ctx.threadRef.environmentId, item.childThreadId)
        : item.remoteChild
          ? scopeThreadRef(item.remoteChild.environmentId, item.remoteChild.threadId)
          : null;
      if (!ref) continue;
      const items = get(environmentThreadDetails.timelineVisibleTurnItemsAtom(ref));
      if (!items.length) continue;
      const bounds = stepBounds(entry);
      for (const child of deriveTimelineEntriesFromVisibleTurnItems({
        visibleTurnItems: items,
        optimisticMessages: [],
        resolve: m,
      })) {
        if (child.kind !== "work" || seen.has(child.entry.id)) continue;
        const start = stepBounds(child.entry).start;
        if (start < bounds.start || (item.completedAt && start > bounds.end)) continue;
        seen.add(child.entry.id);
        expanded.push({ ...child.entry, traceParent: entry.id });
      }
    }
    return expanded;
  }).pipe(Atom.setIdleTTL(0));
  const entries = useAtomValue(children);
  const { steps, duration, slowest } = stepTrace(
    entries,
    row.active ? toServerClock(ctx.activeThreadEnvironmentId, now) : undefined,
  );
  const run = ctx.runs.find((r) => r.id === row.runId);
  const provider = run?.providerInstanceId ?? gt`Agent`;
  const ids = new Set(
    row.groupedEntries.map((e) => (e.structuredPayload ?? e.projectedItem?.item)?.providerTurnId),
  );
  let tokens: number | undefined, cached: number | undefined;
  for (const turn of turns) {
    const usage = turn.turnTokenUsage;
    if (!usage || !ids.has(turn.id)) continue;
    if (usage.inputTokens !== undefined && usage.outputTokens !== undefined)
      tokens = (tokens ?? 0) + usage.inputTokens + usage.outputTokens;
    if (usage.cachedInputTokens !== undefined) cached = (cached ?? 0) + usage.cachedInputTokens;
  }
  const errors = steps.filter((s) => s.failed).length;
  const stats = [
    [gt`Duration`, formatDuration(duration, m)],
    [gt`Tokens`, tokens?.toLocaleString()],
    [gt`Cached input`, cached?.toLocaleString()],
    [gt`Tool calls`, steps.filter((s) => s.kind === "tool").length],
    [gt`Errors`, errors],
  ] as const;
  const legend = {
    model: gt`Model call`,
    tool: gt`Tool call`,
    waiting: gt`Waiting`,
    handoff: gt`Handoff`,
    failed: gt`Failed`,
  };
  const visible = steps
    .map((s) => ({
      ...s,
      label: liveWorkEntryLabel(
        s.entry,
        ctx.workspaceRoot,
        row.active && s.entry.toolLifecycleStatus === "inProgress",
        m,
        ctx.windowsHost,
      ),
    }))
    .filter(
      (s) =>
        s.label.toLowerCase().includes(query.trim().toLowerCase()) ||
        s.entry.command?.toLowerCase().includes(query.trim().toLowerCase()),
    );
  const ticks = duration < 4 ? [0, 4] : [0, 1, 2, 3, 4];
  const grid = "grid grid-cols-[min(42%,16rem)_1fr] items-center gap-3 px-4";
  return (
    <DialogPopup
      data-step-trace=""
      className="flex max-h-[85dvh] w-[96vw] max-w-5xl flex-col overflow-hidden"
      onKeyDownCapture={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
          search.current?.focus();
          search.current?.select();
        }
      }}
    >
      <div className="flex items-center justify-between gap-3 border-b py-3 ps-4 pe-12">
        <DialogTitle>{gt`Trace`}</DialogTitle>
        <div className="w-56">
          <Input
            ref={search}
            type="search"
            size="sm"
            placeholder={gt`Search steps`}
            aria-label={gt`Search steps`}
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
          />
        </div>
      </div>
      <div className="grid grid-cols-3 gap-2 p-3 sm:grid-cols-5">
        {stats.map(([name, value]) => (
          <div key={name} className="rounded-lg border bg-muted/25 px-3 py-2">
            <div className="text-xs text-muted-foreground">{name}</div>
            <div
              className={cn(
                "font-semibold tabular-nums",
                name === gt`Errors` && errors > 0 && "text-destructive",
              )}
            >
              {value ?? "–"}
            </div>
          </div>
        ))}
      </div>
      <div
        className={cn(grid, "border-y bg-muted/30 py-2 text-xs font-medium text-muted-foreground")}
      >
        <span>{gt`Steps`}</span>
        <div className="flex justify-between tabular-nums">
          {ticks.map((i) => (
            <span key={i} className={i % 2 ? "hidden sm:block" : undefined}>
              {i === 0 ? "0" : formatDuration((duration * i) / 4, m)}
            </span>
          ))}
        </div>
      </div>
      <div className="min-h-0 overflow-auto pb-2 text-xs">
        <div className={cn(grid, "h-9 font-medium")}>
          <div className="flex items-center gap-2 truncate">
            <BotIcon className="size-4 shrink-0" />
            {provider}
          </div>
          <div className="relative h-4 rounded bg-muted-foreground/20">
            {steps.map((s) => (
              <span
                key={s.entry.id}
                className={cn("absolute inset-y-0 w-px", colors[s.failed ? "failed" : s.kind])}
                style={{ left: s.left + "%" }}
              />
            ))}
          </div>
        </div>
        {visible.map((s) => {
          const Icon = icons[s.kind];
          const time =
            s.duration === 0 ? "<" + formatDuration(1, m) : formatDuration(s.duration, m);
          return (
            <div
              key={s.entry.id}
              aria-label={s.label + " · " + time}
              className={cn(grid, "h-9 hover:bg-muted/50", s.failed && "text-destructive")}
            >
              <div
                className={cn(
                  "flex min-w-0 items-center gap-1.5 ps-3",
                  s.nested && "ms-5 border-s border-dotted border-muted-foreground ps-2",
                )}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="truncate">{s.label}</span>
                {slowest === s.entry.id ? (
                  <span className="rounded-full bg-warning/15 px-1.5 text-3xs font-medium">{gt`Slowest`}</span>
                ) : null}
              </div>
              <div className="relative h-full border-x border-border/50">
                {[25, 50, 75].map((left) => (
                  <span
                    key={left}
                    className="absolute inset-y-0 border-s border-border/50"
                    style={{ left: left + "%" }}
                  />
                ))}
                <div
                  className={cn(
                    "absolute top-2.5 h-4 min-w-0.5 rounded-sm",
                    colors[s.failed ? "failed" : s.kind],
                  )}
                  style={{ left: s.left + "%", width: s.width + "%" }}
                >
                  {s.nested ? (
                    <span className="absolute bottom-full h-5 border-s border-dotted border-muted-foreground" />
                  ) : null}
                </div>
                <span
                  className={cn(
                    "absolute top-2.5 rounded bg-popover/90 px-1 text-3xs tabular-nums",
                    s.left + s.width > 75 ? "start-0" : "end-0",
                  )}
                >
                  {time}
                </span>
              </div>
            </div>
          );
        })}
        {!visible.length ? (
          <div className="p-6 text-center text-muted-foreground">{gt`No matching steps`}</div>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 border-t px-4 py-3 text-xs text-muted-foreground">
        {Object.entries(colors).map(([key, color]) => (
          <span key={key} className="flex items-center gap-1.5">
            <span className={cn("size-2 rounded-sm", color)} />
            {legend[key as keyof typeof legend]}
          </span>
        ))}
      </div>
    </DialogPopup>
  );
}
