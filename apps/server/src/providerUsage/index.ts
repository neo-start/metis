// FILE: providerUsage/index.ts
// Purpose: Orchestrate the live provider-usage fetchers — defensive batch fetch (one failure never
// blocks the others), per-provider snapshot caching with single-flight coalescing, and enrichment
// of Codex/Claude live snapshots with the locally-derived token-total usage lines. Exposes both a
// plain async API (for tests) and an Effect that reads ServerConfig (for the WS RPC handler).

import type {
  ProviderKind,
  ServerConsumeCodexResetCreditInput,
  ServerConsumeCodexResetCreditResult,
  ServerListProviderUsageInput,
  ServerListProviderUsageResult,
  ServerProviderUsageSnapshot,
} from "@synara/contracts";
import {
  isClaudeSdkProviderKind,
  isCodexProviderKind,
  type CodexProviderKind,
} from "@synara/contracts";
import { Effect } from "effect";

import { PROVIDER_USAGE_PROVIDERS } from "@synara/shared/providerUsage";

import { expandCodexHomePath } from "../codexHomePaths";
import { ServerConfig } from "../config";
import { ProviderHealth } from "../provider/Services/ProviderHealth";
import { consumeCodexResetCredit } from "./codexResetCredits";
import { buildProviderChildEnvironment, type ProviderChildKind } from "../providerChildEnvironment";
import { ServerSettingsService } from "../serverSettings";
import { loadLocalProviderUsageLines } from "../providerUsageSnapshot";
import { errorSnapshot } from "./parse";
import { PROVIDER_USAGE_FETCHERS } from "./registry";
import type { ProviderUsageContext } from "./types";

// Providers whose live snapshot is enriched with on-disk token-total lines (24h/7d/30d).
const LOCAL_ARCHIVE_PROVIDERS: ReadonlySet<ProviderKind> = new Set([
  "codex",
  "codexSecondary",
  "codexTertiary",
  "codexQuaternary",
  "codexQuinary",
  "claudeAgent",
]);

const providerChildKind = (provider: ProviderKind): ProviderChildKind =>
  isClaudeSdkProviderKind(provider)
    ? "claude"
    : provider === "codexSecondary" ||
        provider === "codexTertiary" ||
        provider === "codexQuaternary" ||
        provider === "codexQuinary"
      ? "codex"
      : provider;

function buildContext(): ProviderUsageContext {
  return {
    homeDir: "",
    env: process.env,
    platform: process.platform,
    nowMs: Date.now(),
  };
}

async function fetchProviderUsage(
  provider: ProviderKind,
  providerContext: ProviderUsageContext,
): Promise<ServerProviderUsageSnapshot | null> {
  const fetcher = PROVIDER_USAGE_FETCHERS[provider];
  if (!fetcher) {
    return null;
  }

  return fetcher
    .fetch(providerContext)
    .catch(() =>
      errorSnapshot(
        provider,
        providerContext.nowMs,
        "live-usage",
        "Usage fetch failed unexpectedly.",
      ),
    );
}

type ProviderUsageBatchContext = ProviderUsageContext & {
  /** Per-account CODEX_HOME/binary settings, applied to the matching Codex provider kind. */
  readonly codexAccounts?: Partial<
    Record<CodexProviderKind, { readonly homePath?: string; readonly binaryPath?: string }>
  >;
};

function buildProviderContext(
  provider: ProviderKind,
  ctx: ProviderUsageBatchContext,
): ProviderUsageContext {
  const { codexAccounts, ...base } = ctx;
  const account = isCodexProviderKind(provider) ? codexAccounts?.[provider] : undefined;
  const codexHomePath = account?.homePath?.trim()
    ? expandCodexHomePath(account.homePath.trim())
    : undefined;
  const env = buildProviderChildEnvironment({
    provider: providerChildKind(provider),
    baseEnv: base.env,
  });
  return {
    ...base,
    env: codexHomePath ? { ...env, CODEX_HOME: codexHomePath } : env,
    ...(codexHomePath ? { codexHomePath } : {}),
    ...(account?.binaryPath ? { codexBinaryPath: account.binaryPath } : {}),
  };
}

// Every UI surface (header chip, branch toolbar, settings panel) plus their periodic refetches
// funnels through this cache, so one browser tab doesn't hammer provider endpoints — or spawn
// `claude auth status` processes — once per surface. Fresh snapshots are served from memory,
// concurrent requests for the same provider coalesce into a single fetch, and `forceRefresh`
// (the settings panel's explicit refresh button) bypasses the TTL but still joins an in-flight
// fetch. Degraded snapshots (errors, re-served last-good data) expire faster so recovery is
// picked up quickly. Keyed by ProviderKind, so the cache is inherently bounded.
const SNAPSHOT_CACHE_TTL_MS = 5 * 60 * 1000;
const SNAPSHOT_CACHE_DEGRADED_TTL_MS = 60 * 1000;

