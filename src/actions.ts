// Executes a proposal a human approved in the morning. Every action is idempotent: approving twice,
// or retrying after a crash, never posts a second comment or opens a second PR.
import { GitHub } from "./github.ts";
import { bumpPackageJson } from "./deps.ts";
import { journal, updateCrewState } from "./store.ts";
import type { Proposal } from "./types.ts";

export async function executeProposal(gh: GitHub, p: Proposal, overrideBody?: string): Promise<string> {
  const n = p.issueNumber ?? 0;
  switch (p.kind) {
    case "comment": {
      const body = overrideBody?.trim() || String(p.payload.body ?? "");
      const labels = (p.payload.labels as string[] | undefined) ?? [];
      if (labels.length) await gh.addLabels(n, labels);
      const r = await gh.commentOnce(n, body, `night-shift:reply:${n}`);
      return r === "posted" ? `Reply posted on #${n}` : `Reply was already on #${n}`;
    }
    case "close_duplicate": {
      const of = Number(p.payload.of);
      await gh.addLabels(n, ["duplicate"]);
      await gh.closeAsDuplicate(n, of, `night-shift:duplicate:${n}`);
      return `#${n} closed as a duplicate of #${of}`;
    }
    case "escalate": {
      const labels = (p.payload.labels as string[] | undefined) ?? ["P0-critical"];
      const added = await gh.addLabels(n, labels);
      return added.length ? `Labelled #${n}: ${added.join(", ")}` : `#${n} already had those labels`;
    }
    case "dependency_pr":
      return openDependencyPr(gh, p);
    default:
      throw new Error(`Unknown proposal kind: ${String(p.kind)}`);
  }
}

async function openDependencyPr(gh: GitHub, p: Proposal): Promise<string> {
  const manifestPath = String(p.payload.manifestPath ?? "package.json");
  const updates = (p.payload.updates as { name: string; to: string }[]) ?? [];
  if (manifestPath !== "package.json") return "Only package.json updates can be opened as a PR for now";
  const file = await gh.getFile(manifestPath);
  if (!file) throw new Error(`${manifestPath} not found`);
  const content = bumpPackageJson(file.content, updates);
  const list = updates.map((u) => `- \`${u.name}\` → \`${u.to}\``).join("\n");
  const pr = await gh.openPullRequestWithFile({
    branch: `night-shift/deps-${shortHash(p.id)}`,
    path: manifestPath,
    content,
    message: `chore(deps): update ${updates.length} package(s)`,
    title: `chore(deps): update ${updates.length} package(s) (Night Shift)`,
    body: `The Night Shift dependency medic found these safe (patch/minor or security) updates overnight:\n\n${list}\n\nA human approved opening this PR. CI and the SonarQube quality gate run on it as usual.`,
  });
  return pr.existed ? `PR already open: ${pr.url}` : `PR opened: ${pr.url}`;
}

function shortHash(s: string): string {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

export async function decideProposal(
  gh: GitHub | null,
  id: string,
  decision: "approve" | "reject",
  overrideBody?: string,
): Promise<Proposal> {
  let target: Proposal | undefined;
  updateCrewState((s) => {
    target = s.proposals[id];
  });
  if (!target) throw new Error("No such proposal");
  if (target.status === "done" || target.status === "rejected") return target;
  if (decision === "reject") {
    return setStatus(id, "rejected", "Rejected by you");
  }
  if (!gh) throw new Error("GitHub is not configured");
  setStatus(id, "approved");
  try {
    const result = await executeProposal(gh, target, overrideBody);
    journal({ kind: "proposal_done", message: result, data: { id } });
    return setStatus(id, "done", result);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    journal({ kind: "error", message: `Approved action failed: ${message}`, data: { id } });
    return setStatus(id, "failed", message);
  }
}

function setStatus(id: string, status: Proposal["status"], result?: string): Proposal {
  let out: Proposal | undefined;
  updateCrewState((s) => {
    const p = s.proposals[id];
    if (!p) return;
    p.status = status;
    if (result !== undefined) p.result = result;
    out = p;
  });
  if (!out) throw new Error("No such proposal");
  return out;
}
