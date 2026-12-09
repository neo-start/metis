import { collectLiteralSubstringRanges } from "../components/chat/threadFind.logic";
import { findLastIndexAtOrBelow } from "./diffScrollSurface";

// Keep the complete result count even for dense, megabyte-sized plain-text previews.
// Only the passive paint window is bounded. Navigation can activate every match.
const PASSIVE_HIGHLIGHT_LIMIT = 2_000;

export interface FileFindMatch {
  startOffset: number;
  endOffset: number;
  top: number;
  left: number;
}

function indexSource(pre: HTMLPreElement, query: string) {
  const matches = collectLiteralSubstringRanges(pre.textContent ?? "", query);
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
  const rangeAt = (index: number, lastIndex = index): Range => {
    const { startOffset } = matches[index]!;
    const { endOffset } = matches[lastIndex]!;
    const start = nodeAt(startOffset);
    const end = nodeAt(endOffset - 1);
    const range = pre.ownerDocument.createRange();
    range.setStart(start.node, startOffset - start.start);
    range.setEnd(end.node, endOffset - end.start);
    return range;
  };
  return { matches, count: matches.length, rangeAt };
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
  let frame = 0;

  function paintVisibleHits() {
    if (!source) return;
    const { count, rangeAt } = source;
    if (count <= PASSIVE_HIGHLIGHT_LIMIT) {
      paintHits(Array.from({ length: count }, (_, index) => rangeAt(index)));
      return;
    }

    const box = viewport.getBoundingClientRect();
    const rectAt = (index: number) => rangeAt(index).getBoundingClientRect();
    const first = 1 + findLastIndexAtOrBelow(count, box.top, (index) => rectAt(index).bottom);
    const end = 1 + findLastIndexAtOrBelow(count, box.bottom, (index) => rectAt(index).top);
    const ranges: Range[] = [];
    // Subdivide dense visible lines by their rendered bounds. Logical offsets
    // in bidirectional source do not necessarily increase from left to right.
    function paintSpan(from: number, to: number) {
      if (from >= to || ranges.length >= PASSIVE_HIGHLIGHT_LIMIT) return;
      if (end - first > PASSIVE_HIGHLIGHT_LIMIT) {
        const bounds = rangeAt(from, to - 1).getBoundingClientRect();
        if (bounds.right < box.left || bounds.left > box.right) return;
        if (to - from > 1 && (bounds.left < box.left || bounds.right > box.right)) {
          const middle = from + Math.floor((to - from) / 2);
          paintSpan(from, middle);
          paintSpan(middle, to);
          return;
        }
      }
      const limit = Math.min(to, from + PASSIVE_HIGHLIGHT_LIMIT - ranges.length);
      for (let index = from; index < limit; index++) ranges.push(rangeAt(index));
    }
    paintSpan(first, end);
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
    source = body && query ? indexSource(body, query) : null;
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
  const resizeObserver = new ResizeObserver(schedulePaint);
  resizeObserver.observe(viewport);
  viewport.addEventListener("scroll", schedulePaint, { passive: true });
  return {
    select,
    activeMatch(): FileFindMatch | null {
      if (!source || activeIndex < 0) return null;
      const hit = source.rangeAt(activeIndex).getBoundingClientRect();
      const box = viewport.getBoundingClientRect();
      return {
        ...source.matches[activeIndex]!,
        top: hit.top - box.top + viewport.scrollTop,
        left: hit.left - box.left + viewport.scrollLeft,
      };
    },
    dispose() {
      observer.disconnect();
      resizeObserver.disconnect();
      viewport.removeEventListener("scroll", schedulePaint);
      cancelAnimationFrame(frame);
      paintHits([]);
      paintActive([]);
    },
  };
}
