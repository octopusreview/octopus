import "server-only";
import { isSelfHosted } from "@/lib/self-hosted";

export function signupSourceEnabled(host: string | null): boolean {
  return process.env.SIGNUP_SOURCE_CAPTURE_DISABLED !== "true" && !isSelfHosted() && host === "octopus-review.ai";
}
