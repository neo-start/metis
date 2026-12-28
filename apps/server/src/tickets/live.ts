import path from "node:path";
import { Effect, Layer, Option, Schema } from "effect";
import {
  CommandId,
  MessageId,
  TicketCommit,
  ThreadTurnStartCommand,
  type OrchestrationThread,
  type WorkTicket,
} from "@synara/contracts";
import { getModelOptions } from "@synara/shared/model";
import { ServerConfig } from "../config";
import { resolveThreadWorkspaceCwd } from "../checkpointing/Utils";
import { GitCore } from "../git/Services/GitCore";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns";
import { QueuedTurnPromotionRepository } from "../persistence/Services/QueuedTurnPromotions";
import { ProviderHealth } from "../provider/Services/ProviderHealth";
import { ProviderDiscoveryService } from "../provider/Services/ProviderDiscoveryService";
import { TicketService, TicketStore, type TicketHost } from "./TicketService";
import { canReview } from "./reviewPolicy";
import { blocked, isTicketProject, latestStage, readReport, stageMessageId } from "./workflow";

export const TicketServiceLive = Layer.effect(
  TicketService,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const engine = yield* OrchestrationEngineService;
    const query = yield* ProjectionSnapshotQuery;
    const turns = yield* ProjectionTurnRepository;
    const queued = yield* QueuedTurnPromotionRepository;
    const receipts = yield* OrchestrationCommandReceiptRepository;
    const health = yield* ProviderHealth;
    const discovery = yield* ProviderDiscoveryService;
    const git = yield* GitCore;
    const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
    const readGit = async (cwd: string, args: string[], allowNonZeroExit = false) => {
      const result = await run(
        git.execute({
          operation: "tickets.inspect",
          cwd,
          args,
          allowNonZeroExit,
          maxOutputBytes: 100_000,
        }),
      );
      if (result.stdoutTruncated) throw new Error("变更范围过大，请缩小本次验收范围。");
      return result.code === 0 ? result.stdout.trim() : "";
    };
    const head = async (cwd: string) => {
      const sha = await readGit(cwd, ["rev-parse", "--verify", "HEAD"], true);
      return Schema.is(TicketCommit)(sha) ? sha : undefined;
    };
    const candidate: TicketHost["candidate"] = async (cwd, requested) => {
      const candidate = await head(cwd);
      if (!candidate) throw new Error("请先在项目工作目录创建 Git 提交。");
      if (
        await readGit(cwd, [
          "--no-optional-locks",
          "status",
          "--porcelain",
          "--untracked-files=normal",
        ])
      ) {
        throw new Error("工作目录有未提交的变更，请先核对并提交本轮改动。");
      }
      const target = requested && requested !== candidate ? requested : "origin/HEAD";
      const base = await readGit(cwd, ["merge-base", candidate, target], true);
      if (requested && requested !== candidate && base !== requested)
        throw new Error("所选基线不是候选版本的祖先。");
      if (base && base !== candidate) return { candidate, base };
      const parent = await readGit(cwd, ["rev-parse", "--verify", candidate + "^"], true);
      return { candidate, ...(parent ? { base: parent } : {}) };
    };
    const project: TicketHost["project"] = async (id) => {
      const entry = Option.getOrUndefined(await run(query.getProjectShellById(id)));
      if (!isTicketProject(entry, config)) throw new Error("请选择一个有效的本地代码项目。");
      return entry.workspaceRoot;
    };
    const cwd: TicketHost["cwd"] = (root, thread) => {
      if (!thread) return root;
      const directory = resolveThreadWorkspaceCwd({
        thread,
        projects: [{ id: thread.projectId, workspaceRoot: root }],
      });
      if (!directory) throw new Error("会话的工作目录不可用。");
      return directory;
    };
    const thread: TicketHost["thread"] = async (id, projectId) => {
      const entry = Option.getOrUndefined(await run(query.getThreadDetailForExportById(id)));
      if (
        !entry ||
        entry.archivedAt ||
        entry.deletedAt ||
        entry.projectId !== projectId ||
        entry.parentThreadId ||
        entry.sidechatSourceThreadId
      )
        throw new Error("关联会话不存在、已归档或不属于当前项目。");
      return entry;
    };
    const assertIdle = async (entry: OrchestrationThread) => {
      const shell = Option.getOrUndefined(await run(query.getThreadShellById(entry.id)));
      if (
        !shell ||
        shell.archivedAt ||
        entry.updatedAt !== shell.updatedAt ||
        shell.hasPendingApprovals ||
        shell.hasPendingUserInput ||
        shell.session?.status === "running" ||
        shell.latestTurn?.state === "running" ||
        (await run(queued.listPendingThreadIds)).includes(entry.id) ||
        (await run(turns.listByThreadId({ threadId: entry.id }))).some(
          (t) => t.state === "pending" || t.state === "running",
        )
      ) {
        throw new Error("请等待会话结束并处理待确认事项后再交接。");
      }
    };
    const report = async (ticket: WorkTicket) => {
      const stage = latestStage(ticket);
      const shell = Option.getOrUndefined(await run(query.getThreadShellById(stage.threadId)));
      if (!shell || shell.archivedAt) return blocked("验收会话不可用。");
      if (!shell.latestTurn && shell.session?.status === "error")
        return blocked("验收服务启动失败，请核对模型后重新送验。");
      if (!shell.latestTurn || shell.latestTurn.state === "running") return;
      const detail = await thread(stage.threadId, ticket.projectId);
      const messageId = stageMessageId(stage.threadId, stage.requestId);
      const request = detail.messages.find((m) => m.id === messageId);
      const turn = (await run(turns.listByThreadId({ threadId: stage.threadId }))).find(
        (t) =>
          t.pendingMessageId === messageId || (!!request?.turnId && t.turnId === request.turnId),
      );
      if (turn?.state === "running" || turn?.state === "pending") return;
      if (!request || request.role !== "user" || request.dispatchOrigin !== "agent")
        return blocked("无法核对独立验收请求。");
      if (!turn?.turnId || turn.state !== "completed") return blocked("验收未完成，请重新送验。");
      const answer = detail.messages.findLast(
        (m) =>
          m.role === "assistant" &&
          !m.streaming &&
          m.turnId === turn.turnId &&
          (!turn.assistantMessageId || m.id === turn.assistantMessageId),
      );
      if (!answer) return blocked("缺少本轮验收回复。", turn.turnId);
      if (detail.messages.some((m) => m.role === "user" && m.id !== messageId))
        return blocked("验收期间需求已更新，请核对后重新送验。", turn.turnId);
      try {
        const current = await candidate(cwd(await project(ticket.projectId), detail), stage.base);
        if (current.candidate !== stage.candidate)
          return blocked("候选版本已变化，请重新送验。", turn.turnId);
      } catch {
        return blocked("无法确认当前工作目录与候选版本一致。", turn.turnId);
      }
      return readReport(stage, turn.turnId, answer.text);
    };
    const host: TicketHost = {
      project,
      thread,
      cwd,
      assertIdle,
      head,
      candidate,
      report,
      diff: (cwd, base, sha) =>
        readGit(cwd, [
          ...(base ? ["diff"] : ["show", "--root", "--format="]),
          "--no-ext-diff",
          "--no-textconv",
          "--no-color",
          ...(base ? [base] : []),
          sha,
          "--",
        ]),
      validateModel: async (phase, { provider, model }, cwd) => {
        if (phase === "review" && !canReview(provider))
          throw new Error("独立验收仅支持 Claude Code 和 Codex。");
        const status = (await run(health.getStatuses)).find((s) => s.provider === provider);
        if (!status?.available || status.authStatus === "unauthenticated")
          throw new Error("所选提供方未就绪，请检查登录和本机配置。");
        if (getModelOptions(provider).some((m) => m.slug === model)) return;
        const catalog = await run(discovery.listModels({ provider, cwd }));
        if (!catalog.models.some((m) => m.slug === model || m.resolvedModel === model))
          throw new Error("模型不可用，请重新选择。");
      },
      launchStatus: async (id) => {
        const shell = Option.getOrUndefined(await run(query.getThreadShellById(id)));
        if (shell?.latestTurn) return "started";
        if (!shell || shell.archivedAt || shell.session?.status === "error") return "failed";
        return "pending";
      },
      accepted: async (stage) => {
        const commandId = CommandId.makeUnsafe(stageMessageId(stage.threadId, stage.requestId));
        return (
          Option.getOrUndefined(await run(receipts.getByCommandId({ commandId })))?.status ===
          "accepted"
        );
      },
      discardEmpty: async (stage) => {
        const entry = Option.getOrUndefined(await run(query.getThreadDetailById(stage.threadId)));
        if (
          entry &&
          !entry.archivedAt &&
          !entry.messages.length &&
          !entry.latestTurn &&
          !entry.session
        ) {
          await run(
            engine.dispatch({
              type: "thread.archive",
              threadId: entry.id,
              commandId: CommandId.makeUnsafe("ticket:discard:" + entry.id),
            }),
          );
        }
      },
      append: async (thread, requestId, text) => {
        // A native user message with no turn records a requirement without invoking a provider.
        const threadId = thread.id;
        const id = `ticket:note:${threadId}:${requestId}`;
        const prior = thread.messages.find((message) => message.id === id);
        const createdAt = prior?.createdAt ?? new Date().toISOString();
        await run(
          engine.dispatch({
            type: "thread.messages.import",
            threadId,
            commandId: CommandId.makeUnsafe(id),
            createdAt,
            messages: [
              {
                messageId: MessageId.makeUnsafe(id),
                role: "user",
                text,
                createdAt,
                updatedAt: createdAt,
              },
            ],
          }),
        );
      },
      dispatch: async (ticket, source, text) => {
        const stage = latestStage(ticket);
        const id = stageMessageId(stage.threadId, stage.requestId);
        const common = {
          threadId: stage.threadId,
          modelSelection: stage.model,
          runtimeMode: "approval-required",
          interactionMode: "default",
          createdAt: stage.createdAt,
        } as const;
        const command = Schema.decodeUnknownSync(ThreadTurnStartCommand)({
          ...common,
          type: "thread.turn.start",
          commandId: CommandId.makeUnsafe(id),
          dispatchMode: "queue",
          dispatchOrigin: "agent",
          message: { role: "user", messageId: MessageId.makeUnsafe(id), attachments: [], text },
        });
        if (source) await assertIdle(source);
        await run(
          engine.dispatch({
            ...common,
            type: "thread.create",
            commandId: CommandId.makeUnsafe("ticket:create:" + stage.threadId),
            projectId: ticket.projectId,
            title: `${ticket.ref} · ${ticket.title}`,
            envMode: source?.envMode ?? "local",
            branch: source?.branch ?? null,
            worktreePath: source?.worktreePath ?? null,
            workingDirectory: source?.workingDirectory ?? null,
          }),
        );
        await run(engine.dispatch(command));
      },
    };
    return new TicketStore(path.join(config.stateDir, "metis"), host);
  }),
);
