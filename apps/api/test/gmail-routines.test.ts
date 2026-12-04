import { env, runInDurableObject } from "cloudflare:test";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { SqlitePlannerDatabase } from "../src/db/planner.ts";
import { PlannerReminders } from "../src/core/reminders.ts";
import { MailSuggestions } from "../src/connectors/mail-suggestions.ts";
import { WorkersAiError } from "../src/workers-ai.ts";
import { expect, it } from "vite-plus/test";
import type { ConnectorEnv } from "../src/connectors/connection.ts";
import { triageMail, type MailDecision } from "../src/agents/email-triage.ts";
import { digestUuid, stableInboxKey } from "../src/core/agent-keys.ts";

const quiet: MailDecision = {mode:"quiet", summary:"", evidence:"", actions:[], needsBody:false};
const excerpt = {subject:"Interview invitation", snippet:"Your interview is on December 9.", receivedAt:Date.now()};
it("matches configured conditions independently of built-in triage and requires evidence in the email", async () => {
  const candidates = ["interview invitation","payment due","budget report"].map((condition,i)=>({id:String(i),generation:"first",condition}));
  const decision = await triageMail({run: async()=>Response.json({response:{
    rule_1:{status:"match",quote:excerpt.snippet}, rule_2:{status:"miss",quote:""}, rule_3:{status:"miss",quote:""},
  }})}, excerpt, {}, candidates);
  expect(decision.mode).toBe("quiet");
  expect(decision.matches).toEqual([{id:"0",generation:"first",quote:excerpt.snippet}]);
});

it("matches literal subjects without inference and uses only text from the actual email as evidence", async () => {
  const exact = {id:"literal", generation:"first", condition:"INTERVIEW", matchBy:"subject" as const};
  const only = await triageMail({run:async()=>{throw Error("unexpected inference")}}, excerpt, {}, [exact]);
  expect(only.matches[0].id).toBe("literal");
  const semantic = {...exact, matchBy:"meaning" as const};
  const result = await triageMail({run:async()=>Response.json({response:{rule_1:{status:"match",quote:"invented quote"}}})},excerpt,{},[semantic]);
  expect(result.matches[0].quote).toBe(excerpt.subject+"\n"+excerpt.snippet);
});

