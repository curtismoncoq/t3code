import { type ComponentType, useEffect, useState } from "react";

import { isElectron } from "../env";
import { useFloatingWorkspaceStore } from "../floatingWorkspaceStore";

const loadFloatingWorkspace = () => import("./FloatingWorkspace");

export function FloatingWorkspaceHost() {
  const open = useFloatingWorkspaceStore((store) => store.open);
  const [FloatingWorkspace, setFloatingWorkspace] = useState<ComponentType | null>(null);
  // Not React.lazy: revealing a suspended tiptap editor tears down its view, which crashes the
  // composer of a chat tab restored with the window.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the window's code the first time it opens
  useEffect(() => {
    if (!open) return;
    void loadFloatingWorkspace().then((module) =>
      setFloatingWorkspace(() => module.FloatingWorkspace),
    );
  }, [open]);
  if (!isElectron || !open) return null;
  return FloatingWorkspace && <FloatingWorkspace />;
}
