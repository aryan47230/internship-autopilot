import { readFile } from 'node:fs/promises';
import { join, normalize, resolve, sep } from 'node:path';

/**
 * "Open in Overleaf": posts the tailored project to overleaf.com/docs, which creates a NEW project
 * in your Overleaf account (your originals are untouched). The ZIP goes as a data: URL because
 * Overleaf can't reach this app's own address.
 */
export async function OpenInOverleaf({ zipPath, texPath, engine, className = 'btn' }:
  { zipPath?: string | null; texPath?: string | null; engine?: string | null; className?: string }) {
  const root = resolve(/*turbopackIgnore: true*/ process.env.STORAGE_DIR || './storage');
  const read = async (rel?: string | null) => {
    if (!rel) return null;
    const abs = resolve(/*turbopackIgnore: true*/ join(root, normalize(rel)));
    if (!abs.startsWith(root + sep)) return null;
    return readFile(abs).catch(() => null);
  };
  const zip = await read(zipPath);
  const tex = zip ? null : await read(texPath);
  if (!zip && !tex) return null;
  return (
    <form action="https://www.overleaf.com/docs" method="post" target="_blank" className="inline-block">
      {zip
        ? <input type="hidden" name="snip_uri" value={`data:application/zip;base64,${zip.toString('base64')}`} />
        : <input type="hidden" name="encoded_snip" value={encodeURIComponent(tex!.toString('utf8'))} />}
      {engine && ['pdflatex', 'xelatex', 'lualatex'].includes(engine) && <input type="hidden" name="engine" value={engine} />}
      <button className={className} title="Creates a new Overleaf project with this resume. Your existing projects are not changed.">Open in Overleaf ↗</button>
    </form>
  );
}
