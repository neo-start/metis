import { collectCaseInsensitiveSubstringRanges } from "../components/chat/threadFind.logic";
import { findLastIndexAtOrBelow } from "./diffScrollSurface";

// Keep the complete result count even for dense, megabyte-sized plain-text previews.
// Only the passive paint window is bounded. Navigation can activate every match.
const PASSIVE_HIGHLIGHT_LIMIT = 2_000;

function indexSource(pre: HTMLPreElement, query: string) {
  const matches = collectCaseInsensitiveSubstringRanges(pre.textContent ?? "", query);
  const nodes: { node: Text; start: number }[] = [];
  const walker = pre.ownerDocument.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.length) {
      nodes.push({ node, start: offset });
      offset += node.length;
    }
  }
  const nodeAt = (position: number) =>
    nodes[findLastIndexAtOrBelow(nodes.length, position, (index) => nodes[index]!.start)]!;
  const rangeAt = (index: number): Range => {
    const match = matches[index]!;
    const start = nodeAt(match.startOffset);
    const end = nodeAt(match.endOffset - 1);
    const range = pre.ownerDocument.createRange();
    range.setStart(start.node, match.startOffset - start.start);
    range.setEnd(end.node, match.endOffset - end.start);
    return range;
  };
  return { count: matches.length, rangeAt };
}

// Split panes share one CSS highlight registry. Each search releases only its own ranges.
function createHighlightLayer(name: string, priority: number) {
  const registry = globalThis.CSS?.highlights;
  let owned: Range[] = [];
  return (ranges: Range[]) => {
    if (!registry || typeof Highlight === "undefined") return;
    const layer = registry.get(name) ?? new Highlight();
    for (const previous of owned) layer.delete(previous);
    for (const range of ranges) layer.add(range);
    owned = ranges;
    if (layer.size) {
      layer.priority = priority;
      registry.set(name, layer);
    } else {
      registry.delete(name);
    }
  };
}

/** Index only rendered source text; syntax tokens, line numbers and diff gutters do not split hits. */
export function watchFileSourceMatches(
  viewport: HTMLElement,
  query: string,
  onMatchCount: (count: number, activeIndex: number) => void,
) {
  const paintHits = createHighlightLayer("metis-file-find", 0);
  const paintActive = createHighlightLayer("metis-file-find-active", 1);
  let body: HTMLPreElement | null = null;
  let source: ReturnType<typeof indexSource> | null = null;
  let activeIndex = -1;
  let paintedFrom = -1;
  let frame = 0;

  function paintVisibleHits() {
    if (!source) return;
    const { count, rangeAt } = source;
    const top = viewport.getBoundingClientRect().top;
    const first =
      count <= PASSIVE_HIGHLIGHT_LIMIT
        ? 0
        : Math.min(
            count - PASSIVE_HIGHLIGHT_LIMIT,
            1 +
              findLastIndexAtOrBelow(
                count,
                top,
                (index) => rangeAt(index).getBoundingClientRect().bottom,
              ),
          );
    if (first === paintedFrom) return;
    paintedFrom = first;
    const ranges = Array.from({ length: Math.min(count, PASSIVE_HIGHLIGHT_LIMIT) }, (_, n) =>
      rangeAt(first + n),
    );
    paintHits(ranges);
  }

  function select(index: number) {
    const count = source?.count ?? 0;
    activeIndex = Math.min(Math.max(index, 0), count - 1);
    const range = activeIndex < 0 ? null : source!.rangeAt(activeIndex);
    paintActive(range ? [range] : []);
    if (range) {
      const hit = range.getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      const top =
        hit.top < box.top || hit.bottom > box.top + viewport.clientHeight
          ? hit.top - box.top - (viewport.clientHeight - hit.height) / 2
          : 0;
      const left =
        hit.left < box.left
          ? hit.left - box.left
          : Math.max(0, hit.right - box.left - viewport.clientWidth);
      if (top || left) viewport.scrollBy({ top, left });
    }
    onMatchCount(count, activeIndex);
  }

  function reindex(records?: MutationRecord[]) {
    const next =
      Array.from(viewport.querySelectorAll<HTMLPreElement>(".editor-file-viewer__source pre")).find(
        (pre) => pre.getClientRects().length > 0,
      ) ?? null;
    if (records && next === body && !records.some((record) => body?.contains(record.target)))
      return;
    body = next;
    source = body && query.trim() ? indexSource(body, query) : null;
    paintedFrom = -1;
    if (!source) paintHits([]);
    select(activeIndex);
    paintVisibleHits();
  }

  function schedulePaint() {
    if (!frame && source && source.count > PASSIVE_HIGHLIGHT_LIMIT) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        paintVisibleHits();
      });
    }
  }

  reindex();
  // Suspense replaces the plain pre with Shiki after the highlighter loads.
  const observer = new MutationObserver(reindex);
  observer.observe(viewport, { childList: true, subtree: true, characterData: true });
  viewport.addEventListener("scroll", schedulePaint, { passive: true });
  return {
    select,
    dispose() {
      observer.disconnect();
      viewport.removeEventListener("scroll", schedulePaint);
      cancelAnimationFrame(frame);
      paintHits([]);
      paintActive([]);
    },
  };
}
