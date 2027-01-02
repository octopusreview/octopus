import { IconServer } from "@tabler/icons-react";
import Link from "@/components/link";
import { CodeBlock } from "./code-block";
import { EnvGenerator } from "./env-generator";
import { Tabs } from "./tabs";
import { DocsJsonLd } from "../docs-json-ld";

export const metadata = {
  title: "Self-Hosting",
  description:
    "Deploy Mergwell on your own infrastructure with Docker. Setup instructions, environment variables, AI services, and private Forgejo network requirements.",
  alternates: {
    canonical: "https://mergwell.ai/docs/self-hosting",
  },
};

export default function SelfHostingPage() {
  const composeFile = `# Self-host deployment compose — pulls the prebuilt public image instead of
# building from source (see docker-compose.yml for the build-from-source dev
# variant). The image bakes NEXT_PUBLIC_OCTOPUS_SELF_HOSTED=true, so
# email/password sign-in is enabled out of the box.
#
#   docker compose -f docker-compose.selfhost.yml pull
#   docker compose -f docker-compose.selfhost.yml up -d
#
# Pin a release by exporting MERGWELL_VERSION (e.g. MERGWELL_VERSION=1.0.27);
# defaults to :latest. Migrations are NOT in the runtime image — run them from
# a checkout of the matching tag (see docs/self-hosting).
#
# The earlier names OCTOPUS_VERSION and OCTOPUS_PORT are still read.
#
# Change the published port by exporting MERGWELL_PORT (defaults to 43300):
#   MERGWELL_PORT=8080 docker compose -f docker-compose.selfhost.yml up -d
services:
  web:
    image: ghcr.io/octopusreview/octopus-selfhost:\${MERGWELL_VERSION:-\${OCTOPUS_VERSION:-latest}}
    ports:
      - "\${MERGWELL_PORT:-\${OCTOPUS_PORT:-43300}}:3000"
    # env_file delivers the operator's secrets into the container (the
    # environment: block only overrides the compose-internal service URLs).
    env_file:
      - .env
    environment:
      - DATABASE_URL=postgresql://octopus:octopus@postgres:5432/octopus
      - QDRANT_URL=http://qdrant:6333
      - ENABLE_REVIEW_WORKERS=true
    depends_on:
      postgres:
        condition: service_healthy
      qdrant:
        condition: service_healthy
    restart: unless-stopped

  postgres:
    image: postgres:17-alpine
    ports:
      - "43332:5432"
    environment:
      POSTGRES_USER: octopus
      POSTGRES_PASSWORD: octopus
      POSTGRES_DB: octopus
    volumes:
      - postgres_data:/var/lib/postgresql/data
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U octopus"]
      interval: 5s
      timeout: 5s
      retries: 5
    restart: unless-stopped

  qdrant:
    image: qdrant/qdrant:v1.17.0
    ports:
      - "43333:6333"
      - "43334:6334"
    volumes:
      - qdrant_data:/qdrant/storage
    healthcheck:
      test: ["CMD", "wget", "--no-verbose", "--tries=1", "--spider", "http://localhost:6333/readyz"]
      interval: 5s
      timeout: 5s
      retries: 5
    restart: unless-stopped

volumes:
  postgres_data:
  qdrant_data:`;

  const installTabs = [
    {
      id: "docker",
      label: "Docker (recommended)",
      content: (
        <>
          <Step number={1} title="Clone the repository">
            <CodeBlock>{`git clone https://github.com/octopusreview/octopus.git
cd octopus`}</CodeBlock>
          </Step>

          <Step number={2} title="Create your .env file">
            <Paragraph>
              Use the{" "}
              <a
                href="#environment-variables"
                className="text-white underline underline-offset-2 hover:text-[#ccc]"
              >
                environment generator below
              </a>{" "}
              to create a <Mono>.env</Mono> file with a pre-generated auth
              secret, then save it to the project root. Fill in your API keys
              before continuing.
            </Paragraph>
          </Step>

          <Step number={3} title="Review docker-compose.selfhost.yml">
            <Paragraph>
              The repository&apos;s <Mono>docker-compose.selfhost.yml</Mono>{" "}
              pulls the prebuilt public image{" "}
              <Mono>ghcr.io/octopusreview/octopus-selfhost</Mono> (no local
              build) and runs the <Mono>web</Mono> service, PostgreSQL, and
              Qdrant together, with the database and Qdrant URLs wired for
              Docker&apos;s internal network. Use it as-is:
            </Paragraph>
            <CodeBlock title="docker-compose.selfhost.yml">
              {composeFile}
            </CodeBlock>
          </Step>

          <Step number={4} title="Pull and run">
            <CodeBlock>{`export MERGWELL_VERSION=latest   # or a pinned release, e.g. 1.0.27
docker compose -f docker-compose.selfhost.yml pull
docker compose -f docker-compose.selfhost.yml up -d`}</CodeBlock>
            <Paragraph>
              The public image is built with{" "}
              <Mono>NEXT_PUBLIC_OCTOPUS_SELF_HOSTED=true</Mono> already baked in,
              so email/password sign-in and the first-boot admin work out of the
              box — no build step and no build args needed. (To build from
              source instead, use <Mono>docker-compose.yml</Mono> with{" "}
              <Mono>docker compose build --build-arg NEXT_PUBLIC_OCTOPUS_SELF_HOSTED=true</Mono>
              .)
            </Paragraph>
            <Paragraph>
              Mergwell is then available at{" "}
              <Mono>http://localhost:43300</Mono>. To publish on a different
              port, set <Mono>MERGWELL_PORT</Mono> (defaults to{" "}
              <Mono>43300</Mono>):
            </Paragraph>
            <CodeBlock>{`MERGWELL_PORT=8080 docker compose -f docker-compose.selfhost.yml up -d`}</CodeBlock>
          </Step>

          <Step number={5} title="Run database migrations">
            <Paragraph>
              Migrations run from the repo checkout — the runtime image
              doesn&apos;t ship the Prisma CLI or migration files.
            </Paragraph>
            <CodeBlock>{`cd packages/db
DATABASE_URL=postgresql://octopus:octopus@localhost:43332/octopus bunx prisma migrate deploy`}</CodeBlock>
          </Step>

          <Step number={6} title="Open Mergwell">
            <Paragraph>
              Visit <Mono>http://localhost:43300</Mono> to access your
              self-hosted Mergwell instance. Create your first account and
              connect a GitHub, GitLab, Bitbucket or Forgejo repository to get started.
            </Paragraph>
          </Step>
        </>
      ),
    },
    {
      id: "no-docker",
      label: "Without Docker",
      content: (
        <>
          <Paragraph>
            If you prefer to run Mergwell directly, you&apos;ll need PostgreSQL,
            Qdrant, and Bun installed on your machine. Create your{" "}
            <Mono>.env</Mono> file first using the generator below.
          </Paragraph>
          <CodeBlock>{`git clone https://github.com/octopusreview/octopus.git
cd octopus
bun install
bun run db:generate
bun run db:migrate
bun run build
bun run start`}</CodeBlock>
          <Paragraph>
            The standalone output is at{" "}
            <Mono>apps/web/.next/standalone</Mono>. You can deploy this
            directory directly.
          </Paragraph>
        </>
      ),
    },
  ];

  return (
    <article className="max-w-3xl">
      <DocsJsonLd title={metadata.title} description={metadata.description} path="/docs/self-hosting" crumb={metadata.title} />
      <div className="mb-8">
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.2em] text-[#555]">
          <IconServer className="size-4" />
          Deployment
        </div>
        <h1 className="text-3xl font-bold tracking-tight text-white sm:text-4xl">
          Self-Hosting
        </h1>
        <p className="mt-3 text-lg text-[#888]">
          Deploy Mergwell on your own infrastructure and choose the AI services
          that process your code. External AI services receive code when configured.
        </p>
      </div>

      {/* Prerequisites */}
      <Section title="Prerequisites">
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <RequirementCard title="PostgreSQL 15+" description="Primary database for all application data." />
          <RequirementCard title="Qdrant" description="Vector database for code embeddings and search." />
          <RequirementCard title="Node.js 20+ or Bun" description="Runtime for the Next.js application." />
          <RequirementCard title="OpenAI API key (default embeddings)" description="Used for code embeddings (text-embedding-3-large) — or run fully local via Ollama (see the all-local section)." />
        </div>
        <Paragraph>
          You&apos;ll also need an AI provider key (Anthropic Claude or OpenAI)
          for the review engine.
        </Paragraph>
      </Section>

      {/* Quick start */}
      <Section title="Quick Start">
        <Paragraph>
          The fastest way to run Mergwell is the prebuilt Docker image — it needs
          no build step and brings up the app, PostgreSQL, and Qdrant together.
          Prefer to run against your own services instead? Switch to{" "}
          <em>Without Docker</em>.
        </Paragraph>
        <Tabs tabs={installTabs} label="Installation method" />
      </Section>

      <Section title="All-local with Ollama (optional)">
        <Paragraph>
          To run Mergwell with no cloud API keys — both the review LLM and code
          embeddings served on your own hardware — start the optional Ollama
          overlay alongside the base compose file. It adds an{" "}
          <Mono>ollama</Mono> service and points the app at it.
        </Paragraph>
        <CodeBlock>{`docker compose -f docker-compose.yml -f docker-compose.ollama.yml up -d`}</CodeBlock>
        <Paragraph>
          Then pull at least one chat model and the embedding model — from the
          UI (Settings → Models → Local models) or the shell:
        </Paragraph>
        <CodeBlock>{`docker compose exec ollama ollama pull qwen2.5-coder:7b
docker compose exec ollama ollama pull nomic-embed-text`}</CodeBlock>
        <Paragraph>
          To also use Ollama for embeddings, set{" "}
          <Mono>MERGWELL_EMBED_PROVIDER=ollama</Mono>,{" "}
          <Mono>MERGWELL_EMBED_MODEL=nomic-embed-text</Mono>, and{" "}
          <Mono>MERGWELL_EMBED_DIM=768</Mono> in your <Mono>.env</Mono> before
          first indexing — switching providers afterward requires a re-index
          since different models produce non-comparable vectors. Ollama runs
          CPU-only by default; see the overlay file for enabling NVIDIA GPU
          acceleration.
        </Paragraph>
      </Section>

      {/* Environment variables */}
      <Section id="environment-variables" title="Environment Variables">
        <Paragraph>
          Generate a default <Mono>.env</Mono> file with pre-filled defaults for
          database, Qdrant, and auth. Fresh <Mono>BETTER_AUTH_SECRET</Mono> and{" "}
          <Mono>MERGWELL_DATA_KEY</Mono> values are generated in your browser
          after the page loads. Copy stays disabled until both keys are ready.
          Settings that start with <Mono>MERGWELL_</Mono> were named{" "}
          <Mono>OCTOPUS_</Mono> before the rename. The server reads either, and
          the new name wins when both are set. Versions before 1.4.48 read only
          the <Mono>OCTOPUS_</Mono> names. When you rename a setting, keep its
          value.
          Configure your AI services before starting. GitHub App credentials
          are needed only if you connect GitHub repositories. Forgejo credentials
          are entered in Settings → Integrations after sign-in.
        </Paragraph>

        <EnvGenerator />

        <EnvGroup title="Required — fill these in">
          <EnvVar name="OPENAI_API_KEY" example="sk-..." required description="Used for embeddings" />
          <EnvVar name="ANTHROPIC_API_KEY" example="sk-ant-..." description="Claude for reviews" />
        </EnvGroup>

        <EnvGroup title="GitHub integration only">
          <EnvVar name="GITHUB_APP_ID" example="123456" />
          <EnvVar name="GITHUB_APP_PRIVATE_KEY" example="-----BEGIN RSA..." />
          <EnvVar name="GITHUB_WEBHOOK_SECRET" example="whsec_..." />
          <EnvVar name="GITHUB_APP_CLIENT_ID" example="Iv1.app-client-id" description="GitHub App user authorization" />
          <EnvVar name="GITHUB_APP_CLIENT_SECRET" example="secret" description="GitHub App user authorization" />
          <EnvVar name="GITHUB_CLIENT_ID" example="Iv1.abc123" />
          <EnvVar name="GITHUB_CLIENT_SECRET" example="secret" />
        </EnvGroup>

        <EnvGroup title="Pre-filled defaults">
          <EnvVar name="DATABASE_URL" example="postgresql://octopus:octopus@localhost:43332/octopus" required />
          <EnvVar name="QDRANT_URL" example="http://localhost:43333" required />
          <EnvVar name="BETTER_AUTH_SECRET" example="Auto-generated (64-char hex)" required />
          <EnvVar name="BETTER_AUTH_URL" example="http://localhost:43300" required />
        </EnvGroup>

        <EnvGroup title="Optional">
          <EnvVar name="GOOGLE_API_KEY" example="AIza..." description="Gemini models" />
          <EnvVar name="GROK_API_KEY" example="xai-..." description="xAI Grok models" />
          <EnvVar name="OPENROUTER_API_KEY" example="sk-or-..." description="OpenRouter — many model vendors via one key" />
          <EnvVar name="DASHSCOPE_API_KEY" example="sk-..." description="Alibaba Cloud Model Studio (Qwen) models" />
          <EnvVar name="DASHSCOPE_BASE_URL" example="https://dashscope.aliyuncs.com/compatible-mode/v1" description="Optional: DashScope endpoint override (default is the international endpoint; set the China endpoint here)" />
          <EnvVar name="OLLAMA_SERVER_URL" example="http://localhost:11434" description="Self-hosted Ollama (ollama: model ids); optional OLLAMA_USERNAME / OLLAMA_PASSWORD for a proxied host" />
          <EnvVar name="ACP_BASE_URL" example="https://acpx.example.com" description="ACPX gateway (acp: model ids); set together with ACP_API_KEY" />
          <EnvVar name="OPENCODE_BASE_URL" example="https://opencode.example.com" description="OpenCode gateway (opencode: model ids); set together with OPENCODE_API_KEY" />
          <EnvVar name="QDRANT_API_KEY" example="your-qdrant-api-key" description="If Qdrant auth is enabled" />
          <EnvVar name="FORGEJO_ALLOWED_PRIVATE_ORIGINS" example="" description="Comma-separated exact HTTPS origins for private Forgejo instances. Self-hosted only: use the official self-host image or MERGWELL_SELF_HOSTED=true at runtime. Configure on web and review workers." />
          <EnvVar name="GITLAB_ALLOWED_PRIVATE_ORIGINS" example="" description="Comma-separated exact HTTPS origins for a self-managed GitLab on a private network. Self-hosted only. GitLab is always reached over HTTPS; without an entry only public hosts are accepted." />
          <EnvVar name="NODE_EXTRA_CA_CERTS" example="" description="Path to a mounted PEM CA certificate file if your Forgejo instance uses an internal CA. Keep TLS verification enabled." />
          <EnvVar name="COHERE_API_KEY" example="..." description="For reranking search results" />
          <EnvVar name="STRIPE_SECRET_KEY" example="sk_..." description="For billing" />
        </EnvGroup>
      </Section>

      {/* Database setup */}
      <Section title="Database Setup">
        <Paragraph>
          Run migrations to set up the database schema. Migrations run from the
          repo checkout — the runtime image doesn&apos;t ship the Prisma CLI or
          migration files.
        </Paragraph>
        <CodeBlock>{`cd packages/db
DATABASE_URL=postgresql://octopus:octopus@localhost:43332/octopus bunx prisma migrate deploy`}</CodeBlock>
      </Section>

      {/* GitHub App */}
      <Section title="GitHub App Setup">
        <Paragraph>
          If you use GitHub repositories, create a GitHub App to receive events:
        </Paragraph>
        <ol className="mb-4 list-inside list-decimal space-y-2 text-sm text-[#888]">
          <li>
            Go to <Mono>GitHub Settings &rarr; Developer settings &rarr; GitHub Apps</Mono>
          </li>
          <li>Create a new GitHub App with a webhook URL pointing to <Mono>https://your-domain/api/github/webhook</Mono></li>
          <li>
            Enable permissions: <Mono>Pull requests</Mono> (read/write),{" "}
            <Mono>Contents</Mono> (read), <Mono>Checks</Mono> (read/write)
          </li>
          <li>Subscribe to events: <Mono>Pull request</Mono>, <Mono>Pull request review</Mono></li>
          <li>Generate a private key and add it to your environment</li>
        </ol>
      </Section>

      <Section id="forgejo" title="Self-hosted Mergwell + private Forgejo: direct connection">
        <Paragraph>
          These steps apply when you run Mergwell yourself. For Mergwell Cloud
          with a private LAN/VPN instance, use the{" "}
          <Link href="/docs/integrations#forgejo-cloud-private" className="text-cyan-400 underline">
            local connector setup
          </Link>{" "}
          instead. In your own Mergwell Settings → Integrations, connect your
          HTTPS Forgejo instance with a personal access token. Configure a signed pull request webhook
          for each repository using the URL and secret shown in Mergwell. See{" "}
          <Link href="/docs/integrations#forgejo" className="text-cyan-400 underline">
            the Forgejo setup guide
          </Link>{" "}
          for token permissions and webhook setup.
        </Paragraph>
        <Paragraph>
          To connect a private LAN or VPN-only instance, run self-hosted Mergwell
          within that network. The official self-host image has{" "}
          <Mono>NEXT_PUBLIC_OCTOPUS_SELF_HOSTED=true</Mono> baked in at build time.
          For a custom or other prebuilt image, enable server-side self-hosting
          with <Mono>MERGWELL_SELF_HOSTED=true</Mono> at runtime. Either enables
          self-hosted access; both flags are not required. Then set{" "}
          <Mono>FORGEJO_ALLOWED_PRIVATE_ORIGINS</Mono> to a comma-separated
          list of the exact HTTPS origins you operate, including a port if it is
          not 443. An origin contains the scheme and host, with no path or wildcard.
          The allowlist is ignored on Mergwell Cloud.
        </Paragraph>
        <Paragraph>
          Configure the same allowlist on the web application and review workers.
          Both need routes and DNS access to Forgejo; Forgejo must also be able to
          deliver webhooks to Mergwell. If the webhook target is private, add its
          exact hostname or IP to Forgejo&apos;s <Mono>[webhook] ALLOWED_HOST_LIST</Mono>,
          preserving existing entries. Forgejo&apos;s default <Mono>external</Mono>{" "}
          setting blocks private destinations. Restart those processes after changing the
          environment. Private network access alone does not authorize a host;
          its origin must be listed explicitly.
        </Paragraph>
        <Paragraph>
          For an internal certificate authority, mount its trusted PEM certificate
          file and set <Mono>NODE_EXTRA_CA_CERTS</Mono>{" "}to that file&apos;s path in
          each process. HTTPS verification stays enabled. HTTP, redirects, loopback,
          link-local addresses and cloud metadata endpoints remain blocked, even
          for an allowed origin.
        </Paragraph>
        <Paragraph>
          Self-hosting Forgejo controls where repositories live. Your Mergwell
          deployment and configured AI services determine where code is processed
          for reviews. Use local AI services if processing must stay on your network.
        </Paragraph>
      </Section>

      {/* Production tips */}
      <Section title="Production Tips">
        <div className="space-y-3">
          <TipCard
            title="Use connection pooling"
            description="Use PgBouncer or Supabase pooler for PostgreSQL connections. Multiple app instances and pg-boss worker processes can otherwise exhaust Postgres connection limits."
          />
          <TipCard
            title="Secure Qdrant"
            description="Enable API key authentication on Qdrant and restrict network access. Never expose Qdrant directly to the internet."
          />
          <TipCard
            title="Set a spend limit"
            description="Configure per-organization spend limits in the admin panel to control AI costs."
          />
          <TipCard
            title="Enable HTTPS"
            description="Use a reverse proxy (nginx, Caddy, Traefik) with TLS termination. Required for OAuth callbacks."
          />
        </div>
      </Section>

      {/* Upgrading & rolling back */}
      <Section title="Upgrading & rolling back">
        <Paragraph>
          Check out a specific release tag in production rather than tracking{" "}
          <Mono>master</Mono> — that is what turns a rollback into re-checking-out
          the previous tag for the matching compose file and migrations. The
          runtime image itself is pulled from GHCR.
        </Paragraph>

        <Step number={1} title="Upgrade">
          <Paragraph>
            Check out the new tag (for the compose file + migration files), pull
            the new image, apply migrations, then roll. Mergwell migrations are{" "}
            <strong>additive (expand-only)</strong> and therefore
            backward-compatible — the previous image keeps working against the new
            schema, which is exactly what makes the rollback below safe.
          </Paragraph>
          <CodeBlock>{`git fetch --tags && git checkout vX.Y.Z
export MERGWELL_VERSION=X.Y.Z
docker compose -f docker-compose.selfhost.yml pull
# migrate FIRST (expand-only, safe under the still-running old version) ...
cd packages/db && DATABASE_URL=postgresql://octopus:octopus@localhost:43332/octopus bunx prisma migrate deploy && cd ../..
# ... then roll to the new version
docker compose -f docker-compose.selfhost.yml up -d`}</CodeBlock>
        </Step>

        <Step number={2} title="Verify before sending traffic">
          <Paragraph>
            Confirm the app is healthy before pointing users at the new version:
          </Paragraph>
          <CodeBlock>{`curl -fsS http://localhost:43300/api/health    # expect {"status":"ok"}
curl -fsS http://localhost:43300/api/version   # confirm the new version`}</CodeBlock>
        </Step>

        <Step number={3} title="Roll back (if needed)">
          <Paragraph>
            Point <Mono>MERGWELL_VERSION</Mono> at the <strong>previous</strong>{" "}
            release and roll. <strong>Do not roll back the database.</strong>{" "}
            Because every migration is additive, the older image runs fine against
            the newer schema, so you keep all data and avoid a risky
            down-migration.
          </Paragraph>
          <CodeBlock>{`export MERGWELL_VERSION=X.Y.Z    # the previous release
docker compose -f docker-compose.selfhost.yml pull
docker compose -f docker-compose.selfhost.yml up -d`}</CodeBlock>
        </Step>

        <Paragraph>
          This expand-only discipline is enforced in CI: the{" "}
          <Mono>migrate-check</Mono> workflow fails any change whose migration
          drops or rewrites a table/column (without an explicit override), so the
          &quot;roll back the code, keep the database&quot; path stays safe from
          one release to the next. The same property is what lets a hosted,
          blue-green / rolling deploy run both versions against a single shared
          database during cutover.
        </Paragraph>
      </Section>

      {/* Blue-green with a Cloudflare load balancer */}
      <Section title="Zero-downtime cutover (Cloudflare LB)">
        <Paragraph>
          For zero-downtime deploys, front two legs (e.g. your datacenter and a
          cloud VM) with a Cloudflare Load Balancer. Both legs are{" "}
          <strong>stateless app containers</strong> pulling the same image and
          pointing at <strong>one shared database</strong> (and Qdrant/Redis) —
          Mergwell is safe to run as multiple app instances on one DB, since
          pg-boss coordinates workers and dedupes the scheduled jobs across them.
        </Paragraph>
        <ul className="mb-3 list-inside list-disc space-y-1.5 text-sm text-[#888]">
          <li>
            Create a Cloudflare LB with one <Mono>pool</Mono> per leg and a{" "}
            <Mono>monitor</Mono> that probes <Mono>/api/health</Mono> (it returns{" "}
            <Mono>200</Mono> only when the leg can reach the database, else{" "}
            <Mono>503</Mono>). Cloudflare drops an unhealthy leg from rotation
            automatically.
          </li>
          <li>
            Deploy the new tag to the <strong>idle</strong> leg, let its{" "}
            <Mono>/api/health</Mono> go green, then point the LB&apos;s default
            pool at it. Keep the previous leg running — rollback is an instant
            flip back.
          </li>
          <li>
            The included <Mono>deploy</Mono> workflow automates this
            (deploy &rarr; health-gate &rarr; Cloudflare cutover &rarr; verify);
            set the documented Cloudflare token / LB &amp; pool IDs as repo
            secrets and variables.
          </li>
        </ul>
        <Paragraph>
          Note: this is zero-downtime <em>deploys</em> against one shared DB. True
          survive-a-whole-site-outage HA additionally needs that database
          (and Qdrant) replicated across both legs with failover — a separate,
          larger piece of work.
        </Paragraph>
      </Section>
    </article>
  );
}

