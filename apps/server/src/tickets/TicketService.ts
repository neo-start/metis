import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Effect, Schema, ServiceMap } from "effect";
import {
  ThreadId,
  TicketWorkspace,
  WorkTicket,
  type ModelSelection,
  type OrchestrationThread,
  type ProjectId,
  type TicketOperation,
  type TicketResponse,
  type TicketStage,
  type TicketReport,
  type TicketPhase,
} from "@synara/contracts";
import { writeFileStringAtomically } from "../atomicWrite";
import { initialWorkspace, latestStage, nextPhases, ticketContext, makePrompt } from "./workflow";
import { newReviewId } from "./reviewPolicy";

export interface TicketHost {
  project: (id: ProjectId) => Promise<string>;
  thread: (id: ThreadId, project: ProjectId) => Promise<OrchestrationThread>;
  assertIdle: (thread: OrchestrationThread) => Promise<void>;
  validateModel: (phase: TicketPhase, model: ModelSelection, cwd: string) => Promise<void>;
  head: (cwd: string) => Promise<string | undefined>;
  candidate: (cwd: string, base?: string) => Promise<{ candidate: string; base?: string }>;
  diff: (cwd: string, base: string | undefined, candidate: string) => Promise<string>;
  cwd: (root: string, thread?: OrchestrationThread) => string;
  append: (thread: OrchestrationThread, requestId: string, text: string) => Promise<void>;
  dispatch: (
    ticket: WorkTicket,
    source: OrchestrationThread | undefined,
    text: string,
  ) => Promise<void>;
  launchStatus: (id: ThreadId) => Promise<NonNullable<TicketStage["launch"]>>;
  accepted: (stage: TicketStage) => Promise<boolean>;
  discardEmpty: (stage: TicketStage) => Promise<void>;
  report: (ticket: WorkTicket) => Promise<TicketReport | undefined>;
}

const State = Schema.Struct({ workspace: TicketWorkspace, pending: Schema.optional(WorkTicket) });
type State = typeof State.Type;
const replaceTicket = (workspace: TicketWorkspace, ticket: WorkTicket): TicketWorkspace => ({
  ...workspace,
  tickets: [ticket, ...workspace.tickets.filter((t) => t.id !== ticket.id)],
});

export class TicketService extends ServiceMap.Service<TicketService, TicketStore>()(
  "metis/Tickets",
) {}

// A single backend owns the profile. Serialize read/modify/write and journal the
// association before dispatch, so a crash after admission never starts a second turn.
export class TicketStore {
  private serial: Promise<unknown> = Promise.resolve();
  private state: State | undefined = undefined;
  private readonly file: string;
  constructor(
    root: string,
    private readonly host: TicketHost,
  ) {
    this.file = path.join(root, "tickets.json");
  }
  run(input: TicketOperation): Promise<TicketResponse> {
    const result = this.serial.then(() => this.apply(input));
    this.serial = result.catch(() => undefined);
    return result;
  }
  async assertCurrent(threadId: ThreadId) {
    // Recheck stale clients too. An unrelated conversation does not wait on Git or model discovery.
    const workspace = this.state?.workspace ?? (await this.run({ action: "list" })).workspace;
    const ticket = workspace.tickets.find(
      (t) => t.sourceThreadId === threadId || t.stages.some((s) => s.threadId === threadId),
    );
    const pending = this.state?.pending;
    if (ticket && latestStage(ticket).threadId !== threadId)
      throw new Error("历史会话只读，请回到工单当前阶段追加需求。");
    if (
      pending &&
      (pending.sourceThreadId === threadId || pending.stages.some((s) => s.threadId === threadId))
    )
      throw new Error("正在交接，请稍后回到最新会话继续。");
  }

