# Document review: PDF → LLM extraction → human review

PDFs go in, an LLM extracts typed values with a verbatim quote for each one, and a reviewer approves or corrects every value. When a revised PDF arrives, reviews whose evidence didn't change are carried over, and only the changed values go back to the reviewer.

The brief is in [docs/ASSIGNMENT.md](docs/ASSIGNMENT.md). For depth, see **[ARCHITECTURE.md](ARCHITECTURE.md)** (component, sequence, state-machine and ER diagrams) and **[TESTING.md](TESTING.md)** (a matrix mapping each brief requirement to the test that proves it, plus the chaos procedures).

---

## 1. How to run it, and what to click first

```sh
cp .env.example .env        # set LLM_PROVIDER and that provider's key
docker compose up --build
```

- **UI:** http://localhost:8080. **API:** http://localhost:3000.
- The `migrate` container runs the migrations, seeds version 1 of the three fixture documents, and exits. The worker picks the seeded documents up on its own.
- **Providers:** `LLM_PROVIDER=gemini` (default, `GEMINI_API_KEY`), `groq` (`GROQ_API_KEY`) or `anthropic` (`ANTHROPIC_API_KEY`). `LLM_MODEL` overrides the model.
- **No key?** Use `LLM_PROVIDER=fake`, a simple "Label: value" matcher for clicking around. With no key and no `fake`, extractions fail *visibly* with "…API_KEY is not set" and can be retried once a key is set.

**What to click first**
1. Open the **Invoice**. Each value sits beside its quote, and the quote is highlighted in the document text. Approve all five values (or correct one).
2. Click **Upload new version** and pick `fixtures/documents/invoice-001.v2.pdf`. The status goes to `extracting`, and the page polls.
3. **Needs review** now holds exactly `due_date` and `total_amount`, each showing the v1 value and its v1 review. The other three are under **Reviewed**, marked **Carried over** with their reviews intact. The version picker opens v1, which is read-only and unchanged.

**Failure drills:** `scripts/chaos.sh restart|kill|flush|supersede`. A fast real model often finishes before the script can interrupt it. For a wide mid-extraction window, run the stack with `LLM_PROVIDER=fake FAKE_LLM_DELAY_MS=8000`. A drill really interrupted a run when the run log shows an `abandoned` attempt followed by a `succeeded` one.

**Development**
```sh
pnpm install
pnpm knip && pnpm turbo run lint typecheck build test            # no services needed
DATABASE_URL=postgres://… REDIS_URL=redis://… pnpm turbo run test:integration
```

---

## 2. Monorepo layout, and why

```
apps/
  api/        Fastify HTTP API + seed script. Never calls the LLM.
  worker/     BullMQ consumer + reconciler. The only process that calls the LLM.
  web/        Vite + React + TanStack Query review UI (served by nginx in compose).
packages/
  core/       Pure domain logic and ports (interfaces), no I/O: field types,
              field definitions, evidence validation, carry-over rule.
  db/         Drizzle schema, migrations, repositories. Every worker state
              transition (claim, lease, commit, fail, reconcile) lives here.
  extraction/ PDF → text (unpdf), and text → candidates through a provider
              registry (Gemini, Groq, Anthropic, fake).
  queue/      BullMQ adapter for the JobQueue port. Small on purpose.
```

Why it's split this way:
- **Pure logic is separate from I/O.** `core` has no dependencies. The hallucination check and the carry-over rule are where a subtle bug costs the most, so they're unit-tested directly against the real fixture text.
- **Ports and adapters.** The worker pipeline only sees four interfaces in `core/ports.ts` (`Extractor`, `JobQueue`, `ExtractionStore`, `RecoveryStore`). Postgres, BullMQ and the LLM SDKs are adapters behind them, wired in a single file (`worker/main.ts`). Tests swap in a scripted LLM without mocking anything.
- **One place for state transitions.** Every status change is a single conditional, run-id-guarded SQL statement in `db/repositories/extraction-store.ts`, so the whole state machine can be reviewed in one file.
- **API and worker are separate processes.** A slow or crashing LLM call can't stall uploads, and workers scale on their own.
- **Cheap to extend.** A new field type, document type or LLM provider is one entry or one file. None of them touch the pipeline.
- **The web app imports only types from `db`.** A server change that breaks the UI fails `tsc`, and no server code reaches the bundle.

`turbo.json` wires `build` (dependency-ordered, cached), `lint`, `typecheck`, `test` (unit, cached) and `test:integration` (real Postgres and Redis, never cached). CI runs all of them and builds the Docker images.

