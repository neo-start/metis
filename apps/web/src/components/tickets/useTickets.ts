import type { ThreadId, TicketOperation, TicketWorkspace, WorkTicket } from "@synara/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { useKanbanUiStore } from "~/kanbanUiStore";
import { ensureNativeApi } from "~/nativeApi";
import { serverAuthSessionQueryOptions } from "~/lib/serverReactQuery";
import { isOrdinarySpaceProject } from "~/lib/spaces";
import { useStore } from "~/store";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import type { SidebarThreadSummary } from "~/types";
import { hasUnseenCompletion, isThreadActivelyWorking } from "../Sidebar.logic";
import { toastManager } from "../ui/toast";
import { copy, type TicketColumn } from "./ticketCopy";

const key = ["metis", "tickets"] as const;
export function useTicketProjects() {
  const paths = useWorkspacePathsStore();
  const projects = useStore((s) => s.projects);
  return useMemo(
    () => projects.filter((project) => isOrdinarySpaceProject(project, paths)),
    [paths, projects],
  );
}

export const currentStage = (ticket: WorkTicket) =>
  ticket.stages.findLast((s) => s.launch !== "failed")!;
export function columnOf(ticket: WorkTicket): TicketColumn {
  const stage = ticket.stages.findLast((s) => s.launch !== "failed" && s.launch !== "pending")!;
  const verdict = stage.report?.verdict;
  return verdict === "passed" || verdict === "fix" ? verdict : stage.phase;
}
export function ticketAction(ticket: WorkTicket, thread: SidebarThreadSummary | undefined) {
  const stage = currentStage(ticket);
  if (stage.launch === "pending") return { label: copy.waiting };
  const round = ticket.stages.filter((s) => s.phase === "review" && s.launch !== "failed").length;
  const running =
    thread && (isThreadActivelyWorking(thread) || thread.latestTurn?.state === "running");
  if (!thread || thread.archivedAt) return { label: copy.unavailable };
  if (thread.hasPendingApprovals || thread.hasPendingUserInput)
    return { label: copy.needsInput, attention: true };
  if (running)
    return {
      label:
        stage.phase === "design"
          ? copy.planning
          : stage.phase === "development"
            ? round
              ? copy.repairing
              : copy.coding
            : copy.reviewing,
    };
  if (stage.phase === "review") {
    switch (stage.report?.verdict) {
      case "fix":
        return {
          label: copy.failedChecks(stage.report.checks.filter((c) => c.result === "fail").length),
          attention: true,
          next: "development" as const,
          action: copy.needsFix,
        };
      case "passed": {
        const followUp =
          !!thread.latestHumanMessageAt && thread.latestHumanMessageAt > stage.createdAt;
        return {
          label: followUp
            ? copy.followUp
            : [copy.round(round), stage.candidate?.slice(0, 8)].filter(Boolean).join(" · "),
          attention: followUp,
          next: "development" as const,
          action: copy.newVersion,
        };
      }
      case "blocked":
        return {
          label: copy.checks.blocked,
          attention: true,
          next: "review" as const,
          action: copy.recheck,
        };
      default:
        return { label: copy.reviewing };
    }
  }
  if (!stage.converted && thread.latestTurn?.state !== "completed")
    return thread.latestTurn || thread.session?.status === "error"
      ? { label: copy.interrupted, attention: true }
      : { label: copy.waiting };
  return stage.phase === "design"
    ? { label: copy.plan, attention: true, next: "development" as const, action: copy.accept }
    : {
        label: round ? copy.resend : copy.send,
        attention: true,
        next: "review" as const,
        action: round ? copy.redeliver : copy.deliver,
      };
}

export function stageNotice(thread: SidebarThreadSummary | undefined) {
  if (!thread || thread.archivedAt) return;
  if (thread.hasPendingApprovals || thread.hasPendingUserInput) return copy.needsInput;
  if (
    thread.session?.status === "error" &&
    (!thread.lastVisitedAt || thread.lastVisitedAt < thread.session.updatedAt)
  )
    return copy.interrupted;
  if (hasUnseenCompletion(thread)) return copy.unread;
}

function indexWorkspace(workspace: TicketWorkspace) {
  const byThread = new Map<ThreadId, WorkTicket>();
  for (const ticket of workspace.tickets) {
    if (ticket.sourceThreadId) byThread.set(ticket.sourceThreadId, ticket);
    for (const stage of ticket.stages) byThread.set(stage.threadId, ticket);
  }
  return { workspace, byThread };
}
export function useTickets(poll = false) {
  const auth = useQuery(serverAuthSessionQueryOptions());
  const owner = auth.data?.authenticated === true && auth.data.role === "owner";
  const query = useQuery({
    queryKey: key,
    enabled: owner,
    queryFn: async () => (await ensureNativeApi().tickets({ action: "list" })).workspace,
    staleTime: 5000,
    retry: false,
    refetchInterval: poll
      ? (q) =>
          q.state.data?.tickets.some((t) => {
            const stage = currentStage(t);
            return stage.launch === "pending" || (stage.phase === "review" && !stage.report);
          })
            ? 3000
            : 30000
      : false,
    select: indexWorkspace,
  });
  return {
    owner,
    workspace: owner ? query.data?.workspace : undefined,
    byThread: owner ? query.data?.byThread : undefined,
    error: query.error,
    refetch: query.refetch,
  };
}
export function useTicketMutation(close: () => void) {
  const client = useQueryClient();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: async (input: TicketOperation) => ensureNativeApi().tickets(input),
    onSuccess: async ({ workspace, threadId }, input) => {
      await client.cancelQueries({ queryKey: key });
      client.setQueryData(key, workspace);
      if (input.action === "append") {
        const drafts = { ...useKanbanUiStore.getState().ticketDrafts };
        delete drafts[input.ticketId];
        useKanbanUiStore.setState({ ticketDrafts: drafts });
        toastManager.add({ type: "success", title: copy.recorded });
      }
      close();
      if (threadId) {
        if (!useStore.getState().sidebarThreadSummaryById[threadId]) {
          const snapshot = await ensureNativeApi().orchestration.getShellSnapshot();
          useStore.getState().syncServerShellSnapshot(snapshot);
        }
        await navigate({ to: "/$threadId", params: { threadId } });
      }
    },
    onError: (error) => {
      void client.invalidateQueries({ queryKey: key });
      toastManager.add({ type: "error", title: copy.failed, description: error.message });
    },
  });
}

export function useTicketThreads(
  threads: readonly SidebarThreadSummary[],
  filter: keyof typeof copy.filter,
) {
  const { byThread, owner } = useTickets(true);
  return useMemo(() => {
    const historyNotices = new Set<ThreadId>();
    if (!byThread?.size) return { rows: threads, byThread, owner, historyNotices };
    const rows = threads.flatMap((thread) => {
      const ticket = byThread.get(thread.id);
      if (!ticket) return filter === "tickets" ? [] : [thread];
      if (filter === "ordinary") return [];
      const current = currentStage(ticket).threadId;
      if (current !== thread.id) {
        if (stageNotice(thread)) historyNotices.add(current);
        return [];
      }
      return [{ ...thread, title: `${ticket.ref} · ${ticket.title}` }];
    });
    return { rows, byThread, owner, historyNotices };
  }, [threads, byThread, filter, owner]);
}
