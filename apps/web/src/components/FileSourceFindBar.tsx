import { useEffect, useRef, useState, type RefObject } from "react";

import { watchFileSourceMatches, type FileFindMatch } from "~/lib/fileSourceFind";
import { FindBar } from "./chat/FindBar";
import { stepThreadFindIndex } from "./chat/threadFind.logic";

export function FileSourceFindBar(props: {
  initialQuery: string;
  inputRef: RefObject<HTMLInputElement | null>;
  viewport: HTMLDivElement | null;
  partial: boolean;
  onClose: (match: FileFindMatch | null) => void;
}) {
  const { inputRef, viewport } = props;
  const [query, setQuery] = useState(props.initialQuery);
  const [results, setResults] = useState({ count: 0, index: -1 });
  const matches = useRef<ReturnType<typeof watchFileSourceMatches> | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [inputRef]);

  useEffect(() => {
    if (!viewport) {
      setResults({ count: 0, index: -1 });
      return;
    }
    const search = watchFileSourceMatches(viewport, query, (count, index) => {
      setResults({ count, index });
    });
    matches.current = search;
    return () => {
      search.dispose();
      matches.current = null;
    };
  }, [query, viewport]);

  return (
    <div className="flex shrink-0 justify-end px-2 py-1">
      <FindBar
        scope="file"
        inputRef={inputRef}
        query={query}
        onQueryChange={setQuery}
        matchCount={results.count}
        activeIndex={results.index}
        onStep={(direction) =>
          matches.current?.select(stepThreadFindIndex(results.count, results.index, direction))
        }
        partial={props.partial}
        onClose={() => props.onClose(matches.current?.activeMatch() ?? null)}
      />
    </div>
  );
}
