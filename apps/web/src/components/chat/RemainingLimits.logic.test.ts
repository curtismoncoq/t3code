import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { describe, expect, it } from "vite-plus/test";

import { remainingLimits } from "./RemainingLimits.logic";

const now = Date.parse("2026-12-15T12:00:00.000Z");

const session = (usedPercent: number, extra: Partial<ServerProviderUsageWindow> = {}) =>
  ({
    id: "five_hour",
    kind: "session",
    label: "Session",
    usedPercent,
    windowDurationMins: 300,
    resetsAt: "2026-12-15T14:00:00.000Z",
    ...extra,
  }) satisfies ServerProviderUsageWindow;

const weekly = (usedPercent: number, extra: Partial<ServerProviderUsageWindow> = {}) =>
  ({
    id: "seven_day",
    kind: "weekly",
    label: "Weekly",
    usedPercent,
    windowDurationMins: 7 * 24 * 60,
    resetsAt: "2026-12-18T12:00:00.000Z",
    ...extra,
  }) satisfies ServerProviderUsageWindow;

function provider(
  driver: string,
  windows: readonly ServerProviderUsageWindow[] | null,
  overrides: Partial<ServerProvider> = {},
): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-12-15T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...(windows === null
      ? {}
      : { usageLimits: { checkedAt: "2026-12-15T11:59:00.000Z", windows: [...windows] } }),
    ...overrides,
  };
}

const sessionReading = (providers: readonly ServerProvider[]) =>
  remainingLimits(providers, now).map((entry) => [
    String(entry.instanceId),
    entry.session.remaining,
    entry.session.tone,
  ]);

describe("remaining limits", () => {
  it("reads five-hour remaining and colors it below 20% and below 10%", () => {
    expect(
      sessionReading([
        provider("codex", [session(44)]),
        provider("claudeAgent", [session(80)], { instanceId: ProviderInstanceId.make("c20") }),
        provider("claudeAgent", [session(81)], { instanceId: ProviderInstanceId.make("c19") }),
        provider("claudeAgent", [session(90)], { instanceId: ProviderInstanceId.make("c10") }),
        provider("claudeAgent", [session(91)], { instanceId: ProviderInstanceId.make("c9") }),
      ]),
    ).toEqual([
      ["codex", 56, "neutral"],
      ["c20", 20, "neutral"],
      ["c19", 19, "warning"],
      ["c10", 10, "warning"],
      ["c9", 9, "error"],
    ]);
  });

  it("leaves out providers that are not connected or report no five-hour window", () => {
    const id = (name: string) => ({ instanceId: ProviderInstanceId.make(name) });
    expect(
      sessionReading([
        provider("codex", [session(10)], {
          ...id("signed-out"),
          auth: { status: "unauthenticated" },
        }),
        provider("codex", [session(10)], { ...id("disabled"), enabled: false }),
        provider("codex", [session(10)], { ...id("missing"), installed: false }),
        provider("codex", [session(10)], { ...id("offline"), availability: "unavailable" }),
        provider("cursor", null),
        provider("muse", [weekly(10)]),
        provider("opencode", [session(10, { windowDurationMins: 60 })]),
        provider("pi", [], {
          usageLimits: {
            checkedAt: "2026-12-15T11:59:00.000Z",
            windows: [],
            unavailable: { reason: "unsupported" },
          },
        }),
        provider("claudeAgent", [weekly(10), session(25)]),
      ]),
    ).toEqual([["claudeAgent", 75, "neutral"]]);
  });

  it("adds weekly remaining only once it is at or below 10%", () => {
    const weeklyReading = (windows: readonly ServerProviderUsageWindow[]) =>
      remainingLimits([provider("claudeAgent", windows)], now).map((entry) =>
        entry.weekly ? [entry.weekly.remaining, entry.weekly.tone] : null,
      );
    expect(weeklyReading([session(10), weekly(89)])).toEqual([null]);
    expect(weeklyReading([session(10), weekly(90)])).toEqual([[10, "warning"]]);
    expect(weeklyReading([session(10), weekly(91)])).toEqual([[9, "error"]]);
    // A model-scoped weekly allowance limits one model, not the provider.
    expect(
      weeklyReading([
        session(10),
        weekly(50),
        weekly(98, { id: "seven_day_fable", label: "Fable" }),
      ]),
    ).toEqual([null]);
  });

  it("reads only Antigravity's Gemini quota and keeps Claude and GPT providers of their own", () => {
    const antigravity = provider("antigravity", [
      session(97, { id: "3p-5h", label: "Claude and GPT session" }),
      weekly(96, { id: "3p-weekly", label: "Claude and GPT weekly" }),
      session(19, { id: "gemini-5h" }),
      weekly(40, { id: "gemini-weekly" }),
    ]);
    const entries = remainingLimits(
      [provider("codex", [session(44)]), antigravity, provider("claudeAgent", [session(11)])],
      now,
    );
    expect(
      entries.map((entry) => [String(entry.driver), entry.session.remaining, entry.weekly]),
    ).toEqual([
      ["codex", 56, undefined],
      ["antigravity", 81, undefined],
      ["claudeAgent", 89, undefined],
    ]);
  });

  it("lists every limit a provider reports for its details, Gemini only for Antigravity", () => {
    const limitIds = (entry: ReturnType<typeof remainingLimits>[number]) =>
      entry.limits.map((limit) => [limit.window.id, limit.remaining]);
    const [claude, antigravity] = remainingLimits(
      [
        provider("claudeAgent", [
          session(30),
          weekly(50),
          weekly(70, { id: "seven_day_fable", label: "Fable" }),
        ]),
        provider("antigravity", [
          session(10, { id: "gemini-5h" }),
          weekly(20, { id: "gemini-weekly" }),
          session(30, { id: "3p-5h", label: "Claude and GPT session" }),
        ]),
      ],
      now,
    );
    expect(claude && limitIds(claude)).toEqual([
      ["five_hour", 70],
      ["seven_day", 50],
      ["seven_day_fable", 30],
    ]);
    expect(antigravity && limitIds(antigravity)).toEqual([
      ["gemini-5h", 90],
      ["gemini-weekly", 80],
    ]);
  });

  it("reads a window whose reset time has passed as refilled", () => {
    const passed = { resetsAt: "2026-12-15T11:30:00.000Z" };
    const [entry] = remainingLimits(
      [provider("claudeAgent", [session(95, passed), weekly(95, passed)])],
      now,
    );
    expect([entry?.session.remaining, entry?.session.tone, entry?.weekly]).toEqual([
      100,
      "neutral",
      undefined,
    ]);
    // Without a reset time the reported reading stands.
    const [unknownReset] = remainingLimits(
      [provider("codex", [session(95, { resetsAt: undefined })])],
      now,
    );
    expect(unknownReset?.session.remaining).toBe(5);
  });
});
