import { requireAuth } from '@/lib/auth';
import { deleteSavedAnswer, dismissImport, mergeImport, requestImport, uploadLinkedInExport } from '@/lib/actions';
import { mergeFragment } from '@autopilot/core/profile-import';
import { db } from '@/lib/db';
import { ProfileEditor } from './editor';
import { PageHeader } from '../ui';
import example from '../../../../profile.example.json';

export default async function ProfilePage() {
  await requireAuth();
  const { rows: [p] } = await db().query(`select data, updated_at from profile order by updated_at desc limit 1`);
  const { rows: saved } = await db().query(`select * from saved_answers order by question`);
  const { rows: imports } = await db().query(`select * from profile_imports where status in ('pending','ready','failed') order by created_at desc limit 10`);
  const links = p?.data?.links ?? {};
  const LABEL: Record<string, string> = { github: 'GitHub', portfolio: 'Portfolio', linkedin_export: 'LinkedIn export', linkedin_paste: 'LinkedIn (pasted)' };
  return (
    <div className="space-y-6">
      <PageHeader title="Profile" subtitle="Your resumes, answers and messages are written only from this." />
      <section className="panel space-y-3 p-5">
        <h2 className="font-semibold">Your details</h2>
        <p className="text-sm text-zinc-500">Every generated answer comes only from this. Work authorization and EEO answers are used exactly as written here; leave an EEO field out to answer "Decline to self-identify".
          {p && <> Last saved {new Date(p.updated_at).toLocaleString()}.</>}</p>
        <ProfileEditor initial={JSON.stringify(p?.data ?? example, null, 2)} isExample={!p} />
      </section>
      <section className="panel space-y-3 p-5 text-sm">
        <h2 className="font-semibold">Import from LinkedIn, GitHub and your portfolio</h2>
        <p className="text-zinc-500">Imports are previewed here first. <b>Add to profile</b> only adds what's missing (new jobs, projects, bullets, skills, links); it never changes or removes what you wrote.
          Resumes, answers and outreach drafts are built from the Profile, so check imported bullets before you merge.</p>
        <div className="grid gap-3 lg:grid-cols-3">
          <form action={requestImport} className="space-y-1">
            <input type="hidden" name="source" value="github" />
            <label className="font-medium">GitHub username</label>
            <input name="input" required defaultValue={String(links.github ?? '').replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\/$/, '')} placeholder="your-username" className="input" />
            <button className="btn">Import repos</button>
          </form>
          <form action={requestImport} className="space-y-1">
            <input type="hidden" name="source" value="portfolio" />
            <label className="font-medium">Portfolio URL</label>
            <input name="input" required type="url" defaultValue={links.portfolio ?? ''} placeholder="https://your-site.dev" className="input" />
            <button className="btn">Import site</button>
          </form>
          <form action={uploadLinkedInExport} className="space-y-1">
            <label className="font-medium">LinkedIn data export</label>
            <input name="files" type="file" accept=".zip,.csv" multiple required className="input" />
            <button className="btn">Import export</button>
            <p className="text-xs text-zinc-500">LinkedIn → Settings → Data privacy → <a className="underline" href="https://www.linkedin.com/mypreferences/d/download-my-data" target="_blank" rel="noreferrer noopener">Get a copy of your data</a> → pick Positions, Education, Profile, Projects, Skills. LinkedIn emails a ZIP within about 10 minutes. The app never logs in to LinkedIn.</p>
          </form>
        </div>
        <details>
          <summary className="cursor-pointer">Or paste your LinkedIn profile text (needs an Anthropic API key)</summary>
          <form action={requestImport} className="mt-2 space-y-1">
            <input type="hidden" name="source" value="linkedin_paste" />
            <textarea name="input" rows={6} className="input" placeholder="Open your profile, select the Experience, Education, Projects and Skills sections, copy, and paste here." />
            <button className="btn">Import pasted text</button>
          </form>
        </details>
        {imports.map((imp) => {
          const preview = imp.status === 'ready' && p ? mergeFragment(p.data, imp.fragment ?? {}).changes : [];
          return (
            <div key={imp.id} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
              <div className="flex flex-wrap items-center gap-2"><b>{LABEL[imp.source] ?? imp.source}</b><span className="text-zinc-500">{imp.source === 'linkedin_paste' ? '' : imp.input}</span>
                <span className="text-xs text-zinc-400">{new Date(imp.created_at).toLocaleString()}</span>
                {imp.status === 'pending' && <span className="text-amber-700">Importing… refresh in a minute.</span>}
                {imp.status === 'failed' && <span className="text-red-600">Failed: {imp.error}</span>}
                <span className="ml-auto flex gap-2">
                  {imp.status === 'ready' && p && preview.length > 0 && <form action={mergeImport.bind(null, imp.id)}><button className="btn-primary">Add to profile</button></form>}
                  <form action={dismissImport.bind(null, imp.id)}><button className="btn">Dismiss</button></form>
                </span></div>
              {imp.status === 'ready' && (!p ? <p className="text-amber-700">Save your profile once, then merge this.</p>
                : preview.length ? <ul className="mt-1 list-disc pl-5">{preview.map((c) => <li key={c}>{c}</li>)}</ul>
                : <p className="text-zinc-500">Nothing new: your profile already has all of this.</p>)}
              {(imp.notes ?? []).length > 0 && <details className="mt-1 text-xs text-zinc-500"><summary className="cursor-pointer">Details</summary><pre className="whitespace-pre-wrap">{imp.notes.join('\n\n')}</pre></details>}
            </div>);
        })}
      </section>
      <section className="panel space-y-2 p-5">
        <h2 className="font-semibold">Saved answers ({saved.length})</h2>
        <p className="text-sm text-zinc-500">Reused verbatim whenever a form asks the same question. Add them from the review screen with "Remember this answer".</p>
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">{saved.map((s) => (
          <li key={s.question_key} className="flex gap-3 py-2"><div className="flex-1"><div className="font-medium">{s.question}</div><div className="whitespace-pre-wrap text-zinc-600">{s.answer}</div></div>
            <form action={deleteSavedAnswer.bind(null, s.question_key)}><button className="btn">Delete</button></form></li>))}</ul>
      </section>
    </div>
  );
}
