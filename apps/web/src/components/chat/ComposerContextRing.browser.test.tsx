import { deriveLatestContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { OrchestrationV2ProviderTurnTokenUsage } from "@t3tools/contracts/orchestrationV2";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { ComposerContextRing, ContextUsageCard } from "./ComposerContextRing";

const decodeTokenUsage = Schema.decodeSync(OrchestrationV2ProviderTurnTokenUsage);

const usage = (input: { usedTokens: number; maxTokens?: number; autoCompactThreshold?: number }) =>
  deriveLatestContextWindowSnapshot(
    [],
    decodeTokenUsage({
      ...input,
      updatedAt: "2026-12-15T00:00:00.000Z",
    }),
  )!;

it("keeps the percentage off the ring and shows reported details on keyboard focus", async () => {
  await using screen = await render(
    <div className="p-20">
      <ComposerContextRing
        usage={usage({ usedTokens: 150_000, maxTokens: 200_000, autoCompactThreshold: 160_000 })}
        source={null}
      />
    </div>,
  );
  const ring = screen.getByRole("button", { name: "Context: 75% used" });
  await expect.element(ring).toHaveAttribute("data-composer-context-ring", "error");
  await expect.element(ring).toHaveTextContent("");

  await userEvent.tab();
  await expect.element(page.getByText("75% full", { exact: true })).toBeVisible();
  await expect.element(page.getByText("150k / 200k")).toBeVisible();
  await expect.element(page.getByText("50k", { exact: true })).toBeVisible();
  await expect.element(page.getByText("160k", { exact: true })).toBeVisible();
});

it("follows the thread it is given and omits details the provider did not report", async () => {
  await using screen = await render(
    <div className="p-20">
      <ComposerContextRing
        usage={usage({ usedTokens: 100_000, maxTokens: 200_000 })}
        source={null}
      />
    </div>,
  );
  await expect
    .element(screen.getByRole("button", { name: "Context: 50% used" }))
    .toHaveAttribute("data-composer-context-ring", "warning");

  await screen.rerender(
    <div className="p-20">
      <ComposerContextRing usage={usage({ usedTokens: 42_000 })} source={null} />
    </div>,
  );
  const ring = screen.getByRole("button", { name: "Context: 42k tokens used" });
  await expect.element(ring).toHaveAttribute("data-composer-context-ring", "neutral");
  await userEvent.hover(ring);
  await expect.element(page.getByText("42k tokens used")).toBeVisible();
  await expect.element(page.getByText(/Remaining|Auto-compacts|%/)).not.toBeInTheDocument();
});

it("lists each category of the provider's breakdown once, with its compaction point", async () => {
  await using screen = await render(
    <ContextUsageCard
      usage={usage({ usedTokens: 58_600, maxTokens: 200_000 })}
      breakdown={{
        totalTokens: 58_600,
        maxTokens: 200_000,
        autoCompactThreshold: 167_000,
        categories: [
          { id: "system_prompt", tokens: 3_100 },
          { id: "tools", tokens: 14_000 },
          { id: "skills_and_agents", tokens: 3_000 },
          { id: "tool_calls", tokens: 27_000 },
          { id: "messages", tokens: 11_500 },
          { id: "free_space", tokens: 108_400 },
        ],
      }}
    />,
  );
  const card = screen.getByRole("region", { name: "Context" });
  await expect.element(card.getByText("29% full")).toBeVisible();
  await expect.element(card.getByText("Estimated: 59k of 200k tokens")).toBeVisible();
  for (const [label, value] of [
    ["System prompt", "3.1k"],
    ["Tools", "14k"],
    ["Skills and subagents", "3k"],
    ["Tool calls and results", "27k"],
    ["Messages", "12k"],
    ["Free space", "108k"],
    ["Auto-compacts at", "167k"],
  ] as const) {
    await expect.element(card.getByRole("term").filter({ hasText: label })).toBeVisible();
    await expect.element(card.getByRole("definition").filter({ hasText: value })).toBeVisible();
  }
  await expect.element(card.getByText("Remaining")).not.toBeInTheDocument();
});
