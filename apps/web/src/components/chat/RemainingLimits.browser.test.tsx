import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { RemainingLimits } from "./RemainingLimits";

const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(NOW + hours * HOUR).toISOString();

// Without fake timers this mocks Date only, so the tooltip's own timers keep running.
function fixedClock(): Disposable {
  vi.setSystemTime(NOW);
  return { [Symbol.dispose]: () => void vi.useRealTimers() };
}

const limit = (
  id: string,
  kind: "session" | "weekly",
  usedPercent: number,
  extra: Partial<ServerProviderUsageWindow> = {},
): ServerProviderUsageWindow => ({
  id,
  kind,
  label: kind === "session" ? "Session" : "Weekly",
  usedPercent,
  windowDurationMins: kind === "session" ? 300 : 7 * 24 * 60,
  resetsAt: inHours(kind === "session" ? 2 : 50),
  ...extra,
});

function provider(driver: string, windows: readonly ServerProviderUsageWindow[]): ServerProvider {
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
    usageLimits: { checkedAt: "2026-12-15T11:59:00.000Z", windows: [...windows] },
  };
}

const providers = [
  provider("codex", [limit("primary", "session", 44), limit("secondary", "weekly", 92)]),
  provider("antigravity", [
    limit("gemini-5h", "session", 19),
    limit("3p-5h", "session", 95, { label: "Claude and GPT session" }),
  ]),
  provider("claudeAgent", [limit("five_hour", "session", 91), limit("seven_day", "weekly", 30)]),
];

it("shows five-hour remaining per provider, with weekly only when it runs low", async () => {
  using _clock = fixedClock();
  await using screen = await render(
    <div className="w-96 p-20">
      <RemainingLimits providers={providers} />
    </div>,
  );
  const row = screen.getByRole("button", { name: /^Remaining/ });
  await expect
    .element(row)
    .toHaveAccessibleName("Remaining Codex 56% Weekly 8% Gemini 81% Claude 9%");
  await expect.element(row.getByText("8%")).toHaveAttribute("data-remaining-tone", "error");
  await expect.element(row.getByText("81%")).toHaveAttribute("data-remaining-tone", "neutral");
  await expect.element(row.getByText("9%")).toHaveAttribute("data-remaining-tone", "error");
});

it("shows each available limit and its reset on keyboard focus, Gemini only for Antigravity", async () => {
  using _clock = fixedClock();
  await using screen = await render(
    <div className="w-96 p-20">
      <RemainingLimits providers={providers} />
    </div>,
  );
  await expect.element(screen.getByRole("button", { name: /^Remaining/ })).toBeVisible();
  await userEvent.tab();
  const card = page.getByRole("region", { name: "Remaining" });
  await expect.element(card).toBeVisible();
  const gemini = card.getByRole("group", { name: "Gemini" });
  await expect.element(gemini.getByText("81%")).toBeVisible();
  await expect.element(gemini.getByText("resets in 2h 0m")).toBeVisible();
  await expect.element(gemini.getByRole("img", { name: "40% of the window left" })).toBeVisible();
  await expect.element(card.getByText(/Claude and GPT/)).not.toBeInTheDocument();
  const claude = card.getByRole("group", { name: "Claude" });
  await expect.element(claude.getByText("70%")).toBeVisible();
  await expect.element(claude.getByText("resets in 2d 2h")).toBeVisible();
});

it("renders nothing when no connected provider reports a five-hour window", async () => {
  await using screen = await render(
    <div data-testid="host">
      <RemainingLimits providers={[provider("cursor", [])]} />
    </div>,
  );
  await expect.element(screen.getByTestId("host")).toBeEmptyDOMElement();
});
