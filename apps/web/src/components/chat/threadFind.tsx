// Find-in-thread bar, match ranges and highlights; structure adapted from T3 Code's
// ThreadFindBar and threadFindHighlights (MIT).
import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { createContext, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { client } from "~/api/client";
import type { ContentBlock, Item, ThreadFindMatch } from "~/api/types";
import { useT } from "~/i18n";
import { isMac } from "~/lib/utils";
import { actions, useStore } from "~/state/store";
import { Button } from "../ui/button";
import { Tip } from "../ui/overlay";

export interface FindOccurrence {
  readonly itemId: string;
  readonly ordinal: number;
  /** Index among this message's matches. */
  readonly occurrence: number;
}

/** The match find is moving to; folds that hide it open themselves. */
export const FindRevealContext = createContext<{ itemId: string; nonce: number } | null>(null);

/** Opens a fold when find lands on one of the items it hides. */
export function useFindReveal(contains: (itemId: string) => boolean, open: () => void) {
  const reveal = use(FindRevealContext);
  const target = reveal && contains(reveal.itemId) ? reveal.nonce : null;
  useLayoutEffect(() => {
    if (target !== null) open();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- reopens only when find lands here again
  }, [target]);
}

const HIGHLIGHT = "verre-find";
const ACTIVE_HIGHLIGHT = "verre-find-active";
const TEXT_SELECTOR = "[data-find-text]";
const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "details", "div", "dl", "dt", "figcaption", "figure",
  "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section",
  "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
]);

/** Lowercases without changing length, so offsets in the folded text address the original. A
 * character whose lowercase is longer (`İ` → `i̇`) folds to its first unit, as the server's
 * `to_lowercase` match would find it. */
function foldCase(text: string) {
  const lowered = text.toLowerCase();
  if (lowered.length === text.length) return lowered;
  let folded = "";
  for (const character of text) {
    const lower = character.toLowerCase();
    folded += lower.length === character.length ? lower : lower.slice(0, character.length);
  }
  return folded;
}

export interface FindRange {
  readonly itemId: string;
  readonly occurrence: number;
  readonly range: Range;
}

/** Ranges of every occurrence of `query` in rendered message text under `root`, in document order. */
export function collectFindRanges(root: ParentNode, query: string): FindRange[] {
  const needle = foldCase(query);
  if (!needle.trim()) return [];
  const found: FindRange[] = [];
  const counts = new Map<string, number>();
  for (const scope of root.querySelectorAll<HTMLElement>(TEXT_SELECTOR)) {
    const itemId = scope.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
    if (!itemId) continue;
    let text = "";
    let nodes: { node: Text; start: number; end: number }[] = [];
    const flush = () => {
      const folded = foldCase(text);
      let from = 0;
      let first = 0;
      for (let offset = folded.indexOf(needle); offset >= 0; offset = folded.indexOf(needle, from)) {
        from = offset + needle.length;
        while (first < nodes.length && nodes[first]!.end <= offset) first += 1;
        let last = first;
        while (last < nodes.length && nodes[last]!.end < from) last += 1;
        const start = nodes[first];
        const end = nodes[last];
        if (!start || !end) break;
        const range = document.createRange();
        range.setStart(start.node, offset - start.start);
        range.setEnd(end.node, from - end.start);
        const occurrence = counts.get(itemId) ?? 0;
        counts.set(itemId, occurrence + 1);
        found.push({ itemId, occurrence, range });
      }
      text = "";
      nodes = [];
    };
    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.nodeValue ?? "";
        nodes.push({ node: node as Text, start: text.length, end: text.length + value.length });
        text += value;
        return;
      }
      if (!(node instanceof Element) || node.matches("svg, button:not(.chat-file-ref), .katex-mathml, [aria-hidden='true']")) return;
      const block = BLOCK_TAGS.has(node.tagName.toLowerCase());
      if (block) flush();
      for (const child of node.childNodes) visit(child);
      if (block) flush();
    };
    visit(scope);
    flush();
  }
  return found;
}

function highlightsSupported() {
  return typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";
}

