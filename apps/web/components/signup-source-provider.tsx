"use client";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { browserSource, pageTouch } from "@/lib/signup-source";

const SourceContext = createContext<string | null>(null);
export function SignupSourceProvider({ children }: { children: ReactNode }) {
  const [source, setSource] = useState<string | null>(null);
  useEffect(() => {
    const touch = pageTouch();
    const update = () => setSource(process.env.NEXT_PUBLIC_OCTOPUS_SELF_HOSTED !== "true" && location.origin === "https://octopus-review.ai" ? browserSource(touch) : null);
    update();
    window.addEventListener("octopus-consent", update);
    window.addEventListener("storage", update);
    return () => { window.removeEventListener("octopus-consent", update); window.removeEventListener("storage", update); };
  }, []);
  return <SourceContext.Provider value={source}>{children}</SourceContext.Provider>;
}
export function useSignupSource() { return useContext(SourceContext); }
