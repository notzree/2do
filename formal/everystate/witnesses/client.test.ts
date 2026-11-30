import { afterEach, expect, it, vi } from "vite-plus/test";
import { emptyPage } from "@2do/api/notebook";
import { DayBuffer } from "../../../apps/web/client/day-buffer.ts";
import { api, queryClient } from "../../../apps/web/client/query.ts";
import { SharedDayConnection } from "../../../apps/web/client/shared-day-connection.ts";

afterEach(()=>{vi.restoreAllMocks(); vi.unstubAllGlobals();queryClient.clear();});
it("NotebookReadOrdering: a newer GET survives a delayed PUT acknowledgement",async()=>{
  const pending=Promise.withResolvers<any>();
  vi.spyOn(api,"PUT").mockReturnValue(pending.promise);
  const b=new DayBuffer("2027-02-01");
  const page=(rev:number,body:string)=>({version:1 as const,revision:rev,doc:{type:"doc" as const,content:[{type:"paragraph" as const,content:[{type:"text" as const,text:body}]}]}});
  b.receive(emptyPage());
  b.change(page(0,"one").doc);
  const saving=b.flush();
  // The other client sees the first committed server revision and edits it before our response arrives.
  b.receive(page(2,"two"));
  pending.resolve({data:page(1,"one"),response:new Response()});await saving;
  expect(b.getState().page).toEqual(page(2,"two"));
  expect(b.getState().status).toBe("Saved");
});
it("SocketBootstrap: one socket is owned and closed even if an online event races storage hydration",async()=>{
  const win=new EventTarget();vi.stubGlobal("window",win);vi.stubGlobal("location",{origin:"https://fixture.test"});
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({owner:true})));
  const sockets:Wire[]=[];
  class Wire { static OPEN=1;static CONNECTING=0;readyState=0;close(){this.readyState=3;} constructor(){sockets.push(this);} }
  vi.stubGlobal("WebSocket",Wire);
  vi.stubGlobal("indexedDB",{open:()=>({})});
  const c=new SharedDayConnection("/api/shared-days/me/2027-01-01","viewer",()=>{},()=>{},()=>{},()=>{});
  win.dispatchEvent(new Event("online"));await vi.waitFor(()=>expect(sockets).toHaveLength(1));
  await Promise.resolve();
  expect(sockets).toHaveLength(1);
  c.destroy();
  expect(sockets.map(s=>s.readyState)).toEqual([3]);
});

it("AdmissionJournal: a reload after an accepted but lost reply reuses the original admission key on retry",async()=>{
  const accepted:string[]=[];
  const storage=new Map<string,string>();
  vi.stubGlobal("sessionStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
  vi.doMock("../../../apps/web/client/query.ts",async(imp)=>({...await imp<object>(),getVerifiedScope:()=>"fixture-planner"}));
  // The transport records a durable admission then loses its HTTP reply.
  vi.doMock("@flue/sdk",async(importOriginal)=>{
    const original=await importOriginal<object>();
    return {...original,createFlueClient:()=>({send:async(input:{idempotencyKey:string})=>{
      accepted.push(input.idempotencyKey);throw new TypeError("Synthetic lost response");
    }})};
  });
  const url=new URL("http://localhost/app/agents");
  vi.stubGlobal("location",url);vi.stubGlobal("window",new EventTarget());
  vi.stubGlobal("navigator",{});
  try {
    for(let n=0;n<2;n++){
      vi.resetModules(); // reload the tab, preserving the fake provider's durable admissions
      const {sendChat}=await import("../../../apps/web/client/chats.ts");
      await sendChat("me","Same synthetic intent");
    }
    expect(accepted).toHaveLength(2);
    expect(new Set(accepted).size).toBe(1);
  } finally {vi.doUnmock("@flue/sdk");vi.doUnmock("../../../apps/web/client/query.ts");}
});

it("PreferenceMerge: two live tabs changing independent settings retain both edits", async()=>{
  const values=new Map<string,string>();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>values.get(k)??null,setItem:(k:string,v:string)=>values.set(k,v),removeItem:(k:string)=>values.delete(k)});
  vi.resetModules();
  const a=(await import("../../../apps/web/client/preference-store.ts")).usePreferences;
  vi.resetModules();
  const b=(await import("../../../apps/web/client/preference-store.ts")).usePreferences;
  const old=a.getState().mode, changed=old==="dark"?"light":"dark";
  a.setState({mode:changed});
  b.setState({keysEnabled:!b.getState().keysEnabled}); // before other tab's storage event is handled
  await a.persist.rehydrate(); await b.persist.rehydrate();
  expect(a.getState().mode).toBe(changed);
  expect(b.getState().mode).toBe(changed);
  expect(a.getState().keysEnabled).toBe(false);
});
