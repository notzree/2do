import { env, runInDurableObject } from "cloudflare:test";
import { OAuth2Client } from "google-auth-library";
import { expect, it, vi } from "vite-plus/test";
import {
  eligibleInboxLabels,
  eligibleMetadataHeaders,
  gmailInbox,
} from "../src/connectors/google.ts";
import { defaultEmailFilterConfig, type EmailFilterConfig } from "../src/interfaces/connectors.ts";
import type { ConnectorEnv } from "../src/connectors/connection.ts";

it("uses Gmail categories and keeps archived, spam and trash outside every mode", () => {
  for (const category of ["CATEGORY_UPDATES", "CATEGORY_SOCIAL", "CATEGORY_FORUMS", "CATEGORY_PROMOTIONS"]) {
    const labels = ["INBOX", category, "IMPORTANT"];
    expect(eligibleInboxLabels(labels)).toBe(category !== "CATEGORY_PROMOTIONS");
    expect(eligibleInboxLabels(labels, "primary")).toBe(false);
    expect(eligibleInboxLabels(labels, "all-inbox")).toBe(true);
  }
  expect(eligibleInboxLabels(["INBOX"], "primary")).toBe(true);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_PERSONAL"], "primary")).toBe(true);
  for (const labels of [[], ["CATEGORY_PERSONAL"], ["SPAM", "INBOX"], ["TRASH", "INBOX"], ["DRAFT", "INBOX"]]) {
    expect(eligibleInboxLabels(labels, "all-inbox")).toBe(false);
  }
});

it("supports granular per-category toggles, include/exclude custom labels, and noise guards", () => {
  const config: EmailFilterConfig = {
    ...defaultEmailFilterConfig,
    includeLabels: ["Label_VIP"],
    excludeLabels: ["Label_Muted"],
  };
  // Default config: Primary + Updates ON; Social, Forums, Promotions OFF.
  expect(eligibleInboxLabels(["INBOX"], config)).toBe(true);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_PERSONAL"], config)).toBe(true);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_UPDATES"], config)).toBe(true);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_SOCIAL"], config)).toBe(false);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_FORUMS"], config)).toBe(false);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_PROMOTIONS"], config)).toBe(false);

  // Included label overrides category toggle AND works outside INBOX (e.g. skip-the-inbox filter).
  expect(eligibleInboxLabels(["Label_VIP", "CATEGORY_PROMOTIONS"], config)).toBe(true);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_SOCIAL", "Label_VIP"], config)).toBe(true);

  // Excluded label always wins over both category and includeLabels.
  expect(eligibleInboxLabels(["INBOX", "Label_VIP", "Label_Muted"], config)).toBe(false);
  expect(eligibleInboxLabels(["INBOX", "CATEGORY_PERSONAL", "Label_Muted"], config)).toBe(false);

  // Metadata header guards: self-sent and automated mailing-list/OOO bulk mail.
  expect(
    eligibleMetadataHeaders(
      [{ name: "From", value: "Alex <alex@example.test>" }],
      ["INBOX"],
      config,
      "alex@example.test",
    ),
  ).toBe(false);
  expect(
    eligibleMetadataHeaders(
      [
        { name: "From", value: "Promo <news@shop.test>" },
        { name: "List-Unsubscribe", value: "<https://shop.test/unsub>" },
        { name: "Precedence", value: "bulk" },
      ],
      ["INBOX", "CATEGORY_UPDATES"],
      config,
      "alex@example.test",
    ),
  ).toBe(false);
  // Transactional updates without bulk precedence/list-id remain eligible.
  expect(
    eligibleMetadataHeaders(
      [
        { name: "From", value: "Air Canada <alerts@aircanada.test>" },
        { name: "Auto-Submitted", value: "auto-generated" },
      ],
      ["INBOX", "CATEGORY_UPDATES"],
      config,
      "alex@example.test",
    ),
  ).toBe(true);
  // Out-of-office auto-replies are skipped.
  expect(
    eligibleMetadataHeaders(
      [{ name: "Auto-Submitted", value: "auto-replied" }],
      ["INBOX"],
      config,
      "alex@example.test",
    ),
  ).toBe(false);
  // Explicitly included label bypasses automated bulk guard.
  expect(
    eligibleMetadataHeaders(
      [
        { name: "List-Unsubscribe", value: "<https://vip.test/unsub>" },
        { name: "List-Id", value: "vip.lists.test" },
      ],
      ["INBOX", "Label_VIP"],
      config,
      "alex@example.test",
    ),
  ).toBe(true);
});

it("rejects promotional mail using metadata before any excerpt or body fetch", async () => {
  const auth = new OAuth2Client({
    transporterOptions: { fetchImplementation: (input, init) => fetch(input, init) },
  });
  auth.setCredentials({ access_token: "test" });
  const net = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({
      internalDate: "100",
      labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
      sizeEstimate: 1234,
    }),
  );
  try {
    const email = gmailInbox(auth, "test");
    expect(await email.excerpt!("id", 50)).toBeNull();
    expect(await email.currentText!("id")).toBeNull();
    expect(await email.eligible!("id", 50)).toBe(false);
    expect(net).toHaveBeenCalledTimes(3);
    for (const [url] of net.mock.calls)
      expect(new URL(String(url)).searchParams.get("format")).toBe("metadata");
  } finally {
    net.mockRestore();
  }
});

it("applies the default to a legacy grant and updates granular filter config independently of triage consent", async () => {
  const connection = (env as unknown as ConnectorEnv).GOOGLE_CONNECTION.getByName(
    crypto.randomUUID(),
  );
  await runInDurableObject(connection, async (obj, ctx) => {
    ctx.storage.kv.put("grant", {
      kind: "gmail",
      email: "qa@example.invalid",
      mailSuggestionsSince: 123,
    });
    expect(obj.status("gmail")).toMatchObject({
      mailFilter: "exclude-promotions",
      mailSuggestions: true,
    });
    expect(await obj.setMailFilter("primary")).toBe(true);
    expect(obj.status("gmail")).toMatchObject({
      mailFilter: "primary",
      mailSuggestions: true,
      mailFilterConfig: {
        categories: {
          primary: true,
          updates: false,
          social: false,
          forums: false,
          promotions: false,
        },
      },
    });
    const granular: EmailFilterConfig = {
      categories: { primary: true, updates: true, social: false, forums: false, promotions: false },
      includeLabels: ["Label_1"],
      excludeLabels: ["Label_2"],
      skipSentBySelf: true,
      skipAutomatedBulk: true,
    };
    expect(await obj.setMailFilterConfig(granular)).toBe(true);
    expect(obj.status("gmail")).toMatchObject({
      mailFilterConfig: granular,
      mailSuggestions: true,
    });
    expect(ctx.storage.kv.get<{ mailSuggestionsSince: number }>("grant")?.mailSuggestionsSince).toBe(
      123,
    );
  });
});
