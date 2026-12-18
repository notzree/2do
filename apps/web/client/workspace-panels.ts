import { create } from "zustand";

type WorkspacePanel = { kind: "chat" };

export const useWorkspacePanels = create<{ activePanel: WorkspacePanel | null }>(() => ({
  activePanel: null,
}));

export function setActivePanel(activePanel: WorkspacePanel | null) {
  useWorkspacePanels.setState({ activePanel });
}
