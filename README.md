# Possum Patrol Command Center

Interview MVP foundation for inbox triage and follow-up prioritization.

## Current Scope

- Reads provided source data from `./data` (**read-only**)
- Generates derived snapshot `./output/command_center.json`
- React + Vite frontend scaffold to visualize command center queues
- No external services, no Gmail integration, no database

## Project Layout

- `data/` — provided input files (do not edit)
- `processor/generate_command_center.py` — local data pipeline and scoring
- `schemas/command_center.schema.json` — contract for generated snapshot
- `output/` — generated artifacts
- `frontend/` — React + Vite TypeScript app

## Priority Model

`priority_score` is an integer from `0` to `100`.

Queue thresholds:
- `handle_now`: `>= 80`
- `today`: `60-79`
- `can_wait`: `35-59`
- `backlog`: `< 35`

## Quick Start

Two processes run in parallel: the trigger server (handles Refresh button calls from the UI) and the Vite dev server (serves the frontend).

### 1. Install frontend dependencies (first time only)

```bash
cd /home/carsone/projects/25madison/pestcontrol/frontend
npm install
```

### 2. Generate the initial snapshot

```bash
cd /home/carsone/projects/25madison/pestcontrol
python3 processor/generate_command_center.py
```

This writes `output/command_center.json` and `frontend/public/command_center.json`.

### 3. Start the trigger server (terminal 1)

```bash
cd /home/carsone/projects/25madison/pestcontrol
python3 processor/trigger_server.py
```

Listens on `http://127.0.0.1:5174`. The Vite dev server proxies `/api/*` requests here.

> **Important:** If you edit `generate_command_center.py`, restart this server — it imports the pipeline module at startup and caches it for the lifetime of the process.

### 4. Start the frontend (terminal 2)

```bash
cd /home/carsone/projects/25madison/pestcontrol/frontend
npm run dev
```

Open `http://localhost:5173`. Click **Refresh** in the UI to re-run the pipeline and reload the snapshot.

### Build frontend

```bash
cd /home/carsone/projects/25madison/pestcontrol/frontend
npm run build
```

## Known Issues / Interesting Edge Cases

These are real artifacts from the sample dataset worth calling out during a demo. Each one points to a genuine limitation or tradeoff in the current system.

---

**Mike Poteet — blocklisted client with a real problem**
Mike got into a dispute with Skye's dad in 2019 and is on the blocklist. His email is a genuine service request ("a possum has gotten into my crawlspace and I can't find anyone else who'll come out. I'll pay double.") but the pipeline assigns him a score of 0 and drops him to the bottom of the backlog. He'll never surface unless Skye looks for him manually. The system is working as designed here, but it illustrates a gap: blocklisted contacts might have time-sensitive legitimate needs, and there's no escalation path or notification for a human to make the judgment call. A real system might flag these separately rather than silently burying them.

---

**Garth Whitmore — Possum Patrol is not a band**
Garth is trying to book a band for his nephew's bar mitzvah and has sent two progressively desperate emails. The first ("are you available for a 90-minute set?") was classified as `quote_request` with a score of 45 — plausibly wrong but harmlessly low. The second follow-up ("Cantor cancelled. I'm prepared to offer $3,000 for a 60-minute Possum Patrol set.") was classified as `vendor` with a score of 30. Neither classification is correct; the right label would be something like `unrelated` or `misdirected`. He'll never get a response, which is fine — but the fact that neither email landed in a clear "this isn't a pest control inquiry" bucket is a gap in intent coverage. A dedicated `unrecognized_intent` or `not_a_customer` queue would make this cleaner.

---

**Larry W. — raccoons stole his crypto wallet**
Larry's first email describes raccoons breaking into his garage and stealing a hardware crypto wallet containing $47,000. The pipeline emergency_hard_overrode it to `handle_now` — there is a real wildlife intrusion, so that's defensible. His follow-up reports that "the raccoons have NOT returned the Ledger" and that he now believes they may be working with his ex-wife and that this is "a federal matter." The follow-up was scored at 51 and landed in `can_wait`. Both are in the correct relative order, but the pipeline has no way to detect that a real service request has drifted into something no pest control company can solve. Worth noting as a case where human judgment is essential and a status/notes field per client would help.

---

