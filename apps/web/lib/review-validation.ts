/**
 * Shared two-pass validation and cross-file context logic used by both
 * reviewer.ts (PR reviews) and review-core.ts (local reviews).
 */

import { searchSimilarChunks } from "@/lib/qdrant";
import { createEmbeddings } from "@/lib/embeddings";
import { logAiUsage } from "@/lib/ai-usage";
import { createAiMessage } from "@/lib/ai-router";
import type { InlineFinding } from "@/lib/review-dedup";
import type { CrossFileQuery, VerificationQuery } from "@/lib/review-helpers";
import { cappedConfidence } from "@/lib/review-helpers";
import { getCategoryConfidenceThreshold } from "@/lib/review-categories";

// ─── Types ──────────────────────────────────────────────────────────────────

export type FileContentFetcher = (filePath: string) => Promise<string>;

// ─── Cross-File Context Gathering ───────────────────────────────────────────

const MAX_CHARS_PER_CHUNK = 3000;

export async function gatherCrossFileContext(
  queries: CrossFileQuery[],
  repoId: string,
  orgId: string,
  fileContentFetcher?: FileContentFetcher,
): Promise<string> {
  if (queries.length === 0) return "";

  const chunks: string[] = [];
  const seen = new Set<string>();

  // Batch embed all queries at once
  const queryTexts = queries.map((q) => q.query);
  let embeddings: number[][];
  try {
    embeddings = await createEmbeddings(queryTexts, {
      organizationId: orgId,
      operation: "cross-file-verification",
    });
  } catch {
    console.warn("[review-validation] Failed to create embeddings for cross-file queries");
    return "";
  }

  // Search Qdrant for each query
  for (let i = 0; i < queries.length; i++) {
    const query = queries[i];
    const vector = embeddings[i];
    if (!vector || vector.length === 0) continue;

    try {
      const results = await searchSimilarChunks(repoId, vector, 3, query.query);
      for (const r of results) {
        const key = `${r.filePath}:${r.startLine}`;
        if (!seen.has(key)) {
          seen.add(key);
          chunks.push(`// ${r.filePath}:L${r.startLine}-L${r.endLine}\n${r.text.slice(0, MAX_CHARS_PER_CHUNK)}`);
        }
      }
    } catch {
      // Qdrant search failed for this query — try fallback
    }

    // Fallback: fetch file via GitHub/Bitbucket API if Qdrant returned nothing
    if (chunks.length === 0 && query.filePath && fileContentFetcher) {
      try {
        const content = await fileContentFetcher(query.filePath);
        if (content) {
          const key = `file:${query.filePath}`;
          if (!seen.has(key)) {
            seen.add(key);
            chunks.push(`// ${query.filePath}\n${content.slice(0, MAX_CHARS_PER_CHUNK)}`);
          }
        }
      } catch {
        // File fetch failed — skip silently
      }
    }
  }

  return chunks.join("\n\n");
}

// ─── Existence Evidence ─────────────────────────────────────────────────────

/** Cap the full-file scan for existence checks so a pathological file can't blow up the prompt. Env-tunable. */
export const MAX_VERIFY_FILE_CHARS = (() => {
  const n = Number(process.env.MAX_VERIFY_FILE_CHARS);
  return Number.isFinite(n) && n > 0 ? n : 200_000;
})();

/**
 * Search the FULL file for a symbol a finding claims is "missing" and return a
 * definitive existence signal. This is the truncation-proof check: a "route not
 * registered" / "missing export" finding is verified against the real file, so
 * the validator never has to infer absence from a (possibly truncated) diff.
 */
function buildExistenceEvidence(filePath: string, content: string, symbol: string): string {
  const lines = content.slice(0, MAX_VERIFY_FILE_CHARS).split("\n");
  const needle = symbol.toLowerCase();
  const hits: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].toLowerCase().includes(needle)) {
      hits.push(i);
      if (hits.length >= 3) break;
    }
  }
  const header = `[SAME FILE — FULL FILE SEARCHED] // ${filePath} (${lines.length} lines)`;
  if (hits.length === 0) {
    return `${header}\n>> SYMBOL "${symbol}" NOT FOUND anywhere in the file — the "missing" claim may be correct.`;
  }
  const snippets = hits.map((ln) => {
    const body = lines.slice(Math.max(0, ln - 4), Math.min(lines.length, ln + 5)).join("\n");
    return `>> SYMBOL "${symbol}" FOUND at ${filePath}:L${ln + 1}\n${body}`;
  });
  return `${header}\n${snippets.join("\n\n")}`;
}

