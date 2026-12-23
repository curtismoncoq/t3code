import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useRightPanelStore } from "~/rightPanelStore";

import { IssueList, useIssueListing } from "./IssueList";
import {
  DEFAULT_ISSUE_LIST_PREFERENCES,
  issueListPreferences,
  IssueListPreferencesSchema,
} from "./issueListPreferences";

/** The issues of the thread's project beside it, with filters kept apart from the issues page's. */
export function ThreadIssuesPanel({
  threadRef,
  projectId,
}: {
  threadRef: ScopedThreadRef;
  projectId: ProjectId;
}) {
  const [search, setSearch] = useLocalStorage(
    "t3.issues.panelPreferences",
    DEFAULT_ISSUE_LIST_PREFERENCES,
    IssueListPreferencesSchema,
  );
  const listing = useIssueListing(search, { environmentId: threadRef.environmentId, projectId });
  return (
    <div className="scrollbar-gutter-both @container/issue-list flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <IssueList
        listing={listing}
        search={search}
        onSearch={({ hideProjects: _pageOnly, ...patch }) =>
          setSearch((current) =>
            issueListPreferences({
              ...current,
              ...patch,
              who: patch.who ?? current.who,
              status: patch.status ?? current.status,
            }),
          )
        }
        onSelect={(entry) =>
          useRightPanelStore.getState().openIssue(threadRef, { ...entry, listed: true })
        }
      />
    </div>
  );
}
