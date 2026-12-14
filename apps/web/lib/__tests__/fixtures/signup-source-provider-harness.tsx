import { mock } from "bun:test";
import assert from "node:assert/strict";
import { decodeSource } from "../../signup-source";

let state: string | null = null;
let previousDependencies: unknown[] | undefined;
let pendingEffect: (() => void | (() => void)) | undefined;
let cleanup: (() => void) | undefined;
let pathname = "/";
const listeners = new Map<string, () => void>();
const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
Object.assign(globalThis, {
  location: { origin: "https://octopus-review.ai", href: "https://octopus-review.ai/?utm_source=newsletter" },
  document: { referrer: "" },
  localStorage: storage,
  sessionStorage: storage,
  window: {
    addEventListener: (event: string, listener: () => void) => listeners.set(event, listener),
    removeEventListener: (event: string) => listeners.delete(event),
  },
});
process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
mock.module("react", () => ({
  createContext: () => ({ Provider: "source-provider" }),
  useContext: () => state,
  useState: () => [state, (value: string | null) => { state = value; }],
  useEffect: (effect: () => void | (() => void), dependencies: unknown[]) => {
    if (!previousDependencies || dependencies.some((value, index) => value !== previousDependencies![index])) {
      previousDependencies = dependencies;
      pendingEffect = effect;
    }
  },
}));
mock.module("react/jsx-runtime", () => ({ jsx: (type: unknown, props: unknown) => ({ type, props }), jsxs: (type: unknown, props: unknown) => ({ type, props }) }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: (type: unknown, props: unknown) => ({ type, props }) }));
mock.module("next/navigation", () => ({ usePathname: () => pathname }));
const { SignupSourceProvider } = await import("../../../components/signup-source-provider");
function render() {
  SignupSourceProvider({ children: null });
  if (pendingEffect) {
    cleanup?.();
    const effect = pendingEffect;
    pendingEffect = undefined;
    cleanup = effect() || undefined;
  }
}
render();
assert.equal(decodeSource(state)?.source, "newsletter");
pathname = "/docs";
location.href = "https://octopus-review.ai/docs";
render();
assert.equal(decodeSource(state)?.source, "newsletter");
listeners.get("octopus-consent")?.();
assert.equal(decodeSource(state)?.entryPath, "/docs");
cleanup?.();
