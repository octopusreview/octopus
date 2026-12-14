"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { browserSource } from "@/lib/signup-source";

const SourceContext = createContext<string | null>(null);
export function SignupSourceProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    const update = () => setSource(enabled && location.origin === "https://octopus-review.ai" ? browserSource() : null);
    update();
    window.addEventListener("octopus-consent", update);
    window.addEventListener("storage", update);
    return () => { window.removeEventListener("octopus-consent", update); window.removeEventListener("storage", update); };
  }, [enabled]);
  return <SourceContext.Provider value={source}>{children}</SourceContext.Provider>;
}
export function useSignupSource() { return useContext(SourceContext); }
