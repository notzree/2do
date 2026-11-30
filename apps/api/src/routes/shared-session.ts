import { invitation, sharedTaskCommand } from "./shared-session-operations.ts";
import { z } from "zod";
import { PlannerError } from "../core/planner-error.ts";
import type { Notebook } from "../core/notebook.ts";
import type { SharedDays } from "../core/shared-days.ts";

export async function serveSharedPage(
  request: Request,
  viewer: string,
  ownerId: string,
  day: string,
  action: string,
  room: SharedDays,
  notebook: () => Notebook,
  image: (id: string) => Response | Promise<Response>,
) {
  const owner = viewer === ownerId;
  try {
    if (action === "join" && request.method === "POST") {
      const { token } = invitation.parse(await request.json());
      room.join(day, viewer, token);
      return Response.json({ joined: true });
    }
    room.authorize(day, viewer);
    if (action === "open" && request.method === "POST" && owner) {
      room.open(day);
      return Response.json({ owner: ownerId, day });
    }
    if (action === "invite" && owner && request.method === "POST")
      return Response.json({ token: room.invite(day) });
    if (action === "invite" && owner && request.method === "DELETE") {
      room.revoke(day);
      return new Response(null, { status: 204 });
    }
    if (action === "references" && request.method === "GET") {
      return Response.json(room.referenceTitles(day));
    }
    if (action === "image" && request.method === "GET") {
      const id = new URL(request.url).searchParams.get("id");
      if (!id || !room.content(day).content.some((n) => n.type === "image" && n.attrs.id === id))
        return new Response(null, { status: 404 });
      return image(id);
    }
    if (action === "session" && request.method === "GET") {
      room.requireRoom(day);
      return Response.json({ viewer, owner });
    }
    if (
      action === "socket" &&
      request.method === "GET" &&
      request.headers.get("Upgrade")?.toLowerCase() === "websocket"
    )
      return room.connect(day, viewer, Number(request.headers.get("X-2do-Room-Expires")));
    if (action === "task" && request.method === "POST") {
      const { id, title } = sharedTaskCommand.parse(await request.json());
      await room.addTask(notebook(), day, viewer, id, title);
      return Response.json({ id });
    }
    return new Response(null, { status: 404 });
  } catch (error) {
    if (error instanceof PlannerError)
      return Response.json({ error: error.message }, { status: error.status });
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      return Response.json({ error: "Invalid page command" }, { status: 400 });
    throw error;
  }
}
