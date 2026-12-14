import { ImageResponse } from "next/og";
import { MARK_BACK, MARK_FRONT } from "@/components/Logo";

export const alt = "Ownd - Play first. Own it as you play. You never pay more than the price.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** The share card: the mark (a coin with play cut through it, the next coin behind), the name and the promise. */
export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", alignItems: "center", gap: 72, padding: "0 96px", background: "#fbfaf6", color: "#16140f" }}>
        <svg width="300" height="300" viewBox="5 5 22 22">
          <path d={MARK_BACK} fill="#c99a45" />
          <path d={MARK_FRONT} fill="#16140f" fillRule="evenodd" />
        </svg>
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: 120, fontWeight: 700, letterSpacing: -4 }}>ownd</div>
          <div style={{ fontSize: 44, lineHeight: 1.2, color: "#16140f" }}>Play first. Own it as you play.</div>
          <div style={{ fontSize: 32, color: "#80591a" }}>You never pay more than the price.</div>
        </div>
      </div>
    ),
    size,
  );
}
