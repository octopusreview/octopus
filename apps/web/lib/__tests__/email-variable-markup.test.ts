import { describe, expect, it } from "bun:test";
import { renderEmailPreview } from "@/lib/email-renderer";

describe("email template variables render as literal text", () => {
  it("does not let a variable value add a link or close template bold", async () => {
    const { html } = await renderEmailPreview(
      {
        subject: "You've been invited to join {{organizationName}}",
        body: "**{{inviterName}}** has invited you to join **{{organizationName}}** as a **{{role}}**.",
      },
      {
        inviterName: "Eve [x](https://inviter.example)",
        organizationName: "Acme** [Verify](https://evil.example) **`c`",
        role: "member",
      },
    );

    expect(html).not.toContain('href="https://evil.example"');
    expect(html).not.toContain('href="https://inviter.example"');
    expect(html).not.toContain("<code");
    expect(html).toContain(
      "<strong>Acme** [Verify](https://evil.example) **`c`</strong>",
    );
    expect(html).toContain("<strong>Eve [x](https://inviter.example)</strong>");
  });

  it("keeps template links whose URL and text come from variables", async () => {
    const { html } = await renderEmailPreview(
      {
        subject: "Review Completed",
        body: "Review is done for [PR #{{prNumber}}: {{prTitle}}]({{prUrl}}). [Guide]({{appUrl}}/docs/x)",
      },
      {
        prNumber: "7",
        prTitle: "fix [a] (b) **c**",
        prUrl: "https://github.com/o/r/pull/7",
        appUrl: "https://app.example",
      },
    );

    expect(html).toContain(
      'href="https://github.com/o/r/pull/7" style="color: #0366d6; text-decoration: underline;">PR #7: fix [a] (b) **c**</a>',
    );
    expect(html).toContain('href="https://app.example/docs/x"');
  });
});