**Mountain Brook Veterinary — recurring contract from a referral, buried in backlog**
A veterinary clinic in Ringgold reached out for a monthly inspection quote, mentioning that Dr. Oyelaya at Hixson Vet (presumably an existing client) recommended them. The pipeline classified it as `prospect_low_fit_deprioritized` and moved it from `can_wait` to backlog. A referred lead asking for a recurring monthly contract is arguably the highest-value kind of new business email in the dataset. The `prospect_low_fit` policy is too blunt — it's designed to deprioritize cold commercial outreach, but it incorrectly caught a warm referral with recurring revenue potential.

---

**The Crash Pad (hostel) — commercial job suppressed as low-fit**
A hostel GM reported a confirmed bed bug case in a dorm room and requested a quote including treatment for adjacent rooms. Same problem as above: `prospect_low_fit_deprioritized` knocked it to backlog. Bed bug remediation in a multi-room commercial property is a significant job and likely a recurring client if handled well. The low-fit policy needs finer-grained logic — perhaps distinguishing between mass cold outreach (Verizon, YellowPages) and genuine inbound service requests from new commercial prospects.

---

## Design Decisions

### No LLM calls at runtime

Draft generation is fully template-based and deterministic. LLMs were deliberately avoided for a few reasons:

- **Cost passes to the operator.** Skye is a one-person small business. Per-message API usage adds up fast, and the value proposition of a triage tool shouldn't come with a recurring per-use bill she has to think about.
- **Predictability matters in operations.** A big issue with LLMs is transparency. A drafted reply generated by a rule is auditable and edits predictably. An LLM draft can hallucinate pricing, invent policy, or change tone unexpectedly, which are all higher-stakes mistakes in a service business than in most other contexts. Furthermore, the triage score is generated from a set of rules. These rules can be adjust on a needed basis. If LLMs were used to distinguish this score, their reasoning is obfuscated, making it difficult to make changes to its decision-making process when needed. 
- **The hard part isn't writing.** Skye knows how to write a reply. The hard part is knowing *which* email to reply to first and *what* it's asking. The system focuses its intelligence there instead.

LLM drafting would be a reasonable future add-on if Skye opted into it, but it shouldn't be load-bearing infrastructure.

### Client-centric view, not email-centric

The main table groups emails by sender (client) rather than surfacing individual messages. A pest control business has ongoing client relationships — the same person may send multiple emails about a quote, a scheduled visit, and a follow-up complaint. Treating these as separate rows obscures the relationship and inflates apparent workload.

Grouping by client lets Skye see the full conversation thread in one click and assigns a composite priority score that accounts for thread depth and follow-up risk across the whole relationship.

### Deterministic integer priority scoring

Priority is an integer `0–100` computed from weighted factors (urgency signals, intent type, VIP tier, follow-up risk, thread depth, etc.). This was chosen over a qualitative label ("urgent"/"normal") or a black-box model score because:

- The score is explainable — the UI shows a breakdown of every contributing factor
- Thresholds are easy to tune without retraining anything
- Skye can build intuition for what a "75" means over time

### External services are isolated from the client queue

Vendor invoices, CRM trial emails, and directory listing pitches were being scored alongside real client requests and distorting the queue. The system detects these by intent label and keyword signals and routes them to a separate "External Services" tab so they don't pollute the client triage view.

### No auto-send

The draft workflow is simulate-only. The system generates and pre-populates a reply but Skye explicitly clicks "Send Reply (Simulated)" to confirm. Auto-sending based on a queue triage tool — without deeper Gmail integration, thread awareness, and explicit opt-in — risks sending replies to the wrong thread or at the wrong moment. Human review stays in the loop.

### Static JSON snapshot instead of live queries

The pipeline writes a single `command_center.json` snapshot that the frontend fetches. There's no API server, no database, and no live query path. This makes the local dev loop instant, eliminates infrastructure complexity for an MVP, and means the frontend is trivially deployable as a static site if needed. The tradeoff is that the view is only as fresh as the last pipeline run — acceptable for a triage inbox checked a few times a day.

## What Was Prioritized

- Deterministic local workflow from static files
- Stable JSON contract for frontend velocity
- Explainable integer priority scoring

## Deferred (Intentional)

- Gmail sync and external services
- API backend + auth
- Database persistence
- Auto-send email workflows
