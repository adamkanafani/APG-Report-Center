import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import { UpdateGate } from "@/components/UpdateGate";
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
  title: "Vanes & Nozzles · APG Report Center",
  description: "Draft and review Allied Power Group Vanes & Nozzles reports from a job folder.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable}`}>
      <body>
        {children}
        <UpdateGate />
      </body>
    </html>
  );
}
