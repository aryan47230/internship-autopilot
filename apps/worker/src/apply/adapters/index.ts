import type { AtsAdapter } from '../types.ts';
import { ashby } from './ashby.ts';
import { greenhouse } from './greenhouse.ts';
import { lever } from './lever.ts';

export const ADAPTERS: AtsAdapter[] = [greenhouse, lever, ashby];
export function adapterFor(url: string): AtsAdapter | null {
  return ADAPTERS.find((a) => a.matches(url)) ?? null;
}
export { ashby, greenhouse, lever };
