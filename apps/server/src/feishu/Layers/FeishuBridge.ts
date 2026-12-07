import { makeCompletionRepository } from "../../agentGateway/completionRepository.ts";
import { readFeishuFollowup } from "../feishuRouterFollowup.ts";
import { RouterRuntime } from "../../router/RouterRuntime.ts";
import { FeishuRouterDelivery } from "../FeishuRouterDelivery.ts";
import { FeishuStreaming } from "../FeishuStreaming.ts";
import { FeishuReplyStreams } from "../FeishuReplyStreams.ts";
/**
 * FeishuBridge - talk to Metis from a Feishu private chat.
 *
 * Controller mode resolves the instance identity for every message. Legacy mode
 * maps one Feishu chat to one long-lived Metis thread (the concierge). The concierge
 * is a pinned home chat, above every project: it speaks for Metis as a whole
 * and reaches into projects through the agent gateway tools. Each inbound
 * message becomes a user turn on that thread; while the provider works the
 * bridge streams the growing reply into a Feishu message, and when the turn
 * settles it sends the final answer with a link to the thread. Approval or
 * user-input requests are announced once so the user knows to answer in Metis.
 *
 * Transport is the Feishu "long connection" (outbound websocket): no public
 * callback URL, works behind NAT, reconnects on its own. Only the open ids in
 * `feishu-app.json` are answered; the handler checks the allowlist before any
 * attachment download or orchestration command.
 *
 * @module feishu/Layers/FeishuBridge
 */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { OrchestrationThread } from "@synara/contracts";
import { CommandId, MessageId, ProjectId, ThreadId } from "@synara/contracts";
import { Cause, Effect, Layer, Option } from "effect";

import { writeFileStringAtomically } from "../../atomicWrite.ts";
import { ServerConfig } from "../../config.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ManagedAttachmentRepository } from "../../persistence/Services/ManagedAttachments.ts";
import {
  ProjectionTurnRepository,
  type ProjectionTurn,
} from "../../persistence/Services/ProjectionTurns.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import { MetisControllerService } from "../../metis/MetisControllerService.ts";
import { resolveFeishuController } from "../feishuControllerRoute.ts";
import { withFeishuInboundAttachments } from "../feishuInboundAttachments.ts";
import { FeishuBridge, type FeishuBridgeShape } from "../Services/FeishuBridge.ts";
import {
  FEISHU_APP_CONFIG_FILENAME,
  FEISHU_CHAT_MAP_FILENAME,
  METIS_CONSOLE_FOLDER_NAME,
  METIS_CONSOLE_TITLE,
  buildThreadLink,
  formatReplyMarkdown,
  isStopCommand,
  normalizeInboundText,
  parseFeishuBridgeConfig,
  parseFeishuChatMap,
  type FeishuBridgeConfig,
} from "../feishuBridgeConfig.ts";

const TURN_POLL_MS = 1200;
const TURN_TIMEOUT_MS = 2 * 60 * 60_000;
const STREAM_MIN_CHARS = 24;

type TurnOutcome = {
  readonly status: "completed" | "error" | "interrupted";
  readonly text: string | null;
  readonly error: string | null;
};

