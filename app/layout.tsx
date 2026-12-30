import type { Metadata } from 'next'
import './styles/base.css'
import './styles/chat.css'
import './styles/agent.css'
import './styles/settings.css'
import './styles/responsive.css'

export const metadata: Metadata = {
  title: 'Bag-v2 | Chat + local Agent mode AI assistant',
  description: 'Bag-v2: everyday AI chat with memory, voice and files, plus a local Agent that builds in a workspace folder you choose.',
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
