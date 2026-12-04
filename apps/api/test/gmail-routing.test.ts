import { env, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import type { ConnectorEnv } from "../src/connectors/connection.ts";

const bindings = env as unknown as ConnectorEnv;
it.each([
  ["https://old.cloudflareaccess.com/", "same", true],
  ["https://old.cloudflareaccess.com/", "different", false],
  ["workos:", "same", false],
] as const)("checks the retired identity and Google subject before releasing %s %s", async (prefix, subject, allowed) => {
  const owner = prefix + crypto.randomUUID();
  const planner = bindings.USER_PLANNER.getByName(owner);
  await planner.rememberConnectorOwner(owner);
  const email = crypto.randomUUID() + "@example.org";
  const connection = bindings.GOOGLE_CONNECTION.getByName("gmail/" + planner.id.toString());
  const directory = bindings.GMAIL_DIRECTORY.getByName(email);
  await directory.claim(connection.id.toString());
  await runInDurableObject(connection, (_, ctx) => {
    ctx.storage.kv.put("grant", {kind:"gmail", planner:planner.id.toString(), email, sub:"same", token:"synthetic"});
  });
  await connection.releaseRetiredGmailRoute(email,subject);
  expect(await directory.owner()).toBe(allowed ? null : connection.id.toString());
  expect((await connection.status("gmail")).reconnectRequired).toBe(allowed);
  if (allowed) {
    await directory.claim("replacement");
    await connection.releaseRetiredGmailRoute(email,subject);
    expect(await directory.owner()).toBe("replacement");
  }
});
