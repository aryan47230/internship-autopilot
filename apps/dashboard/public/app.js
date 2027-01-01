import { day, esc, group, matches, places, prose, SORTS, tally, time, when, posted, UNDATED } from './view.js';

const $ = (id) => document.getElementById(id);
const TABS = [['new', 'New'], ['saved', 'Saved'], ['applied', 'Applied'], ['skipped', 'Skipped'], ['all', 'All']];
const STATUS = { submitted: 'Applied', assessment: 'Assessment', interview: 'Interview', offer: 'Offer', rejected: 'Rejected', withdrawn: 'Withdrawn' };
const VISA = { offers: ['good', 'Offers sponsorship'], refuses: ['bad', 'No sponsorship'], citizens_only: ['bad', 'US citizens only'], clearance: ['bad', 'Needs clearance'] };
const SYSTEM = { greenhouse: 'Greenhouse', lever: 'Lever', ashby: 'Ashby', workday: 'Workday' };
const SOURCE = { ats_direct: 'the company’s own job board', github_intern: 'a GitHub internship list', github_newgrad_filtered: 'a GitHub new-grad list', intern_list: 'intern-list.com', manual: 'you' };
const FIELDS = ['q', 'place', 'posted', 'term', 'visa', 'sort'];
const PAGE = 60;

let jobs = [], byId = new Map(), etag = '', shown = [], limit = PAGE, open = null, checker = null, loaded = false, fitsKnown = false;
const f = { tab: 'new', cats: [], q: '', place: '', posted: '', term: '', visa: '', sort: 'new', curated: false };