interface CachedSnapshot {
  snapshot: ServerProviderUsageSnapshot;
  fetchedAtMs: number;
  credentialKey: string;
}

interface InFlightSnapshot {
  credentialKey: string;
  promise: Promise<ServerProviderUsageSnapshot | null>;
}

const snapshotCache = new Map<ProviderKind, CachedSnapshot>();
const inFlightFetches = new Map<ProviderKind, InFlightSnapshot>();
const snapshotCacheGenerations = new Map<ProviderKind, number>();

const snapshotCacheTtlMs = (snapshot: ServerProviderUsageSnapshot): number =>
  snapshot.stale === true
    ? 0
    : (snapshot.status ?? "ok") === "error" || (snapshot.status ?? "ok") === "needs-auth"
      ? SNAPSHOT_CACHE_DEGRADED_TTL_MS
      : SNAPSHOT_CACHE_TTL_MS;

async function resolveCredentialKey(
  provider: ProviderKind,
  ctx: ProviderUsageContext,
): Promise<string | null> {
  const fetcher = PROVIDER_USAGE_FETCHERS[provider];
  if (!fetcher?.cacheKey) {
    return provider;
  }
  try {
    return await fetcher.cacheKey(ctx);
  } catch {
    return null;
  }
}

/** Test-only: drop the snapshot cache and any in-flight coalescing state. */
export function __resetProviderUsageCacheForTests(): void {
  snapshotCache.clear();
  inFlightFetches.clear();
  snapshotCacheGenerations.clear();
}

function invalidateProviderUsageSnapshots(providers: ReadonlyArray<ProviderKind>): void {
  for (const provider of providers) {
    snapshotCache.delete(provider);
    inFlightFetches.delete(provider);
    snapshotCacheGenerations.set(provider, (snapshotCacheGenerations.get(provider) ?? 0) + 1);
  }
}

async function getProviderUsageSnapshot(
  provider: ProviderKind,
  ctx: ProviderUsageBatchContext,
  forceRefresh: boolean,
): Promise<ServerProviderUsageSnapshot | null> {
  const cacheGeneration = snapshotCacheGenerations.get(provider) ?? 0;
  const providerContext = buildProviderContext(provider, ctx);
  const credentialKey = await resolveCredentialKey(provider, providerContext);
  const pending = inFlightFetches.get(provider);
  if (credentialKey !== null && pending?.credentialKey === credentialKey) {
    return pending.promise;
  }

  if (!forceRefresh && credentialKey !== null) {
    const cached = snapshotCache.get(provider);
    if (
      cached &&
      cached.credentialKey === credentialKey &&
      ctx.nowMs - cached.fetchedAtMs < snapshotCacheTtlMs(cached.snapshot)
    ) {
      return cached.snapshot;
    }
  }

  const fetchPromise = (async () => {
    const snapshot = await fetchProviderUsage(provider, providerContext);
    const enriched = snapshot ? await enrichWithLocalUsage(snapshot, providerContext) : null;
    const refreshedCredentialKey = await resolveCredentialKey(provider, providerContext);
    if (
      enriched &&
      credentialKey !== null &&
      refreshedCredentialKey === credentialKey &&
      (snapshotCacheGenerations.get(provider) ?? 0) === cacheGeneration
    ) {
      const current = snapshotCache.get(provider);
      // A billing rejection supersedes good quota immediately. A later transient
      // failure cannot establish that this same account has renewed.
      if (
        enriched.status === "error" &&
        !enriched.subscriptionInactive &&
        current?.credentialKey === credentialKey
      ) {
        const fresh =
          snapshotCacheTtlMs(current.snapshot) === SNAPSHOT_CACHE_TTL_MS &&
          ctx.nowMs - current.fetchedAtMs < SNAPSHOT_CACHE_TTL_MS;
        if (fresh || current.snapshot.subscriptionInactive) return current.snapshot;
      }
      snapshotCache.set(provider, {
        snapshot: enriched,
        fetchedAtMs: ctx.nowMs,
        credentialKey,
      });
    }
    return enriched;
  })();
  if (credentialKey !== null) {
    inFlightFetches.set(provider, { credentialKey, promise: fetchPromise });
  }
  try {
    return await fetchPromise;
  } finally {
    if (inFlightFetches.get(provider)?.promise === fetchPromise) {
      inFlightFetches.delete(provider);
    }
  }
}

