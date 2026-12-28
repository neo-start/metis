import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  CommandId,
  ProjectId,
  ThreadId,
  TurnId,
  TicketOperation,
  type TicketStage,
  type WorkTicket,
} from "@synara/contracts";
import { Schema } from "effect";
import { expect, it, vi } from "vitest";
import { TicketStore, type TicketHost } from "./TicketService";
import {
  allowedClaudeReviewTool,
  allowReviewCommand,
  canReview,
  newReviewId,
} from "./reviewPolicy";
import { initialWorkspace, nextPhases, readReport } from "./workflow";

const turnId = TurnId.makeUnsafe("turn-id");
const createdAt = new Date().toISOString();
const stage: TicketStage = {
  requestId: "review-request",
  threadId: newReviewId(),
  phase: "review",
  model: initialWorkspace.defaults.review,
  createdAt,
  criteria: ["can open", "can send"],
  candidate: "a".repeat(40),
};
const good = {
  requestId: stage.requestId,
  candidate: stage.candidate,
  summary: "checked",
  checks: [
    { id: 1, result: "pass", evidence: "opened existing thread" },
    { id: 2, result: "pass", evidence: "message delivered" },
  ],
};
const report = (patch: Record<string, unknown>) =>
  readReport(stage, turnId, JSON.stringify({ ...good, ...patch }));
it("derives a verdict only from this round's complete evidence, regardless of prose", () => {
  expect(readReport(stage, turnId, "已通过")).toMatchObject({ verdict: "blocked" });
  expect(
    readReport(stage, turnId, "Notes\n```json\n" + JSON.stringify(good) + "\n```").verdict,
  ).toBe("passed");
  expect(report({ checks: [good.checks[0], { ...good.checks[1], result: "fail" }] }).verdict).toBe(
    "fix",
  );
  expect(
    report({
      checks: [
        { ...good.checks[0], result: "blocked" },
        { ...good.checks[1], result: "fail" },
      ],
    }).verdict,
  ).toBe("fix");
});
it.each([
  { requestId: "another-review" },
  { candidate: "b".repeat(40) },
  { checks: [] },
  { checks: [good.checks[0]] },
  { checks: good.checks.toReversed() },
  { checks: [good.checks[0], good.checks[0]] },
  { checks: [{ ...good.checks[0], evidence: "  " }, good.checks[1]] },
  { checks: [good.checks[0], { ...good.checks[1], result: "blocked" }] },
])("blocks a stale, unverified or incomplete report %#", (patch) => {
  expect(report(patch).verdict).toBe("blocked");
});
it("permits only valid handoffs and never accepts a client-supplied verdict", () => {
  expect(nextPhases({ ...stage, phase: "design" })).toEqual(["development"]);
  expect(nextPhases({ ...stage, phase: "development" })).toEqual(["review"]);
  expect(nextPhases(stage)).toEqual([]);
  expect(nextPhases({ ...stage, report: report({}) })).toEqual(["development"]);
  expect(nextPhases({ ...stage, report: report({ checks: [] }) })).toEqual([
    "review",
    "development",
  ]);
  expect(
    Schema.is(TicketOperation)({
      action: "advance",
      phase: "passed",
      ticketId: "12345678",
      revision: 1,
      requestId: "12345678",
      model: stage.model,
      handoffVersion: "a".repeat(64),
    }),
  ).toBe(false);
});
it("keeps reviewer tools and session permissions scoped to supervised reviews", () => {
  const command = {
    type: "thread.runtime-mode.set",
    commandId: CommandId.makeUnsafe("request"),
    threadId: stage.threadId,
    createdAt,
    runtimeMode: "full-access",
  } as const;
  expect(allowReviewCommand(command)).toBe(false);
  expect(allowReviewCommand({ ...command, threadId: ThreadId.makeUnsafe("ordinary") })).toBe(true);
  expect(allowReviewCommand({ ...command, runtimeMode: "approval-required" })).toBe(true);
  expect(canReview("codex")).toBe(true);
  expect(canReview("claudeAgent")).toBe(true);
  expect(canReview("other")).toBe(false);
  expect(allowedClaudeReviewTool("Read")).toBe(true);
  for (const tool of ["Bash", "Write", "Edit", "Agent", "mcp__search_and_update"])
    expect(allowedClaudeReviewTool(tool)).toBe(false);
});

