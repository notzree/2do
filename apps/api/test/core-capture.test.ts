import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { expect, it } from "vite-plus/test";
import { taskDetails } from "../src/interfaces/task-plugins.ts";
import { task as taskSchema, createTask } from "../src/interfaces/plan.ts";
import { plannerGoal } from "../src/interfaces/goals.ts";

async function fixture(winner: string, title: string) {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  async function call(path: string, method = "GET", body?: object) {
    const response = await stub.fetch("https://planner.test/api/" + path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const value = response.status === 204 ? null : await response.json();
    expect(response.ok, JSON.stringify(value)).toBe(true);
    return value;
  }
  await runInDurableObject(stub, (_, ctx) => {
    ctx.storage.kv.put("test:trace-classifier", true);
    ctx.storage.kv.put("test:winning-subtype", winner);
    ctx.storage.kv.put("test:title-extractor", "pass");
    ctx.storage.kv.put("test:task-time", { [title]: { due_date: "2026-12-04" } });
  });
  await evictDurableObject(stub);
  await call("task-plugins/productivity", "PUT", { enabled: true });
  const details = async (id: string) => taskDetails.parse(await call("tasks/" + id + "/details"));
  const goals = async () => plannerGoal.array().parse(await call("planner-goals"));
  const release = () =>
    runInDurableObject(stub, (_, ctx) => ctx.storage.kv.put("test:provider", "pass"));
  const hold = () =>
    runInDurableObject(stub, (_, ctx) => ctx.storage.kv.put("test:provider", "hold"));
  return { stub, call, details, goals, hold, release };
}

it("persists raw event capture before scoring, then uses the inferred deadline in core extraction", async () => {
  const raw = "Proposal submissions close Friday";
  const f = await fixture("productivity.deadline", raw);
  await f.call("task-plugins/nutrition", "PUT", { enabled: true });
  const id = crypto.randomUUID();
  const day = "2026-12-02";
  await f.hold();
  try {
    const capture = {
      version: 1,
      revision: 0,
      newTasks: [{ id, kind: "event", title: "Proposal", rawInput: raw }],
      doc: { type: "doc", content: [{ type: "taskRef", attrs: { id } }] },
    };
    await f.call("days/" + day, "PUT", capture);
    await f.call("days/" + day, "PUT", capture);
    expect(await f.call("tasks/" + id + "/capture")).toMatchObject({ rawInput: raw });
    expect(await f.details(id)).toMatchObject({ classification: "pending", subtypes: [] });
    expect(
      await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.get("test:timing-input")),
    ).toBeUndefined();
  } finally {
    await f.release();
  }
  await expect
    .poll(() => f.details(id), { timeout: 10000 })
    .toMatchObject({
      task: { kind: "event", due: { type: "day", date: "2026-12-04" }, schedule: null },
      subtypes: [{ typeId: "productivity.deadline", source: "automatic" }],
      lastClassification: { evaluated: ["productivity.deadline", "productivity.meeting"] },
    });
  expect(
    await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.get("test:classification-input")),
  ).toMatchObject([
    { kind: "event", rawInput: raw, candidates: [{ typeId: "productivity.deadline" }, { typeId: "productivity.meeting" }] },
  ]);
});

it("captures /meeting as an event with an agenda and a core join link", async () => {
  const joinUrl = "https://meet.example.com/design";
  const raw = "Design review to discuss milestones and staffing at " + joinUrl;
  const f = await fixture("productivity.meeting", raw);
  await runInDurableObject(f.stub, (_, ctx) =>
    ctx.storage.kv.put("test:task-time", {
      [raw]: { meeting_link: joinUrl, subtype_0: ["milestones", "staffing"] },
    }),
  );
  const id = crypto.randomUUID();
  await f.call("days/2026-12-02", "PUT", {
    version: 1, revision: 0,
    newTasks: [{ id, title: "Design review", rawInput: raw, typeId: "productivity.meeting" }],
    doc: { type: "doc", content: [{ type: "taskRef", attrs: { id } }] },
  });
  await expect.poll(() => f.details(id), { timeout: 10000 }).toMatchObject({
    task: { kind: "event", meeting: { joinUrl } },
    subtypes: [{ typeId: "productivity.meeting", source: "manual", data: { agenda: ["milestones", "staffing"] } }],
  });
});

