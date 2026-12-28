import {
  TICKET_PHASES,
  isClaudeSdkProviderKind,
  isCodexProviderKind,
  MODEL_OPTIONS_BY_PROVIDER,
  type ModelSelection,
  type ProjectId,
  type TicketDraftActivity,
  type TicketPhase,
  type TicketWorkspace,
  type WorkTicket,
} from "@synara/contracts";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { useAppSettings } from "~/appSettings";
import { useProviderModelCatalog } from "~/hooks/useProviderModelCatalog";
import { useProviderStatusesForLocalConfig } from "~/hooks/useProviderStatusesForLocalConfig";
import { useKanbanUiStore } from "~/kanbanUiStore";
import { newCommandId } from "~/lib/utils";
import { ensureNativeApi } from "~/nativeApi";
import { buildModelSelection } from "~/providerModelOptions";
import type { Thread } from "~/types";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { KanbanTaskProjectPicker } from "../kanban/KanbanTaskProjectPicker";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogHeader,
  DialogPopup,
  DialogPanel,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { copy } from "./ticketCopy";
import { currentStage, useTicketMutation, useTicketProjects } from "./useTickets";

export type TicketEditor =
  | {
      kind: "create";
      projectId: ProjectId | null;
      source?: Thread;
      start?: "design" | "development";
    }
  | { kind: "draft"; activity: TicketDraftActivity }
  | { kind: "settings"; projectId: ProjectId | null }
  | { kind: "models" | "append"; ticket: WorkTicket }
  | { kind: "advance"; ticket: WorkTicket; phase: TicketPhase; label: string };

function PhasePicker({
  phase,
  value,
  cwd,
  onChange,
}: {
  phase: TicketPhase;
  value: ModelSelection;
  cwd: string | null;
  onChange: (model: ModelSelection) => void;
}) {
  const [open, setOpen] = useState(false);
  const providers = useProviderStatusesForLocalConfig();
  const { settings } = useAppSettings();
  const catalog = useProviderModelCatalog({
    selectedProvider: value.provider,
    discoveryEnabled: open,
    cwd,
    modelHintByProvider: { [value.provider]: value.model },
  });
  const hidden =
    phase === "review"
      ? Object.keys(MODEL_OPTIONS_BY_PROVIDER).filter(
          (p) => !isClaudeSdkProviderKind(p) && !isCodexProviderKind(p),
        )
      : [];
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 py-1">
      <span className="text-ui-sm text-muted-foreground">{copy.phases[phase]}</span>
      <ProviderModelPicker
        compact
        provider={value.provider}
        model={value.model}
        providers={providers}
        lockedProvider={null}
        hiddenProviders={[...settings.hiddenProviders, ...(hidden as ModelSelection["provider"][])]}
        providerOrder={settings.providerOrder}
        modelOptionsByProvider={catalog.modelOptionsByProvider}
        loadingModelProviders={catalog.loadingModelProviders}
        discoveryErrorsByProvider={catalog.discoveryErrorsByProvider}
        open={open}
        onOpenChange={setOpen}
        onProviderModelChange={(p, m) => onChange(buildModelSelection(p, m))}
      />
    </div>
  );
}

function Field({ title, children }: { title: string; children: ReactNode }) {
  return (
    <label className="grid min-w-0 gap-1.5 text-ui-sm font-medium">
      {title}
      {children}
    </label>
  );
}
function defaults(workspace: TicketWorkspace, id: ProjectId | null) {
  return workspace.projects.find((p) => p.projectId === id)?.models ?? workspace.defaults;
}

function editorLabels(editor: TicketEditor): [string, string, string] {
  switch (editor.kind) {
    case "create":
      return editor.source
        ? [copy.convert, copy.preserve, copy.convert]
        : [copy.create, copy.createHint, copy.create];
    case "draft":
      return [copy.draft, copy.draftHint, copy.confirmDraft];
    case "settings":
      return [copy.settings, copy.settingsHint, copy.save];
    case "models":
      return [copy.models, copy.modelHint, copy.save];
    case "append":
      return [copy.append, copy.appendHint, copy.save];
    case "advance":
      return [
        editor.label,
        editor.phase === "review" ? copy.reviewHint : copy.handoffHint,
        copy.confirm,
      ];
  }
}

