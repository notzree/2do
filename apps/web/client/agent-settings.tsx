import { PlannerDatePicker } from "./planner-date-picker.tsx";
import { ChatModelPicker } from "./chat-model-picker.tsx";
import { rememberPushScope } from "./push-scope.ts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import type { ApprovalPolicy } from "@2do/api/agent-inbox";
import { api, queryClient, useVerifiedScope } from "./query.ts";
import { usePlan } from "./use-plan.ts";
import { AgentConnections } from "./agent-connections.tsx";
import { AgentMemorySettings } from "./agent-memory-settings.tsx";
import { EmailPlaybookSettings } from "./email-playbook-settings.tsx";
import type {
  ReminderRule,
  ReminderInput as RuleInput,
  ReminderSettings,
} from "@2do/api/reminders";

const remindersKey = ["planner", "reminders"] as const;
const policyKey = ["planner", "agent-approval"] as const;

const effectLabels = {
  "local-edit": "Edit planner records",
  "local-create": "Create planner records",
  "local-delete": "Delete planner records",
  workflow: "Run plugin workflows",
  settings: "Change settings",
  "external-draft": "Save Gmail drafts",
  external: "Change connected accounts & send email",
} as const;
const emailConfigurableEffects: ReadonlyArray<keyof typeof effectLabels> = [
  "local-create",
  "local-edit",
  "workflow",
  "external-draft",
];
const originLabels = {
  chat: "User request",
  scheduled: "Scheduled",
  email: "Incoming email",
} as const;
type PolicyRule = ApprovalPolicy["rules"][number];
function isScoped(rule: PolicyRule) {
  return Boolean(
    rule.account ||
    rule.operations?.length ||
    rule.resourceIds?.length ||
    rule.maxResources ||
    rule.reversibleOnly,
  );
}
function ScopedApprovalRules({
  rules,
  save,
  busy,
}: {
  rules: PolicyRule[];
  save: (rules: PolicyRule[]) => void;
  busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const tasks = usePlan().data?.tasks ?? [];
  const [effect, setEffect] = useState<PolicyRule["effect"]>("local-edit");
  const [message, setMessage] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const values = (key: string) => [
      ...new Set(
        String(fields.get(key) ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    const operations = values("operations"),
      resourceIds = fields.getAll("resource").map(String),
      max = String(fields.get("max") || "");
    const account = String(fields.get("account") ?? "").trim();
    const rawOrigin = fields.get("origin");
    const rule: PolicyRule = {
      effect,
      origin: rawOrigin === "scheduled" || rawOrigin === "email" ? rawOrigin : "chat",
      mode: fields.get("mode") === "allow" ? "allow" : "ask",
      ...(operations.length ? { operations } : {}),
      ...(resourceIds.length ? { resourceIds } : {}),
      ...(max ? { maxResources: Number(max) } : {}),
      ...(fields.has("reversible") ? { reversibleOnly: true } : {}),
      ...(account ? { account } : {}),
    };
    if (!isScoped(rule)) return setMessage("Choose at least one limit for this rule.");
    save([...rules, rule]);
    setMessage("");
    setEditing(false);
  }
  return (
    <div className="rule-fields">
      <h3>Scoped rules</h3>
      {rules.map(
        (rule, i) =>
          isScoped(rule) && (
            <div key={`${i}:${JSON.stringify(rule)}`}>
              <strong>
                {effectLabels[rule.effect]} ·{" "}
                {rule.mode === "allow" ? "Apply automatically" : "Ask"}
              </strong>
              <p>
                {[
                  originLabels[rule.origin],
                  rule.operations?.join(", "),
                  rule.resourceIds
                    ?.map((id) => tasks.find((t) => t.id === id)?.title ?? id)
                    .join(", "),
                  rule.account,
                  rule.maxResources && "Up to " + rule.maxResources + " records",
                  rule.reversibleOnly && "Reversible changes",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => save(rules.filter((_, index) => index !== i))}
              >
                Remove rule
              </button>
            </div>
          ),
      )}
      {editing ? (
        <form onSubmit={submit}>
          <label>
            Type of change
            <select
              aria-label="Type of change"
              value={effect}
              onChange={(e) => setEffect(e.target.value as PolicyRule["effect"])}
            >
              {(Object.keys(effectLabels) as Array<keyof typeof effectLabels>).map((key) => (
                <option value={key} key={key}>
                  {effectLabels[key]}
                </option>
              ))}
            </select>
          </label>
          <label>
            Origin
            <select name="origin">
              <option value="chat">User request</option>
              <option value="scheduled">Scheduled request</option>
              <option value="email">Incoming email</option>
            </select>
          </label>
          <label>
            Decision
            <select name="mode">
              <option value="ask">Ask for approval</option>
              <option value="allow">Apply automatically</option>
            </select>
          </label>
          <label>
            Operations (optional, comma-separated)
            <input name="operations" placeholder="updateTask, writePage" />
          </label>
          <label>
            Limit to tasks (optional)
            <select multiple name="resource">
              {tasks.map((task) => (
                <option key={task.id} value={task.id}>
                  {task.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Maximum affected records
            <input name="max" type="number" min="1" max="10000" />
          </label>
          {effect === "external" && (
            <label>
              Connected account
              <input name="account" />
            </label>
          )}
          <label>
            <span>
              <input name="reversible" type="checkbox" /> Reversible changes only
            </span>
          </label>
          {message && <p role="alert">{message}</p>}
          <div className="actions">
            <button type="submit" disabled={busy}>
              Save rule
            </button>
            <button type="button" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button type="button" disabled={busy} onClick={() => setEditing(true)}>
          New scoped rule
        </button>
      )}
    </div>
  );
}
export function ApprovalSettings() {
  const query = useQuery({
    queryKey: policyKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/agent/approval", { signal });
      if (!data) throw new Error("Approval settings unavailable.");
      return data;
    },
  });
  const save = useMutation({
    mutationFn: async (body: ApprovalPolicy) => {
      await api.PUT("/api/agent/approval", { body });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: policyKey }),
  });
  const origin = "chat";
  const policy = query.data;
  return (
    <section className="setting-row">
      <div>
        <h2>Approval rules</h2>
        <p>
          Choose which changes the agent can apply automatically. Other changes go to your inbox.
        </p>
      </div>
      <div>
        {policy && (
          <fieldset disabled={save.isPending}>
            <legend>When I ask in chat</legend>
            {(Object.keys(effectLabels) as Array<keyof typeof effectLabels>).map((effect) => {
              const current = policy.rules.filter(
                (r) => !isScoped(r) && r.effect === effect && r.origin === origin,
              );
              const allowed =
                current.some((r) => r.mode === "allow") && !current.some((r) => r.mode === "ask");
              return (
                <label key={effect}>
                  <span>{effectLabels[effect]}</span>
                  <select
                    aria-label={effectLabels[effect]}
                    value={allowed ? "allow" : "ask"}
                    onChange={(e) => {
                      const rules = policy.rules.filter(
                        (r) => isScoped(r) || r.effect !== effect || r.origin !== origin,
                      );
                      save.mutate({
                        ...policy,
                        rules: [
                          ...rules,
                          { effect, origin, mode: e.target.value === "allow" ? "allow" : "ask" },
                        ],
                      });
                    }}
                  >
                    <option value="ask">Ask for approval</option>
                    <option value="allow">Apply automatically</option>
                  </select>
                </label>
              );
            })}
          </fieldset>
        )}
        {policy && (
          <fieldset disabled={save.isPending}>
            <legend>When triggered by incoming email</legend>
            {emailConfigurableEffects.map((effect) => {
              const current = policy.rules.filter(
                (r) => !isScoped(r) && r.effect === effect && r.origin === "email",
              );
              const allowed =
                current.some((r) => r.mode === "allow") && !current.some((r) => r.mode === "ask");
              return (
                <label key={`email:${effect}`}>
                  <span>{effectLabels[effect]}</span>
                  <select
                    aria-label={`Incoming email: ${effectLabels[effect]}`}
                    value={allowed ? "allow" : "ask"}
                    onChange={(e) => {
                      const rules = policy.rules.filter(
                        (r) => isScoped(r) || r.effect !== effect || r.origin !== "email",
                      );
                      save.mutate({
                        ...policy,
                        rules: [
                          ...rules,
                          {
                            effect,
                            origin: "email",
                            mode: e.target.value === "allow" ? "allow" : "ask",
                          },
                        ],
                      });
                    }}
                  >
                    <option value="ask">Ask for approval</option>
                    <option value="allow">Apply automatically</option>
                  </select>
                </label>
              );
            })}
            <label>
              <span>Send email replies &amp; change connected accounts</span>
              <select
                aria-label="Incoming email: Send email replies and change connected accounts"
                value="ask"
                disabled
              >
                <option value="ask">Always ask for approval</option>
              </select>
            </label>
            <small className="approval-locked-note">
              External messages and connected account changes triggered by incoming email always require your review.
            </small>
          </fieldset>
        )}
        {policy && (
          <ScopedApprovalRules
            rules={policy.rules}
            busy={save.isPending}
            save={(rules) => save.mutate({ ...policy, rules })}
          />
        )}
        {(query.error || save.error) && <p role="alert">{(query.error ?? save.error)?.message}</p>}
      </div>
    </section>
  );
}

function DeliverySettings({ settings }: { settings: ReminderSettings }) {
  const save = useMutation({
    mutationFn: async (body: ReminderSettings) => {
      await api.PUT("/api/reminders/settings", { body });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: remindersKey }),
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    save.mutate({
      ...settings,
      timeZone: String(form.get("zone")).trim(),
      ...Object.fromEntries(["eventLead","taskLead","deadlineLead"].map(k=>[k,form.get(k)===""?null:Number(form.get(k))])),
      paused: form.has("paused"),
      dayTime: String(form.get("day")),
      quietStart: String(form.get("start") || "") || null,
      quietEnd: String(form.get("end") || "") || null,
    });
  }
  return (
    <section className="setting-row">
      <div>
        <h2>Reminder delivery</h2>
        <p>Set local delivery times for reminders and briefs.</p>
      </div>
      <form onSubmit={submit}>
        <label>
          Time zone
          <input name="zone" list="notification-zones" defaultValue={settings.timeZone} required />
          <datalist id="notification-zones">{[...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone,"UTC",...Intl.supportedValuesOf("timeZone")])].map(z=><option key={z} value={z}/>)}</datalist>
          <small>This device uses {Intl.DateTimeFormat().resolvedOptions().timeZone}.</small>
        </label>
        <label>
          Time for all-day items
          <input type="time" name="day" defaultValue={settings.dayTime} required />
        </label>
        <label>
          Quiet hours start
          <input type="time" name="start" defaultValue={settings.quietStart ?? ""} />
        </label>
        <label>
          Quiet hours end
          <input type="time" name="end" defaultValue={settings.quietEnd ?? ""} />
        </label>
        <label>
          <span>
            <input type="checkbox" name="paused" defaultChecked={settings.paused} /> Pause reminders
          </span>
        </label>
        {(["eventLead","deadlineLead","taskLead"] as const).map((key,i)=><label key={key}>{["Event starts","Deadlines","Scheduled tasks"][i]}<select name={key} defaultValue={settings[key]??""}><option value="">No automatic alert</option>{[0,5,15,30,60,1440].map(m=><option key={m} value={m}>{m?m+" minutes before":"At the time"}</option>)}</select></label>)}
        <button type="submit" disabled={save.isPending}>
          Save delivery settings
        </button>
        {save.isSuccess && <span role="status">Saved</span>}
        {save.isError && <p role="alert">{save.error.message}</p>}
      </form>
    </section>
  );
}

function localInput(instant: string) {
  const date = new Date(instant);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
function RuleEditor({ rule, close,automations=false }: { rule?: ReminderRule; automations?:boolean; close: () => void }) {
  const plan = usePlan().data;
  type ClockTrigger = Exclude<RuleInput["trigger"]["kind"], "gmail">;
  const [kind, setKind] = useState<ClockTrigger>(rule && rule.trigger.kind !== "gmail" ? rule.trigger.kind : (automations?"daily":"at"));
  const [error, setError] = useState("");
  const [id] = useState(() => rule?.id ?? crypto.randomUUID());
  const save = useMutation({
    mutationFn: async (body: RuleInput) => {
      await api.PUT("/api/reminders/{id}", { params: { path: { id } }, body });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: remindersKey });
      close();
    },
  });
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const taskId = String(form.get("task") || "");
    const at = new Date(String(form.get("at")));
    if (kind === "at" && !Number.isFinite(+at)) return setError("Choose a valid date and time.");
    const trigger: RuleInput["trigger"] =
      kind === "at"
        ? { kind, at: at.toISOString() }
        : kind === "routine"
          ? {
              kind,
              time: String(form.get("time")),
              instruction: String(form.get("instruction") ?? "").trim(),
            }
          : kind === "daily"
            ? {
                kind,
                time: String(form.get("time")),
                summary: form.get("summary") === "blocked" ? "blocked" : "agenda",
                synthesize: form.has("synthesize"),
              }
            : kind === "due-tasks"
              ? { kind, minutes: Number(form.get("minutes")) }
              : {
                  kind,
                  anchor: form.get("anchor") === "due" ? "due" : "start",
                  minutes: Number(form.get("minutes")),
                };
    setError("");
    save.mutate({
      title: String(form.get("title")).trim(),
      enabled: form.has("enabled"),
      ...((kind === "at" || kind === "before") && taskId ? { taskId } : {}),
      trigger,
    });
  }
  return (
    <form onSubmit={submit}>
      <label>
        Reminder title
        <input name="title" defaultValue={rule?.title} maxLength={240} required />
      </label>
      <label>
        When
        <select
          aria-label="When"
          value={kind}
          onChange={(e) => setKind(e.target.value as typeof kind)}
        >
          {!automations && <><option value="at">Specific time</option>
          <option value="before">Before a task</option>
          <option value="due-tasks">Before every due task</option></>}
          {automations && <><option value="daily">Daily brief</option>
          <option value="routine">Scheduled agent routine</option></>}
        </select>
      </label>
      {(kind === "at" || kind === "before") && (
        <label>
          Task
          <select
            aria-label="Task"
            name="task"
            defaultValue={rule?.taskId ?? ""}
            required={kind === "before"}
          >
            <option value="">{kind === "before" ? "Choose a task" : "No task"}</option>
            {plan?.tasks.map((task) => (
              <option key={task.id} value={task.id}>
                {task.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "at" && (
        <PlannerDatePicker label={"Date and time ("+Intl.DateTimeFormat().resolvedOptions().timeZone+")"} withTime name="at" required
          defaultValue={rule?.trigger.kind === "at" ? localInput(rule.trigger.at) : undefined} />
      )}
      {kind === "before" && (
        <>
          <label>
            Relative to
            <select
              name="anchor"
              defaultValue={rule?.trigger.kind === "before" ? rule.trigger.anchor : "start"}
            >
              <option value="start">Task start</option>
              <option value="due">Due date</option>
            </select>
          </label>
        </>
      )}
      {(kind === "before" || kind === "due-tasks") && (
        <label>
          Minutes before
          <input
            type="number"
            min="0"
            name="minutes"
            max="43200"
            defaultValue={
              rule?.trigger.kind === "before" || rule?.trigger.kind === "due-tasks"
                ? rule.trigger.minutes
                : 15
            }
            required
          />
        </label>
      )}
      {kind === "routine" && (
        <>
          <label>
            Time
            <input type="time" name="time" required
              defaultValue={rule?.trigger.kind === "routine" ? rule.trigger.time : "09:00"} />
          </label>
          <label>
            Agent instruction
            <textarea
              name="instruction"
              maxLength={2000}
              required
              defaultValue={rule && "instruction" in rule.trigger ? rule.trigger.instruction : ""}
            />
          </label>
        </>
      )}
      {kind === "daily" && (
        <>
          <label>
            Time
            <input
              type="time"
              name="time"
              required
              defaultValue={rule?.trigger.kind === "daily" ? rule.trigger.time : "09:00"}
            />
          </label>
          <label>
            Include
            <select
              name="summary"
              defaultValue={rule?.trigger.kind === "daily" ? rule.trigger.summary : "agenda"}
            >
              <option value="agenda">Agenda</option>
              <option value="blocked">Blocked tasks</option>
            </select>
          </label>
          <label>
            <span>
              <input
                type="checkbox"
                name="synthesize"
                defaultChecked={rule?.trigger.kind === "daily" && rule.trigger.synthesize}
              />{" "}
              Prioritize this brief with the agent
            </span>
          </label>
        </>
      )}
      <label>
        <span>
          <input type="checkbox" name="enabled" defaultChecked={rule?.enabled ?? true} /> Enabled
        </span>
      </label>
      <div className="actions">
        <button type="submit" disabled={save.isPending}>
          Save reminder
        </button>
        <button type="button" onClick={close}>
          Cancel
        </button>
      </div>
      {(error || save.error) && <p role="alert">{error || save.error?.message}</p>}
    </form>
  );
}

function SavedEmailRules({ rules }: { rules: ReminderRule[] }) {
  const entries = rules.filter(rule => rule.trigger.kind === "gmail");
  const change = useMutation({
    mutationFn: async ({rule, remove}: {rule:ReminderRule; remove?:boolean}) => {
      const params = {path:{id:rule.id}};
      if (remove) await api.DELETE("/api/reminders/{id}", {params});
      else await api.PUT("/api/reminders/{id}", {params, body:{title:rule.title, trigger:rule.trigger, enabled:!rule.enabled}});
    },
    onSuccess: () => queryClient.invalidateQueries({queryKey:remindersKey}),
  });
  if (!entries.length) return null;
  return <details className="connection-card">
    <summary>Previously saved email rules ({entries.length})</summary>
    {entries.map(rule => <div key={rule.id} className="rule-fields">
      <strong>{rule.title}</strong>
      {rule.trigger.kind === "gmail" && <p>{rule.trigger.condition} · {rule.trigger.instruction}</p>}
      <div className="actions">
        <button type="button" disabled={change.isPending} onClick={() => change.mutate({rule})}>{rule.enabled ? "Pause" : "Resume"}</button>
        <button type="button" disabled={change.isPending} onClick={() => change.mutate({rule,remove:true})}>Delete</button>
      </div>
    </div>)}
    {change.error && <p role="alert">{change.error.message}</p>}
  </details>;
}

function ReminderList({ rules,automations }: { rules: ReminderRule[];automations:boolean }) {
  const [editing, setEditing] = useState<string>();
  const remove = useMutation({
    mutationFn: async (id: string) => {
      await api.DELETE("/api/reminders/{id}", { params: { path: { id } } });
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: remindersKey }),
  });
  return (
    <section className="setting-row">
      <div>
        <h2>{automations?"Briefs and routines":"Reminders"}</h2>
        <p>{automations?"Schedule a brief or a recurring agent instruction.":"Set alerts from any notebook item, or manage custom rules here."}</p>
      </div>
      <div>
        {rules.map((rule) => (
          <div key={rule.id} className="rule-fields">
            {editing === rule.id ? (
              <RuleEditor automations={automations} rule={rule} close={() => setEditing(undefined)} />
            ) : (
              <>
                <strong>{rule.title}</strong>
                <small>
                  {rule.deliveryNote ?? (rule.enabled
                    ? rule.nextAt
                      ? new Date(rule.nextAt).toLocaleString()
                      : "Waiting for a matching time"
                    : "Paused")}
                </small>
                <div className="actions">
                  <button type="button" onClick={() => setEditing(rule.id)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => remove.mutate(rule.id)}
                  >
                    Delete
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
        {editing === "new" ? (
          <RuleEditor automations={automations} close={() => setEditing(undefined)} />
        ) : (
          <button type="button" onClick={() => setEditing("new")}>
            {automations?"New automation":"New reminder"}
          </button>
        )}
        {remove.error && <p role="alert">{remove.error.message}</p>}
      </div>
    </section>
  );
}

function supportsPush() {
  return (
    typeof navigator !== "undefined" &&
    "serviceWorker" in navigator &&
    "PushManager" in window &&
    "Notification" in window
  );
}
function subscriptionKey(key: string) {
  const value = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(value, (char) => char.charCodeAt(0));
}
function PushSettings({ publicKey }: { publicKey: string | null }) {
  const prefix = "2do.push.";
  const owner = useVerifiedScope();
  const [device, setDevice] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const supported = supportsPush();
  const test=useMutation({mutationFn:async()=>{if(device)await api.POST("/api/reminders/push/{id}/test",{params:{path:{id:device}}});}});
  useEffect(() => {
    let active = true;
    async function check() {
      if (!supported || !owner) return;
      const record = localStorage.getItem(prefix + owner);
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = await reg?.pushManager.getSubscription();
      if (active && sub) setDevice(record);
    }
    void check()
      .catch(() => {})
      .finally(() => {
        if (active) setReady(true);
      });
    return () => {
      active = false;
    };
  }, [supported, owner]);
  const toggle = useMutation({
    mutationFn: async () => {
      if (!owner) throw new Error("Reopen settings after signing in.");
      if (device) {
        await api.DELETE("/api/reminders/push/{id}", { params: { path: { id: device } } });
        localStorage.removeItem(prefix + owner);
        setDevice(null);
        const reg = await navigator.serviceWorker.getRegistration("/");
        await (await reg?.pushManager.getSubscription())?.unsubscribe();
        return;
      }
      if (!publicKey || !supported) throw new Error("Push delivery is unavailable.");
      if ((await Notification.requestPermission()) !== "granted")
        throw new Error("Your browser has disabled notifications for 2do.");
      await navigator.serviceWorker.register("/agent-worker.js", { scope: "/" });
      const reg = await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      // Switching planners rotates the endpoint so the previous planner cannot deliver here.
      if (sub && !localStorage.getItem(prefix + owner)) {
        await sub.unsubscribe();
        sub = null;
      }
      sub ??= await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: subscriptionKey(publicKey),
      });
      const json = sub.toJSON();
      if (!json.endpoint || !json.keys?.auth || !json.keys.p256dh)
        throw new Error("The browser returned an incomplete subscription.");
      const id = localStorage.getItem(prefix + owner) ?? crypto.randomUUID();
      await rememberPushScope(owner);
      await api.PUT("/api/reminders/push/{id}", {
        params: { path: { id } },
        body: {
          endpoint: json.endpoint,
          keys: { auth: json.keys.auth, p256dh: json.keys.p256dh },
          expirationTime: sub.expirationTime,
        },
      });
      for (const name of Object.keys(localStorage))
        if (name.startsWith(prefix)) localStorage.removeItem(name);
      localStorage.setItem(prefix + owner, id);
      setDevice(id);
    },
  });
  return (
    <section className="setting-row">
      <div>
        <h2>Device notifications</h2>
        <p>
          {!supported
            ? "This browser does not support Web Push."
            : !publicKey
              ? "Push delivery is not configured."
              : "Receive reminders when 2do is closed."}
        </p>
      </div>
      <div>
        <button
          type="button"
          disabled={toggle.isPending || !ready || !owner || !supported || (!publicKey && !device)}
          onClick={() => toggle.mutate()}
        >
          {device ? "Disable on this device" : "Enable on this device"}
        </button>
        {device && <button type="button" disabled={test.isPending} onClick={()=>test.mutate()}>Send test notification</button>}
        {test.isSuccess && <p role="status">Test accepted by the push provider. Check this device.</p>}
        {test.error && <p role="alert">{test.error.message}</p>}
        {toggle.error && <p role="alert">{toggle.error.message}</p>}
      </div>
    </section>
  );
}

export function NotificationSettings({automations=false}:{automations?:boolean}) {
  const query = useQuery({
    queryKey: remindersKey,
    queryFn: async ({ signal }) => {
      const { data } = await api.GET("/api/reminders", { signal });
      if (!data) throw new Error("Reminders unavailable.");
      return data;
    },
  });
  return (
    <div className="agent-settings">
      {query.isError ? (
        <p role="alert">
          {query.error.message}{" "}
          <button type="button" onClick={() => void query.refetch()}>
            Retry
          </button>
        </p>
      ) : (
        query.data && (
          <>
            {!automations && <DeliverySettings
              key={JSON.stringify(query.data.settings)}
              settings={query.data.settings}
            />}
            {automations && <SavedEmailRules rules={query.data.rules} />}
            <ReminderList automations={automations} rules={query.data.rules.filter(rule=>rule.trigger.kind !== "gmail" && (rule.trigger.kind==="daily" || rule.trigger.kind==="routine")===automations && !rule.managed)} />
            {!automations && <PushSettings publicKey={query.data.pushPublicKey} />}
          </>
        )
      )}
    </div>
  );
}

export function AgentSettings(){return <div className="agent-settings">
      <AgentConnections />
      <EmailPlaybookSettings />
      <AgentMemorySettings />
      <section className="setting-row">
        <div>
          <h2>Default chat model</h2>
          <p>Main and side chats use this model unless you choose one in the conversation.</p>
        </div>
        <ChatModelPicker />
      </section>
      <ApprovalSettings />
<NotificationSettings automations/></div>;}
