import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProjectId,
  TICKET_DRAFT_DISMISSED,
  TicketDraftActivity,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type TicketOperation,
  type TicketStage,
} from "@synara/contracts";
import { Effect, Layer, ManagedRuntime, Option, Schema, Stream } from "effect";
import { expect, it } from "vitest";
import { ServerConfig } from "../config";
import { makeCreateTicketTool } from "../agentGateway/ticketTool";
import { GitCoreLive } from "../git/Layers/GitCore";
import { GitCore } from "../git/Services/GitCore";
import { OrchestrationEngineLive } from "../orchestration/Layers/OrchestrationEngine";
import { OrchestrationProjectionPipelineLive } from "../orchestration/Layers/ProjectionPipeline";
import { OrchestrationProjectionSnapshotQueryLive } from "../orchestration/Layers/ProjectionSnapshotQuery";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore";
import { ProjectionTurnRepositoryLive } from "../persistence/Layers/ProjectionTurns";
import { QueuedTurnPromotionRepositoryLive } from "../persistence/Layers/QueuedTurnPromotions";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite";
import { ProviderHealth } from "../provider/Services/ProviderHealth";
import { ProviderDiscoveryService } from "../provider/Services/ProviderDiscoveryService";
import { TicketServiceLive } from "./live";
import { TicketService } from "./TicketService";
import { initialWorkspace, latestStage, stageMessageId } from "./workflow";

