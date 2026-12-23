import {
  OrchestrationV2GetContextUsageError,
  type OrchestrationV2GetContextUsageInput,
  type OrchestrationV2GetContextUsageResult,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

/** Asks a thread's live provider session what fills its context window. */
export class ContextUsageQuery extends Context.Service<
  ContextUsageQuery,
  {
    readonly getContextUsage: (
      input: OrchestrationV2GetContextUsageInput,
    ) => Effect.Effect<OrchestrationV2GetContextUsageResult, OrchestrationV2GetContextUsageError>;
  }
>()("t3/orchestration-v2/ContextUsageQuery") {}

const UNKNOWN: OrchestrationV2GetContextUsageResult = { usage: null };

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const getContextUsage = Effect.fn("ContextUsageQuery.getContextUsage")(
    function* (input: OrchestrationV2GetContextUsageInput) {
      const { thread, providerThreads } = yield* threads.getThreadRecords(
        input.threadId,
        ["providerThreads"],
        { providerThreadIds: [input.providerThreadId] },
      );
      // A provider switch leaves the old provider thread behind; its session no longer answers for the thread.
      if (thread.activeProviderThreadId !== input.providerThreadId) return UNKNOWN;
      const providerThread = providerThreads.find(
        (candidate) => candidate.id === input.providerThreadId,
      );
      if (providerThread?.providerSessionId == null) return UNKNOWN;
      const session = yield* providerSessions.get(providerThread.providerSessionId);
      if (Option.isNone(session) || session.value.contextUsage === undefined) return UNKNOWN;
      return { usage: yield* session.value.contextUsage({ providerThread }) };
    },
    (effect, input) =>
      effect.pipe(
        Effect.mapError(
          (cause) => new OrchestrationV2GetContextUsageError({ threadId: input.threadId, cause }),
        ),
      ),
  );

  return ContextUsageQuery.of({ getContextUsage });
});

export const layer = Layer.effect(ContextUsageQuery, make);
