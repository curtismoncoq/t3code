import { lazy, Suspense } from "react";

import { isElectron } from "../env";
import { useFloatingWorkspaceStore } from "../floatingWorkspaceStore";

const FloatingWorkspace = lazy(() =>
  import("./FloatingWorkspace").then((module) => ({ default: module.FloatingWorkspace })),
);

export function FloatingWorkspaceHost() {
  const open = useFloatingWorkspaceStore((store) => store.open);
  if (!isElectron || !open) return null;
  return (
    <Suspense fallback={null}>
      <FloatingWorkspace />
    </Suspense>
  );
}
