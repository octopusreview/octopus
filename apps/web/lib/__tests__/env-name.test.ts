import { afterEach, expect, test } from "bun:test";
import { mergwellEnv } from "../env-name";
import { isSelfHosted } from "../self-hosted";

test("reads the new name, then the earlier one", () => {
  expect(mergwellEnv("X", { MERGWELL_X: "new", OCTOPUS_X: "old" })).toBe("new");
  expect(mergwellEnv("X", { OCTOPUS_X: "old" })).toBe("old");
  expect(mergwellEnv("X", {})).toBeUndefined();
});

test("a blank new name does not hide a filled earlier one", () => {
  expect(mergwellEnv("X", { MERGWELL_X: "", OCTOPUS_X: "old" })).toBe("old");
  expect(mergwellEnv("X", { MERGWELL_X: "", OCTOPUS_X: "" })).toBeUndefined();
});

test("names that only share a suffix are not read", () => {
  expect(mergwellEnv("X", { X: "bare", NEXT_PUBLIC_MERGWELL_X: "public" })).toBeUndefined();
});

const names = ["MERGWELL_SELF_HOSTED", "OCTOPUS_SELF_HOSTED", "NEXT_PUBLIC_OCTOPUS_SELF_HOSTED"];
const before = names.map((n) => process.env[n]);
afterEach(() => names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i]))));

test("a server setting is honoured under either name, and the new one wins", () => {
  names.forEach((n) => delete process.env[n]);
  expect(isSelfHosted()).toBe(false);
  process.env.OCTOPUS_SELF_HOSTED = "true";
  expect(isSelfHosted()).toBe(true);
  process.env.MERGWELL_SELF_HOSTED = "false";
  expect(isSelfHosted()).toBe(false);
  delete process.env.OCTOPUS_SELF_HOSTED;
  process.env.MERGWELL_SELF_HOSTED = "true";
  expect(isSelfHosted()).toBe(true);
});
