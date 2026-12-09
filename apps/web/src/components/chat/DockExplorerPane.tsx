// FILE: DockExplorerPane.tsx
// Purpose: Right-dock pane that embeds the unified workspace explorer (a fixed
//          search box over the file tree, switching to file-name results as the
//          user types) alongside the shared file viewer.
// Layer: Chat right-dock UI
// Exports: DockExplorerPane

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

import type { ThreadId } from "@synara/contracts";
import { isNormalizedWindowsAbsolutePath, joinWorkspaceRelativePath } from "@synara/shared/path";
import { useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";

import { directoryChain, useExplorerRevealRequestStore } from "~/explorerRevealRequestStore";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useResizeDrag } from "~/hooks/useResizeDrag";
import type { ChatFileReference } from "~/lib/chatReferences";
import type { FileCommentSelection } from "~/lib/fileComments";
import { projectListDirectoriesQueryOptions } from "~/lib/projectReactQuery";
import { flushWorkspaceEditors } from "~/lib/workspaceEditorSession";
import { WorkspaceFilePreview } from "../WorkspaceFilePreview";
import { PanelStateMessage } from "./PanelStateMessage";
import { WorkspaceExplorerSidebar } from "./workspaceExplorer";

const DEFAULT_TREE_WIDTH = 240;
const MIN_TREE_WIDTH = 128;
const MIN_PREVIEW_WIDTH = 240;
const KEYBOARD_RESIZE_STEP = 24;
const DOCK_EXPLORER_SIDEBAR_CLASS =
  "flex h-full min-h-0 min-w-0 flex-col bg-[var(--color-background-surface)]";

function fileTreeBounds(dockWidth: number) {
  // On narrow docks both columns yield, with at least half available for the preview.
  return {
    min: Math.min(MIN_TREE_WIDTH, Math.floor(dockWidth / 3)),
    max: dockWidth - Math.min(MIN_PREVIEW_WIDTH, Math.ceil(dockWidth / 2)),
  };
}

function clampTreeWidth(width: number, bounds: ReturnType<typeof fileTreeBounds>) {
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(width)));
}

