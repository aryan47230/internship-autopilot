import type { Page } from 'playwright';
import { detectBlockers, discoverDomFields, fillDom } from '../dom.ts';
import type { AtsAdapter } from '../types.ts';

export interface AdapterConfig {
  id: AtsAdapter['id'];
  hosts: RegExp;
  /** Turn a posting URL into the URL of its application form. */
  applyUrl?: (url: string) => string;
  /** Click this first if the form is behind an "Apply" button on the posting page. */
  applyButton?: string;
  formRoot: string;
  submitButton: string;
  confirmUrl?: RegExp;
  confirmText: RegExp;
  errorText?: RegExp;
}

export function makeAdapter(cfg: AdapterConfig): AtsAdapter {
  return {
    id: cfg.id,
    matches: (url) => { try { return cfg.hosts.test(new URL(url).hostname); } catch { return false; } },
    async open(page: Page, url: string) {
      await page.goto(cfg.applyUrl ? cfg.applyUrl(url) : url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      if (cfg.applyButton) {
        const btn = page.locator(cfg.applyButton).first();
        if (await btn.isVisible().catch(() => false) && !(await page.locator(cfg.formRoot).first().isVisible().catch(() => false))) {
          await btn.click();
          await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
        }
      }
      await page.locator(cfg.formRoot).first().waitFor({ timeout: 20_000 });
    },
    discoverFields: (page) => discoverDomFields(page, cfg.formRoot),
    fill: (page, plan, files) => fillDom(page, plan, files),
    async nextStep() { return false; }, // Greenhouse/Lever/Ashby are single-page forms
    async submit(page: Page) {
      await page.locator(cfg.submitButton).first().click();
      await Promise.race([
        page.waitForURL((u) => !!cfg.confirmUrl?.test(u.toString()), { timeout: 30_000 }),
        page.getByText(cfg.confirmText).first().waitFor({ timeout: 30_000 }),
        ...(cfg.errorText ? [page.getByText(cfg.errorText).first().waitFor({ timeout: 30_000 })] : []),
      ]).catch(() => {});
    },
    async confirm(page: Page) {
      const url = page.url();
      if (cfg.confirmUrl?.test(url)) return { ok: true, evidence: `confirmation URL ${url}` };
      const body = await page.locator('body').innerText().catch(() => '');
      const m = body.match(cfg.confirmText);
      if (m) return { ok: true, evidence: `confirmation text "${m[0]}"` };
      const err = cfg.errorText ? body.match(cfg.errorText) : null;
      return { ok: false, evidence: err ? `form error "${err[0]}"` : 'no confirmation seen' };
    },
    blockers: detectBlockers,
  };
}
