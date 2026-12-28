import {
  TICKET_DRAFT_ACTIVITY,
  TICKET_DRAFT_DISMISSED,
  TicketDraftActivity,
  type OrchestrationThreadActivity,
  type ThreadId,
  type TicketWorkspace,
} from "@synara/contracts";
import { useMutation } from "@tanstack/react-query";
import { Option, Schema } from "effect";
import { memo, useState } from "react";
import { ListChecksIcon, XIcon } from "~/lib/icons";
import { newCommandId } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { ComposerStackedHeaderFrame } from "../chat/ComposerColumnFrame";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { TicketDialog } from "./TicketDialog";
import { copy } from "./ticketCopy";
import { useTicketProjects } from "./useTickets";

const readDraft = Schema.decodeUnknownOption(TicketDraftActivity);

export const TicketDrafts = memo(function TicketDrafts({
  activities,
  workspace,
  threadId,
}: {
  activities: readonly OrchestrationThreadActivity[];
  workspace: TicketWorkspace;
  threadId: ThreadId;
}) {
  const drafts: TicketDraftActivity[] = [];
  for (const activity of activities) {
    if (
      activity.kind !== TICKET_DRAFT_ACTIVITY ||
      workspace.tickets.some((t) => t.id === activity.id)
    )
      continue;
    const draft = Option.getOrUndefined(readDraft(activity));
    if (draft) drafts.push(draft);
  }
  if (!drafts.length) return null;
  return (
    <ComposerStackedHeaderFrame className="mb-2 max-h-36 overflow-y-auto rounded-xl border border-border bg-background shadow-sm">
      {drafts.map((activity) => (
        <TicketDraftRow
          key={activity.id}
          activity={activity}
          workspace={workspace}
          threadId={threadId}
        />
      ))}
    </ComposerStackedHeaderFrame>
  );
});

function TicketDraftRow({
  activity,
  workspace,
  threadId,
}: {
  activity: TicketDraftActivity;
  workspace: TicketWorkspace;
  threadId: ThreadId;
}) {
  const [open, setOpen] = useState(false);
  const draft = activity.payload;
  const project = useTicketProjects().find((p) => p.id === draft.projectId);
  const dismiss = useMutation({
    mutationFn: () => {
      const createdAt = new Date().toISOString();
      return ensureNativeApi().orchestration.dispatchCommand({
        type: "thread.activity.append",
        requireUnarchived: true,
        threadId,
        commandId: newCommandId(),
        activity: {
          id: activity.id,
          kind: TICKET_DRAFT_DISMISSED,
          summary: copy.dismissDraft,
          tone: "info",
          payload: { title: draft.title },
          turnId: null,
          createdAt,
        },
        createdAt,
      });
    },
    onError: (error) =>
      toastManager.add({ type: "error", title: copy.failed, description: error.message }),
  });
  return (
    <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2 last:border-0">
      <ListChecksIcon aria-hidden className="size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-ui-sm font-medium" title={draft.title}>
          {draft.ref ? `${draft.ref} · ` : ""}
          {draft.title}
        </div>
        <div className="truncate text-ui-xs text-muted-foreground">
          {project?.name ?? copy.selectProject} · {copy.draftChecks(draft.criteria.length)}
        </div>
      </div>
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={dismiss.isPending}
        onClick={() => setOpen(true)}
      >
        {copy.reviewDraft}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        title={copy.dismissDraft}
        aria-label={copy.dismissDraft}
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate()}
      >
        <XIcon />
      </Button>
      {open ? (
        <TicketDialog
          editor={{ kind: "draft", activity }}
          workspace={workspace}
          close={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
