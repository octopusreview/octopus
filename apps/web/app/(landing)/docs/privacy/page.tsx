import { IconShieldLock } from "@tabler/icons-react";
import { DocsJsonLd } from "../docs-json-ld";

export const metadata = {
  title: "Privacy Policy",
  description:
    "Read how Octopus collects, processes, and protects your source code and personal data. GDPR-friendly, with a self-host option to keep code on-prem.",
  alternates: {
    canonical: "https://octopus-review.ai/docs/privacy",
  },
};

export default function PrivacyPage() {
  return (
    <article className="max-w-3xl">
      <DocsJsonLd title={metadata.title} description={metadata.description} path="/docs/privacy" crumb={metadata.title} />
      <div className="mb-8">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#555]">
          <IconShieldLock className="size-4" />
          Legal
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Privacy Policy
        </h1>
        <p className="mt-3 text-sm text-[#555]">Last updated: December 2026</p>
      </div>

      <Section title="1. Introduction">
        <P>
          Octopus (&quot;we&quot;, &quot;our&quot;, &quot;us&quot;), operated by
          SC Technology Limited (registered in England &amp; Wales, company no.
          09579805, 3rd Floor, 86-90 Paul Street, London EC2A 4NE), is a
          source-available, AI-powered code review platform. This Privacy Policy
          explains how we collect, use, and protect your information when you
          use our cloud-hosted service. If you self-host Octopus, your own
          privacy policies apply.
        </P>
        <P>
          Companion documents: <a href="/docs/security-overview" className="text-cyan-400 underline">Security Overview</a>{" "}
          (data flow + encryption + access controls), <a href="/docs/sub-processors" className="text-cyan-400 underline">Sub-processors</a>{" "}
          (third-party vendors), <a href="/docs/dpa" className="text-cyan-400 underline">DPA</a>{" "}
          (Data Processing Addendum), <a href="/docs/data-retention" className="text-cyan-400 underline">Data Retention</a>{" "}
          (what we store, for how long).
        </P>
      </Section>

      <Section title="2. Information We Collect">
        <H3>Account Information</H3>
        <P>
          When you sign up, we collect your name, email address, and profile
          picture through your OAuth provider (GitHub or Google). We do not
          store passwords.
        </P>

        <H3>Repository Data</H3>
        <P>
          When you connect a repository, we access its contents through the
          GitHub, GitLab, Bitbucket, or Forgejo API to create code embeddings and perform
          reviews. We process pull request diffs, file contents, and
          repository metadata.
        </P>
        <P>
          A self-hosted Forgejo repository follows the same review data flow:
          Octopus reads its contents and sends relevant code to the configured
          AI services. This applies to both a direct public HTTPS connection and
          a local connector for private LAN/VPN access. The connector keeps the
          Forgejo personal access token on your machine, but sends repository
          contents and review context to Octopus Cloud. Hosting Forgejo yourself
          does not keep Cloud review processing on your network.
        </P>

        <H3>Usage Data</H3>
        <P>
          With your permission, we collect usage analytics (page views and feature
          usage) through Google Analytics. Separate advertising-measurement
          permission controls the X pixel and linking consented visits to signups
          and purchases in Unified Ads. Our first-party visitor identifiers are
          random and are not derived from email addresses or IP addresses. Use
          Privacy choices to change or withdraw these permissions. Sales and
          refunds are also recorded as business transactions independently of
          optional visitor attribution. We track AI token consumption per
          organization for billing purposes.
        </P>
        <P>When you create an account, we record how you found us: the campaign tags in the link you followed, the website that referred you (its domain only) and a page of our site you visited before signing up. We use this only to understand which channels bring new users. We don&apos;t record it if you&apos;ve declined advertising measurement in your privacy choices when you start signing up. We don&apos;t send this record to advertising platforms.</P>
      </Section>

      <Section title="3. How We Use Your Information">
        <UL>
          <li>To provide AI-powered code reviews on your pull requests</li>
          <li>To create and maintain code embeddings for context-aware reviews</li>
          <li>To authenticate you and manage your organization membership</li>
          <li>To track usage and enforce spend limits</li>
          <li>To improve the product based on aggregated, anonymized usage patterns</li>
        </UL>
      </Section>

      <Section title="4. Code and Data Storage">
        <P>
          Octopus stores review and indexing data, including searchable code
          chunks and embeddings in Qdrant. Retention depends on your deployment
          and configuration. See the{" "}
          <a href="/docs/data-retention" className="text-white underline">
            data-retention documentation
          </a>.
        </P>
        <P>
          Review results, findings, and AI-generated summaries are stored in
          our PostgreSQL database and associated with your organization.
        </P>
      </Section>

      <Section title="5. Third-Party Services">
        <P>We use the following third-party services to operate Octopus:</P>
        <UL>
          <li>
            <strong className="text-white">OpenAI</strong> for generating code
            embeddings (text-embedding-3-large)
          </li>
          <li>
            <strong className="text-white">Anthropic (Claude)</strong> and/or{" "}
            <strong className="text-white">OpenAI</strong> for AI-powered code
            reviews
          </li>
          <li>
            <strong className="text-white">GitHub / GitLab / Bitbucket / Forgejo</strong> for
            repository access and webhook events
          </li>
          <li>
            <strong className="text-white">Stripe</strong> for payment
            processing (if applicable)
          </li>
          <li>
            <strong className="text-white">Google Analytics</strong> for
            consented usage analytics
          </li>
          <li><strong className="text-white">X</strong> for consented advertising measurement</li>
          <li><strong className="text-white">Unified Ads</strong> for sales reporting and consented visit attribution</li>
        </UL>
        <P>
          Code snippets sent to AI providers are subject to their respective
          privacy policies. We recommend reviewing their data handling
          practices.
        </P>
      </Section>

      <Section title="6. Data Retention">
        <P>
          We retain your data for as long as your account is active. When you
          delete your account or remove a repository, associated data
          (embeddings, reviews, analytics) is soft-deleted and permanently
          purged within 30 days.
        </P>
      </Section>

      <Section title="7. Data Security">
        <P>
          We use industry-standard security measures including encrypted
          connections (TLS), secure authentication (OAuth 2.0), and access
          controls. API keys and tokens are encrypted at rest.
        </P>
      </Section>

      <Section title="8. Your Rights">
        <P>You have the right to:</P>
        <UL>
          <li>Access and export your data</li>
          <li>Request deletion of your account and associated data</li>
          <li>Disconnect repositories at any time</li>
          <li>Opt out of analytics tracking</li>
          <li>Opt out of live team-telemetry visibility (from member settings)</li>
        </UL>
        <P>
          For any privacy-related request (access, export, deletion, or
          opt-out), email privacy@octopus-review.ai from the address on your
          account. See our Data Retention policy for details.
        </P>
      </Section>

      <Section title="9. Live Telemetry (Team Monitoring)">
        <P>
          For organizations on a paid plan, owners and admins may enable a live
          team-monitoring dashboard. When enabled, we collect coarse presence
          (whether a member or agent is currently online) and high-level activity
          events (e.g. &quot;a review completed&quot;, &quot;a repository was
          indexed&quot;) — we do not collect the content of what you view, type,
          or review.
        </P>
        <P>
          The lawful basis for this processing is the organization&apos;s
          legitimate interest in operational visibility into its own workspace;
          it is not based on your consent. Activity events are retained for 30
          days (see{" "}
          <a href="/docs/data-retention" className="text-cyan-400 underline">
            Data Retention
          </a>
          ); presence is ephemeral and expires within about 60 seconds of going
          offline.
        </P>
        <P>
          Any member can opt out at any time from their member settings; opting
          out stops presence and activity from being collected for or attributed
          to them.
        </P>
      </Section>

      <Section title="10. Self-Hosting">
        <P>
          Octopus is source-available. If you self-host Octopus on your own
          infrastructure, your code never touches our servers. You are
          responsible for your own data handling and privacy compliance.
        </P>
      </Section>

      <Section title="11. Changes to This Policy">
        <P>
          We may update this policy from time to time. Changes will be posted
          on this page with an updated revision date. Continued use of the
          service after changes constitutes acceptance of the updated policy.
        </P>
      </Section>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mb-8">
      <h2 className="mb-3 text-lg font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

function H3({ children }: { children: React.ReactNode }) {
  return <h3 className="mb-2 mt-4 text-sm font-semibold text-[#ccc]">{children}</h3>;
}

function P({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 text-sm leading-relaxed text-[#888]">{children}</p>;
}

function UL({ children }: { children: React.ReactNode }) {
  return <ul className="mb-3 list-inside list-disc space-y-1.5 text-sm text-[#888]">{children}</ul>;
}
