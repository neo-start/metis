import {
  DndContext,
  DragOverlay,
  PointerSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { ProjectId, TicketWorkspace, WorkTicket } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useKanbanUiStore } from "~/kanbanUiStore";
import { FilterIcon, MessageCircleIcon, PlusIcon } from "~/lib/icons";
import { formatRelativeTime } from "~/lib/relativeTime";
import { cn } from "~/lib/utils";
import { useStore } from "~/store";
import type { SidebarThreadSummary } from "~/types";
import { ProviderIcon } from "../ProviderIcon";
import { RAISED_SURFACE_CHROME_CLASS_NAME } from "../chat/composerPickerStyles";
import { KanbanTaskProjectPicker } from "../kanban/KanbanTaskProjectPicker";
import { Button } from "../ui/button";
import { SearchInput } from "../ui/search-input";
import { TicketBadge } from "./TicketBadge";
import type { TicketEditor } from "./TicketDialog";
import { copy, type TicketColumn } from "./ticketCopy";
import { columnOf, currentStage, ticketAction } from "./useTickets";

const columns = Object.keys(copy.states) as TicketColumn[];
type Card = {
  ticket: WorkTicket;
  thread: SidebarThreadSummary | undefined;
  project?: string | undefined;
  action: ReturnType<typeof ticketAction>;
};

