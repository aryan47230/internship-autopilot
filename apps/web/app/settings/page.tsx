import { requireAuth } from '@/lib/auth';
import { appsScriptSource } from '@autopilot/core/sheets';
import { addBoard, saveResumeAi, saveSearch, saveSettings, saveSheetsUrl, setSourceTier, syncSheetNow } from '@/lib/actions';
import { aiConfig, DEFAULT_MODELS, PROVIDER_LABELS, PROVIDERS } from '@autopilot/core/resume-ai';
import { prefsFrom } from '@autopilot/core/eligibility';
import { FIT_LABELS, fitWeightsFrom } from '@autopilot/core/fit';
import { sortWeightsFrom } from '@autopilot/core/quality';
import { CATEGORIES, CATEGORY_LABELS, categoryInterestFrom } from '@autopilot/core/category';
import { CopyButton } from '../review/[id]/copy';
import { db } from '@/lib/db';
import { ago } from '@/lib/format';
import { PageHeader } from '../ui';

export default async function Settings() {
  await requireAuth();
  const { rows: [s] } = await db().query(`select * from settings`);
  const { rows: sources } = await db().query(`select s.*, (select error from ingest_runs r where r.source = s.id order by started_at desc limit 1) as last_error,
      (select count(*)::int from jobs where s.id = any(all_sources) and first_seen_anywhere > now() - interval '24 hours') as new24
      from sources s order by coalesce(user_tier, default_tier), id`);
  const { rows: boards } = await db().query(`select * from watch_boards order by added_by, ats, board`);
  const prefs = prefsFrom(s.search_prefs);
  const fit = fitWeightsFrom(s.fit_weights);
  const sort = sortWeightsFrom(s.sort_weights);
  const interest = categoryInterestFrom(s.search_prefs?.category_interest);
  const fitSum = (['skills', 'experience', 'responsibilities', 'education', 'domain', 'logistics'] as const).reduce((a, k) => a + fit[k], 0);
  const ai = aiConfig(s.resume_ai);
  const ollama = await ollamaStatus(ai.ollamaUrl);
  const TERMS = ['Spring 2027', 'Summer 2027', 'Fall 2027', 'Winter 2027', 'Spring 2028', 'Summer 2028'];
  return (
    <div className="space-y-6">
      <PageHeader title="Settings" />
      <nav className="-mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-zinc-500">
        {[['search', 'Job search'], ['ranking', 'Ranking'], ['resume-ai', 'Resume AI'], ['picks', 'Daily picks'], ['limits', 'Submission limits'], ['sheets', 'Google Sheets'], ['sources', 'Sources'], ['boards', 'Career boards']].map(([id, l]) =>
          <a key={id} href={`#${id}`} className="hover:text-zinc-900 dark:hover:text-zinc-100">{l}</a>)}
      </nav>
      <form action={saveSearch} className="panel space-y-6 p-5 text-sm" id="search">
        <section className="space-y-2">
          <h2 className="font-semibold">Job search</h2>
          <fieldset className="flex flex-wrap items-center gap-3"><legend className="mb-1 text-xs text-zinc-500">Terms you'll take</legend>
            {TERMS.map((t) => <label key={t} className="flex items-center gap-1"><input type="checkbox" name="terms" value={t} defaultChecked={prefs.terms.includes(t)} />{t}</label>)}
            <input name="extra_terms" placeholder="Other, e.g. Fall 2028" defaultValue={prefs.terms.filter((t) => !TERMS.includes(t)).join(', ')} className="input w-44" />
          </fieldset>
          <label className="flex items-center gap-1"><input type="checkbox" name="keep_unknown_term" defaultChecked={prefs.keep_unknown_term} />Keep jobs that don't say which term (most company boards don't). They get a "term not stated" tag.</label>
          <fieldset className="flex flex-wrap items-center gap-3"><legend className="mb-1 text-xs text-zinc-500">Fields</legend>
            <label className="flex items-center gap-1"><input type="checkbox" name="fields" value="cs" defaultChecked={prefs.fields.includes('cs')} />Computer science (SWE, security, infra)</label>
            <label className="flex items-center gap-1"><input type="checkbox" name="fields" value="ece" defaultChecked={prefs.fields.includes('ece')} />ECE (hardware, RF, embedded, robotics)</label>
            <label className="flex items-center gap-1"><input type="checkbox" name="fields" value="ds" defaultChecked={prefs.fields.includes('ds')} />Data science / AI / ML</label>
          </fieldset>
          <label className="flex items-center gap-1"><input type="checkbox" name="exclude_grad_only" defaultChecked={prefs.exclude_grad_only} />Hide roles open only to Master's or PhD students (bachelor's level only)</label>
          <div className="flex flex-wrap gap-4">
            <label>Roles that say "no visa sponsorship"
              <select name="no_sponsorship" defaultValue={prefs.no_sponsorship} className="input">
                <option value="flag">Keep them, flagged 🛂 (small logistics penalty)</option><option value="hide">Hide them</option>
              </select></label>
            <label>US-citizen / clearance-only roles
              <select name="citizenship_only" defaultValue={prefs.citizenship_only} className="input">
                <option value="flag">Keep them, flagged 🇺🇸</option><option value="hide">Hide them</option>
              </select></label>
          </div>
          <p className="text-xs text-zinc-500">Sponsorship flags only apply when Profile → work_authorization says you need sponsorship now or in the future.</p>
        </section>

        <section className="space-y-2 border-t border-zinc-100 pt-5 dark:border-zinc-800" id="ranking">
          <h2 className="font-semibold">Ranking weights</h2>
          <p className="text-xs text-zinc-500">Fit score: how well a job matches your Profile and resume, 0–100. Points per bucket (now {fitSum} total; they're scaled to 100, so only the proportions matter). The daily AI review uses the same weights.</p>
          <div className="grid gap-2 sm:grid-cols-4">
            {(Object.keys(FIT_LABELS) as (keyof typeof FIT_LABELS)[]).map((k) => (
              <label key={k}>{FIT_LABELS[k]}<input name={`fit_${k}`} type="number" min={0} max={100} step={1} defaultValue={fit[k]} className="input" /></label>))}
          </div>
          <p className="text-xs text-zinc-500">Best match (Jobs page sort and daily picks), in %: fit vs. source quality, freshness and low competition.</p>
          <div className="grid gap-2 sm:grid-cols-4">
            {(['fit', 'quality', 'freshness', 'competition'] as const).map((k) => (
              <label key={k}>{k[0].toUpperCase() + k.slice(1)}<input name={`sort_${k}`} type="number" min={0} max={100} step={5} defaultValue={Math.round(sort[k] * 100)} className="input" /></label>))}
          </div>
          <p className="text-xs text-zinc-500">How much you want each kind of role, 0–100. Half of a category's match comes from this, half from how much your Profile shows that kind of work. It counts for a quarter of the fit used by Best match, and orders the categories on the Jobs page.</p>
          <div className="grid gap-2 sm:grid-cols-5">
            {CATEGORIES.map((c) => (
              <label key={c}>{CATEGORY_LABELS[c]}<input name={`cat_${c}`} type="number" min={0} max={100} step={10} defaultValue={interest[c]} className="input" /></label>))}
          </div>
        </section>

        <section className="space-y-2 border-t border-zinc-100 pt-5 dark:border-zinc-800" id="picks">
          <h2 className="font-semibold">Daily picks</h2>
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex items-center gap-1"><input type="checkbox" name="picks_enabled" defaultChecked={s.picks_enabled} />Run every day</label>
            <label>After (hour, 0–23)<input name="picks_hour" type="number" min={0} max={23} defaultValue={s.picks_hour} className="input w-20" /></label>
            <label>Time zone<input name="picks_tz" defaultValue={s.picks_tz} className="input w-44" /></label>
            <label>How many<input name="picks_count" type="number" min={1} max={25} defaultValue={s.picks_count} className="input w-20" /></label>
            <label className="flex items-center gap-1"><input type="checkbox" name="picks_email" defaultChecked={s.picks_email} />Email them to me (needs the Google Sheets tracker below)</label>
          </div>
          <p className="text-xs text-zinc-500">Each pick gets the weighted fit breakdown. With <code>ANTHROPIC_API_KEY</code> set, Claude also reviews it, drafts a cover letter and lists resume edits (about a cent per pick with the default model).
            {s.sheets_webhook_url && (s.sheets_script_version ?? 1) < 2 && <span className="text-amber-700"> Your Sheets script is the old version: copy the script below again and redeploy it (Deploy → Manage deployments → edit → New version) to get the Daily Picks tab and the email.</span>}</p>
        </section>
        <button className="btn-primary">Save and rescore</button>
      </form>

      <form action={saveResumeAi} className="panel space-y-3 p-5 text-sm" id="resume-ai">
        <h2 className="font-semibold">Resume AI</h2>
        <p className="text-xs text-zinc-500">Which AI tailors your resumes (Resumes page, Tailor resume, and application packets). Every option may use only
          your own resumes, Profile and master resume bank. With the free models, each bullet must cite the lines it rewrites, and any bullet with a number,
          tool or claim that isn't in those lines is thrown out and replaced by your own wording. You also get the ATS keyword match, gaps and questions under "What changed".</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label>Provider
            <select name="provider" defaultValue={s.resume_ai?.provider ?? ''} className="input">
              <option value="">Automatic ({PROVIDER_LABELS[ai.provider]})</option>
              {PROVIDERS.map((p) => <option key={p} value={p}>{PROVIDER_LABELS[p]}</option>)}
            </select></label>
          <label>Model <span className="text-zinc-400">(empty = default)</span>
            <input name="model" list="resume-ai-models" defaultValue={s.resume_ai?.model ?? ''} placeholder={ai.model || 'default'} className="input" /></label>
          <label>Ollama address
            <input name="ollama_url" defaultValue={s.resume_ai?.ollama_url ?? ''} placeholder={ai.ollamaUrl} className="input" /></label>
          <datalist id="resume-ai-models">
            {[...new Set([...ollama.models, DEFAULT_MODELS.ollama, 'qwen3:14b', 'llama3.1:8b', 'gemma3:12b', DEFAULT_MODELS.groq, 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', DEFAULT_MODELS.gemini])]
              .map((m) => <option key={m} value={m} />)}
          </datalist>
        </div>
        <ul className="space-y-0.5 text-xs">
          <li>Now using: <b>{PROVIDER_LABELS[ai.provider]}</b>{ai.model && ai.provider !== 'chat' && ai.provider !== 'off' ? <> · <code>{ai.model}</code></> : null}</li>
          <li>Ollama: {ollama.ok
            ? <span className="text-emerald-700">running at {ai.ollamaUrl}, {ollama.models.length} model{ollama.models.length === 1 ? '' : 's'} installed{ollama.models.length ? ` (${ollama.models.slice(0, 6).join(', ')})` : ''}</span>
            : <span className="text-zinc-500">not reachable at {ai.ollamaUrl}</span>}
            {ai.provider === 'ollama' && ollama.ok && !ollama.models.some((m) => m === ai.model || m === `${ai.model}:latest`) && <span className="text-amber-700"> · "{ai.model}" isn't installed: run <code>ollama pull {ai.model}</code></span>}</li>
          <li>Groq key (<code>GROQ_API_KEY</code>): {process.env.GROQ_API_KEY ? 'set' : 'not set'} · Gemini key (<code>GEMINI_API_KEY</code>): {process.env.GEMINI_API_KEY ? 'set' : 'not set'} · Claude key (<code>ANTHROPIC_API_KEY</code>): {process.env.ANTHROPIC_API_KEY ? 'set' : 'not set'}</li>
        </ul>
        <details className="text-xs text-zinc-600 dark:text-zinc-400">
          <summary className="cursor-pointer">Set up a free model</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">
            <li><b>Ollama (on this computer, private, no limits):</b> install it from <a className="underline" href="https://ollama.com/download" target="_blank" rel="noreferrer">ollama.com/download</a>, then in a terminal run <code>ollama pull {DEFAULT_MODELS.ollama}</code>.
              About 5 GB; a resume takes about a minute with a GPU and several minutes without one. With 16 GB+ of GPU memory, <code>qwen3:14b</code> writes better.
              If the app runs in Docker, set the address to <code>http://host.docker.internal:11434</code>.</li>
            <li><b>Groq (free tier, fast):</b> make a key at <a className="underline" href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com/keys</a> and put <code>GROQ_API_KEY=...</code> in <code>.env</code>, then restart the app.</li>
            <li><b>Gemini (free tier):</b> make a key at <a className="underline" href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">aistudio.google.com/apikey</a> and put <code>GEMINI_API_KEY=...</code> in <code>.env</code>, then restart the app. Free-tier prompts may be used by Google to improve its models.</li>
          </ol>
        </details>
        <button className="btn">Save</button>
      </form>

      <form action={saveSettings} className="panel grid gap-3 p-5 text-sm sm:grid-cols-5" id="limits">
        <h2 className="font-semibold sm:col-span-5">Submission limits (hard caps: 25/day, 3/hour per ATS, 30 s minimum gap)</h2>
        <label>Max per day<input name="max_per_day" type="number" defaultValue={s.max_per_day} max={25} className="input" /></label>
        <label>Max per hour per ATS<input name="max_per_hour_per_domain" type="number" defaultValue={s.max_per_hour_per_domain} max={3} className="input" /></label>
        <label>Min gap (s)<input name="min_gap_seconds" type="number" defaultValue={s.min_gap_seconds} min={30} className="input" /></label>
        <label>Max gap (s)<input name="max_gap_seconds" type="number" defaultValue={s.max_gap_seconds} className="input" /></label>
        <label>Target season year<input name="target_season" defaultValue={s.target_season} className="input" /></label>
        <div className="self-end"><button className="btn">Save</button></div>
      </form>

      <section className="panel space-y-2 p-5 text-sm" id="sheets">
        <h2 className="font-semibold">Google Sheets tracker</h2>
        {s.sheets_url
          ? <p>Your sheet: <a className="underline" href={s.sheets_url} target="_blank" rel="noreferrer">Internship Autopilot</a> · updates within a minute of any change ·
              last sync {s.sheets_synced_at ? ago(s.sheets_synced_at) : 'never'}{s.sheets_error && <span className="text-red-600"> · {s.sheets_error}</span>}</p>
          : <p className="text-zinc-500">Not set up yet. One time, about 2 minutes, all in your browser. The app then creates the spreadsheet in your Google Drive and keeps every application in it up to date. Job links you paste into its <b>Manual Add</b> tab get imported.</p>}
        {s.sheets_webhook_url && !s.sheets_url && <p>{s.sheets_error ? <span className="text-red-600">Last try failed: {s.sheets_error}</span> : 'Connecting... refresh in a minute.'}</p>}
        <details open={!s.sheets_webhook_url}>
          <summary className="cursor-pointer">{s.sheets_webhook_url ? 'Setup steps' : 'Set it up'}</summary>
          <ol className="ml-5 mt-2 list-decimal space-y-1">
            <li>Open <a className="underline" href="https://script.google.com/home/projects/create" target="_blank" rel="noreferrer">script.google.com → New project</a> (signed in to the Google account that should own the sheet).</li>
            <li>Delete what's in the editor, then paste this script: <CopyButton text={appsScriptSource(s.sheets_secret)} /></li>
            <li>Click <b>Deploy → New deployment</b>, gear icon → <b>Web app</b>. Set <b>Execute as: Me</b> and <b>Who has access: Anyone</b>, then <b>Deploy</b> and allow access when Google asks.</li>
            <li>Copy the <b>Web app URL</b> (ends in <code>/exec</code>) and paste it here:</li>
          </ol>
          <form action={saveSheetsUrl} className="mt-2 flex flex-wrap gap-2">
            <input name="url" defaultValue={s.sheets_webhook_url ?? ''} placeholder="https://script.google.com/macros/s/.../exec" className="input w-[28rem] max-w-full" />
            <button className="btn">Save</button>
          </form>
          <p className="mt-1 text-xs text-zinc-500">The script only accepts updates carrying your private key, which is already inside it. "Anyone" lets the app reach it without a Google login; it can't read your Drive.</p>
        </details>
        {s.sheets_webhook_url && <form action={syncSheetNow}><button className="btn">Sync now</button></form>}
      </section>

      <section className="panel overflow-x-auto p-5 text-sm" id="sources">
        <h2 className="font-semibold">Sources</h2>
        <p className="mb-2 text-zinc-500">Where jobs come from. Set your own tier to promote or demote a source (1 is best).</p>
        <table className="w-full"><thead><tr><th>Source</th><th>Default tier</th><th>Your tier</th><th>Last ingest</th><th>New (24h)</th><th>Jobs found</th><th>Last error</th></tr></thead><tbody>
          {sources.map((x) => (<tr key={x.id}><td>{x.label}</td><td>{x.default_tier}</td>
            <td className="flex gap-1">{[1, 2, 3, 4].map((t) => (<form key={t} action={setSourceTier.bind(null, x.id, x.user_tier === t ? null : t)}><button className={`badge border ${x.user_tier === t ? 'border-emerald-600 bg-emerald-50' : ''}`}>{t}</button></form>))}</td>
            <td>{ago(x.last_ingested)}</td><td>{x.new24}</td><td>{x.jobs_found ?? 0}</td><td className="text-red-600">{x.last_error ?? ''}</td></tr>))}
        </tbody></table>
      </section>

      <section className="panel space-y-2 overflow-x-auto p-5 text-sm" id="boards">
        <h2 className="font-semibold">Company career boards watched ({boards.length})</h2>
        <p className="text-zinc-500">Polled every 2 hours for intern / co-op roles. Boards are added automatically when a job from that company shows up anywhere.</p>
        <form action={addBoard} className="flex flex-wrap gap-2">
          <select name="ats" className="input w-36"><option>greenhouse</option><option>lever</option><option>ashby</option></select>
          <input name="board" placeholder="board slug, e.g. stripe" className="input w-48" required />
          <input name="company" placeholder="Company name" className="input w-48" />
          <button className="btn">Watch</button>
        </form>
        <table className="w-full"><thead><tr><th>ATS</th><th>Board</th><th>Company</th><th>Added by</th><th>Last polled</th><th>Error</th></tr></thead><tbody>
          {boards.map((b) => (<tr key={`${b.ats}:${b.board}`}><td>{b.ats}</td><td>{b.board}</td><td>{b.company}</td><td>{b.added_by}</td><td>{ago(b.last_polled)}</td><td className="text-red-600">{b.last_error}</td></tr>))}
        </tbody></table>
      </section>
    </div>
  );
}

/** Is Ollama running, and which models does it have? (1.5 s timeout, never throws) */
async function ollamaStatus(url: string): Promise<{ ok: boolean; models: string[] }> {
  try {
    const r = await fetch(`${url}/api/tags`, { signal: AbortSignal.timeout(1500), cache: 'no-store' });
    if (!r.ok) return { ok: false, models: [] };
    const j = await r.json();
    return { ok: true, models: (j?.models ?? []).map((m: any) => String(m?.name ?? '')).filter(Boolean) };
  } catch { return { ok: false, models: [] }; }
}
