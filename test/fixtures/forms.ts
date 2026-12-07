/** Minimal stand-ins for real ATS application pages, served via Playwright routing in tests. */
export const submissions: { url: string; body: string }[] = [];

const submitScript = (confirmHtml: string) => `<script>
document.querySelector('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const body = JSON.stringify([...fd.entries()].map(([k,v]) => [k, typeof v === 'string' ? v : v.name]));
  await fetch(location.pathname + '/__submit', { method: 'POST', body });
  document.body.innerHTML = ${JSON.stringify(confirmHtml)};
});
</script>`;

export function greenhouseForm(opts: { extraRequired?: boolean; captcha?: boolean } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><h1>Software Engineer Intern</h1>
<form id="application-form">
  <div><label for="first_name">First Name*</label><input id="first_name" name="first_name" required></div>
  <div><label for="last_name">Last Name*</label><input id="last_name" name="last_name" required></div>
  <div><label for="email">Email*</label><input id="email" type="email" name="email" required></div>
  <div><label for="phone">Phone</label><input id="phone" type="tel" name="phone"></div>
  <div><label for="resume">Resume/CV*</label><input id="resume" type="file" name="resume" required></div>
  <div><label for="q_li">LinkedIn Profile</label><input id="q_li" name="q_li"></div>
  <div><label for="q_school">School*</label><select id="q_school" name="q_school" required><option value="">Select...</option><option>Purdue University</option><option>University of Illinois Urbana-Champaign</option></select></div>
  <div><label for="q_auth">Are you legally authorized to work in the United States?*</label><select id="q_auth" name="q_auth" required><option value="">Select...</option><option>Yes</option><option>No</option></select></div>
  <div><label for="q_sp">Will you now or in the future require visa sponsorship?*</label><select id="q_sp" name="q_sp" required><option value="">Select...</option><option>Yes</option><option>No</option></select></div>
  <div><label for="q_why">Why do you want to work at Acme?*</label><textarea id="q_why" name="q_why" required></textarea></div>
  ${opts.extraRequired ? '<div><label for="q_new">Which office would you prefer?*</label><input id="q_new" name="q_new" required></div>' : ''}
  <fieldset><legend>Gender</legend>
    <label><input type="radio" name="gender" value="m"> Male</label>
    <label><input type="radio" name="gender" value="f"> Female</label>
    <label><input type="radio" name="gender" value="d"> Decline To Self Identify</label>
  </fieldset>
  ${opts.captcha ? '<div class="g-recaptcha" style="width:304px;height:78px;border:1px solid #ccc">I\'m not a robot</div>' : ''}
  <button type="submit">Submit application</button>
</form>
${submitScript('<h1>Thank you for applying to Acme!</h1>')}
</body></html>`;
}

export function leverForm() {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
<form id="application-form" action="/apply" method="post">
  <ul>
    <li class="application-question"><label class="application-label">Resume/CV ✱</label><input type="file" name="resume" required></li>
    <li class="application-question"><label class="application-label">Full name ✱</label><input name="name" required></li>
    <li class="application-question"><label class="application-label">Email ✱</label><input type="email" name="email" required></li>
    <li class="application-question"><label class="application-label">Phone</label><input name="phone"></li>
    <li class="application-question"><label class="application-label">Current company</label><input name="org"></li>
    <li class="application-question"><label class="application-label">LinkedIn URL</label><input name="urls[LinkedIn]"></li>
    <li class="application-question"><label class="application-label">GitHub URL</label><input name="urls[GitHub]"></li>
  </ul>
  <button id="btn-submit" type="submit">Submit application</button>
</form>
${submitScript('<h3>Application submitted!</h3>')}
</body></html>`;
}

export function ashbyForm() {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body>
<form>
  <div class="_fieldEntry"><label for="_systemfield_name">Name *</label><input id="_systemfield_name" name="_systemfield_name" required></div>
  <div class="_fieldEntry"><label for="_systemfield_email">Email *</label><input id="_systemfield_email" type="email" name="_systemfield_email" required></div>
  <div class="_fieldEntry"><label for="_systemfield_resume">Resume *</label><input id="_systemfield_resume" type="file" name="_systemfield_resume" required></div>
  <div class="_fieldEntry"><label for="grad">Expected graduation date</label><input id="grad" name="grad"></div>
  <button type="submit">Submit Application</button>
</form>
${submitScript('<p>Thanks for applying!</p>')}
</body></html>`;
}
