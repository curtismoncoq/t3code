import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import type { BrowserLinkTarget } from "@t3tools/contracts/settings";
import { type M, getMessages, msg } from "gt-react";

import type { ContextMenuSource } from "@t3tools/contracts/ipc";
import { showContextMenuFallback } from "../../contextMenuFallback";
import { isMacPlatform } from "../../lib/utils";

type ExternalLinkContextMenuAction =
  | "copy-link"
  | "open-in-app"
  | "open-external"
  | "open-here"
  | "link-to-thread"
  | "unlink-from-thread";

type ExternalLinkContextMenuFailureOperation =
  | "show-link-context-menu"
  | "open-link-in-preview"
  | "open-link-external"
  | "copy-link"
  | "link-pull-request-to-thread"
  | "unlink-pull-request-from-thread";

const FAILURE_OPERATION_BY_ACTION = {
  "open-in-app": "open-link-in-preview",
  "open-here": "open-link-in-preview",
  "open-external": "open-link-external",
  "copy-link": "copy-link",
  "link-to-thread": "link-pull-request-to-thread",
  "unlink-from-thread": "unlink-pull-request-from-thread",
} as const satisfies Record<ExternalLinkContextMenuAction, ExternalLinkContextMenuFailureOperation>;

/** Where a web link click lands when the link sits in a thread pane. */
export type PaneLinkPlacement = "beside" | "here" | "system";

interface LinkClickModifiers {
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey?: boolean | undefined;
  readonly altKey?: boolean | undefined;
  readonly button?: number | undefined;
}

/**
 * Plain clicks follow the link-target setting and open beside the source pane; ⌘/Ctrl opens a
 * tab in the source pane and Shift the system browser. Alt and middle clicks keep going to the
 * system browser, where desktop link routers read the held key.
 */
export function resolvePaneLinkPlacement(input: {
  readonly event: LinkClickModifiers;
  readonly preference: BrowserLinkTarget;
  readonly canOpenInApp: boolean;
}): PaneLinkPlacement {
  const { event } = input;
  if (event.shiftKey || event.altKey || event.button === 1 || !input.canOpenInApp) return "system";
  if (event.metaKey || event.ctrlKey) return "here";
  return input.preference === "app" ? "beside" : "system";
}

/** macOS turns Control-click into a context menu, so that gesture arrives as `contextmenu`. */
export function isMacControlClick(event: Pick<MouseEvent, "button" | "ctrlKey">): boolean {
  return event.button === 0 && event.ctrlKey && isMacPlatform(navigator.platform);
}

function clickHint(m: M, modifier: "primary" | "shift" | null): string {
  const click = m(msg({ context: "mouse click on a link" })`Click`);
  if (modifier === null) return click;
  const mac = isMacPlatform(navigator.platform);
  if (modifier === "shift") return mac ? `⇧ ${click}` : `Shift+${click}`;
  return mac ? `⌘ ${click}` : `Ctrl+${click}`;
}

function externalLinkContextMenuItems(
  m: M,
  options: {
    readonly href: string;
    readonly canOpenInApp: boolean;
    readonly canOpenHere: boolean;
    readonly clickOpensInApp: boolean;
    readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  },
): ContextMenuItem<ExternalLinkContextMenuAction>[] {
  const items: ContextMenuItem<ExternalLinkContextMenuAction>[] = [
    // A header with an icon renders the URL wrapped beside a button for that action.
    {
      id: "copy-link",
      label: options.href,
      header: true,
      icon: "copy",
      detail: m(msg("Copy link")),
    },
  ];
  const opens: ContextMenuItem<ExternalLinkContextMenuAction>[] = [];
  if (options.canOpenInApp)
    opens.push({
      id: "open-in-app",
      label: m(msg("T3 Browser")),
      icon: "globe",
      ...(options.clickOpensInApp ? { detail: clickHint(m, null) } : {}),
    });
  opens.push({
    id: "open-external",
    label: m(msg("System Browser")),
    icon: "external-link",
    detail: clickHint(m, "shift"),
  });
  if (options.canOpenInApp && options.canOpenHere)
    opens.push({
      id: "open-here",
      label: m(msg("Open in new tab")),
      icon: "plus",
      detail: clickHint(m, "primary"),
    });
  items.push(
    ...opens.map((item, index) => (index === 0 ? { ...item, separatorBefore: true } : item)),
  );
  if (options.threadLinkAction !== undefined)
    items.push({
      id: options.threadLinkAction,
      label:
        options.threadLinkAction === "link-to-thread"
          ? m(msg("Link to thread"))
          : m(msg("Unlink from thread")),
      separatorBefore: true,
    });
  return items;
}

interface ShowExternalLinkContextMenuOptions {
  readonly href: string;
  readonly position: { readonly x: number; readonly y: number };
  readonly source?: ContextMenuSource | undefined;
  /** In-app browser access for this link's thread. */
  readonly canOpenInApp: boolean;
  /** Whether a plain click on this link opens it in the in-app browser, for the hint. */
  readonly clickOpensInApp: boolean;
  readonly threadLinkAction?: "link-to-thread" | "unlink-from-thread" | undefined;
  readonly openInApp: (href: string) => Promise<void>;
  /** Opens a browser tab in the link's own pane; absent outside thread panes. */
  readonly openHere?: ((href: string) => Promise<void>) | undefined;
  readonly openExternal: (href: string) => Promise<void>;
  readonly copyLink: (href: string) => Promise<unknown>;
  readonly updateThreadLink?: (href: string, linked: boolean) => Promise<void>;
  readonly reportFailure: (
    operation: ExternalLinkContextMenuFailureOperation,
    cause: unknown,
  ) => void;
}

function resolveExternalWebLink(href: string | null | undefined): URL | null {
  if (!href) return null;
  try {
    const url = new URL(href.startsWith("//") ? `https:${href}` : href);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url;
  } catch {
    return null;
  }
}

export function resolveExternalWebLinkHref(href: string | null | undefined): string | null {
  return resolveExternalWebLink(href)?.href ?? null;
}

export function resolveExternalWebLinkHost(href: string | undefined): string | null {
  return resolveExternalWebLink(href)?.hostname || null;
}

/** The themed link menu; always the in-app menu so the URL header and hints render. */
export async function showExternalLinkContextMenu({
  href,
  position,
  source,
  canOpenInApp,
  clickOpensInApp,
  threadLinkAction,
  openInApp,
  openHere,
  openExternal,
  copyLink,
  updateThreadLink,
  reportFailure,
}: ShowExternalLinkContextMenuOptions): Promise<void> {
  const m = await getMessages();
  let action: ExternalLinkContextMenuAction | null;
  try {
    action = await showContextMenuFallback(
      externalLinkContextMenuItems(m, {
        href,
        canOpenInApp,
        canOpenHere: openHere !== undefined,
        clickOpensInApp,
        threadLinkAction,
      }),
      position,
      source,
    );
  } catch (cause) {
    reportFailure("show-link-context-menu", cause);
    return;
  }

  try {
    if (action === "open-in-app") {
      await openInApp(href);
    } else if (action === "open-here") {
      await openHere?.(href);
    } else if (action === "open-external") {
      await openExternal(href);
    } else if (action === "copy-link") {
      await copyLink(href);
    } else if (action === "link-to-thread" || action === "unlink-from-thread") {
      await updateThreadLink?.(href, action === "link-to-thread");
    }
  } catch (cause) {
    if (action) reportFailure(FAILURE_OPERATION_BY_ACTION[action], cause);
  }
}
