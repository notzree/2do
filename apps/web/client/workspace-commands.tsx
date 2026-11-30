import {currentAgents,openAgents} from "./agents-navigation.ts";
import { useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, CheckSquare, ChevronRight, CornerDownLeft, Search, X } from "lucide-react";
import type { Task } from "@2do/api/plan";
import { commands, type Command, type Preferences } from "./preferences.ts";
import { startTaskComment } from "./chats.ts";

export type CommandScope = "commands" | "tasks";

type Option = { id: string; name: string; keys?: string; run: () => void };
const searchModes = {
  commands: {name:"Commands", search:"Find a command or task", category:"Commands"},
  inspect: { name:"Inspect a task", search:"Find a task to inspect", category:"Task inspector" },
  reply: { name:"Reply about a task", search:"Find a task to reply to", category:"Task comment" },
};

export function WorkspaceCommands({ scope, tasks, prefs, run, capture, inspect, review, help, close }: {
  scope: CommandScope;
  tasks: Task[];
  prefs: Preferences;
  run: (command: Command) => void;
  capture: () => void;
  inspect: (task: Task) => void;
  review: () => void;
  help: () => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<keyof typeof searchModes>(scope === "tasks" ? "inspect" : "commands");
  const taskSearch = mode !== "commands";
  const searchLabel = searchModes[mode].search;
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const needle = query.trim().toLocaleLowerCase();
  function execute(action: () => void) {
    dialog.current?.close();
    close();
    action();
  }
  const items: Option[] = [
    { id: "capture", name: "Capture a task", keys: "/task", run: () => execute(capture) },
    ...(["inspect","reply"] as const).map(mode => ({
      id:mode,name:searchModes[mode].name,run:() => {
        setMode(mode); setQuery(""); setIndex(0); input.current?.focus();
      },
    })),
    { id: "keymap", name: "Keyboard shortcuts", keys: prefs.keysEnabled ? "?" : undefined, run: () => execute(help) },
    { id:"find-chat",name:"Find a conversation",run:()=>execute(()=>{openAgents({page:"chats"});requestAnimationFrame(()=>document.querySelector<HTMLInputElement>('[aria-label="Find conversation"]')?.focus());})},
    ...(currentAgents()?.page==="main"?[{id:"branch",name:"Branch from selected exchange",run:()=>execute(()=>document.querySelector<HTMLButtonElement>(".chat-message:focus-within .message-branch, .chat-message:last-of-type .message-branch")?.click())}]:[]),
    { id: "review", name: "Open Needs attention", run: () => execute(review) },
    ...commands.map(({ id, name }) => ({
      id, name, keys: prefs.keysEnabled ? "g " + prefs.bindings[id] : undefined,
      run: () => execute(() => run(id)),
    })),
  ];
  const taskOptions = (needle || taskSearch ? tasks : []).filter((task) => task.title.toLocaleLowerCase().includes(needle)).map((task) => ({
    id: task.id, name: task.title, run: () => execute(() => mode === "reply" ? startTaskComment(task.id,task.title) : inspect(task)),
  }));
  const options: Option[] = taskSearch ? taskOptions : [
    ...items.filter(({ name }) => name.toLocaleLowerCase().includes(needle)),
    ...(needle ? taskOptions : []),
  ];
  const selected = Math.min(index, Math.max(0, options.length - 1));
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    input.current?.focus();
    return () => element.close();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, query, taskSearch]);
  return (
    <dialog className="workspace-commands" ref={dialog} aria-label="Commands"
      onCancel={(event) => { event.preventDefault(); close(); }}>
      <div className="command-search">
        <Search size={18} aria-hidden="true" />
        <input ref={input} role="combobox" aria-expanded="true" aria-controls="workspace-options"
          aria-activedescendant={options.length ? "workspace-option-" + selected : undefined}
          aria-label={searchLabel}
          placeholder={searchLabel + "…"} value={query}
          onChange={(event) => { setQuery(event.target.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (options.length) setIndex((selected + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length);
            } else if (event.key === "Enter") {
              event.preventDefault(); options[selected]?.run();
            } else if (taskSearch && !query && event.key === "Backspace") {
              setMode("commands"); setIndex(0);
            }
          }} />
        <button type="button" aria-label="Close commands" onClick={close}><X size={15} /></button>
      </div>
      <div className="command-category">{searchModes[mode].category}</div>
      <div role="listbox" aria-label={taskSearch ? "Matching tasks" : "Matching commands and tasks"} id="workspace-options">
        {options.map((item, i) => <button type="button" role="option" tabIndex={-1} key={item.id}
          id={"workspace-option-" + i} aria-selected={selected === i}
          onMouseMove={() => setIndex(i)} onClick={item.run}>
          {taskSearch ? <CheckSquare size={14} /> : <ChevronRight size={14} />}
          <span>{item.name}</span>{item.keys && <kbd>{item.keys}</kbd>}
        </button>)}
      </div>
      {!options.length && <p role="status">{taskSearch && !query ? "No tasks yet." : "No matches."}</p>}
      <footer><span><ArrowUp size={12}/><ArrowDown size={12}/> Navigate</span><span><CornerDownLeft size={12}/> Select</span></footer>
    </dialog>
  );
}
