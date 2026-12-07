import { makeAdapter } from './base.ts';

/** jobs.ashbyhq.com/{org}/{id}/application: single page (React). */
export const ashby = makeAdapter({
  id: 'ashby',
  hosts: /^jobs\.ashbyhq\.com$/i,
  applyUrl: (url) => {
    const u = new URL(url);
    if (!/\/application\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/$/, '') + '/application';
    return u.toString();
  },
  formRoot: 'form, [class*="application-form"], [class*="ApplicationForm"]',
  submitButton: 'button:has-text("Submit Application"), button[type=submit]',
  confirmText: /thanks for applying|application (was )?(submitted|received)|successfully submitted/i,
  errorText: /(is required|please (fill|complete)|missing (entry|required))/i,
});
