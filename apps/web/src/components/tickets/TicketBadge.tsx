import { CircleAlertIcon, EyeIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { KanbanStatusIcon } from "../kanban/KanbanStatusIcon";
import { copy, type TicketColumn } from "./ticketCopy";

const tone = {
  design: "text-violet-600 dark:text-violet-400",
  development: "text-blue-600 dark:text-blue-400",
  review: "text-amber-700 dark:text-amber-400",
  fix: "text-destructive",
  passed: "text-emerald-700 dark:text-emerald-400",
};
export function TicketBadge({
  column,
  heading = false,
  historyNotice = false,
}: {
  column: TicketColumn;
  heading?: boolean;
  historyNotice?: boolean;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap",
        heading ? "text-ui font-medium" : "text-ui-xs",
        tone[column],
      )}
    >
      {historyNotice ? (
        <span
          role="img"
          title={copy.historyNotice}
          aria-label={copy.historyNotice}
          className="size-1.5 shrink-0 rounded-full bg-primary"
        />
      ) : null}
      {column === "fix" ? (
        <CircleAlertIcon className="size-3.5" />
      ) : column === "review" ? (
        <EyeIcon className="size-3.5" />
      ) : (
        <KanbanStatusIcon
          column={column === "design" ? "draft" : column === "development" ? "inProgress" : "done"}
          className="text-current"
        />
      )}
      <span className={heading ? "text-foreground [text-box:trim-both_cap_alphabetic]" : undefined}>
        {copy.states[column]}
      </span>
    </span>
  );
}
