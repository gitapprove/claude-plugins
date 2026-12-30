/// <reference path="../types/claude-code-shim.d.ts" />
// The ONE adapter for every Claude Code mods API call whose exact shape is UNVERIFIED in the
// docs this plugin was written from. register.ts calls nothing of this kind directly.
//
// On first load, check each function against
// .claude-plugin/types/claude-code/index.d.ts (written by Claude Code under --plugin-dir) and
// `claude plugin validate`. UNVERIFIED items:
//   - command.run args field name            -> commandArgs
//   - tool.call / tool.check input shape       -> bashCommand
//   - $.http.fetch signature and response      -> makeFetch / normalizeResponse
//   - $.process.run signature and result       -> runArgv / normalizeRun
//   - $.session.cwd() shape                    -> sessionCwd
//   - $.env.get(name) shape                    -> envGet
//   - prompt.submit context shape              -> withContext
//   - $.ui.toast second argument               -> toast (message only)
//   - $.ui.open result (isPlaced)              -> openPane
//   - $.ui.resolve(e) sync or async            -> resolveElements
//   - fetch response headers (Retry-After)    -> normalizeResponse
//   - what a hook returns to pass through from .catch -> passThrough
// Everything is normalized defensively and never throws out of a normalizer.

import type { FetchLike, FetchResponseLike } from "./lib/api.ts";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object";

// --- pure normalizers (unit-tested) ---

/** Arguments typed after a slash command. UNVERIFIED field name: try the likely ones. */
export function commandArgs(e: CcEvent): string {
  const v = e.args ?? e.arguments ?? e.text ?? "";
  return (Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : "").trim();
}

/** The Bash command of a tool.call / tool.check event. UNVERIFIED: read the likely places. */
export function bashCommand(e: CcEvent): string {
  const input = isObj(e.input) ? e.input : isObj(e.toolInput) ? e.toolInput : {};
  const c = input.command ?? e.command;
  return typeof c === "string" ? c : "";
}

/** Normalize whatever $.http.fetch resolves to into { ok, status, text() }. */
export function normalizeResponse(raw: unknown): FetchResponseLike {
  const r = isObj(raw) ? raw : {};
  const status = typeof r.status === "number" ? r.status : 0;
  const ok = typeof r.ok === "boolean" ? r.ok : status >= 200 && status < 300;
  // headers: a Headers-like (get) or a plain object. Only used for Retry-After.
  const rawHeaders = r.headers;
  const headers = {
    get(name: string): string | null {
      try {
        if (isObj(rawHeaders) && typeof rawHeaders.get === "function") {
          const v = (rawHeaders.get as (n: string) => unknown).call(rawHeaders, name);
          return typeof v === "string" ? v : null;
        }
        if (isObj(rawHeaders)) {
          const k = Object.keys(rawHeaders).find((x) => x.toLowerCase() === name.toLowerCase());
          const v = k ? rawHeaders[k] : null;
          return typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
        }
      } catch {
        // fall through
      }
      return null;
    },
  };
  return {
    ok,
    status,
    headers,
    async text() {
      if (typeof r.text === "string") return r.text;
      if (typeof r.text === "function") return String(await (r.text as () => unknown)());
      if (typeof r.body === "string") return r.body;
      if (isObj(r.body)) return JSON.stringify(r.body);
      if (typeof r.json === "function") return JSON.stringify(await (r.json as () => unknown)());
      if (isObj(r.data)) return JSON.stringify(r.data);
      return "";
    },
  };
}

export interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** The engine cut stdout at its output limit. */
  truncated?: boolean;
}

/** Normalize $.process.run's result. */
export function normalizeRun(raw: unknown): RunResult {
  const r = isObj(raw) ? raw : {};
  const code = r.exitCode ?? r.code ?? r.status ?? 0;
  return {
    stdout: typeof r.stdout === "string" ? r.stdout : "",
    stderr: typeof r.stderr === "string" ? r.stderr : "",
    exitCode: typeof code === "number" ? code : 0,
    ...(r.isStdoutTruncated === true ? { truncated: true } : {}),
  };
}

// --- calls into $ ---

/**
 * The part of `$` this mod uses, as a plain object that can be handed to any function. The
 * engine follows `$` only into functions declared at the top of a file or imported from the
 * mod's own files, and each use must be spelled `$.noun.event(...)`; register.ts's helpers are
 * nested in register() (their state is per registration), so each hook passes them this.
 */
