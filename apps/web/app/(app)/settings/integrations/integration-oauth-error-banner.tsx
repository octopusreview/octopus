import { IconAlertTriangle } from "@tabler/icons-react";

const OAUTH_ERROR_MESSAGES = {
  token_exchange: {
    title: "Authorization could not be completed",
    description: "Start the connection again. If it keeps failing, check the provider's OAuth app settings or contact us for help. Your existing connection has been kept.",
  },
  namespace_not_found: {
    title: "GitLab namespace could not be verified",
    description: "Check the group or username and make sure your GitLab account can access it, then start the connection again. If your instance is temporarily unavailable, try again once it is back online. Your existing connection has been kept.",
  },
  invalid_gitlab_host: {
    title: "GitLab host not supported",
    description: "Enter the HTTPS address of your GitLab instance, such as https://gitlab.example.com. Private, loopback and link-local addresses are only available on a self-hosted install that allows that host.",
  },
  connection_replacement: {
    title: "Current connection kept",
    description: "An owner or admin must disconnect the current provider before connecting a different host, namespace or workspace. Reconnecting after disconnection requires repairing any retained webhooks with the new connection details.",
  },
  connection_busy: {
    title: "Connection could not be saved",
    description: "Setup or another connection change may be running. Your current connection has been kept. Retry shortly.",
  },
  slack_workspace_taken: {
    title: "Slack workspace already connected",
    description: "This Slack workspace is connected to another organization. Disconnect it there first, then connect it here. Your existing connection has been kept.",
  },
  state_expired: {
    title: "Connection flow expired",
    description:
      "Start the integration connection again and complete it within 10 minutes.",
  },
  invalid_state: {
    title: "Connection flow could not be verified",
    description:
      "Start the integration connection again from this page in the same browser.",
  },
  forbidden: {
    title: "Connection not permitted",
    description:
      "Sign in with the account that started the integration connection and make sure it has an owner or admin role in the organization, then try again.",
  },
  insufficient_role: {
    title: "Permission required",
    description:
      "Only organization owners and admins can connect integrations. Ask an admin to connect it, or try again once your role is updated.",
  },
} as const;

type OAuthErrorCode = keyof typeof OAUTH_ERROR_MESSAGES;

export function IntegrationOAuthErrorBanner({
  error,
}: {
  error: string | null;
}) {
  if (!error || !Object.hasOwn(OAUTH_ERROR_MESSAGES, error)) return null;

  const content = OAUTH_ERROR_MESSAGES[error as OAuthErrorCode];
  return (
    <div
      role="alert"
      className="flex gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm"
    >
      <IconAlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" />
      <div>
        <p className="font-medium text-foreground">{content.title}</p>
        <p className="mt-0.5 text-muted-foreground">{content.description}</p>
      </div>
    </div>
  );
}
