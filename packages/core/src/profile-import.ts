/**
 * Profile import: turn your LinkedIn data export, GitHub and portfolio into Profile additions
 * you review before anything is saved. Nothing here invents content: every value is copied from
 * the source, and merging only adds what your Profile doesn't have yet.
 *
 * LinkedIn: use the official export (LinkedIn → Settings → Data privacy → Get a copy of your data),
 * or paste your profile text. The app never logs in to or scrapes LinkedIn.
 */
import { inflateRawSync } from 'node:zlib';
import type { Profile } from './profile.ts';

export type ImportSource = 'github' | 'portfolio' | 'linkedin_export' | 'linkedin_paste';

/** What an import found. Same shapes as Profile, all optional. */
export interface ProfileFragment {
  name?: Profile['name'];
  email?: string;
  phone?: string;
  location?: string;
  headline?: string;
  links?: Profile['links'];
  education?: Profile['education'];
  experience?: Profile['experience'];
  projects?: Profile['projects'];
  skills?: string[];
  talking_points?: string[];
}

// ---------- ZIP (LinkedIn export) ----------

/** Minimal ZIP reader (stored + deflate), enough for LinkedIn's export. Returns name → bytes. */
export function unzip(buf: Buffer, want: (name: string) => boolean = () => true): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  // End of central directory: last occurrence of PK\x05\x06.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a ZIP file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Corrupt ZIP central directory');
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/') || !want(name)) continue;
    const lNameLen = buf.readUInt16LE(local + 26), lExtraLen = buf.readUInt16LE(local + 28);
    const data = buf.subarray(local + 30 + lNameLen + lExtraLen, local + 30 + lNameLen + lExtraLen + size);
    if (method === 0) out.set(name, Buffer.from(data));
    else if (method === 8) out.set(name, inflateRawSync(data, { maxOutputLength: 50_000_000 }));
  }
  return out;
}

// ---------- CSV ----------

