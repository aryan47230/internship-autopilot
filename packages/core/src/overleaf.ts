/**
 * Overleaf project ids (24 hex characters) found anywhere in what you pasted: project links with any
 * extra path or ?query, Git clone URLs or commands (https://git.overleaf.com/<id>, git@...), or bare ids.
 */
export function overleafIds(text: string): { ids: string[]; rest: string[] } {
  const ids = new Set<string>(), rest: string[] = [];
  for (const piece of text.split(/[\s,;"'<>]+/).filter(Boolean)) {
    const found = piece.match(/(?<![0-9a-f])[0-9a-f]{24}(?![0-9a-f])/gi);
    if (found) found.forEach((id) => ids.add(id.toLowerCase()));
    else if (/overleaf|^https?:/i.test(piece)) rest.push(piece);
  }
  return { ids: [...ids], rest };
}