---

## 3. Schema, and how versions, values and reviews relate

```
documents            id, type, title, current_version_id
 └─ document_versions  version (unique per document), pdf, file_sha256, parsed_text,
    │                  status, attempts, current_run_id, lease_expires_at, retry_at, error
    ├─ extraction_runs   one row per attempt: worker_id, model, prompt, raw_response, status, error
    └─ extracted_values  UNIQUE(version_id, field): value, evidence + offsets, gap_reason,
       │                 review_state, change, previous_value_id → same field in the older version
       └─ reviews          append-only: approve | correct (corrected_value, note),
                           is_carried, carried_from_review_id
```

- **A version is an immutable snapshot.** It stores its own PDF and parsed text, so evidence validation and highlighting for version N always use N's text, even after N+1 exists. Nothing is ever deleted.
- **Values belong to a version, and reviews belong to a value.** Uploading v2 creates new value rows. v1's values and reviews stay exactly as they were.
- **A correction is an annotation, not an overwrite.** `extracted_values.value` is always what the (validated) LLM said. The correction is a `reviews` row, and the UI shows the effective value with "LLM said X" struck through. That gives an audit trail and per-field accuracy data, and carry-over always compares the LLM's own evidence.
- **Carried reviews are copied, not shared.** The v2 value gets its own review row (`is_carried = true`, pointing at the original), so each version's history can be queried on its own.
- **`UNIQUE(version_id, field)` is the idempotency backstop.** However a second run happens, a version can't end up with two values for a field.
- **`extraction_runs` keeps every attempt's prompt and raw response,** so any extraction can be debugged after the fact.

---

## 4. How extraction is coordinated: Redis vs Postgres

**Postgres decides; Redis only wakes workers up.** Redis holds nothing that can't be rebuilt, and runs without persistence in compose on purpose.

| In Postgres (must survive) | In Redis (disposable) |
|---|---|
| version status, attempts, lease, run id, retry time | "version X needs work" job messages |
| PDFs, parsed text, values, reviews | BullMQ bookkeeping |
| every run's prompt, raw response and error | |

Lifecycle: `queued → extracting → extracted | failed`, plus `superseded`.

1. **Upload:** the PDF and a `queued` version are written in one transaction, and the API returns `202` straight away. Enqueuing to Redis is best-effort (≤ 1s): if Redis is down, the upload still succeeds and the reconciler picks the version up later.
2. **Claim:** `UPDATE … SET status='extracting', attempts=attempts+1, current_run_id=<new uuid>, lease=now()+30s WHERE status='queued' AND …`. If duplicate jobs race, exactly one wins. The run id is a **fencing token**.
3. **Work:** the worker parses the PDF, calls the LLM, and renews the lease every 10s (the heartbeat). If a heartbeat finds the worker no longer owns the version, the LLM call is aborted.
4. **Guarded commit:** one transaction re-checks `current_run_id = <mine>`, runs the carry-over comparison, inserts all values and carried reviews, and sets `extracted`. It's all or nothing. A worker whose lease expired, or whose version was superseded, can't write anything.
5. **Reconciler** (at worker startup, then every 10s): expired leases go back to `queued`, or to `failed` after 3 attempts so a poison PDF can't loop forever. Every due `queued` version is re-enqueued. Jobs are deduplicated by `jobId = <versionId>-a<attempts>`.

How each failure plays out (all covered by `apps/api/test/integration.test.ts` and exercised with `scripts/chaos.sh`):

| Failure | What happens |
|---|---|
| `docker compose restart` (SIGTERM) | The worker aborts in-flight runs and hands them back as `queued` without spending an attempt. If Postgres is stopping too and that write can't land, the startup step below recovers the run. |
| Worker killed (SIGKILL) | There's no cleanup, so the lease simply stops being renewed. On startup a worker expires runs still marked under its own `worker_id` and re-queues them at once. A worker that never returns is recovered when its lease expires (≤ 30s plus one sweep). |
| Redis `FLUSHALL` + restart | The queue is empty, so the startup sweep re-enqueues every `queued` version from Postgres. Values, reviews and run logs were never in Redis. |
| Transient LLM error (429, 5xx, network) | The version goes back to `queued` with `retry_at = now() + backoff`, using the provider's Retry-After hint or 20s, 40s, 80s otherwise, capped at 5 min. The backoff lives in Postgres, so it survives a flush. After 3 attempts the version is `failed`. |
| LLM or parse error | The version is `failed` with a visible reason, and the run keeps its prompt and response. **Retry extraction** resets the attempt budget. |
| Same version extracted twice | The conditional claim, the guarded commit and `UNIQUE(version_id, field)` together leave exactly one set of values. Byte-identical re-uploads return the current version (`duplicate: true`). |
| Postgres down | The API returns errors and the worker's sweeps retry. Nothing is half-written, because every transition is one transaction. |