// ---- Talking to the server
async function load() {
  const res = await fetch('/api/jobs', { headers: etag ? { 'if-none-match': etag } : {}, cache: 'no-store' });
  if (res.status === 304) return false;
  if (!res.ok) throw new Error('The dashboard could not read your jobs.');
  etag = res.headers.get('etag');
  const data = await res.json();
  jobs = data.jobs; fitsKnown = data.fits; byId = new Map(jobs.map((j) => [j.id, j])); loaded = true;
  return true;
}
async function send(id, action, value) {
  const res = await fetch(`/api/jobs/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, value }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'That did not save.');
}

// ---- Saved view: filters live in the address, so Back, reload and bookmarks keep them
function readUrl() {
  const [path, query = ''] = location.hash.replace(/^#\//, '').split('?');
  const p = new URLSearchParams(query);
  for (const k of FIELDS) f[k] = p.get(k) ?? (k === 'sort' ? 'new' : '');
  if (!SORTS[f.sort]) f.sort = 'new';
  f.tab = TABS.some(([t]) => t === p.get('tab')) ? p.get('tab') : 'new';
  f.cats = p.getAll('cat');
  f.curated = p.get('curated') === '1';
  open = Number(p.get('job')) || null;
  return path === 'applications' ? 'applications' : 'jobs';
}
function writeUrl(push = false) {
  const p = new URLSearchParams();
  if (f.tab !== 'new') p.set('tab', f.tab);
  for (const k of FIELDS) if (f[k] && !(k === 'sort' && f[k] === 'new')) p.set(k, f[k]);
  for (const c of f.cats) p.append('cat', c);
  if (f.curated) p.set('curated', '1');
  if (open) p.set('job', open);
  const url = `#/jobs${String(p) ? `?${p}` : ''}`;
  if (url !== location.hash) history[push ? 'pushState' : 'replaceState'](null, '', url);
}

// ---- Jobs list
const badge = (kind, text, title = '') => `<span class="tag ${kind}"${title ? ` title="${esc(title)}"` : ''}>${esc(text)}</span>`;
const fitTag = (j) => (j.fit == null ? '' : `<span class="fit ${j.fit >= 70 ? 'hi' : j.fit >= 50 ? 'mid' : ''}" title="Fit with your profile, 0 to 100"><b>${j.fit}</b> fit</span>`);
const visaTag = (j) => (VISA[j.visa] ? badge(...VISA[j.visa]) : j.limited ? badge('bad', 'Defense employer') : j.unread ? badge('warn', 'Visa not checked', 'Its description could not be read, so look for visa limits yourself') : '');
const inTab = (j) => (f.tab === 'all' ? true : f.tab === 'new' ? j.stage === 'new' && !j.closed : j.stage === f.tab);

const lines = (l) => `<ul>${l.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
const opened = new Set(); // rows whose "Why not curated" list is open, so a refresh doesn't shut it
const why = (j) => (j.blockers.length ? `<details class="whynot" data-why="${j.id}"${opened.has(j.id) ? ' open' : ''}><summary>Why not curated (${j.blockers.length})</summary>${lines([...j.blockers, ...j.checks])}</details>`
  : j.checks.length ? `<p class="checks">${esc(j.checks.join('. '))}</p>` : '');

function card(j) {
  const fresh = !j.undated && !j.dayOnly && Date.now() - posted(j) < 36e5;
  return `<div class="job${j.id === open ? ' on' : ''}"><button data-id="${j.id}" ${j.id === open ? 'aria-current="true"' : ''}>
    <span class="who"><span>${esc(j.company)}</span><time class="${fresh ? 'fresh' : ''}">${j.undated ? 'date not confirmed' : when(posted(j), new Date(), j.dayOnly)}</time></span>
    <strong>${esc(j.role)}</strong>
    <span class="where">${esc(j.location ?? 'Location not listed')}</span>
    <span class="tags">${j.curated ? badge('star', '✨ Curated', 'New, open to undergraduates, and nothing found that rules you out') : ''}${fitTag(j)}${badge('', j.category)}${visaTag(j)}${j.alerted ? badge('good', 'Alert sent') : ''}${j.closed ? badge('', 'Closed') : ''}${j.stage === 'applied' ? badge('good', STATUS[j.status]) : f.tab === 'all' && j.stage !== 'new' ? badge('', j.stage === 'saved' ? 'Saved' : 'Skipped') : ''}</span>
  </button>${why(j)}</div>`;
}

function options(id, first, counts, order) {
  const keys = [...counts.keys()].sort(order ?? ((a, b) => counts.get(b) - counts.get(a)));
  if (f[id] && !counts.has(f[id])) keys.unshift(f[id]);
  $(id).innerHTML = `<option value="">${first}</option>${keys.map((k) => `<option value="${esc(k)}">${esc(k)} (${counts.get(k) ?? 0})</option>`).join('')}`;
}

function drawJobs() {
  const now = new Date();
  const base = jobs.filter((j) => matches(j, f, now));
  const inCats = (j) => !f.cats.length || f.cats.includes(j.category);
  const tabs = tally(base.filter(inCats), (j) => (j.stage === 'new' && j.closed ? 'closed' : j.stage));
  $('tabs').innerHTML = TABS.map(([k, label]) => `<button data-tab="${k}" aria-pressed="${f.tab === k}">${label}<span>${k === 'all' ? base.filter(inCats).length : tabs.get(k) ?? 0}</span></button>`).join('');
  const here = base.filter(inTab), cats = tally(here, (j) => j.category);
  for (const c of f.cats) if (!cats.has(c)) cats.set(c, 0);
  $('chips').innerHTML = [...cats].sort((a, b) => b[1] - a[1]).map(([c, n]) => `<button data-cat="${esc(c)}" aria-pressed="${f.cats.includes(c)}">${esc(c)}<span>${n}</span></button>`).join('')
    + (f.cats.length || f.q || f.place || f.posted || f.term || f.visa || f.curated ? '<button class="clear" data-clear>Clear filters</button>' : '');
  const pool = jobs.filter((j) => inTab(j) && matches(j, { visa: f.visa, curated: f.curated }, now));
  options('place', 'Anywhere in the US', tally(pool, (j) => places(j.location)));
  options('term', 'Any term', tally(pool, (j) => j.terms));
  for (const k of FIELDS) if ($(k).value !== f[k] && document.activeElement !== $(k)) $(k).value = f[k];
  $('curated').checked = f.curated;
  $('curated-n').textContent = jobs.filter((j) => j.curated && inTab(j) && inCats(j) && matches(j, { ...f, curated: false }, now)).length;
  $('sort').querySelector('[value=fit]').disabled = !fitsKnown;

  shown = here.filter(inCats).sort(SORTS[f.sort]);
  const today = shown.filter((j) => group(j, now) === 'Today' || group(j, now) === 'In the last hour').length;
  $('sum').textContent = !loaded ? 'Loading your jobs…' : `${shown.length.toLocaleString()} ${shown.length === 1 ? 'job' : 'jobs'}${f.tab === 'new' && today ? `, ${today} posted today` : ''}`;
  const unread = f.tab === 'new' && !f.visa && !f.curated ? jobs.filter((j) => inTab(j) && inCats(j) && matches(j, { ...f, visa: 'unread' }, now)).length : 0;
  if (unread) $('sum').insertAdjacentHTML('beforeend', `. <button class="clear" data-unread>${unread.toLocaleString()} more not checked for visa limits</button>`);
  const at = shown.findIndex((j) => j.id === open);
  if (at >= limit) limit = Math.ceil((at + 1) / PAGE) * PAGE;
  let last = '', html = '';
  for (const j of shown.slice(0, limit)) {
    if (f.sort === 'new') { const g = group(j, now); if (g !== last) html += `<h2>${g}</h2>`; last = g; }
    html += card(j);
  }
  if (shown.length > limit) html += `<button class="more" data-more>Show ${Math.min(PAGE, shown.length - limit)} more</button>`;
  if (loaded && !shown.length) html = `<div class="empty"><strong>${f.tab === 'saved' ? 'Nothing saved yet' : f.tab === 'applied' ? 'No applications here' : f.curated ? 'No curated jobs right now' : 'No jobs here'}</strong><p>${f.tab === 'saved' ? 'Press Save on a job to keep it for later.' : f.curated ? 'New ones show up here after each scan. Clear the checkbox to see everything, with the reasons.' : 'Try another tab, or clear your filters.'}</p></div>`;
  if ($('list').innerHTML !== html) $('list').innerHTML = html;
  $('nav-count').textContent = jobs.filter((j) => j.stage === 'applied').length || '';
}

// ---- Details
function actions(j) {
  const apply = j.url ? `<a class="btn main" href="${esc(j.url)}" target="_blank" rel="noopener noreferrer">Open posting</a>` : '';
  if (j.stage === 'applied') return `${apply}<label class="pick">Status <select data-status>${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === j.status ? 'selected' : ''}>${v}</option>`).join('')}</select></label>`;
  return `${apply}<button class="btn" data-do="applied" title="Shortcut: a">I applied</button>
    <button class="btn" data-do="${j.stage === 'saved' ? 'new' : 'saved'}" title="Shortcut: s">${j.stage === 'saved' ? 'Remove from saved' : 'Save'}</button>
    <button class="btn quiet" data-do="${j.stage === 'skipped' ? 'new' : 'skipped'}" title="Shortcut: x">${j.stage === 'skipped' ? 'Bring back' : 'Skip'}</button>`;
}
let ask = 0;
async function drawDetail(focus = false) {
  const j = byId.get(open), box = $('detail'), n = ++ask;
  document.body.classList.toggle('reading', !!j);
  if (!j) { box.innerHTML = `<div class="empty"><strong>Pick a job</strong><p>Its description, fit and visa details show up here.</p><p class="keys"><kbd>j</kbd> <kbd>k</kbd> move &nbsp; <kbd>s</kbd> save &nbsp; <kbd>x</kbd> skip &nbsp; <kbd>a</kbd> applied &nbsp; <kbd>o</kbd> open posting</p></div>`; return; }
  const ready = checker?.resumes.includes(j.track);
  const head = `<button class="back" data-back>Back to the list</button>
    <p class="who">${esc(j.company)}</p><h1>${esc(j.role)}</h1>
    <p class="facts">${[j.location ?? 'Location not listed', j.terms.join(', '), j.undated ? UNDATED : `Posted ${when(posted(j), new Date(), j.dayOnly)}`, SYSTEM[j.platform]].filter(Boolean).map((x) => `<span>${esc(x)}</span>`).join('')}</p>
    <div class="actions">${actions(j)}</div>
    <p class="resume">${ready ? `Use your <a href="/resume/${j.track}" target="_blank">${j.track} resume</a>.` : `Best with a ${esc(j.track)} resume. You haven’t added one to v2 yet.`}</p>
    ${j.curated ? `<section class="cur yes"><h3>✨ Specially curated</h3><p>New, open to undergraduates, and nothing in the posting rules you out.</p>${j.checks.length ? lines(j.checks) : ''}</section>` : j.blockers.length ? `<section class="cur"><h3>Why not curated</h3>${lines([...j.blockers, ...j.checks])}</section>` : ''}`;
  if (box.dataset.id !== String(j.id)) { box.dataset.id = j.id; box.scrollTop = 0; box.innerHTML = `${head}<div id="more"><p class="muted">Loading the details…</p></div>`; }
  else { const more = $('more')?.innerHTML ?? ''; box.innerHTML = `${head}<div id="more">${more}</div>`; }
  if (focus) box.focus({ preventScroll: true });
  const res = await fetch(`/api/jobs/${j.id}`).catch(() => null);
  if (n !== ask) return; // a newer job was picked while this one loaded
  if (!res?.ok) { $('more').innerHTML = '<p class="muted">Couldn’t load the details. Is the dashboard still running?</p>'; return; }
  const d = await res.json();
  $('more').innerHTML = `
    ${VISA[j.visa] || d.quote ? `<section class="visa ${VISA[j.visa]?.[0] ?? ''}"><h3>${VISA[j.visa]?.[1] ?? 'About visas'}</h3>${d.quote ? `<blockquote>${esc(d.quote)}</blockquote>` : ''}</section>` : d.description ? '<p class="muted">The posting doesn’t mention visa sponsorship.</p>' : ''}
    ${d.fit ? `<section class="why"><h3>Why the fit is ${d.fit.score}</h3>
      ${d.description ? `${d.fit.matched.length ? `<p class="skills"><span>You have</span>${d.fit.matched.map((s) => badge('good', s)).join('')}</p>` : ''}${d.fit.missing.length ? `<p class="skills"><span>Not on your profile</span>${d.fit.missing.map((s) => badge('', s)).join('')}</p>` : ''}` : '<p class="muted">Based on the title only, because this source has no description.</p>'}
      <details><summary>See the scoring</summary><table>${d.fit.buckets.map((b) => `<tr><th scope="row">${esc(b.label)}</th><td class="num">${b.points}/${b.max}</td><td>${esc(b.evidence.join(', '))}</td></tr>`).join('')}</table></details></section>` : ''}
    ${d.history.length ? `<section><h3>History</h3><ol class="history">${d.history.map((h) => `<li><b>${esc(STATUS[h.to_status] ?? 'New match')}</b> <time>${when(time(h.at))}</time>${h.note ? `<p>${esc(h.note)}</p>` : ''}</li>`).join('')}</ol></section>` : ''}
    <section class="jd"><h3>Description</h3>${prose(d.description) || `<p class="muted">This source doesn’t include the description.${j.url ? ' Open the posting to read it.' : ''}</p>`}</section>
    ${d.sources.length ? `<p class="muted">Found through ${d.sources.map((s) => esc(SOURCE[s.source] ?? s.source)).join(' and ')} ${when(time(d.sources[0].seen_at))}.</p>` : ''}`;
}

