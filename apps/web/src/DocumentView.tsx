import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isActive, type DocumentDetail, type Value } from "./api";
import { ProgressBar, Skeleton, StatusBadge } from "./components";
import { ValueCard } from "./ValueCard";
import { DocumentText } from "./DocumentText";
import { NewVersionUpload, RunLog, VersionPicker } from "./VersionControls";
import { VersionTable } from "./VersionTable";

export function DocumentView({ id, version }: { id: string; version?: number }) {
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ["document", id, version ?? "current"],
    queryFn: () => api.get(id, version),
    // Poll only while this version is still being extracted.
    refetchInterval: (q) => (isActive(q.state.data?.version.status) ? 2000 : false),
  });
  const [activeId, setActiveId] = useState<string | null>(null);
  // null = pick automatically: the review queue while anything is pending.
  const [tab, setTab] = useState<"todo" | "done" | null>(null);

  // While the page is scrolling, cards slide under a resting pointer and the
  // browser reports that as hovering. Acting on it re-rendered the screen and
  // scrolled the text panel on every card that passed, which made the scroll
  // stutter. Only a pointer the user actually moves selects a card.
  const scrollingUntil = useRef(0);
  useEffect(() => {
    const onScroll = () => {
      scrollingUntil.current = performance.now() + 200;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  const hoverValue = useCallback((valueId: string) => {
    if (performance.now() < scrollingUntil.current) return;
    setActiveId(valueId);
  }, []);
  const selectValue = useCallback((valueId: string) => setActiveId(valueId), []);

  const refresh = useCallback(() => {
    qc.invalidateQueries({ queryKey: ["document", id] });
    qc.invalidateQueries({ queryKey: ["documents"] });
  }, [qc, id]);
  const retry = useMutation({ mutationFn: () => api.retry(id), onSuccess: refresh });

  const valuesRef = useRef<Value[]>([]);
  valuesRef.current = doc.data?.values ?? [];
  const pickFromText = useCallback((valueId: string) => {
    // The quote may belong to a value on the other tab: switch to that tab first.
    if (!document.getElementById(`value-${valueId}`)) {
      const val = valuesRef.current.find((x) => x.id === valueId);
      if (val) setTab(val.reviewState === "pending" ? "todo" : "done");
    }
    setActiveId(valueId);
    // Bring the card into view only if it is off screen ("nearest" never scrolls a visible card).
    requestAnimationFrame(() => document.getElementById(`value-${valueId}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
  }, []);

  if (doc.isLoading) return <DocumentSkeleton />;
  if (doc.error)
    return (
      <div className="page">
        <Crumbs />
        <div className="banner danger">Could not load document: {doc.error.message}</div>
      </div>
    );
  const d = doc.data!;
  const v = d.version;
  const readOnly = !v.isCurrent || v.status !== "extracted";

  const needs = d.values
    .filter((x) => x.reviewState === "pending")
    .sort((a, b) => rank(a) - rank(b));
  const done = d.values.filter((x) => x.reviewState !== "pending");
  const currentTab = tab ?? (needs.length > 0 || done.length === 0 ? "todo" : "done");
  const lastExtracted = [...d.versions].reverse().find((x) => x.status === "extracted" && x.version !== v.version);

  return (
    <div className="page">
      <Crumbs title={d.document.title} />
      <div className="page-head">
        <div>
          <h1>{d.document.title}</h1>
          <div className="meta">
            <StatusBadge status={v.status} />
            <VersionPicker d={d} />
            <span className="muted type">{d.document.type.replace("_", " ")}</span>
          </div>
        </div>
        <div className="head-actions">
          <a className="btn-link" href={api.fileUrl(id, v.version)} target="_blank" rel="noreferrer">
            View PDF ↗
          </a>
          {v.isCurrent && <NewVersionUpload id={id} onDone={refresh} />}
        </div>
      </div>

      {!v.isCurrent && (
        <div className="banner info">
          You are viewing version {v.version}, which is read-only ({v.status}).{" "}
          <a href={`#/documents/${encodeURIComponent(id)}`}>Go to the current version</a>
        </div>
      )}
      {isActive(v.status) && (
        <div className="banner info">
          <span className="spinner" /> Version {v.version} is {v.status === "queued" ? "queued for extraction" : "being extracted"}. Values
          appear here when it finishes{v.attempts > 1 ? ` (attempt ${v.attempts})` : ""}.
          {v.status === "queued" && v.retryAt && v.error && (
            <>
              {" "}
              The last attempt hit a temporary LLM error, so it will retry at {new Date(v.retryAt).toLocaleTimeString()}. <span className="muted">({v.error})</span>
            </>
          )}
          {lastExtracted && (
            <>
              {" "}
              <a href={`#/documents/${encodeURIComponent(id)}?v=${lastExtracted.version}`}>View version {lastExtracted.version}</a> meanwhile.
            </>
          )}
        </div>
      )}
      {v.status === "failed" && (
        <div className="banner danger">
          <div>
            <strong>Extraction failed.</strong> {v.error}
          </div>
          {v.isCurrent && (
            <button className="primary" onClick={() => retry.mutate()} disabled={retry.isPending}>
              {retry.isPending ? "Retrying…" : "Retry extraction"}
            </button>
          )}
        </div>
      )}

      {v.status === "extracted" && (
        <>
          <div className="card summary">
            <ProgressBar p={d.progress} />
            <SummaryCounts d={d} />
          </div>
          <div className="review-grid">
            <div className="values-col">
              {v.isCurrent ? (
                <>
                  <div className="tabs" role="tablist" aria-label="Values">
                    <button
                      role="tab"
                      aria-selected={currentTab === "todo"}
                      className={`tab ${currentTab === "todo" ? "selected" : ""} ${needs.length ? "attention" : ""}`}
                      onClick={() => setTab("todo")}
                    >
                      Needs review <span className="count">{needs.length}</span>
                    </button>
                    <button role="tab" aria-selected={currentTab === "done"} className={`tab ${currentTab === "done" ? "selected" : ""}`} onClick={() => setTab("done")}>
                      Reviewed <span className="count">{done.length}</span>
                    </button>
                  </div>
                  <section role="tabpanel" aria-label={currentTab === "todo" ? "Needs review" : "Reviewed"}>
                    {currentTab === "todo" && needs.length === 0 && (
                      <div className="empty">
                        <span>
                          <span aria-hidden>✓</span> Nothing left to review in this version.
                        </span>
                        {done.length > 0 && (
                          <button className="ghost" onClick={() => setTab("done")}>
                            See reviewed values
                          </button>
                        )}
                      </div>
                    )}
                    {currentTab === "done" && done.length === 0 && <div className="empty neutral">Nothing reviewed yet. Approved and corrected values move here.</div>}
                    {(currentTab === "todo" ? needs : done).map((x) => (
                      <ValueCard key={x.id} v={x} readOnly={readOnly} active={activeId === x.id} onHover={hoverValue} onSelect={selectValue} onReviewed={refresh} />
                    ))}
                  </section>
                </>
              ) : (
                <section aria-label="Values">
                  <h2 className="section-head">
                    Values <span className="count">{d.values.length}</span>
                  </h2>
                  {d.values.map((x) => (
                    <ValueCard key={x.id} v={x} readOnly={readOnly} active={activeId === x.id} onHover={hoverValue} onSelect={selectValue} onReviewed={refresh} />
                  ))}
                </section>
              )}
            </div>
            <DocumentText text={d.parsedText ?? ""} values={d.values} activeId={activeId} onPick={pickFromText} />
          </div>
        </>
      )}
      {d.versions.some((x) => x.status === "extracted") && <VersionTable key={`${id}-${v.version}`} d={d} />}
      {v.status === "extracted" && <RunLog id={id} version={v.version} />}
    </div>
  );
}

/** Changed values first (the reviewer approved something that moved), then gaps, then new ones. */
function rank(v: Value) {
  if (v.change === "changed" && v.previous) return 0;
  if (v.value === null) return 1;
  return 2;
}

function SummaryCounts({ d }: { d: DocumentDetail }) {
  const p = d.progress;
  const items = [
    ["pending", p.pending, "pending"],
    ["approved", p.approved, "approved"],
    ["corrected", p.corrected, "corrected"],
    ["carried", p.carried_over, "carried over"],
    ["gap", p.gaps, "gaps"],
  ] as const;
  return (
    <div className="counts">
      {items.map(([cls, n, text]) => (
        <span key={cls} className={`chip ${cls} ${n === 0 ? "zero" : ""}`}>
          <span className="dot" aria-hidden />
          {n} {text}
        </span>
      ))}
    </div>
  );
}

function Crumbs({ title }: { title?: string }) {
  return (
    <nav className="crumbs" aria-label="Breadcrumb">
      <a href="#/">Documents</a>
      {title && (
        <>
          <span aria-hidden>/</span>
          <span className="current">{title}</span>
        </>
      )}
    </nav>
  );
}

function DocumentSkeleton() {
  return (
    <div className="page" aria-busy>
      <Crumbs />
      <div className="skeleton" style={{ height: 26, width: "min(420px, 80%)", marginBottom: 14 }} />
      <div className="skeleton" style={{ height: 18, width: 220, marginBottom: 24 }} />
      <div className="card summary">
        <Skeleton lines={1} />
      </div>
      <div className="review-grid">
        <div className="values-col">
          {[0, 1, 2].map((i) => (
            <div key={i} className="value-card">
              <Skeleton lines={3} />
            </div>
          ))}
        </div>
        <div className="card doc-panel" style={{ padding: 16 }}>
          <Skeleton lines={10} />
        </div>
      </div>
    </div>
  );
}
