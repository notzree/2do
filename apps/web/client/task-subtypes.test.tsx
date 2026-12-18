import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vite-plus/test";
import { task as taskSchema } from "@2do/api/plan";
import { pluginInstallations, taskDetails, type TaskSubtypeEditor } from "@2do/api/task-plugins";
import { InlineTaskProperties } from "./inline-task-properties.tsx";
import { PromptFields, TaskSubtypes } from "./task-subtypes.tsx";

const task = taskSchema.parse({
  id: crypto.randomUUID(),
  revision: 1,
  parentId: null,
  title: "Prepare session",
  status: "planned", completed: false,
  kind: "task",
  schedule: null,
  durationMinutes: null,
});

function renderPrompt(pluginId: string, editor: TaskSubtypeEditor, field: string) {
  const typeId = pluginId + ".session";
  const client = new QueryClient();
  const prompt = { id: "prepare", label: "Prepare", trigger: "task.open" as const, field };
  client.setQueryData(
    ["planner", "plugins"],
    pluginInstallations.parse([
      {
        id: pluginId,
        label: pluginId,
        enabled: true,
        subtypes: [{ id: typeId, label: "Session", schemaVersion: 1, editor, prompts: [prompt] }],
      },
    ]),
  );
  client.setQueryData(["planner", "details", task.id], {
    task,
    classification: "idle",
    subtypes: [
      { typeId, data: {}, schemaVersion: 1, source: "manual", revision: crypto.randomUUID() },
    ],
  });
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <PromptFields task={task} prompt={{ ...prompt, typeId, id: typeId + "." + prompt.id }} />
    </QueryClientProvider>,
  );
}

it("renders a Study list prompt inline without unrelated numeric fields", () => {
  const markup = renderPrompt(
    "study",
    [
      {
        fields: [
          { key: "topics", kind: "text-list", label: "Target topics", maxItems: 8, maxLength: 100 },
          { key: "minutes", kind: "number", label: "Duration", min: 0 },
        ],
      },
    ],
    "topics",
  );
  expect(markup).toContain("Target topics");
  expect(markup).toContain("<textarea");
  expect(markup).not.toContain("Duration");
});

it("keeps co-required fields together when a single nested field supplies the hint", () => {
  const markup = renderPrompt(
    "health",
    [
      {
        key: "duration",
        requiredTogether: true,
        fields: [
          { key: "active", kind: "number", label: "Active minutes", min: 0 },
          { key: "total", kind: "number", label: "Total minutes", min: 0 },
        ],
      },
    ],
    "duration.active",
  );
  expect(markup).toContain("Active minutes");
  expect(markup).toContain("Total minutes");
});

function renderTypes(enabled: boolean, details: object, compact = false) {
  const client = new QueryClient();
  client.setQueryData(
    ["planner", "plugins"],
    [
      {
        id: "study",
        label: "Study",
        enabled,
        subtypes: [{ id: "study.session", label: "Session", schemaVersion: 1 }],
      },
    ],
  );
  client.setQueryData(["planner", "details", task.id], taskDetails.parse({
    task,
    subtypes: [],
    classification: "idle",
    ...details,
  }));
  return renderToStaticMarkup(
    <QueryClientProvider client={client}>
      {compact ? <InlineTaskProperties task={task} active inspect={() => {}} /> : <TaskSubtypes task={task} active openPlugins={() => {}} />}
    </QueryClientProvider>,
  );
}

it("offers the same add action before first use and after removal", () => {
  const removed = { typeId: "study.session", revision: crypto.randomUUID(), source: "manual", data: null, schemaVersion: 1 };
  for (const subtypes of [[], [removed]]) {
    const markup = renderTypes(true, { subtypes });
    expect(markup).toContain(">Add Session</button>");
    expect(markup).not.toContain("Restore");
  }
});

it.each([false, true])("shows an attached subtype's workflow actions (compact=%s)", (compact) => {
  const typeId = "study.session";
  const revision = crypto.randomUUID();
  const markup = renderTypes(true, {
    subtypes: [{ typeId, revision, source: "manual", data: {}, schemaVersion: 1 }],
    workflows: [{
      typeId,
      installationEpoch: crypto.randomUUID(),
      taskRevision: task.revision,
      subtypeRevision: revision,
      workflowRevision: null,
      pending: false,
      status: "Ready to log",
      actions: [{ id: "log", label: "Log study time", fields: [], defaults: {} }],
    }],
  }, compact);
  expect(markup).toContain("Ready to log");
  expect(markup).toContain("Log study time");
});

