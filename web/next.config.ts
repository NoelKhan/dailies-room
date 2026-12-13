import path from 'node:path';
import type { NextConfig } from 'next';

const STREAMLAB = process.env.STREAMLAB_URL ?? 'http://localhost:8080';
const DAILIES = process.env.DAILIES_API_URL ?? 'http://localhost:8090';

const nextConfig: NextConfig = {
  // Pin the workspace root so Next ignores lockfiles in parent folders.
  turbopack: { root: path.resolve(__dirname) },
  // Everything is same-origin for the browser, so streamlab's sl_session cookie is first-party
  // and reaches the dailies API too.
  async rewrites() {
    return [
      { source: '/api/auth/:path*', destination: `${STREAMLAB}/api/auth/:path*` },
      { source: '/api/dr/:path*', destination: `${DAILIES}/api/dr/:path*` },
      { source: '/media/:path*', destination: `${DAILIES}/media/:path*` },
    ];
  },
};

export default nextConfig;
