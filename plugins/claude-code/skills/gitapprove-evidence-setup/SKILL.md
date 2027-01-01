---
name: gitapprove-evidence-setup
description: Use when the user wants to set up GitApprove evidence collection in a repository, such as screenshot tests for changed UI, the `evidence:` section of `.gitapprove.yaml`, or the GitApprove/evidence GitHub Action.
---

# Set up GitApprove evidence

Evidence never runs a repository's own tests. For each pull request, GitApprove's agent reads the repository's tests as reference (fixtures, page objects, helpers, how the app starts and signs in) and writes its own capture scripts, which drive the changed screens and endpoints on the base and head revisions and attach screenshots, recordings, request and response captures, and timings to the matching parts of the review. The scripts assert nothing. This skill sets up what the agent needs (an app that builds and starts, and good reference tests) and nothing more.

## Ground rules

- Never commit, push, or open a pull request unless the user asks for it in this conversation.
- Never read, print, or write secrets: `.env*` files, credentials, tokens, API keys. A secret value goes in GitHub Actions `secret-env` or in GitApprove evidence variables (Organization page, Evidence, Variables), never in the repository.
- Never point a test at production or at real user data. Use seeded fixtures and the project's existing test-mode auth bypass.
- Never invent a `.gitapprove.yaml` key. An unknown key disables evidence for the whole pull request, so a typo costs the run.
- Show the diff of every file before writing it, and wait for a yes.

## 1. Detect the stack and test runner

- Read the manifests and lockfile: `package.json`, `pnpm-lock.yaml` / `yarn.lock` / `package-lock.json`, `pyproject.toml`, `go.mod`, `*.csproj`, `Gemfile`, `composer.json`.
- Identify the runner from its config: `playwright.config.*`, `cypress.config.*`, `vitest.config.*`, `jest.config.*`, `pytest.ini` or `[tool.pytest]`.
- Find the commands that already work (`test`, `test:e2e` scripts). Note the install command the lockfile implies.
- Find the web app's local URL and how it signs in, so a test can reach authenticated pages without real credentials.
- A repository with no tests needs no harness added by hand: the agent writes its scripts in the language's built-in framework (`node:test`, `pytest` or `go test`) for backend code, and with GitApprove's own Playwright for UI, starting the app inside the script. It cannot add a JVM, .NET, Ruby or PHP harness, so those languages need the repository's own test setup. Do not add a test framework just for evidence. Existing tests help the agent most when their setup (sign-in, seeded data, page objects) is easy to reuse.

## 2. Check Docker

- Run `docker info` quietly.
- Docker matters only if the app needs containers to start, for example `docker compose up -d` for a database. GitApprove's sandbox does not build the repository's Dockerfile.
- If the tests need Docker and it is not running, stop and report it. Do not install or start Docker without asking.

## 3. Read `.gitapprove.yaml`

- If the file exists, read it and note any existing `evidence:` keys. Leave unrelated sections alone.
- The evidence section is read from the default branch, and only for pull requests into it. Changes take effect after they merge.

## 4. Set only the evidence keys this repository needs

These are the keys GitApprove accepts (`lib/evidence/config.ts`; the Repository config section of the developers page):

- `enabled`: `true` or `false`. Default `true`: evidence is on for every repository of an organization that has it on, with no file at all. Set `enabled: false` to turn it off for this repository. Pull requests already start evidence runs by themselves, and an organization's first run starts its evidence add-on fee (see the pricing page), so say so if the user is about to add this file to a repository that had none.
- `sites`: up to 12 entries. Each has `label` (lowercase letters, digits, hyphens, up to 32 characters, unique) and optionally `previewUrlTemplate` (https, a public host, only the `{pr}` placeholder), `projects` (test runner project names), and `paths` (directory prefixes). A single-site repository can omit `sites`.
- `maxStatesPerChunk`: default and maximum 5.
- `containerTimeoutMinutes`: default 15, maximum 30.
- `runOnDrafts`, `runOnBotAuthors`: `true` or `false`. Default `false` for both.
- `trigger`: leave it out to follow the organization's setting, which by default is `for-review` (a run when the pull request opens, becomes ready or has a review requested, and on every push after that request). A repository can only narrow that: `on-ready`, `on-reviewer`, `on-ready-or-reviewer`, or `on-request` (only when someone with write access asks: the Run evidence button, or a pull request comment `/gitapprove evidence`). `skip`: a list of rules (`authors`, `labels`, `branches`, `base_branches`, `titles`, `draft`, `only_paths`) for pull requests that get no automatic run; a rule matches when all its keys do.
- `installCommand`: one line, up to 500 characters. Detected from the manifests when absent.
- `setupCommand`: one line, up to 500 characters. Runs in the checkout before the first capture script of each revision, once per instance, with the tests' environment and network (none by default). Use it for what the tests need built first, such as the app a Playwright `webServer` serves (`pnpm run build`). Playwright's `webServer` still starts the server.
- `installScripts`: default `true`. `performance`: default `true`.

Anything else is not configurable in this file. Say so in the report instead of adding a key. Test network, evidence variables, the number of capture scripts a run may keep, and the evidence source are set by an owner or admin on the Organization page or through the API, not here.

A minimal example, with only the keys the repository needs:

```yaml
evidence:
  sites:
    - label: app
      projects: ["chromium"]
      paths: ["apps/web"]
```

Set `installCommand` only when the detected command is wrong. Set `setupCommand` when the browser tests serve a built app (a `webServer` that runs `next start`, `vite preview` or the like) and the repository's CI builds it before the tests; mirror that CI step.

## 5. Make the app reachable for the agent's scripts

- GitApprove writes the screenshot scripts itself for each pull request; do not add screenshot tests for evidence.
- What helps: a test-mode sign-in the agent can reuse. Find the project's existing test-mode bypass or seeded fixture. If none exists, propose the smallest bypass behind an environment flag that is off in production builds, and show it before writing it.
- Use seeded data only. Never use production data, real accounts, or real credentials.
- Do not change existing tests.

## 6. Check the app starts the way the scripts will start it

- Run the setup command (if any) and start the app the way the Playwright `webServer` or the tests' setup does, locally. Confirm a changed page loads.
- Do not run anything against a deployed or shared environment.
- This checks the setup. It does not exercise GitApprove's runner.

## 7. GitHub Actions, only if the user wants it

Add this workflow only on request. The organization must first turn on "Accept evidence from GitHub Actions" and choose the GitHub Actions source (Organization, Evidence).

```yaml
on: pull_request
permissions:
  contents: read
  id-token: write
jobs:
  evidence:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - run: npm ci && npm run db:seed # the repository's own setup
      - uses: GitApprove/evidence@v2
        env:
          DATABASE_URL: ${{ secrets.DATABASE_URL }}
        with:
          pass-env: DATABASE_URL # capture scripts get the job env by default; a value carrying a credential is withheld unless named here (its credential part is still redacted from uploads (capture scripts and base setup; names match in any case and an unhonored declaration is logged)). secret-env withholds a name whatever it looks like.
```

Never use `pull_request_target` for this. The action refuses to run under it.

## 8. Show the diff and stop

- Show the full diff of every changed file.
- Wait for the user before any further change.

## Report

Give the report in this order:

1. Files changed, and each evidence key set with its value.
2. The sign-in bypass or setup changes, if any, and how the app was started to check them.
3. What was not set up, and why: unsupported settings, Docker missing, the GitHub Action not requested.
4. What a person still has to do: an owner or admin turns evidence on for the organization and sets any evidence variables on the Organization page; the config change is merged to the default branch; the first pull request is checked for a run.
