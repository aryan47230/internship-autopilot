import { makeAdapter } from './base.ts';

/** boards.greenhouse.io / job-boards.greenhouse.io: single page, form on the posting page. */
export const greenhouse = makeAdapter({
  id: 'greenhouse',
  hosts: /(^|\.)greenhouse\.io$/i,
  applyButton: 'button:has-text("Apply"), a:has-text("Apply for this job")',
  formRoot: 'form#application-form, form#application_form, form[action*="applications"], #application form, form',
  submitButton: 'button[type=submit]:has-text("Submit"), input[type=submit][value*="Submit" i], #submit_app',
  confirmUrl: /\/confirmation|\/thanks|application_confirmation/i,
  confirmText: /thank you for applying|application (has been )?(received|submitted)|we.ve received your application/i,
  errorText: /(this field is required|please complete|there (was|were) (an )?errors?)/i,
});
