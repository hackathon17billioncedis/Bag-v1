import type { Metadata } from 'next'
import './globals.css'

export const metadata: Metadata = {
  title: 'Bag-v2 | Vercel-ready AI assistant',
  description: 'A Next.js and TypeScript upgrade of the Bag-v2 assistant for Vercel.',
  icons: {
    icon: '/Bag-v2.png',
  },
}

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode
}>) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  )
}
