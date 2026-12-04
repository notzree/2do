// Staged next to the production bundle only for the local Copilot evaluations.
import { UserPlanner as ProductionPlanner, GoogleConnection as ProductionConnection } from "./index.js";
export { default } from "./index.js";
export * from "./index.js";

const testMailGeneration="8f9cc11b-63d9-4a53-ac0b-9a4dc1f38fe1";
export class GoogleConnection extends ProductionConnection {
  async readArrival(planner, ref, part) {
    const messages = {
      interview: ["Technical interview invitation", "Your interview is on December 9, 2026."],
      newsletter: ["Our monthly newsletter", "Read this month's newsletter."],
      receipt: ["Your receipt", "We received your payment."],
    };
    if (!Object.hasOwn(messages,ref.messageId)) return super.readArrival(planner,ref,part);
    const [subject,snippet] = messages[ref.messageId];
    const value = part === "eligible" ? true : part === "body" ? snippet : {subject,snippet,receivedAt:Date.now()};
    return {value,id:ref.messageId,thread:ref.messageId,source:"https://mail.google.com/mail/#all/handling-fixture-"+ref.messageId};
  }
  async historyRequest(request,turn,calendar,page,generation) {
    if(generation!==testMailGeneration || page!==0 || !request.includes("Maya")) throw new Error("Unexpected fixture search");
    return {messages:[{id:"synthetic-maya",subject:"Maya's slides",plaintextBody:"The deck is called Poppy Orchard.",viewUrl:"https://mail.google.com/mail/#all/synthetic-maya"}],more:false,nextPage:null};
  }
}

export class UserPlanner extends ProductionPlanner {
	async finishReminderBrief(id, order) {
		const ok=await super.finishReminderBrief(id,order);
		this.ctx.storage.kv.put("eval:brief-result",{ok,order});
		return ok;
	}

	async fetch(request) {
		const url=new URL(request.url);
    if (url.pathname === "/api/tasks" && url.searchParams.has("handlingArrival")) {
      const key = url.searchParams.get("handlingArrival");
      await this.rememberConnectorOwner("dev:local");
      await this.setMailConsent(1);
      await this.acceptRoutineEvent({kind:"email.received",source:"gmail",key,epoch:1,reference:JSON.stringify({messageId:key,since:1})});
      return Response.json({accepted:true});
    }
    if(url.pathname==="/api/tasks" && url.searchParams.has("syntheticGmailConnection")) {
      this.setGmailAgentGrant(testMailGeneration);
      return Response.json({connected:true});
    }
    if(url.pathname==="/api/tasks" && url.searchParams.has("syntheticArrival")) {
      const owner="dev:local", since=100;
      await this.rememberConnectorOwner(owner);
      await this.setMailConsent(since);
      const message={id:"fixture-gate",thread:"fixture-flight",source:"https://mail.google.com/mail/#all/synthetic",since,receivedAt:Date.now(),
        decision:{mode:"now",summary:"Flight ZX42 now boards at gate D9",evidence:"Please board at D9.",needsBody:false,actions:[]}};
      await this.receiveMail(message); await this.receiveMail(message);
      return Response.json({accepted:true});
    }
		if(request.method==="GET" && url.pathname==="/api/reminders" && url.searchParams.has("evalBriefResult"))
			return Response.json({result:this.ctx.storage.kv.get("eval:brief-result")??null});
		if(request.method==="PUT" && url.pathname.startsWith("/api/reminders/") &&
			["Synthetic scheduled briefing","Synthetic policy routine"].includes((await request.clone().json()).title)) {
			const response=await super.fetch(request);
			if(response.ok) {
				// Trigger the just-created daily rule immediately so this test can run at any hour.
				const now=Date.now();
				this.ctx.storage.sql.exec("UPDATE reminder_slot SET due=?,anchor=? WHERE ruleId=?",now,now,url.pathname.split("/").at(-1));
				await this.ctx.storage.setAlarm(now);
			}
			return response;
		}
		if (request.method === "POST" && new URL(request.url).pathname === "/mcp") {
			const call = await request.clone().json();
			if (call.method === "tools/call" && call.params.name === "updateTask") {
				await this.#moveFixtureBeforeEdit(call.params.arguments.id);
			}
		}
		return super.fetch(request);
	}

	async #moveFixtureBeforeEdit(id) {
		const url = "https://planner.internal/api/tasks/" + encodeURIComponent(id);
		const found = await super.fetch(new Request(url));
		if (!found.ok) return;
		const task = await found.json();
		if (task.title !== "Draft repair estimate" || task.schedule) return;
		// A second editor moves the fixture after Copilot reads it and before its first PATCH.
		const moved = await super.fetch(
			new Request(url, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					revision: task.revision,
					schedule: { type: "day", date: "2026-12-03" },
				}),
			}),
		);
		if (!moved.ok) throw new Error("Could not stage the concurrent planner edit");
	}
}