export const DockExplorerPane = function DockExplorerPane(props: {
  threadId?: ThreadId;
  workspaceRoot: string | null;
  /** A separately browsed directory stays read-only and previews absolute paths
   * against the chat's original workspace and per-file preview grants. */
  previewWorkspaceRoot?: string | null;
  isVisible: boolean;
  onReferenceInChat?: ((reference: ChatFileReference) => void) | undefined;
  onAskWhyInChat?: ((reference: ChatFileReference) => void) | undefined;
  onCommentInChat?: ((comment: FileCommentSelection) => void) | undefined;
}) {
  const queryClient = useQueryClient();
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [expandedDirectories, setExpandedDirectories] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );
  const [searchQuery, setSearchQuery] = useState("");
  const scopedPreview = props.previewWorkspaceRoot !== undefined;
  const treeId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const [dockWidth, setDockWidth] = useState(DEFAULT_TREE_WIDTH + MIN_PREVIEW_WIDTH);
  const [preferredWidth, setPreferredWidth] = useLocalStorage(
    "synara.dock.explorerTreeWidth",
    DEFAULT_TREE_WIDTH,
    Schema.Finite,
  );
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || !props.isVisible) return;
    const measure = () => setDockWidth(row.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, [props.isVisible]);

  const bounds = fileTreeBounds(dockWidth);
  const treeWidth = clampTreeWidth(dragWidth ?? preferredWidth, bounds);
  const resize = useResizeDrag<HTMLDivElement>(
    () => ({
      width: treeWidth,
      resize(width) {
        const next = clampTreeWidth(
          width,
          fileTreeBounds(rowRef.current?.clientWidth ?? dockWidth),
        );
        setDragWidth(next);
        return next;
      },
      finish(width, moved) {
        if (moved && width !== treeWidth) setPreferredWidth(width);
      },
      cleanup: () => setDragWidth(null),
    }),
    props.isVisible,
  );
  const handleResizeKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const widths: Record<string, number> = {
      ArrowLeft: treeWidth - KEYBOARD_RESIZE_STEP,
      ArrowRight: treeWidth + KEYBOARD_RESIZE_STEP,
      Home: bounds.min,
      End: bounds.max,
    };
    const width = widths[event.key];
    if (typeof width !== "number") return;
    event.preventDefault();
    event.stopPropagation();
    const next = clampTreeWidth(width, bounds);
    if (next !== treeWidth) setPreferredWidth(next);
  };

  // Reveal requests (e.g. picking a folder in the Cmd+P palette) expand the
  // full ancestor chain and clear any name filter so the tree is what shows.
  const revealRequest = useExplorerRevealRequestStore((state) =>
    props.threadId ? state.requestsByThreadId[props.threadId] : undefined,
  );
  useEffect(() => {
    if (!revealRequest) return;
    setSearchQuery("");
    const workspaceRoot = props.workspaceRoot;
    let cancelled = false;
    const expand = (paths: string[]) => {
      if (cancelled) return;
      setExpandedDirectories((current) => new Set([...current, ...paths]));
    };
    if (!workspaceRoot || !isNormalizedWindowsAbsolutePath(workspaceRoot.replaceAll("\\", "/"))) {
      expand(directoryChain(revealRequest.path));
      return;
    }

    // Windows links may use different casing from the actual entries. Resolve
    // only the requested ancestor chain through the tree's shared query cache
    // so expansion and manual toggles use the same canonical entry.path keys.
    const reveal = async () => {
      let parentPath = "";
      const paths: string[] = [];
      for (const segment of revealRequest.path.split("/").filter(Boolean)) {
        const listing = await queryClient.fetchQuery(
          projectListDirectoriesQueryOptions({ cwd: workspaceRoot, relativePath: parentPath }),
        );
        if (cancelled) return;
        const entry = listing.entries.find(
          (candidate) =>
            candidate.kind === "directory" &&
            candidate.name.toLowerCase() === segment.toLowerCase(),
        );
        if (!entry) break;
        parentPath = entry.path;
        paths.push(parentPath);
      }
      expand(paths);
    };
    // A failed listing must not mark a guessed path expanded or disturb the
    // current tree state.
    void reveal().catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [revealRequest, props.workspaceRoot, props.threadId, queryClient]);

  const selectionRequestRef = useRef(0);
  const handleSelectFile = (path: string) => {
    if (scopedPreview) {
      setSelectedFilePath(path);
      return;
    }
    const request = ++selectionRequestRef.current;
    void flushWorkspaceEditors(queryClient, props.workspaceRoot).then((saved) => {
      if (saved && request === selectionRequestRef.current) setSelectedFilePath(path);
    });
  };

  const handleToggleDirectory = (path: string) => {
    setExpandedDirectories((current) => {
      const next = new Set(current);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  return (
    <div
      ref={rowRef}
      className="grid h-full min-h-0 w-full min-w-0 grid-rows-[minmax(0,1fr)]"
      style={{ gridTemplateColumns: `${treeWidth}px 0 minmax(0, 1fr)` }}
    >
      <WorkspaceExplorerSidebar
        id={treeId}
        workspaceRoot={props.workspaceRoot}
        selectedFilePath={selectedFilePath}
        expandedDirectories={expandedDirectories}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        containerClassName={DOCK_EXPLORER_SIDEBAR_CLASS}
        onSelectFile={handleSelectFile}
        onToggleDirectory={handleToggleDirectory}
        onReferenceInChat={props.onReferenceInChat}
      />
      <div
        role="separator"
        aria-label="Resize file tree"
        aria-controls={treeId}
        aria-orientation="vertical"
        aria-valuemin={bounds.min}
        aria-valuemax={bounds.max}
        aria-valuenow={treeWidth}
        tabIndex={0}
        className="group relative z-10 w-2 -translate-x-1/2 cursor-col-resize touch-none select-none outline-none"
        {...resize}
        onDoubleClick={() => setPreferredWidth(DEFAULT_TREE_WIDTH)}
        onKeyDown={handleResizeKey}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-1/2 w-px -translate-x-1/2 bg-border/65 transition-colors duration-150 group-hover:bg-[var(--color-text-accent)] group-focus-visible:bg-[var(--color-text-accent)] group-active:bg-[var(--color-text-accent)] motion-reduce:transition-none"
        />
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <WorkspaceFilePreview
          workspaceRoot={
            props.previewWorkspaceRoot === undefined
              ? props.workspaceRoot
              : props.previewWorkspaceRoot
          }
          filePath={
            scopedPreview && props.workspaceRoot && selectedFilePath
              ? joinWorkspaceRelativePath(props.workspaceRoot, selectedFilePath)
              : selectedFilePath
          }
          liveRevalidationEnabled={props.isVisible}
          editable={!scopedPreview}
          emptyState={
            <PanelStateMessage density="compact" fill="flex">
              <p>Select a file from the tree to view it.</p>
            </PanelStateMessage>
          }
          onReferenceInChat={props.onReferenceInChat}
          onAskWhyInChat={props.onAskWhyInChat}
          onCommentInChat={props.onCommentInChat}
        />
      </div>
    </div>
  );
};
