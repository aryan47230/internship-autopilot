/**
 * Portfolio → Profile additions. Reads your site's pages (same site only, up to 6) and, if the
 * site serves the resume compiler's data/resume.json, that file too. Without an Anthropic key it
 * picks up only links (GitHub, LinkedIn) and the page text for you to copy from.
 */
const MAX_PAGES = 6;

export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|nav|footer)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|section|article|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
}

export function linksIn(html: string, base: string): string[] {
  const out = new Set<string>();
  for (const m of html.matchAll(/href\s*=\s*["']([^"'#]+)["']/gi)) {
    try { out.add(new URL(m[1], base).href); } catch { /* ignore */ }
  }
  return [...out];
}

export function profileLinks(urls: string[]) {
  const gh = urls.find((u) => /^https?:\/\/(www\.)?github\.com\/[^/]+\/?$/i.test(u));
  const li = urls.find((u) => /^https?:\/\/([a-z]+\.)?linkedin\.com\/in\//i.test(u));
  return { ...(gh ? { github: gh } : {}), ...(li ? { linkedin: li } : {}) };
}

/** Which same-site links look like they describe you (projects, about, experience, resume). */
export function interestingPages(urls: string[], base: string): string[] {
  const host = new URL(base).host;
  return urls.filter((u) => { try { const x = new URL(u); return x.host === host && /^https?:$/.test(x.protocol); } catch { return false; } })
    .filter((u) => !/\.(pdf|png|jpe?g|gif|svg|zip|mp4|css|js)(\?|$)/i.test(u))
    .filter((u) => /project|about|experience|work|resume|cv|portfolio/i.test(new URL(u).pathname))
    .slice(0, MAX_PAGES - 1);
}

export async function crawlPortfolio(url: string, fetchFn = fetch): Promise<{ text: string; links: ReturnType<typeof profileLinks>; pages: string[] }> {
  const start = new URL(url);
  if (!/^https?:$/.test(start.protocol)) throw new Error('Portfolio URL must start with https://');
  const get = async (u: string) => {
    const r = await fetchFn(u, { headers: { 'user-agent': 'internship-autopilot (profile import)' }, signal: AbortSignal.timeout(20_000) });
    return r.ok ? r.text() : '';
  };
  const home = await get(start.href);
  if (!home) throw new Error(`Couldn't load ${start.href}`);
  const all = linksIn(home, start.href);
  const pages = [start.href, ...interestingPages(all, start.href)];
  const texts = [`# ${start.href}\n${htmlToText(home)}`];
  for (const p of pages.slice(1)) {
    const h = await get(p).catch(() => '');
    if (h) { texts.push(`# ${p}\n${htmlToText(h)}`); all.push(...linksIn(h, p)); }
  }
  const data = await get(new URL('/data/resume.json', start).href).catch(() => '');
  if (data.trim().startsWith('{')) texts.push(`# data/resume.json\n${data.slice(0, 40_000)}`);
  return { text: texts.join('\n\n').slice(0, 80_000), links: profileLinks(all), pages };
}
