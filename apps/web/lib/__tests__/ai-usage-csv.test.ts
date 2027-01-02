import { describe, it, expect } from "bun:test";
import { parseUsageDateRange, usageCsvCell, usageCsvLine } from "@/lib/ai-usage-csv";

describe("parseUsageDateRange", () => {
  it("returns inclusive UTC bounds for a valid range", () => {
    const r = parseUsageDateRange("2026-01-01", "2026-01-31");
    expect(r?.start.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(r?.end.toISOString()).toBe("2026-01-31T23:59:59.999Z");
  });

  it("rejects missing, malformed, impossible, or reversed dates", () => {
    expect(parseUsageDateRange(null, "2026-01-31")).toBeNull();
    expect(parseUsageDateRange("2026-1-1", "2026-01-31")).toBeNull();
    expect(parseUsageDateRange("2026-02-31", "2026-03-01")).toBeNull();
    expect(parseUsageDateRange("2026-02-01", "2026-01-01")).toBeNull();
  });
});

describe("usageCsvCell", () => {
  it("quotes values containing commas, quotes, or newlines", () => {
    expect(usageCsvCell("a,b")).toBe('"a,b"');
    expect(usageCsvCell('say "hi"')).toBe('"say ""hi"""');
  });

  it("neutralises formula-like values", () => {
    expect(usageCsvCell("=SUM(A1)")).toBe(`"'=SUM(A1)"`);
    expect(usageCsvCell("-SUM(A1)")).toBe(`"'-SUM(A1)"`);
  });

  it("leaves signed numeric values unprefixed so accounting columns stay numeric", () => {
    expect(usageCsvCell("-0.500000")).toBe("-0.500000");
  });
});

describe("usageCsvLine", () => {
  it("emits columns in the documented order with 6-decimal cost", () => {
    const line = usageCsvLine({
      createdAt: new Date("2026-03-04T05:06:07.000Z"),
      operation: "review",
      model: "claude-sonnet-4-20250514",
      provider: "anthropic",
      inputTokens: 1000,
      outputTokens: 500,
      chargedCostUsd: 0.0126,
    });
    expect(line).toBe("2026-03-04T05:06:07.000Z,review,claude-sonnet-4-20250514,anthropic,1000,500,0.012600\n");
  });

  it("leaves cost empty when no platform charge was recorded", () => {
    const line = usageCsvLine({
      createdAt: new Date("2026-03-04T00:00:00.000Z"),
      operation: "chat",
      model: "llama3",
      provider: "ollama",
      inputTokens: 0,
      outputTokens: 0,
      chargedCostUsd: null,
    });
    expect(line.endsWith(",0,0,\n")).toBe(true);
  });
});
