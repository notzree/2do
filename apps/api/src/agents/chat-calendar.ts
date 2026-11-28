import { z } from "zod";
import { timeZone } from "../interfaces/plan.ts";
import { chatTurnHeader } from "../interfaces/chats.ts";

export const chatCalendar = z.object({ date: z.iso.date(), timeZone });
export type ChatCalendar = z.infer<typeof chatCalendar>;

export function calendarFromMessage(message: string): ChatCalendar | undefined {
  const header = chatTurnHeader.exec(message);
  if (!header) return;
  const match = /^\[Planner date (\d{4}-\d{2}-\d{2}), ([^\]\n]+)\]\n/.exec(message.slice(header[0].length));
  if (!match) return;
  return chatCalendar.safeParse({ date: match[1], timeZone: match[2] }).data;
}
