import { mock } from "bun:test";
import assert from "node:assert/strict";
import { decodeSource } from "../../signup-source";

let state: string | null = null;
let previousDependencies: unknown[] | undefined;
let pendingEffect: (() => void | (() => void)) | undefined;
let cleanup: (() => void) | undefined;
let pathname = "/";
const listeners = new Map<string, () => void>();
const local = new Map<string, string>();
const session = new Map<string, string>();
const storage = (values: Map<string, string>) => ({ getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } });
Object.assign(globalThis, {
  location: { origin: "https://octopus-review.ai", href: "https://octopus-review.ai/?utm_source=newsletter" },
  document: { referrer: "" },
  localStorage: storage(local),
  sessionStorage: storage(session),
  window: {
    addEventListener: (event: string, listener: () => void) => listeners.set(event, listener),
    removeEventListener: (event: string) => listeners.delete(event),
  },
});
process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED = "false";
mock.module("react", () => ({
  createContext: () => ({ Provider: "source-provider" }),
  forwardRef: (render: unknown) => render,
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
mock.module("next/link", () => ({ default: "next-link" }));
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
const { default: Link } = await import("../../../components/link");
const link = Link as unknown as (props: { href: string }, ref: null) => { props: { href: string } };
assert.match(link({ href: "/login" }, null).props.href, /^\/login\?src=/);
pathname = "/docs";
location.href = "https://octopus-review.ai/docs";
render();
assert.equal(decodeSource(state)?.source, "newsletter");
local.set("octopus-consent-v1", JSON.stringify({ analytics: false, attribution: true }));
listeners.get("octopus-consent")?.();
assert.equal(state, null);
assert.equal(link({ href: "/login" }, null).props.href, "/login");
assert.equal(decodeSource(session.get("octopus-first-touch-v1") ?? null)?.source, "newsletter");
assert.equal(decodeSource(session.get("octopus-first-touch-v1") ?? null)?.entryPath, "/");
local.set("octopus-consent-v1", JSON.stringify({ analytics: true, attribution: false }));
listeners.get("octopus-consent")?.();
assert.equal(state, null);
assert.equal(link({ href: "/login" }, null).props.href, "/login");
assert.equal(session.size, 0);
cleanup?.();
