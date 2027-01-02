import "server-only";

import { prisma, type Prisma } from "@octopus/db";
import { pubby } from "@/lib/pubby";

const STALE_THRESHOLD_MS = 90_000; // 90s
const POLL_INTERVAL_MS = 500;

interface AgentSearchOptions {
  orgId: string;
  userId: string;
  query: string;
  conversationId?: string;
  timeoutMs?: number;
}

interface AgentSearchResult {
  summary: string;
  taskId: string;
  agentName: string | null;
}

const AGENT_SEARCH_TASK_OUTCOME_SELECT = {
  status: true,
  resultSummary: true,
  agent: { select: { name: true } },
} satisfies Prisma.AgentSearchTaskSelect;

/**
 * Stable application-reader contract for agent search results. The raw
 * `result` column is opaque, bounded diagnostic storage; user-facing search
 * and answer flows intentionally consume only status and resultSummary.
 */
export function readAgentSearchTaskOutcome(
  taskId: string,
  organizationId: string,
) {
  return prisma.agentSearchTask.findFirst({
    where: { id: taskId, organizationId },
    select: AGENT_SEARCH_TASK_OUTCOME_SELECT,
  });
}

/**
 * Request a local agent to search a codebase.
 * Finds any online agent for the org and dispatches the query.
 * Returns the result summary if an agent completes in time, null otherwise.
 */
export async function requestAgentSearch(
  options: AgentSearchOptions,
): Promise<AgentSearchResult | null> {
  const { orgId, userId, query, conversationId } = options;

  const staleThreshold = new Date(Date.now() - STALE_THRESHOLD_MS);

  // Only the asker's own agent: it answers from their machine and receives their chat context
  const onlineAgent = await prisma.localAgent.findFirst({
    where: {
      organizationId: orgId,
      apiToken: { createdById: userId, deletedAt: null },
      status: "online",
      lastSeenAt: { gte: staleThreshold },
    },
    select: {
      id: true,
      name: true,
      repoFullNames: true,
      capabilities: true,
    },
  });

  if (!onlineAgent) return null;

  const agentRepos = onlineAgent.repoFullNames as string[];
  if (agentRepos.length === 0) return null;

  // Use the first repo the agent watches as target
  const targetRepo = agentRepos[0];

  // Determine search type and timeout
  const caps = onlineAgent.capabilities as string[];
  const hasClaudeCli = caps.includes("claude-cli");
  const searchType = hasClaudeCli ? "claude" : "semantic";
  const timeoutMs =
    options.timeoutMs ?? (searchType === "claude" ? 30_000 : 10_000);

  // Create the search task
  const task = await prisma.agentSearchTask.create({
    data: {
      query,
      searchType,
      status: "pending",
      repoFullName: targetRepo,
      organizationId: orgId,
      agentId: onlineAgent.id,
      conversationId: conversationId ?? null,
      timeoutMs,
    },
  });

  console.log(`[agent-search] Created task ${task.id} for "${query.slice(0, 50)}" → agent "${onlineAgent.name}" repo "${targetRepo}"`);

  // Signal agents via Pubby
  pubby
    .trigger(`private-agent-org-${orgId}`, "agent-search-request", {
      taskId: task.id,
      query,
      repoFullName: targetRepo,
      searchType,
    })
    .catch(() => {});

  // Poll for completion
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);

    const updated = await readAgentSearchTaskOutcome(task.id, orgId);

    if (!updated) break;

    if (updated.status === "completed" && updated.resultSummary) {
      return {
        summary: updated.resultSummary,
        taskId: task.id,
        agentName: updated.agent?.name ?? null,
      };
    }

    if (updated.status === "failed") {
      return null;
    }
  }

  // Timeout
  console.log(`[agent-search] Task ${task.id} timed out after ${timeoutMs}ms`);
  await prisma.agentSearchTask
    .updateMany({
      where: { id: task.id, status: { in: ["pending", "claimed"] } },
      data: { status: "timeout", completedAt: new Date() },
    })
    .catch(() => {});

  return null;
}

/**
 * Check if an online agent with claude-cli capability exists for this org.
 */
export async function findClaudeAgent(orgId: string, userId: string) {
  const staleThreshold = new Date(Date.now() - STALE_THRESHOLD_MS);

  return prisma.localAgent.findFirst({
    where: {
      organizationId: orgId,
      apiToken: { createdById: userId, deletedAt: null },
      status: "online",
      lastSeenAt: { gte: staleThreshold },
      capabilities: { array_contains: ["claude-cli"] },
    },
    select: {
      id: true,
      name: true,
      repoFullNames: true,
      capabilities: true,
    },
  });
}

interface AgentAnswerOptions {
  orgId: string;
  systemPrompt: string;
  contextSections: string;
  conversationHistory: { role: string; content: string }[];
  conversationId: string;
  repoFullName: string;
  agentId: string;
  timeoutMs?: number;
}

interface AgentAnswerResult {
  answer: string;
  taskId: string;
  agentName: string | null;
}

/**
 * Delegate full answer generation to a local agent with claude-cli.
 * Sends Qdrant context + conversation history as task params.
 * The agent runs Claude CLI locally — no server-side LLM cost.
 */
export async function requestAgentAnswer(
  options: AgentAnswerOptions,
): Promise<AgentAnswerResult | null> {
  const { orgId, systemPrompt, contextSections, conversationHistory, conversationId, repoFullName, agentId } = options;
  const timeoutMs = options.timeoutMs ?? 120_000;

  const task = await prisma.agentSearchTask.create({
    data: {
      query: conversationHistory[conversationHistory.length - 1]?.content ?? "",
      searchType: "answer",
      status: "pending",
      repoFullName,
      organizationId: orgId,
      agentId,
      conversationId,
      timeoutMs,
      params: {
        systemPrompt,
        contextSections,
        conversationHistory,
      },
    },
  });

  console.log(`[agent-answer] Created answer task ${task.id} → repo "${repoFullName}"`);

  // Signal agents via Pubby
  pubby
    .trigger(`private-agent-org-${orgId}`, "agent-answer-request", {
      taskId: task.id,
      repoFullName,
    })
    .catch(() => {});

  // Poll for completion
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);

    const updated = await readAgentSearchTaskOutcome(task.id, orgId);

    if (!updated) break;

    if (updated.status === "completed" && updated.resultSummary) {
      console.log(`[agent-answer] Task ${task.id} completed by "${updated.agent?.name}"`);
      return {
        answer: updated.resultSummary,
        taskId: task.id,
        agentName: updated.agent?.name ?? null,
      };
    }

    if (updated.status === "failed") {
      console.log(`[agent-answer] Task ${task.id} failed`);
      return null;
    }
  }

  // Timeout
  console.log(`[agent-answer] Task ${task.id} timed out after ${timeoutMs}ms`);
  await prisma.agentSearchTask
    .updateMany({
      where: { id: task.id, status: { in: ["pending", "claimed"] } },
      data: { status: "timeout", completedAt: new Date() },
    })
    .catch(() => {});

  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
