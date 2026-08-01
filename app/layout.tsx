import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: "RG Group",
  description: "Arbeitsorganisation für Restaurant, Apartments und Buchhaltung.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/rg-group-icon.svg",
    shortcut: "/rg-group-icon.svg",
    apple: "/rg-group-icon.png",
  },
  appleWebApp: { capable: true, title: "RG Group", statusBarStyle: "black-translucent" },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
