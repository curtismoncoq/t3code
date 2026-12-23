import { useAtomValue } from "@effect/atom-react";
import type { ServerProvider } from "@t3tools/contracts/server";
import { useGT } from "gt-react";
import { AppWindowIcon } from "lucide-react";

import { useComposerDraftStore } from "../composerDraftStore";
import { isElectron } from "../env";
import { toggleFloatingWorkspace } from "../floatingWorkspaceFocus";
import { useFloatingWorkspaceStore } from "../floatingWorkspaceStore";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { shortcutLabelForCommand } from "../keybindings";
import { useEnvironmentProviders, usePrimaryEnvironmentId } from "../state/environments";
import { primaryServerKeybindingsAtom } from "../state/server";
import { RemainingLimits } from "./chat/RemainingLimits";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

export const STATUS_BAR_HEIGHT = 26;

const EMPTY_PROVIDERS: readonly ServerProvider[] = [];

/** The strip along the bottom edge of the main window. */
export function StatusBar() {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const routeTarget = useThreadRouteTarget();
  const draftEnvironmentId = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft"
      ? store.getDraftSession(routeTarget.draftId)?.environmentId
      : undefined,
  );
  // Limits belong to the machine the open thread runs on.
  const environmentId =
    routeTarget?.kind === "server"
      ? routeTarget.threadRef.environmentId
      : (draftEnvironmentId ?? primaryEnvironmentId);
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environmentId === null ? undefined : providersByEnvironment.get(environmentId)) ??
    EMPTY_PROVIDERS;

  return (
    <footer
      aria-label={gt`Status bar`}
      className="flex shrink-0 items-center justify-between gap-3 border-t bg-sidebar px-2 text-sidebar-foreground"
      style={{ height: STATUS_BAR_HEIGHT }}
    >
      <div className="flex min-w-0">
        <RemainingLimits providers={providers} />
      </div>
      {isElectron && primaryEnvironmentId !== null ? <FloatingWorkspaceToggle /> : null}
    </footer>
  );
}

function FloatingWorkspaceToggle() {
  const gt = useGT();
  const open = useFloatingWorkspaceStore((store) => store.open);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "floatingWorkspace.toggle");
  const label = gt`Toggle floating workspace`;
  return (
    <SharedTooltipTrigger
      label={shortcut ? `${label} (${shortcut})` : label}
      render={
        <Button
          aria-label={label}
          aria-pressed={open}
          data-pressed={open ? "" : undefined}
          onClick={toggleFloatingWorkspace}
          // Focus stays where it was, so the toggle knows where to return it.
          onMouseDown={(event) => event.preventDefault()}
          size="icon-micro"
          variant="ghost-muted"
        />
      }
      side="top"
    >
      <AppWindowIcon />
    </SharedTooltipTrigger>
  );
}