function readFileOrNull(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function assistantTextForTurn(
  thread: OrchestrationThread | undefined,
  turnId: string | null,
): string | null {
  if (!thread || turnId === null) return null;
  const message = thread.messages.findLast(
    (entry) => entry.role === "assistant" && entry.turnId === turnId,
  );
  return message?.text ?? null;
}

/** Bind replies to the inbound message, even while other controller turns run. */
function feishuTurnForMessage(
  turns: ReadonlyArray<ProjectionTurn>,
  messageId: MessageId,
): ProjectionTurn | undefined {
  return turns.find((turn) => turn.pendingMessageId === messageId && turn.turnId !== null);
}

export const makeFeishuBridge = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const attachmentRepository = yield* ManagedAttachmentRepository;
  const turnRepository = yield* ProjectionTurnRepository;
  const receipts = yield* OrchestrationCommandReceiptRepository;
  const completions = yield* makeCompletionRepository;
  const metisController = yield* MetisControllerService;
  const router = Option.getOrUndefined(yield* Effect.serviceOption(RouterRuntime));

  const configPath = path.join(config.baseDir, FEISHU_APP_CONFIG_FILENAME);
  const chatMapPath = path.join(config.baseDir, FEISHU_CHAT_MAP_FILENAME);
  // A home chat's folder sits strictly inside the chat workspace root; that is
  // what makes the web classify it as a home chat rather than a project.
  const consoleRoot = path.join(config.chatWorkspaceRoot, METIS_CONSOLE_FOLDER_NAME);

  const log = {
    info: (message: string, data?: Record<string, unknown>) =>
      Effect.runFork(Effect.logInfo(`feishu bridge: ${message}`, data ?? {})),
    warn: (message: string, data?: Record<string, unknown>) =>
      Effect.runFork(Effect.logWarning(`feishu bridge: ${message}`, data ?? {})),
  };

  const run = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> => Effect.runPromise(effect);

  const readShell = (threadId: ThreadId) =>
    run(snapshotQuery.getThreadShellById(threadId)).then(Option.getOrUndefined);
  const readDetail = (threadId: ThreadId) =>
    run(snapshotQuery.getThreadDetailById(threadId)).then(Option.getOrUndefined);

  let chatMap = parseFeishuChatMap(readFileOrNull(chatMapPath));
  const persistChatMap = async () => {
    await run(
      writeFileStringAtomically({
        filePath: chatMapPath,
        contents: `${JSON.stringify(chatMap, null, 2)}\n`,
      }),
    );
  };

  /** The home-chat container that holds the concierge (kind "chat", never a project). */
  const ensureConsoleContainer = async (): Promise<ProjectId> => {
    mkdirSync(consoleRoot, { recursive: true });
    const existing = Option.getOrUndefined(
      await run(snapshotQuery.getActiveProjectByWorkspaceRoot(consoleRoot)),
    );
    if (existing) return existing.id;
    const projectId = ProjectId.makeUnsafe(randomUUID());
    await run(
      orchestrationEngine.dispatch({
        type: "project.create",
        commandId: CommandId.makeUnsafe(`feishu:container:${projectId}`),
        projectId,
        kind: "chat",
        title: METIS_CONSOLE_TITLE,
        workspaceRoot: consoleRoot,
        createWorkspaceRootIfMissing: true,
        createdAt: new Date().toISOString(),
      }),
    );
    return projectId;
  };

  /**
   * Switching provider in the UI hands the concierge off to a new thread and
   * archives the old one; follow that chain so the Feishu chat keeps its history.
   */
  const findHandoffSuccessor = async (threadId: ThreadId): Promise<ThreadId | undefined> => {
    const { threads } = await run(snapshotQuery.getShellSnapshot());
    let current = threadId;
    for (let hop = 0; hop < threads.length; hop += 1) {
      const next = threads.find((thread) => thread.handoff?.sourceThreadId === current);
      if (!next) return undefined;
      if (next.archivedAt == null) return next.id;
      current = next.id;
    }
    return undefined;
  };

  const ensureThreadForChat = async (
    chatId: string,
    bridgeConfig: FeishuBridgeConfig,
  ): Promise<ThreadId> => {
    if (bridgeConfig.target === "controller") {
      return (await resolveFeishuController(metisController, readShell)).id;
    }
    const mapped = chatMap[chatId];
    if (mapped) {
      const shell = await readShell(ThreadId.makeUnsafe(mapped));
      if (shell && shell.archivedAt == null) return shell.id;
      const successor = shell ? await findHandoffSuccessor(shell.id) : undefined;
      if (successor) {
        chatMap = { ...chatMap, [chatId]: successor };
        await persistChatMap();
        log.info("concierge moved to handoff thread", { chatId, threadId: successor });
        return successor;
      }
    }
    const projectId = await ensureConsoleContainer();
    const threadId = ThreadId.makeUnsafe(`feishu-${randomUUID()}`);
    await run(
      orchestrationEngine.dispatch({
        type: "thread.create",
        commandId: CommandId.makeUnsafe(`feishu:thread:${threadId}`),
        threadId,
        projectId,
        title: METIS_CONSOLE_TITLE,
        isPinned: true,
        modelSelection: bridgeConfig.modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        envMode: "local",
        branch: null,
        worktreePath: null,
        createdAt: new Date().toISOString(),
      }),
    );
    chatMap = { ...chatMap, [chatId]: threadId };
    await persistChatMap();
    log.info("created concierge thread", { chatId, threadId });
    return threadId;
  };

  const waitForTurn = async (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
    readonly onProgress: (text: string) => Promise<void>;
    readonly onPendingRequest: () => Promise<void>;
  }): Promise<TurnOutcome> => {
    const deadline = Date.now() + TURN_TIMEOUT_MS;
    let announcedPending = false;
    let lastProgress = "";
    for (;;) {
      const shell = await readShell(input.threadId);
      const turn = feishuTurnForMessage(
        await run(turnRepository.listByThreadId({ threadId: input.threadId })),
        input.messageId,
      );
      if (turn && turn.state !== "running" && turn.state !== "pending") {
        const detail = await readDetail(input.threadId);
        const text = assistantTextForTurn(detail, turn.turnId);
        return {
          status:
            turn.state === "completed"
              ? "completed"
              : turn.state === "interrupted"
                ? "interrupted"
                : "error",
          text,
          error:
            turn.state === "error"
              ? shell?.latestTurn?.turnId === turn.turnId
                ? (shell.session?.lastError ?? null)
                : "飞书请求执行失败，请在 Metis 中查看该轮详情。"
              : null,
        };
      }
      if (
        !announcedPending &&
        (shell?.hasPendingApprovals === true || shell?.hasPendingUserInput === true)
      ) {
        announcedPending = true;
        await input.onPendingRequest();
      }
      if (turn?.state === "running") {
        const detail = await readDetail(input.threadId);
        const text = assistantTextForTurn(detail, turn.turnId) ?? "";
        if (text.length >= STREAM_MIN_CHARS && text !== lastProgress) {
          lastProgress = text;
          await input.onProgress(text);
        }
      }
      if (Date.now() >= deadline) {
        return { status: "error", text: null, error: "等了两小时还没结束，先放下了。" };
      }
      await new Promise((resolve) => setTimeout(resolve, TURN_POLL_MS));
    }
  };

  const currentAllowedOpenIds = (fallback: FeishuBridgeConfig): ReadonlyArray<string> => {
    const parsed = parseFeishuBridgeConfig(readFileOrNull(configPath), {});
    return parsed.kind === "ready" ? parsed.config.allowedOpenIds : fallback.allowedOpenIds;
  };

  const start: FeishuBridgeShape["start"] = Effect.fn(function* () {
    const parsed = parseFeishuBridgeConfig(readFileOrNull(configPath), {
      METIS_PUBLIC_URL: config.publicUrl?.toString(),
    });
    if (parsed.kind === "disabled") {
      yield* Effect.logInfo("feishu bridge disabled", { reason: parsed.reason });
      return;
    }
    const bridgeConfig = parsed.config;
    const sdk = yield* Effect.tryPromise({
      try: () => import("@larksuiteoapi/node-sdk"),
      catch: (cause) => new Error(`Feishu SDK failed to load: ${String(cause)}`),
    }).pipe(Effect.catch((error) => Effect.logWarning(error.message).pipe(Effect.as(undefined))));
    if (!sdk) return;

    const streaming = new FeishuStreaming(sdk.defaultHttpInstance, (message) => log.warn(message));
    const channel = sdk.createLarkChannel({
      httpInstance: streaming.httpInstance,
      appId: bridgeConfig.appId,
      appSecret: bridgeConfig.appSecret,
      transport: "websocket",
      domain: sdk.Domain.Feishu,
      loggerLevel: sdk.LoggerLevel.warn,
      // A typing indicator is transport state, not a conversational acknowledgement.
      // Keep the first sentence for the actual context-aware Router/provider reply.
      outbound: { streamInitialText: "…" },
      // The allowlist is enforced in the message handler instead of the SDK
      // policy so that rejected senders are logged and edits to
      // feishu-app.json take effect without restarting Metis. open_id is
      // per-app, so an id copied from another bot never matches.
      policy: { dmMode: "open", groupAllowlist: [] },
    });

    channel.on("error", (error) => {
      log.warn("channel error", { code: error.code, message: error.message });
    });
    channel.on("reconnecting", () => log.info("reconnecting"));
    channel.on("reconnected", () => log.info("reconnected"));

    const replyChannel: Pick<typeof channel, "stream"> = {
      stream: (chatId, input, options) =>
        "markdown" in input
          ? streaming.stream(channel, chatId, input, options)
          : channel.stream(chatId, input, options),
    };
    const replyStreams = new FeishuReplyStreams(replyChannel, (error) =>
      log.warn("Router reply stream failed", { error: String(error) }),
    );
    const routerDelivery = router
      ? new FeishuRouterDelivery(path.join(config.stateDir, "feishu-router-delivery"), {
          accept: (command) => router.accept(command),
          readDelivery: (command) => router.readDelivery(command),
          readThread: readDetail,
          readFollowup: (workerId, command) =>
            readFeishuFollowup(workerId, command, {
              presentResult: (result) => router.presentResult(command, result),
              readThread: readDetail,
              turns: (threadId) => run(turnRepository.listByThreadId({ threadId })),
              isOutputSettled: (threadId) => run(completions.isOutputSettled(threadId)),
              hasCompletedRun: (threadId, turnId) =>
                run(completions.hasCompletedRun(threadId, turnId)),
            }),
          allowed: (sender) => currentAllowedOpenIds(bridgeConfig).includes(sender),
          startReply: (chatId, replyTo) => replyStreams.start(chatId, replyTo),
          cancelReply: (chatId, replyTo) => {
            void replyStreams.cancel(chatId, replyTo);
          },
          send: async (chatId, text, replyTo) => {
            const markdown = bridgeConfig.publicOrigin
              ? text.replace(
                  /\/tasks\?thread=([a-zA-Z0-9_-]+)/gu,
                  (_, id: string) =>
                    buildThreadLink(bridgeConfig.publicOrigin, ThreadId.makeUnsafe(id)) ?? id,
                )
              : text;
            return replyStreams.send(chatId, markdown, replyTo);
          },
        })
      : undefined;
    if (routerDelivery) {
      yield* Effect.addFinalizer(() => Effect.sync(() => routerDelivery.stop()));
      yield* Effect.forkScoped(
        Effect.forever(
          Effect.tryPromise(() => routerDelivery.flush()).pipe(
            Effect.catch((error) => Effect.logWarning("Feishu Router delivery pending", { error })),
            Effect.andThen(Effect.sleep("500 millis")),
          ),
        ),
      );
    }

    channel.on("message", async (message) => {
      if (message.chatType !== "p2p") return;
      if (!currentAllowedOpenIds(bridgeConfig).includes(message.senderId)) {
        log.warn("message from sender not in allowedOpenIds", { senderId: message.senderId });
        return;
      }
      const text = normalizeInboundText(message.content);
      if (text.length === 0 && message.resources.length === 0) return;
      try {
        const commandId = CommandId.makeUnsafe(
          `feishu:${isStopCommand(text) ? "stop" : "turn"}:${message.messageId}`,
        );
        // The Router has its own durable receipt, independent of provider turns.
        if (routerDelivery && (await routerDelivery.has(commandId))) return;
        // Command receipts survive controller /clear and provider handoff.
        // Never redeliver an already accepted message into the new conversation.
        const receipt = Option.getOrUndefined(await run(receipts.getByCommandId({ commandId })));
        if (receipt?.status === "accepted") return;
        const threadId = await ensureThreadForChat(message.chatId, bridgeConfig);
        const thread = await readShell(threadId);
        if (!thread || thread.archivedAt !== null) throw new Error("Metis 会话暂时不可用。");
        const threadLink = buildThreadLink(bridgeConfig.publicOrigin, threadId);
        if (
          routerDelivery &&
          bridgeConfig.target === "controller" &&
          message.resources.length === 0 &&
          (!text.trimStart().startsWith("/") || isStopCommand(text))
        ) {
          const sourceCommand = message.replyToMessageId
            ? await routerDelivery.resolveReference(
                message.chatId,
                message.senderId,
                message.replyToMessageId,
              )
            : undefined;
          await routerDelivery.enqueue({
            chatId: message.chatId,
            senderId: message.senderId,
            replyTo: message.messageId,
            command: {
              type: "thread.turn.start",
              commandId,
              threadId,
              routingMode: "auto",
              ...(message.replyToMessageId
                ? {
                    routerSourceCommandId:
                      sourceCommand ??
                      CommandId.makeUnsafe(`feishu:unbound:${message.replyToMessageId}`),
                  }
                : {}),
              message: {
                messageId: MessageId.makeUnsafe(`feishu:${message.messageId}`),
                role: "user",
                text,
                attachments: [],
              },
              modelSelection: thread.modelSelection,
              dispatchMode: "queue",
              runtimeMode: thread.runtimeMode,
              interactionMode: thread.interactionMode,
              createdAt: new Date().toISOString(),
            },
          });
          return;
        }
        if (isStopCommand(text)) {
          await run(
            orchestrationEngine.dispatch({
              type: "thread.turn.interrupt",
              commandId,
              threadId,
              ...(thread.session?.activeTurnId ? { turnId: thread.session.activeTurnId } : {}),
              createdAt: new Date().toISOString(),
            }),
          );
          await channel.send(
            message.chatId,
            { text: "已叫停当前这一轮。" },
            {
              replyTo: message.messageId,
            },
          );
          return;
        }
        const startedAt = new Date().toISOString();
        // Do not redownload already accepted messages on channel redelivery.
        const messageId = MessageId.makeUnsafe(`feishu:${message.messageId}`);
        if ((await readDetail(threadId))?.messages.some((entry) => entry.id === messageId)) return;

        let outcome: TurnOutcome | null = null;
        await replyChannel.stream(
          message.chatId,
          {
            markdown: async (controller) => {
              // The SDK sends the initial receipt card before invoking this producer.
              await withFeishuInboundAttachments({
                appId: bridgeConfig.appId,
                senderId: message.senderId,
                messageId: message.messageId,
                threadId,
                resources: message.resources,
                attachmentsDir: config.attachmentsDir,
                repository: attachmentRepository,
                getResource: (request) => channel.rawClient.im.v1.messageResource.get(request),
                submit: (attachments, attachmentPrincipal) =>
                  run(
                    orchestrationEngine.dispatch(
                      {
                        type: "thread.turn.start",
                        commandId,
                        threadId,
                        message: {
                          messageId,
                          role: "user",
                          text: text || "请查看附件。",
                          attachments,
                        },
                        dispatchMode: "queue",
                        runtimeMode: thread.runtimeMode,
                        interactionMode: thread.interactionMode,
                        createdAt: startedAt,
                      },
                      { attachmentPrincipal },
                    ),
                  ),
              });
              outcome = await waitForTurn({
                threadId,
                messageId,
                onProgress: (progress) => controller.setContent(progress),
                onPendingRequest: async () => {
                  await channel.send(message.chatId, {
                    text: `Metis 在等你批准或回答一个问题，请到 Metis 里处理。${threadLink ? `\n${threadLink}` : ""}`,
                  });
                },
              });
              await controller.setContent(
                formatReplyMarkdown({
                  text: outcome.text,
                  status: outcome.status,
                  error: outcome.error,
                  threadLink,
                }),
              );
            },
          },
          { replyTo: message.messageId },
        );
      } catch (cause) {
        await replyStreams.cancel(message.chatId, message.messageId, "本次回复失败，请稍后重试。");
        log.warn("failed to handle message", {
          messageId: message.messageId,
          cause: cause instanceof Error ? cause.message : String(cause),
        });
        await channel
          .send(message.chatId, {
            text: `Metis 这边出错了：${cause instanceof Error ? cause.message : String(cause)}`,
          })
          .catch(() => undefined);
      }
    });

    yield* Effect.addFinalizer(() =>
      Effect.tryPromise(async () => {
        routerDelivery?.stop();
        await replyStreams.stop();
        await channel.disconnect();
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("feishu bridge disconnect failed", { cause: Cause.pretty(cause) }),
        ),
      ),
    );
    yield* Effect.tryPromise({
      try: () => channel.connect(),
      catch: (cause) => new Error(`Feishu long connection failed: ${String(cause)}`),
    }).pipe(Effect.catch((error) => Effect.logWarning(error.message)));
    yield* Effect.logInfo("feishu bridge connected", {
      allowedOpenIds: bridgeConfig.allowedOpenIds.length,
      target: bridgeConfig.target,
      ...(bridgeConfig.target === "chat" ? { model: bridgeConfig.modelSelection.model } : {}),
    });
  });

  return { start } satisfies FeishuBridgeShape;
});

export const FeishuBridgeLive = Layer.effect(FeishuBridge, makeFeishuBridge);
