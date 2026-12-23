import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { createContext } from "react";

import { openMainFile } from "../../mainFileTabs";

type FileLinkOpener = (
  threadRef: ScopedThreadRef,
  relativePath: string,
  line: number | undefined,
) => void;

/** The main view, unless the surface hosts the file dialog: a link elsewhere would open nothing. */
export const FileLinkOpenerContext = createContext<FileLinkOpener>(
  (threadRef, relativePath, line) => openMainFile(threadRef, relativePath, { line }),
);
