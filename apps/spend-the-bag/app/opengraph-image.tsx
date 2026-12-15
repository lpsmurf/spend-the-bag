import { ImageResponse } from "next/og";

export const alt = "Spend the Bag: turn leftover Solana tokens into gift cards, top-ups and eSIMs";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "#FFFFFF",
        color: "#0F172A",
        padding: "72px 80px",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <div
          style={{ display: "flex", width: 12, height: 44, background: "#4BCC00", borderRadius: 4 }}
        />
        <div style={{ display: "flex", fontSize: 40, fontWeight: 700, letterSpacing: -1 }}>
          Spend the Bag
        </div>
      </div>
      <div
        style={{
          display: "flex",
          fontSize: 76,
          fontWeight: 700,
          lineHeight: 1.1,
          letterSpacing: -2,
          maxWidth: 1000,
        }}
      >
        Turn leftover Solana tokens into gift cards, top-ups and eSIMs
      </div>
      <div
        style={{
          display: "flex",
          width: "100%",
          height: 16,
          background: "#4BCC00",
          borderRadius: 8,
        }}
      />
    </div>,
    size,
  );
}
