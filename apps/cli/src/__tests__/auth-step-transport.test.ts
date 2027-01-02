import { describe, expect, it } from "bun:test";
import { checkSelfHostedUrl } from "../steps/AuthStep.js";

describe("wizard self-hosted URL", () => {
  it("refuses plain HTTP to a public host", () => {
    expect(checkSelfHostedUrl("http://mergwell.example.com")).toHaveProperty("error");
  });

  it("accepts https and plain HTTP to loopback / private hosts", () => {
    expect(checkSelfHostedUrl("https://mergwell.example.com/")).toEqual({ url: "https://mergwell.example.com" });
    expect(checkSelfHostedUrl("http://localhost:3000")).toEqual({ url: "http://localhost:3000" });
    expect(checkSelfHostedUrl("http://192.168.1.5")).toEqual({ url: "http://192.168.1.5" });
  });

  it("still rejects unparseable input", () => {
    expect(checkSelfHostedUrl("not a url")).toHaveProperty("error");
  });
});
