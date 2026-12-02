import {
  buildPromptThreadTitleFallback,
  isGenericChatThreadTitle,
} from "@synara/shared/chatThreads";
import type { OrchestrationEvent } from "@synara/contracts";

export const FIRST_TURN_TITLE_GENERATED = "thread-title-rename";
export const FIRST_TURN_TITLE_FALLBACK = "thread-title-fallback-rename";

export function isAutomaticThreadTitle(event: OrchestrationEvent, firstPrompt: string): boolean {
  if (event.type === "thread.created") {
    return (
      isGenericChatThreadTitle(event.payload.title) ||
      event.payload.title === buildPromptThreadTitleFallback(firstPrompt)
    );
  }
  return (
    event.type === "thread.meta-updated" &&
    (event.commandId?.startsWith(`server:${FIRST_TURN_TITLE_GENERATED}:`) === true ||
      event.commandId?.startsWith(`server:${FIRST_TURN_TITLE_FALLBACK}:`) === true)
  );
}