const projectId = ProjectId.makeUnsafe("project");
const input: TicketOperation = {
  action: "create",
  requestId: "create-request",
  title: "delivery",
  ref: "abc-1",
  projectId,
  requirements: "ship",
  start: "design",
  models: initialWorkspace.defaults,
};
async function unexpected(): Promise<never> {
  throw new Error("Unexpected operation");
}
function host(overrides: Partial<TicketHost> = {}): TicketHost {
  return {
    project: async () => "/project",
    thread: unexpected,
    assertIdle: unexpected,
    validateModel: async () => {},
    head: async () => undefined,
    candidate: unexpected,
    diff: unexpected,
    cwd: (root) => root,
    append: unexpected,
    dispatch: unexpected,
    launchStatus: unexpected,
    accepted: async () => false,
    discardEmpty: async () => {},
    report: unexpected,
    ...overrides,
  };
}
it("preserves defaults and ticket overrides, scopes refs per project and recovers an acknowledged launch without replay", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "ticket-retry-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dispatch = vi.fn(async () => {});
  const store = new TicketStore(root, host({ dispatch }));
  const models = { ...initialWorkspace.defaults, design: initialWorkspace.defaults.development };
  await store.run({ action: "defaults", projectId, models });
  const created = await store.run(input);
  const ticket = created.workspace.tickets[0]!;
  expect(ticket.ref).toBe("ABC-1");
  await expect(store.run({ ...input, requestId: "other-create" })).rejects.toThrow("编号");
  await store.run({
    ...input,
    projectId: ProjectId.makeUnsafe("other"),
    requestId: "second-create",
  });
  const updated = await store.run({
    action: "models",
    ticketId: ticket.id,
    revision: ticket.revision,
    models,
  });
  expect(updated.workspace.tickets[0]?.stages[0]?.model).toEqual(initialWorkspace.defaults.design);
  const resumed = await new TicketStore(root, host()).run({ action: "list" });
  expect(resumed.workspace).toEqual(updated.workspace);
  await expect(
    store.run({ action: "models", ticketId: ticket.id, revision: ticket.revision, models }),
  ).rejects.toThrow("更新");
  const pending: WorkTicket = {
    ...ticket,
    id: "recovery",
    ref: "RECOVERY",
    stages: [{ ...stage, phase: "development" }],
  };
  await writeFile(
    path.join(root, "tickets.json"),
    JSON.stringify({ workspace: updated.workspace, pending }),
  );
  const recovery = new TicketStore(root, host({ dispatch, accepted: async () => true }));
  expect((await recovery.run({ action: "list" })).workspace.tickets[0]).toEqual(pending);
  expect(dispatch).toHaveBeenCalledTimes(2);
});
it("preserves the previous state when admission fails and refuses to overwrite corrupt state", async ({
  onTestFinished,
}) => {
  const root = await mkdtemp(path.join(tmpdir(), "ticket-failure-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const discardEmpty = vi.fn(async () => {});
  const store = new TicketStore(root, host({ discardEmpty }));
  await expect(store.run(input)).rejects.toThrow("Unexpected operation");
  expect(discardEmpty).toHaveBeenCalledOnce();
  expect((await store.run({ action: "list" })).workspace.tickets).toHaveLength(0);
  const file = path.join(root, "tickets.json");
  await writeFile(file, "invalid");
  await expect(new TicketStore(root, host()).run(input)).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("invalid");
});
