/** Column order of the usage CSV export. */
export const USAGE_CSV_HEADER = [
  "date",
  "operation",
  "model",
  "provider",
  "input_tokens",
  "output_tokens",
  "cost_usd",
] as const;

export type UsageCsvRow = {
  createdAt: Date;
  operation: string;
  model: string;
  provider: string;
  inputTokens: number;
  outputTokens: number;
  /** Null for own-key usage (nothing charged) and rows predating the cost snapshot. */
  chargedCostUsd: number | null;
};

// Cells starting with these characters are read as formulas by Excel/Sheets/LibreOffice.
const CSV_FORMULA_PREFIX = /^[=+\-@\t\r]/;
// Plain signed decimals (e.g. a negative cost from a future refund) are numbers, not formulas.
const CSV_NUMERIC = /^-?\d+(\.\d+)?$/;

/** RFC 4180 quoting, plus a leading apostrophe for formula-like text values. */
export function usageCsvCell(value: string): string {
  const escaped = value.replace(/"/g, '""');
  if (CSV_FORMULA_PREFIX.test(value) && !CSV_NUMERIC.test(value)) return `"'${escaped}"`;
  if (/[",\n\r]/.test(value)) return `"${escaped}"`;
  return value;
}

export function usageCsvLine(row: UsageCsvRow): string {
  return [
    row.createdAt.toISOString(),
    row.operation,
    row.model,
    row.provider,
    String(row.inputTokens),
    String(row.outputTokens),
    row.chargedCostUsd === null ? "" : row.chargedCostUsd.toFixed(6),
  ]
    .map(usageCsvCell)
    .join(",") + "\n";
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Parses inclusive YYYY-MM-DD bounds (UTC) into a [start, end] Date pair.
 * Returns null when either bound is missing, malformed, or from > to.
 */
export function parseUsageDateRange(
  from: string | null,
  to: string | null,
): { start: Date; end: Date } | null {
  if (!from || !to || !DAY.test(from) || !DAY.test(to)) return null;
  const start = new Date(`${from}T00:00:00.000Z`);
  const end = new Date(`${to}T23:59:59.999Z`);
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;
  // Reject impossible dates such as 2026-02-31 that Date silently rolls over.
  if (start.toISOString().slice(0, 10) !== from || end.toISOString().slice(0, 10) !== to) return null;
  if (start > end) return null;
  return { start, end };
}
