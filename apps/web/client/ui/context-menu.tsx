import { ContextMenu as Menu } from "@base-ui/react/context-menu";
import type { ReactNode } from "react";
import "./context-menu.css";

export const ContextMenu = Menu.Root;
export const ContextMenuTrigger = Menu.Trigger;
export const ContextMenuItem = Menu.Item;
export const ContextMenuSeparator = Menu.Separator;
export const ContextMenuSub = Menu.SubmenuRoot;
export const ContextMenuSubTrigger = Menu.SubmenuTrigger;
export const ContextMenuRadioGroup = Menu.RadioGroup;
export const ContextMenuRadioItem = Menu.RadioItem;
export const ContextMenuIndicator = Menu.RadioItemIndicator;

export function ContextMenuContent({ children, label }: { children: ReactNode; label: string }) {
  return (
    <Menu.Portal>
      <Menu.Positioner className="context-menu-positioner" sideOffset={4} collisionPadding={8}>
        <Menu.Popup className="context-menu" aria-label={label}>
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}
