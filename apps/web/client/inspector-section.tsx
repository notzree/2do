import { ChevronDown, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

export function InspectorSection({ title, icon: Icon, children, count, initiallyOpen, onToggle }: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
  count?: number;
  initiallyOpen?: boolean;
  onToggle?: (open: boolean) => void;
}) {
  const [hasOpened, setHasOpened] = useState(Boolean(initiallyOpen));
  return (
    <details className="inspector-section" open={initiallyOpen}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        if (event.currentTarget.open) setHasOpened(true);
        onToggle?.(event.currentTarget.open);
      }}>
      <summary>
        <Icon className="inspector-section-icon" size={16} aria-hidden="true" />
        {title}
        {count != null && count > 0 && <small>{count}</small>}
        <ChevronDown className="inspector-chevron" size={14} aria-hidden="true" />
      </summary>
      {hasOpened && <div className="inspector-section-body">{children}</div>}
    </details>
  );
}
