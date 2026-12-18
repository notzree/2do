import type { ComponentProps } from "react";
import "./button.css";

type ButtonProps = ComponentProps<"button"> & {
  variant?: "default" | "outline" | "ghost" | "destructive";
  size?: "sm" | "xs" | "icon";
};

export function Button({
  variant = "outline",
  size = "sm",
  type = "button",
  ...props
}: ButtonProps) {
  return (
    <button type={type} data-slot="button" data-variant={variant} data-size={size} {...props} />
  );
}
