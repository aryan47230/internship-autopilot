// Pure helpers: dates, grouping, filtering and safe HTML. No page access, so they can be tested on their own.
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const time = (s) => new Date(`${s.replace(' ', 'T')}Z`);
/** Many sources give only a day. Keep that day as written, instead of shifting it by the time zone. */
export const day = (s) => { const [y, m, d] = s.slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
export const posted = (j) => (j.posted ? (j.dayOnly ? day(j.posted) : time(j.posted)) : time(j.found));

const date = (d, now) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
const daysApart = (d, now) => Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
export function when(d, now = new Date(), dayOnly = false) {
  const m = Math.round((now - d) / 6e4), n = daysApart(d, now);
  if (!dayOnly) { if (m < 1) return 'just now'; if (m < 60) return `${m} min ago`; if (m < 720) return `${Math.round(m / 60)} h ago`; }
  return n <= 0 ? 'today' : n === 1 ? 'yesterday' : n < 7 ? `${n} days ago` : date(d, now);
}
/** intern-list.com's dates can't be trusted, so its jobs never count as new and come last. */
export const UNDATED = 'Posting date not confirmed';
export function group(j, now = new Date()) {
  if (j.undated) return UNDATED;
  const d = posted(j);
  if (!j.dayOnly && now - d < 36e5) return 'In the last hour';
  const n = daysApart(d, now);
  return n <= 0 ? 'Today' : n === 1 ? 'Yesterday' : n < 7 ? 'Earlier this week' : n < 30 ? 'In the last 30 days' : 'Older';
}

const NAMES = { Alabama: 'AL', Arizona: 'AZ', California: 'CA', Colorado: 'CO', Connecticut: 'CT', Delaware: 'DE', Florida: 'FL', Georgia: 'GA', Idaho: 'ID', Illinois: 'IL', Indiana: 'IN', Iowa: 'IA', Kansas: 'KS', Kentucky: 'KY', Louisiana: 'LA', Maryland: 'MD', Massachusetts: 'MA', Michigan: 'MI', Minnesota: 'MN', Missouri: 'MO', Nebraska: 'NE', Nevada: 'NV', 'New Hampshire': 'NH', 'New Jersey': 'NJ', 'New Mexico': 'NM', 'New York': 'NY', 'North Carolina': 'NC', Ohio: 'OH', Oklahoma: 'OK', Oregon: 'OR', Pennsylvania: 'PA', 'Rhode Island': 'RI', 'South Carolina': 'SC', Tennessee: 'TN', Texas: 'TX', Utah: 'UT', Virginia: 'VA', Washington: 'WA', Wisconsin: 'WI' };
const CODES = new Set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' '));
/** States a location names, plus "Remote". */
export function places(location) {
  const out = new Set(), l = location ?? '';
  if (/\bremote\b/i.test(l)) out.add('Remote');
  for (const m of l.matchAll(/\b[A-Z]{2}\b/g)) if (CODES.has(m[0])) out.add(m[0]);
  for (const part of l.split(/[,;|/]| - /)) { const c = NAMES[part.trim()]; if (c) out.add(c); }
  return [...out];
}

/** Everything but the tab and the role type, so their counts can show what a click would give. */
export function matches(j, f, now = new Date()) {
  if (f.curated && !j.curated) return false;
  // Jobs with visa limits, and ones nobody could check yet, stay out unless you ask for them.
  if (j.stage === 'new' && ((j.limited && f.visa !== 'all') || (j.unread && f.visa !== 'all' && f.visa !== 'unread'))) return false;
  if (f.visa === 'unread' && !(j.unread && !j.limited)) return false;
  if (f.visa === 'offers' && j.visa !== 'offers') return false;
  if (f.place && !places(j.location).includes(f.place)) return false;
  if (f.term && !j.terms.includes(f.term)) return false;
  if (f.posted && j.undated) return false;
  if (f.posted && now - posted(j) > f.posted * 864e5 + (j.dayOnly ? 864e5 : 0)) return false;
  if (f.q) { const hay = `${j.company} ${j.role} ${j.location ?? ''}`.toLowerCase(); if (!f.q.toLowerCase().split(/\s+/).every((w) => hay.includes(w))) return false; }
  return true;
}
export const SORTS = {
  new: (a, b) => !!a.undated - !!b.undated || posted(b) - posted(a) || b.id - a.id,
  fit: (a, b) => (b.fit ?? -1) - (a.fit ?? -1) || posted(b) - posted(a),
  company: (a, b) => a.company.localeCompare(b.company) || posted(b) - posted(a),
};
export const tally = (rows, key) => { const n = new Map(); for (const r of rows) for (const k of [key(r)].flat()) n.set(k, (n.get(k) ?? 0) + 1); return n; };

/** A job description as paragraphs and lists, from plain text. */
export function prose(text) {
  const out = []; let items = [];
  const flush = () => { if (items.length) out.push(`<ul>${items.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>`); items = []; };
  for (const raw of (text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line || /^[•·*\-–:>\s\d]*$/.test(line)) continue;
    const bullet = /^[•·*▪●–-]\s+(.*)/.exec(line);
    if (bullet) { items.push(bullet[1]); continue; }
    flush();
    out.push(line.length < 70 && !/[.;,]$/.test(line) ? `<h4>${esc(line.replace(/:$/, ''))}</h4>` : `<p>${esc(line)}</p>`);
  }
  flush();
  return out.join('');
}