  private async save(state: State) {
    await Effect.runPromise(
      writeFileStringAtomically({ filePath: this.file, contents: JSON.stringify(state) }),
    );
    this.state = state;
    return state.workspace;
  }
  private async load() {
    if (!this.state) {
      try {
        this.state = Schema.decodeUnknownSync(State)(JSON.parse(await readFile(this.file, "utf8")));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        this.state = { workspace: initialWorkspace };
      }
    }
    const { workspace, pending } = this.state;
    if (!pending) return workspace;
    const stage = latestStage(pending);
    if (await this.host.accepted(stage))
      return this.save({ workspace: replaceTicket(workspace, pending) });
    await this.host.discardEmpty(stage);
    return this.save({ workspace });
  }
  private async reconcile(workspace: TicketWorkspace) {
    let updated = workspace;
    for (const ticket of workspace.tickets) {
      const stage = latestStage(ticket);
      // A command receipt confirms admission, not a successful provider startup.
      const launch =
        stage.launch === "pending" ? await this.host.launchStatus(stage.threadId) : stage.launch;
      if (launch === "pending") continue;
      const report =
        launch !== "failed" && stage.phase === "review" && !stage.report
          ? await this.host.report(ticket)
          : undefined;
      if (launch === stage.launch && !report) continue;
      const changed = { ...stage, launch, ...(report ? { report } : {}) };
      updated = replaceTicket(updated, {
        ...ticket,
        revision: ticket.revision + (report || launch === "failed" ? 1 : 0),
        stages: ticket.stages.map((s) => (s === stage ? changed : s)),
      });
    }
    return updated === workspace ? workspace : this.save({ workspace: updated });
  }
  private async apply(input: TicketOperation): Promise<TicketResponse> {
    const workspace = await this.reconcile(await this.load());
    if (input.action === "list") return { workspace };
    if (input.action === "defaults") {
      if (input.projectId) await this.host.project(input.projectId);
      const projects = workspace.projects.filter((entry) => entry.projectId !== input.projectId);
      if (input.projectId && input.models)
        projects.push({ projectId: input.projectId, models: input.models });
      return {
        workspace: await this.save({
          workspace: {
            ...workspace,
            projects,
            defaults: input.projectId
              ? workspace.defaults
              : (input.models ?? initialWorkspace.defaults),
          },
        }),
      };
    }
    if (input.action === "create" || input.action === "advance") {
      const prior = workspace.tickets.find((t) =>
        t.stages.some((s) => s.requestId === input.requestId),
      );
      if (prior) {
        if (prior.id !== (input.action === "create" ? input.requestId : input.ticketId))
          throw new Error("请求编号已使用。");
        return { workspace, threadId: latestStage(prior).threadId };
      }
      if (input.criteria && new Set(input.criteria).size !== input.criteria.length)
        throw new Error("请合并重复的验收项。");
    }
    if (input.action === "create") {
      const root = await this.host.project(input.projectId);
      const ref =
        input.ref?.trim().toUpperCase() || `LOC-${input.requestId.slice(0, 8).toUpperCase()}`;
      if (workspace.tickets.some((t) => t.projectId === input.projectId && t.ref === ref))
        throw new Error("本项目已有相同编号的工单，请从看板打开。");
      const sourceId = input.sourceThreadId;
      if (
        sourceId &&
        workspace.tickets.some(
          (t) => t.sourceThreadId === sourceId || t.stages.some((s) => s.threadId === sourceId),
        )
      )
        throw new Error("此会话已经关联工单。");
      const source = sourceId ? await this.host.thread(sourceId, input.projectId) : undefined;
      if (source) await this.host.assertIdle(source);
      if (
        source &&
        !input.requirements.trim() &&
        !source.messages.some((m) => m.role === "user" && m.text.trim())
      )
        throw new Error("请填写可交接的文字需求。");
      if (!source && !input.requirements.trim()) throw new Error("请填写需求。");
      if (!source && input.start === "ready") throw new Error("待送验需要已有的开发会话。");
      const phase = input.start === "ready" ? "development" : input.start;
      const model = input.start === "ready" && source ? source.modelSelection : input.models[phase];
      const cwd = this.host.cwd(root, source);
      const stage: TicketStage = {
        requestId: input.requestId,
        threadId: input.start === "ready" && source ? source.id : ThreadId.makeUnsafe(randomUUID()),
        phase,
        model,
        createdAt: new Date().toISOString(),
        ...(input.criteria ? { criteria: input.criteria } : {}),
        ...(input.start === "ready" ? { converted: true } : { base: await this.host.head(cwd) }),
      };
      const ticket: WorkTicket = {
        id: input.requestId,
        projectId: input.projectId,
        ref,
        title: input.title,
        requirements: input.requirements.trim(),
        models: input.models,
        revision: 1,
        stages: [stage],
        ...(source ? { sourceThreadId: source.id } : {}),
      };
      if (stage.converted)
        return {
          workspace: await this.save({ workspace: replaceTicket(workspace, ticket) }),
          threadId: stage.threadId,
        };
      await this.host.validateModel(phase, model, cwd);
      return this.launch(
        workspace,
        ticket,
        source,
        makePrompt(ticket, stage, source ? ticketContext(ticket, [source]) : null),
      );
    }
    const ticket = workspace.tickets.find((t) => t.id === input.ticketId);
    if (!ticket || input.revision !== ticket.revision)
      throw new Error("工单已更新，请刷新后重试。");
    if (input.action === "models")
      return {
        workspace: await this.save({
          workspace: replaceTicket(workspace, {
            ...ticket,
            revision: ticket.revision + 1,
            models: input.models,
          }),
        }),
      };
    const last = latestStage(ticket);
    const root = await this.host.project(ticket.projectId);
    const source = await this.host.thread(last.threadId, ticket.projectId);
    if (input.action === "append") {
      if (last.threadId !== input.threadId) throw new Error("请回到工单当前阶段追加需求。");
      await this.host.append(source, input.requestId, input.text);
      return { workspace };
    }
    if (input.action !== "messages") {
      if (!nextPhases(last).includes(input.phase)) throw new Error("当前阶段不能这样交接。");
      await this.host.assertIdle(source);
    }
    const ids = new Set(ticket.stages.map((s) => s.threadId));
    if (ticket.sourceThreadId) ids.add(ticket.sourceThreadId);
    const threads = await Promise.all(
      [...ids].map((id) => (id === source.id ? source : this.host.thread(id, ticket.projectId))),
    );
    const context = ticketContext(ticket, threads);
    if (input.action === "messages") return { workspace, additions: context.additions };
    const cwd = this.host.cwd(root, source);
    // Check the material the user confirmed. Pinning, title changes and asynchronous
    // checkpoint events can advance updatedAt without changing the handoff.
    const handoffVersion = createHash("sha256")
      .update(
        JSON.stringify([
          ticket.id,
          ticket.revision,
          input.phase,
          source.id,
          source.latestTurn?.turnId,
          source.envMode,
          source.branch,
          source.worktreePath,
          cwd,
          context,
        ]),
      )
      .digest("hex");
    const verifyCandidate = async (base?: string) => {
      const snapshot = await this.host.candidate(cwd, base);
      const reviewed = ticket.stages.findLast((s) => s.report);
      if (
        last.phase === "development" &&
        reviewed?.report?.verdict === "fix" &&
        snapshot.candidate === reviewed.candidate
      )
        throw new Error("修复后请先提交新版本，再交付复验。");
      return snapshot;
    };
    if (input.action === "prepare")
      return {
        workspace,
        handoffVersion,
        additions: context.additions,
        ...(input.phase === "review" ? await verifyCandidate(last.base) : {}),
      };
    if (handoffVersion !== input.handoffVersion) throw new Error("会话已更新，请重新核对后交接。");
    if (last.phase !== "review" && !last.converted && source.latestTurn?.state !== "completed")
      throw new Error("请先完成当前阶段的工作。");
    await this.host.validateModel(input.phase, input.model, cwd);
    const review = input.phase === "review";
    const version = review
      ? await verifyCandidate(input.base ?? last.base)
      : { base: last.base, candidate: undefined };
    if (
      review &&
      (!input.criteria?.length || !version.candidate || version.candidate !== input.candidate)
    ) {
      throw new Error("请核对最新候选提交和验收标准。");
    }
    if (review && input.base && version.base !== input.base)
      throw new Error("请使用早于候选版本的基线提交。");
    const stage: TicketStage = {
      requestId: input.requestId,
      threadId: review ? newReviewId() : ThreadId.makeUnsafe(randomUUID()),
      phase: input.phase,
      launch: "pending",
      model: input.model,
      createdAt: new Date().toISOString(),
      ...version,
      ...(review ? { criteria: input.criteria } : {}),
    };
    const diff = version.candidate
      ? await this.host.diff(cwd, version.base, version.candidate)
      : undefined;
    const prompt = makePrompt(ticket, stage, context, diff);
    return this.launch(
      workspace,
      { ...ticket, revision: ticket.revision + 1, stages: [...ticket.stages, stage] },
      source,
      prompt,
    );
  }
  private async launch(
    workspace: TicketWorkspace,
    ticket: WorkTicket,
    source: OrchestrationThread | undefined,
    text: string,
  ) {
    const stage = latestStage(ticket);
    await this.save({ workspace, pending: ticket });
    try {
      await this.host.dispatch(ticket, source, text);
    } catch (error) {
      const recovered = await this.load();
      if (!recovered.tickets.some((t) => latestStage(t).requestId === stage.requestId)) throw error;
      return { workspace: recovered, threadId: stage.threadId };
    }
    return {
      workspace: await this.save({ workspace: replaceTicket(workspace, ticket) }),
      threadId: stage.threadId,
    };
  }
}
