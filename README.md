# Internship Autopilot

Finds internships, writes each application, shows you exactly what will be sent, and submits **only after you approve it**.

**Status: Phase 1 (core loop).** See [what's built](#whats-built) and [what's not yet](#not-built-yet).

## How it works

```
INGEST → TRIAGE → PACKET → DRY RUN → REVIEW → APPROVE → SUBMIT
(auto)    (you)   (auto)    (auto)    (you)     (you)    (auto)
```

1. **Ingest** (every 2 h): the [vanshb03/Summer2027-Internships](https://github.com/vanshb03/Summer2027-Internships) list (`README.md` + `OFFSEASON_README.md`, branch `dev`), the [SimplifyJobs/Summer2027-Internships](https://github.com/SimplifyJobs/Summer2027-Internships) JSON list (terms, degree levels and sponsorship included) and every Greenhouse / Lever / Ashby board on your watch list. Same role from several places = one job; the best-tier link wins. Any company seen on a known ATS gets its board watched automatically.
2. **Triage** on the Jobs page: Shortlist, Skip, or ★ priority. Sorted by Best match (fit, source quality, freshness, competition).
3. **Packet**: Claude writes answers, tailored bullets and outreach notes from your Profile only. A tailored resume PDF is rendered.
4. **Dry run**: a real browser opens the form, fills every field, uploads the resume, screenshots it, and **does not submit**. Questions the packet missed trigger one regeneration; anything still unanswerable becomes "needs input".
5. **Review → Approve & Apply**: the review page shows the resume, every field value, every answer, and the screenshots. Edits create a new packet version and a new dry run.
6. **Submit**: the worker re-fills the same values and compares the form's fingerprint with the dry run you approved. Any difference, a new required field, or a visible CAPTCHA stops it and sends it back to you.

## Safety rules (enforced in code: `packages/core/src/safety.ts`, `apps/worker/src/apply/engine.ts`)

- Submit only when status is `approved`, the approval is newer than the last packet edit, and there's a clean dry run for the current packet version.
- Form changed, required field empty, or new question → no submit.
- **Visible CAPTCHA or bot check → stop.** It's never solved or bypassed.
- EEO questions use only your saved Profile answers (default "Decline to self-identify"). Attestations / signatures always need you. Authorization, sponsorship and clearance answers come from Profile, never from the model.
- Max 25/day, 3/hour per ATS, random 30–120 s gaps. One submission per job, ever.
- **Kill switch**: the **Auto-submit** switch at the bottom of the sidebar. Submissions start **paused** on a fresh install.
- Every submission keeps a confirmation screenshot.
- LinkedIn Easy Apply and Handshake are **never automated** and are not scraped.

## Setup

You need: Node 22+, Postgres (Supabase free tier works), an Anthropic API key, and for production a small VM.

```bash
npm install
cp .env.example .env            # fill in DATABASE_URL, ANTHROPIC_API_KEY, APP_PASSWORD, SESSION_SECRET
npx playwright install chromium # or set CHROME_EXECUTABLE to an installed Chrome
npm run db:migrate
npm run ingest                  # first ingest (resolving short links takes a few minutes the first time)
npm run web                     # http://localhost:3000
npm run worker                  # in another terminal: packets, dry runs, submits, scheduled ingest
```

Then open **Profile**, replace the example with your real details, and save. Add companies under **Settings → Company career boards** (e.g. `greenhouse` / `stripe`).

CLI helpers: `npx tsx apps/worker/src/cli.ts add <job-url>` · `... watch greenhouse <board> "Company"`.

### Optional: deploy to Oracle Cloud

Oracle requires an eligible credit or debit card for signup, even on Free Tier. If you have neither, use the private Tailscale setup below.

Everything (database, web app, worker, browser) runs on one free VM with `docker compose`:

1. Create an [Oracle Cloud Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/resourceref.htm) **Ampere A1** instance (Arm, up to 2 OCPUs / 12 GB free; Ubuntu). Oracle can reclaim Always Free instances that sit nearly idle for 7 days; upgrading the account to Pay As You Go (you're still only billed above the free limits) avoids that.
2. In the Oracle console, open your VCN's default security list and add ingress rules for TCP **80** and **443** from `0.0.0.0/0`.
3. SSH in and run:
   ```bash
   git clone https://github.com/aryan47230/internship-autopilot && bash internship-autopilot/scripts/vm-setup.sh
   ```
   It installs Docker, opens the VM firewall, generates secrets and an app password, and starts everything. Your app is at `https://<your-ip-with-dashes>.sslip.io` with a real HTTPS certificate (no domain needed).

**AI cost:** leave `ANTHROPIC_API_KEY` empty for **$0 mode**: forms still fill from your Profile and saved answers, and custom questions come to you on the review screen ("Remember this answer" means you only type each one once). With a key, `claude-haiku-5-5` (the default) costs a fraction of a cent per packet; set `PACKET_MODEL=claude-sonnet-5-5` for better writing at about 3¢ each.

Prefer a hosted database? Supabase's free plan also works (set `DATABASE_URL` and drop the `db` service). The worker queries it every minute, so it won't be paused for inactivity.

## Run on your Windows laptop with just a link (free)

Double-click **`Install Internship Autopilot.cmd`** in the repo folder once. The first run takes a few minutes because it builds the website. After that:

- Every time you sign in, Windows starts Internship Autopilot in the background, with no windows. That covers Docker Desktop and the `autopilot-db` container, the worker and the website (production build).
- At each start it pulls the latest code from GitHub. It only installs, migrates and rebuilds when something changed.
- If Tailscale is installed and signed in, it keeps **Tailscale Serve** pointed at the site. Your link is `https://<laptop>.<tailnet>.ts.net`, which is private to your devices. The link is saved in `storage\url.txt`.
- Shortcuts on the Desktop and in the Start menu: **Internship Autopilot** opens your link in its own Chrome or Edge window. **Restart Internship Autopilot** restarts everything and picks up updates right away. To put one on the taskbar: Start → find it → right-click → **Pin to taskbar**.
- The worker scans for jobs at start, every 2 hours, on wake from sleep, and when you press **Scan for new jobs** in the sidebar.

The laptop must be on and awake for the link to work. Logs are in `storage\logs\`. To remove it, run `scripts\windows\install.ps1 -Uninstall`.

## Google Sheets tracker (optional)

Go to **Settings → Google Sheets tracker** and follow the four steps. It's all in the browser and takes about 2 minutes. You paste a small script into script.google.com, deploy it as a web app, and paste its URL back into Settings. The app then creates an **Internship Autopilot** spreadsheet in your Google Drive. Every application is listed there, using the spec's columns from App ID to Notes. The sheet updates within a minute of any change and at least every 15 minutes, and it includes resumes made on the **Resumes** page. Job URLs you paste into the sheet's **Manual Add** tab are imported on the next sync. Sync is one-way, from the app to the sheet, so edits to the Applications tab get overwritten.

## Tests

```bash
npm test   # needs a Postgres you can create databases on: TEST_DATABASE_ADMIN_URL, and Chrome/Chromium
```

128 tests: README parser against a snapshot of the real list, ATS parsers, dedupe and quality scoring, every safety rule, packet post-processing, and full browser runs against local Greenhouse / Lever / Ashby-style forms (dry run, refused-without-approval, refused-while-paused, submit, never-twice, form-changed → not submitted, CAPTCHA → stop), the one-page resume fitter (with real pdflatex when installed), LinkedIn export parsing and profile merging, contact sources and drafts, term / degree / sponsorship detection, weighted fit, the SimplifyJobs list and daily picks with the sheet and email.

## What's built

Phase 1 from the spec: schema + status-event trigger, ingest (vanshb03 lists, Greenhouse/Lever/Ashby, manual add, auto-discovery, dedupe, closed detection), source tiers and quality score with Tier 4 hidden, job browser with board/date/ATS filters and Best match / Most recent / Best source sorts, packet generation + tailored resume PDF, Greenhouse/Lever/Ashby adapters with dry run and gated submit, review screen with Approve & Apply, kill switch, applications table, KPI tiles, worker heartbeat and sources health.

## Not built yet

- Automatic inbox watcher (application emails can already be recorded with `npm run cli -- inbox`, see [docs/agents.md](docs/agents.md)), Sankey + full dashboard, swipe deck, push notifications (Phase 2)
- Workday / SmartRecruiters / generic adapters (Phase 2)
- Supabase Auth and Storage (Phase 1 uses a single password and the VM disk)
- noVNC remote login (only needed for Workday or opt-in connectors)
- **Not planned:** logged-in LinkedIn / Handshake scraping (spec 14.4 session mode). Both sites' terms prohibit automated access and LinkedIn restricts accounts for it. Use their email alerts instead (Phase 2 alert-email ingest).

## Job search filters, weighted fit and daily picks

The app's version of the "n8n job search workflow" idea, without scraping LinkedIn.

- **Filters** (Settings → Job search): terms you'll take (default Spring, Summer and Fall 2027), fields (CS, ECE, data science / AI), and bachelor's level only (Master's- or PhD-only postings are hidden, using SimplifyJobs' degree list, the title or the description). Filtered jobs are hidden, not deleted: tick **Show filtered out** on the Jobs page to see them and why.
- **Visa sponsorship toggle**: when Profile says you need sponsorship now *or in the future*, roles that say they won't sponsor are **kept and flagged 🛂** by default (with a small logistics penalty), or hidden if you switch the setting. **Hide 🛂 no-sponsorship** on the Jobs page hides them for one search. US-citizen / clearance-only roles work the same way with 🇺🇸.
- **Weighted fit** (0–100, every job, every scan, no API cost): skills and tools 40, relevant experience 25, responsibilities 15, education 10, domain 5, logistics 5, minus up to 10 for red flags. It compares the posting with your Profile (skills, experience, projects, coursework), the portfolio resume data and imported profile data. **Why fit N?** under each job shows every bucket's evidence. Change the weights under Settings → Ranking weights; **Best match** combines fit with source quality, freshness and competition using the second row of weights. Jobs known only by title get a rough score pulled toward 50 until the description arrives.
- **Daily picks** (Jobs → Top picks): every day after the hour you set, the top N new jobs by Best match that pass your filters. With `ANTHROPIC_API_KEY`, Claude reviews each one with the same weights, explains the score, lists gaps, drafts a cover letter and lists tagged resume edits (`[ADD]`, `[QUANTIFY]`, ...). They go to the Google Sheet's **Daily Picks** tab and, if you tick the box, to your own inbox through your Sheets script. Nothing is sent to employers and nothing is applied to: you still triage every pick. **Run picks now** runs it right away; `npm run cli picks` does the same from a terminal.

If you set up the Sheets tracker before this, copy the script from Settings again and redeploy it (Deploy → Manage deployments → edit → New version) so it can write the Daily Picks tab and send the email. Google asks you to allow "send email as you" once.

## Generate a packet for a job you apply to manually

Use the **Resumes** page (also linked from Jobs), enter the posting details, and paste the
description. The review page receives a draft PDF, Overleaf source, keyword audit,
and outreach drafts once the worker runs. It never opens or submits the form for
these jobs. Use **I applied myself** to record an external application.

Keep confirmed facts and metrics in **Profile → experience / projects / skills**.
The audit checks selected terms and shows which are in the resume, which are
only in the profile, and which need verification. It is not an ATS score.
If your portfolio serves the LaTeX resume compiler (see Profile → portfolio link),
the PDF and the .tex both come from it and the audit checks that resume's text.
Otherwise the PDF uses the built-in HTML renderer and the .tex is a separate,
editable Overleaf export of the same content. A resume longer than one page gets a warning.

## One-page resume, contacts, outreach drafts and profile import

### One-page LaTeX resume per role
Every packet gets a LaTeX resume built from your Profile (unless your portfolio serves its own resume compiler, which still wins).
It is always exactly one page and fills it:

- Bullets and projects are ranked against the job title and description. Each entry keeps its best bullet; the least relevant extra bullets, then whole projects, go first when space runs out.
- Each compile measures the resume inside TeX at 11, 10.5 and 10 pt and keeps the largest size that fits. If nothing fits, it reports the overflow and the height of every optional line, so the next compile drops just enough (usually 1 or 2 compiles).
- The page is a box exactly one page tall whose gaps between sections, entries and bullets stretch a little, so the leftover space is spread evenly instead of sitting at the bottom.
- Only your own lines are used (or an AI rewrite of one of your own bullets). Optional Profile fields: `skills.groups` (labeled skill rows like "Digital Design: ..."), `education[].location` and `education[].start`.
- The review page shows the PDF and the Overleaf `.tex`. CLI: `npm run cli -- resume "FPGA Engineering Intern" jd.txt out.pdf Acme`.

### Your Overleaf resumes as templates (Resumes page)
Open **Resumes** in the sidebar and add the resumes you already have in Overleaf. Each one becomes a template:

- **Upload** (any Overleaf plan): in Overleaf open the resume → **Menu → Download → Source**, then upload the .zip. You can pick several at once.
- **Link with Git** (Overleaf premium): paste project links, one per line, and a Git token from Overleaf → Account Settings → Git integration (or put it in `OVERLEAF_GIT_TOKEN`). The app clones a read-only copy and never pushes. With the token in `.env`, ↻ pulls the latest version.

Press **Tailor resume** on any job, or paste a job description on the Resumes page. The app picks whichever of your Overleaf resumes matches the job best (your default only breaks ties) and copies it.

- **With `ANTHROPIC_API_KEY`**: Claude (`RESUME_MODEL`, default `claude-opus-5-5`) gets the posting, that resume's LaTeX, and a fact bank made of your other Overleaf resumes and your Profile. It chooses which experiences and projects to show, including ones that are only in another resume, and rewrites bullets toward the role. It sets a truthful headline and keeps the template's preamble and macros. The code then checks that every number in the result is in the fact bank, that the braces balance, and that the result compiles. If a check fails, the app asks once more and then falls back to local tailoring with a warning. The Resumes page lists **What changed**.
- **Free, with a local or free model** (Settings → **Resume AI**: Ollama, Groq or Gemini): see *Free resume AI* below. Fully automatic, $0.
- **Free, with Claude chat** (the default without a key): the app first makes the quick version below. Under it, **Make it smarter with Claude chat (free)** has three steps: **Copy prompt**, paste it into a new chat at claude.ai (free or Pro plan) and send, then paste Claude's whole answer back and press **Use Claude's version**. The prompt and the checks are the same as with the API: any number that isn't in your resumes or profile, unbalanced LaTeX or a failed compile rejects the answer and tells you what to ask Claude to fix. The button also appears on an application's review page. `RESUME_AI=off` hides it.
- **Quick version, no AI**: in Experience / Projects / Research / Leadership sections, the app moves the bullets that best match the job to the top of each list. Skills, Education and the rest stay exactly as written, and no new lines are added. If the job's packet has AI rewrites of your Profile bullets, a rewrite replaces a bullet only when its original matches that bullet word for word.

Either way, the least relevant bullets are left out until the resume fits on one page, and every list keeps at least one bullet. Then the PDF is compiled. **Open in Overleaf** sends the tailored copy to Overleaf as a *new* project, and **Source .zip** downloads it. When you press **Approve & apply** or **I applied myself**, the resume is also added to Overleaf as a new project (a checkbox turns this off). Your original Overleaf projects are never changed.

The best-matching template is also used for every packet's resume. It takes priority over the portfolio compiler and the built-in resume, and if it fails the packet falls back to them with a warning. Bullets are found as `\item ...` in itemize lists and as one-argument bullet macros like `\resumeItem{...}`, including in files pulled in with `\input{...}`. XeLaTeX/LuaLaTeX projects are detected from `fontspec` or a `% !TEX program` line. Compiling uses the same `LATEX_COMPILER` setting as above. With `local`, the app runs `latexmk` when it is installed and otherwise runs the engine twice.

#### Free resume AI: Ollama, Groq or Gemini
Pick the provider in **Settings → Resume AI** (or set `RESUME_AI=ollama|groq|gemini` in `.env`). Claude API and Claude chat stay available there.

- **Ollama** runs the model on your own computer: private, no limits, no key. Install it from [ollama.com/download](https://ollama.com/download), then run `ollama pull qwen3:8b` (about 5 GB). The Settings page shows whether Ollama is running and which models it has. With 16 GB+ of GPU memory, `qwen3:14b` writes better. If the app runs in Docker, set the address to `http://host.docker.internal:11434`. `.env`: `OLLAMA_URL`, `OLLAMA_MODEL`.
- **Groq** (free tier, fast): key from [console.groq.com/keys](https://console.groq.com/keys) in `GROQ_API_KEY`. Default model `openai/gpt-oss-120b`, which supports strict JSON-schema output.
- **Gemini** (free tier): key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey) in `GEMINI_API_KEY`, through Gemini's OpenAI-compatible endpoint. Free-tier prompts may be used by Google to improve its models.

Small models make things up when they are asked to rewrite a whole LaTeX resume, so the free models get a narrow, structured job and the code checks everything (`apps/worker/src/templates/free-tailor.ts`):

1. Your template stays the layout. Each Experience / Projects entry is matched to its role or project in the master resume bank, and only that entry's evidence is sent: its current bullets plus the bank claims that best match the posting, numbered `E1.1`, `E1.2`, ...
2. One call (JSON schema) returns the posting's ATS keywords, Required and Preferred, in its exact words (terms the posting doesn't contain are dropped), and
3. up to 4 bullets per entry (at least as many as the template has; the page fitter then trims the least relevant ones, so the page ends up full), each citing the evidence ids it rewrites. The rules come from the tailored-resume skill: never invent, XYZ bullets, the posting's wording where the evidence supports it, universal metrics only, about half the bullets with a number, strong verbs and no "leveraged / utilized / spearheaded".
4. Every bullet is checked: it must cite this entry's evidence, and every number, tool, part number, name and lab instrument in it must be in the lines it cites. It also can't add new content beyond the posting's wording. Rejected bullets get one retry with the reasons; after that your own wording is used.
5. The bullets go back into your template in its own bullet macro, the one-page fitter runs, and **What changed** shows the ATS keyword match before → after (Required terms weigh 2, Preferred 1; a term in Skills and a bullet counts 1, in a bullet 0.75, only in Skills 0.5), the Required terms you have no evidence for (gaps), and skills your evidence implies but never states, as questions for you.

If the model is unreachable or nothing passes the checks, you get the quick version with a warning that says why. Skills, Education and headings are not changed by the free models.

**Your tailored-resume skill.** Save your skill's `SKILL.md` as `storage/resume-bank/tailored-resume-SKILL.md` (or point `RESUME_SKILL_PATH` at it). It is read for every resume: its *Golden rules*, *standing facts* (real titles, dates, what never to use) and *Write the content* sections are added to the prompt of every provider, free models and Claude alike. Edit the skill, and the next resume follows it.

**The bank grows with every resume.** Each checked rewrite is added to the master resume bank as a new wording (`variants`) of the claim it came from. A template bullet the bank doesn't have yet is added as a new claim. `best` and `most_detailed` never change, and the file is backed up once a day before the first write. Point `RESUME_BANK_PATH` at the same file your skill reads (e.g. `C:\Users\you\Documents\ResumeBank\master_resume_bank.json`) so both use one bank. `RESUME_BANK_WRITE=off` turns the write-back off.

#### Master resume bank (optional)
Put `master_resume_bank.json` in `storage/resume-bank/` (or point `RESUME_BANK_PATH` at it): one JSON of every role and project from all your past resumes, with each accomplishment merged across versions and its most detailed wording kept. When Claude tailors a resume (API or chat mode), it also gets the bank's claims that match the posting, so it can add technical depth, such as part numbers, tools and metrics, that your newer resumes dropped. Numbers from the bank pass the "no invented numbers" check, and the bank's notes about conflicting numbers go along with them. Claude is also told to put only technologies under Skills, each one used in a bullet; if its first answer lists concepts (test plans, debugging, ...) or unused tools there, it gets one more try. Without the file, nothing changes.

### Recruiters and hiring managers (Contacts page)
Press **Find recruiters and hiring managers** on an application, or search any company on **Contacts**. Sources:

| Source | Setup | What it finds |
|---|---|---|
| The job posting | none | named recruiters, recruiting inboxes |
| [Hunter.io](https://hunter.io/api) | `HUNTER_API_KEY` (free plan: 25 searches/month) | names, titles, work emails with a confidence score |
| [Brave Search API](https://brave.com/search/api/) | `BRAVE_SEARCH_API_KEY` (metered) | public search results for LinkedIn profiles of university recruiters and managers in the role's field |
| You | none | add anyone by hand; one-click LinkedIn people searches open in your own browser |

The app **never logs in to or scrapes LinkedIn**. Each contact gets a match score (university recruiters and managers in the job's field rank highest), and the list can be downloaded as CSV.

### LinkedIn note and email drafts
Each contact gets a LinkedIn connection note (200 characters max) and an email (subject + body) built only from your Profile: your most relevant bullet for the role, and an ask that fits the person (process for recruiters, 15 minutes about the team for managers). With `ANTHROPIC_API_KEY` Claude writes them per person and role; without it, templates are used. **Nothing is ever sent.** Copy the text, or press **Open in email app** to get a prefilled draft you send yourself. Track status (connection sent, replied, ...) per contact.

### Import from LinkedIn, GitHub and your portfolio (Profile page)
- **LinkedIn:** upload the official data export ZIP (Settings → Data privacy → Get a copy of your data). Positions, Education, Projects, Skills and Profile are read. Or paste your profile text (needs an API key).
- **GitHub:** your public, non-fork repos with a description become projects (`GITHUB_TOKEN` optional). With an API key, README facts add bullets.
- **Portfolio:** reads your site (same-site pages about projects/experience, plus `data/resume.json` if present). Without an API key only links are imported.

Every import is a preview first. **Add to profile** only adds what's missing; it never changes or removes what you wrote. AI-extracted bullets whose numbers aren't in the source are dropped.

### CLI (also usable from an agent or swarm)
```bash
npm run cli -- import github <user> | portfolio <url> | linkedin <export.zip>   # saved for review on the Profile page
npm run cli -- contacts "Acme" acme.com "FPGA Engineering Intern"            # find + save + draft (prints JSON)
npm run cli -- drafts                                                          # (re)write pending drafts
npm run cli -- resume "FPGA Engineering Intern" jd.txt out.pdf Acme
npm run cli -- jds 4000                                                        # read missing JDs for list jobs now (visa / citizenship check), then re-rank
```
These commands only read the web, write to your database and write files. None of them sends a message or email. See [docs/agents.md](docs/agents.md) for running them from Claude Code or a ruflo swarm (optional).

## Private remote access without a payment card

Use Tailscale Personal to reach the app from your phone or another computer.
Your Windows laptop still runs the web app, worker, and database. Keep it
powered on and awake when you need access. This setup uses a private network
between your devices and requires no router port forwarding.

1. Install [Tailscale for Windows](https://tailscale.com/download/windows) and
   sign into a Personal account. Install Tailscale on the other device and
   join the same tailnet.
2. Start Internship Autopilot using the Windows setup above. If you have an
   existing database, run `npm run db:migrate` from the repo root after
   applying the patch, then restart the app and worker. Verify
   `http://localhost:3000` works on the laptop first.
3. From PowerShell on that laptop, run:

   ```powershell
   tailscale serve --bg localhost:3000
   tailscale serve status
   ```

   If prompted, follow the Tailscale link to enable HTTPS and retry Serve.
4. Open the HTTPS address printed by Serve on the second device while
   connected to Tailscale. Sign in with your existing Autopilot app password.

Use **Serve**, which keeps access inside your tailnet. Keep the app password
enabled. To remove the reverse proxy, run `tailscale serve reset`.

Tailscale Personal has no hosting charge. AI tailoring and outreach drafts
still require your own Anthropic API key. Without one, job tracking and base
resume rendering still work. If the laptop needs to be off while the app runs,
use a separate always-on host.

[Tailscale Serve documentation](https://tailscale.com/docs/reference/tailscale-cli/serve)
