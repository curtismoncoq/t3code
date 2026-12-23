import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ServerProvider } from "@t3tools/contracts/server";
import { paceRemainingPercent } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { useGT, useMessages } from "gt-react";
import { type ReactNode, useEffect, useId, useState } from "react";

import { cn } from "../../lib/utils";
import { GeminiIcon } from "../Icons";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { barColor, usePaceMark } from "../usage/UsageLimits";
import {
  type ProviderRemaining,
  type RemainingReading,
  type RemainingTone,
  remainingLimits,
} from "./RemainingLimits.logic";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const TONE_TEXT: Record<RemainingTone, string> = {
  neutral: "",
  warning: "text-warning",
  error: "text-error",
};

// A brand name, like PROVIDER_DISPLAY_NAMES: Antigravity's row speaks only for its Gemini quota.
const GEMINI = "Gemini";

function providerName(entry: ProviderRemaining): string {
  if (entry.driver === "antigravity") return GEMINI;
  return entry.displayName ?? PROVIDER_DISPLAY_NAMES[entry.driver] ?? String(entry.driver);
}

function ProviderMark({ entry }: { readonly entry: ProviderRemaining }) {
  return entry.driver === "antigravity" ? (
    <GeminiIcon aria-hidden className="size-3 shrink-0" />
  ) : (
    <ProviderInstanceIcon
      driverKind={entry.driver}
      displayName={providerName(entry)}
      iconClassName="size-3"
    />
  );
}

function Percent({ reading }: { readonly reading: RemainingReading }) {
  return (
    <span data-remaining-tone={reading.tone} className={TONE_TEXT[reading.tone]}>
      {`${reading.remaining}%`}
    </span>
  );
}

/** Five-hour remaining for each connected provider, in the status bar. */
export function RemainingLimits({ providers }: { readonly providers: readonly ServerProvider[] }) {
  const gt = useGT();
  const [now, setNow] = useState(Date.now);
  const entries = remainingLimits(providers, now);
  const nextReset = Math.min(
    ...entries.flatMap((entry) =>
      entry.limits.flatMap(({ window }) => {
        const at = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
        return at > now ? [at] : [];
      }),
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-reads the clock once when the next shown window resets, instead of repainting on an interval
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return;
    // Browsers fire at once for delays past 2^31-1 ms, so long waits step through.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(nextReset - now, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [nextReset, now]);

  if (entries.length === 0) return null;
  return (
    // Opening the details re-reads the clock so their countdowns start from now.
    <Tooltip onOpenChange={(open) => open && setNow(Date.now())}>
      <TooltipTrigger
        delay={100}
        render={
          <button
            type="button"
            data-remaining-limits
            className="flex h-5 min-w-0 cursor-default items-center gap-x-3 overflow-hidden rounded-md px-1.5 text-start text-2xs text-muted-foreground tabular-nums outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
        }
      >
        <span className="font-medium">{gt`Remaining`}</span>
        {entries.map((entry) => (
          <span key={entry.instanceId} className="inline-flex items-center gap-1 whitespace-nowrap">
            <ProviderMark entry={entry} />
            <span className="sr-only">{providerName(entry)}</span>
            <Percent reading={entry.session} />
            {entry.weekly ? (
              <>
                <span aria-hidden>·</span>
                <span>{entry.weekly.window.label}</span>
                <Percent reading={entry.weekly} />
              </>
            ) : null}
          </span>
        ))}
      </TooltipTrigger>
      <TooltipPopup side="top" align="start" sideOffset={8} variant="card">
        <RemainingLimitsCard entries={entries} now={now} />
      </TooltipPopup>
    </Tooltip>
  );
}

function RemainingLimitsCard({
  entries,
  now,
}: {
  readonly entries: readonly ProviderRemaining[];
  readonly now: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const headingId = useId();
  return (
    <div className="w-83">
      <ThreadDetailsSection headingId={headingId} title={gt`Remaining`} separated={false}>
        <div className="flex flex-col gap-1.5 text-xs tabular-nums">
          {entries.map((entry) => (
            <ProviderLimits key={entry.instanceId} entry={entry}>
              {entry.limits.map((limit) => {
                // A window that has already reset was read as refilled, with no reset ahead.
                const passed = Date.parse(limit.window.resetsAt ?? "") <= now;
                const reset = passed ? null : formatResetsIn(limit.window, now, messages);
                return (
                  <div
                    key={limit.window.id}
                    className="grid grid-cols-[4rem_minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 px-2.5 py-1.5"
                  >
                    <dt className="col-start-2 truncate text-muted-foreground">
                      {limit.window.label}
                    </dt>
                    {reset ? (
                      <dd className="whitespace-nowrap text-muted-foreground">{reset}</dd>
                    ) : null}
                    <dd
                      className={cn(
                        "col-start-1 row-span-2 row-start-1 self-center text-2xl leading-none font-medium tracking-tight text-foreground/80",
                        TONE_TEXT[limit.tone],
                      )}
                    >
                      {`${limit.remaining}%`}
                    </dd>
                    <dd className="col-span-2 col-start-2 row-start-2">
                      <RemainingBar
                        color={barColor(entry.driver)}
                        remaining={limit.remaining}
                        timeLeft={passed ? null : paceRemainingPercent(limit.window, now)}
                      />
                    </dd>
                  </div>
                );
              })}
            </ProviderLimits>
          ))}
        </div>
      </ThreadDetailsSection>
    </div>
  );
}

/** A small version of the Usage page's bar: its line marks where even spending would be. */
function RemainingBar({
  color,
  remaining,
  timeLeft,
}: {
  readonly color: string;
  readonly remaining: number;
  readonly timeLeft: number | null;
}) {
  const gt = useGT();
  const [barRef, paceMark] = usePaceMark(timeLeft);
  return (
    <div
      ref={barRef}
      className="relative h-2.5"
      {...(timeLeft === null
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": gt`${{ timeLeft }}% of the window left` })}
    >
      <div className="absolute inset-0" style={paceMark?.gap}>
        <div className="absolute inset-x-0 inset-y-0.5 rounded-full bg-muted" />
        <div
          className="absolute inset-y-0.5 left-0 rounded-full opacity-60"
          style={{ width: `${remaining}%`, backgroundColor: color }}
        />
      </div>
      {paceMark ? (
        <span
          className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-foreground"
          style={paceMark.tick}
        />
      ) : null}
    </div>
  );
}

function ProviderLimits({
  entry,
  children,
}: {
  readonly entry: ProviderRemaining;
  readonly children: ReactNode;
}) {
  const nameId = useId();
  return (
    <div role="group" aria-labelledby={nameId}>
      <div className="flex h-6 items-center gap-1.5 px-2.5 font-medium text-foreground/80">
        <ProviderMark entry={entry} />
        <span id={nameId} className="truncate">
          {providerName(entry)}
        </span>
      </div>
      <dl>{children}</dl>
    </div>
  );
}