export function hostOf($: CcApi): CcApi {
  return {
    command: { register: (options) => $.command.register(options) },
    ui: {
      open: (options) => $.ui.open(options),
      close: (options) => $.ui.close(options),
      resolve: (e) => $.ui.resolve(e),
      invalidate: (name) => $.ui.invalidate(name),
      toast: (message) => $.ui.toast(message),
    },
    store: {
      get: (key) => $.store.get(key),
      set: (key, value) => $.store.set(key, value),
      delete: (key) => $.store.delete(key),
    },
    clock: { every: (ms, fn) => $.clock.every(ms, fn) },
    http: { fetch: (url: string, init: unknown) => $.http.fetch(url, init) },
    process: { run: (argv: string[], init?: { cwd: string }) => $.process.run(argv, init) },
    env: {
      // the engine takes only a literal name here, so each variable the mod reads is listed
      get: (name: string) => {
        if (name === "GITAPPROVE_API_KEY") return $.env.get("GITAPPROVE_API_KEY");
        if (name === "GITAPPROVE_GITHUB_TOKEN") return $.env.get("GITAPPROVE_GITHUB_TOKEN");
        if (name === "GITAPPROVE_BASE_URL") return $.env.get("GITAPPROVE_BASE_URL");
        if (name === "GITAPPROVE_GIT_HOST") return $.env.get("GITAPPROVE_GIT_HOST");
        // over SSH the sign-in link is not opened on the far machine
        if (name === "SSH_CONNECTION") return $.env.get("SSH_CONNECTION");
        // the session's id, to link a pull request the mod opens back to this session
        if (name === "CLAUDE_CODE_REMOTE_SESSION_ID")
          return $.env.get("CLAUDE_CODE_REMOTE_SESSION_ID");
        if (name === "CLAUDE_CODE_BRIDGE_SESSION_ID")
          return $.env.get("CLAUDE_CODE_BRIDGE_SESSION_ID");
        return undefined;
      },
    },
    session: { cwd: () => $.session.cwd() },
    settings: { read: (of) => $.settings.read(of) },
    prompt: { submit: (options) => $.prompt.submit(options) },
  };
}

/** fetch over $.http.fetch. UNVERIFIED: assumed fetch-like (url, init). */
export function makeFetch($: CcApi): FetchLike {
  const f = $.http.fetch as (url: string, init: unknown) => unknown;
  return async (url, init) => normalizeResponse(await f(url, init));
}

/** Run argv (no shell) in cwd. */
export async function runArgv($: CcApi, argv: string[], cwd: string | null): Promise<RunResult> {
  const run = $.process.run as (argv: string[], init?: { cwd: string }) => unknown;
  return normalizeRun(await run(argv, cwd ? { cwd } : undefined));
}

/** Working directory of the session. UNVERIFIED: a string, or an object with a path. */
export async function sessionCwd($: CcApi): Promise<string | null> {
  try {
    const f = $.session.cwd;
    const v = typeof f === "function" ? await (f as () => unknown).call($.session) : f;
    if (typeof v === "string" && v) return v;
    if (isObj(v)) {
      const p = v.path ?? v.cwd;
      if (typeof p === "string" && p) return p;
    }
  } catch {
    // fall through
  }
  return null;
}

/** An environment variable. UNVERIFIED: (name) -> string | undefined, possibly async. */
export async function envGet($: CcApi, name: string): Promise<string | undefined> {
  try {
    const v = await ($.env.get as (n: string) => unknown)(name);
    return typeof v === "string" && v ? v : undefined;
  } catch {
    return undefined;
  }
}

/** Toast a message only (the second argument's shape is unverified). */
export function toast($: CcApi, message: string): void {
  try {
    void $.ui.toast(message);
  } catch {
    // a toast is never worth failing a hook
  }
}

/** Open the pane. Returns false when nothing can be drawn (headless / print mode). */
export async function openPane($: CcApi, id: string, title: string): Promise<boolean> {
  try {
    const r = await $.ui.open({ id, title, focus: true, closeOnEscape: true });
    if (isObj(r) && r.isPlaced === false) return false;
    return true;
  } catch {
    return false;
  }
}

/** The element functions for this render. UNVERIFIED whether resolve is sync. */
export async function resolveElements($: CcApi, e: CcEvent): Promise<CcElements> {
  return (await $.ui.resolve(e)) as CcElements;
}

/** Add context to a prompt.submit event. UNVERIFIED: context is treated as a string. */
export function withContext(next: CcNext, e: CcEvent, context: string): unknown {
  return next({ ...e, context });
}

/** What a hook returns from .catch to let the call go on. UNVERIFIED: undefined. */
export function passThrough(): undefined {
  return undefined;
}

/** Store reads/writes are documented; get may be sync or async. */
export async function storeGet($: CcApi, key: string): Promise<unknown> {
  try {
    return await $.store.get(key);
  } catch {
    return undefined;
  }
}
/** True when the value was stored; false on a quota error or when the store is unavailable. */
export async function storeSet($: CcApi, key: string, value: unknown): Promise<boolean> {
  try {
    await $.store.set(key, value);
    return true;
  } catch {
    return false;
  }
}
