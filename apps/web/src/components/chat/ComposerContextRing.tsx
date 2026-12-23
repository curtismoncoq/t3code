import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ContextUsage,
  OrchestrationV2ContextUsageCategory,
  OrchestrationV2GetContextUsageInput,
} from "@t3tools/contracts/orchestrationV2";
import { useGT } from "gt-react";
import { useId } from "react";

import { useFormattingLocale } from "../../i18n/I18nProvider";
import { contextUsageReading, formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const RADIUS = 6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** Where the ring may ask the live session what fills its window. */
export type ContextUsageSource = {
  readonly environmentId: EnvironmentId;
  readonly input: OrchestrationV2GetContextUsageInput;
};

const CATEGORY_DOT: Record<OrchestrationV2ContextUsageCategory["id"], string> = {
  system_prompt: "bg-blue-500",
  tools: "bg-violet-400",
  memory_files: "bg-emerald-500",
  skills_and_agents: "bg-amber-500",
  tool_calls: "bg-orange-500",
  messages: "bg-sky-400",
  free_space: "bg-muted-foreground/30",
};

/** The thread's reported context usage as a thin ring beside the model picker. */
export function ComposerContextRing({
  usage,
  source,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly source: ContextUsageSource | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const { percent, tone } = contextUsageReading(usage);
  const used = formatContextWindowTokens(usage.usedTokens, locale);
  const arcColor =
    tone === "error" ? "text-error" : tone === "warning" ? "text-warning" : "text-foreground/55";
  const label =
    percent !== null
      ? gt`Context: ${{ used: percent }}% used`
      : gt`Context: ${{ usedTokens: used }} tokens used`;
  return (
    <Tooltip>
      <TooltipTrigger
        delay={100}
        render={
          <button
            type="button"
            aria-label={label}
            data-composer-context-ring={tone}
            className="relative inline-flex size-7 shrink-0 cursor-default items-center justify-center rounded-full outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:size-6 pointer-coarse:after:absolute pointer-coarse:after:size-11"
          />
        }
      >
        <svg viewBox="0 0 16 16" aria-hidden="true" className="size-4.5 -rotate-90">
          <circle
            cx="8"
            cy="8"
            r={RADIUS}
            fill="none"
            strokeWidth="1.75"
            className="stroke-muted-foreground/30"
          />
          {percent !== null && percent > 0 ? (
            <circle
              cx="8"
              cy="8"
              r={RADIUS}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeDasharray={CIRCUMFERENCE}
              // Keep a sliver visible so a nearly empty window still reads as tracked.
              strokeDashoffset={CIRCUMFERENCE * (1 - Math.max(percent, 4) / 100)}
              className={arcColor}
            />
          ) : null}
        </svg>
      </TooltipTrigger>
      {/* The popup mounts only while open, so the breakdown is read on demand. */}
      <TooltipPopup side="top" sideOffset={8} variant="card">
        <ContextUsageBreakdown usage={usage} source={source} />
      </TooltipPopup>
    </Tooltip>
  );
}

function ContextUsageBreakdown({
  usage,
  source,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly source: ContextUsageSource | null;
}) {
  const breakdown = useEnvironmentQuery(
    source === null ? null : orchestrationEnvironment.contextUsage(source),
  ).data?.usage;
  return <ContextUsageCard usage={usage} breakdown={breakdown ?? null} />;
}

/** The reported totals, with the provider's breakdown by category when it has one. */
export function ContextUsageCard({
  usage,
  breakdown,
}: {
  readonly usage: ContextWindowSnapshot;
  readonly breakdown: OrchestrationV2ContextUsage | null;
}) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const headingId = useId();
  const reading = contextUsageReading(usage);
  const detail = breakdown !== null && breakdown.maxTokens > 0 ? breakdown : null;
  const threshold = detail?.autoCompactThreshold ?? reading.threshold;
  const used = formatContextWindowTokens(usage.usedTokens, locale);
  return (
    <div className="w-64" data-composer-context-card={detail === null ? "totals" : "breakdown"}>
      <ThreadDetailsSection
        headingId={headingId}
        title={gt({ context: "context window panel heading" })`Context`}
        separated={false}
        actions={
          reading.percent !== null ? (
            <span className="text-2xs font-medium text-muted-foreground tabular-nums">
              {gt`${{ percent: reading.percent }}% full`}
            </span>
          ) : null
        }
      >
        <div className="flex flex-col gap-2 px-2.5 text-xs tabular-nums">
          {detail !== null ? (
            <>
              <CategoryBar usage={detail} />
              <span className="text-muted-foreground">
                {gt`Estimated: ${{ used: formatContextWindowTokens(detail.totalTokens, locale) }} of ${{ max: formatContextWindowTokens(detail.maxTokens, locale) }} tokens`}
              </span>
            </>
          ) : reading.maxTokens !== null && reading.percent !== null ? (
            <>
              <span className="relative h-[3px] rounded-full bg-muted-foreground/30 dark:bg-muted-foreground/20 forced-colors:outline">
                {reading.percent > 0 ? (
                  <span
                    className={cn(
                      "absolute inset-y-0 left-0 rounded-full forced-colors:bg-[Highlight]",
                      reading.tone === "error"
                        ? "bg-error"
                        : reading.tone === "warning"
                          ? "bg-warning"
                          : "bg-muted-foreground",
                    )}
                    style={{ width: `max(${reading.percent}%, 6px)` }}
                  />
                ) : null}
              </span>
              <span className="text-muted-foreground">
                {`${used} / ${formatContextWindowTokens(reading.maxTokens, locale)}`}
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">{gt`${{ usedTokens: used }} tokens used`}</span>
          )}
        </div>
        <dl className="mt-1.5 text-xs tabular-nums">
          {detail?.categories.map((category) => (
            <ContextRow
              key={category.id}
              dot={CATEGORY_DOT[category.id]}
              label={categoryLabel(category.id, gt)}
              value={formatContextWindowTokens(category.tokens, locale)}
            />
          ))}
          {detail === null && reading.remainingTokens !== null ? (
            <ContextRow
              label={gt`Remaining`}
              value={formatContextWindowTokens(reading.remainingTokens, locale)}
            />
          ) : null}
          {threshold !== null ? (
            <ContextRow
              // Lines up with the category labels above it.
              {...(detail === null ? {} : { dot: "invisible" })}
              label={gt`Auto-compacts at`}
              value={formatContextWindowTokens(threshold, locale)}
            />
          ) : null}
        </dl>
      </ThreadDetailsSection>
    </div>
  );
}

function CategoryBar({ usage }: { readonly usage: OrchestrationV2ContextUsage }) {
  const filled = usage.categories.filter((category) => category.id !== "free_space");
  const free = Math.max(
    0,
    usage.maxTokens - filled.reduce((sum, category) => sum + category.tokens, 0),
  );
  return (
    <span aria-hidden className="flex h-1.5 gap-0.5 forced-colors:outline">
      {filled.map((category) => (
        <span
          key={category.id}
          className={cn("min-w-0.5 rounded-full", CATEGORY_DOT[category.id])}
          style={{ flexGrow: category.tokens, flexBasis: 0 }}
        />
      ))}
      {free > 0 ? (
        <span
          className={cn("min-w-0.5 rounded-full", CATEGORY_DOT.free_space)}
          style={{ flexGrow: free, flexBasis: 0 }}
        />
      ) : null}
    </span>
  );
}

function ContextRow({
  dot,
  label,
  value,
}: {
  readonly dot?: string;
  readonly label: string;
  readonly value: string;
}) {
  return (
    <div className="flex h-6 items-center gap-2 px-2.5">
      {dot === undefined ? null : (
        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
      )}
      <dt className="min-w-0 flex-1 truncate text-muted-foreground">{label}</dt>
      <dd className="text-end font-medium whitespace-nowrap text-foreground/80">{value}</dd>
    </div>
  );
}

function categoryLabel(
  id: OrchestrationV2ContextUsageCategory["id"],
  gt: ReturnType<typeof useGT>,
): string {
  switch (id) {
    case "system_prompt":
      return gt`System prompt`;
    case "tools":
      return gt({ context: "context window category" })`Tools`;
    case "memory_files":
      return gt`Memory files`;
    case "skills_and_agents":
      return gt`Skills and subagents`;
    case "tool_calls":
      return gt`Tool calls and results`;
    case "messages":
      return gt({ context: "context window category" })`Messages`;
    case "free_space":
      return gt`Free space`;
  }
}