/** RFC 4180 CSV → array of objects keyed by header. Skips LinkedIn's "Notes:" preamble lines. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', q = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  // LinkedIn sometimes starts a file with "Notes:" and a blank line before the header row.
  let h = 0;
  if (/^notes:?$/i.test(rows[0]?.[0]?.trim() ?? '')) {
    while (h < rows.length && rows[h].some((x) => x.trim())) h++;   // the notes paragraph
    while (h < rows.length && !rows[h].some((x) => x.trim())) h++;  // blank line(s)
  }
  const header = (rows[h] ?? []).map((x) => x.trim());
  return rows.slice(h + 1).filter((r) => r.some((x) => x.trim()))
    .map((r) => Object.fromEntries(header.map((k, i) => [k, (r[i] ?? '').trim()])));
}

/** "Built X.\n• Did Y\n- Did Z" → ["Built X.", "Did Y", "Did Z"] */
export function toBullets(text: string): string[] {
  return text.split(/\r?\n|(?:^|\s)[•▪●◦]\s+|\s+-\s+(?=[A-Z])/).map((x) => x.replace(/^[-*•▪●◦]\s*/, '').trim())
    .filter((x) => x.length > 2);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** LinkedIn dates: "Jan 2026", "2026-01", "01/2026", "2026". */
function liDate(s?: string): string {
  if (!s) return '';
  let m = s.match(/^(\d{4})-(\d{1,2})/);
  if (m) return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
  m = s.match(/^(\d{1,2})\/(\d{4})$/);
  if (m) return `${MONTHS[Number(m[1]) - 1]} ${m[2]}`;
  return s.trim();
}

/** Parses LinkedIn's data export (the ZIP, or its CSVs keyed by file name). */
export function parseLinkedInExport(files: Map<string, Buffer | string>): ProfileFragment {
  const csv = (name: string) => {
    const key = [...files.keys()].find((k) => k.split('/').pop()!.toLowerCase() === name.toLowerCase());
    return key ? parseCsv(String(files.get(key))) : [];
  };
  const f: ProfileFragment = {};
  const [prof] = csv('Profile.csv');
  if (prof) {
    if (prof['First Name']) f.name = { first: prof['First Name'], last: prof['Last Name'] ?? '' };
    if (prof['Headline']) f.headline = prof['Headline'];
    if (prof['Geo Location']) f.location = prof['Geo Location'];
    const sites = (prof['Websites'] ?? '').match(/https?:\/\/[^\s,\]]+/g) ?? [];
    const gh = sites.find((u) => /github\.com/i.test(u));
    const other = sites.filter((u) => u !== gh);
    if (gh || other.length) f.links = { ...(gh ? { github: gh } : {}), ...(other[0] ? { portfolio: other[0] } : {}) };
    if (prof['Summary']) f.talking_points = [prof['Summary']];
  }
  const email = csv('Email Addresses.csv').find((r) => /yes/i.test(r['Primary'] ?? '')) ?? csv('Email Addresses.csv')[0];
  if (email?.['Email Address']) f.email = email['Email Address'];
  const phone = csv('PhoneNumbers.csv')[0];
  if (phone?.['Number']) f.phone = phone['Number'];

  const pos = csv('Positions.csv');
  if (pos.length) f.experience = pos.map((r) => ({
    org: r['Company Name'], title: r['Title'], location: r['Location'] || undefined,
    start: liDate(r['Started On']), end: liDate(r['Finished On']) || 'Present',
    bullets: toBullets(r['Description'] ?? ''),
  })).filter((x) => x.org && x.title);

  const edu = csv('Education.csv');
  if (edu.length) f.education = edu.filter((r) => r['School Name']).map((r) => {
    const deg = (r['Degree Name'] ?? '').replace(/\s+-\s+[A-Z][A-Za-z.]{0,6}(?=,|$)/, ''); // "Bachelor of Science - BS, EE" 
    const [degree, ...rest] = deg.split(/,|\s+in\s+|\s+-\s+/);
    const end = liDate(r['End Date']);
    return {
      school: r['School Name'], degree: (degree ?? '').trim(), major: rest.join(', ').trim(),
      start: liDate(r['Start Date']) || undefined,
      grad_month: end.split(' ').length > 1 ? end.split(' ')[0] : 'May', grad_year: Number(end.match(/\d{4}/)?.[0] ?? 0),
    };
  });

  const proj = csv('Projects.csv');
  if (proj.length) f.projects = proj.filter((r) => r['Title']).map((r) => ({
    name: r['Title'], link: r['Url'] || undefined, bullets: toBullets(r['Description'] ?? ''),
  }));

  const skills = csv('Skills.csv').map((r) => r['Name']).filter(Boolean);
  if (skills.length) f.skills = skills;
  return f;
}

// ---------- merge ----------

