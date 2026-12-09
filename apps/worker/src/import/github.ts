/**
 * GitHub → Profile projects. Uses the public REST API (GITHUB_TOKEN optional, raises the rate limit).
 * Each repo's own description is its bullet. With an Anthropic key, README facts can add bullets
 * (see extract.ts); they're marked for you to check before merging.
 */
import type { ProfileFragment } from '@autopilot/core/profile-import';

export interface Repo {
  name: string; html_url: string; description: string | null; language: string | null; topics?: string[];
  stargazers_count: number; fork: boolean; archived: boolean; pushed_at: string; homepage?: string | null;
}

const headers = () => ({
  accept: 'application/vnd.github+json', 'user-agent': 'internship-autopilot',
  ...(process.env.GITHUB_TOKEN ? { authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
});

export function githubUser(input: string): string {
  const u = input.trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/^@/, '').split(/[/?#]/)[0];
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(u)) throw new Error(`Not a GitHub username: ${input}`);
  return u;
}

/** "strike-urbana_fpga" → "Strike Urbana FPGA" */
const ACRONYMS = /^(fpga|asic|pcb|rtl|soc|ml|ai|api|cpu|gpu|uart|i2c|spi|can|esp32|stm32|ros|ros2|hdl|dsp|rf|iot|llm|cv|ui|cli|os|rtos|hdmi|vga|usb|ble|gps|imu|pid)$/i;
/** "fpga-bowling_game" → "FPGA Bowling Game" */
export function repoTitle(name: string): string {
  return name.split(/[-_\s]+/).filter(Boolean)
    .map((w) => (ACRONYMS.test(w) ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1))).join(' ');
}

/** Repos worth a resume line: yours (not forks), not archived, with a description, most recent/starred first. */
export function pickRepos(repos: Repo[], limit = 8): Repo[] {
  return repos.filter((r) => !r.fork && !r.archived && r.description?.trim() && !/\.github(\.io)?$|^dotfiles$/i.test(r.name))
    .sort((a, b) => (b.stargazers_count - a.stargazers_count) || Date.parse(b.pushed_at) - Date.parse(a.pushed_at))
    .slice(0, limit);
}

export function reposToFragment(user: string, repos: Repo[]): ProfileFragment {
  return {
    links: { github: `https://github.com/${user}` },
    projects: pickRepos(repos).map((r) => ({
      name: repoTitle(r.name), link: r.html_url,
      tech: [...new Set([r.language, ...(r.topics ?? [])].filter((x): x is string => !!x))].slice(0, 5),
      bullets: [r.description!.trim().replace(/\s+/g, ' ')],
    })),
    skills: [...new Set(repos.filter((r) => !r.fork).map((r) => r.language).filter((x): x is string => !!x))],
  };
}

export async function fetchRepos(user: string, fetchFn = fetch): Promise<Repo[]> {
  const r = await fetchFn(`https://api.github.com/users/${user}/repos?per_page=100&sort=pushed&type=owner`, { headers: headers(), signal: AbortSignal.timeout(20_000) });
  if (r.status === 404) throw new Error(`GitHub user ${user} not found`);
  if (!r.ok) throw new Error(`GitHub API: HTTP ${r.status}${r.status === 403 ? ' (rate limited: set GITHUB_TOKEN)' : ''}`);
  return r.json() as Promise<Repo[]>;
}

export async function fetchReadme(user: string, repo: string, fetchFn = fetch): Promise<string> {
  const r = await fetchFn(`https://api.github.com/repos/${user}/${repo}/readme`, { headers: { ...headers(), accept: 'application/vnd.github.raw' }, signal: AbortSignal.timeout(20_000) });
  return r.ok ? (await r.text()).slice(0, 12_000) : '';
}
