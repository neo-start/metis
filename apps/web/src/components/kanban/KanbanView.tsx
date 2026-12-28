// FILE: KanbanView.tsx
// Purpose: Kanban control-center page shell — header chrome plus the nested
//          overview (all projects) / single-project board navigation.
// Layer: Kanban route surface
// Exports: KanbanView (default)

import { useTickets } from "../tickets/useTickets";
import { TicketBoard } from "../tickets/TicketBoard";
import { TicketDialog, type TicketEditor } from "../tickets/TicketDialog";
import { copy } from "../tickets/ticketCopy";
import { useKanbanUiStore } from "~/kanbanUiStore";
import type { ProjectId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useMemo, useState } from "react";

import { SidebarHeaderNavigationControls } from "~/components/SidebarHeaderNavigationControls";
import { Button } from "~/components/ui/button";
import { Kbd, KbdGroup } from "~/components/ui/kbd";
import { RouteInsetSurface } from "../RouteInsetSurface";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  useDesktopTopBarTrafficLightGutterClassName,
  useDesktopTopBarWindowControlsGutterClassName,
} from "~/hooks/useDesktopTopBarGutter";
import { useNowMs } from "~/hooks/useNowMs";
import { useThreadPullRequests } from "~/hooks/useThreadPullRequests";
import { splitShortcutLabel } from "~/keybindings";
import { ArrowLeftIcon, PlusIcon, SettingsIcon } from "~/lib/icons";
import { cn, isMacNavigatorPlatform } from "~/lib/utils";

// Kanban-scoped "Create task" shortcut: ⌘⌥T on macOS, Ctrl+Alt+T elsewhere —
// matching the app's mod convention (meta on mac, ctrl otherwise) and the ⌘⌥
// "create new X" family. Matched on event.code so it survives Alt remapping the
// produced character on some layouts.
const NEW_TASK_SHORTCUT_LABEL = isMacNavigatorPlatform() ? "⌥⌘T" : "Ctrl+Alt+T";
const NEW_TASK_SHORTCUT_PARTS = splitShortcutLabel(NEW_TASK_SHORTCUT_LABEL);

function isNewTaskShortcut(event: KeyboardEvent): boolean {
  if (event.code !== "KeyT" || event.repeat || event.shiftKey || !event.altKey) {
    return false;
  }
  return isMacNavigatorPlatform()
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}
import { useStore } from "../../store";
import {
  CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
  CHAT_SURFACE_HEADER_HEIGHT_CLASS,
  CHAT_SURFACE_HEADER_PADDING_X_CLASS,
} from "../chat/chatHeaderControls";
import { CHAT_BACKGROUND_CLASS_NAME } from "../chat/composerPickerStyles";
import { KanbanNewTaskDialog } from "./KanbanNewTaskDialog";
import { KanbanOverview } from "./KanbanOverview";
import { KanbanProjectBoardView } from "./KanbanProjectBoardView";
import { useKanbanBoard } from "./useKanbanBoard";
import { useKanbanCardContextMenu } from "./useKanbanCardContextMenu";
import { overviewVisibleKanbanCards, type KanbanCard } from "./kanban.logic";
import {
  attentionKanbanBoard,
  KanbanDeliveryProvider,
  useKanbanDelivery,
} from "./KanbanDeliveryContext";

