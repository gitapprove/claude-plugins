# GitApprove for Claude Code

A Claude Code mod that brings GitApprove's reviewer surface into Claude Code. It adds a pane
for a pull request's outline, chunks, guidance, comment threads, checks, and split status;
a band above the prompt with the current branch's PR; guards on git and gh commands; slash
commands; a local outline of your changes; local notes for Claude; and a skill for setting up
evidence.

The mod is for the review loop while you code. Evidence runs, audit, and admin stay on the web
app, except the Git remote add-on switch (`/gitapprove-git-remote-addon`, which asks for
`--yes` before it changes billing). The mod never approves, merges, or posts anything without an explicit action from you.

Status: beta.

## Requirements

- Claude Code v2.1.287 or later.
- The Claude Code CLI, or the Code tab in the Claude Desktop app.
- The VS Code extension is unverified: the mods reference does not document it.

## Install

The repository is private today, so you need access to it before the marketplace can read it.

```
/plugin marketplace add GitApprove/claude-plugins
/plugin install gitapprove@gitapprove
```

To load a local copy for development from the repository root:

```sh
claude --plugin-dir ./plugins/claude-code
```

## Sign in

Run `/gitapprove-login`. It prints a link to GitApprove with a code filled in (and opens it when
there is a browser on this computer). Signed in there, you pick the organization, keep or untick
permissions, name the key, choose when it expires (90 days unless you change it, or never) and
press **Approve**; a notice in Claude Code confirms it. The key is kept in the mod's own store
(a file under Claude Code's configuration directory, not encrypted) and sent only to the server that
issued it. `/gitapprove-logout` revokes it; it is also listed with your API keys, where you can
revoke it.

Where no browser is available at all, set `GITAPPROVE_API_KEY` instead; when set it wins over the
sign-in.

## Configuration

Set these in the environment Claude Code runs in.

| Variable                  | Required          | Purpose                                                                                                                                                                |
| :------------------------ | :---------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GITAPPROVE_API_KEY`      | No                | A personal API key, instead of `/gitapprove-login`. The mod can do only what the key's scopes allow.                                                                   |
| `GITAPPROVE_GITHUB_TOKEN` | For GitHub writes | Your GitHub token. Used for comments and replies that GitHub publishes under your name. Optional for follow-ups: it only adds the link reply.                          |
| `GITAPPROVE_BASE_URL`     | No                | Defaults to `https://gitapprove.com`. Change it only for a self-hosted or staging server.                                                                              |
| `GITAPPROVE_GIT_HOST`     | No                | Another git remote host (staging or self-hosted) for the credential helper check and for finding the repository of a checkout. `git.gitapprove.com` is always counted. |

Every member creates their own personal API keys, by signing in as above or on the account page
(Account, Personal API keys: `https://gitapprove.com/account#api-keys`), with no more than their role
allows. A key belongs to its creator, expires when its creator chose (90 days is the default), and
stops working when they leave the organization. The mod never stores the GitHub token.

### Which repository this checkout is

The mod finds the repository from the checkout's git remotes. A GitHub-style `origin`
(`git@github.com:acme/app.git`, `https://github.com/acme/app.git`) names it, as always. A checkout of a
repository on GitApprove's git remote has no such origin: its remote is
`https://git.gitapprove.com/<org id>/<repository id>.git`. When `origin` is such a URL, or the checkout
has no `origin`, the mod takes the GitApprove remotes it finds (`origin` first, then the others by
name; never `gitapprove-fork`, the remote `/gitapprove-fork create` adds for the session's fork) and
asks `GET /api/v1/repos/<repository id>/clone-url` (`read` scope) for the repository's `owner/name`. The
answer must carry that very clone URL, so an id that is not a repository of your organization names
nothing. The name is remembered for the session; a failed lookup (no key, a fork's id, another
organization, the server down) is not asked again for a minute, and the checkout then has no
repository: the Runs tab and the rest of the pane say so, and nothing is guessed from the ids. The
hosts that count are `git.gitapprove.com` and those in `GITAPPROVE_GIT_HOST`. The default branch is
read from `origin` only, so a GitApprove remote under another name diffs from `HEAD`.

### API key scopes

| Scope              | What the mod can do with it                                                                                                                                                                                                                                      |
| :----------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `automations:read` | `/gitapprove-automations`.                                                                                                                                                                                                                                       |
| `read`             | Read PRs, chunks, guidance, evidence summaries and their run logs, the inbox view, the Queue, your quiz progress, and `/gitapprove-search`.                                                                                                                      |
| `comments:write`   | Post a GitHub comment on a PR, reply to, resolve, or unresolve inbox threads, file follow-up tickets, chat, and start or answer a quiz as the key's principal.                                                                                                   |
| `fixes:write`      | Start fix-all on a PR, and file follow-up PRs. GitApprove commits the changes to a branch.                                                                                                                                                                       |
| `merge:write`      | Add a PR to GitApprove's merge queue (it merges into the base branch once the checks pass) and take it out.                                                                                                                                                      |
| `actions:read`     | `/gitapprove-runs list`, `view` and `logs`, and the pane's Runs tab: read the repository's workflow runs, jobs and logs.                                                                                                                                         |
| `actions:write`    | `/gitapprove-runs rerun`, `cancel` and `dispatch`: start or stop runs. A run uses billable compute on GitApprove.                                                                                                                                                |
| `deps:read`        | `/gitapprove-alerts`: read this repository's open dependency alerts.                                                                                                                                                                                             |
| `deps:write`       | `/gitapprove-alert-fix`: fix a dependency alert, or all fixable alerts (one combined pull request by default; grouped grouping opens one maintained pull request per configured group or package; reasons on alerts it cannot fix; commits code; needs `--yes`). |
| `splits:write`     | Plan, build, and publish a PR split. Publishing needs your GitHub login and write access to the repository.                                                                                                                                                      |
| `local:review`     | Build the Matryoshka outline of local, uncommitted changes.                                                                                                                                                                                                      |
| `git:write`        | `/gitapprove-fork create`: fork the repository on GitApprove's git remote for this session.                                                                                                                                                                      |
| `prs:write`        | `/gitapprove-fork pr <title>`: open a pull request from the session's fork into the default branch.                                                                                                                                                              |
| `pages:read`       | `/gitapprove-pages`: read the repository's GitApprove Pages site.                                                                                                                                                                                                |
| `billing:write`    | `/gitapprove-git-remote-addon on` and `off`: switch the Git remote add-on (asks for `--yes` first; org owner or admin).                                                                                                                                          |

With `secret-scanning:read` and the maintain role on the repository, the PR tab also counts the
repository's open secret alerts.

With `code-scanning:read`, the PR tab lists the pull request's open code scanning alerts.

A feature whose scope the key lacks is refused by the server. The mod does not add scopes or work
around a refusal.

## Conflicts

`/gitapprove-pr conflicts` shows the files of the current pull request that conflict with its base
branch, each with conflict markers, never cut (`GET /api/v1/prs/{id}/conflicts`, `read`). Binary,
very large and credential-shaped files show no text. It works for pull requests on GitApprove's git
remote; others are refused by the server. It only reads: resolve in the web app, the CLI or MCP.

## Provenance

A pull request the mod opens (`/gitapprove-fork pr`) is declared as written by an agent, `Claude
Code`, with this session's claude.ai link when the session has one the mod can read
(`CLAUDE_CODE_REMOTE_SESSION_ID` in a cloud session, `CLAUDE_CODE_BRIDGE_SESSION_ID` with Remote
Control connected). Only the name and the link are sent, never a prompt. Where approval rules ask
for someone other than the person behind an agent, that applies to it.

The mod makes no commits of its own. To the trailer Claude Code gives the model for the commits it
writes, the mod adds `Claude-Session:` with the same claude.ai link, which GitApprove records on
each commit. It adds nothing when the session has no link, when the trailer already names a
session, or when you turned off commit attribution (`attribution.commit: ""`) or its session link
(`attribution.sessionUrl: false`). The link is part of the commit message, so whoever can read the
repository can read it. The model writes the trailer, so a commit made without it (your own, or one
where the model left it out) carries no link.

## Commands

| Command                                                                                                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :------------------------------------------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/gitapprove [pr]`                                                                                      | Open the pane on the current branch's PR, or on the PR you name (number or id).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/gitapprove-login`, `/gitapprove-logout`                                                               | Sign in by approving this computer in your browser, or revoke that key and remove it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/gitapprove-inbox`                                                                                     | Open the Queue tab: PRs awaiting you.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `/gitapprove-architecture [map]`                                                                        | The architecture rule violations on this repository's default branch, and the files that could not be checked; `map` shows the repository's architecture map instead. Read only (`read`). Check your own changes with `gitapprove architecture check`. The PR tab links to the Architecture tab.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `/gitapprove-automations [id]`                                                                          | The organization's automations with their state and last run, or one's runs with their cost and links. Read only (`automations:read`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/gitapprove-explain <thread-key>`                                                                      | Show GitApprove's explanation of one thread on the current PR.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `/gitapprove-followup <thread-key> [pr\|jira\|linear] [comment-node-id]`                                | With no kind, show what can be filed for a thread's follow-ups. With a kind, file it: a Jira or Linear ticket, or a draft stacked PR (which commits code, so the command is not immediate).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `/gitapprove-fix`                                                                                       | Start fix-all on the current PR. It writes to the PR branch, so it is not an immediate command.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/gitapprove-fix log`                                                                                   | Print what the fix-all run started from this session did: its agents' work and every command they ran in their sandbox, with output. Read only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `/gitapprove-ai-review --yes`                                                                           | Ask for the AI review of the current PR when it is from a fork, which automatic review leaves out (organization members, premium plans, `comments:write`). It posts review comments and is billed; without `--yes` it only says what it would do.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `/gitapprove-merge-queue [status\|add\|remove]`                                                         | With no argument, show where the current PR is in the merge queue. `add` queues it: GitApprove tests it in a batch and merges it into the base branch once the checks pass. `remove` takes it out. Neither is immediate, and the action must be named.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `/gitapprove-version [list\|new …\|build <id>\|stop <id>\|close <id> original\|version]`                | A different version of the current PR (High plan, billed). `new` takes a preset (`simpler`, `architecture`, `smaller`, `performance`, `no-dependency`) and/or your own words and only writes a plan; `build` builds it and opens a draft PR; every write asks for `--yes`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `/gitapprove-stack [status\|queue]`                                                                     | With no argument, show the stack the current PR is in: its members bottom first, their state and CI, the stack's status and the branch it lands on. `queue` queues the whole stack: GitApprove tests it in one run and merges every member into the base branch, bottom first, once the checks pass (`merge:write`). Not immediate, and the action must be named.                                                                                                                                                                                                                                                                                                                                                                                               |
| `/gitapprove-runs [list\|view <n>\|logs <job>\|rerun <n>\|cancel <n>\|dispatch <workflow>]`             | GitApprove Actions runs of the current branch. With no argument, list them (`list --all` for every branch, `--workflow <file>` for one workflow). `view <n>` shows a run's jobs and steps and its link; `logs <job>` prints a job's whole log (the job by id, key or name; `--run <n>` for a run other than the latest). `rerun <n> [--failed]`, `cancel <n>` and `dispatch <workflow> [--ref <branch>] [--input name=value ...]` start or stop runs: they are not immediate, the action must be named, and each does nothing until you repeat it with `--yes`. Without it the command says what it would do and sends nothing. A dispatched workflow runs with the repository's secrets.                                                                       |
| `/gitapprove-preflight`                                                                                 | Build the outline and show notes for uncommitted local changes. No PR needed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `/gitapprove-split [pr]`                                                                                | Show the split for a PR. With no PR, ask Claude to propose a local split.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `/gitapprove-fork [create \| pr <title>]`                                                               | With no argument, say what `create` does; nothing is sent. `create` forks the repository on GitApprove's git remote for this session (`git:write`) and adds a git remote named `gitapprove-fork` that points at the fork (or repoints it). Not immediate, and the action must be named. `pr <title>` opens a pull request on GitApprove from the current branch of the fork (push it to `gitapprove-fork` first) into the default branch (`prs:write`); GitApprove follows later pushes to the fork's branch. Not immediate, and the action must be named.                                                                                                                                                                                                      |
| `/gitapprove-evidence-logs [base\|head] [install\|run\|egress]`                                         | Print one evidence log of the current PR's run: the install output, the test commands, or the network egress. Defaults to head and run. Read-only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `/gitapprove-search <query> [--type code\|symbol\|repo\|pr] [--repo owner/name] [--regex] [--cursor c]` | Search your org on GitApprove (`GET /api/v1/search`, `read`): code (the default) and symbols across every repository the org has on the git remote, or repository names, or pull requests (`#123` finds that PR). Code matches print as `repo:path:line`; the answer says when code search is not deployed, the `--cursor` for the next page when more matched, and which repositories are not indexed yet. Read-only.                                                                                                                                                                                                                                                                                                                                          |
| `/gitapprove-pages`                                                                                     | The repository's GitApprove Pages site (address, visibility, source, current deployment) and the address of the current branch's PR preview, when one is ready (`pages:read` and `read`). Read-only: setting up, deploying and sharing a site are done in the web app, the CLI (`gitapprove pages`) or the `deploy-pages` action.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `/gitapprove-git-remote-addon [status\|on [organization\|enterprise]\|off]`                             | The organization's Git remote add-on. With no argument (or `status`), show whether it is on, its tier, both tiers' prices and the seats it counts (`read`, org owner or admin). `on`, `on team`, `on enterprise` and `off` switch it (`billing:write`): not immediate, and each does nothing until you repeat it with `--yes`. Without it the command says what it would do and sends nothing. Off makes the organization's repositories on the git remote read-only at once and revokes its write tokens; after 90 days off the stored remote data is deleted, with owners and admins emailed 30, 7 and 1 day before, and turning it back on before then keeps it. The status shows the deletion date while that clock runs.                                   |
| `/gitapprove-alerts`                                                                                    | This repository's open dependency alerts (`GET /api/v1/repos/{repo}/dependency-alerts`, `deps:read`), most severe first: the package, installed version, fixed version and advisory. Each alert links GitHub's Dependabot alert and its open fix pull request when there is one, and shows its last fix attempt's outcome and reason when that opened no pull request. Read-only: dismissing an alert hides a known risk, so the mod does not offer it (use the web app or `gitapprove deps dismiss`). Advisory text is third-party data.                                                                                                                                                                                                                       |
| `/gitapprove-alert-fix <number>\|all [--yes]`                                                           | Fix one open dependency alert, or every fixable alert (`POST /api/v1/repos/{repo}/dependency-alerts/{number}/fix` and `.../fix-all`, `deps:write`, maintain role): GitApprove commits the fixes it can make (one combined pull request by default; grouped grouping opens one maintained pull request per configured group or package against the entry's target branch) and shows its reason on any alert it cannot fix, billed like a dependency update including when the agent gives up. A manual fix follows the repository merge setting, may exceed the open-pull-request cap, and is never suppressed by another updater, inactivity, or a closed fix pull request. Not immediate, and without `--yes` it only says what it would do and sends nothing. |
| `/gitapprove-pr conflicts`                                                                              | The files of this branch's pull request that conflict with its base, with conflict markers (`read`; pull requests on GitApprove's git remote). Read-only. See [Conflicts](#conflicts).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

`/gitapprove-quiz` is a skill, not a mod command: it asks Claude to run Quiz me with you (see
[Quiz me](#quiz-me)). Claude Code may list it under the plugin's namespace as
`/gitapprove:gitapprove-quiz`.

The pane has tabs: Queue, PR, Threads, Checks, Split, Local, Quiz (key 7), and Runs (key 8). The PR
tab shows auto-approve's recommendation in recommend mode (never an approval) and whether auto-approve is waiting for comments to be addressed, links the PR's GitApprove Pages preview while one is ready, and says whether its preview environment is active, waiting for a slot, or why it expired (restoring one is done in the web app, the CLI or MCP). When the repository has Optimize CI on, the Checks tab also shows the PR's CI tier (T0 to T3), why, what runs and what is held, and what was skipped or reused for it (read only, `GET /api/v1/prs/{id}/ci-tier`). When the repository has test attestations on, it also shows how many attested test files CI skipped and audited on the PR's head, the saving against the last full run, who attested, the level and the audit state (read only, `GET /api/v1/prs/{id}/attestations`).

### Agent CI budget

When the current pull request is agent work and an agent CI budget binds it, the Checks tab shows
the burn (used and percent, the mode, and "advisory" on a GitHub-hosted repository) and, from 80%,
the advice addressed to the agent: batch your pushes, drop to the smoke tier, or ask a human, and
why the pull request is treated as agent work (commit trailers, the branch prefix, an agent
account, GitApprove's own agent, an API key marked as an agent's, or an owner's override). It
only reads (`GET /api/v1/prs/{id}/ci-burn`, `read`), loads with the PR and makes no extra request
when no budget applies. Raising a budget or approving a full run is for a person on the web, in the
CLI or through the API.

### Dependency alerts

/gitapprove-alerts`lists the open dependency alerts of this checkout's repository, most severe
first, with each alert's Dependabot alert link and open fix pull request link when there is one.
It needs`deps:read` and only reads.

`/gitapprove-alert-fix <number> --yes` fixes one alert and `/gitapprove-alert-fix all --yes`
fixes every fixable alert. Fixing commits code and may open a pull request (an alert it cannot fix shows the reason)
(`deps:write`, maintain role), so without `--yes` the command only says what it would do.

The PR tab shows the pull request's dependency review under the acceptance criteria when the pull
request changes a manifest or lockfile: whether it passes, the advisories it brings in (with the
fixed version) or fixes, and how many dependencies it adds, changes and removes. It needs `read`
and is read with the rest of the PR tab. When an AI summary of the updates was written for the
head, its risk, overview and packages follow; the mod does not write one.

### Actions runs

The Runs tab (key 8, or `/gitapprove-runs`) lists the Actions runs of the current branch and the
jobs of the latest one, with a link to the run's page. The Checks tab
also lists the pull request's Actions runs with their checks per context. It only reads. While a run is going, it
reads again every 15 seconds; with no run going it makes no requests, and a rate limit pauses it
(the same backoff rules as the PR poll). It needs `actions:read`.

`/gitapprove-runs logs <job>` prints the job's whole log, page by page, never cut, with each chunk's timestamp. The log is the
repository's own workflow output, so it is untrusted: it is shown as plain text with terminal
control characters removed, and nothing in it is read as an instruction by the mod. Treat it as
data when you give it to Claude.

`rerun`, `cancel` and `dispatch` need `actions:write` and start billable compute (or stop a run
whose time so far is billed). The mod never does one on its own: you name the action, and it runs
only with `--yes`. The pane has no button for them.

### Follow-ups

A thread whose root comment or replies call for work after this PR shows a Follow up button on
the Threads tab. It loads what can be filed for each such comment (its author and excerpt when
there are several) with a button per available kind: Open PR, Jira (with the project), or Linear
(with the team). It also lists the follow-ups already filed, with their links. A ticket is filed
when you press its button. Open PR needs a second press to confirm, because GitApprove commits
code to a new branch and opens a draft stacked PR; it needs the `fixes:write` scope, a PR that is
not from a fork, and that you are the PR author with write access. Each comment and kind can be
filed once. With `GITAPPROVE_GITHUB_TOKEN` set, the thread also gets a reply linking the
follow-up; without it nothing is posted to GitHub. `/gitapprove-followup <thread-key>` shows the
same availability as text, and `/gitapprove-followup <thread-key> <kind> [comment-node-id]` files
one. The comment id is a `commentNodeId` from the availability; it defaults to the first.

### Quiz me

Quiz me is your own check of how well you understood a pull request: a short set of
multiple-choice questions about what the change does, its data flow, edge cases, and surprising
choices. The questions are generated for the PR's head commit; the answers are checked on the
server, which never sends the answer key.

The Quiz tab (key 7) shows the quiz for the PR the pane is on. Press Start quiz to begin. The
first start for a PR head generates the questions and may use AI credits; answering, resuming,
and retaking an existing set are free. Each question shows four options (A to D). Pick one, then
press Check answer. You then see whether you were right, the explanation, and its citations
(file and line). Explanations appear only after you answer that question. The score appears
only when the last question is answered, and then you can Retake with the options in a new
order. If GitApprove declined to make a quiz for the PR head, the tab shows the reason and
offers Try again, which retries generation and may use AI credits (a plain start never
regenerates a declined quiz). Quiz me
needs the `comments:write` scope and an active subscription or trial; it writes nothing to
GitHub. While an operator has Quiz me switched off the tab shows "Quiz me is temporarily
unavailable."

`/gitapprove-quiz` (the `gitapprove-quiz` skill in `skills/`) asks Claude to run the quiz with
you in the conversation instead. Claude shows each question, waits for your choice, and passes it
on. It does not answer for you, and it does not hint at or reveal answers, unless you explicitly
ask it to take the quiz for you. It needs the GitApprove MCP tools (`get_quiz`, `start_quiz`,
`answer_quiz_question`) or the CLI (`gitapprove quiz show|start|answer`); without them, use the
Quiz tab.

### Backend cases

The Evidence line says how many backend cases the run has and names each mismatched one with what
was expected and what head answered. The mod does not add the cases as tests: that commits code, and
the web app, `gitapprove evidence add-tests` and MCP show the diff before doing it.

### Evidence is on by default

Evidence is generally available and on by default for every organization (an owner or admin can
switch it off in the Organization settings) and for every repository: a repository needs no
`.gitapprove.yaml` to have it, and `evidence: { enabled: false }` in that file on the default branch
turns it off for that repository. The Evidence line says "off for this repository" then (or when the
file could not be read); the evidence skill sets the file up. The add-on's monthly fee starts with
the organization's first run, which is its next pull request.

### Acceptance criteria

When the pull request links a Jira or Linear ticket with acceptance criteria, the PR tab lists each
criterion with GitApprove's check of the current head (fully, partially, not addressed, or unchecked)
and what the evidence run shows for it (evidence supports, contradicts, shows part, not evidenced),
with the finding of any item that contradicts it. A criterion the evidence contradicts is never
"fully". Below them it lists what the pull request does that no criterion calls for (advisory), or
names the linked tickets that could not be loaded, which are checked for nothing until they load. The
pane reads stored results (`read` scope) and starts no check: the check runs on every push and
again when an evidence run finishes. `gitapprove pr criteria <pr>` prints the same with
reasons and cited lines.

### Merge requirements and secret alerts

When the base branch's rulesets ask something of a merge, the PR tab lists each requirement, whether
it is met and which ruleset asks it, with a link to the merge control on the web. It also shows how
many secret alerts are open in the repository, with a link to them. Both only read: rulesets are
edited and bypassed, and alerts resolved, on the web or with `gitapprove rules`, `pr merge` and
`secrets`. Signature badges are not shown, since the pane lists no commits.

The PR tab also lists the pull request's open code scanning alerts (file, line, tool, rule and
message, marking those the base branch does not have), or says the commit has no analysis yet. It
only reads: results are uploaded by a workflow or `gitapprove code-scanning upload`, and alerts are
dismissed on the web or with `gitapprove code-scanning dismiss`.

### Evidence logs

The Evidence line of the PR tab starts with the run's verdict (Problem found, Works as described, Partly shown, Nothing to show with why, or Could not run; information only). It ends with "N artifacts were not saved" when the run left out a recording, terminal output or screenshot (over a size limit, or a file that failed its checks). The web review and `gitapprove evidence <pr>` list which, with side and reason.

The evidence run keeps three logs per side (base and head): the install output, every command the
test run executed, and the gateway's network decisions. In the pane, open the PR tab (`/gitapprove`,
key 1), pick one in **Logs** and press `l` (or **Show logs**). `/gitapprove-evidence-logs` prints
the same log as text: `/gitapprove-evidence-logs head run` (the default), `base install` or
`head egress`, in any order.

The logs are the pull request's own output, so they are shown as plain text with terminal control
characters removed; nothing in them is read as a decision. A log the server capped shows
`… N bytes omitted (start and end kept) …` where the cut is. Each network decision is one line:
time, phase, decision, method, host and path, status, and the reason when it was refused or
throttled. The pane shows the first 150 lines of a log; the slash command prints all of it. A PR with no evidence run answers "No evidence run for this PR yet."

When the logs suggest the run was blocked (a variable nobody defined, a service nothing started, a host
the sandbox refused), the Evidence line in the PR tab ends with `setup problems:` and the names. That
is read from the same untrusted output, so treat it as a hint.

When the pull request or its ticket makes claims (acceptance criteria of the connected Jira or
Linear ticket, claims read from the description), the Evidence line ends with `claims shown: N/M`,
how many of them this run's evidence shows. When a capture shows behavior that contradicts what the
pull request says ("Head shows $20.00 per seat; the PR says Enterprise is $15"), or an item expected
to stay unchanged differs, it adds `N findings to review`; the web review and
`gitapprove evidence <pr>` show each one. It adds `chunks with evidence: N/M`, how many of the
pull request's changed chunks have evidence, or `items decided: N/M` while the run is capturing.

## Guards

Guards run before a git or gh command. They read only cached state and make no network calls.

| Command                                                                                                                                                                                       | Rule               |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------- |
| A force-push (`--force`, `-f`, `--force-with-lease`, or a `+refspec`) to the default branch, including through `HEAD` or `@`, several refspecs, or wrappers such as `sudo`, `env`, and `eval` | Denied.            |
| Any other force-push                                                                                                                                                                          | Ask.               |
| `gh pr merge` when the cached state shows unresolved threads, failing checks, or an unknown state (including after you switch branches since the last poll)                                   | Ask. Never denied. |
| `git merge` or `git push` into the default branch while on it                                                                                                                                 | Ask.               |

The guard has no approval check, because the GitApprove API does not expose approval state. The
guard never turns a deny from your own permission rules into an ask.

A hook that throws or times out is skipped, and the command then runs. The guards are a
reminder, not a lock. Branch protection on GitHub is the real lock.

## Git remote

GitApprove's git remote serves repositories to standard git over HTTPS. For the agent's git to
clone, fetch and push there, install the CLI's credential helper once on the machine (the CLI is
in `cli/` of the GitApprove repository; see its README):

```sh
gitapprove auth login          # your API key (git:read to clone; git:write to push to a fork)
gitapprove auth git --host git.gitapprove.com
```

`auth git` sets `credential.https://<host>.helper` to `!gitapprove git-credential` (after an empty
helper, so a keychain never keeps these tokens) and `useHttpPath`. git then asks the helper for a
token for each repository; it mints a short-lived repo-scoped token with your API key, write when
the key and the repository allow it and read otherwise. No token passes through the conversation,
the mod or MCP.

The mod checks, without network calls, each Bash `git clone`, `fetch`, `pull`, `push`,
`ls-remote` or `remote add` that uses the git remote (by URL, or through a remote of the checkout).
If the helper is not installed for that host, it shows one warning per session with the command to
run. It never blocks the command.

An agent session pushes to its own fork rather than to the repository: `/gitapprove-fork create`
creates one and points the `gitapprove-fork` remote at it, and `/gitapprove-fork pr <title>` opens a
cross-fork pull request from the pushed branch, reviewed and merged in GitApprove like any other.
The status band shows the pull request's checks (`no checks` when CI has reported nothing for the
head). The mod does not merge native pull requests or report commit statuses: merging is a review
decision made in the web app, the CLI or MCP, and statuses come from CI. Delete the fork when the
work is merged (`gitapprove repo fork-delete <repo> <fork-id> --yes`).

## Local outline and Claude notes

`/gitapprove-preflight` sends the diff from the merge base with the default branch to GitApprove,
which returns a Matryoshka outline. That diff covers the commits on your branch plus your
uncommitted changes. Untracked files are sent only if you turn on "Include untracked files" after
seeing the list, and those that look like secrets (`.env`, key and credential files) only if you also
turn on "Also send files that look like secrets". A file whose patch is over 3.9 MiB is never sent, and a request holds at most 3,000 files and 3.9 MiB. Each distinct diff is billed in full for the lines of the code files the outline
reads. Resending the identical diff in the same calendar month is free; any change makes a new
diff. The mod caches the outline by diff hash on your machine.

A Claude note is a local comment on a line of a local diff or outline. Notes are stored on your
machine, keyed by repository and branch. A note goes to Claude only when you choose "Send to
Claude". A note becomes a GitHub comment only when you convert it, for the current branch's PR,
and only when its line is in that PR's diff.

## MCP tools

The plugin does not start GitApprove's MCP server yet. To give Claude the GitApprove tools, set up
the server separately; the
[MCP developers page](https://gitapprove.com/developers/mcp) explains how. Bundling the server in the
plugin waits on publishing the `@gitapprove/mcp-server` npm package. The server exposes tools for
PR listing and detail, diff chunks, comments, review guidance, evidence, follow-ups, the quiz, and the split tools. Its
source is `mcp/src/index.ts`.

## Skills

`gitapprove-quiz` is described under [Quiz me](#quiz-me).

### Evidence skill

`gitapprove-evidence-setup` (in `skills/`) sets up evidence in a repository. It detects the test
runner, reads `.gitapprove.yaml`, sets only the evidence keys the repository supports, adds
screenshot tests where changed UI has none, runs one local capture, and reports what it could not
set up. It shows every diff before writing and never commits or pushes.

## Billing

- A local outline bills the reviewed lines to your organization's GitApprove plan. Each distinct
  diff is billed in full for the lines of the code files the outline reads. Resending the
  identical diff in the same calendar month is free; any change is a new diff.
- A local outline is not available on a trial, because a trial's allowance counts pull requests.
- Sending a note to Claude uses your own Claude plan.
- A fix generated locally in the mod is free.
- Fix-all runs on GitApprove's side. It is available on High, BYOK, and Passthrough plans only,
  and needs no GitHub token.

## Privacy and trust

- The mod sends your local diff to GitApprove only when you press Build outline or run
  `/gitapprove-preflight`.
- A note leaves your machine only when you send it to Claude or convert it to a GitHub comment.
- The mod itself calls only `GITAPPROVE_BASE_URL`. The MCP server, if you set it up, makes its own
  calls.
- The mod polls the current branch's PR every 5 minutes and backs off on rate limits. It uses your
  API key's 300 requests/hour budget lightly.
- Local git commands are read-only: `rev-parse`, `symbolic-ref`, `remote get-url`, `merge-base`,
  `diff`, and `ls-files`. The mod never makes a commit.
- Splitting a local change runs through Claude, so every git and gh command runs under your own
  tool permissions and credentials. Claude creates a branch or PR only for a group you approve.
- The mod does not write tokens or keys to logs, toasts, the band, or the pane.
- `/gitapprove-login` runs `hostname` and `uname` to name this computer on the approval page, and
  `open`, `xdg-open` or `rundll32` to open the link.
- A mod runs with your permissions and is not sandboxed. Read the code and this README before you
  install it.
- To list the hooks and the calls the plugin makes, run:

```sh
claude plugin validate ./plugins/claude-code
```

## Organization rollout

Claude Code's managed settings control mods for a whole organization: `allowManagedModsOnly` and
`prependPlugins`. Those settings are Claude Code's own. GitApprove builds nothing for rollout.

## Changes

- Commits Claude writes in a session with a claude.ai address carry that link in a
  `Claude-Session:` trailer. See [Provenance](#provenance).

- `/gitapprove-pr conflicts` shows the current pull request's conflicts, and a pull request opened
  by `/gitapprove-fork pr` is linked to the session. See [Conflicts](#conflicts) and
  [Provenance](#provenance). Under the acceptance criteria, the PR tab lists what the pull request
  does that no criterion calls for.

- `/gitapprove-pages` shows the repository's GitApprove Pages site and the current branch's PR
  preview (read-only), and the pane's PR tab links the preview while one is ready.

- `/gitapprove-alerts` lists this repository's open dependency alerts (with Dependabot alert and
  fix pull request links), the PR tab shows the pull request's dependency review, and
  `/gitapprove-alert-fix <number>|all --yes` fixes alerts (one combined pull request by default; grouped grouping opens one maintained pull request per group or package). See
  [Dependency alerts](#dependency-alerts).

- `/gitapprove-runs` and the pane's Runs tab show a branch's GitApprove Actions runs, jobs and
  logs, and rerun, cancel or dispatch them after `--yes`. See [Actions runs](#actions-runs). The
  Actions API paths the mod calls are all in `hooks/lib/runs.ts`.

- `/gitapprove-search` searches the org's code, symbols, repositories and pull requests on
  GitApprove from Claude Code (read-only).

- `/gitapprove-fork` forks the repository on GitApprove's git remote for the session, and a
  warning appears once when the agent's git uses the git remote without the CLI's credential
  helper. See [Git remote](#git-remote).

- The pane's PR tab lists the PR's chunks most risky first, under "Chunks by risk", when the PR
  has an AI risk ranking (`GET /api/v1/prs/{id}/chunk-risk`, the ranking the review page's Risk
  sort shows; the pane reads a stored ranking and never makes one, so it costs nothing). Without
  one it lists every chunk in file and line order with its tags, under "Chunks". The heuristic
  `reviewScore` field of `GET /api/v1/prs/{id}/chunks` stays removed.

## Help

Questions and problems: email support@gitapprove.com. Never send a password, a token or an API key: support does not ask for one.

## License

[Apache License 2.0](LICENSE).
