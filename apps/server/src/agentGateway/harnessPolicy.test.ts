import { assert, describe, it } from "@effect/vitest";
import { AUTOMATION_AUTHORING_GUIDANCE } from "./automationAuthoringGuidance.ts";

import {
  renderSynaraHarnessPolicy,
  SYNARA_HARNESS_POLICY_MARKER,
  takeSynaraHarnessPolicyForProviderSession,
  takeSynaraHarnessPolicyTextPartForProviderSession,
  takeSynaraHarnessPolicyForSession,
} from "./harnessPolicy.ts";
import { installMetisMemoryContextSource } from "../metisMemory/memoryContext.ts";

describe("Metis harness policy", () => {
  it("defers duplicate automation authoring text while preserving tool routing and run rules", () => {
    const inline = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    const deferred = renderSynaraHarnessPolicy({
      gatewayControlAvailable: true,
      automationAuthoring: "tool-descriptions",
    });
    assert.equal(deferred, inline.replace(`${AUTOMATION_AUTHORING_GUIDANCE}\n`, ""));
    assert.include(deferred, "synara_create_automation");
    assert.include(deferred, "synara_view_automation");
    assert.include(deferred, "synara_report_automation_result");
  });
  it("includes honest completion evidence and opt-in delegated E2E testing", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    for (const text of [
      "completion report",
      "artifactPath",
      "![Result description]",
      "explicitly asked",
      "synara_e2e_review",
      "Do not load it for unrelated work",
    ]) {
      assert.include(policy, text);
    }
    assert.notInclude(
      renderSynaraHarnessPolicy({ gatewayControlAvailable: false }),
      "browser_screenshot({kind:'proof'})",
    );
  });
  it("identifies Metis and explains exact batch coordination when MCP is available", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    assert.include(policy, SYNARA_HARNESS_POLICY_MARKER);
    assert.include(policy, "Metis is the host and harness");
    assert.include(policy, "one exact synara_create_threads plan");
    assert.include(policy, "before returning an operationId");
    assert.include(policy, "synara_wait_for_threads");
    assert.include(policy, "synara_set_thread_title");
    assert.include(policy, "synara_create_ticket");
    assert.include(policy, "synara_set_thread_pull_request");
    assert.include(policy, "current thread's own deliverable");
    assert.include(policy, "only reviews, references, or discusses");
    assert.include(policy, "use browser_* autonomously");
    assert.include(policy, "canonical, complete control surface");
    assert.include(policy, "never substitute Chrome");
    assert.include(policy, "user's active chat");
    assert.include(policy, "Detailed rules live in each tool description");
    assert.notInclude(policy, "BrowserInterruptedByHuman");
    assert.notInclude(policy, "start with browser_open");
    assert.include(policy, "do not create Metis threads");
    assert.include(policy, "specific 3–8 word outcome label");
    assert.include(policy, "Assume no chat context");
    assert.include(policy, "notify-versus-silent criteria");
    assert.include(policy, 'later manual follow-up such as "continue"');
    assert.include(policy, "Never call this tool for a manual follow-up turn");
  });

  it("asks agents to emit known absolute file URLs instead of invented relative links", () => {
    const gateway = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    const identityOnly = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });

    for (const policy of [gateway, identityOnly]) {
      assert.include(policy, "[config.ts](file:///absolute/path/config.ts)");
      assert.include(policy, "Relative links are only for the session working directory");
      assert.include(policy, "use plain text and never invent a path");
    }
  });

  it("keeps final answers self-contained when intermediate progress is collapsed", () => {
    const gateway = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    const identityOnly = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });

    for (const policy of [gateway, identityOnly]) {
      assert.include(policy, 'under "Worked for..."');
      assert.include(policy, "Final responses must restate every needed scope");
      assert.include(policy, 'Never request approval using "this", "the above"');
      assert.include(policy, "structured user-input tool");
      assert.include(policy, "include all decision context");
    }
  });

  it("never advertises gateway mutation to providers without scoped MCP", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });
    assert.include(policy, "Metis MCP control is unavailable");
    assert.notInclude(policy, "one exact synara_create_threads plan");
    assert.notInclude(policy, "synara_set_thread_title");
    assert.notInclude(policy, "synara_create_ticket");
  });

  it("tells gateway sessions how to keep Metis memory, and only them", () => {
    const gateway = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    assert.include(gateway, "synara_memory_write");
    assert.include(gateway, "one fact per memory");
    assert.include(gateway, "synara_memory_delete");
    assert.include(gateway, "Feelings use metis_thoughts_* only on request");
    assert.include(gateway, "Never store secrets, tokens, credentials");
    const identityOnly = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });
    assert.notInclude(identityOnly, "synara_memory_write");
  });

  it("appends the thread's Metis memory block once, after the host context", () => {
    const calls: Array<{ threadId: string | undefined; toolsAvailable: boolean }> = [];
    const uninstall = installMetisMemoryContextSource({
      renderForThread: (input) => {
        calls.push(input);
        return `<metis_memory>\nsoul for ${input.threadId ?? "none"}\n</metis_memory>`;
      },
    });
    try {
      const state = { threadId: "thread-a" };
      const first =
        takeSynaraHarnessPolicyForProviderSession(state, {
          provider: "cursor",
          scopedGatewayConnectionAvailable: true,
        }) ?? "";
      assert.isTrue(
        first.endsWith(
          "</synara_host_context>\n<metis_memory>\nsoul for thread-a\n</metis_memory>",
        ),
      );
      assert.isNull(
        takeSynaraHarnessPolicyForProviderSession(state, {
          provider: "cursor",
          scopedGatewayConnectionAvailable: true,
        }),
      );
      const noControl =
        takeSynaraHarnessPolicyForProviderSession(
          {},
          { provider: "pi", scopedGatewayConnectionAvailable: false, threadId: "thread-b" },
        ) ?? "";
      assert.include(noControl, "soul for thread-b");
      const dropped =
        takeSynaraHarnessPolicyForProviderSession(
          { threadId: "thread-c" },
          {
            provider: "antigravity",
            scopedGatewayConnectionAvailable: true,
            includeMetisMemory: false,
          },
        ) ?? "";
      assert.notInclude(dropped, "<metis_memory>");
      assert.deepEqual(calls, [
        { threadId: "thread-a", toolsAvailable: true },
        { threadId: "thread-b", toolsAvailable: false },
      ]);
    } finally {
      uninstall();
    }
    assert.notInclude(
      takeSynaraHarnessPolicyForSession(
        { threadId: "thread-a" },
        { gatewayControlAvailable: true },
      ) ?? "",
      "<metis_memory>",
    );
  });

  it("delivers a private host-context block once per provider session", () => {
    const state: { harnessPolicyDelivered?: boolean } = {};
    assert.include(
      takeSynaraHarnessPolicyForSession(state, { gatewayControlAvailable: true }) ?? "",
      "<synara_host_context>",
    );
    assert.isNull(takeSynaraHarnessPolicyForSession(state, { gatewayControlAvailable: true }));
  });

  it("delivers once on fresh/load/fork sessions for every scoped MCP provider", () => {
    for (const provider of ["antigravity", "cursor", "grok", "droid", "opencode", "pi"] as const) {
      for (const lifecycle of ["fresh", "load", "fork"] as const) {
        const state: { harnessPolicyDelivered?: boolean } = {};
        const first =
          takeSynaraHarnessPolicyTextPartForProviderSession(state, {
            provider,
            scopedGatewayConnectionAvailable: true,
          })?.text ?? "";
        assert.include(first, SYNARA_HARNESS_POLICY_MARKER, `${provider}/${lifecycle}`);
        assert.include(first, "Use the synara_* tools", `${provider}/${lifecycle}`);
        assert.isNull(
          takeSynaraHarnessPolicyForProviderSession(state, {
            provider,
            scopedGatewayConnectionAvailable: true,
          }),
          `${provider}/${lifecycle}`,
        );
      }
    }
  });

  it("keeps OpenCode and Pi identity-only until scoped setup succeeds", () => {
    for (const provider of ["opencode", "pi"] as const) {
      const text =
        takeSynaraHarnessPolicyForProviderSession(
          {},
          { provider, scopedGatewayConnectionAvailable: false },
        ) ?? "";
      assert.include(text, SYNARA_HARNESS_POLICY_MARKER, provider);
      assert.include(text, "Metis MCP control is unavailable", provider);
      assert.notInclude(text, "one exact synara_create_threads plan", provider);
    }
  });

  it("routes iOS work to device tools without embedding per-tool instructions", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: true });
    assert.include(policy, "any-language iOS app or simulator request");
    assert.include(policy, "call device_* directly and autonomously");
    assert.include(policy, "never use xcrun simctl");
    assert.include(policy, "open Simulator.app");
    assert.include(policy, "user watches the streamed pane");
    assert.notInclude(policy, "device_list first");
    assert.notInclude(policy, "com.apple.Preferences");
  });

  it("keeps the gateway policy below its prompt budget", () => {
    assert.isAtMost(renderSynaraHarnessPolicy({ gatewayControlAvailable: true }).length, 6_330);
  });

  it("withholds device guidance from sessions with no gateway control", () => {
    const policy = renderSynaraHarnessPolicy({ gatewayControlAvailable: false });

    // Promising tools this session cannot reach would be a lie.
    assert.notInclude(policy, "device_list");
    assert.notInclude(policy, "device_describe_ui");
  });

  it("includes Computer tool guidance only when the session can use Computer", () => {
    for (const gatewayControlAvailable of [true, false] as const) {
      for (const enableComputerControl of [true, false, undefined] as const) {
        const policy = renderSynaraHarnessPolicy({
          gatewayControlAvailable,
          ...(enableComputerControl === undefined ? {} : { enableComputerControl }),
        });
        const scope = `${gatewayControlAvailable}/${enableComputerControl}`;
        if (gatewayControlAvailable && enableComputerControl === true) {
          assert.include(policy, "## Metis computer use", scope);
          assert.include(policy, "The computer_* tools are live on this session", scope);
        } else {
          assert.notInclude(policy, "## Metis computer use", scope);
          assert.notInclude(policy, "computer_", scope);
          assert.notInclude(policy, "turn Computer control on in Settings", scope);
        }
      }
    }
  });
});