export default function KanbanView({ projectId }: { projectId: string | null }) {
  const navigate = useNavigate();
  const board = useKanbanBoard();
  const tickets = useTickets();
  const [editor, setEditor] = useState<TicketEditor | null>(null);
  const mode = useKanbanUiStore((s) => s.boardMode);
  const flow = tickets.owner && mode === "tickets";
  const [attentionOnly, setAttentionOnly] = useState(false);
  const deliveryThreadIds = useMemo(
    () =>
      board.projects.flatMap((project) =>
        [...project.draft, ...project.inProgress, ...project.done].flatMap((card) =>
          card.thread?.lastKnownPr && !card.isTerminal ? [card.threadId] : [],
        ),
      ),
    [board.projects],
  );
  const delivery = useKanbanDelivery(flow ? [] : deliveryThreadIds);
  const attentionBoard = useMemo(
    () => attentionKanbanBoard(board, delivery.states),
    [board, delivery.states],
  );
  const visibleBoard = !flow && attentionOnly ? attentionBoard : board;
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const desktopTopBarTrafficLightGutterClassName = useDesktopTopBarTrafficLightGutterClassName();
  const desktopTopBarWindowControlsGutterClassName =
    useDesktopTopBarWindowControlsGutterClassName();

  const projectBoard =
    projectId === null
      ? null
      : (visibleBoard.projects.find((candidate) => candidate.projectId === projectId) ?? null);
  const attentionCount =
    projectId === null
      ? attentionBoard.totalCount
      : (attentionBoard.projects.find((project) => project.projectId === projectId)?.totalCount ??
        0);
  const hasActiveCardWork = board.projects.some((project) =>
    project.inProgress.some((card) => card.activeWorkStartedAt !== null),
  );
  const nowMs = useNowMs(hasActiveCardWork);

  // PR badges resolve like the sidebar's: live git status per checkout validates the
  // persisted PR instead of trusting stale lastKnownPr metadata. Scoped to the cards the
  // current surface renders (one board, or each overview column's capped list).
  const allProjects = useStore((state) => state.projects);
  const projectCwdById = useMemo(
    () => new Map(allProjects.map((project) => [project.id, project.cwd] as const)),
    [allProjects],
  );
  const renderedCardThreads = useMemo(() => {
    if (flow) return [];
    const cards = projectBoard
      ? [...projectBoard.inProgress, ...projectBoard.draft, ...projectBoard.done]
      : visibleBoard.projects.flatMap(
          (candidate) => overviewVisibleKanbanCards(candidate).visibleCards,
        );
    return cards.flatMap((card) => (card.thread ? [card.thread] : []));
  }, [flow, visibleBoard.projects, projectBoard]);
  const prByThreadId = useThreadPullRequests({
    threads: renderedCardThreads,
    projectCwdById,
  });

  const [newTaskDialog, setNewTaskDialog] = useState<{
    key: number;
    projectId: ProjectId | null;
    sendAsDraft: boolean;
  } | null>(null);
  const handleNewTask = (
    targetProjectId: ProjectId | null,
    options?: { sendAsDraft?: boolean },
  ) => {
    setNewTaskDialog({
      key: Date.now(),
      projectId: targetProjectId,
      sendAsDraft: options?.sendAsDraft ?? false,
    });
  };
  const projectBoardId = projectBoard?.projectId ?? null;
  const handleNewTaskInProjectBoard = () => {
    if (flow) {
      if (tickets.workspace) setEditor({ kind: "create", projectId: projectBoardId });
      return;
    }
    handleNewTask(projectBoardId);
  };
  // The Draft column's "+" implies "add a card here" — seed the dialog's
  // "Send as draft" toggle so the task parks in Draft instead of dispatching.
  const handleNewDraftInProjectBoard = () => {
    handleNewTask(projectBoardId, { sendAsDraft: true });
  };
  const newTaskProjectOptions = board.projects.map((project) => ({
    id: project.projectId,
    name: project.projectName,
  }));

  // Use the current board without remounting an open editor or losing its draft.
  const onNewTaskShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (!isNewTaskShortcut(event) || newTaskDialog || editor || !newTaskProjectOptions.length)
      return;
    event.preventDefault();
    handleNewTaskInProjectBoard();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onNewTaskShortcut(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  useEffect(() => {
    // Unknown/stale project id (deleted project, old link): fall back to the overview
    // instead of a blank board — but only once hydration can tell stale from loading.
    if (projectId !== null && projectBoard === null && threadsHydrated) {
      void navigate({ to: "/kanban", replace: true });
    }
  }, [navigate, projectBoard, projectId, threadsHydrated]);

  const handleOpenCard = (card: KanbanCard) => {
    void navigate({ to: "/$threadId", params: { threadId: card.threadId } });
  };

  const { onCardContextMenu, renameDialog } = useKanbanCardContextMenu();

  const handleOpenProject = (targetProjectId: ProjectId) => {
    void navigate({ to: "/kanban/$projectId", params: { projectId: targetProjectId } });
  };

  const handleBackToOverview = () => {
    void navigate({ to: "/kanban" });
  };

  return (
    <RouteInsetSurface>
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          CHAT_BACKGROUND_CLASS_NAME,
        )}
      >
        <header
          className={cn(
            CHAT_SURFACE_HEADER_DIVIDER_CLASS_NAME,
            CHAT_SURFACE_HEADER_PADDING_X_CLASS,
            "drag-region",
            desktopTopBarTrafficLightGutterClassName,
            desktopTopBarWindowControlsGutterClassName,
          )}
        >
          <div className={cn("flex items-center gap-2 sm:gap-3", CHAT_SURFACE_HEADER_HEIGHT_CLASS)}>
            <SidebarHeaderNavigationControls />
            <div className="flex min-w-0 flex-1 items-center gap-2 [-webkit-app-region:no-drag]">
              {projectBoard ? (
                <Button
                  size="icon-xs"
                  variant="ghost"
                  onClick={handleBackToOverview}
                  aria-label="Back to all projects"
                >
                  <ArrowLeftIcon className="size-3.5" />
                </Button>
              ) : null}
              <h2 className="max-w-[clamp(16rem,50vw,40rem)] truncate text-ui-lg font-medium text-foreground">
                {projectBoard ? projectBoard.projectName : flow ? copy.board : "Kanban"}
              </h2>
              <span className="shrink-0 text-ui leading-snug text-muted-foreground/70">
                {flow ? (
                  copy.count(
                    tickets.workspace?.tickets.filter(
                      (t) => !projectId || t.projectId === projectId,
                    ).length ?? 0,
                  )
                ) : (
                  <>{projectBoard ? projectBoard.totalCount : board.totalCount} tasks</>
                )}
              </span>
              {flow ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto"
                  aria-label={copy.settings}
                  title={copy.settings}
                  disabled={!tickets.workspace}
                  onClick={() => setEditor({ kind: "settings", projectId: projectBoardId })}
                >
                  <SettingsIcon />
                </Button>
              ) : null}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="sm"
                      variant={flow ? "default" : "chrome"}
                      className={cn(!flow && "ml-auto", "shrink-0 gap-1.5")}
                      disabled={flow ? !tickets.workspace : newTaskProjectOptions.length === 0}
                      onClick={handleNewTaskInProjectBoard}
                    >
                      <PlusIcon className="size-3.5" />
                      {flow ? copy.create : "New task"}
                    </Button>
                  }
                />
                <TooltipPopup side="bottom">
                  <span className="flex items-center gap-2">
                    {flow ? copy.create : "New task"}
                    <KbdGroup>
                      {NEW_TASK_SHORTCUT_PARTS.map((part) => (
                        <Kbd key={part}>{part}</Kbd>
                      ))}
                    </KbdGroup>
                  </span>
                </TooltipPopup>
              </Tooltip>
            </div>
          </div>
        </header>

        {tickets.owner ? (
          <div className="flex gap-1 px-4 pt-3">
            {(["tickets", "runtime"] as const).map((value) => (
              <Button
                key={value}
                variant={value === mode ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={value === mode}
                onClick={() => useKanbanUiStore.setState({ boardMode: value })}
              >
                {value === "tickets" ? copy.progress : copy.runtime}
              </Button>
            ))}
          </div>
        ) : null}
        {flow ? (
          tickets.workspace ? (
            <TicketBoard
              workspace={tickets.workspace}
              projectId={projectBoardId}
              edit={setEditor}
            />
          ) : (
            <div className="p-5 text-ui text-muted-foreground">
              {tickets.error ? (
                <>
                  {tickets.error.message}{" "}
                  <Button size="sm" onClick={() => void tickets.refetch()}>
                    {copy.retry}
                  </Button>
                </>
              ) : (
                copy.loading
              )}
            </div>
          )
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
              <Button
                size="sm"
                variant={attentionOnly ? "outline" : "secondary"}
                aria-pressed={!attentionOnly}
                onClick={() => setAttentionOnly(false)}
              >
                All tasks
              </Button>
              <Button
                size="sm"
                variant={attentionOnly ? "secondary" : "outline"}
                aria-pressed={attentionOnly}
                onClick={() => setAttentionOnly(true)}
              >
                Needs attention{attentionCount > 0 ? ` · ${attentionCount}` : ""}
              </Button>
              <span className="min-w-0 text-ui-sm text-muted-foreground" role="status">
                {delivery.error
                  ? "Delivery status could not refresh"
                  : delivery.loading
                    ? "Checking delivery status…"
                    : delivery.unconfirmed
                      ? "Some delivery checks are pending or out of date"
                      : "Run status and PR delivery are shown separately"}
              </span>
            </div>

            <KanbanDeliveryProvider value={delivery}>
              <div className="min-h-0 min-w-0 flex-1 pt-3">
                {attentionOnly &&
                (projectBoard ? projectBoard.totalCount : visibleBoard.totalCount) === 0 ? (
                  <div className="flex h-full items-center justify-center px-6">
                    <p className="max-w-sm text-center text-ui text-muted-foreground">
                      {delivery.loading
                        ? "Checking for tasks that need attention…"
                        : delivery.error
                          ? "PR delivery status is unavailable. Reconnect to check for delivery issues."
                          : delivery.unconfirmed
                            ? "No confirmed attention items. Some PR delivery checks are still pending or out of date."
                            : "No tasks currently need attention. Delivery checks update automatically."}
                    </p>
                  </div>
                ) : projectBoard ? (
                  <KanbanProjectBoardView
                    board={projectBoard}
                    onOpenCard={handleOpenCard}
                    onCardContextMenu={onCardContextMenu}
                    onNewTask={handleNewDraftInProjectBoard}
                    prByThreadId={prByThreadId}
                    nowMs={nowMs}
                  />
                ) : (
                  <KanbanOverview
                    board={visibleBoard}
                    onOpenProject={handleOpenProject}
                    onOpenCard={handleOpenCard}
                    onCardContextMenu={onCardContextMenu}
                    onNewTask={handleNewTask}
                    prByThreadId={prByThreadId}
                    nowMs={nowMs}
                  />
                )}
              </div>
            </KanbanDeliveryProvider>
          </>
        )}
        {editor && tickets.workspace ? (
          <TicketDialog
            editor={editor}
            workspace={tickets.workspace}
            close={() => setEditor(null)}
          />
        ) : null}
      </div>

      {newTaskDialog ? (
        <KanbanNewTaskDialog
          key={newTaskDialog.key}
          onOpenChange={(open) => {
            if (!open) {
              setNewTaskDialog(null);
            }
          }}
          projectOptions={newTaskProjectOptions}
          initialProjectId={newTaskDialog.projectId}
          initialSendAsDraft={newTaskDialog.sendAsDraft}
        />
      ) : null}
      {renameDialog}
    </RouteInsetSurface>
  );
}
