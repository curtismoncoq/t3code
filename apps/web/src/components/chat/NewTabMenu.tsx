import { useGT } from "gt-react";
import { BotIcon, GlobeIcon, PlusIcon, TerminalIcon } from "lucide-react";
import { ThreadPaneContext } from "./threadPaneContext";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";
import { isElectron } from "~/env";
import { focusedMainBrowserTabId } from "~/mainBrowserTabs";
import { surfaceShortcutKey } from "~/lib/surfaceShortcutKey";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuItemDetail, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  eventPathContainsSelector,
  TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR,
} from "./composerFocusRedirect";

export function NewTabMenu({
  agent,
  terminal,
  browser,
  groupsEnabled,
}: {
  agent: (() => void) | undefined;
  terminal: (() => void) | undefined;
  browser: (() => void) | undefined;
  groupsEnabled: boolean;
}) {
  const gt = useGT();
  const pane = use(ThreadPaneContext);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const actions = [
    { key: "T", label: gt`Terminal`, icon: TerminalIcon, run: terminal },
    { key: "A", label: gt`Agent`, icon: BotIcon, run: groupsEnabled ? agent : undefined },
    { key: "B", label: gt`Browser`, icon: GlobeIcon, run: browser },
  ];
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      pane?.focused === false ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.shiftKey
    )
      return;
    const key = surfaceShortcutKey(event);
    if (isElectron && event.metaKey && !event.ctrlKey && key === "t") {
      if (
        !open &&
        (document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) ||
          eventPathContainsSelector(
            event,
            '[data-workspace-area="panel"],[data-thread-terminal-drawer]:not([data-terminal-owner="main"]),[data-keybinding-capture]',
          ))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat && !open) {
        trigger.current?.focus();
        setOpen(true);
      }
      return;
    }
    if (!open || event.ctrlKey || event.metaKey) return;
    const action = actions.find((item) => item.key.toLowerCase() === key);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && action.run) {
      setOpen(false);
      action.run();
    }
  });
  // A focused page keeps its keydowns; the desktop forwards the chord as rightPanel.new. Focusing
  // the trigger would let ChatView's window-focus handler refocus the composer, closing the menu.
  const onMenuAction = useEffectEvent((action: string) => {
    if (
      action !== "rightPanel.new" ||
      open ||
      !pane?.browser ||
      focusedMainBrowserTabId(document) !== pane.browser.tabId ||
      document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)
    )
      return;
    if (!pane.focused) pane.select(pane.browser.key);
    setOpen(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Capture the shortcut before the composer and right-panel launcher handle the same keys, and take it from a focused page in this pane.
  useEffect(() => {
    window.addEventListener("keydown", onKey, true);
    const unsubscribe = window.desktopBridge?.onMenuAction(onMenuAction);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      unsubscribe?.();
    };
  }, []);
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        disabled={open}
        label={gt`New tab`}
        render={
          <MenuTrigger
            ref={trigger}
            render={
              <Button
                aria-label={gt`New tab`}
                data-new-tab-trigger=""
                size="icon-xs"
                variant="ghost-muted"
              />
            }
          />
        }
      >
        <PlusIcon className="size-4" />
      </SharedTooltipTrigger>
      <MenuPopup align="start" sideOffset={6} className="w-52">
        {actions.map(({ key, label, icon: Icon, run }) => (
          <MenuItem key={key} disabled={!run} onClick={() => run?.()}>
            <Icon />
            {label}
            <MenuItemDetail>
              <Kbd>{key}</Kbd>
            </MenuItemDetail>
          </MenuItem>
        ))}
        {!groupsEnabled && (
          <p className="px-2 py-1 text-xs text-muted-foreground">{gt`Enable Thread groups in Settings → Labs to add an agent.`}</p>
        )}
      </MenuPopup>
    </Menu>
  );
}
