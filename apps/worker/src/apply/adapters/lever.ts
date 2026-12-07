import { makeAdapter } from './base.ts';

/** jobs.lever.co/{company}/{id}/apply: single page. */
export const lever = makeAdapter({
  id: 'lever',
  hosts: /^jobs\.(eu\.)?lever\.co$/i,
  applyUrl: (url) => {
    const u = new URL(url);
    if (!/\/apply\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/$/, '') + '/apply';
    return u.toString();
  },
  formRoot: 'form#application-form, form[action*="apply"], .application-page form, form',
  submitButton: '#btn-submit, button[type=submit]:has-text("Submit"), button:has-text("Submit application")',
  confirmUrl: /\/thanks/i,
  confirmText: /application submitted|thanks for applying|thank you for (your application|applying)/i,
  errorText: /(this field is required|please (fill|complete)|there was a problem)/i,
});