it("classifies goals using goal definitions and extracts their core and subtype fields together", async () => {
  const title = "Finish four focused work sessions per week by December 31";
  const f = await fixture("productivity.weekly-work", title);
  const id = crypto.randomUUID();
  await runInDurableObject(f.stub, (_, ctx) =>
    ctx.storage.kv.put("test:goal-values", {
      subtype_count: 4,
      targetDate: "2026-12-31",
      nextCheckIn: "2026-12-03",
    }),
  );
  // IDs belong to each primitive. Queue ownership and deletion must be independent.
  await f.hold();
  try {
    await f.call("tasks", "POST", { id, title });
    await f.call("planner-goals", "POST", {
      id,
      title: "Weekly focus",
      rawInput: title,
      nextCheckIn: null,
    });
    expect(
      await runInDurableObject(
        f.stub,
        (_, ctx) =>
          ctx.storage.sql
            .exec(
              "SELECT count(*) AS n FROM task_classification WHERE taskId=? OR goalId=?",
              id,
              id,
            )
            .one().n,
      ),
    ).toBe(2);
    await f.call("tasks/" + id, "DELETE");
  } finally {
    await f.release();
  }
  await runInDurableObject(f.stub, async (planner, ctx) => {
    ctx.storage.sql.exec("UPDATE task_classification SET due=0 WHERE goalId=? AND attempts=0", id);
    await planner.alarm!();
  });
  await expect
    .poll(f.goals, { timeout: 3000 })
    .toMatchObject([
      {
        id,
        targetDate: "2026-12-31",
        nextCheckIn: null,
        subtype: { typeId: "productivity.weekly-work", data: { count: 4 } },
        subtypeSource: "automatic",
      },
    ]);
  expect(
    await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.get("test:classification-input")),
  ).toMatchObject([
    { kind: "goal", rawInput: title, candidates: [{ typeId: "productivity.weekly-work" }] },
  ]);
  expect(
    await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.get("test:extraction-input")),
  ).toMatchObject({ fields: [{ path: "targetDate" }, { path: "subtype_count" }] });
});

it("leaves a qualitative goal usable when the matched rule lacks a required field", async () => {
  const f = await fixture("productivity.weekly-work", "Focus more often");
  await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.put("test:goal-values", {}));
  const id = crypto.randomUUID();
  await f.call("planner-goals", "POST", { id, title: "Focus more often" });
  await expect
    .poll(
      () =>
        runInDurableObject(
          f.stub,
          (_, ctx) =>
            ctx.storage.sql.exec("SELECT 1 FROM task_classification WHERE goalId=?", id).toArray()
              .length,
        ),
      { timeout: 10000 },
    )
    .toBe(0);
  expect(await f.goals()).toMatchObject([
    { title: "Focus more often", subtype: null, achieved: false },
  ]);
});

it("keeps a duration cleared during inference and still extracts the schedule and subtype", async () => {
  const title = "Work on the report Friday at 1 pm for 45 minutes";
  const f = await fixture("productivity.work-session", title);
  await runInDurableObject(f.stub, (_, ctx) =>
    ctx.storage.kv.put("test:task-time", {
      [title]: {
        scheduled_date: "2026-12-04",
        scheduled_date_phrase: "Friday",
        start_time: "13:00:00",
        duration_seconds: 2700,
      },
    }),
  );
  const id = crypto.randomUUID();
  await f.hold();
  try {
    const task = await f.call("tasks", "POST", {
      id,
      title,
      titleContext: { timeZone: "UTC", referenceDate: "2026-12-02" },
    });
    await f.call("tasks/" + id, "PATCH", {
      revision: taskSchema.parse(task).revision,
      durationMinutes: null,
      completed: true,
    });
  } finally {
    await f.release();
  }
  await runInDurableObject(f.stub, async (planner, ctx) => {
    ctx.storage.sql.exec("UPDATE task_classification SET due=0 WHERE taskId=? AND attempts=0", id);
    await planner.alarm!();
  });
  await expect
    .poll(() => f.details(id), { timeout: 2500 })
    .toMatchObject({
      classification: "idle",
      task: {
        completed: true,
        durationMinutes: null,
        schedule: { type: "fixed", start: "2026-12-04T13:00:00.000Z" },
      },
      subtypes: [{ typeId: "productivity.work-session" }],
    });
});

it("restores a failed goal job with its original text after eviction", async () => {
  const id = crypto.randomUUID(),
    raw = "Complete 3 work sessions every week";
  const f = await fixture("productivity.weekly-work", raw);
  // Stage a final attempt deterministically, then run the same alarm the runtime uses.
  await runInDurableObject(f.stub, (_, ctx) => {
    ctx.storage.kv.put("test:provider", "fail");
    ctx.storage.kv.put("test:goal-values", { subtype_count: 3 });
  });
  await f.call("planner-goals", "POST", { id, title: "Weekly focus", rawInput: raw });
  await runInDurableObject(f.stub, async (planner, ctx) => {
    ctx.storage.sql.exec("UPDATE task_classification SET attempts=2,due=0 WHERE goalId=?", id);
    await planner.alarm!();
  });
  const [goal] = await f.goals();
  expect(goal.classification).toBe("failed");
  await f.release();
  await evictDurableObject(f.stub);
  await f.call("planner-goals/" + id, "PATCH", {
    revision: goal.revision,
    change: { action: "retry-classification" },
  });
  await expect
    .poll(f.goals, { timeout: 10000 })
    .toMatchObject([{ subtype: { typeId: "productivity.weekly-work", data: { count: 3 } } }]);
  expect(
    await runInDurableObject(f.stub, (_, ctx) => ctx.storage.kv.get("test:classification-input")),
  ).toMatchObject([{ rawInput: raw }]);
});