function pick(id, { push = true, focus = false } = {}) {
  open = id; writeUrl(push); drawJobs(); drawDetail(focus);
  document.querySelector('.job.on')?.scrollIntoView({ block: 'nearest' });
}
const step = (by) => { const at = shown.findIndex((j) => j.id === open); const next = shown[at < 0 ? 0 : Math.max(0, Math.min(shown.length - 1, at + by))]; if (next) pick(next.id, { push: false }); };

// ---- Deciding, with undo
let hide;
function toast(text, undo) {
  clearTimeout(hide);
  const t = $('toast');
  t.innerHTML = `<span>${esc(text)}</span>${undo ? '<button>Undo</button>' : ''}`;
  t.hidden = false;
  if (undo) t.querySelector('button').onclick = () => { t.hidden = true; undo(); };
  hide = setTimeout(() => { t.hidden = true; }, 8000);
}
async function change(id, text, action, value, back) {
  const at = shown.findIndex((j) => j.id === id), next = shown[at + 1] ?? shown[at - 1];
  try { await send(id, action, value); await load(); }
  catch (e) { toast(e.message); return; }
  const gone = open === id && f.tab !== 'all' && !inTab(byId.get(id) ?? {});
  if (gone) open = matchMedia('(max-width: 899px)').matches ? null : next?.id ?? null;
  draw();
  if (text) toast(text, back && (async () => { await change(id, '', ...back); if (gone) { open = id; draw(); } }));
}
function decide(id, to) {
  const j = byId.get(id);
  if (!j || (j.stage === 'applied')) return;
  if (to === 'applied') return change(id, `Marked ${j.company} as applied`, 'status', 'submitted', ['undo-status']);
  const text = { saved: `Saved ${j.company}`, skipped: `Skipped ${j.company}`, new: `Moved ${j.company} back to New` }[to];
  return change(id, text, 'triage', to, ['triage', j.stage]);
}
const setStatus = (id, value) => change(id, `${byId.get(id).company}: ${STATUS[value]}`, 'status', value, ['undo-status']);

