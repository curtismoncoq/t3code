import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { remainingPercent } from "@t3tools/shared/usageLimits";

export type RemainingTone = "neutral" | "warning" | "error";

export interface RemainingReading {
  readonly window: ServerProviderUsageWindow;
  readonly remaining: number;
  readonly tone: RemainingTone;
}

export interface ProviderRemaining {
  readonly instanceId: ServerProvider["instanceId"];
  readonly driver: ServerProvider["driver"];
  readonly displayName: string | undefined;
  readonly session: RemainingReading;
  /** Present only once the provider-wide weekly allowance is nearly spent. */
  readonly weekly?: RemainingReading;
  /** Every limit the provider reports, for its details. */
  readonly limits: readonly RemainingReading[];
}

function reading(window: ServerProviderUsageWindow, now: number): RemainingReading {
  // The probe that reported this window ran before it reset, so its quota is back.
  const resetsAt = window.resetsAt === undefined ? Number.NaN : Date.parse(window.resetsAt);
  const remaining = resetsAt <= now ? 100 : remainingPercent(window);
  return {
    window,
    remaining,
    tone: remaining < 10 ? "error" : remaining < 20 ? "warning" : "neutral",
  };
}

const isFiveHour = (window: ServerProviderUsageWindow) =>
  window.kind === "session" && (window.windowDurationMins ?? 300) === 300;

// Claude reports model-scoped weekly allowances as `seven_day_<model>`.
const isProviderWeekly = (window: ServerProviderUsageWindow) =>
  window.kind === "weekly" &&
  window.modelIds === undefined &&
  window.providerIds === undefined &&
  !window.id.startsWith("seven_day_");

// Antigravity meters Gemini apart from its Claude and GPT ("3p-") models; only Gemini is its own.
const isAntigravityGemini = (window: ServerProviderUsageWindow) => {
  const label = window.label.trim().toLowerCase();
  return (
    window.id.toLowerCase().startsWith("gemini") ||
    label.startsWith("gemini") ||
    label === "session" ||
    label === "weekly"
  );
};

/** The quota windows this row speaks for. */
function providerWindows(provider: ServerProvider): readonly ServerProviderUsageWindow[] {
  const windows = provider.usageLimits?.windows ?? [];
  return provider.driver === "antigravity" ? windows.filter(isAntigravityGemini) : windows;
}

/** Five-hour remaining for each connected provider that reports it. */
export function remainingLimits(
  providers: readonly ServerProvider[],
  now: number,
): readonly ProviderRemaining[] {
  return providers.flatMap((provider) => {
    if (
      !provider.enabled ||
      !provider.installed ||
      !isProviderAvailable(provider) ||
      provider.auth.status === "unauthenticated"
    )
      return [];
    const windows = providerWindows(provider);
    const session = windows.find(isFiveHour);
    if (!session) return [];
    const weeklyWindow = windows.find(isProviderWeekly);
    const weekly = weeklyWindow ? reading(weeklyWindow, now) : null;
    return [
      {
        instanceId: provider.instanceId,
        driver: provider.driver,
        displayName: provider.displayName,
        session: reading(session, now),
        ...(weekly !== null && weekly.remaining <= 10 ? { weekly } : {}),
        limits: windows.map((window) => reading(window, now)),
      },
    ];
  });
}
