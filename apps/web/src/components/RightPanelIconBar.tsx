import { msg, useGT, useMessages } from "gt-react";
import { FileDiff, Files, LayoutGrid, MessagesSquare } from "lucide-react";

import { IssueGlyph } from "~/components/issue/issuePresentation";
import { PullRequestGlyph } from "~/components/pullRequest/pullRequestIcons";
import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import type { RightPanelIcon } from "~/rightPanelStore";

/** Read after the name of a tab, icon or button that leads to a page an agent opened unseen. */
export const UNREAD_PAGE_LABEL = msg({
  context: "right panel tab or button status, read after its name",
})`new page`;

export function UnreadPageDot() {
  return (
    <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary" aria-hidden />
  );
}

export const RIGHT_PANEL_ICONS = [
  { icon: "files", label: msg("Files"), Glyph: Files },
  { icon: "diff", label: msg("Diff"), Glyph: FileDiff },
  { icon: "pull-request", label: msg("Pull request"), Glyph: PullRequestGlyph.pullRequest },
  {
    icon: "issues",
    label: msg({ context: "sidebar link to the list of issues" })`Issues`,
    Glyph: IssueGlyph.issue,
  },
  { icon: "linked-items", label: msg("Linked items"), Glyph: PullRequestGlyph.link },
  { icon: "side-chat", label: msg("Side chat"), Glyph: MessagesSquare },
  {
    icon: "others",
    label: msg({ context: "right panel icon for the browser, terminal and other tools" })`Others`,
    Glyph: LayoutGrid,
  },
] as const satisfies ReadonlyArray<{ icon: RightPanelIcon; label: unknown; Glyph: unknown }>;

export function RightPanelIconBar(props: {
  activeIcon: RightPanelIcon;
  /** The icon a page opened unseen is under. */
  unreadIcon?: RightPanelIcon | undefined;
  onSelect: (icon: RightPanelIcon) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  return (
    <div
      role="group"
      aria-label={gt`Panel views`}
      className="flex shrink-0 items-center gap-0.5"
      data-right-panel-icon-bar
    >
      {RIGHT_PANEL_ICONS.map(({ icon, label, Glyph }) => (
        <SharedTooltipTrigger
          key={icon}
          render={<span className="flex shrink-0" />}
          label={messages(label)}
          side="bottom"
        >
          <Button
            aria-pressed={icon === props.activeIcon}
            data-pressed={icon === props.activeIcon ? "" : undefined}
            onClick={() => props.onSelect(icon)}
            aria-label={
              icon === props.unreadIcon
                ? gt`${{ title: messages(label) }}, ${{ state: messages(UNREAD_PAGE_LABEL) }}`
                : messages(label)
            }
            variant="ghost-muted"
            size="icon-sm"
          >
            <span className="relative flex">
              <Glyph className="size-4" />
              {icon === props.unreadIcon ? <UnreadPageDot /> : null}
            </span>
          </Button>
        </SharedTooltipTrigger>
      ))}
    </div>
  );
}
