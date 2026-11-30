// Operate only against the disposable fixture started by browser-fixture.py.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || "playwright-core");
const base = "http://localhost:18784", root = process.env.AUDIT_TRACE_DIR;
const browser = await chromium.launch({
  ...(process.env.CHROME_PATH && {executablePath:process.env.CHROME_PATH}),headless:true,
  args:["--disable-background-timer-throttling","--disable-renderer-backgrounding","--disable-backgrounding-occluded-windows"]
});
const traces = new Map();
function observe(model,action,state) {
  if(!traces.has(model)) traces.set(model,[]);
  traces.get(model).push({action,state});
}
try {
  const a=await browser.newContext(), b=await browser.newContext(), page=await a.newPage(), other=await b.newPage();
  const day="2027-04-14";
  const seeded=await a.request.put(base+"/api/days/"+day,{data:{version:1,revision:0,doc:{type:"doc",content:[{type:"paragraph",content:[{type:"text",text:"Synthetic notebook"}]}]},newTasks:[]}});
  assert(seeded.ok());
  const opened=await a.request.post(base+"/api/shared-days/me/"+day+"/open",{headers:{Origin:base}});
  const {owner}=await opened.json();
  const url=base+"/app/shared/"+owner+"/"+day;
  for(const p of [page,other]){
    await p.addInitScript(()=>{const WS=WebSocket;window.WebSocket=class extends WS{constructor(...args){super(...args);if(String(args[0]).includes("/shared-days/"))window.auditWire=this;}};});
    await p.goto(url);await p.getByRole("status").filter({hasText:/^Saved$/}).waitFor();
  }
  const editor=p=>p.getByRole("textbox",{name:"Shared notebook"});
  await editor(page).locator("p").first().click();
  const caret=other.locator(".collaboration-cursor__caret");
  await caret.first().waitFor();
  const presence=async()=>({connected:await page.evaluate(()=>window.auditWire.readyState===WebSocket.OPEN),visible:await caret.count()>0});
  observe("CursorPresence","Join",await presence());
  const checkCursor=(async()=>{
    for (let i=0;i<2;i++) {
      await new Promise(r=>setTimeout(r,17000));
      const observed=await presence();assert(observed.connected && observed.visible);
      observe("CursorPresence","KeepAlive",observed);
    }
    console.log("CursorPresence: connected cursor remained visible beyond the original expiry");
  })();
  // Independent context so the presence measurement above receives no selection changes.
  const ctx=await browser.newContext(), ui=await ctx.newPage();
  const renameHint=Promise.withResolvers();
  ui.on("websocket",wire=>wire.on("framereceived",({payload})=>{
    if(Buffer.isBuffer(payload) && payload[0]===4)renameHint.resolve();
  }));
  await ui.goto(url);await ui.getByRole("status").filter({hasText:/^Saved$/}).waitFor();
  const title=ui.getByRole("textbox",{name:"New task title"});
  const reached=Promise.withResolvers(), release=Promise.withResolvers();
  await ui.route("**/shared-days/*/*/task", async route=>{reached.resolve();await release.promise;await route.continue();});
  function draft(s){return s===""?"empty":s;}
  await title.fill("first");observe("SharedTaskComposer","EnterFirst",{draft:draft(await title.inputValue())});
  await ui.getByRole("button",{name:"Add task to day"}).click();await reached.promise;
  observe("SharedTaskComposer","Submit",{sending:await ui.getByRole("button",{name:"Add task to day"}).isDisabled()});
  await title.fill("second");observe("SharedTaskComposer","EnterSecond",{draft:draft(await title.inputValue())});
  release.resolve();
  await editor(ui).getByText(/first/).waitFor();
  await ui.waitForFunction(()=>!document.querySelector('.shared-day form button').disabled);
  assert.equal(await title.inputValue(),"second");
  observe("SharedTaskComposer","Acknowledge",{draft:draft(await title.inputValue()),saved:true});
  console.log("SharedTaskComposer: first task was created and the second draft survived");

  const [task]=(await (await a.request.get(base+"/api/tasks")).json()).tasks;
  observe("RefLabels","Attach",{attached:true});observe("RefLabels","Fetch",{label:0,fetched:true});
  const updated=await a.request.patch(base+"/api/tasks/"+task.id,{data:{revision:task.revision,title:"renamed"}});
  assert(updated.ok());const latest=await (await a.request.get(base+"/api/shared-days/"+owner+"/"+day+"/references")).json();
  assert.equal(latest[task.id],"renamed");
  observe("RefLabels","RenameTask",{title:1});
  await Promise.race([renameHint.promise,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error("Missing rename invalidation frame")),10000);timer.unref();})]);
  observe("RefLabels","DeliverHint",{hint:false});
  await editor(ui).getByText(/renamed/).waitFor();
  observe("RefLabels","Fetch",{title:1,label:1,fetched:true});
  console.log("RefLabels: committed rename delivered a socket invalidation and refreshed the visible row");

  const failing=await browser.newContext(), failpage=await failing.newPage();let calls=0;
  await failpage.route("**/shared-days/*/*/references",r=>{calls++;return calls===1?r.abort():r.continue()});
  await failpage.goto(url);await failpage.getByRole("status").filter({hasText:/^Saved$/}).waitFor();
  await editor(failpage).getByText(/renamed/).waitFor();
  assert(calls>=2);console.log("ReferenceFetch: transient label failure retried and resolved");

  const disabled=await browser.newContext(), blocked=await disabled.newPage();let sockets=0;
  blocked.on("websocket",()=>sockets++);
  await blocked.addInitScript(()=>{const open=IDBFactory.prototype.open;IDBFactory.prototype.open=function(name,...args){if(name.startsWith("2do-room/"))throw new DOMException("Synthetic storage failure","UnknownError");return open.call(this,name,...args);};});
  await blocked.goto(url);
  await blocked.getByText(/Offline backup is unavailable/).waitFor();
  await blocked.getByRole("status").filter({hasText:/^Saved$/}).waitFor();
  assert.equal(sockets,1);
  console.log("PersistenceBoot: denied storage surfaced a warning and the online editor synced");

  await editor(failpage).locator("p").first().click();await failpage.keyboard.press("Home");
  await failpage.keyboard.down("Shift");await failpage.keyboard.press("ArrowRight");await failpage.keyboard.up("Shift");
  await failpage.getByRole("button",{name:"Bold",exact:true}).click();
  await editor(ui).locator("strong").first().waitFor();
  await failpage.getByRole("status").filter({hasText:/^Saved$/}).waitFor();
  const saved=await (await a.request.get(base+"/api/days/"+day)).json();
  assert(saved.doc.content.some(p=>p.content?.some(t=>t.marks?.some(m=>m.type==="strong"))));
  console.log("RichTextRoundTrip: bold formatting was broadcast and persisted");
  // Exercise the built week view. The local API owns the notebook; control only
  // summary responses to hold the same busy snapshot and then deliver completion.
  const weekContext = await browser.newContext();
  const week = await weekContext.newPage();
  const pollDay = "2027-05-12";
  const pollId = crypto.randomUUID();
  const seededWeek = await weekContext.request.put(base+"/api/days/"+pollDay,{data:{
    version:1, revision:0, doc:{type:"doc",content:[{type:"taskRef",attrs:{id:pollId}}]},
    newTasks:[{id:pollId,title:"Queue polling fixture"}],
  }});
  assert(seededWeek.ok());
  const times = [];
  const slowRead = Promise.withResolvers();
  let pending = true;
  await week.route("**/api/tasks/summaries", async route => {
    const {ids} = route.request().postDataJSON();
    if (!ids.includes(pollId)) return route.continue();
    times.push(Date.now());
    if (times.length>1 && times.at(-1)-times.at(-2)>=13000) slowRead.resolve();
    return route.fulfill({json:ids.map(id=>({
      id, classification:pending ? "pending" : "idle", types:[], inlays:[], prompts:[],
    }))});
  });
  await week.goto(base+"/app/week?date="+pollDay);
  await week.getByText("Classifying 1 task",{exact:true}).waitFor();
  await Promise.race([slowRead.promise, new Promise((_, reject) =>
    setTimeout(() => reject(Error("Unchanged task summaries did not back off")), 60000).unref())]);
  pending = false;
  await week.getByText("Ready",{exact:true}).waitFor();
  const settledReads = times.length;
  await new Promise(r=>setTimeout(r,16000));
  assert.equal(times.length,settledReads,"settled summaries should stop scheduling reads");
  console.log("ClassificationPoll: measured request gaps (ms)", times.slice(1).map((t,i)=>t-times[i]));
  await weekContext.close();
  await checkCursor;
  if(root)for(const [model,observations] of traces)writeFileSync(root+"/"+model+".jsonl",observations.map(o=>JSON.stringify(o)).join("\n")+"\n");
} finally { await browser.close(); }
