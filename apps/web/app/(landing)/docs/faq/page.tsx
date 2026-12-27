import Link from "@/components/link";
import { IconQuestionMark } from "@tabler/icons-react";
import { FaqAccordion } from "./faq-accordion";
import { DocsJsonLd } from "../docs-json-ld";

export const metadata = {
  title: "FAQ",
  description:
    "Answers to the most common questions about AI code review with Mergwell. Pricing, security, language support, self-hosting, integrations, and more.",
  alternates: {
    canonical: "https://octopus-review.ai/docs/faq",
  },
};

const generalFaqs = [
  {
    q: "What is Mergwell?",
    a: "Mergwell is an AI-powered code review tool. It connects to your GitHub, GitLab, Bitbucket, or Forgejo repositories, indexes your codebase, and automatically reviews pull requests — posting findings as inline comments with severity levels.",
  },
  {
    q: "How does Mergwell review my code?",
    a: "When a pull request is opened, Mergwell fetches the diff, retrieves relevant context from your indexed codebase using vector search, and sends it to an LLM (Anthropic Claude, OpenAI GPT, Google Gemini, xAI Grok, Alibaba Qwen, or any model on OpenRouter) for analysis. The results are posted as PR comments with severity indicators: 🔴 Critical, 🟠 Major, 🟡 Minor, 🔵 Suggestion, 💡 Tip.",
  },
  {
    q: "Which programming languages does Mergwell support?",
    a: "Mergwell is language-agnostic. It reviews any text-based code file — TypeScript, Python, Go, Rust, Java, C#, Ruby, PHP, Swift, Kotlin, and more. Since it uses LLMs for analysis, it understands the semantics and patterns of virtually any language.",
  },
  {
    q: "Does Mergwell replace human code reviewers?",
    a: "No. Mergwell is designed to augment your team's review process, not replace it. It catches bugs, security issues, and style inconsistencies so your human reviewers can focus on architecture, design decisions, and business logic.",
  },
  {
    q: "How is Mergwell different from linters or static analysis tools?",
    a: "Linters check syntax and formatting rules. Static analysis tools look for known code patterns. Mergwell goes further — it understands your codebase context, reads your documentation and coding standards, and provides semantic-level feedback similar to what an experienced developer would give.",
  },
];

const securityFaqs = [
  {
    q: "Is my code safe?",
    a: "Mergwell reads repository content to index and review your code, and your configured AI services process code and review context. This also applies to self-hosted Forgejo repositories connected to Mergwell Cloud. Self-hosted Mergwell lets you choose where the application and AI services run. See the security overview and data-retention documentation for storage details.",
  },
  {
    q: "Can I self-host Mergwell?",
    a: "Yes. Mergwell is source-available under a Modified MIT License and can run with Docker on your own infrastructure. Code is still sent to any external AI services you configure. Use local services for processing that must stay on your network. See the Self-Hosting documentation for setup instructions.",
  },
  {
    q: "Which AI models process my code?",
    a: "Mergwell supports Anthropic Claude, OpenAI (GPT), Google Gemini, and Qwen (Alibaba Cloud Model Studio) as review models. You can configure which your organization uses, or bring your own API key (BYOK) for any of them — including a Google Gemini key — so requests go directly to the provider without any intermediary. (Embeddings use OpenAI, and Cohere is used for search re-ranking.)",
  },
  {
    q: "Does Mergwell train AI models on my code?",
    a: "Mergwell sends code to your configured AI services for indexing and reviews. Check each service's current terms and account settings for its data-use policy. Use local services when your requirements prohibit external processing.",
  },
];

const integrationFaqs = [
  {
    q: "Which Git platforms are supported?",
    a: "Mergwell connects to GitHub, GitLab, Bitbucket, and Forgejo. Use a GitHub App, GitLab or Bitbucket OAuth, or a Forgejo personal access token. Forgejo needs an HTTPS instance and a signed pull request webhook configured for each repository.",
  },
  {
    q: "Does using self-hosted Forgejo keep my code on my server?",
    a: <>Forgejo hosts your repositories. Mergwell reads their contents for indexing and reviews, and your configured AI services process code and review context. Choose a direct public HTTPS connection to Mergwell Cloud, a local connector for Mergwell Cloud with private LAN/VPN access, or direct access from self-hosted Mergwell. The connector keeps Forgejo private, but sends code and review context to Mergwell Cloud. Use self-hosted Mergwell and local AI services if processing must stay on your network. See the <Link href="/docs/integrations#forgejo" className="text-white underline">Forgejo setup guide</Link>.</>,
  },
  {
    q: "Can I connect Mergwell to Slack?",
    a: "Yes. The Slack integration lets you ask questions about your codebase directly in Slack channels. Mergwell uses your indexed code and knowledge base to provide context-aware answers.",
  },
  {
    q: "Does Mergwell integrate with Linear?",
    a: "Yes. You can connect Mergwell to Linear to automatically create issues from review findings. This makes it easy to track and prioritize the issues Mergwell discovers.",
  },
  {
    q: "Does Mergwell integrate with Jira?",
    a: "Yes. Connect your Atlassian site to create Jira issues directly from review findings. Each issue is pre-filled with the finding details, severity, and a link back to the PR/MR.",
  },
  {
    q: "Can I use Mergwell with a monorepo?",
    a: <>Yes. Mergwell indexes the entire repository and understands cross-package dependencies. You can use <Link href="/docs/octopusignore" className="text-white underline decoration-white/30 underline-offset-2 hover:decoration-white">.octopusignore</Link> to exclude directories that shouldn&apos;t be reviewed (build outputs, vendor code, etc.).</>,
  },
  {
    q: "Is there a CLI?",
    a: "Yes. The Mergwell CLI lets you trigger reviews, index repositories, check usage, and chat with your codebase — all from the terminal. Install it with curl -fsSL https://octopus-review.ai/install.sh | bash.",
  },
];

