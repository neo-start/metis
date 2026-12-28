import { createHash } from "node:crypto";
import {
  CommandId,
  EventId,
  TICKET_DRAFT_ACTIVITY,
  TicketDraft,
  type OrchestrationThreadShell,
} from "@synara/contracts";
import { Effect, Option, Schema } from "effect";
import type { SpaceAssignmentWorkspacePaths } from "../orchestration/commandInvariants.ts";
import { isTicketProject } from "../tickets/workflow.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { mcpToolResultError, mcpToolResultJson } from "./protocol.ts";
import { errorText } from "./toolInput.ts";
import { WRITE_TOOL_ANNOTATIONS, type ToolEntry } from "./toolRuntime.ts";

const decodeDraft = Schema.decodeUnknownOption(TicketDraft);

export function makeCreateTicketTool({
  requireThreadShell,
  snapshotQuery,
  orchestrationEngine,
  workspacePaths,
}: {
  requireThreadShell: (id: string) => Effect.Effect<OrchestrationThreadShell, unknown>;
  snapshotQuery: Pick<ProjectionSnapshotQueryShape, "getProjectShellById">;
  orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch">;
  workspacePaths: SpaceAssignmentWorkspacePaths;
}): ToolEntry {
  return {
    requiredCapability: "thread:write",
    requiresActiveTurn: true,
    definition: {
      name: "synara_create_ticket",
      description:
        "Draft one local Metis board ticket per user-requested task. Summarize requirements and give distinct, verifiable criteria, one line each. Use synara_list_projects for a named project's exact projectId. Omit to default to this project or let the owner choose in Chats. Start defaults to design. Tell the owner to review the draft above the chat input. Only confirmation there creates the ticket and starts work. Do not rename this chat or launch a thread for a draft.",
      inputSchema: { ...Schema.toJsonSchemaDocument(TicketDraft).schema },
      annotations: {
        ...WRITE_TOOL_ANNOTATIONS,
        title: "Draft a Metis ticket",
        destructiveHint: false,
        idempotentHint: true,
      },
    },
    handler: (args, context) =>
      Effect.gen(function* () {
        const draft = Option.getOrUndefined(decodeDraft(args, { onExcessProperty: "error" }));
        if (!draft)
          return mcpToolResultError(
            "Expected title (1–180), requirements (1–32000), criteria (1–50 nonempty strings, up to 2000 characters each). Optional projectId, ref (1–48) and start (design or development) only.",
          );
        if (
          new Set(draft.criteria).size !== draft.criteria.length ||
          draft.criteria.some((line) => /[\r\n]/.test(line))
        )
          return mcpToolResultError("Use distinct, single-line acceptance criteria.");
        const caller = yield* requireThreadShell(context.callerThreadId);
        const project = Option.getOrUndefined(
          yield* snapshotQuery.getProjectShellById(draft.projectId ?? caller.projectId),
        );
        const projectId = isTicketProject(project, workspacePaths) ? project.id : null;
        if (draft.projectId && !projectId)
          return mcpToolResultError(
            "Unknown code project. Use synara_list_projects or omit projectId.",
          );
        const payload = {
          ...(projectId ? { projectId } : {}),
          ...draft,
          start: draft.start ?? "design",
        };
        // The same proposal in a retried call uses one command receipt and one
        // owner-side creation id. A different proposal in the same turn is independent.
        const id = createHash("sha256")
          .update(JSON.stringify([caller.id, context.callerTurnId, payload]))
          .digest("hex");
        // Command receipts compare both timestamps as part of the original intent.
        const createdAt = caller.latestTurn?.requestedAt ?? caller.createdAt;
        yield* context.assertCallerTurnActive();
        yield* orchestrationEngine.dispatch({
          type: "thread.activity.append",
          requireUnarchived: true,
          threadId: caller.id,
          commandId: CommandId.makeUnsafe(`ticket-draft:${id}`),
          activity: {
            id: EventId.makeUnsafe(id),
            kind: TICKET_DRAFT_ACTIVITY,
            tone: "info",
            summary: payload.title,
            payload,
            turnId: null,
            createdAt,
          },
          createdAt,
        });
        return mcpToolResultJson({
          draftId: id,
          status: "pending_confirmation",
          projectId: payload.projectId ?? null,
          title: payload.title,
          start: payload.start,
        });
      }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(errorText(error))))),
  };
}