// ─── Finding Verification Context ──────────────────────────────────────────

/**
 * For each finding, gather targeted context from Qdrant to verify or disprove
 * the finding's claim. Unlike gatherCrossFileContext (which searches for
 * cross-file references), this searches the finding's OWN file to check
 * claims like "missing import" or "inconsistent pattern".
 *
 * Returns a map of findingIndex → verification context string.
 */
export async function gatherVerificationContext(
  queries: VerificationQuery[],
  repoId: string,
  orgId: string,
  fileContentFetcher?: FileContentFetcher,
): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  if (queries.length === 0) return result;

  // Batch embed all verification queries
  const queryTexts = queries.map((q) => q.query);
  let embeddings: number[][];
  try {
    embeddings = await createEmbeddings(queryTexts, {
      organizationId: orgId,
      operation: "finding-verification",
    });
  } catch {
    console.warn("[review-validation] Failed to create embeddings for verification queries");
    return result;
  }

  // Search Qdrant for each query and group results by finding index
  const findingChunks = new Map<number, string[]>();

  // Dedupe file fetches across queries (existence checks often fetch the same file twice).
  const fileCache = new Map<string, Promise<string>>();
  const fetchFile = (path: string): Promise<string> => {
    if (!fileContentFetcher) return Promise.resolve("");
    let p = fileCache.get(path);
    if (!p) {
      p = fileContentFetcher(path).catch(() => "");
      fileCache.set(path, p);
    }
    return p;
  };

  for (let i = 0; i < queries.length; i++) {
    const query = queries[i];
    const vector = embeddings[i];
    if (!vector || vector.length === 0) continue;

    const idx = query.findingIndex;
    if (!findingChunks.has(idx)) findingChunks.set(idx, []);
    const chunks = findingChunks.get(idx)!;

    try {
      const results = await searchSimilarChunks(repoId, vector, 3, query.query);
      for (const r of results) {
        // Prioritize results from the finding's own file
        const isOwnFile = query.filePath && r.filePath.endsWith(query.filePath.replace(/^.*?\//, ""));
        const prefix = isOwnFile ? "[SAME FILE] " : "";
        chunks.push(`${prefix}// ${r.filePath}:L${r.startLine}-L${r.endLine}\n${r.text.slice(0, MAX_CHARS_PER_CHUNK)}`);
      }
    } catch {
      // Qdrant search failed — try fallback
    }

    // Existence / "missing X" claims must be checked against the REAL file, not
    // inferred from a (possibly truncated) diff or a partial Qdrant snippet.
    // Always fetch the full file and search it for the symbol — this is what
    // kills "route still missing" false positives on truncated diffs.
    if (query.existence && query.filePath && query.symbol && fileContentFetcher) {
      const content = await fetchFile(query.filePath);
      chunks.push(
        content
          ? buildExistenceEvidence(query.filePath, content, query.symbol)
          : `[SAME FILE — FETCH FAILED] // ${query.filePath}\n>> Could not fetch the file to verify "${query.symbol}". Do NOT confirm absence you cannot verify.`,
      );
    } else {
      // Fallback: fetch file header if we have a filePath and no same-file results
      const hasSameFileResult = chunks.some((c) => c.startsWith("[SAME FILE]"));
      if (!hasSameFileResult && query.filePath && fileContentFetcher) {
        const content = await fetchFile(query.filePath);
        if (content) {
          // Get the first 2000 chars (imports/header section) which is most useful for verification
          chunks.push(`[SAME FILE] // ${query.filePath}:L1 (file header)\n${content.slice(0, 2000)}`);
        }
      }
    }
  }

  // Build per-finding verification context
  for (const [idx, chunks] of findingChunks) {
    if (chunks.length > 0) {
      const query = queries.find((q) => q.findingIndex === idx);
      const header = query ? `Verification for: ${query.claim}` : "Verification context";
      result.set(idx, `--- ${header} ---\n${chunks.join("\n\n")}`);
    }
  }

  return result;
}

// ─── Two-Pass Validation ────────────────────────────────────────────────────

export const VALIDATION_MODEL = "claude-sonnet-5";

export async function validateFindings(
  findings: InlineFinding[],
  diff: string,
  orgId: string,
  confidenceThreshold: number,
  crossFileContext?: string,
  logPrefix = "[review-validation]",
  verificationContext?: Map<number, string>,
  fileTree?: string,
): Promise<InlineFinding[]> {
  if (findings.length === 0) return findings;

  // Build findings summary with per-finding verification context inline
  const findingsSummary = findings
    .map((f, i) => {
      let entry = `[${i}] ${f.severity} ${f.title} (confidence: ${f.confidence})\nFile: ${f.filePath}:L${f.startLine}\nDescription: ${f.description}`;
      const verification = verificationContext?.get(i);
      if (verification) {
        entry += `\n\n>> VERIFICATION CONTEXT FOR FINDING [${i}]:\n${verification}`;
      }
      return entry;
    })
    .join("\n\n");

  const crossFileSection = crossFileContext
    ? `\n\n## Referenced Code Context (for cross-file verification)\nThese code snippets are from files referenced by findings. Use them to verify function signatures, types, and APIs:\n\n${crossFileContext}`
    : "";

  // The diff shown here is a window, not the whole change. Tell the model so it
  // never infers that something is "missing" just because it falls outside it.
  // Match the effective review-diff cap (providers truncate at ~30k) so the
  // validator sees the same diff the review did. Validating on a smaller window
  // than the review would let it drop findings whose evidence sits in the blind
  // zone — a false-negative regression once validation covers the full finding
  // union (#647).
  const DIFF_WINDOW = 30000;
  const diffWindow =
    diff.length > DIFF_WINDOW
      ? diff.slice(0, DIFF_WINDOW) +
        `\n\n[... diff truncated for validation — only the first ${DIFF_WINDOW.toLocaleString()} of ${diff.length.toLocaleString()} chars are shown. Do NOT infer that anything is "missing" or "absent" from this window; the rest of the diff, and the unchanged parts of each file, are not shown here.]`
      : diff;

  const fileTreeSection = fileTree
    ? `\n\nREPOSITORY FILE TREE (ground truth for file existence — if a path appears here, the file exists even when it is absent from the diff window):\n${fileTree}`
    : "";

  const response = await createAiMessage(
    {
      model: VALIDATION_MODEL,
      // Raised from 2048 to fit per-finding citations/refutations without the
      // validator truncating its own JSON.
      maxTokens: 4096,
      // Sonnet 5 defaults to adaptive thinking; this is a JSON-out utility call.
      thinking: "disabled",
      messages: [
        {
          role: "user",
          content: `You are a senior code reviewer running an ADVERSARIAL check on findings from an automated review. Your default stance is skepticism: for each finding, actively try to REFUTE it using the diff and the provided context. A finding survives with high confidence ONLY if you cannot refute it and can point to the concrete evidence that proves it. Assign a confidence score (0-100); a finding you can refute, or cannot tie to concrete evidence, gets a LOW score.

FINDINGS:
${findingsSummary}

DIFF:
\`\`\`diff
${diffWindow}
\`\`\`${crossFileSection}${fileTreeSection}

Scoring guide:
- 90-100: Issue is directly visible in the diff with near-certainty
- 70-89: Issue is clearly supported by the diff and context
- 50-69: Issue is inferred from patterns, likely but not certain
- 20-49: Issue is speculative or weakly supported
- 0-19: False positive — not supported by the diff at all

When a finding claims a function call has wrong parameters, a missing import, or a type mismatch:
- Check the "Referenced Code Context" section if available for the actual definition
- If the context confirms the usage is correct, assign confidence 10-20
- If the context confirms the issue, keep or raise confidence

When a finding flags a "broad" operation (regex, string replacement, deletion) as over-aggressive:
- Check whether the input is already constrained by prior code (capture groups, filters, conditionals)
- If the input is pre-scoped so the broad operation is intentionally exhaustive, assign confidence 10-20

When a finding is based on a general heuristic ("don't replace all X", "avoid broad regex") rather than a concrete traced bug:
- If no specific incorrect behavior is demonstrated, assign confidence 30-50

When the diff includes comments explaining the domain-specific reason for an approach and the finding contradicts that without concrete counter-evidence:
- Assign confidence 10-20

CRITICAL — VERIFICATION CONTEXT:
Some findings include a ">> VERIFICATION CONTEXT" section with actual code from the repository (fetched from the vector database). This is ground truth from the indexed codebase. Use it to verify or disprove the finding's claims:
- If a finding claims "missing import for X" but the verification context shows the import already exists in the same file, assign confidence 0-10 — it is a false positive
- If a finding claims "missing function call" but the verification context shows the function is already called, assign confidence 0-10
- If a finding claims "inconsistent pattern" but the verification context shows the pattern difference is due to different call-site architectures (both achieving the same result), assign confidence 0-10
- Lines marked [SAME FILE] are from the finding's own file — these are the strongest evidence for or against the claim
- If verification context CONFIRMS the issue (e.g., the import truly does not exist), keep or raise confidence

EXISTENCE / "MISSING X" FINDINGS (route not registered, handler/export/import missing, file not found):
- These were checked against the ACTUAL file, not just the diff. Look for a ">> SYMBOL ... FOUND" or ">> SYMBOL ... NOT FOUND" line, or a "[SAME FILE — FULL FILE SEARCHED]" block, in the verification context.
- If the symbol was FOUND in the file, the thing EXISTS — assign confidence 0-10 (false positive), even if it is not visible in the diff window above. The diff is only a window; the file is the ground truth.
- If the verification context says "FETCH FAILED" or the symbol could not be checked, you CANNOT verify absence — assign confidence ≤20. Never confirm a "missing" claim you were unable to verify against the file.
- Never raise confidence on a "missing X" finding solely because X is absent from the (possibly truncated) diff window.
- If the file path appears in the REPOSITORY FILE TREE, never confirm a "file does not exist / missing file" finding for it.

When a finding claims something is "missing" from a new function (missing DB save, missing auth, missing cleanup):
- Check if the function is called from a larger handler visible in the diff — the caller may already do it
- If the diff shows a function being invoked within a handler that performs the "missing" step earlier, assign confidence 10-20

When a finding flags a pattern as problematic (polling, unencrypted storage, streaming approach):
- Check if the SAME pattern already exists elsewhere in the diff or Referenced Code Context
- If an identical pattern is used nearby in the same file or project, assign confidence 10-20 — the new code is following established conventions

When a finding flags code duplication or DRY violations:
- If the two code paths serve different purposes, handle different concerns, or are likely to diverge, assign confidence 10-20
- Only keep duplication findings (confidence 50+) when the code is truly identical, serves the same purpose, and would clearly benefit from abstraction

When a finding flags a literal number as a "magic number" or "not configurable":
- If it is a cosmetic UX value (delays, timing), a one-time operational constant, or a trivial threshold used in a single place, assign confidence 10-20
- Only keep magic number findings when the value appears multiple times or has non-obvious domain significance

When a finding flags storage/column size concerns:
- If the column type is TEXT, JSONB, or similar unbounded type, assign confidence 10-20
- Only keep size findings when there is evidence the column has a restrictive type (VARCHAR with small limit)

For each finding, respond with ONLY a JSON array. For a finding you KEEP (high
confidence), include a one-line "citation" with the concrete diff location
(\`file:Lnn\`) that proves it. For a finding you REFUTE or doubt (low confidence),
include a short "refutation" saying why:
[{"index": 0, "confidence": 92, "citation": "src/db.ts:L42"}, {"index": 1, "confidence": 15, "refutation": "the null guard already exists 3 lines above"}, ...]

Output ONLY the JSON array, nothing else.`,
        },
      ],
    },
    orgId,
  );

  await logAiUsage({
    provider: response.provider,
    model: VALIDATION_MODEL,
    operation: "review-validation",
    inputTokens: response.usage.inputTokens,
    outputTokens: response.usage.outputTokens,
    cacheReadTokens: response.usage.cacheReadTokens,
    cacheWriteTokens: response.usage.cacheWriteTokens,
    organizationId: orgId,
  });

  try {
    const jsonMatch = response.text.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return findings; // fail-open ONLY on parse error
    const scores = JSON.parse(jsonMatch[0]) as {
      index: number;
      confidence: number;
      citation?: string;
      refutation?: string;
    }[];
    const scoreMap = new Map(scores.map((s) => [s.index, s]));

    const validated = findings
      .map((f, i) => {
        const score = scoreMap.get(i);
        // Unscored, or a score with no numeric confidence → keep the finding's
        // original confidence. Never let a malformed entry silently drop it.
        if (!score || typeof score.confidence !== "number") return f;
        const hasCitation = Boolean(score.citation && score.citation.trim());
        const confidence = cappedConfidence(f.severity, score.confidence, hasCitation);
        // Emit refutation reasons for offline false-positive analysis.
        if (score.refutation && score.refutation.trim()) {
          console.log(`${logPrefix} refuted "${f.title}" (${f.filePath}:L${f.startLine}) → ${confidence}: ${score.refutation.trim()}`);
        }
        return { ...f, confidence };
      })
      .filter((f) => f.confidence >= getCategoryConfidenceThreshold(f.category, confidenceThreshold));

    console.log(`${logPrefix} Adversarial validation: ${validated.length}/${findings.length} findings kept (base threshold: ${confidenceThreshold}, per-category)`);
    return validated;
  } catch {
    console.warn(`${logPrefix} Failed to parse adversarial validation response, keeping all findings`);
    return findings;
  }
}
