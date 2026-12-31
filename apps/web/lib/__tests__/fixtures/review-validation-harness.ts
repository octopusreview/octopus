import { mock } from "bun:test";
mock.module("server-only", () => ({}));
mock.module("@octopus/db", () => ({ prisma: {} }));
const { MAX_VERIFY_FILE_CHARS } = await import("@/lib/review-validation");
console.log(MAX_VERIFY_FILE_CHARS);
