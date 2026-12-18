import { createContext } from "react";
import type { Task } from "@2do/api/plan";
import type { DayBuffer } from "./day-buffer.ts";
import type { ListActions } from "./agenda.tsx";

export const NotebookReferences = createContext<{
  actions: ListActions;
  buffer: DayBuffer;
  nested: Map<string, Task[]>;
} | null>(null);
