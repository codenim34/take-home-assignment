import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, formatValue, label, type DocumentDetail, type Value } from "./api";
import { Skeleton } from "./components";

/**
 * One table per version: what the LLM extracted for each field, whether a
 * reviewer accepted it, and the correction if they didn't. Uses the same
 * per-version document endpoint as the review screen, so there's no extra API.
 */
export function VersionTable({ d }: { d: DocumentDetail }) {
  const id = d.document.id;
  // Start on the version being viewed, or the newest extracted one while it is still processing.
  const [picked, setPicked] = useState<number | null>(null);
  const versions = [...d.versions].reverse();
  const fallback = d.version.status === "extracted" ? d.version.version : (versions.find((x) => x.status === "extracted")?.version ?? d.version.version);
  const selected = picked ?? fallback;
  const meta = d.versions.find((x) => x.version === selected) ?? d.version;
  const isViewed = selected === d.version.version;

  const q = useQuery({
    queryKey: ["document", id, selected],
    queryFn: () => api.get(id, selected),
    // The version on screen is already loaded; no second request for it.
    enabled: !isViewed,
  });
  const data = isViewed ? d : q.data;

  return (
    <section className="card vtable" aria-label="Review table by version">
      <div className="vtable-head">
        <div>
          <h2>Review table</h2>
          <p className="muted small">LLM value, whether it was accepted, and the correction, for each version.</p>
        </div>
        <div className="seg-control" role="tablist" aria-label="Version">
          {versions.map((x) => (
            <button
              key={x.id}
              role="tab"
              aria-selected={x.version === selected}
              className={x.version === selected ? "selected" : ""}
              onClick={() => setPicked(x.version)}
              title={`Version ${x.version}: ${x.status}`}
            >
              v{x.version}
              {x.id === d.document.currentVersionId && <span className="cur-dot" aria-label="current" />}
            </button>
          ))}
        </div>
      </div>

      {meta.status !== "extracted" ? (
        <div className="vtable-empty muted">
          Version {meta.version} has no values to show ({meta.status}).
        </div>
      ) : !data ? (
        q.error ? (
          <div className="vtable-empty error">Could not load version {selected}: {q.error.message}</div>
        ) : (
          <div style={{ padding: 16 }}>
            <Skeleton lines={5} />
          </div>
        )
      ) : (
        <TableBody values={data.values} version={selected} />
      )}
    </section>
  );
}

function TableBody({ values, version }: { values: Value[]; version: number }) {
  const accepted = values.filter((v) => decision(v) === "accepted").length;
  const corrected = values.filter((v) => decision(v) === "corrected").length;
  const pending = values.length - accepted - corrected;
  return (
    <>
      <div className="vtable-sum small">
        <span>
          <strong>{accepted}</strong> accepted
        </span>
        <span>
          <strong>{corrected}</strong> corrected
        </span>
        <span>
          <strong>{pending}</strong> not reviewed
        </span>
        <span className="muted">of {values.length} fields in v{version}</span>
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th scope="col">Field</th>
              <th scope="col">LLM value</th>
              <th scope="col">Accepted</th>
              <th scope="col">Correction</th>
              <th scope="col">Reviewer</th>
            </tr>
          </thead>
          <tbody>
            {values.map((v) => (
              <Row key={v.id} v={v} />
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Row({ v }: { v: Value }) {
  const dec = decision(v);
  const carried = v.reviewState === "carried_over";
  const correction = dec === "corrected" ? v.review!.correctedValue : null;
  return (
    <tr className={`row-${dec}`}>
      <th scope="row">{label(v.field)}</th>
      <td>
        {v.value === null ? (
          <span className="vt-gap" title={v.gapReason ?? undefined}>
            Not found
          </span>
        ) : (
          <span className={dec === "corrected" ? "vt-struck" : ""}>{formatValue(v.fieldType, v.value)}</span>
        )}
      </td>
      <td>
        <span className={`tag state ${dec === "accepted" ? "approved" : dec}`}>
          {dec === "accepted" ? "✓ Yes" : dec === "corrected" ? "✕ No" : "Not reviewed"}
        </span>
        {carried && <span className="vt-carried">carried over</span>}
      </td>
      <td className="vt-correction">{correction !== null ? formatValue(v.fieldType, correction) : <span className="muted">—</span>}</td>
      <td className="muted small">
        {v.review ? (
          <>
            {v.review.reviewer}
            {v.review.note && <div className="vt-note">“{v.review.note}”</div>}
          </>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

/** A carried-over review keeps the action it was given in the earlier version. */
function decision(v: Value): "accepted" | "corrected" | "pending" {
  if (v.reviewState === "pending" || !v.review) return "pending";
  return v.review.action === "correct" ? "corrected" : "accepted";
}
