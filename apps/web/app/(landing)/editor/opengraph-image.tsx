import { CARD_SIZE, titleCard } from "@/lib/og-card";

export const alt = "Mergwell in your editor";
export const size = CARD_SIZE;
export const contentType = "image/png";

export default function Image() {
  return titleCard("Mergwell in your editor", "octopus-review.ai/editor");
}
