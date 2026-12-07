import { requireAuth } from '@/lib/auth';
import { deleteSavedAnswer } from '@/lib/actions';
import { db } from '@/lib/db';
import { ProfileEditor } from './editor';
import example from '../../../../profile.example.json';

export default async function ProfilePage() {
  await requireAuth();
  const { rows: [p] } = await db().query(`select data, updated_at from profile order by updated_at desc limit 1`);
  const { rows: saved } = await db().query(`select * from saved_answers order by question`);
  return (
    <div className="space-y-4">
      <section className="card space-y-2">
        <h1 className="text-lg font-semibold">Profile</h1>
        <p className="text-sm text-zinc-500">Every generated answer comes only from this. Work authorization and EEO answers are used exactly as written here; leave an EEO field out to answer "Decline to self-identify".
          {p && <> Last saved {new Date(p.updated_at).toLocaleString()}.</>}</p>
        <ProfileEditor initial={JSON.stringify(p?.data ?? example, null, 2)} isExample={!p} />
      </section>
      <section className="card space-y-2">
        <h2 className="font-semibold">Saved answers ({saved.length})</h2>
        <p className="text-sm text-zinc-500">Reused verbatim whenever a form asks the same question. Add them from the review screen with "Remember this answer".</p>
        <ul className="divide-y divide-zinc-100 text-sm dark:divide-zinc-800">{saved.map((s) => (
          <li key={s.question_key} className="flex gap-3 py-2"><div className="flex-1"><div className="font-medium">{s.question}</div><div className="whitespace-pre-wrap text-zinc-600">{s.answer}</div></div>
            <form action={deleteSavedAnswer.bind(null, s.question_key)}><button className="btn">Delete</button></form></li>))}</ul>
      </section>
    </div>
  );
}
