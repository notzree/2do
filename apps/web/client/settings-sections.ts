export const sections = [
  { id: "appearance", title: "Appearance" },
  { id: "keybinds", title: "Keybinds" },
  { id: "calendar", title: "Calendar" },
  { id:"notifications", title:"Notifications" },
  { id: "agent", title: "Agents" },
  { id: "connections", title: "Connections" },
  { id: "plugins", title: "Plugins" },
] as const;
export type Section = (typeof sections)[number]["id"] | "goals";