function runtimeForTickets() {
  const health = Effect.succeed(
    (["codex", "claudeAgent"] as const).map((provider) => ({
      provider,
      available: true,
      status: "ready" as const,
      authStatus: "authenticated" as const,
      checkedAt: new Date().toISOString(),
    })),
  );
  const unexpected = () => Effect.die("provider discovery not expected");
  const runtimeLayer = OrchestrationEngineLive.pipe(
    Layer.provideMerge(OrchestrationProjectionPipelineLive),
    Layer.provideMerge(OrchestrationProjectionSnapshotQueryLive),
    Layer.provideMerge(OrchestrationEventStoreLive),
    Layer.provideMerge(OrchestrationCommandReceiptRepositoryLive),
    Layer.provideMerge(ProjectionTurnRepositoryLive),
    Layer.provideMerge(QueuedTurnPromotionRepositoryLive),
    Layer.provideMerge(GitCoreLive),
    Layer.provideMerge(
      Layer.succeed(ProviderHealth, {
        getStatuses: health,
        refresh: health,
        streamChanges: Stream.empty,
        updateProvider: unexpected,
      }),
    ),
    Layer.provideMerge(
      Layer.succeed(ProviderDiscoveryService, {
        getComposerCapabilities: unexpected,
        listAgents: unexpected,
        listModels: unexpected,
        listCommands: unexpected,
        listSkills: unexpected,
        listPlugins: unexpected,
        readPlugin: unexpected,
      }),
    ),
    Layer.provide(SqlitePersistenceMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "metis-tickets-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  return ManagedRuntime.make(TicketServiceLive.pipe(Layer.provideMerge(runtimeLayer)));
}

type Send<T = OrchestrationCommand> = T extends { createdAt: string }
  ? Omit<T, "commandId" | "createdAt">
  : never;

it("projects only one draft on retry and keeps a dismissal after another delivery", async () => {
  const runtime = runtimeForTickets();
  try {
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const query = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
    const config = await runtime.runPromise(Effect.service(ServerConfig));
    const store = await runtime.runPromise(Effect.service(TicketService));
    const projectId = ProjectId.makeUnsafe("draft-project");
    const threadId = ThreadId.makeUnsafe("ordinary-chat");
    const send = (body: Send) =>
      runtime.runPromise(
        engine.dispatch({
          ...body,
          commandId: CommandId.makeUnsafe(randomUUID()),
          createdAt: new Date().toISOString(),
        }),
      );
    await send({
      type: "project.create",
      projectId,
      title: "Project",
      workspaceRoot: config.baseDir,
      defaultModelSelection: null,
    });
    await send({
      type: "thread.create",
      threadId,
      projectId,
      title: "Original chat",
      modelSelection: initialWorkspace.defaults.development,
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "local",
      branch: null,
      worktreePath: null,
    });
    const tool = makeCreateTicketTool({
      requireThreadShell: () =>
        query.getThreadShellById(threadId).pipe(Effect.map(Option.getOrThrow)),
      snapshotQuery: query,
      orchestrationEngine: engine,
      workspacePaths: config,
    });
    const propose = async () => {
      const result = await runtime.runPromise(
        tool.handler(
          {
            title: "跨日提醒",
            requirements: "零点后继续显示提醒",
            criteria: ["跨日不重复发送"],
          },
          {
            principal: {
              kind: "provider-session",
              sessionKey: "chat",
              threadId,
              provider: "codex",
              turnId: "turn",
            },
            callerThreadId: threadId,
            callerThreadLabel: null,
            callerSessionKey: "chat",
            callerProvider: "codex",
            callerCapabilities: new Set(["thread:write"]),
            callerTurnId: "turn",
            jsonRpcRequestId: 1,
            assertCallerTurnActive: () => Effect.void,
          },
        ),
      );
      expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
    };
    const read = async () =>
      Option.getOrThrow(await runtime.runPromise(query.getThreadDetailById(threadId)));
    await propose();
    await propose();
    const pending = await read();
    expect(pending.activities).toHaveLength(1);
    const draft = Schema.decodeUnknownSync(TicketDraftActivity)(pending.activities[0]);
    expect(draft.payload.projectId).toBe(projectId);
    await send({
      type: "thread.activity.append",
      threadId,
      requireUnarchived: true,
      activity: {
        id: draft.id,
        kind: TICKET_DRAFT_DISMISSED,
        tone: "info",
        summary: "Dismissed",
        payload: { title: draft.payload.title },
        turnId: null,
        createdAt: new Date().toISOString(),
      },
    });
    await propose();
    const dismissed = await read();
    expect(dismissed.activities.map((a) => a.kind)).toEqual([TICKET_DRAFT_DISMISSED]);
    expect(dismissed.messages).toHaveLength(0);
    expect((await store.run({ action: "list" })).workspace.tickets).toHaveLength(0);
    expect((await runtime.runPromise(engine.getReadModel())).threads).toHaveLength(1);
  } finally {
    await runtime.dispose();
  }
}, 30000);

it("hands off a real thread through SQLite, carries follow-ups, and binds independent reports to the reviewed Git commit", async () => {
  const runtime = runtimeForTickets();
  try {
    const service = await runtime.runPromise(Effect.service(TicketService));
    const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
    const config = await runtime.runPromise(Effect.service(ServerConfig));
    const git = await runtime.runPromise(Effect.service(GitCore));
    const cwd = path.join(config.baseDir, "checkout");
    await mkdir(cwd);
    const exec = (...args: string[]) =>
      runtime.runPromise(git.execute({ cwd, operation: "ticket.fixture", args }));
    const commit = (msg: string) =>
      exec(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "-m",
        msg,
      );
    await exec("init", "-q");
    await writeFile(path.join(cwd, "item"), "initial");
    await exec("add", "item");
    await commit("baseline");
    const projectId = ProjectId.makeUnsafe("tickets-fixture");
    const send = (body: Send) =>
      runtime.runPromise(
        engine.dispatch({
          ...body,
          commandId: CommandId.makeUnsafe(randomUUID()),
          createdAt: new Date().toISOString(),
        }),
      );
    await send({
      type: "project.create",
      projectId,
      workspaceRoot: cwd,
      title: "Tickets",
      defaultModelSelection: null,
    });
    const create: TicketOperation = {
      action: "create",
      requestId: randomUUID(),
      projectId,
      title: "Task",
      ref: "ABC-1",
      requirements: "original",
      criteria: ["confirm receipt", "prevent repeats"],
      models: initialWorkspace.defaults,
      start: "design",
    };
    const [first, duplicate] = await Promise.all([service.run(create), service.run(create)]);
    expect(first.threadId).toBe(duplicate.threadId);
    const design = latestStage(first.workspace.tickets[0]!);
    expect(design.criteria).toEqual(create.criteria);
    const designThread = (await runtime.runPromise(engine.getReadModel())).threads.find(
      (t) => t.id === design.threadId,
    );
    expect(designThread?.messages[0]?.text).toContain(
      '"criteria":["confirm receipt","prevent repeats"]',
    );
    const complete = async (
      stage: TicketStage,
      reply: string,
      id = stageMessageId(stage.threadId, stage.requestId),
    ) => {
      const threadId = stage.threadId;
      const turnId = TurnId.makeUnsafe(randomUUID());
      const messageId = MessageId.makeUnsafe(randomUUID());
      const session = (status: "running" | "ready") =>
        send({
          type: "thread.session.set",
          threadId,
          session: {
            threadId,
            providerName: stage.model.provider,
            status,
            activeTurnId: status === "running" ? turnId : null,
            runtimeMode: "approval-required",
            updatedAt: new Date().toISOString(),
            lastError: null,
          },
        });
      await session("running");
      await send({
        type: "thread.message.user.bind-turn",
        threadId,
        messageId: MessageId.makeUnsafe(id),
        turnId,
      });
      await send({
        type: "thread.message.assistant.delta",
        threadId,
        messageId,
        turnId,
        delta: reply,
      });
      await send({ type: "thread.message.assistant.complete", threadId, messageId, turnId });
      await session("ready");
    };
    const next = async (phase: "development" | "review") => {
      const ticket = (await service.run({ action: "list" })).workspace.tickets[0]!;
      const target = { ticketId: ticket.id, revision: ticket.revision, phase };
      const ready = await service.run({ action: "prepare", ...target });
      const operation: TicketOperation = {
        action: "advance",
        ...target,
        model: ticket.models[phase],
        requestId: randomUUID(),
        handoffVersion: ready.handoffVersion!,
        ...(phase === "review"
          ? { base: ready.base, candidate: ready.candidate, criteria: ["works", "safe"] }
          : {}),
      };
      return { operation, ready };
    };
    await expect(next("development")).rejects.toThrow();
    await complete(design, "confirmed design");
    const stale = await next("development");
    const extra = MessageId.makeUnsafe(randomUUID());
    await send({
      type: "thread.turn.start",
      threadId: design.threadId,
      message: { role: "user", messageId: extra, text: "keep original behavior", attachments: [] },
      dispatchMode: "queue",
      interactionMode: "default",
      runtimeMode: "approval-required",
    });
    await complete(design, "revised design", extra);
    await expect(service.run(stale.operation)).rejects.toThrow();
    const beforeNote = await next("development");
    const note = {
      action: "append" as const,
      ticketId: first.workspace.tickets[0]!.id,
      revision: 1,
      requestId: randomUUID(),
      threadId: design.threadId,
      text: "also support the shortcut",
    };
    const previous = (await runtime.runPromise(engine.getReadModel())).threads.find(
      (t) => t.id === design.threadId,
    )!;
    await service.run(note);
    await service.run(note);
    const recorded = (await runtime.runPromise(engine.getReadModel())).threads.find(
      (t) => t.id === design.threadId,
    )!;
    expect(recorded.messages).toHaveLength(previous.messages.length + 1);
    expect(recorded.messages.at(-1)).toMatchObject({ role: "user", text: note.text, turnId: null });
    expect(recorded.latestTurn).toEqual(previous.latestTurn);
    const messages = await service.run({
      action: "messages",
      ticketId: note.ticketId,
      revision: note.revision,
    });
    expect(messages.additions).toMatchObject([
      { text: "keep original behavior" },
      { text: note.text, threadId: design.threadId },
    ]);
    await expect(service.run(beforeNote.operation)).rejects.toThrow("会话已更新");
    const handoff = await next("development");
    expect(handoff.ready.additions).toEqual(messages.additions);
    // Metadata that has no effect on the handoff should not invalidate an open dialog.
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe(randomUUID()),
        threadId: design.threadId,
        isPinned: true,
      }),
    );
    const dev = latestStage((await service.run(handoff.operation)).workspace.tickets[0]!);
    expect(dev.threadId).not.toBe(design.threadId);
    await expect(service.assertCurrent(design.threadId)).rejects.toThrow("历史会话");
    await service.assertCurrent(dev.threadId);
    expect(dev.model.provider).toBe("codex");
    const devPrompt = (await runtime.runPromise(engine.getReadModel())).threads.find(
      (t) => t.id === dev.threadId,
    )?.messages[0]?.text;
    expect(devPrompt).toContain('"requirements":"original"');
    expect(devPrompt).toContain('"previousCriteria":["confirm receipt","prevent repeats"]');
    expect(devPrompt).toContain("keep original behavior");
    expect(devPrompt).toContain("revised design");
    expect(devPrompt).toContain(note.text);
    await expect(service.run({ ...note, revision: 2 })).rejects.toThrow("当前阶段");
    await writeFile(path.join(cwd, "item"), "changed");
    await complete(dev, "development summary");
    await expect(next("review")).rejects.toThrow();
    await exec("add", "item");
    await commit("implementation");
    const outdated = await next("review");
    await writeFile(path.join(cwd, "item"), "implemented and tested");
    await exec("add", "item");
    await commit("before review");
    await expect(service.run(outdated.operation)).rejects.toThrow("候选提交");
    const current = await next("review");
    await expect(
      service.run({ ...current.operation, base: current.ready.candidate }),
    ).rejects.toThrow("基线");
    const failed = latestStage((await service.run(current.operation)).workspace.tickets[0]!);
    expect(failed.launch).toBe("pending");
    await send({
      type: "thread.session.set",
      threadId: failed.threadId,
      session: {
        threadId: failed.threadId,
        providerName: failed.model.provider,
        status: "error",
        activeTurnId: null,
        runtimeMode: "approval-required",
        updatedAt: new Date().toISOString(),
        lastError: "startup failed",
      },
    });
    const rolledBack = (await service.run({ action: "list" })).workspace.tickets[0]!;
    expect(rolledBack.stages.at(-1)?.launch).toBe("failed");
    expect(latestStage(rolledBack).threadId).toBe(dev.threadId);
    expect((await service.run(current.operation)).threadId).toBe(dev.threadId);
    await expect(service.assertCurrent(failed.threadId)).rejects.toThrow("历史会话");
    await service.assertCurrent(dev.threadId);
    const review = latestStage(
      (await service.run((await next("review")).operation)).workspace.tickets[0]!,
    );
    expect(review.threadId).not.toBe(failed.threadId);
    expect(review.threadId).not.toBe(dev.threadId);
    expect(review.model.provider).toBe("claudeAgent");
    expect(review.candidate).toBe((await exec("rev-parse", "HEAD")).stdout.trim());
    const finishReview = (stage: TicketStage, result: "pass" | "fail") =>
      complete(
        stage,
        JSON.stringify({
          requestId: stage.requestId,
          candidate: stage.candidate,
          summary: "evidence",
          checks: [
            { id: 1, result: "pass", evidence: "ok" },
            { id: 2, result, evidence: "item" },
          ],
        }),
      );
    await finishReview(review, "fail");
    expect(
      latestStage((await service.run({ action: "list" })).workspace.tickets[0]!).report?.verdict,
    ).toBe("fix");
    const repair = latestStage(
      (await service.run((await next("development")).operation)).workspace.tickets[0]!,
    );
    await complete(repair, "fixed");
    await expect(next("review")).rejects.toThrow("提交新版本");
    await writeFile(path.join(cwd, "item"), "fixed");
    await exec("add", "item");
    await commit("fix");
    const second = latestStage(
      (await service.run((await next("review")).operation)).workspace.tickets[0]!,
    );
    expect(second.threadId).not.toBe(review.threadId);
    await writeFile(path.join(cwd, "item"), "changed during review");
    await exec("add", "item");
    await commit("during review");
    await finishReview(second, "pass");
    const staleReport = latestStage((await service.run({ action: "list" })).workspace.tickets[0]!);
    expect(staleReport.report?.verdict).toBe("blocked");
    const third = latestStage(
      (await service.run((await next("review")).operation)).workspace.tickets[0]!,
    );
    await finishReview(third, "pass");
    const final = (await service.run({ action: "list" })).workspace.tickets[0]!;
    expect(final.stages.map((s) => s.report?.verdict).filter(Boolean)).toEqual([
      "fix",
      "blocked",
      "passed",
    ]);
    await service.run({
      ...note,
      revision: final.revision,
      requestId: randomUUID(),
      threadId: third.threadId,
      text: "next release",
    });
    const followUp = await next("development");
    expect(followUp.ready.additions?.at(-1)?.text).toBe("next release");
    expect(latestStage(followUp.ready.workspace.tickets[0]!).report?.verdict).toBe("passed");
    const existing = ThreadId.makeUnsafe(randomUUID());
    await send({
      type: "thread.create",
      threadId: existing,
      projectId,
      title: "Discussion",
      modelSelection: create.models.development,
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "local",
      branch: null,
      worktreePath: null,
    });
    const sourceMessage = MessageId.makeUnsafe(randomUUID());
    await send({
      type: "thread.turn.start",
      threadId: existing,
      message: {
        role: "user",
        messageId: sourceMessage,
        text: "original acceptance condition",
        attachments: [],
      },
      dispatchMode: "queue",
      interactionMode: "default",
      runtimeMode: "approval-required",
    });
    await complete({ ...dev, threadId: existing }, "already implemented", sourceMessage);
    const convert = {
      ...create,
      start: "ready" as const,
      requestId: randomUUID(),
      ref: "abc-2",
      sourceThreadId: existing,
      requirements: "",
    };
    const converted = await service.run(convert);
    expect(converted.threadId).toBe(existing);
    const convertedTicket = converted.workspace.tickets[0]!;
    expect(latestStage(convertedTicket).converted).toBe(true);
    const preview = await service.run({
      action: "prepare",
      ticketId: convertedTicket.id,
      phase: "review",
      revision: convertedTicket.revision,
    });
    expect(preview.additions).toMatchObject([{ text: "original acceptance condition" }]);
    await expect(
      service.run({ ...convert, requestId: randomUUID(), ref: "ABC-3" }),
    ).rejects.toThrow("关联工单");
    const inReview = (await service.run((await next("review")).operation)).workspace.tickets[0]!;
    const pendingReview = latestStage(inReview);
    await service.run({
      ...note,
      requestId: randomUUID(),
      revision: inReview.revision,
      ticketId: inReview.id,
      threadId: pendingReview.threadId,
      text: "new requirement during review",
    });
    await finishReview(pendingReview, "pass");
    const updated = latestStage((await service.run({ action: "list" })).workspace.tickets[0]!);
    expect(updated.report?.verdict).toBe("blocked");
    expect(updated.report?.summary).toContain("需求已更新");
  } finally {
    await runtime.dispose();
  }
}, 30000);