it("handles two simultaneous arrivals, deduplicates retries, publishes each chosen action and fences revoked runs", async () => {
  const owner="dev:"+crypto.randomUUID();
  const planner=(env as unknown as ConnectorEnv).USER_PLANNER.getByName(owner);
  await planner.rememberConnectorOwner(owner);
  const since=Date.now()-1000;
  await planner.setMailConsent(since);
  const id=crypto.randomUUID(), other=crypto.randomUUID();
  const instruction="Prepare a day before the interview";
  const rule={title:"Interview prep",enabled:true,trigger:{kind:"gmail",action:"propose-task",condition:"Interview invitation",instruction}};
  async function save(id:string, body:typeof rule) {
    const response=await planner.fetch("https://local/api/reminders/"+id,{method:"PUT",headers:{"content-type":"application/json","x-2do-agent-owner":owner},body:JSON.stringify(body)});
    expect(await response.text()).not.toContain("error");
    expect(response.status).toBe(200);
  }
  await save(id,rule);
  await save(other,{...rule,trigger:{...rule.trigger,action:"notify"}});
  expect((await planner.mailContext("thread",since)).rules).toHaveLength(0);
  const receivedAt=Date.now(), source="https://mail.google.com/mail/#all/synthetic";
  const matches=(await planner.mailContext("thread",receivedAt)).rules.map(r=>({...r,quote:excerpt.snippet}));
  expect(matches).toHaveLength(2);
  const mail={id:"message",since,thread:"thread",subject:excerpt.subject,source,receivedAt,matches,decision:quiet};
  await planner.receiveMail(mail);
  await planner.receiveMail(mail);
  await planner.receiveMail({...mail,id:"second"});
  const run=async(ruleId:string,messageId:string)=>digestUuid(await stableInboxKey(["gmail-routine",ruleId,messageId]));
  const first=await run(id,mail.id), notification=await run(other,mail.id);
  await runInDurableObject(planner,(_,ctx)=>{
    expect(ctx.storage.sql.exec("SELECT count(*) n FROM gmail_routine_event").one().n).toBe(4);
    expect(ctx.storage.sql.exec("SELECT count(*) n FROM reminder_routine_run").one().n).toBe(4);
    ctx.storage.sql.exec("UPDATE reminder_routine_run SET attempts=1,due=NULL");
    const reminders = new PlannerReminders(ctx.storage, new SqlitePlannerDatabase(drizzle(ctx.storage)), () => {}, {}, owner);
    reminders.runs.settle(first, first, receivedAt);
    reminders.runs.settle(first, first, receivedAt);
    expect(ctx.storage.sql.exec("SELECT round FROM gmail_routine_event WHERE runId=?",first).one().round).toBe(1);
    expect(ctx.storage.sql.exec("SELECT due FROM reminder_routine_run WHERE id=?",first).one().due).toBe(receivedAt+60000);
  });
  const result={title:"Prepare for interview",body:"Review the role and practice questions.",due:"2026-12-08"};
  await planner.finishMailRoutine(first,result);
  await planner.finishMailRoutine(first,result);
  await planner.finishMailRoutine(notification,result);
  await runInDurableObject(planner,(_,ctx)=>{
    const rows=ctx.storage.sql.exec<{kind:string;status:string;source:string;due:string|null}>(
      "SELECT kind,status,json_extract(document,'$.source') source,json_extract(document,'$.command.args.requestBody.due.date') due FROM agent_inbox").toArray();
    expect(rows).toEqual(expect.arrayContaining([
      {kind:"proposal", status:"pending", source, due:"2026-12-08"},
      {kind:"notification", status:"published", source, due:null},
    ]));
    expect(rows).toHaveLength(2);
    const reminders = new PlannerReminders(ctx.storage, new SqlitePlannerDatabase(drizzle(ctx.storage)), () => {}, {}, owner);
    reminders.runs.settle(first, first + "/1", receivedAt + 10000);
    expect(ctx.storage.sql.exec("SELECT round,published FROM gmail_routine_event WHERE runId=?",first).one()).toEqual({round:1,published:1});
    expect(ctx.storage.sql.exec("SELECT count(*) n FROM gmail_attention").one().n).toBe(2);
  });
  await save(id,{...rule,enabled:false});
  expect(await planner.finishMailRoutine(first,result)).toMatch(/no longer active/);
  await planner.setMailConsent(null);
  expect(await planner.finishMailRoutine(notification,result)).toMatch(/no longer active/);
  await planner.receiveMail({...mail,id:"late"});
  await runInDurableObject(planner,(_,ctx)=>expect(ctx.storage.sql.exec("SELECT count(*) n FROM gmail_routine_event").one().n).toBe(0));
});

it("keeps an arrival queued until the daily model allocation resets and exposes its retry status", async () => {
  const connection=(env as unknown as ConnectorEnv).GOOGLE_CONNECTION.getByName(crypto.randomUUID());
  await runInDurableObject(connection, async (_,ctx) => {
    const jobs=new MailSuggestions(ctx.storage.sql);
    const now=Date.parse("2026-12-02T18:12:00Z"), reset=Date.parse("2026-12-03T00:00:00Z");
    jobs.enqueue({id:"synthetic"},now);
    await jobs.processOne(now, async()=>{throw new WorkersAiError("test",429,'{"internalCode":4006}');});
    expect(jobs.retryStatus()).toEqual({pending:1,at:reset,quota:true});
    expect(jobs.nextDue()).toBe(reset);
    await jobs.processOne(reset, async()=>{});
    expect(jobs.retryStatus()).toBeUndefined();
  });
});