const norm = (s?: string) => (s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const sameBullet = (a: string, b: string) => {
  const x = norm(a), y = norm(b);
  return x === y || (x.length > 30 && (x.includes(y) || y.includes(x)));
};

const LANGUAGES = new Set(['c', 'c++', 'c#', 'python', 'java', 'javascript', 'typescript', 'go', 'rust', 'kotlin', 'swift',
  'verilog', 'systemverilog', 'vhdl', 'matlab', 'r', 'sql', 'bash', 'shell', 'assembly', 'arm assembly', 'scala', 'ruby',
  'php', 'html', 'css', 'lua', 'julia', 'haskell', 'ocaml', 'embedded c', 'cuda', 'chisel', 'tcl', 'perl', 'dart']);

/**
 * Adds what the fragment has and the profile lacks. Never overwrites or deletes.
 * Returns the merged profile plus a human list of every change.
 */
export function mergeFragment(profile: Profile, f: ProfileFragment): { profile: Profile; changes: string[] } {
  const p: Profile = structuredClone(profile);
  const changes: string[] = [];
  p.links ??= {};
  for (const k of ['linkedin', 'github', 'portfolio'] as const) {
    const v = f.links?.[k];
    if (v && !p.links[k]) { p.links[k] = v; changes.push(`Link: ${k} → ${v}`); }
  }
  if (f.phone && !p.phone) { p.phone = f.phone; changes.push(`Phone: ${f.phone}`); }
  if (f.location && !p.location) { p.location = f.location; changes.push(`Location: ${f.location}`); }

  for (const e of f.education ?? []) {
    if (!e.school) continue;
    const have = p.education.find((x) => norm(x.school) === norm(e.school) || norm(x.school).includes(norm(e.school)) || norm(e.school).includes(norm(x.school)));
    if (!have) { p.education.push(e); changes.push(`Education: ${e.school}`); continue; }
    if (e.coursework?.length) {
      const add = e.coursework.filter((c) => !(have.coursework ?? []).some((x) => norm(x) === norm(c)));
      if (add.length) { have.coursework = [...(have.coursework ?? []), ...add]; changes.push(`Coursework at ${have.school}: ${add.join(', ')}`); }
    }
  }

  for (const x of f.experience ?? []) {
    const have = p.experience.find((e) => norm(e.org) === norm(x.org) && (norm(e.title) === norm(x.title) || !x.title));
    if (!have) {
      p.experience.push({ ...x, bullets: [...x.bullets] });
      changes.push(`Experience: ${x.title} at ${x.org}${x.bullets.length ? ` (${x.bullets.length} bullets)` : ''}`);
      continue;
    }
    const add = x.bullets.filter((b) => !have.bullets.some((h) => sameBullet(h, b)));
    if (add.length) { have.bullets.push(...add); changes.push(`${have.org}: ${add.length} new bullet${add.length > 1 ? 's' : ''}`); }
    if (x.location && !have.location) have.location = x.location;
  }

  for (const x of f.projects ?? []) {
    const have = p.projects.find((e) => norm(e.name) === norm(x.name) || (x.link && e.link && norm(e.link) === norm(x.link)));
    if (!have) {
      if (!x.bullets.length) continue; // a project with nothing to say about it isn't useful on a resume
      p.projects.push({ ...x, bullets: [...x.bullets] });
      changes.push(`Project: ${x.name}${x.tech?.length ? ` (${x.tech.join(', ')})` : ''}`);
      continue;
    }
    const add = x.bullets.filter((b) => !have.bullets.some((h) => sameBullet(h, b)));
    if (add.length) { have.bullets.push(...add); changes.push(`${have.name}: ${add.length} new bullet${add.length > 1 ? 's' : ''}`); }
    if (x.link && !have.link) have.link = x.link;
    const tech = (x.tech ?? []).filter((t) => !(have.tech ?? []).some((h) => norm(h) === norm(t)));
    if (tech.length) have.tech = [...(have.tech ?? []), ...tech];
  }

  const known = new Set([...p.skills.languages, ...(p.skills.frameworks ?? []), ...(p.skills.tools ?? []),
    ...(p.skills.groups ?? []).flatMap((g) => g.items)].map(norm));
  const newSkills = [...new Set(f.skills ?? [])].filter((s) => s && !known.has(norm(s)));
  for (const s of newSkills) {
    if (LANGUAGES.has(s.toLowerCase())) p.skills.languages.push(s); else (p.skills.tools ??= []).push(s);
    known.add(norm(s));
  }
  if (newSkills.length) changes.push(`Skills: ${newSkills.join(', ')}`);

  for (const t of f.talking_points ?? []) {
    if (!(p.talking_points ?? []).some((x) => norm(x) === norm(t))) { (p.talking_points ??= []).push(t); changes.push(`Talking point: ${t.slice(0, 60)}${t.length > 60 ? '…' : ''}`); }
  }
  return { profile: p, changes };
}
