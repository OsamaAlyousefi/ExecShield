import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "ExecShield",
  description: "CEO-focused Gmail triage and reply drafting"
};

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
