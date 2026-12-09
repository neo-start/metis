import { useEffect, useRef, useState, type RefObject } from "react";

import { watchFileSourceMatches } from "~/lib/fileSourceFind";
import { FindBar } from "./chat/FindBar";
import { stepThreadFindIndex } from "./chat/threadFind.logic";

export function FileSourceFindBar(props: {
  initialQuery: string;
  inputRef: RefObject<HTMLInputElement | null>;
  scrollRef: RefObject<HTMLDivElement | null>;
  onClose: () => void;
}) {
  const { inputRef, scrollRef } = props;
  const [query, setQuery] = useState(props.initialQuery);
  const [results, setResults] = useState({ count: 0, index: -1 });
  const matches = useRef<ReturnType<typeof watchFileSourceMatches> | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [inputRef]);

  useEffect(() => {
    if (!scrollRef.current) return;
    const search = watchFileSourceMatches(scrollRef.current, query, (count, index) => {
      setResults({ count, index });
    });
    matches.current = search;
    return () => {
      search.dispose();
      matches.current = null;
    };
  }, [query, scrollRef]);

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
        onClose={props.onClose}
      />
    </div>
  );
}
