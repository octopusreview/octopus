import Link from "@/components/link";
import { DocsJsonLd } from "../docs-json-ld";
import {
  IconRocket,
  IconBrandGithub,
  IconBrandBitbucket,
  IconBrandGitlab,
  IconGitPullRequest,
  IconAlertTriangle,
  IconAlertCircle,
  IconInfoCircle,
  IconBulb,
  IconCircleDot,
  IconTerminal2,
  IconSettings,
  IconArrowRight,
  IconPlugConnected,
  IconServer,
  IconWand,
  IconBrain,
  IconCloud,
} from "@tabler/icons-react";

export const metadata = {
  title: "Getting Started",
  description:
    "Connect your repository and get AI code reviews on pull requests. Step-by-step setup guide for GitHub, GitLab, Bitbucket, and Forgejo, with examples.",
  alternates: {
    canonical: "https://mergwell.ai/docs/getting-started",
  },
};

export default function GettingStartedPage() {
  return (
    <article className="max-w-3xl">
      <DocsJsonLd title={metadata.title} description={metadata.description} path="/docs/getting-started" crumb={metadata.title} />
      <div className="mb-8">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#555]">
          <IconRocket className="size-4" />
          Getting Started
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Get Started with Mergwell
        </h1>
        <p className="mt-3 text-lg text-[#888]">
          AI-powered code reviews that understand your codebase. Connect your
          repo and get your first review in minutes.
        </p>
      </div>

      {/* What is Mergwell */}
      <Section title="What is Mergwell?">
        <Paragraph>
          Mergwell is an AI-powered code review tool that indexes your entire
          codebase, learns your patterns and architecture, and reviews every pull
          request with deep context awareness. It catches real bugs, security
          issues, and code quality problems before they reach production.
        </Paragraph>
        <div className="mb-6 grid gap-3 sm:grid-cols-3">
          <FeatureCard
            icon={<IconBrain className="size-4" />}
            title="Codebase-Aware"
            description="Indexes your code and understands your architecture, not just the diff."
          />
          <FeatureCard
            icon={<IconGitPullRequest className="size-4" />}
            title="Automatic Reviews"
            description="Every PR gets reviewed instantly with severity-rated inline comments."
          />
          <FeatureCard
            icon={<IconPlugConnected className="size-4" />}
            title="Works With Your Tools"
            description="GitHub, GitLab, Bitbucket, Forgejo, Slack, Linear, Jira. Fits into your existing workflow."
          />
        </div>
      </Section>

      {/* Choose your path */}
      <Section title="Choose Your Path">
        <Paragraph>
          Mergwell comes two ways. Most teams use{" "}
          <strong className="text-white">Cloud</strong> — fully hosted and set
          up in minutes. If you&apos;d rather run everything on your own
          infrastructure, the source-available{" "}
          <strong className="text-white">Self-Host</strong> path is free.
        </Paragraph>
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <PathCard
            recommended
            icon={<IconCloud className="size-5" />}
            eyebrow="Cloud · Free to start"
            title="Hosted for you"
            description="Sign in, connect your code host, and set up pull request reviews. Mergwell runs the review service for you."
            links={[
              { href: "/login", label: "Connect your repository" },
              { href: "/docs/pricing", label: "View pricing" },
            ]}
          />
          <PathCard
            icon={<IconServer className="size-5" />}
            eyebrow="Self-Host · Free"
            title="Run it yourself"
            description="Deploy Mergwell with Docker on your own infrastructure. Free and source-available — you keep full control of your data."
            links={[{ href: "/docs/self-hosting", label: "Self-hosting guide" }]}
          />
        </div>
      </Section>

      {/* Step 1: Connect */}
      <Section title="1. Connect Your Repository">
        <Paragraph>
          Start by connecting your GitHub, GitLab, Bitbucket, or Forgejo account from the
          dashboard. Use the GitHub App, GitLab or Bitbucket OAuth, or a Forgejo
          personal access token. For Forgejo, add the signed webhook shown in
          Settings to each repository. See the{" "}
          <Link href="/docs/integrations#forgejo" className="text-white underline">
            Forgejo setup guide
          </Link>.
        </Paragraph>
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <ProviderCard
            icon={<IconBrandGithub className="size-5" />}
            name="GitHub"
            description="Install the GitHub App and select repositories."
          />
          <ProviderCard
            icon={<IconBrandGitlab className="size-5" />}
            name="GitLab"
            description="Connect via OAuth on gitlab.com or a self-managed instance."
          />
          <ProviderCard
            icon={<IconBrandBitbucket className="size-5" />}
            name="Bitbucket"
            description="Connect via OAuth and Mergwell automatically manages webhooks."
          />
          <ProviderCard
            icon={<IconServer className="size-5" />}
            name="Forgejo"
            description="Choose Cloud with public HTTPS, Cloud with a local connector for private LAN/VPN access, or self-hosted Mergwell with direct access."
          />
        </div>
        <Paragraph>
          In the dashboard&apos;s first-review guide, choose a repository and confirm
          its readiness. Check repository sync and webhook setup in Settings →
          Integrations; authorization alone does not confirm event delivery. See the{" "}
          <Link href="/docs/integrations#setup-checks" className="text-white underline">
            setup checks and recovery instructions
          </Link>.
        </Paragraph>
      </Section>

      {/* Step 2: First review */}
      <Section title="2. Your First Review">
        <Paragraph>
          Confirm Auto Review is enabled for the selected repository, then open a
          non-draft pull request or update an existing one. Connecting alone does
          not trigger reviews of already-open PRs. Follow progress in Review Logs.
        </Paragraph>
        <Paragraph>
          Indexing and analysis run automatically when a review starts; manual
          preparation is optional. Permitted users can change Auto Review during
          preparation, and indexing preserves that saved setting. Preparation
          progress and errors appear in the repository panel and dashboard guide.
        </Paragraph>
        <Paragraph>
          The first-review milestone completes after successful final publication,
          not merely after preparation or saving a report. It remains complete if
          a later rerun fails. Older reviews without a publication receipt do not
          complete this milestone. Completion confirms the review workflow finished;
          consult the report for coverage, and check optional notifications separately.
        </Paragraph>
        <div className="mb-4 rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
          <h4 className="mb-3 text-sm font-medium text-white">
            What happens behind the scenes
          </h4>
          <ol className="space-y-2 text-sm text-[#888]">
            <li className="flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[10px] font-bold text-white">
                1
              </span>
              <span>
                Your code host sends a pull request webhook
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[10px] font-bold text-white">
                2
              </span>
              <span>
                Mergwell fetches the diff and searches your indexed codebase for
                relevant context
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[10px] font-bold text-white">
                3
              </span>
              <span>
                AI reviews the changes with full codebase context and your
                organization&apos;s knowledge base
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-[10px] font-bold text-white">
                4
              </span>
              <span>
                Findings are posted as inline comments on the PR with severity
                levels
              </span>
            </li>
          </ol>
        </div>
      </Section>

      {/* Step 3: Severity levels */}
      <Section title="3. Understanding Findings">
        <Paragraph>
          Every finding includes a severity level so you can prioritize what
          matters most. Critical issues block the PR with a
          REQUEST_CHANGES review, while suggestions are informational.
        </Paragraph>
        <div className="mb-4 space-y-2">
          <SeverityRow
            icon={<IconCircleDot className="size-4" />}
            color="text-red-400"
            label="Critical"
            description="Security vulnerabilities, data loss risks, broken functionality. Blocks merge."
          />
          <SeverityRow
            icon={<IconAlertTriangle className="size-4" />}
            color="text-orange-400"
            label="Major"
            description="Bugs, logic errors, performance issues, and missing error handling."
          />
          <SeverityRow
            icon={<IconAlertCircle className="size-4" />}
            color="text-yellow-400"
            label="Minor"
            description="Code quality, maintainability, and best practice concerns."
          />
          <SeverityRow
            icon={<IconInfoCircle className="size-4" />}
            color="text-blue-400"
            label="Suggestion"
            description="Optional improvements, alternative approaches, and ideas."
          />
          <SeverityRow
            icon={<IconBulb className="size-4" />}
            color="text-purple-400"
            label="Tip"
            description="Informational notes about the code, documentation, or conventions."
          />
        </div>
      </Section>

      {/* Step 4: CLI */}
      <Section title="4. Use the CLI as an AI-Powered Dev Tool">
        <Paragraph>
          Coding agents can use the Mergwell CLI through their terminal tools.
          Follow the <Link href="/docs/cli/ai-agents" className="text-cyan-400 underline underline-offset-4">AI coding agents guide</Link> for
          Claude Code, Codex, OpenCode, Hermes Agent, OpenClaw, and Cursor.
          Install and authenticate the CLI in the environment where your agent
          executes commands, then check the connection before requesting a review.
        </Paragraph>
        <div className="mb-4 space-y-2">
          <CommandRow
            command="mergwell chat"
            description="Start an interactive chat session about your codebase. Ask questions, explore architecture."
          />
          <CommandRow
            command="mergwell review --pr 42"
            description="Trigger an AI review on any pull request by number or URL."
          />
          <CommandRow
            command="mergwell repo index"
            description="Index your repository for code search and review context."
          />
          <CommandRow
            command="mergwell knowledge add docs/api.md"
            description="Add custom documents to your org's knowledge base for richer reviews."
          />
        </div>
        <Paragraph>
          You can also run a <strong className="text-white">local agent</strong> on
          your machine to supercharge Mergwell Chat with real-time code search.
          The agent searches your actual source code when someone asks a question
          in chat — giving much more precise answers than embeddings alone.
        </Paragraph>
        <div className="mb-4 space-y-2">
          <CommandRow
            command="mergwell agent watch"
            description="Add the current repo to the agent's watch list. Detects the repo from the git remote URL."
          />
          <CommandRow
            command="mergwell agent serve"
            description="Start the local agent. Listens for search requests from Mergwell Chat and responds with real-time code results."
          />
        </div>
        <Paragraph>
          Install with{" "}
          <Code>curl -fsSL https://mergwell.ai/install.sh | bash</Code> and run{" "}
          <Code>mergwell login</Code> to get started. See the full{" "}
          <DocLink href="/docs/cli">CLI reference</DocLink> for all commands.
        </Paragraph>
      </Section>

      {/* Step 5: Customize */}
      <Section title="5. Customize Your Setup">
        <Paragraph>
          Fine-tune how Mergwell works for your team from the organization
          settings page.
        </Paragraph>
        <div className="mb-4 space-y-2">
          <SettingRow
            title="AI Provider"
            description="Choose between Claude, OpenAI, Google Gemini, and Qwen, or bring your own API keys."
          />
          <SettingRow
            title="Knowledge Base"
            description="Upload architecture docs, coding guidelines, and API references so reviews understand your conventions."
          />
          <SettingRow
            title=".mergwellignore"
            description="Exclude generated files, test fixtures, and vendor code from reviews and indexing."
          />
          <SettingRow
            title="Spend Limits"
            description="Set monthly token budgets and monitor usage per repository."
          />
          <SettingRow
            title="Notifications"
            description="Configure Slack notifications for review completions, indexing, and more."
          />
        </div>
      </Section>

      {/* Next steps */}
      <Section title="Next Steps">
        <div className="grid gap-3 sm:grid-cols-2">
          <NextStepCard
            href="/docs/integrations"
            icon={<IconPlugConnected className="size-4" />}
            title="Integrations"
            description="Connect GitHub, GitLab, Bitbucket, Forgejo, Slack, Linear, and Jira"
          />
          <NextStepCard
            href="/docs/cli"
            icon={<IconTerminal2 className="size-4" />}
            title="CLI Reference"
            description="All commands and configuration options"
          />
          <NextStepCard
            href="/docs/self-hosting"
            icon={<IconServer className="size-4" />}
            title="Self-Hosting"
            description="Deploy Mergwell on your own infrastructure"
          />
          <NextStepCard
            href="/docs/skills"
            icon={<IconWand className="size-4" />}
            title="Skills"
            description="AI-powered automation workflows"
          />
        </div>
      </Section>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Sub-components                                                      */
/* ------------------------------------------------------------------ */

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="mb-10">
      <h2 className="mb-4 text-xl font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

function Paragraph({ children }: { children: React.ReactNode }) {
  return (
    <p className="mb-3 text-sm leading-relaxed text-[#888]">{children}</p>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-white/[0.06] px-1.5 py-0.5 text-xs text-white">
      {children}
    </code>
  );
}

function DocLink({
  href,
  children,
}: {
  href: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="text-white underline decoration-white/30 underline-offset-2 transition-colors hover:decoration-white"
    >
      {children}
    </Link>
  );
}

function FeatureCard({
  icon,
  title,
  description,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
      <div className="mb-2 flex size-8 items-center justify-center rounded-lg bg-white/[0.04] text-[#888]">
        {icon}
      </div>
      <h4 className="text-sm font-medium text-white">{title}</h4>
      <p className="mt-1 text-xs leading-relaxed text-[#666]">{description}</p>
    </div>
  );
}

function ProviderCard({
  icon,
  name,
  description,
}: {
  icon: React.ReactNode;
  name: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
      <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-white/[0.06] text-[#888]">
        {icon}
      </div>
      <div>
        <h4 className="text-sm font-medium text-white">{name}</h4>
        <p className="mt-0.5 text-xs leading-relaxed text-[#666]">
          {description}
        </p>
      </div>
    </div>
  );
}

function PathCard({
  icon,
  eyebrow,
  title,
  description,
  links,
  recommended = false,
}: {
  icon: React.ReactNode;
  eyebrow: string;
  title: string;
  description: string;
  links: { href: string; label: string }[];
  recommended?: boolean;
}) {
  return (
    <div
      className={`flex flex-col rounded-lg border p-5 ${
        recommended
          ? "border-primary/40 bg-primary/[0.04]"
          : "border-white/[0.06] bg-white/[0.02]"
      }`}
    >
      <div className="mb-3 flex items-center justify-between">
        <div
          className={`flex size-9 items-center justify-center rounded-lg ${
            recommended
              ? "bg-primary/10 text-primary"
              : "bg-white/[0.06] text-[#888]"
          }`}
        >
          {icon}
        </div>
        {recommended && (
          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
            Recommended
          </span>
        )}
      </div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#555]">
        {eyebrow}
      </div>
      <h3 className="text-base font-semibold text-white">{title}</h3>
      <p className="mb-4 mt-1 text-xs leading-relaxed text-[#888]">
        {description}
      </p>
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-1">
        {links.map((link, i) => (
          <Link
            key={link.href}
            href={link.href}
            className={
              i === 0
                ? `inline-flex items-center gap-1 text-sm font-medium transition-colors ${
                    recommended
                      ? "text-primary hover:text-primary/80"
                      : "text-white hover:text-white/80"
                  }`
                : "text-xs text-[#888] underline decoration-white/20 underline-offset-2 transition-colors hover:text-white"
            }
          >
            {link.label}
            {i === 0 && <IconArrowRight className="size-3.5" />}
          </Link>
        ))}
      </div>
    </div>
  );
}

function SeverityRow({
  icon,
  color,
  label,
  description,
}: {
  icon: React.ReactNode;
  color: string;
  label: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] px-4 py-3">
      <div className={`mt-0.5 shrink-0 ${color}`}>{icon}</div>
      <div>
        <span className={`text-sm font-medium ${color}`}>{label}</span>
        <p className="mt-0.5 text-xs text-[#666]">{description}</p>
      </div>
    </div>
  );
}

function CommandRow({
  command,
  description,
}: {
  command: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] px-4 py-3">
      <code className="text-sm font-medium text-white">{command}</code>
      <p className="mt-1 text-xs text-[#666]">{description}</p>
    </div>
  );
}

function SettingRow({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="flex items-start gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] px-4 py-3">
      <IconSettings className="mt-0.5 size-4 shrink-0 text-[#555]" />
      <div>
        <span className="text-sm font-medium text-white">{title}</span>
        <p className="mt-0.5 text-xs text-[#666]">{description}</p>
      </div>
    </div>
  );
}

function NextStepCard({
  href,
  icon,
  title,
  description,
}: {
  href: string;
  icon: React.ReactNode;
  title: string;
  description: string;
}) {
  return (
    <Link
      href={href}
      className="group flex items-start gap-3 rounded-lg border border-white/[0.06] bg-white/[0.02] p-4 transition-colors hover:border-white/[0.12] hover:bg-white/[0.04]"
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white/[0.04] text-[#888] transition-colors group-hover:text-white">
        {icon}
      </div>
      <div className="flex-1">
        <h4 className="text-sm font-medium text-white">{title}</h4>
        <p className="mt-0.5 text-xs text-[#666]">{description}</p>
      </div>
      <IconArrowRight className="mt-1 size-4 shrink-0 text-[#333] transition-colors group-hover:text-white" />
    </Link>
  );
}
