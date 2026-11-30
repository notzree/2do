import type { CommentAnchor, CommentMarker } from "../interfaces/chats.ts";
import { PlannerError } from "./planner-error.ts";
import { groupedChanges } from "../interfaces/agent-inbox.ts";
import { commentTools } from "../interfaces/notebook-comment-tools.ts";

export class NotebookComments {
  constructor(private readonly sql: SqlStorage) {}

  anchor(chat: string): CommentAnchor | undefined {
    const row = this.sql
      .exec<{ comment: string | null }>("SELECT comment FROM side_chat WHERE id=?", chat)
      .toArray()[0];
    return row?.comment ? JSON.parse(row.comment) : undefined;
  }

  owner(item: string) {
    return this.sql
      .exec<{ chat: string }>(
        "SELECT chat FROM notebook_item_chat WHERE item=? AND chat IS NOT NULL",
        item,
      )
      .toArray()[0]?.chat;
  }

  bind(chat: string, item: string) {
    this.sql.exec(
      `INSERT INTO agent_item_link(chat,item,ownsComment) VALUES(?,?,1)
      ON CONFLICT(chat,item) DO UPDATE SET ownsComment=1`,
      chat,
      item,
    );
  }

  // A replacement and its predecessors are one discussion, including revisions made before the first reply.
  family(item: string) {
    const rows = this.sql
      .exec<{ id: string }>(
        `WITH RECURSIVE ancestors(id) AS (
      SELECT id FROM agent_inbox WHERE id=? AND kind='proposal' UNION
      SELECT i.document->>'$.replaces' FROM agent_inbox i JOIN ancestors a ON i.id=a.id WHERE i.document->>'$.replaces' IS NOT NULL
    ), family(id) AS (SELECT id FROM ancestors UNION
      SELECT i.document->>'$.replacementId' FROM agent_inbox i JOIN family f ON i.id=f.id WHERE i.document->>'$.replacementId' IS NOT NULL
    ) SELECT id FROM family`,
        item,
      )
      .toArray();
    if (!rows.length) throw new PlannerError(404, "Proposal unavailable.");
    return rows.map((row) => row.id);
  }

  targets(anchor: CommentAnchor) {
    return anchor.kind === "task"
      ? [anchor.taskId]
      : this.sql
          .exec<{ target: string }>(
            "SELECT target FROM notebook_item_target WHERE item=?",
            anchor.itemId,
          )
          .toArray()
          .map((row) => row.target);
  }

  checkOperation(
    chat: string,
    anchor: CommentAnchor,
    operation: string,
    args: Record<string, unknown>,
    replacing?: string,
  ) {
    const targets = this.targets(anchor);
    const body = (args.requestBody ?? {}) as Record<string, unknown>;
    const allowedTarget = (id: unknown) => typeof id === "string" && targets.includes(id);
    const deny = () => {
      throw new PlannerError(403, "This operation is outside the notebook comment.");
    };
    if (!commentTools.includes(operation)) return deny();
    // The search route enforces the admitted conversation scope for this turn.
    if (operation === "searchConversationContext") return;
    if (operation === "readAgentInboxItem" || operation === "requestCommentRevision") {
      if (this.owner(String(args.id)) !== chat) deny();
      return;
    }
    if (operation === "askUser") {
      if (body.taskId && !allowedTarget(body.taskId)) deny();
      return;
    }
    if (operation === "getTask" || operation === "readTaskDetails") {
      if (!allowedTarget(args.id)) deny();
      return;
    }
    if (
      !replacing &&
      anchor.kind === "proposal" &&
      this.sql
        .exec(
          "SELECT 1 FROM agent_item_link l JOIN agent_inbox i ON i.id=l.item WHERE l.chat=? AND l.ownsComment=1 AND i.status IN ('pending','revision-requested') LIMIT 1",
          chat,
        )
        .toArray().length
    )
      throw new PlannerError(409, "Request a revision of the current proposal first.");
    if (operation === "proposeChanges") {
      for (const step of groupedChanges.parse(body).steps) {
        if (
          !["runPluginAction", "writeTaskSubtype", "updateTask", "createTask"].includes(
            step.operation,
          )
        )
          deny();
        this.checkOperation(chat, anchor, step.operation, step.args, replacing);
      }
      return;
    }
    if (operation === "createTask" && anchor.kind !== "proposal") deny();
    const target =
      operation === "proposeTime" ? body.taskId : operation === "createTask" ? body.id : args.id;
    if (!allowedTarget(target))
      throw new PlannerError(
        403,
        "This comment can only edit these task IDs: " +
          targets.join(", ") +
          ". Use the task ID as the tool target, and keep workflow and subtype revisions in their separate request fields.",
      );
  }
  pendingRevision(chat: string) {
    const rows = this.sql
      .exec<{ item: string }>(
        `SELECT l.item FROM agent_item_link l JOIN agent_inbox i ON i.id=l.item
      WHERE l.chat=? AND l.ownsComment=1 AND i.status='revision-requested' AND i.document->>'$.replacementId' IS NULL LIMIT 2`,
        chat,
      )
      .toArray();
    if (rows.length === 1) return rows[0].item;
  }

  markers(targets: string[]): CommentMarker[] {
    const selected = JSON.stringify(targets);
    return this.sql
      .exec<CommentMarker>(
        `
      SELECT s.comment->>'$.taskId' target,s.title,s.id chatId,NULL itemId
        FROM side_chat s WHERE s.archivedAt IS NULL AND json_extract(s.comment,'$.taskId') IN (SELECT value FROM json_each(?))
      UNION ALL
      SELECT t.target,coalesce(s.title,i.document->>'$.title'),n.chat,i.id
        FROM notebook_item_target t JOIN agent_inbox i ON i.id=t.item JOIN notebook_item_chat n ON n.item=i.id
        LEFT JOIN side_chat s ON s.id=n.chat
        WHERE t.target IN (SELECT value FROM json_each(?)) AND i.archived=0
          AND (i.status='pending' OR (n.chat IS NOT NULL AND i.document->>'$.replacementId' IS NULL))
          AND s.archivedAt IS NULL
      ORDER BY title,itemId`,
        selected,
        selected,
      )
      .toArray();
  }
}
