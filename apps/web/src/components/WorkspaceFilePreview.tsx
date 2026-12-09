// FILE: WorkspaceFilePreview.tsx
// Purpose: Shared single-file preview (code with syntax highlighting, parsed
//          markdown, images, PDFs) for workspace files plus absolute local
//          file references reused by editor and right-dock panes.
// Layer: Web chat presentation component
// Exports: WorkspaceFilePreview, isMarkdownPreviewablePath

import type { ProjectFileChangeEvent, ProjectReadFileResult } from "@synara/contracts";
import type { FileContents as PierreFileContents } from "@pierre/diffs";
import {
  Editor as PierreEditor,
  TextDocument,
  type EditorOptions as PierreEditorOptions,
} from "@pierre/diffs/edit";
import { EditProvider, File as PierreFile } from "@pierre/diffs/react";
import {
  isSupportedLocalImagePath,
  isSupportedLocalPdfPath,
  lowerCaseExtensionOf,
} from "@synara/shared/localPreviewFiles";
import {
  isLocalAbsolutePath,
  isWorkspaceRelativePathSafe,
  joinWorkspaceRelativePath,
} from "@synara/shared/path";
import { isScratchWorkspacePath } from "@synara/shared/threadWorkspace";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Component,
  Suspense,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  memo,
  use,
  useCallback,
  useEffect,
  useInsertionEffect,
  useImperativeHandle,
  type Ref,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { basenameOfPath } from "~/file-icons";
import { useWorkspaceFileEditorBuffer } from "~/hooks/useWorkspaceFileEditor";
import { useTheme } from "~/hooks/useTheme";
import { useProjectFileChangeSubscription } from "~/hooks/useProjectFileChangeSubscription";
import {
  getSelectionSnippetWithin,
  getSelectionWithin,
  type ChatFileReference,
} from "~/lib/chatReferences";
import {
  buildDiffPanelUnsafeCSS,
  resolveDiffThemeName,
  type DiffThemeName,
} from "~/lib/diffRendering";
import { extractEditorGutterChanges, type EditorGutterChangeRange } from "~/lib/editorGutterDiff";
import { formatFileCommentRange, type FileCommentSelection } from "~/lib/fileComments";
import type { FileFindMatch } from "~/lib/fileSourceFind";
import { showFileReferenceContextMenu } from "~/lib/fileReferenceContextMenu";
import { gitWorkingTreeDiffQueryOptions } from "~/lib/gitReactQuery";
import { PlusIcon } from "~/lib/icons";
import { toggleMarkdownTaskMarker } from "~/lib/markdownTaskList";
import { isRpcCapacityExceededError } from "~/lib/expensiveReadRetry";
import {
  isLocalPreviewGrantUsable,
  projectLocalPreviewGrantQueryOptions,
  projectReadFileQueryOptions,
  refetchFreshProjectFileQuery,
  projectResolveOutOfRootFileReferenceQueryOptions,
} from "~/lib/projectReactQuery";
import { refreshGitAfterFileWrite } from "~/lib/gitReactQuery";
import {
  MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS,
  cacheSyntaxHighlightedHtml,
  createSyntaxHighlightCacheKey,
  getCachedSyntaxHighlightedHtml,
  getSyntaxHighlighterPromise,
  getSyntaxLanguageForPath,
  highlightCodeToHtmlWithFallback,
} from "~/lib/syntaxHighlighting";
import { cn } from "~/lib/utils";
import { resolveWorkspaceFileEditorReadOnlyReason } from "~/lib/workspaceFileEditor";
import { readNativeApi } from "~/nativeApi";
import ChatMarkdown from "./ChatMarkdown";
import { DiffTruncationWarning } from "./DiffTruncationWarning";
import { DiffPanelChangeNavigationButtons } from "./DiffPanelChangeNavigation";
import { WorkspaceFileChangeOverview } from "./WorkspaceFileChangeOverview";
import {
  WorkspaceFileDiffPreview,
  type WorkspaceFileDiffPreviewHandle,
} from "./WorkspaceFileDiffPreview";
import { FileSourceFindBar } from "./FileSourceFindBar";
import { FileLineCommentBox } from "./chat/FileLineCommentBox";
import { PanelStateMessage } from "./chat/PanelStateMessage";
import { useFileLineCommenting } from "./chat/useFileLineCommenting";
import { WorkspaceFilePreviewHeader } from "./chat/WorkspaceFilePreviewHeader";
import { TranscriptSelectionAction } from "./chat/TranscriptSelectionAction";
import { useCodeSelectionAction } from "./chat/useCodeSelectionAction";
import { LocalImagePreview } from "./LocalImagePreview";
import { PdfFilePreview } from "./PdfFilePreview";
import { Skeleton } from "./ui/skeleton";
import { Toggle } from "./ui/toggle";

const MARKDOWN_PREVIEW_EXTENSIONS = new Set([".markdown", ".md", ".mdx"]);

export function isMarkdownPreviewablePath(filePath: string): boolean {
  const extension = lowerCaseExtensionOf(filePath);
  return extension !== null && MARKDOWN_PREVIEW_EXTENSIONS.has(extension);
}

function parentDirectoryFromPath(path: string): string | null {
  const normalized = path.replace(/\\/g, "/");
  const separatorIndex = normalized.lastIndexOf("/");
  if (separatorIndex < 0) return null;
  if (separatorIndex === 0) return "/";
  if (separatorIndex === 2 && /^[a-z]:/i.test(normalized)) return normalized.slice(0, 3);
  return normalized.slice(0, separatorIndex);
}

function markdownPreviewCwd(workspaceRoot: string | null, filePath: string): string | undefined {
  const parentDirectory = parentDirectoryFromPath(filePath);
  if (isLocalAbsolutePath(filePath)) {
    return parentDirectory ?? undefined;
  }
  if (!workspaceRoot) {
    return undefined;
  }
  if (!parentDirectory) {
    return workspaceRoot;
  }
  return joinWorkspaceRelativePath(workspaceRoot, parentDirectory);
}

class FilePreviewHighlightErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { hasError: boolean }
> {
  constructor(props: { fallback: ReactNode; children: ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  override render() {
    if (this.state.hasError) {
      return this.props.fallback;
    }
    return this.props.children;
  }
}

// Above this the plain fallback skips per-line spans (and therefore line
// numbers) to keep the DOM small for huge files.
const MAX_PLAIN_NUMBERED_LINES = 20_000;

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function PlainFileContents(props: { contents: string }) {
  // Wrap each line in a .line span (mirroring Shiki output) so the CSS
  // counter gutter applies. Built as an HTML string to avoid per-line React
  // nodes; the trailing \n stays inside each span so selection math and
  // clipboard copies keep working.
  const lines = props.contents.split("\n");
  const numberedHtml =
    props.contents.length === 0 || lines.length > MAX_PLAIN_NUMBERED_LINES
      ? null
      : `<code>${lines
          .map((line, index) =>
            index === lines.length - 1
              ? `<span class="line">${escapeHtml(line)}</span>`
              : `<span class="line">${escapeHtml(line)}\n</span>`,
          )
          .join("")}</code>`;

  if (numberedHtml !== null) {
    return (
      <pre
        className="editor-file-viewer__plain"
        aria-readonly="true"
        dangerouslySetInnerHTML={{ __html: numberedHtml }}
      />
    );
  }

  return (
    <pre className="editor-file-viewer__plain" aria-readonly="true">
      {props.contents}
    </pre>
  );
}

function SyntaxHighlightedFileContents(props: {
  path: string;
  contents: string;
  themeName: DiffThemeName;
}) {
  const language = getSyntaxLanguageForPath(props.path);
  const cacheKey = createSyntaxHighlightCacheKey(props.contents, language, props.themeName);
  const cachedHighlightedHtml = getCachedSyntaxHighlightedHtml(cacheKey);

  if (cachedHighlightedHtml != null) {
    return (
      <div
        className="editor-file-viewer__highlight"
        data-syntax-highlighted="true"
        dangerouslySetInnerHTML={{ __html: cachedHighlightedHtml }}
      />
    );
  }

  // The uncached path lives in its own component: an early return above must
  // not change this component's hook order once the cache fills.
  return (
    <UncachedSyntaxHighlightedFileContents
      cacheKey={cacheKey}
      contents={props.contents}
      language={language}
      themeName={props.themeName}
    />
  );
}

function UncachedSyntaxHighlightedFileContents(props: {
  cacheKey: string;
  contents: string;
  language: string;
  themeName: DiffThemeName;
}) {
  const highlighter = use(getSyntaxHighlighterPromise(props.language));
  const highlightedHtml = highlightCodeToHtmlWithFallback(
    highlighter,
    props.contents,
    props.language,
    props.themeName,
  );

  useEffect(() => {
    cacheSyntaxHighlightedHtml(props.cacheKey, highlightedHtml, props.contents);
  }, [props.cacheKey, highlightedHtml, props.contents]);

  return (
    <div
      className="editor-file-viewer__highlight"
      data-syntax-highlighted="true"
      dangerouslySetInnerHTML={{ __html: highlightedHtml }}
    />
  );
}

// A native selection is anchored to text nodes. Preserve them when hover or
// selection controls re-render the preview, including builds without the compiler.
const FileContentsView = memo(function FileContentsView(props: {
  path: string;
  contents: string;
  themeName: DiffThemeName;
}) {
  const plain = <PlainFileContents contents={props.contents} />;
  if (props.contents.length === 0 || props.contents.length > MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS) {
    return plain;
  }

  return (
    <FilePreviewHighlightErrorBoundary key={props.path} fallback={plain}>
      <Suspense fallback={plain}>
        <SyntaxHighlightedFileContents
          path={props.path}
          contents={props.contents}
          themeName={props.themeName}
        />
      </Suspense>
    </FilePreviewHighlightErrorBoundary>
  );
});

function createPierreEditor(options: PierreEditorOptions<undefined>) {
  return new PierreEditor(options);
}

type FocusFileMatch = (match: FileFindMatch | null) => void;

type EditableFileContentsProps = {
  focusMatchRef: Ref<FocusFileMatch>;
  path: string;
  contents: string;
  cacheKey: string;
  hidden: boolean;
  themeName: DiffThemeName;
  theme: "light" | "dark";
  saving: boolean;
  invalid: boolean;
  onContentsChange: (contents: string) => void;
  onSave: () => void;
};

function PierreEditableFileContents(props: EditableFileContentsProps) {
  const editorContainerRef = useRef<HTMLDivElement>(null);
  const editorId = useId();
  const pierreRef = useRef<PierreEditor<undefined> | null>(null);
  const pendingFocus = useRef<FileFindMatch | null | undefined>(undefined);
  const focusMatch: FocusFileMatch = useCallback((match: FileFindMatch | null) => {
    const editor = pierreRef.current;
    if (!editor?.getFile()) {
      pendingFocus.current = match;
      return;
    }
    editor.focus({ preventScroll: true });
    if (match) {
      const text = new TextDocument("", editor.getText(), "");
      const [start, end] = text.positionsAt([match.startOffset, match.endOffset]);
      editor.setSelections([{ start: start!, end: end!, direction: "forward" }]);
    }
  }, []);
  useImperativeHandle(props.focusMatchRef, () => focusMatch, [focusMatch]);
  const labelEditor = useCallback(() => {
    editorContainerRef.current
      ?.querySelector("diffs-container")
      ?.shadowRoot?.querySelector<HTMLElement>('[contenteditable="true"]')
      ?.setAttribute("aria-label", `Edit ${props.path}`);
  }, [props.path]);
  const editorObserverRef = useRef<MutationObserver | null>(null);
  const attachEditor = useCallback(() => {
    const shadowRoot = editorContainerRef.current?.querySelector("diffs-container")?.shadowRoot;
    if (!shadowRoot) return;
    labelEditor();
    if (editorObserverRef.current === null) {
      editorObserverRef.current = new MutationObserver(labelEditor);
    }
    editorObserverRef.current.observe(shadowRoot, { childList: true, subtree: true });
  }, [labelEditor]);
  useEffect(() => {
    attachEditor();
    return () => {
      editorObserverRef.current?.disconnect();
      editorObserverRef.current = null;
    };
  }, [attachEditor]);
  // Local typing updates this snapshot in the same batch as the parent draft.
  // Only a different incoming document (reload/watcher) resets Pierre's history.
  const [document, setDocument] = useState({
    contents: props.contents,
    seedContents: props.contents,
    revision: 0,
  });
  if (document.contents !== props.contents) {
    setDocument({
      contents: props.contents,
      seedContents: props.contents,
      revision: document.revision + 1,
    });
  }
  const onContentsChangeRef = useRef(props.onContentsChange);
  useInsertionEffect(() => {
    onContentsChangeRef.current = props.onContentsChange;
  });
  const file = useMemo<PierreFileContents>(
    () => ({
      name: props.path,
      contents: document.seedContents,
      lang: getSyntaxLanguageForPath(props.path),
      cacheKey: `${props.cacheKey}:${editorId}:${document.revision}`,
    }),
    [document.seedContents, document.revision, editorId, props.cacheKey, props.path],
  );
  const editorOptions = useMemo<PierreEditorOptions<undefined>>(
    () => ({
      onAttach: (editor) => {
        pierreRef.current = editor;
        attachEditor();
        if (pendingFocus.current !== undefined) {
          const match = pendingFocus.current;
          pendingFocus.current = undefined;
          focusMatch(match);
        }
      },
      onChange: (nextFile) => {
        const contents = nextFile.contents;
        setDocument((current) => ({ ...current, contents }));
        onContentsChangeRef.current(contents);
      },
    }),
    [attachEditor, focusMatch],
  );

  return (
    <div
      ref={editorContainerRef}
      className="editor-file-editor__pierre"
      hidden={props.hidden}
      aria-busy={props.saving}
      aria-invalid={props.invalid ? "true" : undefined}
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
          event.preventDefault();
          props.onSave();
        }
      }}
    >
      <EditProvider createEditor={createPierreEditor}>
        <PierreFile
          file={file}
          edit
          editorOptions={editorOptions}
          options={{
            disableFileHeader: true,
            overflow: "scroll",
            preferredHighlighter: "shiki-js",
            theme: props.themeName,
            unsafeCSS: buildDiffPanelUnsafeCSS(props.theme),
          }}
        />
      </EditProvider>
    </div>
  );
}

