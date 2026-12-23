import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages } from "gt-react";

import {
  type FileTabMode,
  focusMainFile,
  type MainFile,
  openMainFile,
  useMainFiles,
} from "~/mainFileTabs";
import { useFilesystemReadAccess } from "~/state/filesystem";

import FileBrowserPanel, { type ShowComposer } from "./FileBrowserPanel";
import { resolveFilePreviewPath } from "./filePreviewMode";
import { FileAccessNotice } from "./fileSurfaceChrome";

/** The right panel's file tree, which opens files as tabs of the main view. */
export default function WorkspaceFilesPanel(props: {
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  threadRef: ScopedThreadRef;
  /** The file the main view shows, which the tree marks. */
  shownFile: MainFile | undefined;
  workspaceMutationId: string | null;
  showComposer: ShowComposer;
}) {
  const { cwd, environmentId, shownFile, threadRef } = props;
  const access = useFilesystemReadAccess(environmentId, useMessages());
  const refresh = useMainFiles((state) => state.refresh);
  if (!access.canReadFiles) return <FileAccessNotice {...access} />;
  return (
    <FileBrowserPanel
      key={`${environmentId}:${cwd}`}
      environmentId={environmentId}
      cwd={cwd}
      projectName={props.projectName}
      selectedPath={
        shownFile && !shownFile.attachment ? resolveFilePreviewPath(shownFile.path, cwd) : null
      }
      selectedPathRevealId={shownFile?.revealRequestId ?? 0}
      onOpenFile={(path: string, tabMode?: FileTabMode) =>
        openMainFile(threadRef, path, { preview: tabMode === "preview" })
      }
      onFocusFile={(path) => focusMainFile(threadRef, path)}
      onRefresh={refresh}
      showComposer={props.showComposer}
      workspaceMutationId={props.workspaceMutationId}
      answersPanelFind
    />
  );
}
