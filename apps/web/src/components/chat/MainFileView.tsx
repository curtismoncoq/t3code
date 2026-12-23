import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EditorId } from "@t3tools/contracts/editor";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { useGT } from "gt-react";
import { lazy, Suspense } from "react";

import type { DraftId } from "~/composerDraftStore";
import { workspaceAreaProps } from "~/lib/workspaceFocus";
import {
  focusMainFile,
  type MainFile,
  openMainFile,
  openMainFolder,
  useMainFiles,
} from "~/mainFileTabs";

import type { ShowComposer } from "../files/FileBrowserPanel";
import type { AttachPreviewFile } from "../media/mediaContent";

const FilePreviewPanel = lazy(() => import("../files/FilePreviewPanel"));

/** A file, folder or attachment shown as a tab of the main view. */
export function MainFileView(props: {
  file: MainFile;
  environmentId: EnvironmentId;
  threadRef: ScopedThreadRef;
  projectId: ProjectId | undefined;
  projectName: string | null;
  workspaceRoot: string | undefined;
  composerDraftTarget: ScopedThreadRef | DraftId;
  keybindings: ResolvedKeybindingsConfig;
  availableEditors: ReadonlyArray<EditorId>;
  openInShortcutEnabled: boolean;
  workspaceMutationId: string | null;
  onAttachFile: AttachPreviewFile | undefined;
  /** Text of the file went into the prompt. */
  onQuote: () => void;
  showComposer: ShowComposer;
}) {
  const { file, projectName, threadRef, workspaceRoot } = props;
  const { attachment, key } = file;
  const gt = useGT();
  const pending = useMainFiles((state) => state.pending.has(key));
  const refreshRevision = useMainFiles((state) => state.refreshRevision);
  const refresh = useMainFiles((state) => state.refresh);
  const settleReveal = useMainFiles((state) => state.settleReveal);
  const setPending = useMainFiles((state) => state.setPending);
  if (!attachment && (projectName === null || !workspaceRoot)) return null;
  return (
    <Suspense fallback={null}>
      <div
        {...workspaceAreaProps(key, 1, gt`File`)}
        // Keyboard shortcuts treat a file as they do in a panel: find searches it, not the chat.
        data-preview-panel-mode="embedded"
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <FilePreviewPanel
          key={`${key}:${attachment ? "" : workspaceRoot}`}
          environmentId={props.environmentId}
          cwd={workspaceRoot ?? ""}
          projectName={projectName ?? ""}
          projectId={props.projectId}
          threadRef={threadRef}
          composerDraftTarget={props.composerDraftTarget}
          keybindings={props.keybindings}
          availableEditors={props.availableEditors}
          openInShortcutEnabled={props.openInShortcutEnabled}
          relativePath={file.path || null}
          {...(attachment ? { attachment } : {})}
          revealLine={file.revealLine}
          revealRequestId={file.revealRequestId}
          onOpenFile={(path, tabMode) =>
            openMainFile(threadRef, path, { preview: tabMode === "preview" })
          }
          onFocusFile={(path) => focusMainFile(threadRef, path)}
          onAttachFile={props.onAttachFile}
          onNavigateFolder={(path, folderTrail, keepSource) =>
            openMainFolder(key, path, folderTrail, keepSource)
          }
          folderTrail={file.folderTrail}
          onPendingChange={(_path, isPending) => setPending(key, isPending)}
          selectedFilePending={pending}
          workspaceMutationId={props.workspaceMutationId}
          refreshRevision={refreshRevision}
          onRefresh={refresh}
          onQuote={props.onQuote}
          onSettleReveal={() => settleReveal(key)}
          showComposer={props.showComposer}
        />
      </div>
    </Suspense>
  );
}
