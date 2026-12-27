import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  typedRoutes: true,
  outputFileTracingRoot: process.cwd(),
  async headers() {
    return [
      {
        // Required for SharedArrayBuffer, which the in-browser Whisper
        // fallback needs for WASM/WebGPU inference.
        source: '/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        // The desktop shell (WebView2) caches aggressively. Never let it hold
        // an old HTML document that points at chunk hashes from a prior build.
        source: '/((?!_next/static|_next/image).*)',
        headers: [
          { key: 'Cache-Control', value: 'no-store, max-age=0' },
        ],
      },
    ]
  },
}

export default nextConfig
