import { randomUUID } from "node:crypto";
import {
  ThreadId,
  isClaudeSdkProviderKind,
  isCodexProviderKind,
  type OrchestrationCommand,
} from "@synara/contracts";

// The persistent provider host may be a separate process. The review namespace
// survives resume without a second connection to the profile's state directory.
const prefix = "ticket-review-";
export const newReviewId = () => ThreadId.makeUnsafe(prefix + randomUUID());
export const isReviewThread = (id: string) => id.startsWith(prefix);
export const canReview = (provider: string) =>
  isClaudeSdkProviderKind(provider) || isCodexProviderKind(provider);
export function allowReviewCommand(command: OrchestrationCommand) {
  if (!("threadId" in command) || !command.threadId || !isReviewThread(command.threadId))
    return true;
  if (
    command.type === "thread.approval.respond" &&
    (command.decision === "accept" || command.decision === "acceptForSession")
  )
    return false;
  if (command.type === "thread.message.edit-and-resend") return false;
  if (
    command.type === "thread.meta.update" &&
    (command.workingDirectory !== undefined ||
      command.worktreePath !== undefined ||
      command.envMode !== undefined)
  )
    return false;
  if ("runtimeMode" in command && command.runtimeMode !== "approval-required") return false;
  if (
    "modelSelection" in command &&
    command.modelSelection &&
    !canReview(command.modelSelection.provider)
  )
    return false;
  if (
    command.type === "thread.turn.start" &&
    (command.enableComputerControl ||
      (command.computerControlMode && command.computerControlMode !== "off") ||
      command.routingMode === "auto")
  )
    return false;
  return true;
}
export const CLAUDE_REVIEW_TOOLS: readonly string[] = ["Read", "Grep", "Glob", "AskUserQuestion"];
export function allowedClaudeReviewTool(tool: string) {
  return CLAUDE_REVIEW_TOOLS.includes(tool);
}
