import type { Task } from "../interfaces/plan.ts";
import type { PlannerGoal } from "../interfaces/goals.ts";

// Tabs opened before status and tags shipped parse strict task/goal shapes.
// Only those same-origin web requests need the previous wire representation.
// Keep the model, public API, native calls and new web client on the full shape.
export function legacyNotebook(request: Request) {
  if (request.headers.has("x-twodo-notebook")) return false;
  const source = request.headers.get("referer");
  if (!source || !URL.canParse(source)) return false;
  const ref = new URL(source);
  return (
    ref.origin === new URL(request.url).origin &&
    (ref.pathname === "/app" || ref.pathname.startsWith("/app/"))
  );
}

function legacyTask({ status: _status, tags: _tags, inferredTags: _inferred, ...rest }: Task) {
  return rest;
}

function legacyGoal({ classificationResumeAt: _resume, ...goal }: PlannerGoal) {
  return { ...goal, links: goal.links.map(({ status: _status, ...link }) => link) };
}

export async function legacyResponse(operation: string, response: Response) {
  if (!response.ok || response.status === 204) return response;
  let data: unknown;
  switch (operation) {
    case "listTasks":
    case "searchTasks": {
      const plan = await response.json<{ tasks: Task[] }>();
      data = { ...plan, tasks: plan.tasks.map(legacyTask) };
      break;
    }
    case "createTask":
    case "getTask":
    case "updateTask":
      data = legacyTask(await response.json<Task>());
      break;
    case "readTaskSummaries":
      data = (await response.json<Array<{ classificationResumeAt?: number }>>()).map(
        ({ classificationResumeAt: _resume, ...summary }) => summary,
      );
      break;
    case "readTaskDetails": {
      const { classificationResumeAt: _resume, ...details } = await response.json<{
        task: Task;
        classificationResumeAt?: number;
      }>();
      data = { ...details, task: legacyTask(details.task) };
      break;
    }
    case "listPlannerGoals":
      data = (await response.json<PlannerGoal[]>()).map(legacyGoal);
      break;
    case "editPlannerGoal":
    case "createPlannerGoal":
      data = legacyGoal(await response.json<PlannerGoal>());
      break;
    default:
      return response;
  }
  const headers = new Headers(response.headers);
  headers.delete("Content-Length");
  headers.delete("Content-Encoding");
  return Response.json(data, { status: response.status, headers });
}
