import { memo, useEffect, useMemo, useRef } from "react";
import type { Value } from "./api";

/** The parsed text of THIS version, with every quote marked and the active one emphasised. */
export const DocumentText = memo(function DocumentText({
  text,
  values,
  activeId,
  onPick,
}: {
  text: string;
  values: Value[];
  activeId: string | null;
  onPick: (id: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const activeRef = useRef<HTMLElement>(null);

  // Bring the active quote into view by scrolling ONLY this panel. scrollIntoView()
  // would also scroll the page, which yanked the reviewer around whenever the
  // mouse passed over a value card while they were scrolling.
  useEffect(() => {
    const box = scroller.current;
    const mark = activeRef.current;
    if (!box || !mark) return;
    const b = box.getBoundingClientRect();
    const m = mark.getBoundingClientRect();
    const margin = 24;
    if (m.top >= b.top + margin && m.bottom <= b.bottom - margin) return; // already visible
    const target = box.scrollTop + (m.top - b.top) - (b.height - m.height) / 2;
    box.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
  }, [activeId]);

  const pieces = useMemo(() => {
    const ranges = values
      .filter((v) => v.evidenceStart !== null && v.evidenceEnd !== null)
      .map((v) => ({ id: v.id, start: v.evidenceStart!, end: v.evidenceEnd! }))
      .sort((a, b) => a.start - b.start);
    const out: { text: string; id?: string }[] = [];
    let pos = 0;
    for (const r of ranges) {
      if (r.start < pos) continue; // overlapping quotes: keep the first
      if (r.start > pos) out.push({ text: text.slice(pos, r.start) });
      out.push({ text: text.slice(r.start, r.end), id: r.id });
      pos = r.end;
    }
    out.push({ text: text.slice(pos) });
    return out;
  }, [text, values]);

  const quoteCount = pieces.filter((p) => p.id).length;

  return (
    <aside className="card doc-panel" aria-label="Document text">
      <div className="doc-panel-head">
        <h2>Document text</h2>
        {quoteCount > 0 && (
          <span className="legend">
            <i /> {quoteCount} quoted {quoteCount === 1 ? "passage" : "passages"}
          </span>
        )}
      </div>
      <div className="doc-scroll" ref={scroller} tabIndex={0}>
        <pre>
          {pieces.map((p, i) =>
            p.id ? (
              <mark
                key={i}
                ref={p.id === activeId ? activeRef : undefined}
                className={p.id === activeId ? "active" : ""}
                onClick={() => onPick(p.id!)}
              >
                {p.text}
              </mark>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )}
        </pre>
      </div>
    </aside>
  );
});
