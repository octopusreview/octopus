import { CARD_SIZE, titleCard } from "@/lib/og-card";

export const alt = "Mergwell vs Greptile";
export const size = CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return titleCard("Mergwell vs Greptile", "mergwell.ai/vs-greptile");
}
