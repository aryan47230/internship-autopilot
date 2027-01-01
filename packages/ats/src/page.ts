import type { BrowserContext, Page } from 'playwright';
import type { Control } from './types.ts';

/**
 * Detection only reads. Anything but GET/HEAD is dropped at the network layer, so a bug here
 * cannot send an application or upload a file.
 */
export async function makeReadOnly(ctx: BrowserContext): Promise<{ blocked: string[] }> {
  const blocked: string[] = [];
  await ctx.route('**/*', (route) => {
    const req = route.request();
    if (req.method() === 'GET' || req.method() === 'HEAD') return route.continue();
    blocked.push(`${req.method()} ${new URL(req.url()).hostname}`);
    return route.abort();
  });
  return { blocked };
}

/** Every visible control in the form, with the best label the page gives it. */
export async function scanControls(page: Page, root = 'form'): Promise<Control[]> {
  await page.evaluate('globalThis.__name ??= (f) => f'); // tsx wraps functions in __name()
  return page.evaluate((rootSel) => {
    const form = document.querySelector(rootSel);
    if (!form) return [];
    const esc = (s: string) => CSS.escape(s);
    const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const byIds = (ids: string | null) => (ids ?? '').split(/\s+/).filter(Boolean).map((i) => text(document.getElementById(i))).join(' ').trim();
    const shown = (el: HTMLElement) => {
      if (el.closest('[hidden], [aria-hidden=true]')) return false;
      if ((el as HTMLInputElement).type === 'file') return true; // usually hidden behind an "Attach" button
      const s = getComputedStyle(el), r = el.getBoundingClientRect();
      return s.display !== 'none' && s.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    };
    const question = (el: Element) => el.closest('.application-question, .field-wrapper, fieldset, [class*="question"]');
    const groupLabel = (el: Element) => {
      const q = question(el);
      const g = el.closest('[role=group], [role=radiogroup]');
      return byIds(g?.getAttribute('aria-labelledby') ?? null)
        || text(q?.querySelector('legend, .application-label')) || text(q?.querySelector('label:not(:has(input))'));
    };
    const ownLabel = (el: HTMLElement) =>
      byIds(el.getAttribute('aria-labelledby'))
      || (el.id ? text(document.querySelector(`label[for="${esc(el.id)}"]`)) : '')
      || text(el.closest('label')) || el.getAttribute('aria-label') || '';
    const pathTo = (el: Element) => {
      const steps: string[] = [];
      for (let c: Element | null = el; c && c !== document.body; c = c.parentElement) {
        const same = Array.from(c.parentElement?.children ?? []).filter((x) => x.tagName === c!.tagName);
        steps.unshift(`${c.tagName.toLowerCase()}:nth-of-type(${same.indexOf(c) + 1})`);
      }
      return `body > ${steps.join(' > ')}`;
    };

    const out: any[] = [];
    const groups = new Set<string>();
    for (const el of Array.from(form.querySelectorAll('input, select, textarea, [role=combobox]')) as HTMLInputElement[]) {
      const tag = el.tagName.toLowerCase();
      const kind = (el.type ?? '').toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(kind) || !shown(el)) continue;
      if (/captcha|cf-turnstile/i.test(el.name ?? '')) continue;
      const name = el.getAttribute('name');

      if (kind === 'radio' || kind === 'checkbox') {
        const members = name
          ? (Array.from(form.querySelectorAll(`input[type=${kind}][name="${esc(name)}"]`)) as HTMLInputElement[])
          : [el];
        const id = name ?? el.id;
        if (groups.has(id)) continue;
        groups.add(id);
        const label = groupLabel(el) || (members.length === 1 ? ownLabel(el) : '');
        out.push({
          id: el.id || null, name, type: kind, label,
          required: members.some((m) => m.required || m.getAttribute('aria-required') === 'true') || /[*✱]/.test(label),
          options: members.map((m) => ownLabel(m) || m.value),
          selector: name ? `input[type=${kind}][name="${name.replace(/"/g, '\\"')}"]` : el.id ? `#${esc(el.id)}` : pathTo(el),
        });
        continue;
      }

      const file = kind === 'file';
      // A file input's own label is only "Attach"; the group around it says "Resume/CV".
      const label = file || (question(el)?.querySelector('.application-label') && !el.getAttribute('aria-labelledby'))
        ? groupLabel(el) || ownLabel(el)
        : ownLabel(el) || groupLabel(el);
      const type = tag === 'select' ? 'select' : tag === 'textarea' ? 'textarea'
        : el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list' ? 'combobox'
        : ['email', 'tel', 'url', 'number', 'date', 'file'].includes(kind) ? kind : 'text';
      out.push({
        id: el.id || null, name, type, label: label || el.getAttribute('placeholder') || name || el.id || '',
        required: el.required || el.getAttribute('aria-required') === 'true' || /[*✱]/.test(label)
          || (file && el.closest('[role=group]')?.getAttribute('aria-required') === 'true'),
        options: tag === 'select'
          ? Array.from((el as unknown as HTMLSelectElement).options).filter((o) => o.value !== '').map((o) => o.text.trim())
          : null,
        selector: el.id ? `#${esc(el.id)}` : name ? `${tag}[name="${name.replace(/"/g, '\\"')}"]` : pathTo(el),
      });
    }
    return out;
  }, root) as Promise<Control[]>;
}

export const cleanLabel = (s: string) => s.replace(/[*✱]/g, '').replace(/\s+/g, ' ').trim();