/** Paints every rendered match and the active one, repainting as the timeline's text changes. */
export function useFindHighlights(root: HTMLElement | null, query: string, active: FindOccurrence | null) {
  useEffect(() => {
    if (!root || !query.trim() || !highlightsSupported()) return;
    let frame = 0;
    const paint = () => {
      frame = 0;
      const all = new Highlight();
      const current = new Highlight();
      for (const match of collectFindRanges(root, query)) {
        if (active && match.itemId === active.itemId && match.occurrence === active.occurrence) current.add(match.range);
        else all.add(match.range);
      }
      CSS.highlights.set(HIGHLIGHT, all);
      CSS.highlights.set(ACTIVE_HIGHLIGHT, current);
    };
    paint();
    const observer = new MutationObserver(() => {
      if (!frame) frame = requestAnimationFrame(paint);
    });
    observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame) cancelAnimationFrame(frame);
      CSS.highlights.delete(HIGHLIGHT);
      CSS.highlights.delete(ACTIVE_HIGHLIGHT);
    };
  }, [root, query, active]);
}

function occurrencesOf(matches: ThreadFindMatch[]): FindOccurrence[] {
  return matches.flatMap((match) =>
    Array.from({ length: match.count }, (_, occurrence) => ({ itemId: match.itemId, ordinal: match.ordinal, occurrence })),
  );
}

/** Where a new search starts: the first match at or below the reading position, else the last one. */
function startIndex(occurrences: FindOccurrence[], target: string | null, readingOrdinal: number) {
  if (target) {
    const index = occurrences.findIndex((entry) => entry.itemId === target);
    if (index >= 0) return index;
  }
  const below = occurrences.findIndex((entry) => entry.ordinal >= readingOrdinal);
  return below >= 0 ? below : occurrences.length - 1;
}

function stripInlineMarkdown(segment: string): string {
  return segment
    .replace(/!\[([^\]]*)\]\([^)\n]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)\n]*\)/g, "$1")
    .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, "$2")
    .replace(/(^|[^\w])([*_])(?=\S)([^*\n_]+?)(?<=\S)\2(?=$|[^\w])/g, "$1$3");
}

function searchableMarkdown(text: string): string {
  const parts = text.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`+[^`\n]+`+)/g);
  return parts
    .map((part, index) => {
      if (index % 2 === 1) {
        if (part.startsWith("```") || part.startsWith("~~~")) {
          return part.replace(/^(?:```+|~~~+)[^\n]*\n?/, "").replace(/\n?(?:```+|~~~+)$/, "");
        }
        return part.replace(/^`+|`+$/g, "");
      }
      return stripInlineMarkdown(
        part.replace(/^[ \t]*#{1,6}[ \t]+/gm, "").replace(/^[ \t]*>[ \t]?/gm, ""),
      );
    })
    .join("");
}

function searchableItemText(item: Item): string | null {
  if (item.type === "user_message") {
    return item.content
      .filter((block): block is Extract<ContentBlock, { type: "text" }> => block.type === "text")
      .map((block) => block.text)
      .join("\n");
  }
  if (item.type === "agent_message") {
    return searchableMarkdown(item.text);
  }
  return null;
}

function countOccurrences(text: string, foldedNeedle: string): number {
  const folded = foldCase(text);
  let count = 0;
  let from = 0;
  for (let offset = folded.indexOf(foldedNeedle, from); offset >= 0; offset = folded.indexOf(foldedNeedle, from)) {
    count += 1;
    from = offset + foldedNeedle.length;
  }
  return count;
}

function scanItems(items: readonly Item[], foldedNeedle: string): ThreadFindMatch[] {
  const matches: ThreadFindMatch[] = [];
  for (const item of items) {
    const text = searchableItemText(item);
    if (text === null) continue;
    const count = countOccurrences(text, foldedNeedle);
    if (count > 0) matches.push({ itemId: item.id, ordinal: item.ordinal, count });
  }
  return matches;
}

