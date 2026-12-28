import { Schema } from "effect";
import {
  EventId,
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";
import { ModelSelection } from "./orchestration";

export const TICKET_PHASES = ["design", "development", "review"] as const;
export const TicketPhase = Schema.Literals(TICKET_PHASES);
export type TicketPhase = typeof TicketPhase.Type;
export const TicketModels = Schema.Struct({
  design: ModelSelection,
  development: ModelSelection,
  review: ModelSelection,
});
export type TicketModels = typeof TicketModels.Type;
const TicketId = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{8,80}$/));
const TicketTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(180));
const TicketRef = TrimmedNonEmptyString.check(Schema.isMaxLength(48));
export const TicketCommit = Schema.String.check(
  Schema.isPattern(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
);
export const TicketCriteria = Schema.Array(
  TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
).check(Schema.isMinLength(1), Schema.isMaxLength(50));
export const TicketDraft = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  ref: Schema.optionalKey(TicketRef),
  title: TicketTitle,
  requirements: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  criteria: TicketCriteria,
  start: Schema.optionalKey(Schema.Literals(["design", "development"])),
});
export const TICKET_DRAFT_ACTIVITY = "ticket.drafted";
export const TICKET_DRAFT_DISMISSED = "ticket.draft.dismissed";
export const TicketDraftActivity = Schema.Struct({
  id: EventId.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
  kind: Schema.Literal(TICKET_DRAFT_ACTIVITY),
  payload: TicketDraft,
});
export type TicketDraftActivity = typeof TicketDraftActivity.Type;
export const TicketCheck = Schema.Struct({
  result: Schema.Literals(["pass", "fail", "blocked"]),
  evidence: TrimmedNonEmptyString.check(Schema.isMaxLength(4000)),
});
export const TicketReport = Schema.Struct({
  turnId: Schema.NullOr(TurnId),
  verdict: Schema.Literals(["passed", "fix", "blocked"]),
  summary: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  checks: Schema.Array(TicketCheck),
});
export type TicketReport = typeof TicketReport.Type;

export const TicketStage = Schema.Struct({
  requestId: TicketId,
  threadId: ThreadId,
  phase: TicketPhase,
  model: ModelSelection,
  createdAt: IsoDateTime,
  candidate: Schema.optional(TicketCommit),
  base: Schema.optional(TicketCommit),
  criteria: Schema.optional(TicketCriteria),
  report: Schema.optional(TicketReport),
  converted: Schema.optional(Schema.Boolean),
  launch: Schema.optional(Schema.Literals(["pending", "started", "failed"])),
});
export type TicketStage = typeof TicketStage.Type;
export const WorkTicket = Schema.Struct({
  id: TicketId,
  requirements: Schema.String.check(Schema.isMaxLength(32000)),
  projectId: ProjectId,
  ref: TicketRef,
  title: TicketTitle,
  sourceThreadId: Schema.optional(ThreadId),
  models: TicketModels,
  stages: Schema.Array(TicketStage).check(Schema.isMinLength(1)),
  revision: NonNegativeInt,
});
export type WorkTicket = typeof WorkTicket.Type;
export const TicketWorkspace = Schema.Struct({
  defaults: TicketModels,
  projects: Schema.Array(Schema.Struct({ projectId: ProjectId, models: TicketModels })),
  tickets: Schema.Array(WorkTicket),
});
export type TicketWorkspace = typeof TicketWorkspace.Type;
const HandoffVersion = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const ExistingTicket = {
  ticketId: TicketId,
  revision: NonNegativeInt,
};
export const TicketOperation = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({
    action: Schema.Literal("defaults"),
    projectId: Schema.NullOr(ProjectId),
    models: Schema.NullOr(TicketModels),
  }),
  Schema.Struct({ action: Schema.Literal("models"), ...ExistingTicket, models: TicketModels }),
  Schema.Struct({ action: Schema.Literal("messages"), ...ExistingTicket }),
  Schema.Struct({
    action: Schema.Literal("append"),
    ...ExistingTicket,
    threadId: ThreadId,
    requestId: TicketId,
    text: TrimmedNonEmptyString.check(Schema.isMaxLength(32000)),
  }),
  Schema.Struct({
    action: Schema.Literal("create"),
    requestId: TicketId,
    projectId: ProjectId,
    ref: Schema.optional(TicketRef),
    title: TicketTitle,
    sourceThreadId: Schema.optional(ThreadId),
    start: Schema.Literals(["design", "development", "ready"]),
    requirements: Schema.String.check(Schema.isMaxLength(32000)),
    criteria: Schema.optional(TicketCriteria),
    models: TicketModels,
  }),
  Schema.Struct({
    action: Schema.Literal("advance"),
    ...ExistingTicket,
    requestId: TicketId,
    phase: TicketPhase,
    model: ModelSelection,
    handoffVersion: HandoffVersion,
    criteria: Schema.optional(TicketCriteria),
    candidate: Schema.optional(TicketCommit),
    base: Schema.optional(TicketCommit),
  }),
  Schema.Struct({ action: Schema.Literal("prepare"), ...ExistingTicket, phase: TicketPhase }),
]);
export type TicketOperation = typeof TicketOperation.Type;
export const TicketResponse = Schema.Struct({
  workspace: TicketWorkspace,
  handoffVersion: Schema.optional(HandoffVersion),
  additions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        threadId: ThreadId,
        text: Schema.String,
        attachments: NonNegativeInt,
      }),
    ),
  ),
  threadId: Schema.optional(ThreadId),
  candidate: Schema.optional(TicketCommit),
  base: Schema.optional(TicketCommit),
});
export type TicketResponse = typeof TicketResponse.Type;
