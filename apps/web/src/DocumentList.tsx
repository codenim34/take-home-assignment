import { useRef, useState, type DragEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, isActive } from "./api";
import { ProgressBar, Skeleton, StatusBadge } from "./components";

export function DocumentList() {
  const docs = useQuery({
    queryKey: ["documents"],
    queryFn: api.list,
    // Poll only while something is queued/extracting; otherwise refresh on focus.
    refetchInterval: (q) => (q.state.data?.some((d) => isActive(d.status)) ? 2000 : false),
  });

  const totalPending = docs.data?.reduce((n, d) => n + d.progress.pending, 0) ?? 0;
  const fullyReviewed = docs.data?.filter((d) => d.progress.total > 0 && d.progress.pending === 0).length ?? 0;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Documents</h1>
          <p className="sub">Upload a PDF, then approve or correct every extracted value.</p>
        </div>
      </div>

      <div className="stats">
        <Stat label="Documents" value={docs.data?.length} />
        <Stat label="Values to review" value={docs.data ? totalPending : undefined} tone={totalPending ? "pending" : "done"} />
        <Stat label="Fully reviewed" value={docs.data ? fullyReviewed : undefined} />
      </div>

      <UploadForm />

      {docs.error && <div className="banner danger">Could not load documents: {docs.error.message}</div>}
      <div className="card doc-list" role="list" aria-busy={docs.isLoading}>
        <div className="doc-list-head" aria-hidden>
          <span>Document</span>
          <span>Version</span>
          <span>Status</span>
          <span>Review progress</span>
          <span />
        </div>
        {docs.isLoading &&
          [0, 1, 2].map((i) => (
            <div key={i} className="doc-row">
              <Skeleton lines={2} />
            </div>
          ))}
        {docs.data?.map((d) => (
          <a key={d.id} role="listitem" className="doc-row" href={`#/documents/${encodeURIComponent(d.id)}`}>
            <div className="c-title" style={{ minWidth: 0 }}>
              <div className="doc-title">{d.title}</div>
              <div className="doc-sub">
                {d.type.replace("_", " ")}
                <span className="mobile-ver"> · v{d.version}</span>
              </div>
              {d.status === "failed" && d.error && <div className="error small">{d.error}</div>}
            </div>
            <span className="c-ver ver">v{d.version}</span>
            <span className="c-status">
              <StatusBadge status={d.status} />
            </span>
            <div className="c-progress">
              <ProgressBar p={d.progress} />
            </div>
            <span className="chev" aria-hidden>
              ›
            </span>
          </a>
        ))}
        {docs.data?.length === 0 && (
          <div className="empty-state">
            <strong>No documents yet</strong>
            Upload a PDF above to start.
          </div>
        )}
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | undefined; tone?: "pending" | "done" }) {
  return (
    <div className="card stat">
      <div className="stat-label">{label}</div>
      <div className={`stat-value ${tone ?? ""}`}>{value ?? <span className="skeleton" style={{ display: "inline-block", width: 32, height: 22 }} />}</div>
    </div>
  );
}

function UploadForm() {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [type, setType] = useState("invoice");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const upload = useMutation({
    mutationFn: () => api.upload(file!, type, title),
    onSuccess: () => {
      setTitle("");
      setFile(null);
      if (input.current) input.current.value = "";
      qc.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (file) upload.mutate();
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files?.[0];
    if (f) setFile(f);
  };

  return (
    <form className="card upload" onSubmit={onSubmit}>
      <div className="upload-title">Upload a document</div>
      <div className="upload-grid">
        <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Document type">
          <option value="invoice">Invoice</option>
          <option value="lease">Lease</option>
          <option value="market_report">Market report</option>
        </select>
        <input placeholder="Title (optional)" aria-label="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <label
          className={`dropzone ${drag ? "drag" : ""} ${file ? "has-file" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDrag(true);
          }}
          onDragLeave={() => setDrag(false)}
          onDrop={onDrop}
        >
          <input ref={input} type="file" accept="application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <span aria-hidden>{file ? "📄" : "⤒"}</span>
          <span className="file-name">{file ? file.name : "Choose a PDF or drop it here"}</span>
        </label>
        <button className="primary" disabled={!file || upload.isPending}>
          {upload.isPending ? (
            <>
              <span className="spinner" style={{ marginRight: 0 }} /> Uploading
            </>
          ) : (
            "Upload PDF"
          )}
        </button>
      </div>
      {upload.error && <div className="error small">{upload.error.message}</div>}
    </form>
  );
}
