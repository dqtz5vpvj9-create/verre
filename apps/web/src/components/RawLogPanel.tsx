import { CopyIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { client } from "~/api/client";
import type { RawEntry } from "~/api/types";
import { htmlLangTag, useLang, useT } from "~/i18n";
import { clockTime } from "~/lib/format";
import { cn, copyText } from "~/lib/utils";
import { actions, useStore } from "~/state/store";
import { errorMessage, toast } from "~/state/toast";
import { Button } from "./ui/button";
import { Tip } from "./ui/overlay";
import { Spinner } from "./ui/primitives";
import { DrawerHeader } from "./drawer/DrawerHeader";

type Direction = RawEntry["direction"];
const DIRECTIONS: Direction[] = ["spawn", "sent", "received", "stderr"];

const directionClass: Record<Direction, string> = {
  sent: "bg-info/10 text-info-foreground",
  received: "bg-success/10 text-success-foreground",
  stderr: "bg-warning/10 text-warning-foreground",
  spawn: "bg-foreground/8 text-foreground",
};

const RawLine = memo(function RawLine({ entry }: { entry: RawEntry }) {
  const t = useT();
  const lang = useLang();
  const [expanded, setExpanded] = useState(false);
  const long = entry.text.length > 4096;
  const shownText = long && !expanded ? entry.text.slice(0, 4096) + "…" : entry.text;
  return (
    <div className="group/raw flex gap-2 border-b border-border/60 px-3 py-1.5 [content-visibility:auto] [contain-intrinsic-size:auto_3rem] hover:bg-accent/50">
      <div className="flex w-[5.75rem] shrink-0 flex-col items-start gap-1">
        <span className="tabular-nums text-muted-foreground">{clockTime(entry.ts, true, htmlLangTag(lang))}</span>
        <span className={cn("rounded px-1 py-px text-[10px] font-medium uppercase tracking-wide", directionClass[entry.direction])}>
          {t(`raw.dir.${entry.direction}`)}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <pre className="whitespace-pre-wrap break-all text-foreground/90 select-text">{shownText}</pre>
        {long && !expanded ? (
          <button
            type="button"
            onClick={() => setExpanded(true)}
            className="mt-0.5 text-[11px] font-medium text-primary hover:underline"
          >
            {entry.text.length} chars
          </button>
        ) : null}
      </div>
      <button
        type="button"
        aria-label={t("common.copy")}
        onClick={() => void copyText(entry.text).then(() => toast.success(t("common.copied")))}
        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground group-hover/raw:opacity-100 pointer-coarse:opacity-100"
      >
        <CopyIcon className="size-3" />
      </button>
    </div>
  );
});

/** The wire log: the evidence that Verre forwards exactly what the user typed and nothing else. */
export function RawLogPanel({ threadId }: { threadId: string }) {
  const t = useT();
  const [entries, setEntries] = useState<RawEntry[] | null>(null);
  const [filter, setFilter] = useState<Direction | null>(null);
  const [loading, setLoading] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(40);
  const version = useStore((s) => `${s.open[threadId]?.items.length ?? 0}:${s.open[threadId]?.summary.status ?? ""}`);
  const listRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await client().request("threads.raw", { threadId, limit: 120 });
      setEntries(result.entries);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setLoading(false);
    }
  }, [threadId]);

  const initialRef = useRef(true);
  useEffect(() => {
    initialRef.current = true;
    setEntries(null);
    setVisibleLimit(40);
  }, [threadId]);

  useEffect(() => {
    if (initialRef.current) {
      initialRef.current = false;
      void load();
      return;
    }
    const handle = setTimeout(() => void load(), 150);
    return () => clearTimeout(handle);
  }, [load, version]);

  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [entries]);

  const shown = (entries ?? []).filter((entry) => !filter || entry.direction === filter);
  const visibleEntries = shown.slice(-visibleLimit);
  return (
    <>
      <DrawerHeader className="border-b-0">
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{t("raw.title")}</div>
          <div className="line-clamp-2 text-xs text-muted-foreground" title={t("raw.subtitle")}>{t("raw.subtitle")}</div>
        </div>
        <Tip label={t("raw.refresh")}>
          <Button size="icon-sm" variant="ghost" aria-label={t("raw.refresh")} onClick={() => void load()}>
            {loading ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
          </Button>
        </Tip>
        <Button
          size="xs"
          variant="outline"
          aria-label={t("raw.copyAll")}
          disabled={!entries?.length}
          onClick={() =>
            void copyText(shown.map((entry) => JSON.stringify(entry)).join("\n")).then(() => toast.success(t("common.copied")))
          }
        >
          <CopyIcon />
          <span className="@max-[17rem]:hidden">{t("raw.copyAll")}</span>
        </Button>
        <Tip label={t("common.close")}>
          <Button size="icon-sm" variant="ghost" aria-label={t("common.close")} onClick={actions.closeDrawer}>
            <XIcon />
          </Button>
        </Tip>
      </DrawerHeader>
      <div className="flex shrink-0 items-center gap-1 border-b px-3 pb-2">
        {[null, ...DIRECTIONS].map((direction) => (
          <button
            key={direction ?? "all"}
            type="button"
            aria-pressed={filter === direction}
            onClick={() => setFilter(direction)}
            className={cn(
              "h-6 rounded-md px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground",
              filter === direction && "bg-accent text-foreground",
            )}
          >
            {direction ? t(`raw.dir.${direction}`) : t("raw.filterAll")}
          </button>
        ))}
        <span className="ms-auto text-xs tabular-nums text-muted-foreground">{t("raw.entries", { n: shown.length })}</span>
      </div>
      <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto font-mono text-[11.5px] leading-relaxed">
        {entries === null ? (
          <div className="flex justify-center py-10">
            <Spinner className="text-muted-foreground" />
          </div>
        ) : entries.length === 0 ? (
          <p className="px-4 py-10 text-center font-sans text-sm text-muted-foreground">{t("raw.empty")}</p>
        ) : (
          <>
            {entries[0]?.direction !== "spawn" ? (
              <p className="border-b px-4 py-2 font-sans text-xs text-muted-foreground">{t("raw.dropped")}</p>
            ) : null}
            {shown.length > visibleEntries.length ? (
              <div className="border-b px-3 py-1.5 text-center font-sans">
                <Button size="xs" variant="ghost" onClick={() => setVisibleLimit((n) => n + 200)}>
                  +{Math.min(200, shown.length - visibleEntries.length)} ({shown.length - visibleEntries.length})
                </Button>
              </div>
            ) : null}
            {visibleEntries.map((entry, index) => <RawLine key={`${entry.ts}-${index}`} entry={entry} />)}
          </>
        )}
      </div>
    </>
  );
}
