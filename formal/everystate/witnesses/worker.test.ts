// Regression witnesses replay the original audit interleavings against the repaired application.
import { env, runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { createTask } from "../../../apps/api/src/interfaces/plan.ts";
import { PlannerReminders } from "../../../apps/api/src/core/reminders.ts";
import type { MailArrival } from "../../../apps/api/src/core/mail-attention.ts";

function fixture() {
  const name = crypto.randomUUID();
  const stub = env.USER_PLANNER.getByName(name);
  const owner = stub.id.toString();
  const call = async (path: string, method = "GET", data?: unknown) => {
    const res = await stub.fetch("https://fixture.test/api/" + path, {
      method, headers: {"Content-Type": "application/json", "X-2do-Room-Viewer": owner},
      ...(data === undefined ? {} : {body: JSON.stringify(data)}),
    });
    return {status: res.status, body: await res.text()};
  };
  return { name, stub, owner, call };
}

it("RoomInitialization: a missing paragraphs read leaves subsequent open functional on the same warm object", async () => {
  const {stub,call} = fixture();
  expect((await call("days/2027-01-01/paragraphs")).status).toBe(404);
  expect((await call("shared-days/me/2027-01-01/open","POST")).status).toBe(200);
  expect((await call("days/2027-01-01/paragraphs")).status).toBe(200);
});

it("SharedSession: probe and upgrade both reject a missing room", async () => {
  const {call}=fixture();
  expect((await call("shared-days/me/2027-01-01/session")).status).toBe(404);
  const {stub,owner}=fixture();
  const url="https://fixture.test/api/shared-days/me/2027-01-01/";
  for(let i=0;i<2;i++) {
    const probe=await stub.fetch(url+"session",{headers:{"X-2do-Room-Viewer":owner}});
    expect(probe.status).toBe(404);await probe.text();
    const upgrade=await stub.fetch(url+"socket",{headers:{"X-2do-Room-Viewer":owner,Upgrade:"websocket"}});
    expect(upgrade.status).toBe(404);await upgrade.text();
  }
});

it("HistoryAlarm control: process re-arms the retry after a history provider failure",async()=>{
  const {stub,name}=fixture();
  await runInDurableObject(stub,async(_,ctx)=>{
    ctx.storage.kv.put("agent:routing-owner",name);
    ctx.storage.sql.exec("INSERT OR REPLACE INTO agent_history_job(chat,due) VALUES('me',1)");
    await ctx.storage.setAlarm(Date.now()+3600000);
  });
  // The test Worker has no remote Flue agent binding. The real history failure path runs.
  await runDurableObjectAlarm(stub);
  await runInDurableObject(stub,async(_,ctx)=>{
    const r=ctx.storage.sql.exec<{due:number;attempts:number}>("SELECT due,attempts FROM agent_history_job WHERE chat='me'").one();
    expect(r.attempts).toBeGreaterThan(0);
    expect(r.due).toBeGreaterThan(0);
    expect(await ctx.storage.getAlarm()).toBe(r.due);
  });
});

it("DevicePush: rotating keys on a registered device preserves the queued workspace notification",async()=>{
  const {stub}=fixture();
  await runInDurableObject(stub,(_,ctx)=>{
    const service=new PlannerReminders(ctx.storage, {} as never, ()=>{}, {WEB_PUSH_PUBLIC_KEY:"test",WEB_PUSH_PRIVATE_KEY:"test",WEB_PUSH_SUBJECT:"test"},ctx.id.toString());
    const subscription={endpoint:"https://push.example.test/device",keys:{auth:"old",p256dh:"test"},expirationTime:null};
    service.subscribe("device",subscription);
    service.queueWorkspacePush("notice",1);
    expect(ctx.storage.sql.exec("SELECT * FROM workspace_push").toArray()).toHaveLength(1);
    service.subscribe("device",{...subscription,keys:{...subscription.keys,auth:"rotated"}});
    expect(ctx.storage.sql.exec("SELECT * FROM workspace_push").toArray()).toHaveLength(1);
    expect(ctx.storage.sql.exec("SELECT * FROM reminder_device").toArray()).toHaveLength(1);
  });
});

it("MailWithdrawal: withdrawing an already-deleted, previously approved commitment leaves it deleted and publishes a notification",async()=>{
  const {stub,name,call}=fixture();
  await stub.rememberConnectorOwner(name);
  const since=Date.now()-10000;await stub.setMailConsent(since);
  const mail:MailArrival={id:"first",thread:"thread",since,receivedAt:since+1,source:"https://mail.google.com/mail/#all/example",decision:{
    mode:"now",summary:"Send slides",evidence:"Synthetic fixture",needsBody:false,actions:[{title:"Send slides",due:null,prior:null,withdraw:false}]}};
  await stub.receiveMail(mail);
  const [first]=JSON.parse((await call("agent/inbox?view=action")).body).items;
  expect((await call("agent/inbox/"+first.id+"/decision","POST",{decision:"approve",version:first.version})).status).toBe(200);
  const [task]=JSON.parse((await call("tasks")).body).tasks;
  expect([200,204]).toContain((await call("tasks/"+task.id,"DELETE")).status);
  await stub.receiveMail({...mail,id:"withdraw",receivedAt:since+2,decision:{...mail.decision,actions:[{title:"No slides needed",due:null,prior:first.id,withdraw:true}]}});
  expect(JSON.parse((await call("agent/inbox?view=action")).body).items).toEqual([]);
  const updates=JSON.parse((await call("agent/inbox?view=updates")).body).items;
  expect(updates).toEqual(expect.arrayContaining([expect.objectContaining({kind:"notification",title:"No slides needed"})]));
  expect(JSON.parse((await call("tasks")).body).tasks).toHaveLength(0);
});

it("RichText: each supported mark survives projection and paragraph reads", async () => {
  const {call} = fixture();
  for (const [i,mark] of ["strong","em","underline"].entries()) {
    const day="2027-02-0"+(i+1), path="days/"+day;
    const original={type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Hello",marks:[{type:mark}]}]}]};
    expect((await call(path,"PUT",{version:1,revision:0,doc:original,newTasks:[]})).status).toBe(200);
    expect((await call("shared-days/me/"+day+"/open","POST")).status).toBe(200);
    const paragraphs=await call(path+"/paragraphs");
    expect(paragraphs.status,paragraphs.body).toBe(200);
    expect(JSON.parse(paragraphs.body)[0].text).toBe("Hello");
  }
});

it("ProposalDeadline: a proposal past expiresAt cannot request a revision before its alarm runs",async()=>{
  const {call,stub,name}=fixture();
  const {id,revision}=JSON.parse((await call("tasks","POST",{title:"Synthetic task"})).body);
  const group=JSON.parse((await call("agent/changes","POST",{id:crypto.randomUUID(),title:"Rename",reason:"Audit fixture",expiresAt:new Date(Date.now()+3600000).toISOString(),steps:[{operation:"updateTask",args:{id,requestBody:{revision,title:"New title"}}}]})).body);
  // Advance only the durable business deadline, keeping the alarm pending. This is the
  // same guard input as a timer that hasn't yet run when the wall clock crosses expiry.
  await runInDurableObject(stub,(_,ctx)=>{
    const past=new Date(Date.now()-1000).toISOString();
    ctx.storage.sql.exec("UPDATE agent_inbox SET document=json_set(document,'$.expiresAt',?,'$.conversation',?),due=? WHERE id=?",past,name,Date.now()-1000,group.id);
  });
  const reply=await call("agent/inbox/"+group.id+"/decision","POST",{version:group.version,decision:"revise",answer:"Use a shorter title"});
  expect(reply.status,reply.body).toBe(409);
});

it("HealthTracking: a combined request enables only the authorized recovery feature",async()=>{
  const {vi}=await import("vite-plus/test");
  const auth=await import("../../../apps/api/src/connectors/auth.ts");
  const {GoogleConnection}=await import("../../../apps/api/src/connectors/connection.ts");
  const {sleepScope}=await import("../../../apps/api/src/connectors/recovery.ts");
  const state=new Map<string,any>();
  const kv={get:(key:string)=>state.get(key),put:(k:string,v:unknown)=>state.set(k,v),delete:(k:string)=>state.delete(k)};
  const pending={kind:"google-health",state:"consent",expires:Date.now()+60000,planner:"planner",options:{importEvents:false,exportEvents:false},health:{recovery:true,chatRecovery:false,trackWorkouts:true}};
  const bindings={GOOGLE_TOKEN_KEY:btoa("a".repeat(32)),GOOGLE_CLIENT_ID:"test",
    USER_PLANNER:{idFromString:(s:string)=>s,get:()=>({setWorkoutTracking:async()=>{}})}};
  const token=vi.spyOn(auth,"oauth").mockReturnValue({getToken:async()=>({tokens:{refresh_token:"synthetic",id_token:"synthetic",scope:sleepScope}})} as never);
  const identity=vi.spyOn(auth,"verifiedGoogleIdentity").mockResolvedValue({email:"fixture@example.test",sub:"fixture"});
  const object={kv,env:bindings,id:"connection",ctx:{storage:{transaction:async(fn:any)=>fn({setAlarm:async()=>{}})}},run:(fn:()=>unknown)=>fn(),grant:()=>kv.get("grant"),recovery:()=>({restrict:()=>{}}), reportExportPermission:async()=>{}};
  try{
    Object.setPrototypeOf(object,GoogleConnection.prototype);
    kv.put("pending",pending);
    expect(await GoogleConnection.prototype.complete.call(object as never,"consent","code")).toBeNull();
    expect(kv.get("grant").health.trackWorkouts).toBe(false);
    expect(kv.get("grant").health.recovery).toBe(true);
    expect(kv.get("grant").permissions).toEqual([sleepScope]);
  } finally{token.mockRestore();identity.mockRestore();}
});

it("HealthTracking: health sync repairs interruption between the two durable writes",async()=>{
  const {vi}=await import("vite-plus/test");
  const auth=await import("../../../apps/api/src/connectors/auth.ts");
  const health=await import("../../../apps/api/src/connectors/google-health.ts");
  const {GoogleConnection}=await import("../../../apps/api/src/connectors/connection.ts");
  const {stub,call}=fixture();
  await call("task-plugins/fitness","PUT",{enabled:true});
  const state=new Map<string,any>();
  const kv={get:(k:string)=>state.get(k),put:(k:string,v:unknown)=>state.set(k,v),delete:(k:string)=>state.delete(k)};
  kv.put("pending",{kind:"google-health",state:"s",expires:Date.now()+60000,options:{importEvents:false,exportEvents:false},health:{trackWorkouts:true,recovery:false,chatRecovery:false},planner:stub.id.toString()});
  let propagationCalls=0;
  const planner={fitnessImportEpoch:()=>stub.fitnessImportEpoch(),applyWorkoutPage:(...args:Parameters<typeof stub.applyWorkoutPage>)=>stub.applyWorkoutPage(...args),setWorkoutTracking:async(account:string,since:number|null)=>{
    if(++propagationCalls===1)throw new Error("synthetic interruption before planner persisted the epoch");
    return stub.setWorkoutTracking(account,since);
  }};
  const proto=GoogleConnection.prototype, ctx={storage:{setAlarm:async()=>{},transaction:async(fn:any)=>fn({setAlarm:async()=>{},deleteAlarm:async()=>{}})}};
  const fixtureObject={kv,ctx,env:{GOOGLE_TOKEN_KEY:btoa("a".repeat(32)),USER_PLANNER:{idFromString:(s:string)=>s,get:()=>planner}},id:"x",run:(fn:()=>unknown)=>fn(),grant:()=>kv.get("grant"),recovery:()=>({restrict:()=>{}}),reportExportPermission:async()=>{},auth:async()=>({})};
  const mocks=[
    vi.spyOn(auth,"oauth").mockReturnValue({getToken:async()=>({tokens:{refresh_token:"synthetic",id_token:"synthetic",scope:"https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly"}})} as never),
    vi.spyOn(auth,"verifiedGoogleIdentity").mockResolvedValue({email:"test@example.test",sub:"sub"}),
    vi.spyOn(health,"googleHealth").mockReturnValue({workouts:async()=>({workouts:[{id:"workout",start:new Date(kv.get("grant").trackSince+1).toISOString(),activity:"running",elapsedMinutes:30,minutes:30,km:5,running:true}]})}),
  ];
  try{
    Object.setPrototypeOf(fixtureObject,proto);
    await expect(proto.complete.call(fixtureObject as never,"s","code")).rejects.toThrow("synthetic interruption");
    for(let i=0;i<3;i++) await proto.alarm.call(fixtureObject as never);
    expect(propagationCalls).toBe(2);expect(kv.get("grant").trackSince).toBeTypeOf("number");
    await runInDurableObject(stub,(_,state)=>{
      expect(state.storage.kv.get("workout-tracking")).toEqual({account:"sub",since:kv.get("grant").trackSince});
      expect(state.storage.sql.exec("SELECT id FROM connected_workout").toArray()).toHaveLength(1);
      expect(state.storage.sql.exec("SELECT id FROM task").toArray()).toHaveLength(1);
    });
  } finally {for(const m of mocks)m.mockRestore();}
});

it("GroupReplay control: the two concurrent public requests in this run distinguish conflicting group payloads",async()=>{
  const {call}=fixture();
  const task=JSON.parse((await call("tasks","POST",{title:"original"})).body);
  const id=crypto.randomUUID();
  const make=(title:string)=>({id,title,reason:"Synthetic proposal",steps:[{operation:"updateTask",args:{id:task.id,requestBody:{revision:task.revision,title}}}]});
  const [a,b]=await Promise.all([call("agent/changes","POST",make("first")),call("agent/changes","POST",make("second"))]);
  expect([a.status,b.status].sort()).toEqual([200,409]);
});

it("WakeEligibility control: an early alarm restores the future reminder deadline",async()=>{
  const {stub,call}=fixture();
  const id=crypto.randomUUID(),time=new Date(Date.now()+3600000).toISOString();
  const r=await call("reminders/"+id,"PUT",{title:"Future",enabled:true,trigger:{kind:"at",at:time}});
  expect(r.status,r.body).toBe(200);
  await runInDurableObject(stub,async(_,ctx)=>expect(await ctx.storage.getAlarm()).toBe(Date.parse(time)));
  await runDurableObjectAlarm(stub); // deliberately deliver before its deadline
  await runInDurableObject(stub,async(_,ctx)=>{
    expect(ctx.storage.sql.exec<{due:number}>("SELECT due FROM reminder_slot WHERE ruleId=?",id).one().due).toBe(Date.parse(time));
    expect(await ctx.storage.getAlarm()).toBe(Date.parse(time));
  });
});

it("WakeEligibility control: a matched workout withdrawal reopens a real task and arms its reminder",async()=>{
  const {stub,call}=fixture();
  await call("task-plugins/fitness","PUT",{enabled:true});
  const day="2031-04-12",epoch=(await stub.fitnessImportEpoch())!, since=Date.parse(day)-1;
  await stub.setWorkoutTracking("fit",since);
  const task=JSON.parse((await call("tasks","POST",{title:"Go for a run",schedule:{type:"day",date:day}})).body);
  const id=crypto.randomUUID();
  expect((await call("reminders/"+id,"PUT",{taskId:task.id,title:"Run",enabled:true,trigger:{kind:"before",anchor:"start",minutes:15}})).status).toBe(200);
  await stub.applyWorkoutPage("fit",epoch,"scan",[{id:"w",activity:"running",running:true,start:day+"T18:00:00Z",minutes:30,elapsedMinutes:30,km:5}],true,undefined,since);
  expect(JSON.parse((await call("tasks/"+task.id)).body).completed).toBe(true);
  await runInDurableObject(stub,async(_,ctx)=>{
    // Drain independent inference work so the reminder is the only possible wake.
    ctx.storage.sql.exec("DELETE FROM task_classification");
    ctx.storage.sql.exec("DELETE FROM subtype_extraction");
    await ctx.storage.deleteAlarm();
  });
  await stub.clearWearableWorkouts("fit");
  expect(JSON.parse((await call("tasks/"+task.id)).body).completed).toBe(false);
  await runInDurableObject(stub,async(_,ctx)=>{
    expect(ctx.storage.sql.exec<{due:number}>("SELECT due FROM reminder_slot WHERE ruleId=?",id).one().due).toBeGreaterThan(Date.now());
    expect(await ctx.storage.getAlarm()).toBe(ctx.storage.sql.exec<{due:number}>("SELECT due FROM reminder_slot WHERE ruleId=?",id).one().due);
  });
});

it("WakeEligibility control: read-only MCP registration wakes eligible mail",async()=>{
  const {stub,name}=fixture();
  const since=Date.now()-1000;
  await stub.setMailConsent(since);
  await stub.receiveMail({id:"ownerless",thread:"thread",receivedAt:Date.now(),since,source:"https://mail.google.com/mail/#all/example",decision:{mode:"digest",summary:"Mail",evidence:"Synthetic",needsBody:false,actions:[]}});
  await runInDurableObject(stub,async(_,ctx)=>{
    expect(ctx.storage.kv.get("agent:routing-owner")).toBeUndefined();
    expect(ctx.storage.sql.exec<{due:number}>("SELECT due FROM gmail_attention").one().due).toBeTypeOf("number");
    expect(await ctx.storage.getAlarm()).toBeNull();
  });
  const {Client,StreamableHTTPClientTransport}=await import("@modelcontextprotocol/client");
  const {plannerConnection}=await import("../../../apps/api/src/mcp/connection.ts");
  const config=plannerConnection(env.USER_PLANNER,name,name);
  const client=new Client({name:"audit",version:"1"});await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{fetch:config.fetch}));
  try {await client.listTools();} finally {await client.close();}
  await expect.poll(()=>runInDurableObject(stub,async(_,ctx)=>{
    const due=ctx.storage.sql.exec<{due:number|null}>("SELECT due FROM gmail_attention").one().due;
    const alarm=await ctx.storage.getAlarm();
    return ctx.storage.kv.get("agent:routing-owner")===name && (due===null || (alarm!==null && alarm<=due));
  })).toBe(true);
});
it("WorkspaceRetry control: the short retry supersedes a 60s lease despite an intervening write",async()=>{
  const {stub,name}=fixture();
  await runInDurableObject(stub,async(obj,ctx)=>{
    const p=obj as unknown as {workspaceDelivery:{process:()=>Promise<void>;admit:(...a:any[])=>Promise<unknown>},commitTaskWrite:<T>(f:()=>T)=>Promise<T>};
    ctx.storage.kv.put("agent:routing-owner",name);
    ctx.storage.sql.exec("INSERT INTO agent_delivery(id,target,type,body,attributes,due) VALUES('work','me','gmail_attention','Hello','{}',1)");
    ctx.storage.sql.exec("INSERT INTO agent_flight(chat,key,report,payload,receipt,due) VALUES('me','other',0,'{}','{}',NULL)");
    const service=p.workspaceDelivery,original=service.admit.bind(service);
    service.admit=async(...a:any[])=>{await p.commitTaskWrite(()=>{});return original(...a);};
    try{await service.process();}finally{service.admit=original;}
    const due=ctx.storage.sql.exec<{due:number}>("SELECT due FROM agent_delivery WHERE id='work'").one().due;
    expect(await ctx.storage.getAlarm()).toBe(due);
  });
});
it("ReviewedCalendarWake control: replay of pending provider receipt expedites sync",async()=>{
  const {GoogleConnection}=await import("../../../apps/api/src/connectors/connection.ts");
  const command={kind:"google-calendar",generation:"g",account:"account",action:{op:"deletePublishedEvent",taskId:crypto.randomUUID(),revision:1}};
  let wakes=0;
  const object={run:(fn:()=>unknown)=>fn(),kv:{get:()=>undefined,put:()=>{}},grant:()=>({planner:"p"}),reviewContext:()=>({generation:"g",account:"account"}),env:{USER_PLANNER:{idFromString:()=>0,get:()=>({calendarActionReceipt:async()=>"awaiting-provider"})}},wake:async()=>{wakes++;}};
  const result=await GoogleConnection.prototype.executeReviewed.call(object as never,command as never,"receipt");
  expect(result).toBe("awaiting-provider");expect(wakes).toBe(1);
});
it("DisconnectRecovery control: each failed cleanup attempt persists an application wake",async()=>{
  const {GoogleConnection}=await import("../../../apps/api/src/connectors/connection.ts");
  const values=new Map<string,unknown>([["closing",true]]);let armed=false;
  const kv={get:(k:string)=>values.get(k),put:(k:string,v:unknown)=>values.set(k,v),delete:(k:string)=>values.delete(k)};
  const obj=Object.assign(Object.create(GoogleConnection.prototype),{run:(f:()=>unknown)=>f(),finishDisconnect:async()=>{throw new Error("dependency unavailable");}});
  Object.defineProperty(obj,"kv",{value:kv});
  Object.defineProperty(obj,"ctx",{value:{storage:{transaction:(fn:any)=>fn({setAlarm:async()=>{armed=true;}})}}});
  for(let i=0;i<7;i++){
    armed=false;
    // Both scheduler revisions persist their own fallback. The later revision
    // handles the provider error locally instead of asking for a platform retry.
    await obj.alarm().catch((err:Error)=>expect(err.message).toBe("dependency unavailable"));
    expect(armed).toBe(true);
  }
  expect(kv.get("closing")).toBe(true);
});

