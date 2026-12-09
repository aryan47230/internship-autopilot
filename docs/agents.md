# Running the new features from Claude Code or a ruflo swarm (optional)

Everything works without any agent tooling: the worker runs imports, contact searches and drafts
every minute, and the web app is where you review them. If you use Claude Code with
[ruflo](https://github.com/ruvnet/ruflo) swarms, the CLI is the integration point. Agents call the
same commands you would, so the safety rules hold no matter who runs them.

## Commands an agent can run

| Task | Command | Writes |
|---|---|---|
| Import profile data | `npm run cli -- import github <user>` / `portfolio <url>` / `linkedin <export.zip>` | a preview on the Profile page (you merge it) |
| Find contacts for a company | `npm run cli -- contacts "<Company>" [domain] [role]` | `contacts` rows + drafts, JSON on stdout |
| Rewrite pending drafts | `npm run cli -- drafts` | drafts on existing contacts |
| One-page resume for a role | `npm run cli -- resume "<Role>" [jd.txt] [out.pdf] [Company]` | `out.pdf` + `out.tex` |
| Record application emails | `npm run cli -- inbox <events.json> [--dry-run]` | application statuses (source `inbox`), then a Sheet sync |

### Application emails (`inbox`)

An agent that can read your mailbox (for example a Claude session with Outlook or Gmail access) turns
confirmation, assessment, interview, rejection and offer emails into a JSON array and runs `inbox`:

```json
[{ "kind": "applied", "company": "Acme", "role": "Software Engineer Intern", "date": "2026-12-02T14:05:00Z",
   "message_id": "<mailbox id>", "subject": "Thanks for applying", "from": "no-reply@acme.example", "url": null }]
```

`kind` is `applied`, `oa`, `interview`, `rejected` or `offer`. A job that isn't in the app yet is added
(source `email`). Statuses only move forward, a mid-submit application is never touched, each email is
recorded once, and an email with no role is applied only when you have exactly one application at that
company. Run with `--dry-run` first to see what would change. The app never reads or writes your mailbox.

A swarm can split a target list across workers (one company per worker, `contacts` for each),
then a reviewer worker reads the JSON and flags anything odd. The Contacts page shows the result.

## Rules for any agent

- Read mail only. Never send, move, delete, flag or mark mail as read.
- Never send a LinkedIn message, connection request or email. The app only stores drafts; sending is always you.
- Never log in to, automate or scrape LinkedIn. Use the data export, Hunter.io, the Brave Search API, or manual entry.
- Never add facts to the Profile directly; use `import`, which creates a preview you approve.
- Don't push to `main`; open a pull request.
