import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isActive, type DocumentDetail, type Value } from "./api";
import { ProgressBar, Skeleton, StatusBadge } from "./components";
import { ValueCard } from "./ValueCard";
import { DocumentText } from "./DocumentText";
import { NewVersionUpload, RunLog, VersionPicker } from "./VersionControls";

export function DocumentView({ id, version }: { id: string; version?: number }) {
  const qc = useQueryClient();
  const doc = useQuery({
    queryKey: ["document", id, version ?? "current"],
    queryFn: () => api.get(id, version),
    // Poll only while this version is still being extracted.
    refetchInterval: (q) => (isActive(q.state.data?.version.status) ? 2000 : false),
  });
  const [activeId, setActiveId] = useState<string | null>(null);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["document", id] });
    qc.invalidateQueries({ queryKey: ["documents"] });
  };
  const retry = useMutation({ mutationFn: () => api.retry(id), onSuccess: refresh });

  // A click on a quote in the text selects its value; bring that card into view
  // only if it is off screen ("nearest" never scrolls a visible card).
  const pickFromText = (valueId: string) => {
    setActiveId(valueId);
    document.getElementById(`value-${valueId}`)?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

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
              {v.isCurrent && (
                <section className="section" aria-label="Needs your review">
                  <h2 className={`section-head ${needs.length ? "attention" : ""}`}>
                    Needs your review <span className="count">{needs.length}</span>
                  </h2>
                  {needs.length === 0 && (
                    <p className="empty">
                      <span aria-hidden>✓</span> Nothing left to review in this version.
                    </p>
                  )}
                  {needs.map((x) => (
                    <ValueCard key={x.id} v={x} readOnly={readOnly} active={activeId === x.id} onFocus={() => setActiveId(x.id)} onReviewed={refresh} />
                  ))}
                </section>
              )}
              {(v.isCurrent ? done : d.values).length > 0 && (
                <section className="section" aria-label={v.isCurrent ? "Reviewed" : "Values"}>
                  <h2 className="section-head">
                    {v.isCurrent ? "Reviewed" : "Values"} <span className="count">{v.isCurrent ? done.length : d.values.length}</span>
                  </h2>
                  {(v.isCurrent ? done : d.values).map((x) => (
                    <ValueCard key={x.id} v={x} readOnly={readOnly} active={activeId === x.id} onFocus={() => setActiveId(x.id)} onReviewed={refresh} />
                  ))}
                </section>
              )}
            </div>
            <DocumentText text={d.parsedText ?? ""} values={d.values} activeId={activeId} onPick={pickFromText} />
          </div>
          <RunLog id={id} version={v.version} />
        </>
      )}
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