const pricingFaqs = [
  {
    q: "How does pricing work?",
    a: "Mergwell uses a credit-based system. Each review, indexing operation, and chat message consumes credits based on token usage. You can purchase credits or bring your own API keys to use your existing provider billing directly.",
  },
  {
    q: "Is there a free tier?",
    a: "Yes. Every organization gets free credits to get started. This is enough to try Mergwell on a few repositories and see the value before committing to a paid plan.",
  },
  {
    q: "What are BYO (Bring Your Own) keys?",
    a: "BYO keys let you use your own Anthropic, OpenAI, Google, or Cohere API keys. This way, AI usage is billed directly to your provider account, and you only pay Mergwell for the platform — not the AI tokens.",
  },
  {
    q: "Can I set spend limits?",
    a: "Yes. Each organization can configure monthly spend limits. Mergwell checks the limit before every expensive operation and stops processing if you're over budget — no surprise bills.",
  },
];

const technicalFaqs = [
  {
    q: "How does codebase indexing work?",
    a: <>Mergwell fetches repository contents, splits code into chunks, and stores searchable chunks and embeddings in Qdrant. Mergwell stores review and indexing data; retention depends on your deployment and configuration. See the <Link href="/docs/data-retention" className="text-white underline">data-retention documentation</Link>.</>,
  },
  {
    q: "What is the Knowledge Base?",
    a: "The Knowledge Base lets you upload documents (coding standards, architecture docs, style guides) that Mergwell references during reviews. This helps it give feedback that's consistent with your team's specific conventions and requirements.",
  },
  {
    q: "How long does a review take?",
    a: "Most reviews complete in 30–90 seconds depending on the size of the diff and the complexity of the changes. Large PRs with hundreds of files may take a few minutes.",
  },
  {
    q: "Can I customize what Mergwell reviews?",
    a: <>Yes. Create a <code className="rounded bg-white/[0.06] px-1.5 py-0.5 text-xs text-[#ccc]">.octopusignore</code> file at the root of your repository to exclude files and directories — it uses the same syntax as .gitignore. You can also configure severity thresholds and focus areas through your organization settings. See the <Link href="/docs/octopusignore" className="text-white underline decoration-white/30 underline-offset-2 hover:decoration-white">.octopusignore reference</Link> for details.</>,
  },
  {
    q: "Does Mergwell support real-time updates?",
    a: "Yes. The dashboard uses WebSocket connections to provide real-time updates when reviews complete, repositories are indexed, or new findings are discovered. You'll see results as they happen.",
  },
];

const faqJsonLd = {
  "@context": "https://schema.org",
  "@type": "FAQPage",
  mainEntity: [
    ...generalFaqs,
    ...securityFaqs,
    ...integrationFaqs.filter((f) => typeof f.a === "string"),
    ...pricingFaqs,
    ...technicalFaqs.filter((f) => typeof f.a === "string"),
  ].map((f) => ({
    "@type": "Question",
    name: f.q,
    acceptedAnswer: {
      "@type": "Answer",
      text: f.a,
    },
  })),
};

export default function FaqPage() {
  return (
    <article className="max-w-3xl">
      <DocsJsonLd title={metadata.title} description={metadata.description} path="/docs/faq" crumb={metadata.title} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd).replace(/<\/script>/gi, "<\\/script>") }}
      />
      <div className="mb-10">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#555]">
          <IconQuestionMark className="size-4" />
          FAQ
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Frequently Asked Questions
        </h1>
        <p className="mt-3 text-lg text-[#888]">
          Everything you need to know about Mergwell.
        </p>
      </div>

      <FaqAccordion
        sections={[
          { title: "General", items: generalFaqs },
          { title: "Security & Privacy", items: securityFaqs },
          { title: "Integrations", items: integrationFaqs },
          { title: "Pricing & Billing", items: pricingFaqs },
          { title: "Technical", items: technicalFaqs },
        ]}
      />
    </article>
  );
}
