import type { KeyboardEvent, Ref } from "react";

import { IconButton } from "~/components/ui/icon-button";
import { ArrowDownIcon, ArrowUpIcon, SearchIcon, XIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import { DisclosureRegion } from "../ui/DisclosureRegion";

interface FindBarProps {
  scope: "thread" | "file";
  inputRef: Ref<HTMLInputElement>;
  query: string;
  onQueryChange: (query: string) => void;
  matchCount: number;
  activeIndex: number;
  hasQuery?: boolean;
  partial?: boolean;
  onStep: (direction: "previous" | "next") => void;
  onClose: () => void;
}

const FIND_STEP_BUTTON_CLASS_NAME =
  "size-6 rounded-md border-transparent bg-transparent text-muted-foreground shadow-none hover:bg-muted-foreground/15 hover:text-foreground sm:size-6";

export function FindBar({
  scope,
  inputRef,
  query,
  onQueryChange,
  matchCount,
  activeIndex,
  hasQuery = (scope === "file" ? query : query.trim()).length > 0,
  partial = false,
  onStep,
  onClose,
}: FindBarProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      event.stopPropagation();
      onStep(event.shiftKey ? "previous" : "next");
    }
  };

  // The results row only exists while a query is typed, so the empty field is a
  // clean pill; visibility keys off the synchronous query so the row expands on
  // the first keystroke rather than after the deferred match pass.
  const resultsRowVisible = (scope === "file" ? query : query.trim()).length > 0;

  return (
    <div
      role="search"
      onKeyDown={handleKeyDown}
      data-testid={`${scope}-find-bar`}
      data-thread-find-layout={scope === "thread" ? "panel" : undefined}
      className="flex w-80 max-w-[calc(100vw-2rem)] flex-col rounded-3xl border border-border/60 bg-[var(--color-background-elevated-primary-opaque)] shadow-lg"
    >
      <div className="flex items-center gap-2.5 px-4">
        <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={scope === "thread" ? "Search chat..." : "Search file..."}
          aria-label={scope === "thread" ? "Find in thread" : "Find in file"}
          autoComplete="off"
          spellCheck={false}
          // The unlayered utility overrides the global `input { font-family: mono }`
          // reset — find is a UI field, not a code field.
          className="font-system-ui h-11 min-w-0 flex-1 bg-transparent text-ui text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <div aria-hidden="true" className="h-5 w-px shrink-0 bg-border" />
        <IconButton
          onClick={onClose}
          className={FIND_STEP_BUTTON_CLASS_NAME}
          label="Close find (Esc)"
        >
          <XIcon className="size-4" />
        </IconButton>
      </div>
      <DisclosureRegion open={resultsRowVisible}>
        <div className="flex items-center justify-between gap-2 border-t border-border/60 px-3 py-2">
          <div className="flex shrink-0 items-center gap-1">
            <IconButton
              onClick={() => onStep("previous")}
              disabled={matchCount === 0}
              className={FIND_STEP_BUTTON_CLASS_NAME}
              label="Previous match (Shift+Enter)"
            >
              <ArrowUpIcon className="size-4" />
            </IconButton>
            <IconButton
              onClick={() => onStep("next")}
              disabled={matchCount === 0}
              className={FIND_STEP_BUTTON_CLASS_NAME}
              label="Next match (Enter)"
            >
              <ArrowDownIcon className="size-4" />
            </IconButton>
          </div>
          <span
            className={cn(
              "min-w-0 pr-1 text-right text-ui-sm tabular-nums",
              MUTED_LABEL_TEXT_CLASS_NAME,
            )}
            aria-live="polite"
          >
            {hasQuery
              ? matchCount === 0
                ? "No results"
                : `${activeIndex + 1} / ${matchCount} results`
              : ""}
            {partial && hasQuery ? " in loaded portion" : ""}
          </span>
        </div>
      </DisclosureRegion>
    </div>
  );
}
