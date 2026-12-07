import { basename } from 'node:path';
/**
 * Field discovery + filling that works on plain HTML forms (Greenhouse, Lever, Ashby all
 * render labelled inputs). Runs inside the page via page.evaluate.
 */
import type { Page } from 'playwright';
import type { Assignment, Blocker, FieldType, FillReport, FormField, Files } from './types.ts';

/** tsx/esbuild (keepNames) wraps functions in __name(); define it in the page so evaluate() bodies run. */
async function shimNames(page: Page) {
  await page.evaluate('globalThis.__name ??= (f) => f');
}

export async function discoverDomFields(page: Page, rootSelector = 'form, [role=form], main, body'): Promise<FormField[]> {
  await shimNames(page);
  return page.evaluate((rootSel) => {
    const root = (document.querySelector(rootSel) ?? document.body) as HTMLElement;
    const visible = (el: Element) => {
      const h = el as HTMLElement;
      if (h.closest('[hidden], [aria-hidden=true]')) return false;
      const st = getComputedStyle(h);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      // file inputs are often visually hidden behind a button: accept them
      if ((h as HTMLInputElement).type === 'file') return true;
      const r = h.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
    const esc = (s: string) => (window as any).CSS.escape(s);
    const labelFor = (el: HTMLElement): string => {
      const id = el.id;
      if (el.getAttribute('aria-labelledby')) {
        const t = el.getAttribute('aria-labelledby')!.split(/\s+/).map((i) => text(document.getElementById(i))).join(' ').trim();
        if (t) return t;
      }
      if (id) { const l = document.querySelector(`label[for="${esc(id)}"]`); if (l && text(l)) return text(l); }
      const wrap = el.closest('label'); if (wrap && text(wrap)) return text(wrap);
      if (el.getAttribute('aria-label')) return el.getAttribute('aria-label')!;
      // Lever / Ashby: label text in a sibling/ancestor container
      const container = el.closest('.application-question, .field, [class*="field"], [class*="Field"], [class*="question"], li, .form-group, div');
      const lab = container?.querySelector('label, .application-label, [class*="label"], legend');
      if (lab && text(lab)) return text(lab);
      return el.getAttribute('placeholder') ?? el.getAttribute('name') ?? '';
    };
    const isRequired = (el: HTMLElement, label: string) =>
      (el as HTMLInputElement).required || el.getAttribute('aria-required') === 'true' || /\*\s*$|\(required\)|✱/.test(label);
    const selectorOf = (el: HTMLElement) => {
      if (el.id) return `#${esc(el.id)}`;
      const n = el.getAttribute('name');
      if (n) return `${el.tagName.toLowerCase()}[name="${n.replace(/"/g, '\\"')}"]`;
      // fall back to nth-of-type path
      const path: string[] = [];
      let cur: HTMLElement | null = el;
      while (cur && cur !== document.body) {
        const parent: HTMLElement | null = cur.parentElement;
        const idx = parent ? Array.from(parent.children).filter((c) => c.tagName === cur!.tagName).indexOf(cur) + 1 : 1;
        path.unshift(`${cur.tagName.toLowerCase()}:nth-of-type(${idx})`);
        cur = parent;
      }
      return `body > ${path.join(' > ')}`;
    };

    const out: any[] = [];
    const seenGroups = new Set<string>();
    const controls = Array.from(root.querySelectorAll('input, select, textarea, [role=combobox]')) as HTMLElement[];
    for (const el of controls) {
      const tag = el.tagName.toLowerCase();
      const t = ((el as HTMLInputElement).type ?? '').toLowerCase();
      if (tag === 'input' && ['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(t)) continue;
      if (!visible(el)) continue;
      if (/g-recaptcha|h-captcha|cf-turnstile/.test(el.getAttribute('name') ?? '')) continue;

      if (t === 'radio' || (t === 'checkbox' && el.getAttribute('name') && root.querySelectorAll(`input[type=checkbox][name="${esc(el.getAttribute('name')!)}"]`).length > 1)) {
        const name = el.getAttribute('name') ?? '';
        if (seenGroups.has(name)) continue;
        seenGroups.add(name);
        const group = Array.from(root.querySelectorAll(`input[name="${esc(name)}"]`)) as HTMLInputElement[];
        const fs = el.closest('fieldset');
        const legend = fs ? text(fs.querySelector('legend')) : '';
        const container = el.closest('.application-question, [class*="question"], [class*="field"], .form-group, fieldset');
        const lbl = legend || text(container?.querySelector('label:not(:has(input)), .application-label, [class*="label"]:not(:has(input))')) || name;
        out.push({
          label: lbl, type: t, required: group.some((g) => g.required) || /\*\s*$/.test(lbl), name,
          selector: `input[name="${name.replace(/"/g, '\\"')}"]`,
          options: group.map((g) => labelFor(g) || g.value),
        });
        continue;
      }

      const label = labelFor(el);
      let type: string;
      if (tag === 'select') type = 'select';
      else if (tag === 'textarea') type = 'textarea';
      else if (el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list') type = 'combobox';
      else type = ['email', 'tel', 'url', 'file', 'checkbox', 'date', 'number'].includes(t) ? t : 'text';
      const field: any = { label, type, required: isRequired(el, label), selector: selectorOf(el), name: el.getAttribute('name') ?? undefined };
      if (tag === 'select') field.options = Array.from((el as HTMLSelectElement).options).map((o) => o.text.trim()).filter((o) => o && !/^(select|choose|--|please select)/i.test(o));
      out.push(field);
    }
    return out;
  }, rootSelector) as Promise<FormField[]>;
}

/** Pick the option that best matches the wanted value. */
export function matchOption(options: string[], wanted: string): string | null {
  const w = wanted.trim().toLowerCase();
  if (!w) return null;
  const opts = options.map((o) => ({ o, l: o.trim().toLowerCase() }));
  return opts.find((x) => x.l === w)?.o
    ?? opts.find((x) => x.l.startsWith(w) || w.startsWith(x.l))?.o
    ?? (w === 'yes' || w === 'no' ? opts.find((x) => x.l.split(/[\s,.]/)[0] === w)?.o : undefined)
    ?? (/decline|prefer not|don.t wish|do not wish/.test(w) ? opts.find((x) => /decline|prefer not|don.t wish|do not wish|not to (say|answer|disclose)/.test(x.l))?.o : undefined)
    ?? opts.find((x) => x.l.includes(w))?.o
    ?? null;
}

export async function fillDom(page: Page, plan: Assignment[], files: Files): Promise<FillReport> {
  const report: FillReport = { fields: [], unfilled_required: [] };
  for (const a of plan) {
    const f = a.field;
    const row = { label: f.label, type: f.type, required: f.required, value_filled: null as string | null, source: a.source, ok: false, error: undefined as string | undefined };
    try {
      if (a.value == null || a.value === '') {
        if (f.required) report.unfilled_required.push(f.label);
        report.fields.push(row);
        continue;
      }
      const loc = page.locator(f.selector).first();
      switch (f.type) {
        case 'file': {
          const path = a.value === '@resume' ? files.resume : a.value === '@cover_letter' ? files.cover_letter : undefined;
          if (!path) throw new Error('no file to upload');
          await loc.setInputFiles(path);
          row.value_filled = basename(path);
          break;
        }
        case 'select': {
          const opt = matchOption(f.options ?? [], a.value);
          if (!opt) throw new Error(`no option matches "${a.value}"`);
          await loc.selectOption({ label: opt });
          row.value_filled = opt;
          break;
        }
        case 'radio': {
          const opt = matchOption(f.options ?? [], a.value);
          if (!opt) throw new Error(`no option matches "${a.value}"`);
          const idx = (f.options ?? []).indexOf(opt);
          await page.locator(f.selector).nth(idx).check();
          row.value_filled = opt;
          break;
        }
        case 'checkbox': {
          if (/^(yes|true|checked|i agree)$/i.test(a.value)) { await loc.check(); row.value_filled = 'checked'; }
          else { row.value_filled = 'unchecked'; }
          break;
        }
        case 'combobox': {
          await loc.click();
          await loc.fill(a.value);
          const listbox = page.locator('[role=option]');
          await listbox.first().waitFor({ timeout: 3000 }).catch(() => {});
          const texts = await listbox.allInnerTexts();
          const opt = texts.length ? matchOption(texts, a.value) : null;
          if (texts.length && !opt) throw new Error(`no option matches "${a.value}"`);
          if (opt) await listbox.filter({ hasText: opt }).first().click();
          else await loc.press('Enter');
          row.value_filled = opt ?? a.value;
          break;
        }
        default:
          await loc.fill(a.value);
          row.value_filled = a.value;
      }
      row.ok = true;
    } catch (e: any) {
      row.error = String(e?.message ?? e).split('\n')[0];
      if (f.required) report.unfilled_required.push(f.label);
    }
    report.fields.push(row);
  }
  return report;
}

/** A *visible* CAPTCHA challenge or a login wall. Invisible risk-scoring badges are not blockers. */
export async function detectBlockers(page: Page): Promise<Blocker | null> {
  await shimNames(page);
  return page.evaluate(() => {
    const vis = (el: Element) => { const r = (el as HTMLElement).getBoundingClientRect(); const s = getComputedStyle(el as HTMLElement); return r.width > 30 && r.height > 30 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    const frames = Array.from(document.querySelectorAll('iframe'));
    const challenge = frames.find((f) => /recaptcha\/(api2|enterprise)\/(bframe|anchor)|hcaptcha\.com.*(challenge|checkbox)|challenges\.cloudflare\.com|captcha/i.test(f.src) && vis(f));
    if (challenge && !/size=invisible/.test(challenge.src)) return { kind: 'captcha', detail: new URL(challenge.src).hostname } as const;
    if (document.querySelector('.g-recaptcha:not([data-size=invisible]), .h-captcha:not([data-size=invisible]), .cf-turnstile')) {
      const el = document.querySelector('.g-recaptcha, .h-captcha, .cf-turnstile')!;
      if (vis(el)) return { kind: 'captcha', detail: el.className } as const;
    }
    const body = document.body.innerText.slice(0, 5000);
    if (/verify you are (a )?human|unusual traffic|are you a robot/i.test(body)) return { kind: 'captcha', detail: 'bot check page' } as const;
    if (document.querySelector('input[type=password]') && /sign in|log in|create (an )?account/i.test(body)) return { kind: 'login_required', detail: 'login form' } as const;
    if (/(no longer (accepting|available)|position (has been )?(filled|closed)|job (is )?(closed|not found))/i.test(body)) return { kind: 'closed', detail: 'posting closed' } as const;
    return null;
  });
}
