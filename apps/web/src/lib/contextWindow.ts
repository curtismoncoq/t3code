import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";

const formats = new Map<string, Intl.NumberFormat>();

function formatNumber(value: number, locale: string | undefined): string {
  const key = locale ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1, useGrouping: false });
    formats.set(key, format);
  }
  return format.format(value);
}

// Callers pass `useFormattingLocale()` so the React Compiler re-formats on a language switch.
export function formatContextWindowTokens(
  value: number | null,
  locale: string | undefined,
): string {
  if (value === null || !Number.isFinite(value)) {
    return formatNumber(0, locale);
  }
  if (value < 1_000) {
    return formatNumber(Math.round(value), locale);
  }
  if (value < 10_000) {
    return `${formatNumber(Math.round(value / 100) / 10, locale)}k`;
  }
  if (value < 999_500) {
    return `${formatNumber(Math.round(value / 1_000), locale)}k`;
  }
  return `${formatNumber(Math.round(value / 100_000) / 10, locale)}m`;
}

export type ContextUsageTone = "neutral" | "warning" | "error";

/** What the composer ring shows, from reported values only: unknown capacity yields no percent. */
export function contextUsageReading(
  usage: Pick<
    ContextWindowSnapshot,
    "maxTokens" | "remainingTokens" | "usedPercentage" | "autoCompactThreshold"
  >,
) {
  const maxTokens = usage.maxTokens != null && usage.maxTokens > 0 ? usage.maxTokens : null;
  const exact =
    maxTokens !== null && usage.usedPercentage !== null
      ? Math.max(0, Math.min(100, usage.usedPercentage))
      : null;
  const tone: ContextUsageTone =
    exact === null ? "neutral" : exact >= 75 ? "error" : exact >= 50 ? "warning" : "neutral";
  return {
    // Floored so the label never reads 50% or 75% before the colour changes.
    percent: exact === null ? null : Math.floor(exact),
    tone,
    maxTokens,
    remainingTokens: maxTokens === null ? null : usage.remainingTokens,
    threshold:
      usage.autoCompactThreshold != null && usage.autoCompactThreshold > 0
        ? usage.autoCompactThreshold
        : null,
  };
}