// ---- Applications page
function drawApplications() {
  const mine = jobs.filter((j) => j.stage === 'applied').sort((a, b) => (b.appliedAt ?? '').localeCompare(a.appliedAt ?? ''));
  const n = tally(mine, (j) => j.status);
  $('applications').innerHTML = `<h1>Applications</h1>
    <dl class="totals">${Object.entries(STATUS).filter(([k]) => n.get(k)).map(([k, v]) => `<div><dt>${v}</dt><dd>${n.get(k)}</dd></div>`).join('')}</dl>
    ${mine.length ? `<table class="track"><thead><tr><th>Company</th><th>Role</th><th>Applied</th><th>Status</th></tr></thead><tbody>${mine.map((j) => `<tr>
      <td data-l="Company"><b>${esc(j.company)}</b></td><td data-l="Role"><a href="#/jobs?tab=applied&job=${j.id}">${esc(j.role)}</a><small>${esc(j.location ?? '')}</small></td>
      <td data-l="Applied">${j.appliedAt ? when(/ 00:00:00$/.test(j.appliedAt) ? day(j.appliedAt) : time(j.appliedAt), new Date(), true) : 'Not recorded'}</td>
      <td data-l="Status"><select data-row="${j.id}" aria-label="Status for ${esc(j.company)}" class="s-${j.status}">${Object.entries(STATUS).map(([k, v]) => `<option value="${k}" ${k === j.status ? 'selected' : ''}>${v}</option>`).join('')}</select></td></tr>`).join('')}</tbody></table>`
    : '<div class="empty"><strong>No applications yet</strong><p>Press “I applied” on a job after you send it.</p></div>'}`;
}

