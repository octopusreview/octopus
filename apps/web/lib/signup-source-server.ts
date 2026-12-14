import "server-only";
import { isSelfHosted } from "@/lib/self-hosted";

export function signupSourceEnabled(): boolean {
  if (process.env.SIGNUP_SOURCE_CAPTURE_DISABLED === "true" || isSelfHosted()) return false;
  try {
    const configured = process.env.BETTER_AUTH_URL || process.env.NEXT_PUBLIC_APP_URL;
    return !!configured && new URL(configured).origin === "https://octopus-review.ai";
  } catch { return false; }
}
