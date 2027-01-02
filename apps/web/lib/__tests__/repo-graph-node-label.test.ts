import { describe, expect, it } from "bun:test";
import { graphNodeLabel } from "@/app/(app)/repositories/[id]/graph/repo-graph-view";

describe("repository graph node tooltip", () => {
  it("renders a file path containing HTML as text", () => {
    const label = graphNodeLabel({ path: 'src/<img src=x onerror="alert(1)">.ts' });
    expect(label).not.toContain("<img");
    expect(label).toBe("src/&lt;img src=x onerror=&quot;alert(1)&quot;&gt;.ts");
  });
});
