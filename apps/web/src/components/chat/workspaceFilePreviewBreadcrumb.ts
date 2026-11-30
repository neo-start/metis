import {
  isLocalAbsolutePath,
  isWindowsDrivePath,
  isWorkspaceRelativePathSafe,
  joinWorkspaceRelativePath,
} from "@synara/shared/path";

import { basenameOfPath } from "~/file-icons";

export interface WorkspaceFileBreadcrumbSegment {
  name: string;
  key: string;
  directoryPath: string | null;
}

function hasUnsafePathSegments(path: string): boolean {
  return path.includes("\0") || path.split(/[\\/]/).some((part) => part === "." || part === "..");
}

/** Keep navigation paths separate from their labels: splitting a displayed
 * path alone loses POSIX, drive and UNC roots. Unknown relative roots and
 * traversal-bearing paths stay readable without gaining navigation targets. */
export function workspaceFilePreviewBreadcrumbSegments(
  filePath: string,
  workspaceRoot: string | null,
): { prefixSegments: WorkspaceFileBreadcrumbSegment[]; fileSegment: string } {
  const normalizedPath = filePath.replaceAll("\\", "/");
  let pathSegments = normalizedPath.split("/").filter(Boolean);
  let directoryRoot: string | null = null;
  let rootName: string | null = null;
  let navigable = !hasUnsafePathSegments(filePath);

  if (isLocalAbsolutePath(filePath)) {
    if (normalizedPath.startsWith("//")) {
      // A UNC share is the first browsable root; a bare server is not a
      // filesystem directory and must never become a clickable crumb.
      if (pathSegments.length < 3) {
        return { prefixSegments: [], fileSegment: filePath };
      }
      directoryRoot = `//${pathSegments[0]}/${pathSegments[1]}`;
      rootName = directoryRoot;
      pathSegments = pathSegments.slice(2);
    } else if (isWindowsDrivePath(normalizedPath)) {
      directoryRoot = `${normalizedPath.slice(0, 2)}/`;
      rootName = normalizedPath.slice(0, 2);
      pathSegments = pathSegments.slice(1);
    } else {
      directoryRoot = "/";
      rootName = "/";
    }
  } else if (workspaceRoot) {
    directoryRoot = workspaceRoot;
    rootName = basenameOfPath(workspaceRoot.replace(/[\\/]+$/, "")) || workspaceRoot;
    navigable =
      navigable &&
      isWorkspaceRelativePathSafe(filePath) &&
      !/^[a-zA-Z]:/.test(filePath) &&
      isLocalAbsolutePath(workspaceRoot) &&
      !hasUnsafePathSegments(workspaceRoot);
  }

  const fileSegment = pathSegments.at(-1) ?? filePath;
  const prefixSegments: WorkspaceFileBreadcrumbSegment[] = [];
  if (rootName !== null && directoryRoot !== null && pathSegments.length > 0) {
    prefixSegments.push({
      name: rootName,
      key: directoryRoot,
      directoryPath: navigable ? directoryRoot : null,
    });
  }
  for (let index = 0; index < pathSegments.length - 1; index += 1) {
    const relativePath = pathSegments.slice(0, index + 1).join("/");
    const directoryPath = directoryRoot
      ? joinWorkspaceRelativePath(directoryRoot, relativePath)
      : null;
    prefixSegments.push({
      name: pathSegments[index]!,
      key: directoryPath ?? relativePath,
      directoryPath: navigable ? directoryPath : null,
    });
  }
  return { prefixSegments, fileSegment };
}

export interface CollapsedBreadcrumbLayout {
  visibleTail: number;
  showEllipsis: boolean;
}

interface BreadcrumbMeasurement {
  containerWidth: number;
  renderedFileWidth: number;
  prefixWidths: number[];
  ellipsisWidth: number;
  trailingReserveWidth: number;
}

function countTrailingCrumbsThatFit(
  prefixWidths: number[],
  availableWidth: number,
  initialUsedWidth: number,
): number {
  let usedWidth = initialUsedWidth;
  let visibleTail = 0;

  for (let index = prefixWidths.length - 1; index >= 0; index -= 1) {
    const nextWidth = prefixWidths[index] ?? 0;
    if (usedWidth + nextWidth > availableWidth) break;
    usedWidth += nextWidth;
    visibleTail += 1;
  }

  return visibleTail;
}

export function calculateBreadcrumbLayout(
  measurement: BreadcrumbMeasurement,
): CollapsedBreadcrumbLayout | null {
  const availableWidth = Math.max(
    0,
    measurement.containerWidth - measurement.renderedFileWidth - measurement.trailingReserveWidth,
  );
  const totalPrefixWidth = measurement.prefixWidths.reduce((sum, width) => sum + width, 0);
  if (totalPrefixWidth <= availableWidth) return null;

  const showEllipsis = measurement.ellipsisWidth <= availableWidth;
  const initialUsedWidth = showEllipsis ? measurement.ellipsisWidth : 0;
  return {
    visibleTail: countTrailingCrumbsThatFit(
      measurement.prefixWidths,
      availableWidth,
      initialUsedWidth,
    ),
    showEllipsis,
  };
}
