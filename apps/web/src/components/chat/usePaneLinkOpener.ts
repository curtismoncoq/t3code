import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { use } from "react";

import { canOpenLinksInApp } from "~/browser/browserLinkTarget";
import { isBrowserSettingsReadError } from "~/browser/openFileInPreview";
import { recordVisitForThread } from "~/browserHistoryStore";
import { previewEnvironment } from "~/state/preview";
import { useAtomCommand } from "~/state/use-atom-command";

import { openPreviewSession } from "../preview/openPreviewSession";
import { ThreadPaneContext } from "./threadPaneContext";

/**
 * Opens web links as main browser tabs owned by the pane's thread, so the tab keeps that
 * thread's environment, project and preview runtime. Null where no pane takes browsers.
 */
export function usePaneLinkOpener() {
  const pane = use(ThreadPaneContext);
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const owner = pane ? parseScopedThreadKey(pane.ownerKey) : null;
  if (!pane || pane.filesOnly || !owner) return null;
  return {
    /** Read at click time: preview access follows the connection's grants. */
    available: () => canOpenLinksInApp(owner),
    /** Rejects on a settings read failure; other failures fall back to `openExternal`. */
    open: async (url: string, where: "here" | "beside", openExternal: () => unknown) => {
      const result = await openPreviewSession({ openPreview, threadRef: owner, url });
      if (result._tag === "Success") {
        recordVisitForThread(owner, url);
        pane.placeBrowser(result.value.tabId, where);
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      if (isBrowserSettingsReadError(failure)) throw failure;
      console.error(result.cause);
      await openExternal();
    },
  };
}