it("adds Computer guidance only for an explicitly enabled scoped session across all providers", () => {
  const providers = [
    "codex",
    "claudeAgent",
    "cursor",
    "grok",
    "droid",
    "devin",
    "opencode",
    "pi",
    "antigravity",
  ] as const;
  for (const provider of providers) {
    const off = takeSynaraHarnessPolicyForProviderSession(
      {},
      { provider, scopedGatewayConnectionAvailable: true },
    );
    const explicitOff = takeSynaraHarnessPolicyForProviderSession(
      { enableComputerControl: false },
      { provider, scopedGatewayConnectionAvailable: true },
    );
    assert.strictEqual(off, explicitOff);
    assert.notInclude(off ?? "", "## Metis computer use");
    assert.notInclude(off ?? "", "computer_", provider);
    const state = { enableComputerControl: true };
    const on =
      takeSynaraHarnessPolicyForProviderSession(state, {
        provider,
        scopedGatewayConnectionAvailable: true,
      }) ?? "";
    assert.equal(on.split("## Metis computer use").length - 1, 1, provider);
    assert.include(on, "never replay it");
    assert.isNull(
      takeSynaraHarnessPolicyForProviderSession(state, {
        provider,
        scopedGatewayConnectionAvailable: true,
      }),
    );
    assert.notInclude(
      takeSynaraHarnessPolicyForProviderSession(
        { enableComputerControl: true },
        { provider, scopedGatewayConnectionAvailable: false },
      ) ?? "",
      "## Metis computer use",
    );
  }
});
