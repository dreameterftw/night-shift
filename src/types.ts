// Shared contract between the Omega crew, the supervisor and the dashboard.
// Plain types only (Node type stripping: no enums, no parameter properties).

export type IssueType = "bug" | "feature" | "question" | "docs" | "chore";
export type Priority = "P0" | "P1" | "P2" | "P3";

export interface IssueLite {
  number: number;
  title: string;
  body: string;
  labels: string[];
  author: string;
  createdAt: string;
  updatedAt: string;
  url: string;
  comments: number;
}

export interface TriageDecision {
  number: number;
  type: IssueType;
  priority: Priority;
  labels: string[];
  area: string;
  summary: string;
  /** Issue number this one duplicates, or null. */
  duplicateOf: number | null;
  /** What the reporter still needs to tell us (empty when the report is complete). */
  missingInfo: string[];
  /** A friendly first reply, posted only after a human approves it. */
  suggestedReply: string;
  /** 0..1, how sure the crew is. Below the threshold the issue goes to the human queue. */
  confidence: number;
  /** Who produced the final decision: the Claude crew, or the offline rules fallback. */
  source: "crew" | "rules";
  /** Notes the reviewer agent left when it changed the triager's answer. */
  reviewNotes?: string;
}

export interface DepFinding {
  name: string;
  ecosystem: "npm" | "PyPI";
  current: string;
  latest: string | null;
  updateType: "major" | "minor" | "patch" | "none" | "unknown";
  vulnerabilities: { id: string; summary: string; severity: string }[];
}

export type ProposalKind = "comment" | "close_duplicate" | "dependency_pr" | "escalate";

export interface Proposal {
  id: string; // stable: `${kind}:${target}` so a resumed run never queues it twice
  kind: ProposalKind;
  title: string;
  detail: string;
  issueNumber?: number;
  payload: Record<string, unknown>;
  createdAt: string;
  runId: string;
  status: "pending" | "approved" | "rejected" | "done" | "failed";
  result?: string;
}

export interface JournalEvent {
  at: string;
  kind:
    | "shift_started"
    | "shift_ended"
    | "cycle_started"
    | "cycle_finished"
    | "issue_triaged"
    | "labels_applied"
    | "proposal_queued"
    | "proposal_done"
    | "deps_checked"
    | "crash_detected"
    | "run_resumed"
    | "omega_restarted"
    | "error";
  message: string;
  runId?: string;
  data?: Record<string, unknown>;
}
