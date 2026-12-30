// FILE: providerUsage.test.ts
// Purpose: Locks usage-provider metadata and the settings-panel visibility rule
// that hides unsigned providers once any connected snapshot exists.

import { describe, expect, it } from "vitest";

import type { ServerProviderUsageSnapshot } from "@synara/contracts";

import { PROVIDER_USAGE_PROVIDERS, selectVisibleProviderUsageSnapshots } from "./providerUsage";

function snapshot(
  provider: ServerProviderUsageSnapshot["provider"],
  status: NonNullable<ServerProviderUsageSnapshot["status"]>,
): ServerProviderUsageSnapshot {
  return {
    provider,
    updatedAt: "2026-08-19T00:00:00.000Z",
    limits: [],
    usageLines: [],
    source: "test",
    status,
  };
}

describe("provider usage metadata", () => {
  it("exposes a live usage source for every Synara provider", () => {
    expect([...PROVIDER_USAGE_PROVIDERS]).toEqual([
      "codex",
      "codexSecondary",
      "codexTertiary",
      "codexQuaternary",
      "codexQuinary",
      "claudeAgent",
      "cursor",
      "antigravity",
      "grok",
      "droid",
      "opencode",
      "pi",
      "devin",
    ]);
  });

  it("keeps every unsigned card visible when nothing is connected", () => {
    const snapshots = [
      snapshot("codex", "needs-auth"),
      snapshot("grok", "needs-auth"),
      snapshot("antigravity", "needs-auth"),
    ];
    expect(selectVisibleProviderUsageSnapshots(snapshots).map((item) => item.provider)).toEqual([
      "codex",
      "antigravity",
      "grok",
    ]);
  });

  it("hides unsigned providers once any connected snapshot exists", () => {
    const snapshots = [
      snapshot("codex", "ok"),
      snapshot("claudeAgent", "needs-auth"),
      snapshot("grok", "ok"),
      snapshot("antigravity", "needs-auth"),
    ];
    expect(selectVisibleProviderUsageSnapshots(snapshots).map((item) => item.provider)).toEqual([
      "codex",
      "grok",
    ]);
  });

  it("treats a live fetch error as connected so unsigned cards still hide", () => {
    const snapshots = [
      snapshot("codex", "error"),
      snapshot("claudeAgent", "needs-auth"),
      snapshot("opencode", "needs-auth"),
    ];
    expect(selectVisibleProviderUsageSnapshots(snapshots).map((item) => item.provider)).toEqual([
      "codex",
    ]);
  });

  it("does not invent connected cards for providers absent from the payload", () => {
    const snapshots = [snapshot("codex", "ok")];
    expect(selectVisibleProviderUsageSnapshots(snapshots).map((item) => item.provider)).toEqual([
      "codex",
    ]);
  });

  it("keeps only current accounts in the overview, in provider order", () => {
    const snapshots = [
      snapshot("pi", "unsupported"),
      snapshot("claudeAgent", "ok"),
      { ...snapshot("codexQuinary", "ok"), subscriptionInactive: true },
      snapshot("codexQuaternary", "needs-auth"),
      { ...snapshot("codexTertiary", "error"), subscriptionInactive: true },
      snapshot("codexSecondary", "error"),
      snapshot("codex", "ok"),
    ];
    expect(
      selectVisibleProviderUsageSnapshots(snapshots, "overview").map((s) => s.provider),
    ).toEqual(["codex", "codexSecondary", "claudeAgent", "pi"]);
  });

  it("does not bring back inactive or signed-out accounts in an empty overview", () => {
    const snapshots = [
      { ...snapshot("codex", "ok"), subscriptionInactive: true },
      snapshot("codexSecondary", "needs-auth"),
      snapshot("claudeAgent", "needs-auth"),
    ];
    expect(selectVisibleProviderUsageSnapshots(snapshots, "overview")).toEqual([]);
    expect(selectVisibleProviderUsageSnapshots(snapshots, "settings")).toEqual(snapshots.slice(1));
  });

  it.each(["unsupported", "error"] as const)("keeps Claude visible when usage is %s", (status) => {
    const claude = snapshot("claudeAgent", status);
    expect(
      selectVisibleProviderUsageSnapshots([snapshot("codex", "needs-auth"), claude], "overview"),
    ).toEqual([claude]);
  });
});
