"use client";

import { usePathname } from "next/navigation";

const pageNames: Record<string, string> = {
  "/docs/cli": "CLI",
  "/docs/cli/ai-agents": "AI Coding Agents",
  "/docs/cli/claude-code-integration": "Claude Code Integration",
  "/docs/mergwellignore": ".mergwellignore",
  "/docs/github-action": "GitHub Action",
  "/docs/integrations": "Integrations",
  "/docs/self-hosting": "Self-Hosting",
  "/docs/pricing": "Pricing",
  "/docs/choosing-a-model": "Choosing a model",
  "/docs/about": "About",
  "/docs/privacy": "Privacy Policy",
  "/docs/terms": "Terms & Conditions",
  "/docs/cookies": "Cookie Policy",
  "/docs/faq": "FAQ",
  "/docs/glossary": "Glossary",
  "/docs/getting-started": "Getting Started",
  "/docs/skills": "Skills",
};

export function DocsBreadcrumb() {
  const pathname = usePathname();
  const pageName = pageNames[pathname];

  if (!pageName) return null;

  return (
    <>
      <span className="text-[#333]">/</span>
      <span className="min-w-0 truncate text-sm text-white" title={pageName}>{pageName}</span>
    </>
  );
}
