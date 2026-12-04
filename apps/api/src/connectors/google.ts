import { gmail, type gmail_v1 } from "@googleapis/gmail";
import { calendar, type calendar_v3 } from "@googleapis/calendar";
import { OAuth2Client } from "google-auth-library";
import {
  CalendarDestinationMissing,
  EmailCursorExpired,
  defaultGmailTriageFilter,
  legacyFilterToConfig,
  type EmailFilterConfig,
  type GmailLabel,
  type GmailTriageFilter,
  eventFields,
  type Calendar,
  type CalendarEvent,
  type Email,
  type EventFields,
} from "../interfaces/connectors.ts";
import { matchesSenderPattern } from "../interfaces/agent-memory.ts";

export function httpStatus(e: unknown) {
  return (e as { response?: { status?: number } } | null)?.response?.status;
}
const network = { timeout: 15_000, retry: false };

const secondaryInboxCategories = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES", "CATEGORY_FORUMS"];

function resolveFilter(filter: GmailTriageFilter | EmailFilterConfig = defaultGmailTriageFilter): EmailFilterConfig {
  return typeof filter === "string" ? legacyFilterToConfig(filter) : filter;
}

export function eligibleInboxLabels(
  labels: string[] | null | undefined,
  filter: GmailTriageFilter | EmailFilterConfig = defaultGmailTriageFilter,
) {
  if (!labels?.length || labels.includes("SPAM") || labels.includes("TRASH") || labels.includes("DRAFT"))
    return false;
  const config = resolveFilter(filter);
  if (config.excludeLabels.some((id) => labels.includes(id))) return false;
  if (config.includeLabels.some((id) => labels.includes(id))) return true;
  if (!labels.includes("INBOX")) return false;
  const hasUpdates = labels.includes("CATEGORY_UPDATES");
  const hasSocial = labels.includes("CATEGORY_SOCIAL");
  const hasForums = labels.includes("CATEGORY_FORUMS");
  const hasPromotions = labels.includes("CATEGORY_PROMOTIONS");
  const isPrimary =
    labels.includes("CATEGORY_PERSONAL") ||
    !secondaryInboxCategories.some((label) => labels.includes(label));
  return (
    (isPrimary && config.categories.primary) ||
    (hasUpdates && config.categories.updates) ||
    (hasSocial && config.categories.social) ||
    (hasForums && config.categories.forums) ||
    (hasPromotions && config.categories.promotions)
  );
}

function headerValue(headers: gmail_v1.Schema$MessagePartHeader[] | undefined, name: string) {
  return headers?.find((h) => h.name?.toLowerCase() === name)?.value?.trim();
}

function parseEmailAddress(raw: string | undefined) {
  if (!raw) return undefined;
  const bracketed = /<([^<>\s]+@[^<>\s]+)>/.exec(raw);
  const direct = bracketed?.[1] ?? /\b([^\s<>@]+@[^\s<>@]+)\b/.exec(raw)?.[1];
  return direct?.toLowerCase();
}

export function eligibleMetadataHeaders(
  headers: gmail_v1.Schema$MessagePartHeader[] | undefined,
  labels: string[] | null | undefined,
  filter: GmailTriageFilter | EmailFilterConfig = defaultGmailTriageFilter,
  mailboxEmail?: string,
  mutedSenders: readonly string[] = [],
) {
  if (!headers?.length) return true;
  const config = resolveFilter(filter);
  const fromHeader = headerValue(headers, "from");
  if (mutedSenders.length && matchesSenderPattern(fromHeader, mutedSenders)) {
    return false;
  }
  if (config.skipSentBySelf && mailboxEmail) {
    const from = parseEmailAddress(fromHeader);
    if (from && from === mailboxEmail.toLowerCase()) return false;
  }
  const explicitlyIncluded = config.includeLabels.some((id) => labels?.includes(id));
  if (config.skipAutomatedBulk && !explicitlyIncluded) {
    const autoSubmitted = headerValue(headers, "auto-submitted")?.toLowerCase();
    if (autoSubmitted === "auto-replied") return false;
    const listUnsubscribe = headerValue(headers, "list-unsubscribe");
    const precedence = headerValue(headers, "precedence")?.toLowerCase() ?? "";
    const listId = headerValue(headers, "list-id");
    if (listUnsubscribe && (/\b(bulk|list|junk)\b/.test(precedence) || !!listId)) return false;
  }
  return true;
}

