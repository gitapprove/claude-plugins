// Loose local types for the Claude Code mods API: only what this plugin uses.
// Claude Code writes the real types to .claude-plugin/types/claude-code/index.d.ts when
// the plugin is loaded with --plugin-dir; compare against them on first load.
// Ambient (no import/export) so the TypeScript files Claude Code loads directly need no
// import of this file; `/// <reference>` lines pull it in for the type-checker.

type CcNode = unknown;
type CcElement = (props: Record<string, unknown>) => CcNode;

interface CcElements {
  Box: CcElement;
  Text: CcElement;
  Button: CcElement;
  Link: CcElement;
  Markdown: CcElement;
  Input: CcElement;
  Select: CcElement;
}

type CcEvent = Record<string, unknown>;

type CcNext = ((e?: CcEvent) => Promise<unknown>) & {
  budget?: { remainingMs?: number };
  error?: { kind?: string };
};

type CcHandler = ($: CcApi, e: CcEvent, next: CcNext) => unknown;

interface CcRegistration {
  catch(handler: CcHandler): CcRegistration;
}

type CcOn = (
  event: string,
  matcherOrHandler: Record<string, unknown> | CcHandler,
  handler?: CcHandler,
) => CcRegistration;

interface CcApi {
  command: { register(options: Record<string, unknown>): unknown };
  ui: {
    open(options: Record<string, unknown>): unknown;
    close(options: Record<string, unknown>): unknown;
    resolve(e: CcEvent): unknown;
    invalidate(name: string): unknown;
    toast(message: string): unknown;
  };
  store: {
    get(key: string): unknown;
    set(key: string, value: unknown): unknown;
    delete(key: string): unknown;
    keys?(): unknown;
  };
  clock: { every(ms: number, fn: () => unknown): unknown; now?(): unknown };
  // method syntax, so a test fake may name narrower parameter types
  http: { fetch(url: string, init: unknown): unknown };
  process: { run(argv: string[], init?: { cwd: string }): unknown };
  env: { get(name: string): unknown };
  settings: { read(of: { key: string }): unknown };
  session: { cwd(): unknown; repo?: unknown };
  prompt: { submit(options: Record<string, unknown>): unknown };
}