// Identical synthetic workload on both revisions. Times include the local SQL/DO
// commit path; provider delays are controlled. No foreground or remote model polling.
it("classification queue benchmark", async () => {
  for (const slowMs of [10, 250]) {
    const samples = [];
    for (let trial = 0; trial < 5; trial++) {
      const {stub} = fixture();
      const metrics = await runInDurableObject(stub, async (planner, ctx) => {
        const ids = Array.from({length: 9}, () => crypto.randomUUID()).sort();
        planner["plugins"].setEnabled("nutrition", true);
        const queue = planner["pluginDb"];
        for (const id of ids) {
          planner["planner"].create(createTask.parse({id, title: "Read a chapter"}));
          queue.enqueue(id, Date.now() - 1000);
        }
        // Trigger processDue directly, using its production scheduled transaction.
        // Block object re-entry only in this benchmark so workerd cannot deliver an
        // additional alarm while we measure the number of required dispatches.
        return ctx.blockConcurrencyWhile(async () => {
          const provider = planner["classifier"]!;
          const classify = provider.classify;
          const save = queue.saveResult.bind(queue);
          const exec = ctx.storage.sql.exec.bind(ctx.storage.sql);
          let calls = 0, active = 0, peak = 0, statements = 0, firstHealthyMs = 0, dispatches = 0;
          const startedAt = Date.now();
          provider.classify = inputs => Promise.all(inputs.map(async ({taskId}) => {
            calls++;
            peak = Math.max(peak, ++active);
            await scheduler.wait(taskId === ids[0] ? slowMs : 10);
            active--;
            return {taskId, scores: {"nutrition.meal": 0}};
          }));
          queue.saveResult = row => {
            save(row);
            if (row.taskId !== ids[0] && !firstHealthyMs) firstHealthyMs = Date.now() - startedAt;
          };
          ctx.storage.sql.exec = (...args) => { statements++; return exec(...args); };
          try {
            do {
              await planner["classification"]!.processDue(planner["commitTaskWrite"]);
              dispatches++;
            } while (queue.nextDue() !== null && dispatches < 3);
            expect(queue.nextDue()).toBeNull();
            return {firstHealthyMs, elapsedMs:Date.now()-startedAt, statements, calls, peak, dispatches};
          } finally {
            ctx.storage.sql.exec = exec;
            queue.saveResult = save;
            provider.classify = classify;
          }
        });
      });
      expect(metrics.calls).toBe(9);
      expect(metrics.peak).toBe(8);
      samples.push(metrics);
    }
    console.log("queue-benchmark", JSON.stringify({slowMs, samples}));
  }
}, 30000);