async function enrichWithLocalUsage(
  snapshot: ServerProviderUsageSnapshot,
  ctx: ProviderUsageContext,
): Promise<ServerProviderUsageSnapshot> {
  if ((snapshot.status ?? "ok") !== "ok" || !LOCAL_ARCHIVE_PROVIDERS.has(snapshot.provider)) {
    return snapshot;
  }
  const localLines = await loadLocalProviderUsageLines({
    provider: snapshot.provider,
    homeDir: ctx.homeDir,
    ...(ctx.codexHomePath ? { homePath: ctx.codexHomePath } : {}),
  });
  if (localLines.length === 0) {
    return snapshot;
  }
  return { ...snapshot, usageLines: [...snapshot.usageLines, ...localLines] };
}

/** Plain async batch fetch for supported providers. Never throws. */
export async function collectProviderUsageSnapshots(
  ctx: ProviderUsageBatchContext,
  options: {
    forceRefresh?: boolean;
    provider?: ProviderKind;
    providers?: ReadonlyArray<ProviderKind>;
  } = {},
): Promise<ServerProviderUsageSnapshot[]> {
  const providers = options.provider
    ? ([options.provider] as ProviderKind[])
    : options.providers
      ? [...options.providers]
      : PROVIDER_USAGE_PROVIDERS.filter(
          (provider) => PROVIDER_USAGE_FETCHERS[provider] !== undefined,
        );
  const settled = await Promise.allSettled(
    providers.map((provider) =>
      getProviderUsageSnapshot(provider, ctx, options.forceRefresh === true),
    ),
  );

  return settled
    .map((result) => (result.status === "fulfilled" ? result.value : null))
    .filter((snapshot): snapshot is ServerProviderUsageSnapshot => snapshot !== null);
}

export const listProviderUsage = Effect.fn(function* (input: ServerListProviderUsageInput) {
  const serverConfig = yield* ServerConfig;
  const serverSettings = yield* ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  const supportedProviders = PROVIDER_USAGE_PROVIDERS.filter(
    (provider) => PROVIDER_USAGE_FETCHERS[provider] !== undefined,
  );
  const enabledProviders = supportedProviders.filter(
    (provider) => settings.providers[provider].enabled,
  );
  invalidateProviderUsageSnapshots(
    supportedProviders.filter((provider) => !settings.providers[provider].enabled),
  );

  if (input.provider && !settings.providers[input.provider].enabled) {
    return [];
  }

  const providers = input.provider ? [input.provider] : enabledProviders;
  const health = yield* ProviderHealth;
  const statuses = providers.includes("claudeAgent") ? yield* health.getStatuses : [];
  const claudeLogin = statuses.find(
    (status) =>
      status.provider === "claudeAgent" &&
      status.available &&
      status.authStatus === "authenticated",
  );

  return yield* Effect.tryPromise({
    try: () =>
      collectProviderUsageSnapshots(
        {
          ...buildContext(),
          homeDir: serverConfig.homeDir,
          claudeBinaryPath: settings.providers.claudeAgent.binaryPath,
          ...(claudeLogin
            ? { claudeLogin: { checkedAt: claudeLogin.checkedAt, authType: claudeLogin.authType } }
            : {}),
          codexBinaryPath: settings.providers.codex.binaryPath,
          codexAccounts: {
            codex: settings.providers.codex,
            codexSecondary: settings.providers.codexSecondary,
            codexTertiary: settings.providers.codexTertiary,
            codexQuaternary: settings.providers.codexQuaternary,
            codexQuinary: settings.providers.codexQuinary,
          },
        },
        { forceRefresh: input.forceRefresh === true, providers },
      ),
    catch: () => [] as unknown as ServerListProviderUsageResult,
  });
});

/** Spend one banked Codex reset, then drop the cached Codex snapshot so the
 * next read reflects the spend. A spent reset shows up as a fresh quota read. */
export const consumeCodexResetCreditEffect = Effect.fn(function* (
  input: ServerConsumeCodexResetCreditInput,
) {
  const serverConfig = yield* ServerConfig;
  const serverSettings = yield* ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  const outcome = yield* Effect.tryPromise({
    try: async () => {
      try {
        return await consumeCodexResetCredit({
          binaryPath: settings.providers.codex.binaryPath,
          env: buildProviderChildEnvironment({ provider: "codex", baseEnv: process.env }),
          cwd: serverConfig.homeDir,
          ...input,
        });
      } finally {
        // A lost reply may still have spent the reset. Never retain pre-attempt quota data.
        invalidateProviderUsageSnapshots(["codex"]);
      }
    },
    catch: (cause) => cause,
  });
  return { outcome } as ServerConsumeCodexResetCreditResult;
});
