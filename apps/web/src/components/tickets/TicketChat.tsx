import {
  TICKET_PHASES,
  type ThreadId,
  type TicketWorkspace,
  type WorkTicket,
} from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useKanbanUiStore } from "~/kanbanUiStore";
import { ArrowLeftIcon, ArrowRightIcon, SettingsIcon, ListChecksIcon } from "~/lib/icons";
import { useStore } from "~/store";
import type { Thread } from "~/types";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogPopup,
} from "../ui/dialog";
import { TicketBadge } from "./TicketBadge";
import { TicketDialog, type TicketEditor } from "./TicketDialog";
import { copy } from "./ticketCopy";
import { columnOf, currentStage, ticketAction, stageNotice } from "./useTickets";

function StageNotice({ threadId }: { threadId: ThreadId }) {
  const notice = useStore((s) => stageNotice(s.sidebarThreadSummaryById[threadId]));
  return notice ? <span className="text-ui-xs text-primary">{notice}</span> : null;
}

export function ConvertTicket({
  source,
  workspace,
}: {
  source: Thread;
  workspace: TicketWorkspace;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="chrome-outline" size="xs" onClick={() => setOpen(true)}>
        {copy.convert}
      </Button>
      {open ? (
        <TicketDialog
          editor={{ kind: "create", projectId: source.projectId, source }}
          workspace={workspace}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

export function TicketChat({
  ticket,
  workspace,
  threadId,
  go,
}: {
  ticket: WorkTicket;
  workspace: TicketWorkspace;
  threadId: ThreadId;
  go: (threadId: ThreadId) => void;
}) {
  const navigate = useNavigate();
  const [editor, setEditor] = useState<TicketEditor | null>(null);
  const [history, setHistory] = useState(false);
  const current = currentStage(ticket);
  const live = useStore((s) => s.sidebarThreadSummaryById[current.threadId]);
  const action = ticketAction(ticket, live);
  const active = current.threadId === threadId;
  const source = ticket.sourceThreadId;
  const showSource = source && !ticket.stages.some((s) => s.threadId === source);
  const back = () => {
    const { ticketView } = useKanbanUiStore.getState();
    useKanbanUiStore.setState({ boardMode: "tickets" });
    if (ticketView.projectId === ticket.projectId)
      void navigate({ to: "/kanban/$projectId", params: { projectId: ticket.projectId } });
    else void navigate({ to: "/kanban" });
  };
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-ui-sm">
      <Button size="xs" variant="ghost" title={copy.back} aria-label={copy.back} onClick={back}>
        <ArrowLeftIcon />
        <span className="hidden lg:inline">{copy.back}</span>
      </Button>
      <span className="max-w-40 truncate font-mono text-ui-xs text-muted-foreground">
        {ticket.ref}
      </span>
      <TicketBadge column={columnOf(ticket)} />
      <span className="hidden shrink-0 text-ui-xs text-muted-foreground xl:inline">
        {ticket.stages.at(-1)?.launch === "failed"
          ? copy.startFailed
          : active
            ? action.label
            : copy.historical}
      </span>
      <div
        role="group"
        aria-label={copy.history}
        className="hidden items-center gap-0.5 rounded-lg bg-muted/60 p-0.5 md:flex"
      >
        {TICKET_PHASES.map((phase) => {
          const selected = ticket.stages.find((s) => s.threadId === threadId && s.phase === phase);
          const last = ticket.stages.findLast((s) => s.phase === phase && s.launch !== "failed");
          return (
            <Button
              key={phase}
              size="xs"
              variant={selected ? "secondary" : "ghost"}
              aria-pressed={!!selected}
              disabled={!last}
              onClick={() => {
                if (last) go(last.threadId);
              }}
            >
              {copy.phases[phase]}
            </Button>
          );
        })}
      </div>
      <span className="flex-1" />
      {active ? (
        <Button variant="outline" size="xs" onClick={() => setEditor({ kind: "append", ticket })}>
          {copy.append}
        </Button>
      ) : null}
      <Button variant="ghost" size="xs" onClick={() => setHistory(true)}>
        <ListChecksIcon />
        {current.report ? copy.details : copy.history}
      </Button>
      <Button
        variant="ghost"
        size="icon-xs"
        title={copy.models}
        aria-label={copy.models}
        onClick={() => setEditor({ kind: "models", ticket })}
      >
        <SettingsIcon />
      </Button>
      {active ? (
        <>
          {current.report?.verdict === "blocked" ? (
            <Button
              size="xs"
              variant="outline"
              onClick={() =>
                setEditor({ kind: "advance", ticket, phase: "development", label: copy.fix })
              }
            >
              {copy.fix}
            </Button>
          ) : null}
          {action.next && action.action ? (
            <Button
              size="xs"
              onClick={() => {
                if (action.next && action.action)
                  setEditor({ kind: "advance", ticket, phase: action.next, label: action.action });
              }}
            >
              {action.action}
              <ArrowRightIcon />
            </Button>
          ) : null}
        </>
      ) : (
        <Button size="xs" onClick={() => go(current.threadId)} title={copy.originHint}>
          {copy.current}
          <ArrowRightIcon />
        </Button>
      )}
      {editor ? (
        <TicketDialog editor={editor} workspace={workspace} close={() => setEditor(null)} />
      ) : null}
      {history ? (
        <Dialog open onOpenChange={setHistory}>
          <DialogPopup className="max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                {ticket.ref} · {ticket.title}
              </DialogTitle>
              <DialogDescription>{copy.scope}</DialogDescription>
            </DialogHeader>
            <DialogPanel className="grid gap-3 text-ui-sm">
              {ticket.stages.toReversed().map((stage) => {
                const report = stage.report;
                const round = ticket.stages
                  .slice(0, ticket.stages.indexOf(stage) + 1)
                  .filter((s) => s.phase === "review" && s.launch !== "failed").length;
                return (
                  <section
                    key={stage.requestId}
                    className="min-w-0 rounded-lg border border-border p-3"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <strong>
                        {copy.phases[stage.phase]}{" "}
                        {stage.launch === "failed"
                          ? copy.startFailed
                          : stage.phase === "review"
                            ? copy.round(round)
                            : null}
                      </strong>
                      {report ? (
                        <TicketBadge
                          column={report.verdict === "blocked" ? "review" : report.verdict}
                        />
                      ) : null}
                      <span className="text-muted-foreground">{stage.model.model}</span>
                      {stage.threadId !== threadId ? (
                        <StageNotice threadId={stage.threadId} />
                      ) : null}
                      <Button
                        variant="outline"
                        size="xs"
                        className="ml-auto"
                        onClick={() => {
                          setHistory(false);
                          go(stage.threadId);
                        }}
                      >
                        {copy.open}
                      </Button>
                    </div>
                    {stage.candidate ? (
                      <p className="my-2 break-all font-mono text-ui-xs text-muted-foreground">
                        {stage.base ? stage.base + " → " : ""}
                        {stage.candidate}
                      </p>
                    ) : null}
                    {report ? (
                      <p className="my-2 whitespace-pre-wrap break-words">{report.summary}</p>
                    ) : null}
                    {stage.criteria?.map((criterion, index) => {
                      const check = report?.checks[index];
                      return (
                        <div key={criterion} className="border-t border-border/70 py-2">
                          <strong className="break-words">
                            {index + 1}. {criterion}
                          </strong>
                          {check ? (
                            <p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">
                              {copy.checks[check.result]} · {check.evidence}
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </section>
                );
              })}
              {showSource ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setHistory(false);
                    go(source);
                  }}
                >
                  {copy.source}
                  <StageNotice threadId={source} />
                </Button>
              ) : null}
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}