function CardContent({ card }: { card: Card }) {
  const { ticket, thread, project, action } = card;
  const stage = currentStage(ticket);
  return (
    <>
      <span className="flex items-center gap-1.5 text-ui-xs text-muted-foreground">
        <span className="truncate font-mono">{ticket.ref}</span>
        <span className="min-w-0 flex-1 truncate">{project}</span>
        <MessageCircleIcon className="size-3.5 opacity-0 transition-opacity duration-200 ease-out group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none" />
        <ProviderIcon
          provider={thread?.modelSelection.provider ?? stage.model.provider}
          className="size-3.5 shrink-0"
          fallback={null}
        />
      </span>
      <span className="line-clamp-3 break-words text-ui font-medium leading-relaxed">
        {ticket.title}
      </span>
      {stage.report && stage.report.verdict !== "passed" ? (
        <span className="line-clamp-2 break-words text-ui-sm text-muted-foreground">
          {stage.report.summary}
        </span>
      ) : null}
      <span className="flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
        <span
          className={cn(
            "flex-1 truncate",
            action.attention && "text-primary",
            stage.report?.verdict === "fix" && "text-destructive",
          )}
        >
          {ticket.stages.at(-1)?.launch === "failed" ? copy.startFailed : action.label}
        </span>
        <span className="shrink-0">{formatRelativeTime(thread?.updatedAt ?? stage.createdAt)}</span>
      </span>
    </>
  );
}
const cardClass = cn(
  "group flex w-full min-w-0 shrink-0 flex-col gap-2 rounded-lg border border-border/70 bg-background p-3 text-left shadow-xs",
  RAISED_SURFACE_CHROME_CLASS_NAME,
);
function TicketCard({ card, open }: { card: Card; open: () => void }) {
  const { listeners, attributes, setNodeRef, isDragging } = useDraggable({
    id: card.ticket.id,
    disabled: !card.action.next,
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      {...(card.action.next ? { ...listeners, ...attributes } : {})}
      className={cn(
        cardClass,
        "cursor-pointer transition-colors duration-200 ease-out hover:border-foreground/25 focus-visible:outline-2 focus-visible:outline-ring active:bg-muted motion-reduce:transition-none",
        isDragging && "opacity-40",
      )}
      onClick={open}
      aria-label={`${copy.open} · ${card.ticket.ref} ${card.ticket.title} · ${card.action.label}`}
    >
      <CardContent card={card} />
    </button>
  );
}

function Column({
  column,
  count,
  children,
  add,
  allowed,
}: {
  column: TicketColumn;
  count: number;
  children: ReactNode;
  add: (phase: "design" | "development") => void;
  allowed: boolean;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: column, disabled: !allowed });
  return (
    <section
      ref={setNodeRef}
      className={cn(
        "flex min-h-0 min-w-0 flex-col rounded-xl bg-muted/60 p-2",
        isOver && allowed && "ring-1 ring-primary",
      )}
    >
      <div className="flex h-8 shrink-0 items-center gap-2 px-1 pb-1 leading-none">
        <TicketBadge column={column} heading />
        <span className="flex-1 text-ui-sm text-muted-foreground tabular-nums [text-box:trim-both_cap_alphabetic]">
          {count}
        </span>
        {column === "design" || column === "development" ? (
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={() => add(column)}
            aria-label={copy.starts[column]}
          >
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      <div
        data-ticket-column
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-0.5 py-1"
      >
        {children}
      </div>
    </section>
  );
}

export function TicketBoard({
  workspace,
  projectId,
  edit,
}: {
  workspace: TicketWorkspace;
  projectId: ProjectId | null;
  edit: (editor: TicketEditor) => void;
}) {
  const navigate = useNavigate();
  const projects = useStore((s) => s.projects).filter((p) => p.kind === "project");
  const threads = useStore((s) => s.sidebarThreadSummaryById);
  const [drag, setDrag] = useState<Card | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const suppressClick = useRef(false);
  const board = useRef<HTMLDivElement>(null);
  const [search, setSearch] = useState(() => useKanbanUiStore.getState().ticketView.search);
  const [attention, setAttention] = useState(
    () => useKanbanUiStore.getState().ticketView.attention,
  );
  useLayoutEffect(() => {
    const node = board.current;
    const view = useKanbanUiStore.getState().ticketView;
    if (!node) return;
    const lists = Array.from(node.querySelectorAll<HTMLElement>("[data-ticket-column]"));
    if (view.projectId === projectId) {
      node.scrollLeft = view.left;
      lists.forEach((list, i) => {
        list.scrollTop = view.tops[i] ?? 0;
      });
    }
    return () => {
      useKanbanUiStore.setState({
        ticketView: {
          ...useKanbanUiStore.getState().ticketView,
          projectId,
          left: node.scrollLeft,
          tops: lists.map((list) => list.scrollTop),
        },
      });
    };
  }, [projectId]);
  const visible = workspace.tickets
    .flatMap((ticket): Card[] => {
      const project = projects.find((p) => p.id === ticket.projectId);
      if (!project || (projectId && projectId !== ticket.projectId)) return [];
      const thread = threads[currentStage(ticket).threadId];
      const action = ticketAction(ticket, thread);
      if (
        thread?.archivedAt ||
        (attention && !action.attention) ||
        !`${ticket.ref} ${ticket.title}`.toLowerCase().includes(search.trim().toLowerCase())
      )
        return [];
      return [{ ticket, thread, project: projectId ? undefined : project.name, action }];
    })
    .toSorted((a, b) =>
      (b.thread?.updatedAt ?? currentStage(b.ticket).createdAt).localeCompare(
        a.thread?.updatedAt ?? currentStage(a.ticket).createdAt,
      ),
    );
  const endDrag = () => {
    setDrag(null);
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 pt-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant={!projectId ? "secondary" : "ghost"}
          size="sm"
          onClick={() => void navigate({ to: "/kanban" })}
        >
          {copy.all}
        </Button>
        {projects.length ? (
          <KanbanTaskProjectPicker
            placeholder={copy.selectProject}
            projectOptions={projects}
            selectedProjectId={projectId}
            onProjectIdChange={(id) =>
              void navigate({ to: "/kanban/$projectId", params: { projectId: id } })
            }
          />
        ) : null}
        <div className="ml-auto w-52 max-w-full">
          <SearchInput
            type="search"
            placeholder={copy.search}
            aria-label={copy.search}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              useKanbanUiStore.setState({
                ticketView: { ...useKanbanUiStore.getState().ticketView, search: e.target.value },
              });
            }}
          />
        </div>
        <Button
          size="sm"
          variant={attention ? "secondary" : "outline"}
          aria-pressed={attention}
          onClick={() => {
            setAttention(!attention);
            useKanbanUiStore.setState({
              ticketView: { ...useKanbanUiStore.getState().ticketView, attention: !attention },
            });
          }}
        >
          <FilterIcon />
          {copy.attention}
        </Button>
      </div>
      <DndContext
        sensors={sensors}
        collisionDetection={pointerWithin}
        onDragStart={({ active }) => {
          suppressClick.current = true;
          setDrag(visible.find((c) => c.ticket.id === active.id) ?? null);
        }}
        onDragCancel={endDrag}
        onDragEnd={({ over }) => {
          if (drag && drag.action.next && drag.action.action && over?.id === drag.action.next)
            edit({
              kind: "advance",
              ticket: drag.ticket,
              phase: drag.action.next,
              label: drag.action.action,
            });
          endDrag();
        }}
      >
        <div
          ref={board}
          className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] grid-cols-[repeat(5,minmax(13rem,1fr))] gap-2.5 overflow-x-auto p-0.5"
        >
          {columns.map((column) => {
            const cards = visible.filter((c) => columnOf(c.ticket) === column);
            return (
              <Column
                key={column}
                column={column}
                count={cards.length}
                allowed={drag?.action.next === column}
                add={(start) => edit({ kind: "create", projectId, start })}
              >
                {cards.length ? (
                  cards.map((card) => (
                    <TicketCard
                      key={card.ticket.id}
                      card={card}
                      open={() => {
                        if (!suppressClick.current)
                          void navigate({
                            to: "/$threadId",
                            params: { threadId: currentStage(card.ticket).threadId },
                          });
                      }}
                    />
                  ))
                ) : (
                  <div className="rounded-lg border border-dashed border-border p-4 text-center text-ui-sm text-muted-foreground">
                    {search || attention ? copy.noMatch : copy.empty}
                  </div>
                )}
              </Column>
            );
          })}
        </div>
        <DragOverlay dropAnimation={null}>
          {drag ? (
            <div className={cardClass}>
              <CardContent card={drag} />
            </div>
          ) : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}
