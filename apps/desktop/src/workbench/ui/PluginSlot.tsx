// Host element for a plugin DOM slot inside a React island (docs/engineering/hud-react-migration.md D6).
// React renders the empty host and never touches its children; `mount` fills it, for example through
// `PluginDomMounter`, so plugins keep their `render(ctx) => teardown` contract.
import { useEffect, useRef } from "react";

interface PluginSlotProps {
  slot: string;
  /** Mounts plugin content into the host; returns its teardown. Keep it stable (`useCallback`). */
  mount(host: HTMLElement): (() => void) | void;
  className?: string;
}

export function PluginSlot({ slot, mount, className }: PluginSlotProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const teardown = mount(host);
    return () => {
      teardown?.();
      host.replaceChildren();
    };
  }, [mount, slot]);

  return <div ref={hostRef} data-plugin-host={slot} className={className} />;
}
