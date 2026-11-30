// FILE: FileDiffChangeStatus.tsx
// Purpose: Shared, accessible file-change labels for review trees and diff headers.
// Layer: Chat/diff UI primitives

import type { FileDiffMetadata } from "@pierre/diffs/react";

import { cn } from "~/lib/utils";

const FILE_DIFF_CHANGE_STATUS = {
  new: {
    code: "A",
    label: "Added",
    className: "text-[var(--color-decoration-added)]",
  },
  change: {
    code: "M",
    label: "Modified",
    className: "text-info-foreground",
  },
  deleted: {
    code: "D",
    label: "Deleted",
    className: "text-[var(--color-decoration-deleted)]",
  },
  "rename-pure": {
    code: "R",
    label: "Renamed",
    className: "text-info-foreground",
  },
  "rename-changed": {
    code: "R",
    label: "Renamed and modified",
    className: "text-info-foreground",
  },
} as const satisfies Record<
  FileDiffMetadata["type"],
  { code: string; label: string; className: string }
>;

const UNKNOWN_FILE_DIFF_CHANGE_STATUS = {
  code: "?",
  label: "Unknown change",
  className: "text-muted-foreground",
} as const;

export function getFileDiffChangeStatus(type: FileDiffMetadata["type"] | null) {
  return type !== null && Object.hasOwn(FILE_DIFF_CHANGE_STATUS, type)
    ? FILE_DIFF_CHANGE_STATUS[type]
    : UNKNOWN_FILE_DIFF_CHANGE_STATUS;
}

export function FileDiffChangeStatus(props: {
  type: FileDiffMetadata["type"] | null;
  count?: number;
  className?: string;
}) {
  const status = getFileDiffChangeStatus(props.type);
  const label = props.count === undefined ? status.label : `${status.label}: ${props.count}`;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-ui-xs font-medium tabular-nums",
        status.className,
        props.className,
      )}
      title={label}
    >
      <span aria-hidden="true">{status.code}</span>
      {props.count === undefined ? null : <span aria-hidden="true">{props.count}</span>}
      <span className="sr-only">{label}</span>
    </span>
  );
}