it("shows a recorded no-match result separately from a task awaiting its first classification", () => {
  const initial = renderTypes(true, {});
  expect(initial).toContain("Classify task");
  expect(initial).not.toContain("No matching types");
  const checked = renderTypes(true, {
    lastClassification: {
      checkedAt: "2026-11-24T11:00:00Z",
      evaluated: ["study.session"],
      matched: [],
    },
  });
  expect(checked).toContain("No matching types");
  expect(checked).toContain("Recheck types");
  expect(checked).toContain("2026-11-24T11:00:00Z");
});

it("offers the relevant action for disabled, failed and pending classification", () => {
  expect(renderTypes(false, {})).toContain("Enable plugins");
  expect(renderTypes(true, { classification: "failed" })).toContain("Retry classification");
  const pending = renderTypes(true, { classification: "pending" });
  expect(pending).toContain("Checking task types");
  expect(pending).not.toContain("Classify task");
});

it("allows classification when all enabled types have manual decisions", () => {
  const confirmed = renderTypes(true, {
    subtypes: [
      {
        typeId: "study.session",
        source: "manual",
        data: {},
        revision: crypto.randomUUID(),
        schemaVersion: 1,
      },
    ],
  });
  expect(confirmed).toContain("User-confirmed");
  expect(confirmed).toContain("Classify task");
  expect(confirmed).not.toContain("Detected automatically");
});

it.each(["manual", "automatic"] as const)(
  "offers all %s subtype fields and other enabled types in the compact panel",
  (source) => {
    const client = new QueryClient();
    client.setQueryData(
      ["planner", "plugins"],
      [
        {
          id: "study",
          label: "Study",
          enabled: true,
          subtypes: [
            {
              id: "study.session",
              label: "Session",
              schemaVersion: 1,
              editor: [
                {
                  fields: [
                    {
                      key: "topics",
                      kind: "text-list",
                      label: "Target topics",
                      maxItems: 8,
                      maxLength: 100,
                    },
                  ],
                },
              ],
            },
            { id: "study.exam", label: "Exam", schemaVersion: 1 },
          ],
        },
        {
          id: "disabled",
          label: "Disabled",
          enabled: false,
          subtypes: [{ id: "disabled.type", label: "Hidden type", schemaVersion: 1 }],
        },
      ],
    );
    client.setQueryData(["planner", "details", task.id], {
      task,
      classification: "idle",
      subtypes: [
        {
          typeId: "study.session",
          source,
          data: { topics: ["Math"] },
          revision: crypto.randomUUID(),
          schemaVersion: 1,
        },
      ],
    });
    const markup = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <InlineTaskProperties task={task} active inspect={() => {}} />
      </QueryClientProvider>,
    );
    expect(markup).toContain('aria-label="Session fields"');
    expect(markup).not.toContain("Edit Session details");
    expect(markup).toContain("Target topics");
    expect(markup).toContain("Math");
    expect(markup).toContain('aria-label="Add type"');
    expect(markup).toContain('aria-label="Remove Session"');
    expect(markup).not.toContain("Hidden type");
    expect(markup).toContain(source === "manual" ? "User-confirmed" : "Detected automatically");
  },
);

it("shows Fitbit actuals in the notebook and inspector for an imported activity", () => {
  const client = new QueryClient();
  const typeId = "fitness.activity";
  client.setQueryData(["planner", "plugins"], [{
    id: "fitness", label: "Fitness", enabled: true, subtypes: [{
      id: typeId, label: "Activity", schemaVersion: 1,
      editor: [{ fields: [{ key: "distanceKm", kind: "number", label: "Planned distance (km)", min: 0 }] }],
    }],
  }]);
  client.setQueryData(["planner", "details", task.id], {
    task, classification: "idle",
    wearable: { origin: "created", activity: "treadmill walk", minutes: 28.5, km: 2.45 },
    subtypes: [{ typeId, schemaVersion: 1, revision: crypto.randomUUID(), source: "manual", data: { activity: "Treadmill walk" } }],
    workflows: [{ typeId, status: "Recorded", actions: [], properties: [
      { label: "Active time", value: "28.5 min" }, { label: "Distance", value: "2.45 km" },
    ] }],
  });
  for (const layout of ["inline", "inspector"]) {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        {layout === "inline" ? <InlineTaskProperties task={task} active inspect={() => {}} /> :
          <TaskSubtypes task={task} active openPlugins={() => {}} />}
      </QueryClientProvider>,
    );
    expect(html).toContain("Recorded");
    expect(html).toContain("28.5 min");
    expect(html).toContain("2.45 km");
    expect(html).not.toContain("Planned distance");
    expect(html).not.toContain("Log activity");
  }
});