function reconcileTailMatches(
  known: Map<string, ThreadFindMatch>,
  prevById: Map<string, Item>,
  currentItems: readonly Item[],
  foldedNeedle: string,
) {
  const nextById = new Map<string, Item>();
  let tailMin = Number.POSITIVE_INFINITY;
  for (const item of currentItems) {
    nextById.set(item.id, item);
    if (item.ordinal < tailMin) tailMin = item.ordinal;
  }
  let changed = false;
  for (const [itemId, match] of known) {
    if (match.ordinal >= tailMin && !nextById.has(itemId)) {
      known.delete(itemId);
      changed = true;
    }
  }
  for (const item of currentItems) {
    if (prevById.get(item.id) === item) continue;
    const text = searchableItemText(item);
    const count = text === null ? 0 : countOccurrences(text, foldedNeedle);
    const existing = known.get(item.id);
    if (count > 0) {
      if (!existing || existing.count !== count || existing.ordinal !== item.ordinal) {
        known.set(item.id, { itemId: item.id, ordinal: item.ordinal, count });
        changed = true;
      }
    } else if (existing) {
      known.delete(item.id);
      changed = true;
    }
  }
  return { nextById, changed };
}

export function ThreadFindBar({
  threadId,
  ready,
  readingOrdinal,
  onReveal,
}: {
  threadId: string;
  /** The timeline has loaded and restored its position; matches can be revealed. */
  ready: boolean;
  readingOrdinal: () => number;
  onReveal: (occurrence: FindOccurrence | null) => void;
}) {
  const t = useT();
  const find = useStore((s) => s.find);
  const openThread = useStore((s) => s.open[threadId]);
  const items = openThread?.items;
  const allLoaded = openThread?.hasMore === false && !openThread.history && Array.isArray(items);
  const query = find?.query ?? "";
  const target = find?.target ?? null;
  const inputRef = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<{ key: string; occurrences: FindOccurrence[] } | null>(null);
  const resultKeyRef = useRef<string | null>(null);
  const knownMatchesRef = useRef<Map<string, ThreadFindMatch>>(new Map());
  const prevItemsRef = useRef<Map<string, Item>>(new Map());
  const itemsRef = useRef<readonly Item[] | undefined>(items);
  itemsRef.current = items;
  const allLoadedRef = useRef(allLoaded);
  allLoadedRef.current = allLoaded;
  const [active, setActive] = useState(0);
  const revealRef = useRef(onReveal);
  revealRef.current = onReveal;
  const readingRef = useRef(readingOrdinal);
  readingRef.current = readingOrdinal;
  const activeRef = useRef<FindOccurrence | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [find?.focus]);

  const key = JSON.stringify([threadId, query, target]);
  const refreshTimerRef = useRef(0);

  const applyMatches = (matchList: ThreadFindMatch[], preserveActive: boolean) => {
    const occurrences = occurrencesOf(matchList);
    const kept = activeRef.current;
    const keptIndex = kept
      ? occurrences.findIndex((entry) => entry.itemId === kept.itemId && entry.occurrence === kept.occurrence)
      : -1;
    const index = preserveActive && keptIndex >= 0 ? keptIndex : Math.max(0, startIndex(occurrences, target, readingRef.current()));
    const next = occurrences[index] ?? null;
    resultKeyRef.current = key;
    setResult({ key, occurrences });
    setActive(index);
    if (!preserveActive || next?.itemId !== kept?.itemId || next?.occurrence !== kept?.occurrence) {
      activeRef.current = next;
      revealRef.current(next);
    }
  };

  useEffect(
    () => () => {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = 0;
    },
    [],
  );

  // Streaming changes items many times a second: incrementally rescan only the live tail
  // locally instead of re-sending full-history threads.find RPCs every second.
  useEffect(() => {
    if (resultKeyRef.current !== key || !Array.isArray(items) || refreshTimerRef.current) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = 0;
      if (resultKeyRef.current !== key) return;
      const currentItems = itemsRef.current;
      if (!Array.isArray(currentItems)) return;
      const needle = foldCase(query);
      if (!needle.trim()) return;
      const { nextById, changed } = reconcileTailMatches(knownMatchesRef.current, prevItemsRef.current, currentItems, needle);
      prevItemsRef.current = nextById;
      if (changed) {
        const sorted = [...knownMatchesRef.current.values()].sort((a, b) => a.ordinal - b.ordinal);
        applyMatches(sorted, true);
      }
    }, 250);
  }, [items, query, key]);

  useEffect(() => {
    clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = 0;
    // Do not start a stream refresh over an unfinished search or retry a failed one in a loop.
    resultKeyRef.current = null;
    knownMatchesRef.current = new Map();
    prevItemsRef.current = new Map();
    if (!query.trim()) {
      setResult(null);
      activeRef.current = null;
      revealRef.current(null);
      return;
    }
    if (!ready) return;
    if (allLoadedRef.current && Array.isArray(itemsRef.current)) {
      const currentItems = itemsRef.current;
      const matches = scanItems(currentItems, foldCase(query));
      knownMatchesRef.current = new Map(matches.map((match) => [match.itemId, match]));
      prevItemsRef.current = new Map(currentItems.map((item) => [item.id, item]));
      applyMatches(matches, false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const handle = setTimeout(() => {
      const sentItems = itemsRef.current;
      const sentById = new Map((sentItems ?? []).map((item) => [item.id, item]));
      client()
        .request("threads.find", { threadId, query }, { signal })
        .then(({ matches }) => {
          if (signal.aborted) return;
          const known = new Map(matches.map((match) => [match.itemId, match]));
          const currentItems = itemsRef.current;
          let finalMatches = matches;
          if (Array.isArray(currentItems) && currentItems !== sentItems) {
            const { nextById, changed } = reconcileTailMatches(known, sentById, currentItems, foldCase(query));
            prevItemsRef.current = nextById;
            if (changed) finalMatches = [...known.values()].sort((a, b) => a.ordinal - b.ordinal);
          } else {
            prevItemsRef.current = sentById;
          }
          knownMatchesRef.current = known;
          applyMatches(finalMatches, false);
        })
        .catch(() => {
          if (signal.aborted) return;
          activeRef.current = null;
          setResult({ key, occurrences: [] });
          revealRef.current(null);
        });
    }, 120);
    return () => {
      clearTimeout(handle);
      controller.abort();
    };
  }, [threadId, query, target, key, ready]);

  const occurrences = result?.key === key ? result.occurrences : null;
  const total = occurrences?.length ?? 0;

  const step = (delta: number) => {
    if (!occurrences || total === 0) return;
    const index = (((active + delta) % total) + total) % total;
    setActive(index);
    activeRef.current = occurrences[index]!;
    onReveal(occurrences[index]!);
  };

  const close = () => {
    actions.closeFind();
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(`textarea[data-composer="${CSS.escape(threadId)}"]`)?.focus());
  };

  const label = !query.trim() ? "" : occurrences === null ? "…" : total === 0 ? t("find.noResults") : `${active + 1}/${total}`;
  const enter = isMac ? "↩" : "Enter";
  return (
    <div
      role="search"
      className="pointer-events-auto flex w-[min(22rem,calc(100%-1.5rem))] items-center gap-1 rounded-xl border bg-popover/95 py-1 ps-3 pe-1 text-popover-foreground shadow-lg/10 backdrop-blur-[var(--glass-blur)]"
    >
      <input
        ref={inputRef}
        value={query}
        aria-label={t("find.placeholder")}
        placeholder={t("find.placeholder")}
        onChange={(event) => actions.setFindQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          } else if (event.key === "Escape") {
            event.preventDefault();
            close();
          }
        }}
        className="h-7 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
      />
      <span
        aria-live="polite"
        className={`shrink-0 px-1 text-xs tabular-nums ${total === 0 && occurrences ? "text-destructive-foreground" : "text-muted-foreground"}`}
      >
        {label}
      </span>
      <Tip label={`${t("find.previous")} (Shift ${enter})`}>
        <Button size="icon-xs" variant="ghost-muted" aria-label={t("find.previous")} disabled={total === 0} onClick={() => step(-1)}>
          <ChevronUpIcon />
        </Button>
      </Tip>
      <Tip label={`${t("find.next")} (${enter})`}>
        <Button size="icon-xs" variant="ghost-muted" aria-label={t("find.next")} disabled={total === 0} onClick={() => step(1)}>
          <ChevronDownIcon />
        </Button>
      </Tip>
      <Tip label={`${t("find.close")} (Esc)`}>
        <Button size="icon-xs" variant="ghost-muted" aria-label={t("find.close")} onClick={close}>
          <XIcon />
        </Button>
      </Tip>
    </div>
  );
}
