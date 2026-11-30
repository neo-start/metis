// FILE: DockFilePane.tsx
// Purpose: Resolve clicked paths through the existing directory listing before
//          opening the shared explorer or file preview. Directory links need
//          not include a trailing separator or belong to the chat's worktree.
// Layer: Chat right-dock UI
// Exports: DockFilePane

import { useQuery } from "@tanstack/react-query";
import {
  isLocalAbsolutePath,
  isWorkspaceRelativePathSafe,
  joinWorkspaceRelativePath,
} from "@synara/shared/path";
import type { ChatFileReference } from "~/lib/chatReferences";
import type { FileCommentSelection } from "~/lib/fileComments";
import { FolderIcon } from "~/lib/icons";
import { projectListDirectoriesQueryOptions } from "~/lib/projectReactQuery";
import { resolveDockFileOpenTarget } from "~/lib/workspaceFileOpener";
import { WorkspaceFilePreview } from "../WorkspaceFilePreview";
import { DockExplorerPane } from "./DockExplorerPane";
import { PanelStateMessage } from "./PanelStateMessage";
import { WorkspaceExplorerReferenceRootContext } from "./workspaceExplorer";

export function DockFilePane(props: {
  workspaceRoot: string | null;
  filePath: string | null;
  isVisible: boolean;
  onReferenceInChat?: ((reference: ChatFileReference) => void) | undefined;
  onAskWhyInChat?: ((reference: ChatFileReference) => void) | undefined;
  onCommentInChat?: ((comment: FileCommentSelection) => void) | undefined;
}) {
  const target = props.filePath
    ? resolveDockFileOpenTarget(props.filePath, props.workspaceRoot)
    : null;
  const relativePath = target && isWorkspaceRelativePathSafe(target) ? target : null;
  // Keep in-workspace containment checks anchored to the original root. Only an
  // explicitly clicked absolute path may become a separate browsing root.
  const cwd = relativePath
    ? props.workspaceRoot
    : target && isLocalAbsolutePath(target)
      ? target
      : null;
  const directoryRoot = cwd
    ? relativePath
      ? joinWorkspaceRelativePath(cwd, relativePath)
      : cwd
    : null;
  const directoryQuery = useQuery({
    ...projectListDirectoriesQueryOptions({
      cwd,
      relativePath,
      includeFiles: true,
      enabled: props.isVisible && cwd !== null,
      staleTime: 0,
    }),
    // An ordinary file produces ENOTDIR: continue through the existing file
    // preview, preserving its authorization, errors and relocation behavior.
    retry: false,
    // Never classify the next path using the previous directory's contents.
    placeholderData: () => undefined,
    refetchOnWindowFocus: false,
  });

  if (cwd && directoryQuery.isPending) {
    return <PanelStateMessage>Loading path...</PanelStateMessage>;
  }
  if (directoryRoot && directoryQuery.isSuccess) {
    return (
      <div className="flex h-full min-h-0 w-full flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border/65 px-3 py-2 text-ui-sm">
          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate" title={directoryRoot}>
            {directoryRoot}
          </span>
        </div>
        {directoryQuery.data.entries.length === 0 ? (
          <PanelStateMessage density="compact" fill="flex">
            No files or folders to display.
          </PanelStateMessage>
        ) : (
          <WorkspaceExplorerReferenceRootContext.Provider value={directoryRoot}>
            <DockExplorerPane
              key={directoryRoot}
              workspaceRoot={directoryRoot}
              previewWorkspaceRoot={props.workspaceRoot}
              isVisible={props.isVisible}
              onReferenceInChat={props.onReferenceInChat}
              onAskWhyInChat={props.onAskWhyInChat}
              onCommentInChat={props.onCommentInChat}
            />
          </WorkspaceExplorerReferenceRootContext.Provider>
        )}
      </div>
    );
  }

  return (
    <WorkspaceFilePreview
      workspaceRoot={props.workspaceRoot}
      filePath={props.filePath}
      liveRevalidationEnabled={props.isVisible}
      markdownPreviewDefault
      emptyState={
        <PanelStateMessage density="compact" fill="flex">
          <p>Click a file in the chat to preview it here.</p>
        </PanelStateMessage>
      }
      onReferenceInChat={props.onReferenceInChat}
      onAskWhyInChat={props.onAskWhyInChat}
      onCommentInChat={props.onCommentInChat}
    />
  );
}
