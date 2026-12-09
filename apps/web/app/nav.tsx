'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export type NavItem = { href: string; label: string; icon: keyof typeof ICONS; match?: string[]; count?: number };

/** Sidebar links (a top bar on phones). The current section is highlighted. */
export function NavLinks({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const on = (i: NavItem) => (i.href === '/' ? path === '/' : [i.href, ...(i.match ?? [])].some((m) => path === m || path.startsWith(`${m}/`)));
  return (
    <nav className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
      {items.map((i) => (
        <Link key={i.href} href={i.href}
          className={`flex shrink-0 items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium ${on(i)
            ? 'bg-white text-zinc-900 shadow-sm ring-1 ring-zinc-200 dark:bg-zinc-800 dark:text-white dark:ring-zinc-700'
            : 'text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-white'}`}>
          <Icon name={i.icon} />
          <span>{i.label}</span>
          {!!i.count && <span className="ml-auto rounded-full bg-emerald-600 px-1.5 text-xs font-semibold text-white">{i.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/** Simple 20px outline icons, drawn for this app. */
const ICONS = {
  home: 'M3 9.5 10 4l7 5.5V16a1 1 0 0 1-1 1h-3.5v-4.5h-5V17H4a1 1 0 0 1-1-1z',
  jobs: 'M3 7h14v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM7 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2M3 11h14',
  tracker: 'M4 4h3v12H4zM8.5 4h3v8h-3zM13 4h3v5h-3z',
  resume: 'M5 3h7l3 3v11H5zM12 3v3h3M8 10h4M8 13h4',
  contacts: 'M10 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM4 17c.5-3 3-4.5 6-4.5s5.5 1.5 6 4.5',
  profile: 'M3 5h14v10H3zM6 9a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0M5 13c.4-1 1.2-1.6 2.5-1.6S9.6 12 10 13M12 8.5h3M12 11.5h3',
  settings: 'M10 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4',
} as const;
export function Icon({ name, className = 'h-4 w-4' }: { name: keyof typeof ICONS; className?: string }) {
  return <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" className={`shrink-0 ${className}`} aria-hidden><path d={ICONS[name]} /></svg>;
}