function findCalendarPart(part: gmail_v1.Schema$MessagePart | undefined): {
  isCalendarInvite: boolean;
  icalUid?: string;
} {
  if (!part) return { isCalendarInvite: false };
  const mime = part.mimeType?.toLowerCase() ?? "";
  if (mime === "text/calendar" || mime === "application/ics") {
    let icalUid: string | undefined;
    if (part.body?.data && part.body.data.length <= 24_000) {
      const text = Buffer.from(part.body.data, "base64url").toString("utf8");
      const match = /^UID(?:;[^:]*)?:(.+)$/im.exec(text);
      if (match?.[1]) icalUid = match[1].trim().slice(0, 256);
    }
    return { isCalendarInvite: true, icalUid };
  }
  for (const child of part.parts ?? []) {
    const found = findCalendarPart(child);
    if (found.isCalendarInvite) return found;
  }
  return { isCalendarInvite: false };
}

export function gmailInbox(
  auth: OAuth2Client,
  topicName: string,
  filter: GmailTriageFilter | EmailFilterConfig = defaultGmailTriageFilter,
  mailboxEmail?: string,
  mutedSenders: readonly string[] = [],
): Email {
  const users = gmail({ version: "v1", auth, ...network }).users;
  const userId = "me";
  const config = resolveFilter(filter);
  const metadataHeaders = [
    "From",
    "Subject",
    "Message-ID",
    "In-Reply-To",
    "References",
    "List-Unsubscribe",
    "List-Id",
    "Auto-Submitted",
    "Precedence",
    "Content-Type",
  ];
  async function eligible(id: string, since: number) {
    try {
      const { data } = await users.messages.get({
        userId,
        id,
        format: "metadata",
        metadataHeaders,
        fields: "internalDate,labelIds,payload(headers)",
      });
      return (
        eligibleInboxLabels(data.labelIds, config) &&
        eligibleMetadataHeaders(data.payload?.headers, data.labelIds, config, mailboxEmail, mutedSenders) &&
        Number(data.internalDate ?? 0) >= since
      );
    } catch (error) {
      if (httpStatus(error) === 404) return false;
      throw error;
    }
  }
  async function watch() {
    const labelIds = [...new Set(["INBOX", ...config.includeLabels])];
    const { data } = await users.watch({
      userId,
      requestBody: { topicName, labelIds, labelFilterBehavior: "include" },
    });
    if (!data.historyId || !Number(data.expiration)) throw new Error("Incomplete Gmail watch");
    return {
      cursor: data.historyId,
      renewAt: Math.min(Date.now() + 86_400_000, Number(data.expiration) - 300_000),
    };
  }
  return {
    eligible,
    start: watch,
    async renew() {
      return (await watch()).renewAt;
    },
    async changes(cursor, pageToken) {
      try {
        const hasCustomInclude = config.includeLabels.length > 0;
        const { data } = await users.history.list({
          userId,
          startHistoryId: cursor,
          pageToken,
          ...(hasCustomInclude ? {} : { labelId: "INBOX" }),
          historyTypes: ["messageAdded"],
          maxResults: 50,
        });
        const messages = (data.history ?? []).flatMap((h) =>
          (h.messagesAdded ?? []).flatMap(({ message }) =>
            message?.id &&
            (!message.labelIds ||
              (hasCustomInclude
                ? eligibleInboxLabels(message.labelIds, config)
                : message.labelIds.includes("INBOX")))
              ? [{ id: message.id, threadId: message.threadId ?? undefined }]
              : [],
          ),
        );
        if (data.nextPageToken) return { messages, nextPage: data.nextPageToken };
        if (!data.historyId) throw new Error("Missing Gmail history cursor");
        return { messages, cursor: data.historyId };
      } catch (e) {
        if (httpStatus(e) === 404) throw new EmailCursorExpired();
        throw e;
      }
    },
    async inboxSince(since, pageToken) {
      const hasCustomInclude = config.includeLabels.length > 0;
      const { data } = await users.messages.list({
        userId,
        ...(hasCustomInclude ? {} : { labelIds: ["INBOX"] }),
        q: "after:" + Math.floor(since / 1000),
        maxResults: 50,
        pageToken,
      });
      return {
        messages: (data.messages ?? []).flatMap((m) =>
          m.id ? [{ id: m.id, threadId: m.threadId ?? undefined }] : [],
        ),
        nextPage: data.nextPageToken ?? undefined,
      };
    },
    async currentText(id) {
      try {
        const { data: meta } = await users.messages.get({
          userId,
          id,
          format: "metadata",
          metadataHeaders,
          fields: "sizeEstimate,labelIds,payload(headers)",
        });
        if (
          !eligibleInboxLabels(meta.labelIds, config) ||
          !eligibleMetadataHeaders(meta.payload?.headers, meta.labelIds, config, mailboxEmail, mutedSenders)
        )
          return null;
        if (!meta.sizeEstimate || meta.sizeEstimate > 256000) return "";
        const { data } = await users.messages.get({
          userId,
          id,
          format: "full",
          fields: "payload(mimeType,body,parts)",
        });
        function plain(part: gmail_v1.Schema$MessagePart): string {
          if (part.filename) return "";
          if (part.mimeType === "text/plain" && part.body?.data)
            return Buffer.from(part.body.data, "base64url").toString("utf8");
          return (part.parts ?? []).map(plain).filter(Boolean).join("\n");
        }
        return plain(data.payload ?? {})
          .split(/^(?:On .+ wrote:|[- ]*Original Message[- ]*)\s*$/im)[0]
          .split("\n")
          .filter((line) => !line.trimStart().startsWith(">"))
          .join("\n")
          .slice(0, 5000);
      } catch (error) {
        if (httpStatus(error) === 404) return null;
        throw error;
      }
    },
    async excerpt(id, since) {
      try {
        if (!(await eligible(id, since ?? 0))) return null;
        const { data } = await users.messages.get({
          userId,
          id,
          format: "full",
          fields: "internalDate,labelIds,snippet,payload(headers,mimeType,parts(mimeType,body))",
        });
        const headers = data.payload?.headers;
        if (
          !eligibleInboxLabels(data.labelIds, config) ||
          !eligibleMetadataHeaders(headers, data.labelIds, config, mailboxEmail, mutedSenders)
        )
          return null;
        const rfcMessageId = headerValue(headers, "message-id")?.slice(0, 320);
        const inReplyTo = headerValue(headers, "in-reply-to")?.slice(0, 320);
        const refsRaw = headerValue(headers, "references");
        const references = refsRaw
          ? refsRaw
              .split(/\s+/)
              .map((r) => r.trim())
              .filter(Boolean)
              .slice(-12)
          : undefined;
        const cal = findCalendarPart(data.payload);
        const contentType = headerValue(headers, "content-type")?.toLowerCase() ?? "";
        const isCalendarInvite =
          cal.isCalendarInvite || contentType.includes("text/calendar");
        return {
          sender: (headerValue(headers, "from") ?? "").slice(0, 320),
          subject: (headerValue(headers, "subject") ?? "").slice(0, 240),
          snippet: (data.snippet ?? "").slice(0, 784),
          receivedAt: Number(data.internalDate) || 0,
          ...(data.labelIds?.length && { labels: data.labelIds }),
          ...(rfcMessageId && { rfcMessageId }),
          ...(inReplyTo && { inReplyTo }),
          ...(references?.length && { references }),
          ...(cal.icalUid && { icalUid: cal.icalUid }),
          ...(isCalendarInvite && { isCalendarInvite: true }),
        };
      } catch (error) {
        if (httpStatus(error) === 404) return null;
        throw error;
      }
    },
    async labels(): Promise<GmailLabel[]> {
      const { data } = await users.labels.list({ userId });
      const hiddenSystem = new Set([
        "CHAT",
        "SENT",
        "DRAFT",
        "SPAM",
        "TRASH",
        "UNREAD",
        "INBOX",
        "CATEGORY_PERSONAL",
        "CATEGORY_SOCIAL",
        "CATEGORY_PROMOTIONS",
        "CATEGORY_UPDATES",
        "CATEGORY_FORUMS",
      ]);
      return (data.labels ?? [])
        .flatMap((label): GmailLabel[] => {
          if (!label.id || !label.name) return [];
          const type = label.type === "user" ? "user" : "system";
          if (type === "system" && hiddenSystem.has(label.id)) return [];
          return [{ id: label.id, name: label.name, type }];
        })
        .sort((a, b) =>
          a.type === b.type ? a.name.localeCompare(b.name) : a.type === "user" ? -1 : 1,
        );
    },
    async stop() {
      await users.stop({ userId });
    },
  };
}

