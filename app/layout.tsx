import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import localFont from 'next/font/local';
import './globals.css';
import NavBar from '@/components/NavBar';
import AuthRedirect from '@/components/AuthRedirect';

const syne = localFont({
  src: './fonts/Syne-Variable.woff2',
  variable: '--font-syne',
  weight: '400 800',
  display: 'swap',
});

const dmSans = localFont({
  src: './fonts/DMSans-Variable.woff2',
  variable: '--font-dm-sans',
  weight: '300 600',
  display: 'swap',
});

const jetbrains = localFont({
  src: './fonts/JetBrainsMono-Variable.woff2',
  variable: '--font-jetbrains',
  weight: '400 500',
  display: 'swap',
});

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  maximumScale: 5,
  themeColor: '#14b8a6',
};

export const metadata: Metadata = {
  title: 'LabPulse — Instrument Troubleshooting Intelligence',
  description:
    'Rule-based diagnostic platform for 27 analytical techniques including LCMS, HPLC, GC, GCMS, PrepLC, NMR, Raman, TEM, SEC-MALS, and more. Supports Agilent, Waters, Thermo Fisher, KNAUER, Shimadzu, and 25 other vendors. Evidence-ranked answers traced to verified sources.',
  icons: {
    icon: '/icon.svg',
    apple: '/icon.svg',
  },
  manifest: '/manifest.json',
  openGraph: {
    type: 'website',
    title: 'LabPulse — Instrument Troubleshooting Intelligence',
    description: 'Evidence-ranked troubleshooting for 27 analytical techniques. AI-powered diagnostics for HPLC, LCMS, GC, NMR, and more.',
    siteName: 'LabPulse',
    locale: 'en_US',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'LabPulse — Instrument Troubleshooting Intelligence',
    description: 'Evidence-ranked troubleshooting for 27 analytical techniques.',
  },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${syne.variable} ${dmSans.variable} ${jetbrains.variable}`}>
      <body>
        <a href="#main-content" className="skip-to-content">Skip to main content</a>
        <AuthRedirect />
        <NavBar />
        <main id="main-content" style={{ paddingTop: '64px' }}>{children}</main>
      </body>
    </html>
  );
}