// ---- Checker status
async function loadChecker() {
  try { checker = await (await fetch('/api/checker', { cache: 'no-store' })).json(); } catch { checker = null; }
  const c = checker;
  $('checker').className = `checker ${c?.on ? 'live' : 'off'}`;
  $('checker-label').textContent = !c ? 'Dashboard stopped' : c.on ? 'Checking for jobs' : 'Not checking for jobs';
  $('checker-info').innerHTML = !c ? '<p>This page can’t reach the dashboard. Start it again with:</p><code>npm run dashboard</code>' : c.on
    ? `<p>Watching <b>${c.boards.toLocaleString()}</b> job boards, <b>${c.hot.toLocaleString()}</b> of them every minute.${c.unread ? ` ${c.unread.toLocaleString()} still to read for the first time.` : ''}</p><p>${c.alertsToday} ${c.alertsToday === 1 ? 'alert' : 'alerts'} sent in the last 24 hours.</p>`
    : `<p>New jobs only appear while the checker runs. In the v2 folder, run:</p><code>npm run poller</code>${c.last ? `<p>Last check ${when(time(c.last))}.</p>` : ''}`;
}

// ---- Wiring
function draw() {
  const page = readPage();
  $('jobs').hidden = page !== 'jobs'; $('applications').hidden = page !== 'applications';
  $('nav-jobs').toggleAttribute('aria-current', page === 'jobs'); $('nav-applications').toggleAttribute('aria-current', page === 'applications');
  if (page === 'jobs') { writeUrl(); drawJobs(); drawDetail(); } else { document.body.classList.remove('reading'); drawJobs(); drawApplications(); }
}
const readPage = () => (location.hash.startsWith('#/applications') ? 'applications' : 'jobs');
const refilter = () => { limit = PAGE; writeUrl(); drawJobs(); $('list').parentElement.scrollTop = 0; };

