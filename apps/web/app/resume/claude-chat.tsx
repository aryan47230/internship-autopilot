'use client';
import { useEffect, useState } from 'react';

/**
 * $0 mode, step 1: copies the prompt (your posting, your resume's LaTeX and your other resumes as
 * facts) so you can paste it into a Claude chat. The text is fetched up front so the copy happens
 * inside the click (browsers block clipboard writes after a slow request).
 */
export function CopyPrompt({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  useEffect(() => { fetch(url).then((r) => (r.ok ? r.text() : Promise.reject())).then(setText, () => setState('failed')); }, [url]);
  return (
    <button type="button" className="btn-primary" disabled={!text} onClick={async () => {
      try { await navigator.clipboard.writeText(text!); setState('copied'); } catch { setState('failed'); }
    }}>{state === 'copied' ? 'Copied ✓' : state === 'failed' ? "Couldn't copy: use Download" : text ? '1. Copy prompt' : 'Loading prompt…'}</button>
  );
}
