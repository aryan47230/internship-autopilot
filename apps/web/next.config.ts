import type { NextConfig } from 'next';
const config: NextConfig = {
  transpilePackages: ['@autopilot/core'],
  serverExternalPackages: ['pg'],
};
export default config;