// Keep the editing engine stable for the open document: changing it while
// typing would discard focus, selection and native undo history.
function EditableFileContents(props: EditableFileContentsProps) {
  const [plainText] = useState(
    () =>
      props.contents.length > MAX_SYNTAX_HIGHLIGHT_INPUT_CHARS ||
      props.contents.split("\n").length > 1_000,
  );
  return plainText ? (
    <NumberedPlainEditableFileContents {...props} />
  ) : (
    <PierreEditableFileContents {...props} />
  );
}

function NumberedPlainEditableFileContents(props: EditableFileContentsProps) {
  const editorRef = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(
    props.focusMatchRef,
    () => (match) => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus({ preventScroll: true });
      if (match) {
        editor.setSelectionRange(match.startOffset, match.endOffset);
        // Both source surfaces use the same unwrapped code font and line metrics.
        editor.scrollTo({
          top: match.top - editor.clientHeight / 2,
          left: match.left - editor.clientWidth / 2,
        });
      }
    },
    [],
  );
  const gutterRef = useRef<HTMLDivElement>(null);
  const lineCount = props.contents.split("\n").length;
  const numbers = useMemo(
    () =>
      lineCount <= MAX_PLAIN_NUMBERED_LINES
        ? Array.from({ length: lineCount }, (_, index) => (
            <span key={index} className="editor-file-editor__gutter-line">
              {index + 1}
            </span>
          ))
        : null,
    [lineCount],
  );
  const syncGutter = useCallback(() => {
    if (editorRef.current && gutterRef.current)
      gutterRef.current.style.transform = `translateY(${-editorRef.current.scrollTop}px)`;
  }, []);
  useEffect(syncGutter, [props.contents, props.hidden, syncGutter]);
  return (
    <div className="editor-file-editor-wrap" hidden={props.hidden}>
      {numbers ? (
        <div className="editor-file-editor__gutter" aria-hidden="true">
          <div ref={gutterRef}>{numbers}</div>
        </div>
      ) : null}
      <textarea
        ref={editorRef}
        className="editor-file-editor"
        aria-label={`Edit ${props.path}`}
        aria-busy={props.saving}
        aria-invalid={props.invalid ? "true" : undefined}
        value={props.contents}
        spellCheck={false}
        wrap="off"
        onScroll={syncGutter}
        onChange={(event) => props.onContentsChange(event.target.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
            event.preventDefault();
            props.onSave();
          }
        }}
      />
    </div>
  );
}

function filePreviewRowOffset(rows: number): string {
  return `calc(var(--editor-file-padding, 1rem) + ${rows} * var(--editor-file-line-height, 1.65) * 1em)`;
}

function filePreviewRowSpan(rows: number): string {
  return `calc(${rows} * var(--editor-file-line-height, 1.65) * 1em)`;
}

function FilePreviewChangeGutter(props: {
  ranges: readonly EditorGutterChangeRange[];
  subtle: boolean;
}) {
  return (
    <div
      className="editor-file-viewer__change-gutter"
      data-subtle={props.subtle ? "true" : undefined}
      aria-hidden="true"
    >
      {props.ranges.map((range) =>
        range.kind === "deleted" ? (
          <span
            key={`deleted-${range.startLine}`}
            className="editor-file-viewer__change-notch"
            data-change-start={range.startLine}
            style={{ top: filePreviewRowOffset(range.startLine) }}
          />
        ) : (
          <span
            key={`${range.kind}-${range.startLine}-${range.endLine}`}
            className="editor-file-viewer__change-bar"
            data-change={range.kind}
            data-change-start={range.startLine}
            style={{
              top: filePreviewRowOffset(range.startLine - 1),
              height: filePreviewRowSpan(range.endLine - range.startLine + 1),
            }}
          />
        ),
      )}
    </div>
  );
}

// Mimics indented code lines so the placeholder reads as a file body
// instead of a generic spinner block.
const FILE_PREVIEW_SKELETON_LINES = [
  { indent: 0, width: "w-5/12" },
  { indent: 0, width: "w-8/12" },
  { indent: 1, width: "w-10/12" },
  { indent: 1, width: "w-7/12" },
  { indent: 2, width: "w-9/12" },
  { indent: 2, width: "w-4/12" },
  { indent: 1, width: "w-6/12" },
  { indent: 0, width: "w-3/12" },
  { indent: 0, width: "w-7/12" },
  { indent: 1, width: "w-9/12" },
  { indent: 1, width: "w-5/12" },
  { indent: 0, width: "w-2/12" },
];

function FilePreviewLoadingState() {
  return (
    <div
      className="min-h-0 flex-1 space-y-2.5 overflow-hidden px-3 py-3"
      role="status"
      aria-label="Loading file..."
    >
      {FILE_PREVIEW_SKELETON_LINES.map((line) => (
        <div key={`${line.indent}-${line.width}`} className="flex h-3 items-center gap-2">
          <Skeleton className="h-2.5 w-5 shrink-0 rounded-full opacity-60" />
          <Skeleton
            className={cn("h-2.5 rounded-full", line.width)}
            style={{ marginLeft: `${line.indent * 1}rem` }}
          />
        </div>
      ))}
      <span className="sr-only">Loading file...</span>
    </div>
  );
}

export interface WorkspaceFilePreviewProps {
  workspaceRoot: string | null;
  /**
   * Workspace-relative path of the previewed file. Binary previews (images,
   * PDFs) may instead be absolute paths outside the workspace — e.g. a
   * session's scratch directory — served by the local-image route, which never
   * touch the workspace-relative file-read RPC.
   */
  filePath: string | null;
  /**
   * Initial markdown render mode per file. Editor and dock file panes default
   * to rendered Preview; omit (or pass false) for source-first surfaces such
   * as the Explorer pane. The header toggle still lets the user flip either
   * way. Use the controlled mode to preserve choices across preview remounts.
   */
  markdownPreviewDefault?: boolean;
  /** Controlled mode for surfaces that preserve choices across preview remounts. */
  markdownPreviewEnabled?: boolean;
  onMarkdownPreviewChange?: (rendered: boolean) => void;
  /** Enables guarded editing for complete, supported files inside the workspace. */
  editable?: boolean;
  /** Keeps the file watcher bounded to a currently visible preview surface. */
  liveRevalidationEnabled?: boolean;
  /** Shown when no file is selected yet. */
  emptyState?: ReactNode;
  onReferenceInChat?: ((reference: ChatFileReference) => void) | undefined;
  onAskWhyInChat?: ((reference: ChatFileReference) => void) | undefined;
  onCommentInChat?: ((comment: FileCommentSelection) => void) | undefined;
  onEditFile?: ((filePath: string) => void) | undefined;
}