export function TicketDialog({
  editor,
  workspace,
  close,
}: {
  editor: TicketEditor;
  workspace: TicketWorkspace;
  close: () => void;
}) {
  const navigate = useNavigate();
  const mutation = useTicketMutation(close);
  const proposal = editor.kind === "draft" ? editor.activity : null;
  const draft = proposal?.payload;
  const creating = editor.kind === "create" || editor.kind === "draft";
  const [requestId] = useState(() => proposal?.id ?? newCommandId());
  const projects = useTicketProjects();
  const ticket = "ticket" in editor ? editor.ticket : null;
  const source = editor.kind === "create" ? editor.source : undefined;
  const [projectId, setProject] = useState(() => {
    if (editor.kind === "draft") return editor.activity.payload.projectId ?? null;
    return "projectId" in editor
      ? (editor.projectId ?? projects[0]?.id ?? null)
      : editor.ticket.projectId;
  });
  const project = projects.find((p) => p.id === projectId);
  const [personal, setPersonal] = useState(editor.kind === "settings" && !editor.projectId);
  const [ref, setRef] = useState(draft?.ref ?? source?.title.match(/^[a-z]+-\d+\b/i)?.[0] ?? "");
  const [title, setTitle] = useState(
    () =>
      draft?.title ??
      (source?.title.slice(ref.length).replace(/^[\s·:：-]+/, "") || source?.title || "").slice(
        0,
        180,
      ),
  );
  const append = editor.kind === "append" ? editor.ticket : null;
  const [requirements, setRequirements] = useState(() =>
    append
      ? (useKanbanUiStore.getState().ticketDrafts[append.id] ?? "")
      : (draft?.requirements ?? ""),
  );
  const [start, setStart] = useState<keyof typeof copy.starts>(
    editor.kind === "create" ? (editor.start ?? "design") : (draft?.start ?? "design"),
  );
  const [models, setModels] = useState(
    ticket?.models ?? defaults(workspace, personal ? null : projectId),
  );
  const [criteria, setCriteria] = useState(
    (draft?.criteria ?? ticket?.stages.findLast((s) => s.criteria)?.criteria)?.join("\n") ?? "",
  );
  const criteriaLines = criteria
    .split("\n")
    .map((c) => c.trim())
    .filter(Boolean);
  const [base, setBase] = useState<string | null>(null);
  const duplicate =
    creating && ref.trim()
      ? workspace.tickets.find(
          (t) => t.projectId === projectId && t.ref === ref.trim().toUpperCase(),
        )
      : undefined;
  const advance = editor.kind === "advance" ? editor : null;
  const review = advance?.phase === "review";
  const prepare = useQuery({
    queryKey: ["metis", "prepare-ticket", ticket?.id, ticket?.revision, advance?.phase, requestId],
    enabled: !!advance || !!append,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: () => {
      if (append)
        return ensureNativeApi().tickets({
          action: "messages",
          ticketId: append.id,
          revision: append.revision,
        });
      if (!advance) throw new Error(copy.failed);
      return ensureNativeApi().tickets({
        action: "prepare",
        ticketId: advance.ticket.id,
        revision: advance.ticket.revision,
        phase: advance.phase,
      });
    },
  });
  const info = prepare.data;
  const [label, description, confirm] = editorLabels(editor);
  const canCreate =
    project &&
    title.trim() &&
    (source || requirements.trim()) &&
    (!draft || criteriaLines.length > 0);
  const submit = () => {
    if (mutation.isPending) return;
    if (duplicate) {
      close();
      void navigate({ to: "/$threadId", params: { threadId: currentStage(duplicate).threadId } });
      return;
    }
    switch (editor.kind) {
      case "settings":
        mutation.mutate({ action: "defaults", projectId: personal ? null : projectId, models });
        break;
      case "append":
        if (requirements.trim())
          mutation.mutate({
            action: "append",
            ticketId: editor.ticket.id,
            threadId: currentStage(editor.ticket).threadId,
            revision: editor.ticket.revision,
            requestId,
            text: requirements.trim(),
          });
        break;
      case "models":
        mutation.mutate({
          action: "models",
          ticketId: editor.ticket.id,
          revision: editor.ticket.revision,
          models,
        });
        break;
      case "draft":
      case "create":
        if (canCreate)
          mutation.mutate({
            action: "create",
            requestId,
            projectId: project.id,
            title: title.trim(),
            start,
            models,
            requirements,
            ...(draft ? { criteria: criteriaLines } : {}),
            ...(source ? { sourceThreadId: source.id } : {}),
            ...(ref.trim() ? { ref: ref.trim() } : {}),
          });
        break;
      case "advance":
        if (info?.handoffVersion)
          mutation.mutate({
            action: "advance",
            requestId,
            ticketId: editor.ticket.id,
            revision: editor.ticket.revision,
            phase: editor.phase,
            handoffVersion: info.handoffVersion,
            model: models[editor.phase],
            ...(review
              ? {
                  candidate: info.candidate,
                  base: base ?? info.base,
                  criteria: criteriaLines,
                }
              : {}),
          });
        break;
    }
  };
  const selectProject = (id: ProjectId) => {
    setProject(id);
    setModels(defaults(workspace, id));
  };
  const showPicker = !ticket && !source && !personal;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !mutation.isPending) close();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="grid min-w-0 gap-4">
          {ticket ? (
            <strong className="break-words text-ui">
              {ticket.ref} · {ticket.title}
            </strong>
          ) : null}
          {editor.kind === "settings" ? (
            <div className="flex gap-2">
              {[true, false].map((isPersonal) => (
                <Button
                  key={String(isPersonal)}
                  size="sm"
                  variant={personal === isPersonal ? "secondary" : "ghost"}
                  aria-pressed={personal === isPersonal}
                  disabled={!isPersonal && !projects.length}
                  onClick={() => {
                    setPersonal(isPersonal);
                    setModels(defaults(workspace, isPersonal ? null : projectId));
                  }}
                >
                  {isPersonal ? copy.personal : copy.project}
                </Button>
              ))}
            </div>
          ) : null}
          {showPicker ? (
            <div>
              {projects.length ? (
                <KanbanTaskProjectPicker
                  placeholder={copy.selectProject}
                  projectOptions={projects}
                  selectedProjectId={projectId}
                  onProjectIdChange={selectProject}
                />
              ) : (
                copy.noProjects
              )}
            </div>
          ) : null}
          {creating ? (
            <>
              <Field title={copy.title}>
                <Input
                  placeholder={copy.enterTitle}
                  maxLength={180}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </Field>
              <Field title={copy.ref}>
                <Input value={ref} maxLength={48} onChange={(e) => setRef(e.target.value)} />
              </Field>
              <Field title={source ? copy.additional : copy.requirements}>
                <Textarea
                  value={requirements}
                  onChange={(e) => setRequirements(e.target.value)}
                  maxLength={32000}
                  placeholder={copy.enterRequirements}
                />
              </Field>
              <div className="flex flex-wrap gap-1" role="group" aria-label={copy.pick}>
                {(Object.keys(copy.starts) as (keyof typeof copy.starts)[])
                  .filter((s) => source || s !== "ready")
                  .map((s) => (
                    <Button
                      key={s}
                      size="xs"
                      variant={s === start ? "secondary" : "outline"}
                      aria-pressed={s === start}
                      onClick={() => setStart(s)}
                    >
                      {copy.starts[s]}
                    </Button>
                  ))}
              </div>
            </>
          ) : null}
          {append ? (
            <Field title={copy.append}>
              <Textarea
                autoFocus
                disabled={mutation.isPending}
                value={requirements}
                maxLength={32000}
                placeholder={copy.newRequirement}
                onChange={(e) => {
                  const value = e.target.value;
                  setRequirements(value);
                  useKanbanUiStore.setState((s) => ({
                    ticketDrafts: { ...s.ticketDrafts, [append.id]: value },
                  }));
                }}
                onKeyDown={(e) => {
                  if (
                    e.key !== "Enter" ||
                    e.shiftKey ||
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229
                  )
                    return;
                  e.preventDefault();
                  if (!e.repeat) submit();
                }}
              />
            </Field>
          ) : null}
          {advance || append ? (
            <>
              {prepare.isPending ? <span role="status">{copy.checking}</span> : null}
              {prepare.error ? (
                <div role="alert" className="text-ui-sm text-destructive">
                  {prepare.error.message}{" "}
                  <Button size="xs" variant="outline" onClick={() => void prepare.refetch()}>
                    {copy.retry}
                  </Button>
                </div>
              ) : null}
              {ticket?.requirements ? (
                <div className="whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 text-ui-sm">
                  {ticket.requirements}
                </div>
              ) : null}
              {info?.additions?.length ? (
                <details className="text-ui-sm">
                  <summary className="cursor-pointer text-muted-foreground">
                    {copy.changes} · {info.additions.length}
                  </summary>
                  {info.additions.map(({ text, id, threadId, attachments }) => {
                    const phase = ticket?.stages.find((s) => s.threadId === threadId)?.phase;
                    return (
                      <p key={id} className="mt-1 whitespace-pre-wrap break-words border-l-2 pl-3">
                        <span className="text-muted-foreground">
                          {phase ? copy.phases[phase] : copy.source} ·{" "}
                        </span>
                        {text}
                        {attachments > 0 ? copy.attachments(attachments) : null}
                      </p>
                    );
                  })}
                </details>
              ) : null}
              {review && info?.candidate ? (
                <>
                  <Field title={copy.candidate}>
                    <code className="break-all text-ui-xs">{info.candidate}</code>
                  </Field>
                  <Field title={copy.base}>
                    <Input
                      value={base ?? info.base ?? ""}
                      onChange={(e) => setBase(e.target.value.trim())}
                      maxLength={64}
                      className="font-mono text-ui-sm"
                    />
                  </Field>
                  <p className="text-ui-xs text-muted-foreground">{copy.baseHint}</p>
                </>
              ) : null}
            </>
          ) : null}
          {draft || (review && info?.candidate) ? (
            <Field title={copy.criteria}>
              <Textarea
                placeholder={copy.criterionHint}
                value={criteria}
                onChange={(e) => setCriteria(e.target.value)}
              />
            </Field>
          ) : null}
          {!append ? (
            <div className="divide-y rounded-lg border border-border px-3">
              {TICKET_PHASES.filter((phase) =>
                advance
                  ? phase === advance.phase
                  : !creating || start === "design" || phase !== "design",
              ).map((phase) => (
                <PhasePicker
                  key={phase}
                  phase={phase}
                  value={models[phase]}
                  cwd={project?.cwd ?? null}
                  onChange={(model) => setModels({ ...models, [phase]: model })}
                />
              ))}
            </div>
          ) : null}
          {mutation.error ? (
            <div role="alert" className="text-ui-sm text-destructive">
              {mutation.error.message}
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          {editor.kind === "settings" ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={mutation.isPending}
              onClick={() =>
                mutation.mutate({
                  action: "defaults",
                  projectId: personal ? null : projectId,
                  models: null,
                })
              }
            >
              {personal ? copy.reset : copy.inherit}
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={mutation.isPending} onClick={close}>
            {copy.cancel}
          </Button>
          <Button
            size="sm"
            disabled={
              mutation.isPending ||
              (!personal && !projectId) ||
              (!!append && !requirements.trim()) ||
              (!duplicate && creating && !canCreate) ||
              (!!advance &&
                (!info?.handoffVersion ||
                  (review &&
                    (!criteria.trim() ||
                      !info.candidate ||
                      (base !== null && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(base))))))
            }
            onClick={submit}
          >
            {duplicate ? copy.duplicate : confirm}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