it("skips cyclic prerequisite links during async capture and synchronous placement", async () => {
  const { Planner } = await import("../src/core/planner.ts");
  const { SqlitePlannerDatabase } = await import("../src/db/planner.ts");
  const { drizzle } = await import("drizzle-orm/durable-sqlite");
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  await runInDurableObject(stub, (_, ctx) => {
    const planner = new Planner(new SqlitePlannerDatabase(drizzle(ctx.storage)));
    const a = planner.create(createTask.parse({ title: "Buy paint" }));

    // Synchronous placement puts syncTask BEFORE a, while extracted prerequisite wants a BEFORE syncTask.
    const syncTask = planner.create(
      createTask.parse({ title: "Prep walls", placement: { anchor: a.id, side: "before" } }),
      undefined,
      { prerequisiteTitles: ["Buy paint"] },
    );
    expect(planner.plan().edges).toEqual([{ from: syncTask.id, to: a.id }]);

    // Async capture: b -> a is added before applyCapture tries to link a -> b.
    const bInput = createTask.parse({ title: "Paint room after Buy paint" });
    const b = planner.create(bInput);
    planner.setDependency({ from: b.id, to: a.id }, true);
    planner.applyCapture(
      b,
      {
        action: "create",
        input: bInput,
        revision: b.revision,
        timeZone: "UTC",
        referenceDate: "2026-12-02",
      },
      { prerequisiteTitles: ["Buy paint"] },
      b.title,
    );
    expect(planner.plan().edges).toEqual(
      expect.arrayContaining([
        { from: syncTask.id, to: a.id },
        { from: b.id, to: a.id },
      ]),
    );
    expect(planner.plan().edges.some((e) => e.from === a.id && e.to === b.id)).toBe(false);

    // L8: applyCapture drops incompatible captured recurrence when user moved the task to backlog.
    const repeatInput = createTask.parse({ title: "Stretch every Monday" });
    const created = planner.create(repeatInput);
    const movedToBacklog = planner.update(created.id, {
      revision: created.revision,
      schedule: null,
    });
    const applied = planner.applyCapture(
      movedToBacklog,
      {
        action: "create",
        input: repeatInput,
        revision: movedToBacklog.revision,
        protectedFields: ["schedule", "currentDay"],
        timeZone: "UTC",
        referenceDate: "2026-12-02",
      },
      {
        schedule: { type: "day", date: "2026-12-07" },
        recurrence: { frequency: "weekly", interval: 1, weekdays: [1], timeZone: "UTC" },
      },
      repeatInput.title,
    );
    expect(applied.schedule).toBeNull();
    expect(applied.recurrence).toBeUndefined();
  });
});

it("routes ordinary captures without plugins, indexes inferred tags and honors a manual clear during inference", async () => {
  const stub = env.USER_PLANNER.getByName(crypto.randomUUID());
  async function call(path:string, method = "GET", body?:object) {
    const response = await stub.fetch("https://planner.test/api/"+path, {
      method, headers: { "Content-Type": "application/json" },body:JSON.stringify(body),
    });
    expect(response.ok).toBe(true);
    return response.json();
  }
  await call("tasks","POST",{title:"Attend lecture",tags:["School"]});
  await runInDurableObject(stub,(_,ctx)=>{
    ctx.storage.kv.put("test:routed",true);
    ctx.storage.kv.put("test:winning-subtype","tag:0");
    ctx.storage.kv.put("test:provider","hold");
  });
  await evictDurableObject(stub);
  let active, cleared;
  try {
    active=taskSchema.parse(await call("tasks","POST",{title:"Study calculus"}));
    cleared=taskSchema.parse(await call("tasks","POST",{title:"Practice French"}));
    await call("tasks/"+cleared.id,"PATCH",{revision:cleared.revision,tags:[]});
  } finally {
    await runInDurableObject(stub,(_,ctx)=>ctx.storage.kv.put("test:provider","pass"));
  }
  await runInDurableObject(stub,async (planner,ctx)=>{
    ctx.storage.sql.exec("UPDATE task_classification SET due=0 WHERE attempts=0");
    await planner.alarm!();
  });
  await expect.poll(()=>call("tasks/"+active.id),{timeout:4000}).toMatchObject({tags:["School"],inferredTags:true});
  await expect.poll(()=>call("tasks/"+cleared.id+"/details"),{timeout:4000}).toMatchObject({classification:"idle",task:{tags:[]}});
  const found = await call("tasks/search","POST",{tag:"school"}) as {tasks:{id:string}[]};
  expect(found.tasks).toHaveLength(2);
  expect(found.tasks.map(t=>t.id)).not.toContain(cleared.id);
  const current=taskSchema.parse(await call("tasks/"+active.id));
  const edited=await call("tasks/"+active.id,"PATCH",{revision:current.revision,tags:["College"]});
  expect(edited).not.toHaveProperty("inferredTags");
  expect(edited).toMatchObject({tags:["College"]});
});