function nextDay(date: string) {
  const value = new Date(date + "T00:00:00Z");
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}
export function googleEvent(e: calendar_v3.Schema$Event): CalendarEvent {
  if (!e.id) throw new Error("Calendar event missing ID");
  const start = e.start,
    end = e.end;
  const schedule =
    start?.date && end?.date
      ? {
          type: "day",
          date: start.date,
          endDateExclusive: nextDay(start.date) === end.date ? undefined : end.date,
        }
      : { type: "fixed", start: start?.dateTime, end: end?.dateTime };
  const title = e.summary?.trim();
  const httpsLink=(value?:string|null)=>{if(!value||value.length>2048)return;try{return new URL(value).protocol==="https:"?value:undefined;}catch{return;}};
  const joinUrl=httpsLink(e.hangoutLink)??httpsLink(e.conferenceData?.entryPoints?.find(point=>point.entryPointType==="video")?.uri);
  const sourceUrl=httpsLink(e.htmlLink);
  const parsed = eventFields.safeParse({ title: (title || "Busy").slice(0, 240), schedule });
  return {
    id: e.id,
    version: e.etag ?? "",
    cancelled: e.status === "cancelled",
    fields: e.status !== "cancelled" && parsed.success ? parsed.data : null,
    personal:
      !!e.etag &&
      !!title &&
      title.length <= 240 &&
      !e.recurringEventId &&
      !e.recurrence?.length &&
      !e.attendees?.length &&
      !e.attendeesOmitted &&
      !e.conferenceData &&
      (!e.eventType || e.eventType === "default"),
    meeting: {
      ...(e.location && {location:e.location.slice(0,400)}),
      ...(joinUrl && {joinUrl}),
      ...(sourceUrl && {sourceUrl}),
      busy:e.transparency !== "transparent" && !e.attendees?.some(person=>person.self && person.responseStatus === "declined"),
    },
    ...(e.iCalUID && { icalUid: e.iCalUID }),
    ownerTag: e.extendedProperties?.private?.twodo,
  };
}
function eventBody({ title, schedule: s }: EventFields): calendar_v3.Schema$Event {
  return s.type === "day"
    ? {
        summary: title,
        start: { date: s.date },
        end: { date: s.endDateExclusive ?? nextDay(s.date) },
      }
    : { summary: title, start: { dateTime: s.start }, end: { dateTime: s.end } };
}
export function googleCalendar(
  auth: OAuth2Client,
  options?: { checkDestinationCalendar?: boolean },
): Calendar {
  const api = calendar({ version: "v3", auth, ...network });
  const missing = (error: unknown) => [404, 410].includes(httpStatus(error) ?? 0);
  const canCheckDestination = options?.checkDestinationCalendar ?? true;
  async function checkDestination(calendarId: string, eventError: unknown) {
    if (!missing(eventError)) throw eventError;
    if (!canCheckDestination) return;
    try {
      const { data } = await api.calendarList.get({ calendarId });
      if (data.deleted) throw new CalendarDestinationMissing();
    } catch (error) {
      if (missing(error)) throw new CalendarDestinationMissing();
      throw error;
    }
  }
  return {
    notifications: {
      async subscribe(calendarId, address, id, token) {
        const { data } = await api.events.watch({
          calendarId,
          requestBody: { address, id, token, type: "web_hook", params: { ttl: "604800" } },
        });
        if (!data.resourceId || !Number(data.expiration))
          throw new Error("Incomplete calendar watch");
        return { resource: data.resourceId, expires: Number(data.expiration) };
      },
      async stop(id, resourceId) {
        await api.channels.stop({ requestBody: { id, resourceId } });
      },
    },
    async occurrences(timeMin, timeMax, pageToken) {
      const { data } = await api.events.list({
        calendarId: "primary",
        singleEvents: true,
        timeMin,
        timeMax,
        pageToken,
        maxResults: 100,
      });
      return {
        events: (data.items ?? []).map(googleEvent),
        nextPage: data.nextPageToken ?? undefined,
      };
    },
    async destination(ownerTag) {
      const description = "Personal events synced by 2do. " + ownerTag;
      let pageToken: string | undefined;
      do {
        const { data }: { data: calendar_v3.Schema$CalendarList } = await api.calendarList.list({
          pageToken,
          minAccessRole: "owner",
          showHidden: true,
        });
        const found = data.items?.find((c) => !c.deleted && c.description === description);
        if (found?.id) return found.id;
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);
      const { data } = await api.calendars.insert({ requestBody: { summary: "2do", description } });
      if (!data.id) throw new Error("Missing destination calendar");
      return data.id;
    },
    async get(calendarId, eventId) {
      try {
        return googleEvent((await api.events.get({ calendarId, eventId })).data);
      } catch (e) {
        await checkDestination(calendarId, e);
        return null;
      }
    },
    async create(calendarId, id, fields, ownerTag) {
      try {
        const { data } = await api.events.insert({
          calendarId,
          sendUpdates: "none",
          requestBody: {
            id,
            ...eventBody(fields),
            extendedProperties: { private: { twodo: ownerTag } },
          },
        });
        return googleEvent(data);
      } catch (error) {
        await checkDestination(calendarId, error);
        throw error;
      }
    },
    async remove(calendarId, eventId, version) {
      try {
        await api.events.delete(
          { calendarId, eventId, sendUpdates: "none" },
          { headers: { "If-Match": version } },
        );
      } catch (e) {
        await checkDestination(calendarId, e);
      }
    },
    async update(calendarId, eventId, version, fields) {
      try {
        const { data } = await api.events.patch(
          { calendarId, eventId, sendUpdates: "none", requestBody: eventBody(fields) },
          { headers: { "If-Match": version } },
        );
        return googleEvent(data);
      } catch (error) {
        await checkDestination(calendarId, error);
        throw error;
      }
    },
  };
}
