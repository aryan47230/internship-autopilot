import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { NextConfig } from 'next';

// One .env at the repo root serves the web app and the worker.
for (const p of [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')]) {
  if (existsSync(p)) { process.loadEnvFile(p); break; }
}

const config: NextConfig = {
  transpilePackages: ['@autopilot/core'],
  serverExternalPackages: ['pg'],
};
export default config;
