import React, { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "@/lib/utils";

type PasswordInputProps = Omit<React.ComponentProps<"input">, "type"> & {
  /** Controlled visibility; omit for independent toggle per field */
  visible?: boolean;
  onVisibleChange?: (visible: boolean) => void;
};

/**
 * Password input with show/hide toggle.
 *
 * The input element and both icon nodes stay mounted while only their
 * attributes/classes change. This avoids replacing DOM nodes that password
 * managers may have augmented with sibling nodes.
 */
export function PasswordInput({
  className,
  visible: visibleProp,
  onVisibleChange,
  disabled,
  ...props
}: PasswordInputProps) {
  const [internalVisible, setInternalVisible] = useState(false);
  const isControlled = visibleProp !== undefined;
  const visible = isControlled ? visibleProp : internalVisible;

  const toggleVisible = () => {
    const next = !visible;
    onVisibleChange?.(next);
    if (!isControlled) {
      setInternalVisible(next);
    }
  };

  return (
    <div className="relative">
      <input
        type={visible ? "text" : "password"}
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 pr-10 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        disabled={disabled}
        {...props}
      />
      <button
        type="button"
        aria-label={visible ? "Ocultar contraseña" : "Mostrar contraseña"}
        aria-pressed={visible}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-gray-500 hover:text-gray-700 disabled:opacity-50"
        onClick={toggleVisible}
        disabled={disabled}
      >
        <Eye
          aria-hidden="true"
          className={cn("h-4 w-4", visible && "hidden")}
        />
        <EyeOff
          aria-hidden="true"
          className={cn("h-4 w-4", !visible && "hidden")}
        />
      </button>
    </div>
  );
}