$('tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { f.tab = b.dataset.tab; open = null; refilter(); drawDetail(); } };
$('chips').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if ('unread' in b.dataset) { f.visa = 'unread'; $('visa').value = f.visa; }
  if ('clear' in b.dataset) { Object.assign(f, { cats: [], q: '', place: '', posted: '', term: '', visa: '', curated: false }); for (const k of FIELDS) $(k).value = f[k]; }
  else f.cats = f.cats.includes(b.dataset.cat) ? f.cats.filter((c) => c !== b.dataset.cat) : [...f.cats, b.dataset.cat];
  refilter();
};
$('curated').onchange = () => { f.curated = $('curated').checked; refilter(); };
$('list').addEventListener('toggle', (e) => { const id = Number(e.target.dataset?.why); if (id) opened[e.target.open ? 'add' : 'delete'](id); }, true);
for (const k of FIELDS) $(k).addEventListener(k === 'q' ? 'input' : 'change', () => { f[k] = $(k).value.trim(); refilter(); });
$('list').onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) pick(Number(b.dataset.id), { focus: true }); else if (e.target.closest('[data-more]')) { limit += PAGE; drawJobs(); } };
$('detail').onclick = (e) => { const b = e.target.closest('[data-do]'); if (b) decide(open, b.dataset.do); else if (e.target.closest('[data-back]')) { const id = open; open = null; writeUrl(); drawJobs(); drawDetail(); document.querySelector(`[data-id="${id}"]`)?.focus(); } };
$('detail').onchange = (e) => { if (e.target.matches('[data-status]')) setStatus(open, e.target.value); };
$('applications').onchange = (e) => { if (e.target.dataset.row) setStatus(Number(e.target.dataset.row), e.target.value); };
document.onclick = (e) => { if (!e.target.closest('#checker')) $('checker').open = false; };
document.onkeydown = (e) => {
  if (e.key === 'Escape') { $('checker').open = false; if (document.activeElement === $('q')) $('q').blur(); else if (open && document.body.classList.contains('reading')) $('detail').querySelector('[data-back]')?.click(); return; }
  if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || readPage() !== 'jobs') return;
  const go = { j: () => step(1), k: () => step(-1), s: () => decide(open, byId.get(open)?.stage === 'saved' ? 'new' : 'saved'), x: () => decide(open, byId.get(open)?.stage === 'skipped' ? 'new' : 'skipped'), a: () => decide(open, 'applied'), o: () => $('detail').querySelector('a.main')?.click(), '/': () => $('q').focus() }[e.key];
  if (go) { e.preventDefault(); go(); }
};
addEventListener('hashchange', () => { if (readUrl() === 'jobs') for (const k of FIELDS) $(k).value = f[k]; draw(); });
addEventListener('popstate', () => { readUrl(); draw(); });

readUrl(); draw();
await Promise.all([loadChecker(), load().catch((e) => toast(e.message))]);
for (const k of FIELDS) $(k).value = f[k];
if (!open && readPage() === 'jobs' && matchMedia('(min-width: 900px)').matches) { drawJobs(); open = shown[0]?.id ?? null; }
draw();
setInterval(async () => {
  if (document.hidden) return;
  await loadChecker();
  try { if (await load()) { if (readPage() === 'jobs') drawJobs(); else if (!document.activeElement?.matches('select')) drawApplications(); } } catch { /* the status pill says it stopped */ }
}, 20_000);
