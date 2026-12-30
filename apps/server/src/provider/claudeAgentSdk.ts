// FILE: claudeAgentSdk.ts
// Purpose: Shared Claude Agent SDK loader, process launcher and account probes.
// Layer: Provider shared helper
// Exports: ClaudeAgentSdkModule, loadClaudeAgentSdk, spawnOwnedClaudeCodeProcess, probeClaudeSdk

import type {
  Options,
  Query,
  SDKUserMessage,
  SpawnedProcess,
  SpawnOptions,
} from "@anthropic-ai/claude-agent-sdk";
import { spawnProcess } from "@synara/shared/processRuntime";
import { Effect } from "effect";

import { lazyModule } from "../lazyModule.ts";
import type { ProcessExitHandle } from "./supervisedProcessTeardown.ts";

export type ClaudeAgentSdkModule = typeof import("@anthropic-ai/claude-agent-sdk");

/**
 * Loads `@anthropic-ai/claude-agent-sdk` on first use. Importing it eagerly
 * costs ~26ms on every server boot, including boots that never touch a Claude
 * session, so every consumer (adapter, health probe, thread import) shares this
 * one loader instead of a top-level import.
 *
 * Types must keep using `import type` — they are erased and cost nothing.
 */
export const loadClaudeAgentSdk: () => Promise<ClaudeAgentSdkModule> = lazyModule(
  () => import("@anthropic-ai/claude-agent-sdk"),
);

export function spawnOwnedClaudeCodeProcess(
  options: SpawnOptions,
  stderr: "inherit" | "ignore" = "inherit",
): SpawnedProcess & ProcessExitHandle {
  return spawnProcess(options.command, options.args, {
    requireExecutable: true,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    env: options.env,
    signal: options.signal,
    stdio: ["pipe", "pipe", stderr],
  }) as unknown as SpawnedProcess & ProcessExitHandle;
}

/** Bounded account queries without a conversation, user prompt or persisted session. */
export function probeClaudeSdk<T>(
  options: Options,
  read: (query: Query) => Promise<T>,
): Effect.Effect<T | undefined> {
  return Effect.suspend(() => {
    const abort = new AbortController();
    let probe: Query | undefined = undefined;
    return Effect.tryPromise(async () => {
      const { query } = await loadClaudeAgentSdk();
      abort.signal.throwIfAborted();
      probe = query({
        // The SDK requires a prompt stream. Keep it open without sending a message.
        // oxlint-disable-next-line require-yield
        prompt: (async function* (): AsyncGenerator<SDKUserMessage> {
          if (abort.signal.aborted) return;
          await new Promise<void>((resolve) =>
            abort.signal.addEventListener("abort", () => resolve(), { once: true }),
          );
        })(),
        options: {
          ...options,
          persistSession: false,
          abortController: abort,
          allowedTools: [],
          spawnClaudeCodeProcess: (input) => spawnOwnedClaudeCodeProcess(input, "ignore"),
        },
      });
      return read(probe);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          abort.abort();
          probe?.close();
        }),
      ),
      Effect.timeout(8_000),
      Effect.orElseSucceed(() => undefined),
    );
  });
}