export function WorkspaceFilePreview(props: WorkspaceFilePreviewProps) {
  const liveRevalidationEnabled = props.liveRevalidationEnabled ?? true;
  const { resolvedTheme } = useTheme();
  const diffThemeName = resolveDiffThemeName(resolvedTheme);
  const diffNavigationRef = useRef<WorkspaceFileDiffPreviewHandle>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const focusMatchRef = useRef<FocusFileMatch>(null);
  const [sourceViewport, setSourceViewport] = useState<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const [fileFind, setFileFind] = useState<{ key: string; initialQuery: string } | null>(null);
  const [diffViewOverride, setDiffViewOverride] = useState<{
    key: string;
    enabled: boolean;
  } | null>(null);
  const taskWriteQueueRef = useRef<Promise<void>>(Promise.resolve());
  const latestTaskWriteVersionRef = useRef({ next: 0, byFile: new Map<string, number>() });
  const taskFileDiskVersionRef = useRef(new Map<string, string>());
  const {
    filePath: requestedFilePath,
    onAskWhyInChat,
    onCommentInChat,
    onReferenceInChat,
    workspaceRoot,
  } = props;
  const queryClient = useQueryClient();
  // A workspace-relative reference that fails to read may actually live under
  // an ancestor of the workspace root (agents sometimes emit paths relative to
  // a parent folder, e.g. `Claude/Outbox/note.md` for a thread rooted at
  // `.../Claude/Skills`). When the read errors, the server locates the real
  // file and the preview reopens it as an absolute path through the existing
  // preview-grant flow. The relocation is held in state keyed by the requested
  // reference so the swap cannot oscillate with the failed read it replaces.
  const [relocation, setRelocation] = useState<{
    requestedKey: string;
    fullPath: string;
  } | null>(null);
  const relocationRequestKey = `${workspaceRoot ?? ""}\0${requestedFilePath ?? ""}`;
  const relocatedFullPath =
    relocation?.requestedKey === relocationRequestKey ? relocation.fullPath : null;
  const [binaryPreviewErrorKey, setBinaryPreviewErrorKey] = useState<string | null>(null);
  const [binaryPreviewRevision, setBinaryPreviewRevision] = useState(0);
  const [binaryPreviewReloading, setBinaryPreviewReloading] = useState(false);
  const filePath = relocatedFullPath ?? requestedFilePath;
  const markdownPreviewDefault = props.markdownPreviewDefault ?? false;
  const fileIsImage = filePath !== null && isSupportedLocalImagePath(filePath);
  const fileIsPdf = filePath !== null && isSupportedLocalPdfPath(filePath);
  const fileIsLocalAbsolute = filePath !== null && isLocalAbsolutePath(filePath);
  const fileIsWorkspaceRelative = filePath !== null && isWorkspaceRelativePathSafe(filePath);
  const fileIsScratchBinaryPreview =
    filePath !== null && (fileIsImage || fileIsPdf) && isScratchWorkspacePath(filePath);
  const fileNeedsLocalPreviewGrant =
    filePath !== null && fileIsLocalAbsolute && !fileIsScratchBinaryPreview;
  const fileIsMarkdown = filePath !== null && isMarkdownPreviewablePath(filePath);
  // Per-file override of the markdown-preview default. Deriving (instead of
  // syncing state in an effect) means switching files applies the default in
  // the same render, with no stale-value flash, and the override dies with its
  // file automatically.
  const [markdownPreviewOverride, setMarkdownPreviewOverride] = useState<{
    filePath: string | null;
    rendered: boolean;
  } | null>(null);
  const markdownPreviewEnabled =
    props.markdownPreviewEnabled ??
    (markdownPreviewOverride !== null && markdownPreviewOverride.filePath === filePath
      ? markdownPreviewOverride.rendered
      : markdownPreviewDefault);
  const localPreviewGrantQuery = useQuery(
    projectLocalPreviewGrantQueryOptions({
      path: filePath,
      enabled: fileNeedsLocalPreviewGrant,
    }),
  );
  const localPreviewGrant =
    fileNeedsLocalPreviewGrant && isLocalPreviewGrantUsable(localPreviewGrantQuery.data)
      ? (localPreviewGrantQuery.data?.grant ?? null)
      : null;
  const binaryPreviewKey = `${props.workspaceRoot ?? ""}\0${filePath ?? ""}\0${localPreviewGrant ?? ""}\0${binaryPreviewRevision}`;
  const fileQuery = useQuery(
    projectReadFileQueryOptions({
      cwd: props.workspaceRoot,
      relativePath: filePath,
      previewGrant: localPreviewGrant,
      // Images and PDFs are binary: they stream through the local-image HTTP
      // route instead of the text file-read RPC.
      enabled:
        liveRevalidationEnabled &&
        filePath !== null &&
        !fileIsImage &&
        !fileIsPdf &&
        (fileNeedsLocalPreviewGrant ? localPreviewGrant !== null : props.workspaceRoot !== null),
    }),
  );
  const resolvedWorkspaceRelativePath =
    fileQuery.data && isWorkspaceRelativePathSafe(fileQuery.data.relativePath)
      ? fileQuery.data.relativePath
      : null;
  // An absolute reference may point to a sibling worktree. Only derive its
  // Git/watch scope after the existing preview grant and file read succeeded.
  const grantedAbsoluteFile =
    fileIsLocalAbsolute && localPreviewGrant && fileQuery.data && !fileQuery.data.symlink
      ? filePath
      : null;
  const fileScopeCwd = resolvedWorkspaceRelativePath
    ? workspaceRoot
    : grantedAbsoluteFile
      ? parentDirectoryFromPath(grantedAbsoluteFile)
      : null;
  const fileScopePath =
    resolvedWorkspaceRelativePath ??
    (grantedAbsoluteFile ? basenameOfPath(grantedAbsoluteFile) : null);
  const watchedFileCwd = fileScopeCwd ?? workspaceRoot;
  const watchedWorkspaceRelativePath =
    fileScopePath ??
    ((fileIsImage || fileIsPdf) &&
    workspaceRoot &&
    requestedFilePath &&
    isWorkspaceRelativePathSafe(requestedFilePath)
      ? requestedFilePath
      : null);
  const handleWatchedFileChange = useCallback(
    (event: ProjectFileChangeEvent) => {
      if (!watchedFileCwd || !watchedWorkspaceRelativePath) return;
      void refetchFreshProjectFileQuery(queryClient, {
        cwd: workspaceRoot,
        relativePath: filePath,
      });
      // The read-only change gutter and any mounted Source control / diff pane
      // render from the active working-tree diff queries, so refresh them now
      // (serialized on the shared Git queue); a bare invalidation would leave
      // them stale until the window regains focus. Only active variants are
      // re-read, so an idle workspace costs nothing here.
      void refreshGitAfterFileWrite(queryClient, watchedFileCwd);
      if (fileIsImage || fileIsPdf) {
        setBinaryPreviewReloading(true);
        setBinaryPreviewRevision((current) => current + 1);
      }
      if (event.type === "changed" && !grantedAbsoluteFile) {
        setRelocation((current) =>
          current?.requestedKey === relocationRequestKey ? null : current,
        );
        setBinaryPreviewErrorKey((current) => (current === relocationRequestKey ? null : current));
      }
    },
    [
      fileIsImage,
      fileIsPdf,
      queryClient,
      relocationRequestKey,
      filePath,
      watchedFileCwd,
      grantedAbsoluteFile,
      watchedWorkspaceRelativePath,
      workspaceRoot,
    ],
  );
  useProjectFileChangeSubscription({
    cwd: watchedFileCwd,
    relativePath: watchedWorkspaceRelativePath,
    enabled: liveRevalidationEnabled && watchedWorkspaceRelativePath !== null,
    onChange: handleWatchedFileChange,
  });

  // Out-of-root relocation kicks in only after the workspace-relative text
  // read or binary preview has actually failed. A reference the read RPC or
  // local-preview route can still serve must always win over a same-named file
  // outside the root. Keeping the resolver active after relocation lets normal
  // workspace file invalidation restore that priority when the local file is
  // created later.
  const binaryPreviewFailed = binaryPreviewErrorKey === relocationRequestKey;
  const fileReadFailedWithoutContents =
    fileQuery.isError &&
    fileQuery.data === undefined &&
    !isRpcCapacityExceededError(fileQuery.error);
  const outOfRootResolutionEnabled =
    workspaceRoot !== null &&
    requestedFilePath !== null &&
    isWorkspaceRelativePathSafe(requestedFilePath) &&
    (fileReadFailedWithoutContents || binaryPreviewFailed || relocatedFullPath !== null);
  const outOfRootResolutionQuery = useQuery(
    projectResolveOutOfRootFileReferenceQueryOptions({
      cwd: workspaceRoot,
      relativePath: requestedFilePath,
      enabled: outOfRootResolutionEnabled,
    }),
  );
  const resolvedOutOfRootFullPath = outOfRootResolutionQuery.data?.fullPath ?? null;
  const locatingOutOfRootFile =
    outOfRootResolutionEnabled &&
    (relocatedFullPath === null || fileQuery.data === undefined) &&
    (outOfRootResolutionQuery.isPending || outOfRootResolutionQuery.isFetching);
  useEffect(() => {
    if (!outOfRootResolutionEnabled || !outOfRootResolutionQuery.isSuccess) {
      return;
    }
    if (resolvedOutOfRootFullPath !== null) {
      setRelocation((current) =>
        current?.requestedKey === relocationRequestKey &&
        current.fullPath === resolvedOutOfRootFullPath
          ? current
          : { requestedKey: relocationRequestKey, fullPath: resolvedOutOfRootFullPath },
      );
      return;
    }
    setRelocation((current) => (current?.requestedKey === relocationRequestKey ? null : current));
    setBinaryPreviewErrorKey((current) => (current === relocationRequestKey ? null : current));
  }, [
    outOfRootResolutionEnabled,
    outOfRootResolutionQuery.isSuccess,
    relocationRequestKey,
    resolvedOutOfRootFullPath,
  ]);
  const handleBinaryPreviewReady = useCallback(() => {
    setBinaryPreviewReloading(false);
    setBinaryPreviewErrorKey((current) => (current === relocationRequestKey ? null : current));
  }, [relocationRequestKey]);
  const handleBinaryPreviewError = useCallback(() => {
    setBinaryPreviewReloading(false);
    setBinaryPreviewErrorKey(relocationRequestKey);
  }, [relocationRequestKey]);

  const fileContents = fileQuery.data?.contents ?? "";
  const showMarkdownPreview = fileIsMarkdown && markdownPreviewEnabled;
  const editor = useWorkspaceFileEditorBuffer({
    cwd: workspaceRoot,
    filePath,
    enabled: Boolean(props.editable && fileIsWorkspaceRelative),
    file: fileQuery.data,
  });
  const editableDocument =
    props.editable &&
    fileIsWorkspaceRelative &&
    workspaceRoot &&
    fileQuery.data &&
    editor.readOnlyReason === null
      ? fileQuery.data
      : null;
  const activeEditBuffer =
    editableDocument && editor.canEdit
      ? {
          key: editor.state.key!,
          contents: editor.state.value,
          saving: editor.state.saving,
          error: editor.state.saveError,
        }
      : null;
  const editBufferDirty = editor.dirty;
  const editBufferExternallyChanged =
    editBufferDirty &&
    editableDocument != null &&
    editor.state.format?.expectedVersion !== editableDocument.version;
  const displayedFileContents = activeEditBuffer?.contents ?? fileContents;
  const lineCount =
    displayedFileContents.length === 0 ? 0 : displayedFileContents.split("\n").length;
  const readOnlyReason =
    !props.editable || showMarkdownPreview || fileQuery.data === undefined
      ? null
      : !fileIsWorkspaceRelative
        ? "Only files inside the project can be edited."
        : editor.readOnlyReason;
  const handleEditBufferChange = editor.handleChange;
  const handleEditBufferSave = editor.save;

  const handleFileReload = useCallback(() => {
    if (!filePath) return;
    if (fileIsImage || fileIsPdf) {
      setBinaryPreviewReloading(true);
      setBinaryPreviewRevision((current) => current + 1);
      return;
    }
    void refetchFreshProjectFileQuery(queryClient, {
      cwd: workspaceRoot,
      relativePath: filePath,
    });
    if (fileScopeCwd) void refreshGitAfterFileWrite(queryClient, fileScopeCwd);
  }, [fileIsImage, fileIsPdf, filePath, queryClient, workspaceRoot, fileScopeCwd]);

  const handleEditBufferReload = editor.reloadFromDisk;
  // Wait for the file read before asking for the working-tree diff: while the
  // read is pending the editable document is still unresolved, and an editor
  // that turns out to be editable never needs the read-only gutter.
  const changeGutterEnabled =
    liveRevalidationEnabled &&
    fileScopeCwd !== null &&
    fileScopePath !== null &&
    fileQuery.data !== undefined &&
    !fileQuery.data.symlink &&
    !fileQuery.data.truncated &&
    !fileIsImage &&
    !fileIsPdf &&
    !showMarkdownPreview &&
    editableDocument === null;
  const workingTreeDiffQuery = useQuery(
    gitWorkingTreeDiffQueryOptions({
      cwd: fileScopeCwd,
      filePath: fileScopePath,
      enabled: changeGutterEnabled,
    }),
  );
  const workingTreePatch = changeGutterEnabled ? workingTreeDiffQuery.data?.patch : undefined;
  const {
    ranges: changeRanges,
    wholeFileAddition: changeGutterSubtle,
    fileDiff,
  } = useMemo(
    () => extractEditorGutterChanges(workingTreePatch, fileScopePath),
    [workingTreePatch, fileScopePath],
  );
  const previewKey = `${workspaceRoot ?? ""}\0${filePath ?? ""}`;
  if (diffViewOverride !== null && diffViewOverride.key !== previewKey) {
    setDiffViewOverride(null);
  }
  const showDiffPreview =
    fileDiff !== null &&
    changeRanges.length > 0 &&
    diffViewOverride?.key === previewKey &&
    diffViewOverride.enabled;
  const canFindSource =
    liveRevalidationEnabled && fileQuery.data !== undefined && !fileIsImage && !fileIsPdf;
  if (fileFind && (fileFind.key !== previewKey || !canFindSource)) setFileFind(null);
  const findingSource =
    canFindSource && fileFind?.key === previewKey && !showMarkdownPreview && !showDiffPreview;
  const changeNavigationRef = useRef({ key: previewKey, patch: workingTreePatch, index: -1 });
  const selectSourceChange = (index: number) => {
    const container = sourceViewport;
    if (!container) return;
    const markers = container.querySelectorAll<HTMLElement>("[data-change-start]");
    const marker = markers[index];
    if (!marker) return;
    changeNavigationRef.current = { key: previewKey, patch: workingTreePatch, index };
    container.scrollTo({
      top:
        container.scrollTop +
        marker.getBoundingClientRect().top -
        container.getBoundingClientRect().top -
        container.clientHeight / 3,
      behavior: "instant",
    });
  };
  const goToChange = (direction: -1 | 1) => {
    if (showDiffPreview) {
      diffNavigationRef.current?.goToChange(direction);
      return;
    }
    if (changeRanges.length === 0) return;
    const previous = changeNavigationRef.current;
    const current =
      previous.key === previewKey && previous.patch === workingTreePatch ? previous.index : -1;
    selectSourceChange(
      current === -1
        ? direction === 1
          ? 0
          : changeRanges.length - 1
        : (current + direction + changeRanges.length) % changeRanges.length,
    );
  };
  // Highlight -> floating "Add to chat" -> reference that points at exactly what
  // was selected, mirroring the transcript flow. In the source view the DOM
  // mirrors the file's lines/columns 1:1, so a selection resolves to an exact
  // `line 12:5-12` span. The rendered-markdown view restructures the source
  // (paragraphs, lists, headings), so a selection there cannot map back to a
  // line range; it references the selected text verbatim instead, the same
  // snippet shape the diff view uses.
  const readPreviewSelection = (container: HTMLElement): Omit<ChatFileReference, "path"> | null =>
    showMarkdownPreview ? getSelectionSnippetWithin(container) : getSelectionWithin(container);
  const commitPreviewSelection = (selection: Omit<ChatFileReference, "path">) => {
    if (filePath) {
      onReferenceInChat?.({ path: filePath, ...selection });
    }
  };
  const previewSelectionAction = useCodeSelectionAction({
    enabled:
      Boolean(onReferenceInChat && filePath) &&
      !showDiffPreview &&
      (showMarkdownPreview || !editableDocument),
    readSelection: readPreviewSelection,
    onCommit: commitPreviewSelection,
  });
  // Hover "+" gutter affordance + inline "Local comment" box. Offered only in
  // the source view, where the DOM mirrors the file's lines 1:1 so the hovered
  // `.line` resolves to an exact line number (the rendered-markdown view
  // restructures the source and cannot map a row back to a file line).
  const lineCommentingEnabled =
    Boolean(onCommentInChat && filePath) &&
    !showMarkdownPreview &&
    !showDiffPreview &&
    !editableDocument;
  const lineCommenting = useFileLineCommenting({
    enabled: lineCommentingEnabled,
    resetKey: filePath,
  });
  const commitLineComment = (
    selection: Pick<FileCommentSelection, "startLine" | "endLine" | "text">,
  ) => {
    if (filePath) {
      onCommentInChat?.({ path: filePath, ...selection });
    }
  };
  // Right-click references the selection (line range in the source view,
  // quoted snippet in the rendered-markdown view), otherwise the whole file.
  const handleContentsContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!filePath) {
      return;
    }
    event.preventDefault();
    const selection = sourceViewport ? readPreviewSelection(sourceViewport) : null;
    void showFileReferenceContextMenu({
      path: filePath,
      position: { x: event.clientX, y: event.clientY },
      selection,
      onReferenceInChat,
      onAskWhyInChat,
    });
  };
  // Clicking a task checkbox in the markdown preview persists the toggle to
  // disk: optimistic cache update first, ordered write-through after, refetch
  // on failure so the preview never drifts from the file.
  const handleTaskToggle = ({ sourceLine, checked }: { sourceLine: number; checked: boolean }) => {
    if (!workspaceRoot || !filePath) {
      return;
    }
    const options = projectReadFileQueryOptions({ cwd: workspaceRoot, relativePath: filePath });
    const current = queryClient.getQueryData(options.queryKey);
    if (
      !current ||
      current.truncated ||
      current.version === null ||
      current.encoding === null ||
      current.lineEnding === null ||
      current.lineEnding === "mixed"
    ) {
      return;
    }
    const nextContents = toggleMarkdownTaskMarker(
      editor.canEdit ? editor.state.value : current.contents,
      sourceLine,
      checked,
    );
    if (nextContents === null) {
      return;
    }
    // No API means no write can happen — bail before the optimistic update
    // so the preview never shows a toggle that was silently dropped.
    const api = readNativeApi();
    if (!api) {
      return;
    }
    if (editor.canEdit) {
      editor.handleChange(nextContents);
      editor.save();
      return;
    }
    queryClient.setQueryData(options.queryKey, { ...current, contents: nextContents });
    // The read RPC may have resolved a bare/partial reference (e.g. a clicked
    // `notes.md`) to its real nested path. Write back to that resolved path,
    // not the opened reference, so the toggle lands on the file we read from
    // instead of creating a stray file at the workspace root.
    const writeRelativePath = current.relativePath;
    const writeVersionOnDisk = current.version;
    const writeEncoding = current.encoding;
    const writeLineEnding = current.lineEnding;
    // Writes carry the full file contents, so serialize them: a slower earlier
    // checkbox write must never land after a newer toggle and erase it.
    const fileKey = `${workspaceRoot}\0${filePath}`;
    if (!taskFileDiskVersionRef.current.has(fileKey)) {
      taskFileDiskVersionRef.current.set(fileKey, writeVersionOnDisk);
    }
    const writeVersion = latestTaskWriteVersionRef.current.next + 1;
    latestTaskWriteVersionRef.current.next = writeVersion;
    latestTaskWriteVersionRef.current.byFile.set(fileKey, writeVersion);
    taskWriteQueueRef.current = taskWriteQueueRef.current
      .catch(() => undefined)
      .then(async () => {
        const result = await api.projects.writeFile({
          cwd: workspaceRoot,
          relativePath: writeRelativePath,
          contents: nextContents,
          expectedVersion: taskFileDiskVersionRef.current.get(fileKey) ?? writeVersionOnDisk,
          encoding: writeEncoding,
          lineEnding: writeLineEnding,
        });
        taskFileDiskVersionRef.current.set(fileKey, result.version);
        queryClient.setQueryData<ProjectReadFileResult>(options.queryKey, (cached) =>
          cached ? { ...cached, version: result.version } : cached,
        );
      })
      .then(() => undefined)
      .catch(() => {
        if (latestTaskWriteVersionRef.current.byFile.get(fileKey) !== writeVersion) {
          return;
        }
        taskFileDiskVersionRef.current.delete(fileKey);
        void queryClient.invalidateQueries({ queryKey: options.queryKey });
      });
    void taskWriteQueueRef.current;
  };
  const handleMarkdownPreviewChange = (rendered: boolean) => {
    setFileFind(null);
    setDiffViewOverride({ key: previewKey, enabled: false });
    setMarkdownPreviewOverride({ filePath, rendered });
    props.onMarkdownPreviewChange?.(rendered);
  };
  const openFileFind = () => {
    if (findingSource && findInputRef.current) {
      findInputRef.current.focus();
      findInputRef.current.select();
      return;
    }
    const selected = window.getSelection();
    const initialQuery =
      selected &&
      !selected.isCollapsed &&
      previewRef.current?.contains(selected.anchorNode) &&
      previewRef.current.contains(selected.focusNode)
        ? selected.toString().slice(0, 200)
        : "";
    if (showMarkdownPreview) handleMarkdownPreviewChange(false);
    if (showDiffPreview) setDiffViewOverride(null);
    setFileFind({ key: previewKey, initialQuery });
  };
  const closeFileFind = (match: FileFindMatch | null) => {
    flushSync(() => setFileFind(null));
    if (focusMatchRef.current) focusMatchRef.current(match);
    else previewRef.current?.focus({ preventScroll: true });
  };
  // Toggling a task rewrites the file, so only enable it when the preview
  // holds the complete contents (writing a truncated read would corrupt it).
  const canToggleTasks =
    props.workspaceRoot !== null &&
    fileIsWorkspaceRelative &&
    fileQuery.data !== undefined &&
    !fileQuery.data.truncated &&
    fileQuery.data.version !== null &&
    fileQuery.data.encoding !== null &&
    fileQuery.data.lineEnding !== null &&
    fileQuery.data.lineEnding !== "mixed" &&
    (!editBufferDirty || (editor.canEdit && !editor.state.saveError && !editor.state.conflict));
  const { onEditFile } = props;
  // The editor writes the path back in place, so it is offered only for
  // sources the shared editor rules consider writable (symlinks included).
  const editFile =
    onEditFile &&
    canToggleTasks &&
    !fileIsImage &&
    !fileIsPdf &&
    filePath !== null &&
    fileQuery.data !== undefined &&
    resolveWorkspaceFileEditorReadOnlyReason(fileQuery.data) === null
      ? () => onEditFile(filePath)
      : undefined;

  if (!props.workspaceRoot && !fileIsLocalAbsolute && !fileIsScratchBinaryPreview) {
    return (
      <PanelStateMessage density="compact" fill="flex">
        <p>No workspace is attached to this chat.</p>
      </PanelStateMessage>
    );
  }

  if (!filePath) {
    return (
      props.emptyState ?? (
        <PanelStateMessage density="compact" fill="flex">
          <p>Select a file from the explorer.</p>
        </PanelStateMessage>
      )
    );
  }
  if (fileNeedsLocalPreviewGrant && !localPreviewGrant) {
    if (localPreviewGrantQuery.error) {
      return (
        <PanelStateMessage density="compact" fill="flex" className="items-start justify-start p-3">
          <p className="text-left text-ui-sm text-destructive/85">
            {localPreviewGrantQuery.error instanceof Error
              ? localPreviewGrantQuery.error.message
              : "Could not create local file preview grant."}
          </p>
        </PanelStateMessage>
      );
    }
    return <FilePreviewLoadingState />;
  }

  if (fileIsPdf && locatingOutOfRootFile) {
    return <FilePreviewLoadingState />;
  }

  // PDFs own their full surface — toolbar (file name, page nav, zoom, Open) plus
  // the rendered page stack — so they skip the shared breadcrumb header here.
  if (fileIsPdf) {
    const openInTarget =
      props.workspaceRoot && isWorkspaceRelativePathSafe(filePath)
        ? joinWorkspaceRelativePath(props.workspaceRoot, filePath)
        : filePath;
    return (
      <PdfFilePreview
        key={binaryPreviewKey}
        filePath={filePath}
        cwd={props.workspaceRoot}
        previewGrant={localPreviewGrant}
        cacheKey={binaryPreviewRevision}
        onReload={handleFileReload}
        openInTarget={openInTarget}
        onPreviewReady={handleBinaryPreviewReady}
        onPreviewError={handleBinaryPreviewError}
      />
    );
  }

  const hoveredCommentLine = lineCommenting.hoveredLine;
  const activeCommentLine = lineCommenting.activeLine;
  const hasFileContents = fileQuery.data !== undefined;
  const fileReadError = fileQuery.error;
  const fileReadCapacityError = isRpcCapacityExceededError(fileReadError);
  const showFileReadErrorIndicator =
    hasFileContents && fileReadError !== null && !activeEditBuffer?.error;

  return (
    <div
      ref={previewRef}
      tabIndex={canFindSource ? -1 : undefined}
      data-file-find-scope={canFindSource || undefined}
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-[var(--color-background-surface)]"
    >
      <WorkspaceFilePreviewHeader
        workspaceRoot={props.workspaceRoot}
        filePath={filePath}
        isMarkdown={fileIsMarkdown}
        markdownPreviewEnabled={showMarkdownPreview}
        onMarkdownPreviewChange={handleMarkdownPreviewChange}
        onReferenceInChat={onReferenceInChat}
        onAskWhyInChat={onAskWhyInChat}
        contentsForCopy={fileIsImage || fileQuery.data === undefined ? null : displayedFileContents}
        truncated={fileQuery.data?.truncated ?? false}
        onFindSource={canFindSource ? openFileFind : undefined}
        onEditFile={editFile}
        dirty={editBufferDirty}
        saveState={
          activeEditBuffer
            ? activeEditBuffer.error
              ? "Save failed"
              : activeEditBuffer.saving
                ? "Saving..."
                : editBufferDirty
                  ? "Unsaved changes"
                  : "Saved"
            : undefined
        }
        onSave={activeEditBuffer ? editor.save : undefined}
        readOnlyReason={readOnlyReason}
        reloading={fileIsImage || fileIsPdf ? binaryPreviewReloading : fileQuery.isFetching}
        onReload={workspaceRoot && filePath ? handleFileReload : undefined}
      />
      {changeGutterEnabled && changeRanges.length > 0 ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-3 py-1 text-ui-xs text-muted-foreground">
          <div role="group" aria-label="File view" className="flex shrink-0 gap-0.5">
            <Toggle
              size="xs"
              pressed={!showDiffPreview}
              onPressedChange={() => setDiffViewOverride({ key: previewKey, enabled: false })}
              aria-label="Show source"
            >
              Source
            </Toggle>
            <Toggle
              size="xs"
              pressed={showDiffPreview}
              onPressedChange={() => {
                setFileFind(null);
                setDiffViewOverride({ key: previewKey, enabled: true });
              }}
              aria-label="Show uncommitted diff"
            >
              Diff
            </Toggle>
          </div>
          <span
            className="min-w-0 flex-1 truncate"
            title="Compared with Git HEAD; includes agent and manual edits."
          >
            Uncommitted changes
          </span>
          <span className="editor-file-change-legend" data-change="added">
            Added
          </span>
          {!showDiffPreview ? (
            <span className="editor-file-change-legend" data-change="modified">
              Modified
            </span>
          ) : null}
          <span className="editor-file-change-legend" data-change="deleted">
            Deleted
          </span>
          <DiffPanelChangeNavigationButtons
            navigation={{
              canGoToPrevious: true,
              canGoToNext: true,
              previousShortcutLabel: null,
              nextShortcutLabel: null,
              onGoToPrevious: () => goToChange(-1),
              onGoToNext: () => goToChange(1),
            }}
          />
        </div>
      ) : null}
      {activeEditBuffer?.error ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-destructive/25 bg-destructive/5 px-3 py-2 text-ui-sm text-destructive"
        >
          <span className="min-w-0 flex-1">{activeEditBuffer.error}</span>
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 font-medium text-foreground/80 hover:bg-foreground/8"
            onClick={handleEditBufferReload}
          >
            Reload from disk
          </button>
        </div>
      ) : editBufferExternallyChanged ? (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 border-b border-amber-500/25 bg-amber-500/5 px-3 py-2 text-ui-sm text-foreground/80"
        >
          <span className="min-w-0 flex-1">
            This file changed on disk. Your unsaved edits are preserved.
          </span>
          <button
            type="button"
            className="shrink-0 rounded-md px-2 py-1 font-medium text-foreground/80 hover:bg-foreground/8"
            onClick={handleEditBufferReload}
          >
            Reload from disk
          </button>
        </div>
      ) : showFileReadErrorIndicator ? (
        <div
          role={fileReadCapacityError ? "status" : "alert"}
          className={
            fileReadCapacityError
              ? "flex shrink-0 items-center border-b border-border/60 px-3 py-2 text-ui-sm text-muted-foreground"
              : "flex shrink-0 items-center border-b border-destructive/25 bg-destructive/5 px-3 py-2 text-ui-sm text-destructive"
          }
        >
          {fileReadCapacityError
            ? fileQuery.isFetching
              ? "Refreshing file..."
              : "File refresh delayed."
            : fileReadError instanceof Error
              ? fileReadError.message
              : "Could not refresh file."}
        </div>
      ) : null}
      {findingSource && fileFind ? (
        <FileSourceFindBar
          key={previewKey}
          initialQuery={fileFind.initialQuery}
          inputRef={findInputRef}
          viewport={sourceViewport}
          partial={fileQuery.data?.truncated === true}
          onClose={closeFileFind}
        />
      ) : null}
      {changeGutterEnabled && workingTreeDiffQuery.data?.truncated === true ? (
        <DiffTruncationWarning className="rounded-none border-x-0 border-t-0">
          Only part of this file&apos;s working-tree diff is available. Change markers may be
          incomplete.
        </DiffTruncationWarning>
      ) : null}
      {locatingOutOfRootFile ? (
        <FilePreviewLoadingState />
      ) : fileIsImage ? (
        <div
          className="editor-file-viewer min-h-0 flex-1 overflow-auto"
          onContextMenu={handleContentsContextMenu}
        >
          <LocalImagePreview
            key={binaryPreviewKey}
            src={filePath}
            cwd={props.workspaceRoot}
            previewGrant={localPreviewGrant}
            cacheKey={binaryPreviewRevision}
            alt={basenameOfPath(filePath)}
            className="min-h-full"
            imageClassName="max-h-[calc(100vh-13rem)]"
            onPreviewReady={handleBinaryPreviewReady}
            onPreviewError={handleBinaryPreviewError}
          />
        </div>
      ) : fileQuery.isLoading ? (
        <FilePreviewLoadingState />
      ) : !hasFileContents && fileReadError ? (
        <PanelStateMessage density="compact" fill="flex" className="items-start justify-start p-3">
          <p className="text-left text-ui-sm text-destructive/85">
            {fileReadError instanceof Error ? fileReadError.message : "Could not read file."}
          </p>
        </PanelStateMessage>
      ) : !hasFileContents ? (
        <FilePreviewLoadingState />
      ) : showDiffPreview && fileDiff ? (
        <WorkspaceFileDiffPreview
          key={previewKey}
          fileDiff={fileDiff}
          theme={resolvedTheme}
          navigationRef={diffNavigationRef}
        />
      ) : (
        <>
          {activeEditBuffer && editableDocument ? (
            <EditableFileContents
              key={activeEditBuffer.key}
              focusMatchRef={focusMatchRef}
              path={filePath}
              contents={activeEditBuffer.contents}
              cacheKey={activeEditBuffer.key}
              hidden={showMarkdownPreview || findingSource}
              themeName={diffThemeName}
              theme={resolvedTheme}
              saving={activeEditBuffer.saving}
              invalid={activeEditBuffer.error !== null}
              onContentsChange={handleEditBufferChange}
              onSave={() => {
                void handleEditBufferSave();
              }}
            />
          ) : null}
          {!activeEditBuffer || !editableDocument || showMarkdownPreview || findingSource ? (
            <div className="relative flex min-h-0 min-w-0 flex-1">
              <div
                ref={setSourceViewport}
                tabIndex={canFindSource ? 0 : undefined}
                className={cn(
                  "editor-file-viewer min-h-0 flex-1 overflow-auto",
                  showMarkdownPreview && "editor-file-viewer--markdown-preview",
                )}
                onContextMenu={handleContentsContextMenu}
                onMouseUp={previewSelectionAction.onContainerMouseUp}
                onMouseMove={lineCommenting.onContainerMouseMove}
                onMouseLeave={lineCommenting.onContainerMouseLeave}
              >
                {showMarkdownPreview ? (
                  <div className="editor-markdown-preview">
                    <ChatMarkdown
                      text={displayedFileContents}
                      cwd={markdownPreviewCwd(props.workspaceRoot, filePath)}
                      wikiLinkRoot={props.workspaceRoot ?? undefined}
                      isStreaming={false}
                      className="editor-markdown-preview__body text-sm leading-relaxed"
                      {...(canToggleTasks ? { onTaskToggle: handleTaskToggle } : {})}
                    />
                  </div>
                ) : (
                  <div className="editor-file-viewer__source">
                    <FileContentsView
                      path={filePath}
                      contents={displayedFileContents}
                      themeName={diffThemeName}
                    />
                    {changeRanges.length > 0 ? (
                      <FilePreviewChangeGutter ranges={changeRanges} subtle={changeGutterSubtle} />
                    ) : null}
                  </div>
                )}
                {!showMarkdownPreview && lineCount > 0 ? (
                  <span className="sr-only">{lineCount} lines</span>
                ) : null}
                {previewSelectionAction.pendingAction ? (
                  <TranscriptSelectionAction
                    left={previewSelectionAction.pendingAction.left}
                    top={previewSelectionAction.pendingAction.top}
                    placement={previewSelectionAction.pendingAction.placement}
                    onAddToChat={previewSelectionAction.commit}
                  />
                ) : null}
                {lineCommentingEnabled && hoveredCommentLine && !activeCommentLine ? (
                  <button
                    type="button"
                    className="editor-file-viewer__comment-add"
                    style={{
                      top: hoveredCommentLine.top,
                      left: hoveredCommentLine.left,
                      height: hoveredCommentLine.height,
                    }}
                    aria-label={`Comment on line ${hoveredCommentLine.lineNumber}`}
                    title="Comment"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={(event) => {
                      event.preventDefault();
                      event.stopPropagation();
                      lineCommenting.openComment(hoveredCommentLine);
                    }}
                  >
                    <span className="editor-file-viewer__comment-add-glyph">
                      <PlusIcon className="size-3.5" />
                    </span>
                  </button>
                ) : null}
                {lineCommentingEnabled && activeCommentLine ? (
                  <>
                    <div
                      className="editor-file-viewer__comment-line-highlight"
                      style={{ top: activeCommentLine.top, height: activeCommentLine.height }}
                      aria-hidden="true"
                    />
                    <FileLineCommentBox
                      lineLabel={formatFileCommentRange({
                        startLine: activeCommentLine.lineNumber,
                        endLine: activeCommentLine.lineNumber,
                      })}
                      top={activeCommentLine.top + activeCommentLine.height}
                      left={activeCommentLine.left}
                      width={Math.max(
                        240,
                        Math.min(
                          440,
                          activeCommentLine.containerWidth - activeCommentLine.left - 16,
                        ),
                      )}
                      onCancel={lineCommenting.closeComment}
                      onSubmit={(text) => {
                        commitLineComment({
                          startLine: activeCommentLine.lineNumber,
                          endLine: activeCommentLine.lineNumber,
                          text,
                        });
                        lineCommenting.closeComment();
                      }}
                    />
                  </>
                ) : null}
              </div>
              {!showMarkdownPreview && changeRanges.length > 0 ? (
                <WorkspaceFileChangeOverview
                  ranges={changeRanges}
                  lineCount={lineCount}
                  onSelectChange={selectSourceChange}
                />
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
