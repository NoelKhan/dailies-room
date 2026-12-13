import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import './globals.css';

export const metadata: Metadata = {
  title: 'dailies room',
  description: 'Frame-accurate review on top of streamlab',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a href="#main" className="skip">
          Skip to content
        </a>
        <header className="top">
          <Link className="brand" href="/">
            dailies room
          </Link>
          <span className="muted">frame-accurate review</span>
        </header>
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
