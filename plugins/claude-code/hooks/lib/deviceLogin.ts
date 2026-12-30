// Signing in by browser approval: the OAuth 2.0 Device Authorization Grant (RFC 8628) against
// GitApprove (the server is lib/cli-device.ts), and the revocation signing out sends (RFC 7009).
// Used by this mod, the VS Code extension (imported) and the MCP server (mcp/src/generated/ holds
// a copy, scripts/generated-targets.mjs); the CLI has its own (cli/src/core/device-login.js).
// No imports and no platform globals: the host passes in how to send, wait and tell the time.

export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** POST a JSON body. Rejects only when the server could not be reached. */
export type DeviceSend = (
  url: string,
  body: string,
) => Promise<{ status: number; text: string; retryAfterSeconds?: number }>;

export interface DeviceClient {
  clientId: "gitapprove-mcp" | "gitapprove-claude-code" | "gitapprove-vscode";
  clientVersion: string;
  deviceName: string;
  platform: string;
  /** Absent: every permission; the person removes what they do not want when approving. */
  scopes?: string[];
  /** Lifetime to preselect; 0 is a key that never expires. Absent: 90 days. */
  expiresInDays?: number;
}

export interface DeviceSignIn {
  deviceCode: string;
  userCode: string;
  /** The approval page with the code filled in. */
  link: string;
  expiresInSeconds: number;
  intervalSeconds: number;
}

export interface DeviceToken {
  key: string;
  keyId: string;
  scopes: string[];
  /** Epoch milliseconds; null when the key never expires. */
  expiresAt: number | null;
  org: { id: string; slug: string; name: string };
}

export class DeviceLoginError extends Error {}

export type DevicePoll =
  | { state: "done"; token: DeviceToken }
  | { state: "wait"; intervalSeconds: number; pauseSeconds?: number }
  | { state: "failed"; message: string };

type Json = Record<string, unknown>;

async function post(send: DeviceSend, baseUrl: string, path: string, body: Json) {
  const res = await send(`${baseUrl.replace(/\/+$/, "")}${path}`, JSON.stringify(body));
  let data: Json = {};
  try {
    const parsed: unknown = JSON.parse(res.text);
    if (parsed && typeof parsed === "object") data = parsed as Json;
  } catch {
    // not JSON: the status says enough
  }
  const message = String(data.error_description ?? data.error ?? `HTTP ${res.status}`);
  return { status: res.status, data, message, retryAfterSeconds: res.retryAfterSeconds };
}

/** Is `link` a web address on the server being signed in to? Only such a link is opened. */
export function onSameServer(link: string, baseUrl: string): boolean {
  const origin = (url: string) => /^https?:\/\/[^/?#@\\\s]+(?=[/?#]|$)/i.exec(url)?.[0];
  const of = origin(link);
  return !!of && of.toLowerCase() === origin(baseUrl)?.toLowerCase() && !/[\s\\]/.test(link);
}

export async function startDeviceSignIn(
  send: DeviceSend,
  baseUrl: string,
  client: DeviceClient,
): Promise<DeviceSignIn> {
  const res = await post(send, baseUrl, "/api/cli/device/code", {
    client_id: client.clientId,
    device_name: client.deviceName,
    platform: client.platform,
    client_version: client.clientVersion,
    ...(client.scopes?.length ? { scope: client.scopes.join(" ") } : {}),
    ...(client.expiresInDays !== undefined ? { expires_in_days: client.expiresInDays } : {}),
  });
  const { device_code, user_code, verification_uri, verification_uri_complete } = res.data;
  if (res.status !== 200 || typeof device_code !== "string" || typeof user_code !== "string")
    throw new DeviceLoginError(`Could not start the sign-in: ${res.message}`);
  return {
    deviceCode: device_code,
    userCode: user_code,
    link: String(verification_uri_complete ?? verification_uri),
    expiresInSeconds: Number(res.data.expires_in) || 600,
    intervalSeconds: Number(res.data.interval) || 5,
  };
}

/** One poll. `intervalSeconds` is what was waited before it. */
export async function pollDeviceSignIn(
  send: DeviceSend,
  baseUrl: string,
  signIn: DeviceSignIn,
  intervalSeconds: number,
): Promise<DevicePoll> {
  let res: Awaited<ReturnType<typeof post>>;
  try {
    res = await post(send, baseUrl, "/api/cli/device/token", {
      grant_type: DEVICE_GRANT_TYPE,
      device_code: signIn.deviceCode,
    });
  } catch {
    return { state: "wait", intervalSeconds }; // a blip: the code is still good
  }
  const { data } = res;
  if (res.status === 200 && typeof data.access_token === "string") {
    return {
      state: "done",
      token: {
        key: data.access_token,
        keyId: String(data.key_id),
        scopes: String(data.scope ?? "")
          .split(" ")
          .filter(Boolean),
        expiresAt: typeof data.expires_at === "number" ? data.expires_at : null,
        org: data.org as DeviceToken["org"],
      },
    };
  }
  if (data.error === "authorization_pending" || res.status >= 500)
    return { state: "wait", intervalSeconds };
  if (data.error === "slow_down") return { state: "wait", intervalSeconds: intervalSeconds + 5 };
  if (res.status === 429)
    return { state: "wait", intervalSeconds, pauseSeconds: res.retryAfterSeconds ?? 60 };
  return {
    state: "failed",
    message:
      data.error === "access_denied"
        ? `Not signed in: ${res.message}`
        : `Sign-in failed: ${res.message}`,
  };
}

/** Poll until approved. Throws DeviceLoginError when refused, expired or cancelled. */
export async function waitForDeviceSignIn(
  send: DeviceSend,
  baseUrl: string,
  signIn: DeviceSignIn,
  host: { sleep(ms: number): Promise<unknown>; now(): number; cancelled?(): boolean },
): Promise<DeviceToken> {
  const deadline = host.now() + signIn.expiresInSeconds * 1000;
  let interval = signIn.intervalSeconds;
  while (host.now() < deadline) {
    await host.sleep(interval * 1000);
    if (host.cancelled?.()) throw new DeviceLoginError("Sign-in cancelled.");
    const poll = await pollDeviceSignIn(send, baseUrl, signIn, interval);
    if (poll.state === "done") return poll.token;
    if (poll.state === "failed") throw new DeviceLoginError(poll.message);
    interval = poll.intervalSeconds;
    if (poll.pauseSeconds) await host.sleep(poll.pauseSeconds * 1000);
  }
  throw new DeviceLoginError("The code expired before it was approved. Sign in again.");
}

/** Revoke a key by presenting it. Null on success, or why it may still work. */
export async function revokeDeviceKey(
  send: DeviceSend,
  baseUrl: string,
  key: string,
): Promise<string | null> {
  try {
    const res = await post(send, baseUrl, "/api/cli/device/revoke", { token: key });
    return res.status === 200 ? null : res.message;
  } catch (e) {
    return e instanceof Error ? e.message : "the server could not be reached";
  }
}
