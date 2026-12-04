import { CodeChallengeMethod, OAuth2Client } from "google-auth-library";
import { createRemoteJWKSet, jwtVerify } from "jose";
import type { ConnectorKind, Directions } from "../interfaces/connectors.ts";

export interface GoogleSecrets {
  PLANNER_HOSTNAME?: string;
  GMAIL_AGENT_CLIENT_ID?: string;
  GMAIL_AGENT_CLIENT_SECRET?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_CONNECTOR_ORIGIN?: string;
  GOOGLE_TOKEN_KEY?: string;
  GMAIL_PUBSUB_TOPIC?: string;
  GMAIL_PUSH_SERVICE_ACCOUNT?: string;
  GMAIL_PUSH_SUBSCRIPTION?: string;
}
export function connectorOrigin(env: GoogleSecrets) {
  const raw = env.PLANNER_HOSTNAME
    ? "https://" + env.PLANNER_HOSTNAME
    : env.GOOGLE_CONNECTOR_ORIGIN;
  if (!raw || !URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (env.PLANNER_HOSTNAME && url.hostname !== env.PLANNER_HOSTNAME) return undefined;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.origin !== raw || (url.protocol !== "https:" && !(local && url.protocol === "http:")))
    return undefined;
  return raw;
}

export function configurationIssue(env: GoogleSecrets, kind: ConnectorKind) {
  if (!connectorOrigin(env))
    return env.PLANNER_HOSTNAME
      ? "PLANNER_HOSTNAME must be a bare hostname."
      : "Set GOOGLE_CONNECTOR_ORIGIN to a bare HTTPS origin, or an HTTP loopback origin for development.";
  const required: (keyof GoogleSecrets)[] = [
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "GOOGLE_TOKEN_KEY",
  ];
  if (kind === "gmail")
    required.push("GMAIL_PUBSUB_TOPIC", "GMAIL_PUSH_SUBSCRIPTION", "GMAIL_PUSH_SERVICE_ACCOUNT");
  const missing = required.filter((name) => !env[name]?.trim());
  if (missing.length) return "Missing Worker bindings: " + missing.join(", ") + ".";
  const key = env.GOOGLE_TOKEN_KEY!;
  const bytes = Buffer.from(key, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== key)
    return "GOOGLE_TOKEN_KEY must be the base64 encoding of 32 bytes.";
  return null;
}

export const gmailAgentCallback = "/api/connections/gmail/agent/callback";
export const gmailAgentConnectionName = (planner: string) => "gmail-agent/" + planner;

export function gmailAgentConfigurationIssue(env: GoogleSecrets) {
  if (!connectorOrigin(env)) return "Configure the 2do OAuth origin.";
  if (!env.GMAIL_AGENT_CLIENT_ID?.trim() || !env.GMAIL_AGENT_CLIENT_SECRET?.trim())
    return "Gmail search needs an agent OAuth client configured on the API Worker.";
  if (env.GMAIL_AGENT_CLIENT_ID === env.GOOGLE_CLIENT_ID)
    return "Configure a separate OAuth client for Gmail search.";
  const key = env.GOOGLE_TOKEN_KEY ?? "";
  const bytes = Buffer.from(key, "base64");
  return bytes.length === 32 && bytes.toString("base64") === key
    ? null
    : "Configure the Worker token encryption key.";
}

export function invalidGoogleGrant(error: unknown) {
  return (
    (error as { response?: { data?: { error?: string } } } | null)?.response?.data?.error ===
    "invalid_grant"
  );
}
export const gmailComposeScope = "https://www.googleapis.com/auth/gmail.compose";

const featureScopes: Record<ConnectorKind, (options: Directions) => string[]> = {
  gmail: () => ["gmail.readonly"],
  "google-health": () => ["googlehealth.activity_and_fitness.readonly"],
  "google-calendar": ({ importEvents, exportEvents }) => [
    ...(importEvents ? ["calendar.events.readonly"] : []),
    ...(exportEvents ? ["calendar.app.created", "calendar.calendarlist.readonly"] : []),
  ],
};
export function scopes(kind: ConnectorKind, options: Directions) {
  return featureScopes[kind](options).map((scope) => "https://www.googleapis.com/auth/" + scope);
}
export function oauth(env: GoogleSecrets, kind: ConnectorKind, agentClient?: string, agentSearch = false) {
  if(agentClient && (agentClient!==env.GMAIL_AGENT_CLIENT_ID || !env.GMAIL_AGENT_CLIENT_SECRET))
    throw new Error("Reconnect Gmail with its configured agent client.");
  return new OAuth2Client({
    transporterOptions: { timeout: 15_000, fetchImplementation: (url, init) => fetch(url, init) },
    clientId: agentClient ?? env.GOOGLE_CLIENT_ID,
    clientSecret: agentClient ? env.GMAIL_AGENT_CLIENT_SECRET : env.GOOGLE_CLIENT_SECRET,
    redirectUri: new URL(
      agentSearch ? gmailAgentCallback : "/api/connections/" + kind + "/callback",
      connectorOrigin(env),
    ).href,
  });
}
export async function consent(client: OAuth2Client, requested: string[]) {
  const state = crypto.randomUUID();
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  return {
    state,
    codeVerifier,
    url: client.generateAuthUrl({
      state,
      code_challenge: codeChallenge,
      code_challenge_method: CodeChallengeMethod.S256,
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: true,
      scope: ["openid", "email", ...requested],
    }),
  };
}
async function key(raw: string) {
  return crypto.subtle.importKey("raw", Buffer.from(raw, "base64"), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}
export async function seal(value: string, raw: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) },
    await key(raw),
    new TextEncoder().encode(value),
  );
  return Buffer.concat([iv, new Uint8Array(data)]).toString("base64");
}
export async function unseal(value: string, raw: string, context: string) {
  const bytes = Buffer.from(value, "base64");
  const data = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.subarray(0, 12),
      additionalData: new TextEncoder().encode(context),
    },
    await key(raw),
    bytes.subarray(12),
  );
  return new TextDecoder().decode(data);
}
const googleKeys = createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
export async function verifiedGoogleIdentity(token: string, audience: string, keys = googleKeys) {
  const { payload } = await jwtVerify(token, keys, {
    issuer: ["https://accounts.google.com", "accounts.google.com"],
    audience,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "sub", "email", "email_verified"],
  });
  if (payload.email_verified !== true || typeof payload.email !== "string" || !payload.sub)
    throw new Error("Unverified Google identity");
  return { email: payload.email.toLowerCase(), sub: payload.sub };
}
