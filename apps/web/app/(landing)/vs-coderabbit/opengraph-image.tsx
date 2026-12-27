import { CARD_SIZE, titleCard } from "@/lib/og-card";

export const alt = "Mergwell vs CodeRabbit";
export const size = CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return titleCard("Mergwell vs CodeRabbit", "octopus-review.ai/vs-coderabbit");
}
