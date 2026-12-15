import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "PeerRun • Interview rooms",
  description: "Pair on code, sketch systems and run a solution together.",
};

export default function Layout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
