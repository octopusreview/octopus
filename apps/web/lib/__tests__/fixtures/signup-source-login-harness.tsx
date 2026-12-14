import { mock } from "bun:test";
import assert from "node:assert/strict";
import { collectSource, encodeSource } from "../../signup-source";

const source = encodeSource(collectSource(new URL("https://octopus-review.ai/?utm_source=newsletter"), ""));
const local = new Map<string, string>();
const session = new Map<string, string>();
const storage = (data: Map<string, string>) => ({ getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); }, removeItem: (key: string) => { data.delete(key); } });
let href = "";
let callback = "/dashboard";
let socialArgs: Record<string, unknown> | undefined;
let magicArgs: Record<string, unknown> | undefined;
let state: unknown[] = [];
let refs: { current: unknown }[] = [];
let index = 0;
let refIndex = 0;
let firstRender = true;
let layouts: (() => void)[] = [];
let effects: (() => void)[] = [];
Object.assign(globalThis, {
  localStorage: storage(local), sessionStorage: storage(session),
  location: { origin: "https://octopus-review.ai", get href() { return href; }, set href(value: string) { href = value; } },
  document: { referrer: "" },
  history: { state: null, replaceState: (_state: unknown, _title: string, value: string) => { href = new URL(value, "https://octopus-review.ai").href; } },
  window: { addEventListener() {}, removeEventListener() {} },
  FormData: class { get(name: string) { return name === "email" ? "synthetic@example.test" : ""; } },
});
mock.module("react", () => ({
  useState: (initial: unknown) => { const at = index++; if (!(at in state)) state[at] = initial; return [state[at], (v: unknown) => { state[at] = v; }]; },
  useRef: (initial: unknown) => { const at = refIndex++; return refs[at] ??= { current: initial }; },
  useLayoutEffect: (fn: () => void) => { if (firstRender) layouts.push(fn); },
  useEffect: (fn: () => void) => { if (firstRender) effects.push(fn); },
}));
const element = (type: unknown, props: unknown) => ({ type, props });
mock.module("react/jsx-runtime", () => ({ jsx: element, jsxs: element }));
mock.module("react/jsx-dev-runtime", () => ({ jsxDEV: element }));
mock.module("next/image", () => ({ default: "Image" }));
mock.module("@/components/link", () => ({ default: "Link" }));
mock.module("next/navigation", () => ({ useSearchParams: () => new URLSearchParams({ callbackUrl: callback }), useRouter: () => ({ push() {} }) }));
mock.module("@/lib/auth-client", () => ({ signIn: { social: (args: Record<string, unknown>) => { socialArgs = args; }, email: async () => ({}) }, signUp: { email: async () => ({}) }, magicLinkSignIn: async (args: Record<string, unknown>) => { magicArgs = args; return {}; } }));
mock.module("@/lib/analytics", () => ({ trackEvent() {} }));
mock.module("@/components/ui/button", () => ({ Button: "Button" }));
mock.module("@/components/ui/field", () => ({ Field: "Field", FieldGroup: "FieldGroup", FieldLabel: "FieldLabel", FieldError: "FieldError", FieldSeparator: "FieldSeparator" }));
mock.module("@/components/ui/input", () => ({ Input: "Input" }));
mock.module("@tabler/icons-react", () => Object.fromEntries(["IconMail", "IconBrandGithub", "IconLock", "IconBolt", "IconShieldLock", "IconGitPullRequest", "IconSparkles", "IconArrowRight"].map(name => [name, name])));
const { LoginContent } = await import("../../../app/(auth)/login/login-content");
type Node = { type?: unknown; props?: { children?: unknown; disabled?: unknown; onClick?: () => void; onSubmit?: (event: unknown) => Promise<void> } };
function nodes(value: unknown): Node[] {
  if (Array.isArray(value)) return value.flatMap(nodes);
  if (!value || typeof value !== "object") return [];
  const node = value as Node;
  return [node, ...nodes(node.props?.children)];
}
async function run(consent: string | null, destination: string, incoming: boolean) {
  local.clear(); session.clear(); state = []; refs = []; index = 0; refIndex = 0; layouts = []; effects = []; firstRender = true;
  socialArgs = undefined; magicArgs = undefined; callback = destination;
  if (consent) local.set("octopus-consent-v1", consent);
  if (consent?.includes('"attribution":true')) session.set("octopus-first-touch-v1", source);
  href = `https://octopus-review.ai/login${incoming ? `?src=${source}` : ""}`;
  const props = { socialEnabled: { google: true, github: true, microsoft: true }, passwordAuth: false, sourceEnabled: true };
  LoginContent(props);
  for (const fn of layouts) fn();
  for (const fn of effects) fn();
  firstRender = false; index = 0; refIndex = 0;
  const tree = nodes(LoginContent(props));
  tree.find(node => node.type === "Button" && node.props?.disabled === false)?.props?.onClick?.();
  assert.ok(socialArgs);
  const form = tree.find(node => node.type === "form" && node.props?.onSubmit);
  assert.ok(form);
  await form.props!.onSubmit!({ preventDefault() {}, currentTarget: {} });
  assert.ok(magicArgs);
  assert.equal(new URL(href).searchParams.has("src"), false);
  assert.equal(socialArgs.callbackURL, destination);
  assert.equal(magicArgs.callbackURL, destination);
  return { social: socialArgs, magic: magicArgs };
}
let result = await run(null, "/dashboard", true);
assert.match(result.social.newUserCallbackURL as string, /^\/api\/signup-source\/claim\?/);
assert.equal(result.social.newUserCallbackURL, result.magic.newUserCallbackURL);
result = await run(JSON.stringify({ analytics: true, attribution: false }), "/dashboard", true);
assert.equal(result.social.newUserCallbackURL, undefined);
assert.equal(result.magic.newUserCallbackURL, undefined);
result = await run(JSON.stringify({ analytics: false, attribution: true }), "/dashboard", true);
assert.match(result.social.newUserCallbackURL as string, /^\/api\/signup-source\/claim\?/);
assert.equal(result.social.newUserCallbackURL, result.magic.newUserCallbackURL);
for (const destination of ["/dashboard#unsafe", "/invitation/token", "/api/invitations/token"]) {
  result = await run(JSON.stringify({ analytics: false, attribution: true }), destination, false);
  assert.equal(result.social.newUserCallbackURL, undefined);
  assert.equal(result.magic.newUserCallbackURL, undefined);
}