/* ------------------------------------------------------------------ */
/* Sub-components                                                      */
/* ------------------------------------------------------------------ */

function Section({
  id,
  title,
  children,
}: {
  id?: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section id={id} className="mb-10 scroll-mt-20">
      <h2 className="mb-4 text-xl font-semibold text-white">{title}</h2>
      {children}
    </section>
  );
}

function Paragraph({ children }: { children: React.ReactNode }) {
  return <p className="mb-3 text-sm leading-relaxed text-[#888]">{children}</p>;
}

function Mono({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-white/[0.06] px-1.5 py-0.5 text-xs text-[#ccc] [overflow-wrap:anywhere]">
      {children}
    </code>
  );
}


function RequirementCard({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
      <h4 className="text-sm font-medium text-white">{title}</h4>
      <p className="mt-1 text-xs text-[#666]">{description}</p>
    </div>
  );
}

function EnvGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-4">
      <h3 className="mb-2 text-sm font-medium text-[#999]">{title}</h3>
      <div className="space-y-1">{children}</div>
    </div>
  );
}

function EnvVar({
  name,
  example,
  required,
  description,
}: {
  name: string;
  example: string;
  required?: boolean;
  description?: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.04] bg-white/[0.01] px-3 py-2">
      <div className="flex items-center gap-2">
        <code className="text-xs text-white sm:text-sm">{name}</code>
        {required && (
          <span className="shrink-0 rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-medium uppercase text-[#888]">
            required
          </span>
        )}
      </div>
      <span className="mt-1 block text-xs text-[#555] [overflow-wrap:anywhere]">
        {description || example}
      </span>
    </div>
  );
}

function Step({
  number,
  title,
  children,
}: {
  number: number;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="mb-5">
      <div className="mb-2 flex items-center gap-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-white/[0.08] text-xs font-semibold text-white">
          {number}
        </span>
        <h3 className="text-sm font-medium text-white">{title}</h3>
      </div>
      <div className="ml-8">{children}</div>
    </div>
  );
}

function TipCard({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-4">
      <h4 className="text-sm font-medium text-white">{title}</h4>
      <p className="mt-1 text-sm text-[#666]">{description}</p>
    </div>
  );
}
