import { createHash } from "node:crypto";
import type { ReviewFileInput, ReviewInput } from "@/lib/review-coverage";

const fullSha = /^(?!0{40}$)[0-9a-f]{40}$/;
const safePath = (path: string) => path.length <= 4096 && /^[a-zA-Z0-9._/-]+$/.test(path)
  && path.split("/").every(part => part && part !== "." && part !== "..");
type Revision = Pick<ReviewInput, "provider" | "headSha" | "baseSha">;
export type RenamedFileEvidence = {
  provider: "github";
  headSha: string;
  baseSha: string;
  path: string;
  previousPath: string;
  blobSha: string;
  rawSection: string;
  rawSectionSha256: string;
};

/** A file moved with identical content has no hunks: Git prints only the rename, with no index or mode line. */
export function createRenamedFileEvidence(file: ReviewFileInput, revision: Revision, section: string | undefined): RenamedFileEvidence | undefined {
  if (!section || revision.provider !== "github" || !revision.headSha || !revision.baseSha
    || !fullSha.test(revision.headSha) || !fullSha.test(revision.baseSha)
    || file.change !== "renamed" || !file.previousPath || file.previousPath === file.path || file.patch !== undefined
    || file.unavailable !== undefined || file.additions !== 0 || file.deletions !== 0
    || !file.blobSha || !fullSha.test(file.blobSha) || !safePath(file.path) || !safePath(file.previousPath)) return;
  if (section !== `diff --git a/${file.previousPath} b/${file.path}\nsimilarity index 100%\nrename from ${file.previousPath}\nrename to ${file.path}\n`) return;
  return { provider: "github", headSha: revision.headSha, baseSha: revision.baseSha, path: file.path, previousPath: file.previousPath,
    blobSha: file.blobSha, rawSection: section, rawSectionSha256: createHash("sha256").update(section).digest("hex") };
}

/** Recheck persisted evidence before treating its declaration as supplied input. */
export function validateRenamedFileEvidence(file: ReviewFileInput, revision: Revision, evidence: RenamedFileEvidence | undefined): RenamedFileEvidence | undefined {
  if (!evidence || typeof evidence.rawSection !== "string") return;
  const verified = createRenamedFileEvidence(file, revision, evidence.rawSection);
  if (!verified || Object.keys(evidence).length !== Object.keys(verified).length
    || (Object.keys(verified) as (keyof RenamedFileEvidence)[]).some(key => evidence[key] !== verified[key])) return;
  return verified;
}
