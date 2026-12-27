/** One polite way to reach other servers: a steady pace per host group, and a full stop when a server asks for it. */
export const UA = 'internship-autopilot/0.1 (personal job tracker)';

export class Lane {
  private next = 0;
  private pause = 30_000;
  pausedUntil = 0;
  constructor(readonly name: string, readonly perSecond: number) {}

  /** Wait for this lane's next turn. */
  async turn() {
    const at = Math.max(Date.now(), this.next, this.pausedUntil);
    this.next = at + 1000 / this.perSecond;
    if (at > Date.now()) await sleep(at - Date.now());
    while (this.pausedUntil > Date.now()) await sleep(this.pausedUntil - Date.now()); // asked to wait while queued
  }
  /** The server said slow down. Obey Retry-After, or back off for longer each time. */
  slowDown(retryAfter: string | null) {
    const asked = Number(retryAfter) * 1000, left = this.pausedUntil - Date.now();
    if (left > 0 && !(asked > left)) return left; // replies to requests already under way are the same "slow down"
    const ms = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 3_600_000) : this.pause;
    this.pause = Math.min(this.pause * 2, 900_000);
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    return ms;
  }
  ok() { this.pause = 30_000; }
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface Fetched { status: number; etag: string | null; text: string }
export type Get = (url: string, opts?: { etag?: string | null; lane?: Lane; timeout?: number; headers?: Record<string, string> }) => Promise<Fetched>;

export const get: Get = async (url, { etag, lane, timeout = 20_000, headers } = {}) => {
  await lane?.turn();
  const res = await fetch(url, { headers: { 'user-agent': UA, ...(etag ? { 'if-none-match': etag } : {}), ...headers }, signal: AbortSignal.timeout(timeout) });
  if (lane && (res.status === 429 || res.status === 403 || res.status === 503)) lane.slowDown(res.headers.get('retry-after'));
  else lane?.ok();
  return { status: res.status, etag: res.headers.get('etag'), text: res.status === 304 ? '' : await res.text() };
};
