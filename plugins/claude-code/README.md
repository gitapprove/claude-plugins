# GitApprove for Claude Code

Review GitApprove pull requests without leaving Claude Code. The plugin adds:

- a pane with a pull request's outline, chunks, comment threads, checks, split, quiz and Actions runs
- a band above the prompt with the current branch's pull request
- `/gitapprove` commands
- a reminder before risky git and `gh` commands
- a local outline of your changes, with notes you can send to Claude
- skills for Quiz me and for setting up evidence

It never approves, merges or posts anything without an explicit action from you.

## Install

Needs Claude Code 2.1.287 or later: the CLI, or the Code tab in the Claude desktop app.

```
/plugin marketplace add GitApprove/claude-plugins
/plugin install gitapprove@gitapprove
```

## Get started

1. Run `/gitapprove-login`. Your browser opens (or use the printed link). Choose the organization,
   permissions, key name and lifetime, and press **Approve**.
2. Run `/gitapprove` to open the pane on the current branch's pull request, or `/gitapprove 142` for
   another. `/gitapprove-inbox` shows the pull requests waiting on you.

Signing in does not open the pane by itself. `/gitapprove-logout` revokes the key.

## Commands

Type `/gitapprove` to see every command with its description. Some common ones:

| Command                  | What it does                                             |
| ------------------------ | -------------------------------------------------------- |
| `/gitapprove [pr]`       | Open the pane                                            |
| `/gitapprove-inbox`      | Pull requests waiting on you                             |
| `/gitapprove-preflight`  | Outline your uncommitted and unpushed changes            |
| `/gitapprove-split [pr]` | A pull request's split, or propose one for local changes |
| `/gitapprove-runs`       | The branch's GitApprove Actions runs                     |
| `/gitapprove-search`     | Search your organization's code and pull requests        |
| `/gitapprove-quiz`       | Quiz me on a pull request                                |

Many commands that commit code or start billed work only say what they would do until you repeat them
with `--yes`. Some act at once: `/gitapprove-fix` commits fixes to the pull request's branch,
`/gitapprove-merge-queue add` and `/gitapprove-stack queue` queue a merge, and filing a follow-up
creates it.

## Configuration

Optional environment variables:

| Variable                  | Purpose                                                                 |
| ------------------------- | ----------------------------------------------------------------------- |
| `GITAPPROVE_GITHUB_TOKEN` | Your GitHub token, for comments and replies that GitHub shows as yours. |
| `GITAPPROVE_API_KEY`      | An API key instead of signing in, for machines with no browser.         |
| `GITAPPROVE_BASE_URL`     | Another server (default `https://gitapprove.com`).                      |
| `GITAPPROVE_GIT_HOST`     | Another git remote host, besides `git.gitapprove.com`.                  |

The plugin can do only what your key's scopes allow. The server refuses the rest.

## Guards

Before a git or `gh` command runs, the plugin checks it against the state it already has:

- A force-push to the default branch is denied.
- Any other force-push, a push or merge into the default branch while on it, and `gh pr merge` with
  unresolved threads, failing checks or unknown state ask you first.

The guards are a reminder, not a lock: use branch protection for that.

## GitApprove's git remote

To let git clone and push there, install the [CLI](https://gitapprove.com/developers/cli) and its
credential helper:

```sh
npm install -g @gitapprove/cli
gitapprove auth login
gitapprove auth git --host git.gitapprove.com
```

## MCP tools

The plugin does not include the MCP server. To give Claude GitApprove's tools, add it:

```sh
npx -y @gitapprove/mcp-server login
claude mcp add gitapprove -- npx -y @gitapprove/mcp-server
```

## What it costs

A local outline bills the lines of the code files it reads to your organization's plan, once per
distinct diff each calendar month. It is not available on a trial. Fix-all, AI review, splits and
agent runs are billed by GitApprove. Sending a note to Claude uses your Claude plan.

## Privacy and trust

- Your local diff is sent to GitApprove only when you press **Build outline** or run
  `/gitapprove-preflight`. It covers your branch's commits and uncommitted changes. Untracked files
  are sent only if you include them, and those that look like secrets only if you also say so.
- A note leaves your machine only when you send it to Claude or turn it into a GitHub comment.
- The plugin calls only your GitApprove server, and checks the branch's pull request every
  5 minutes.
- The sign-in key is kept, unencrypted, in the plugin's store under Claude Code's configuration
  directory. Tokens and keys are never written to logs, pop-ups or the pane.
- `/gitapprove-login` runs `hostname` and `uname` to name this computer on the approval page, and
  opens the link with `open`, `xdg-open` or `rundll32`.
- A plugin runs with your permissions and is not sandboxed. Read the code before you install it.

## Help

Email support@gitapprove.com. Never send a password, token or API key: support does not ask for one.

## License

[Apache License 2.0](LICENSE).
