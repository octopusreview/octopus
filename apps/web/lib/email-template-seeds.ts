import "server-only";
import { prisma } from "@octopus/db";

interface TemplateSeed {
  slug: string;
  name: string;
  category: "transactional" | "notification" | "marketing";
  fromType: "personal" | "system";
  subject: string;
  body: string;
  buttonText?: string;
  buttonUrl?: string;
  signatureName?: string;
  signatureTitle?: string;
  variables: string[];
}

// Resolved at seed time from env
function getFromConfig(type: "personal" | "system") {
  if (type === "personal") {
    return {
      fromName: process.env.EMAIL_PERSONAL_FROM_NAME || "Mergwell",
      fromEmail: process.env.EMAIL_PERSONAL_FROM_EMAIL || process.env.EMAIL_SYSTEM_FROM_EMAIL || "hello@example.com",
    };
  }
  return {
    fromName: process.env.EMAIL_SYSTEM_FROM_NAME || "Mergwell",
    fromEmail: process.env.EMAIL_SYSTEM_FROM_EMAIL || "notifications@example.com",
  };
}

const templates: TemplateSeed[] = [
  {
    slug: "welcome",
    name: "Welcome Email",
    category: "transactional",
    fromType: "personal",
    subject: "Welcome to Mergwell! Let's review your first PR",
    body: `Hey {{firstName}},

Welcome to Mergwell, AI-powered code reviews that actually catch real issues.

One thing to know: Mergwell gets smarter the more it knows your codebase. Your first review is a starting point.

A few tips to get the most out of it:

- Connect a GitHub, GitLab, Bitbucket or self-hosted Forgejo repository and enable automatic reviews
- Add knowledge docs (style guides, architecture decisions) to make reviews more relevant
- Open your first pull request and check Review Logs in Mergwell for its progress

Using Forgejo? Choose the setup that matches where Mergwell runs:

- **Mergwell Cloud + public HTTPS:** connect directly with a personal access token.
- **Mergwell Cloud + private LAN/VPN:** run the local connector on your network.
- **Self-hosted Mergwell + private LAN/VPN:** connect directly from your Mergwell deployment.

[Follow your Forgejo setup guide]({{appUrl}}/docs/integrations#forgejo), including signed repository webhooks. With either Cloud option, Mergwell Cloud and your configured AI services process code for reviews.

Reply anytime, this goes straight to my inbox :)`,
    buttonText: "Connect your first repo",
    buttonUrl: "{{appUrl}}/dashboard",
    variables: ["firstName", "appUrl"],
  },
  {
    slug: "magic-link",
    name: "Magic Link (Sign In)",
    category: "transactional",
    fromType: "system",
    subject: "Sign in to Mergwell",
    body: `Hey,

Click the button below to sign in to Mergwell. This link expires in 10 minutes.

If you didn't request this, you can safely ignore this email.`,
    buttonText: "Sign in to Mergwell",
    buttonUrl: "{{magicLinkUrl}}",
    variables: ["magicLinkUrl"],
  },
  {
    slug: "invitation",
    name: "Organization Invitation",
    category: "transactional",
    fromType: "personal",
    subject: "You've been invited to join {{organizationName}} on Mergwell",
    body: `Hey,

**{{inviterName}}** has invited you to join **{{organizationName}}** as a **{{role}}**.

This invitation expires in 7 days. If you don't want to join, you can ignore this email.`,
    buttonText: "Accept Invitation",
    buttonUrl: "{{acceptUrl}}",
    variables: ["inviterName", "organizationName", "role", "acceptUrl", "declineUrl"],
  },
  {
    slug: "repo-indexed",
    name: "Repository Indexed",
    category: "notification",
    fromType: "system",
    subject: "Repository Indexed: {{repoFullName}}",
    body: `**{{repoFullName}}** has been successfully indexed.

{{details}}`,
    variables: ["repoFullName", "details"],
  },
  {
    slug: "repo-index-failed",
    name: "Repository Indexing Failed",
    category: "notification",
    fromType: "system",
    subject: "Repository Indexing Failed: {{repoFullName}}",
    body: `**{{repoFullName}}** indexing failed.

Error: {{error}}`,
    variables: ["repoFullName", "error"],
  },
  {
    slug: "repo-analyzed",
    name: "Repository Analyzed",
    category: "notification",
    fromType: "system",
    subject: "Repository Analyzed: {{repoFullName}}",
    body: `**{{repoFullName}}** analysis is complete.`,
    variables: ["repoFullName"],
  },
  {
    slug: "review-requested",
    name: "Review Requested",
    category: "notification",
    fromType: "system",
    subject: "Review Requested: PR #{{prNumber}} {{prTitle}}",
    body: `A new review has been requested for [PR #{{prNumber}}: {{prTitle}}]({{prUrl}}).

Author: **{{prAuthor}}**`,
    variables: ["prNumber", "prTitle", "prUrl", "prAuthor"],
  },
  {
    slug: "review-completed",
    name: "Review Completed",
    category: "notification",
    fromType: "system",
    subject: "Review Completed: PR #{{prNumber}} {{prTitle}}",
    body: `Review is done for [PR #{{prNumber}}: {{prTitle}}]({{prUrl}}).

{{findingsCount}} finding(s), {{filesChanged}} file(s) reviewed.`,
    buttonText: "View Review",
    buttonUrl: "{{prUrl}}",
    variables: ["prNumber", "prTitle", "prUrl", "findingsCount", "filesChanged"],
  },
  {
    slug: "review-failed",
    name: "Review Failed",
    category: "notification",
    fromType: "system",
    subject: "Review Failed: PR #{{prNumber}} {{prTitle}}",
    body: `Review failed for PR #{{prNumber}}: **{{prTitle}}**.

Error: {{error}}`,
    variables: ["prNumber", "prTitle", "error"],
  },
  {
    slug: "knowledge-ready",
    name: "Knowledge Document Ready",
    category: "notification",
    fromType: "system",
    subject: "Knowledge Document {{actionLabel}}: {{documentTitle}}",
    body: `"**{{documentTitle}}**" is now available.

{{totalChunks}} chunks, {{totalVectors}} vectors.`,
    variables: ["documentTitle", "actionLabel", "totalChunks", "totalVectors"],
  },
  {
    slug: "new-login",
    name: "New Login Detected",
    category: "transactional",
    fromType: "system",
    subject: "New sign-in to your Mergwell account",
    body: `Hey {{firstName}},

We noticed a new sign-in to your Mergwell account.

- **IP Address:** {{ipAddress}}
- **Location:** {{location}}
- **Browser:** {{browser}}
- **Time:** {{loginTime}}

If this was you, you can ignore this email. If you don't recognize this activity, please change your password immediately and contact us.`,
    buttonText: "Review account activity",
    buttonUrl: "{{appUrl}}/settings",
    variables: ["firstName", "appUrl", "ipAddress", "location", "browser", "loginTime"],
  },
  {
    slug: "credit-low",
    name: "Credit Balance Low",
    category: "transactional",
    fromType: "system",
    subject: "Credit Balance Low: {{balance}} remaining",
    body: `Your organization's credit balance has dropped to **{{balance}}**.

{{paceLine}}

When credits run out, PR reviews and other AI-powered features will stop working.`,
    buttonText: "Add Credits",
    buttonUrl: "{{appUrl}}/settings/billing",
    variables: ["balance", "paceLine", "appUrl"],
  },
  {
    slug: "auto-reload-failed",
    name: "Auto-Reload Payment Failed",
    category: "transactional",
    fromType: "system",
    subject: "Action needed: auto-reload payment failed",
    body: `We tried to automatically top up your organization's credits by **{{reloadAmount}}**, but the payment did not go through.{{reasonLine}}

Your balance is currently **{{balance}}**. Once it runs out, PR reviews and other AI-powered features will stop working.

Please update your card to keep automatic top-ups running.`,
    buttonText: "Update payment method",
    buttonUrl: "{{appUrl}}/settings/billing",
    variables: ["reloadAmount", "reasonLine", "balance", "appUrl"],
  },

  // ── Marketing templates (for Send Email) ──────────────────────────────

  {
    slug: "win-back-inactive",
    name: "Win Back Inactive Users",
    category: "marketing",
    fromType: "personal",
    subject: "We miss you, {{firstName}}!",
    body: `Hey {{firstName}},

We noticed you haven't been around for a while. A lot has changed since your last visit.

Here's what's new:

- Smarter reviews that learn from your team's feedback
- Knowledge docs to make reviews more relevant to your codebase
- Faster indexing and better context understanding

Your repos are still connected and ready to go. Just open a PR and Mergwell will jump back in.

Would love to hear what made you drift away. Just reply to this email.`,
    buttonText: "Open dashboard",
    buttonUrl: "{{appUrl}}/dashboard",
    variables: ["firstName", "appUrl"],
  },
  {
    slug: "get-started-new-user",
    name: "Getting Started (New Users)",
    category: "marketing",
    fromType: "personal",
    subject: "Quick tips to get the most out of Mergwell, {{firstName}}",
    body: `Hey {{firstName}},

You signed up recently and we want to make sure you're set up for success.

Here's what most teams do in their first week:

- **Connect a GitHub, GitLab, Bitbucket or Forgejo repo** and enable auto-review
- **Add a knowledge doc** (your style guide, architecture decisions, or coding standards) so Mergwell reviews like a team member who actually read the docs
- **Check Review Logs** to follow your first review and read its findings

For Forgejo, pick your connection:

- **Mergwell Cloud + public HTTPS:** connect directly.
- **Mergwell Cloud + private LAN/VPN:** run the local connector.
- **Self-hosted Mergwell + private LAN/VPN:** connect directly from your network.

[See the token and webhook steps for your setup]({{appUrl}}/docs/integrations#forgejo). With either Cloud option, Mergwell Cloud and your configured AI services process code for reviews. Reply if you need help.`,
    buttonText: "Connect your first repo",
    buttonUrl: "{{appUrl}}/repositories",
    variables: ["firstName", "appUrl"],
  },
  {
    slug: "connect-repo-reminder",
    name: "Connect a Repository Reminder",
    category: "marketing",
    fromType: "personal",
    subject: "{{firstName}}, you're one step away from automated code reviews",
    body: `Hey {{firstName}},

You've got a Mergwell account but haven't connected a repository yet. Without a repo, Mergwell can't do its thing.

To get started:

- Open Settings → Integrations in Mergwell
- Connect GitHub, GitLab, Bitbucket or your self-hosted Forgejo instance
- Enable automatic reviews for the repositories you want reviewed

Using Forgejo? Choose **Mergwell Cloud + public HTTPS** for a direct connection, **Mergwell Cloud + private LAN/VPN** for the local connector, or **self-hosted Mergwell + private LAN/VPN** for a direct connection from your own deployment. [Follow the matching token and webhook steps]({{appUrl}}/docs/integrations#forgejo). With either Cloud option, Mergwell Cloud and your configured AI services process code for reviews.

If you're running into issues or have questions, just reply to this email.`,
    buttonText: "Add a repository",
    buttonUrl: "{{appUrl}}/repositories",
    variables: ["firstName", "appUrl"],
  },
  {
    slug: "first-review-nudge",
    name: "Get Your First Review",
    category: "marketing",
    fromType: "personal",
    subject: "{{firstName}}, your repo is ready for its first review",
    body: `Hey {{firstName}},

Your repository is connected but Mergwell hasn't reviewed any PRs yet.

To get your first review:

- Make sure auto-review is enabled in your repository settings
- Open a pull request (or push to an existing one)
- Mergwell will automatically review it and post findings as comments

Pro tip: add a knowledge doc with your coding standards so reviews are tailored to your team's preferences.

Let us know how your first review goes!`,
    buttonText: "Check repository settings",
    buttonUrl: "{{appUrl}}/repositories",
    variables: ["firstName", "appUrl"],
  },
  {
    slug: "incident-resolved",
    name: "Incident Resolved",
    category: "transactional",
    fromType: "system",
    subject: "Resolved: Mergwell review failures in {{orgName}}",
    body: `Hi {{orgName}} team,

Between {{windowStart}} and {{windowEnd}}, {{failedCount}} pull request review(s) in your organization failed because of a problem on our side — not anything in your code or configuration. {{incidentSummary}}

The issue is fixed and reviews are running normally again. You can re-run any affected review by re-triggering it on the pull request or from the repository page.{{creditNote}}

Sorry for the disruption, and thank you for your patience.`,
    variables: [
      "orgName",
      "windowStart",
      "windowEnd",
      "failedCount",
      "incidentSummary",
      "creditNote",
    ],
  },
];

/**
 * Seed email templates — only creates missing ones, never overwrites edits.
 */
export async function seedEmailTemplates(): Promise<{
  created: number;
  skipped: number;
}> {
  let created = 0;
  let skipped = 0;

  for (const t of templates) {
    const existing = await prisma.emailTemplate.findUnique({
      where: { slug: t.slug },
    });

    if (existing) {
      skipped++;
      continue;
    }

    const fromConfig = getFromConfig(t.fromType);

    await prisma.emailTemplate.create({
      data: {
        slug: t.slug,
        name: t.name,
        category: t.category,
        fromName: fromConfig.fromName,
        fromEmail: fromConfig.fromEmail,
        subject: t.subject,
        body: t.body,
        buttonText: t.buttonText ?? null,
        buttonUrl: t.buttonUrl ?? null,
        signatureName: t.signatureName ?? null,
        signatureTitle: t.signatureTitle ?? null,
        variables: t.variables,
        system: true,
      },
    });
    created++;
  }

  return { created, skipped };
}