**Hallucination defence.** The LLM returns `{value, evidence, reason}` per field through structured output, and `core/validateCandidate` keeps a value only if:
- the value parses as its type,
- the quote appears **verbatim** in this version's parsed text (exact, then whitespace-insensitive only, because PDF line breaks), and
- the value is actually **stated in the quote**. That catches a real quote paired with an invented number.

Anything else is stored as a **gap**: `value: null` with the reason (including the rejected quote), and it's shown in the UI, never hidden. The prompt asks for quotes that include the label ("Due Date: 2025-10-14"), because the same date can appear twice in a document.

---

## 5. Open decisions: what I chose, and why

| Question | Choice | Why |
|---|---|---|
| **What does "unchanged" mean?** | Normalised value equal **and** the same evidence passage: identical quotes apart from whitespace, or the old quote still appears verbatim in the new text | Offsets are ignored, so text moving around doesn't matter. Gaps never carry over. The rule leans toward re-review: a false "changed" costs five seconds, while a false "unchanged" silently trusts a value nobody checked. On the fixtures, v2 sends back exactly `due_date` and `total_amount`, which the tests assert. |
| New version while the previous one is still extracting | **Supersede** | The client sent something newer. Finishing the old one wastes an LLM call and reviewer time, rejecting pushes retry logic onto the client, and queueing extracts a document nobody will review. The old worker's late result is rejected by the guarded commit, and the superseded version stays queryable. |
| Correction: replace or annotate? | **Annotate** (append-only `reviews`) | Keeps an audit trail and per-field accuracy data, and carry-over keeps comparing the LLM's own evidence. |
| Which version can be reviewed | Only the current one (`409` otherwise) | The carry-over comparison runs inside the commit, under the same document lock as reviews, so a review can never land on v1 after v2 has compared against it. Older versions are read-only history. |
| Polling vs streaming | **Poll every 2s, only while something is `queued`/`extracting`** | Status changes about three times per document. SSE or WebSockets add connection state, proxy configuration and reconnect logic for no visible gain, and polling survives restarts for free. |
| Store parsed text or re-parse | **Store per version** | Evidence and highlighting must stay stable even if the parser changes. |
| Where PDFs live | `bytea` in Postgres | One system of record and nothing extra to run, which is fine for one-page documents (see §7). |
| Who owns retries | Postgres (`attempts`, `retry_at`). BullMQ and SDK retries are off. | One retry policy with one source of truth. Two would disagree after a Redis flush. |
| Identical re-upload | Returns the current version | An impatient double upload shouldn't create v3. |

---

## 6. What I cut for time, and what I'd do next

- **Auth and reviewer identity.** `reviewer` is a free-text field. Next: real users, and showing who approved what.
- **Scanned and long documents.** There's no OCR and no chunking. A scanned PDF fails visibly with "no extractable text".
- **Highlights inside the PDF.** The quote is highlighted in the parsed text, and the PDF is linked but not annotated.
- **UI tests.** The behaviour lives in the API and is tested there. Next: a Playwright run of the v1 → v2 review flow.
- **A shared, validated API contract** (zod schemas used on both sides) instead of type-only inference.

---

## 7. What I'd change at 10,000 documents

- **PDFs move to object storage** (S3), keeping only the key and hash in Postgres. `bytea` bloats the tables and the backups.
- **A transactional outbox** replaces "enqueue on upload plus sweep everything". Add a partial index on active statuses, so the reconciler only handles leases and pages through them.
- **Read paths:** paginate the document list, and keep progress counters on the version row (updated in the review transaction) instead of a `GROUP BY` on every request.
- **Throughput:** run more workers, since claiming is already safe for N of them. Add queue rate limits that match the provider's quota, and use the provider's batch API for bulk re-extraction.
- **A quality loop:** track correction and gap rates per field and per document type, which is the signal for prompt changes. That's why corrections are stored beside the original value.
- **Many reviewers:** push status over SSE, and add review assignment and locking so two people don't review the same value.
