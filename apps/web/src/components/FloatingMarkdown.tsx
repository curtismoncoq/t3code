import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { CodeXmlIcon, FileTextIcon, FolderIcon, SaveIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";

import { splitWritableFolder } from "../floatingMarkdown";
import { focusFloatingTab } from "../floatingWorkspaceFocus";
import {
  type FloatingFile,
  type FloatingMarkdownTab as MarkdownTab,
  useFloatingWorkspaceStore,
} from "../floatingWorkspaceStore";
import { useStableCallback } from "../hooks/useStableCallback";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { projectEnvironment } from "../state/projects";
import { useAtomCommand } from "../state/use-atom-command";
import { useProjectPathSearch } from "../state/queries";
import { changeFileSaveSession, useFileSaveSession } from "./files/fileSaveSessions";
import {
  confirmProjectFileQueryData,
  getProjectFileContents,
  setProjectFileQueryData,
  useProjectFileQuery,
} from "./files/projectFilesQueryState";
import { FloatingNoteEditor } from "./FloatingNoteEditor";
import { noteRoundTrips } from "./floatingNoteExtensions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

async function readFileIfAny(environmentId: EnvironmentId, file: FloatingFile) {
  const result = await executeAtomQuery(
    appAtomRegistry,
    projectEnvironment.readFile({
      environmentId,
      input: { cwd: file.cwd, relativePath: file.path, allowMissing: true },
    }),
    { label: "Check note file", reportFailure: false, refresh: true },
  );
  if (result._tag === "Failure") return "failed" as const;
  return result.value.exists === false ? null : result.value;
}

/** Creates `untitled-N.md`, or reuses one left empty, and opens it. Resolves false on failure. */
export function useNewMarkdown(environmentId: EnvironmentId, root: string | null) {
  const writeFile = useAtomCommand(projectEnvironment.writeFile);
  return useStableCallback(async () => {
    if (root === null) return;
    const { tabs, openMarkdown } = useFloatingWorkspaceStore.getState();
    for (let number = 1; ; number += 1) {
      const file = { cwd: root, path: `untitled-${number}.md` };
      if (tabs.some((tab) => tab.kind === "markdown" && tab.cwd === root && tab.path === file.path))
        continue;
      const existing = await readFileIfAny(environmentId, file);
      if (existing === "failed") return;
      if (existing !== null && existing.contents !== "") continue;
      if (existing === null) {
        const written = await writeFile({
          environmentId,
          input: { cwd: file.cwd, relativePath: file.path, contents: "" },
        });
        if (written._tag === "Failure") return;
      }
      openMarkdown(file);
      return;
    }
  });
}

function Centered({ children }: { readonly children: ReactNode }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

function FormFrame(props: {
  readonly title: string;
  readonly onSubmit?: () => void;
  readonly children: ReactNode;
  readonly footer: ReactNode;
  readonly onCancel: () => void;
}) {
  return (
    <form
      aria-label={props.title}
      className="absolute inset-0 z-10 flex flex-col bg-background outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        props.onCancel();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        props.onSubmit?.();
      }}
      // A click between the fields stays in the form instead of moving to the tab under it.
      tabIndex={-1}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        <h2 className="text-sm font-medium">{props.title}</h2>
        {props.children}
      </div>
      <div className="flex shrink-0 justify-end gap-2 border-t border-border/70 p-2">
        <Button onClick={props.onCancel} size="compact" type="button" variant="ghost">
          <T>Cancel</T>
        </Button>
        {props.footer}
      </div>
    </form>
  );
}

function FolderField(props: {
  readonly folder: string;
  readonly writable: boolean;
  readonly onChange: (folder: string) => void;
}) {
  const choose = async () => {
    const picked = await readLocalApi()?.dialogs.pickFolder({ initialPath: props.folder });
    if (picked) props.onChange(picked);
  };
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="text-muted-foreground">
        <T>Folder</T>
      </span>
      <div className="flex items-center gap-2">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono">
          <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 break-all">{props.folder}</span>
        </span>
        <Button onClick={() => void choose()} size="compact" type="button" variant="outline">
          <T>Choose…</T>
        </Button>
      </div>
      {props.writable ? null : (
        <p className="text-destructive" role="alert">
          <T>Choose a folder inside one of your projects or the floating workspace.</T>
        </p>
      )}
    </div>
  );
}

function SaveAsForm(props: {
  readonly environmentId: EnvironmentId;
  readonly file: FloatingFile;
  readonly contents: string;
  readonly floatingRoot: string;
  readonly writableRoots: readonly string[];
  readonly onSaved: (file: FloatingFile) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const { environmentId } = props;
  const writeFile = useAtomCommand(projectEnvironment.writeFile);
  const [name, setName] = useState(fileNameOf(props.file.path));
  const [folder, setFolder] = useState(props.floatingRoot);
  const [replacing, setReplacing] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const target = splitWritableFolder(folder, props.writableRoots);
  const trimmed = name.trim();
  const fileName = /\.(?:md|markdown)$/i.test(trimmed) ? trimmed : `${trimmed}.md`;
  const validName = trimmed !== "" && !/[\\/]/.test(trimmed);
  const file =
    target === null || !validName
      ? null
      : {
          cwd: target.cwd,
          path: [...target.relativePath.split(/[\\/]/).filter(Boolean), fileName].join("/"),
        };
  const key = file === null ? null : `${file.cwd}\n${file.path}`;
  const askReplace = key !== null && replacing === key;

  const save = async () => {
    if (file === null || saving) return;
    if (file.cwd === props.file.cwd && file.path === props.file.path) return props.onCancel();
    setSaving(true);
    if (!askReplace && (await readFileIfAny(environmentId, file)) !== null) {
      setReplacing(key);
      setSaving(false);
      return;
    }
    const result = await writeFile({
      environmentId,
      input: { cwd: file.cwd, relativePath: file.path, contents: props.contents },
    });
    setSaving(false);
    if (result._tag === "Failure") return;
    // The tab opens on what was just written instead of an older read of the same file.
    setProjectFileQueryData(environmentId, file.cwd, file.path, props.contents, props.contents);
    confirmProjectFileQueryData(environmentId, file.cwd, file.path, props.contents);
    props.onSaved(file);
  };

  return (
    <FormFrame
      footer={
        <Button
          disabled={file === null || saving}
          size="compact"
          type="submit"
          variant={askReplace ? "destructive" : "default"}
        >
          {askReplace ? <T>Replace</T> : <T>Save</T>}
        </Button>
      }
      onCancel={props.onCancel}
      onSubmit={() => void save()}
      title={gt`Save as`}
    >
      <label className="flex flex-col gap-1 text-xs">
        <span className="text-muted-foreground">
          <T>Name</T>
        </span>
        <Input
          autoFocus
          onChange={(event) => setName(event.target.value)}
          onFocus={(event) => event.target.select()}
          size="compact"
          value={name}
        />
      </label>
      <FolderField folder={folder} onChange={setFolder} writable={target !== null} />
      {askReplace ? (
        <p className="text-xs text-destructive" role="alert">
          {gt`${{ name: fileName }} already exists in this folder. Replace it?`}
        </p>
      ) : null}
    </FormFrame>
  );
}

const OPEN_RESULT_LIMIT = 50;

export function OpenMarkdownForm(props: {
  readonly environmentId: EnvironmentId;
  readonly floatingRoot: string;
  readonly writableRoots: readonly string[];
  readonly onOpen: (file: FloatingFile) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [folder, setFolder] = useState(props.floatingRoot);
  const [query, setQuery] = useState("");
  const target = splitWritableFolder(folder, props.writableRoots);
  const search = useProjectPathSearch(
    {
      environmentId: props.environmentId,
      cwd: target === null ? null : folder,
      query: `${query.trim()} .md`.trim(),
      kind: "file",
    },
    OPEN_RESULT_LIMIT,
    undefined,
    messages,
  );
  const files =
    target === null ? [] : search.entries.filter((entry) => /\.(?:md|markdown)$/i.test(entry.path));
  const open = (path: string) => {
    if (target === null) return;
    props.onOpen({
      cwd: target.cwd,
      path: [...target.relativePath.split(/[\\/]/).filter(Boolean), path].join("/"),
    });
  };
  return (
    <FormFrame
      footer={
        <Button disabled={files.length === 0 || search.isPending} size="compact" type="submit">
          <T>Open</T>
        </Button>
      }
      onCancel={props.onCancel}
      onSubmit={() => {
        if (files[0] && !search.isPending) open(files[0].path);
      }}
      title={gt`Open file`}
    >
      <FolderField folder={folder} onChange={setFolder} writable={target !== null} />
      <Input
        aria-label={gt`Search Markdown files`}
        autoFocus
        onChange={(event) => setQuery(event.target.value)}
        placeholder={gt`Search Markdown files`}
        size="compact"
        value={query}
      />
      <div className="flex flex-col">
        {files.map((entry) => (
          <button
            className="flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
            key={entry.path}
            onClick={() => open(entry.path)}
            type="button"
          >
            <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">{entry.path}</span>
          </button>
        ))}
        {files.length === 0 && target !== null ? (
          <p className="px-2 text-xs text-muted-foreground">
            {search.error ??
              (search.isPending ? <T>Searching…</T> : <T>No Markdown files found.</T>)}
          </p>
        ) : null}
      </div>
    </FormFrame>
  );
}

interface FloatingMarkdownTabProps {
  readonly environmentId: EnvironmentId;
  readonly tab: MarkdownTab;
  readonly active: boolean;
  readonly floatingRoot: string;
  readonly writableRoots: readonly string[];
}

/** One Markdown file. Key it by its file, so another file starts over. */
export function FloatingMarkdownTab(props: FloatingMarkdownTabProps) {
  const { active } = props;
  const query = useProjectFileQuery(props.environmentId, props.tab.cwd, props.tab.path);
  const refresh = useEffectEvent(() => {
    if (query.data !== null) query.refresh();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rereads the file from the server when its tab is shown again, since an agent may have changed it
  useEffect(() => {
    if (active) refresh();
  }, [active]);

  const { data } = query;
  if (data === null) {
    return (
      <Centered>
        {query.error === null ? null : (
          <>
            <p>{query.error}</p>
            <Button onClick={query.refresh} size="compact" variant="outline">
              <T>Retry</T>
            </Button>
          </>
        )}
      </Centered>
    );
  }
  if (data.truncated || data.readOnly) {
    return (
      <Centered>
        <p>
          {data.truncated ? (
            <T>This file is too large to edit here.</T>
          ) : (
            <T>This file is read-only.</T>
          )}
        </p>
      </Centered>
    );
  }
  return <LoadedMarkdown {...props} contents={data.contents} />;
}

function LoadedMarkdown(props: FloatingMarkdownTabProps & { readonly contents: string }) {
  const gt = useGT();
  const { environmentId, tab, contents } = props;
  const { cwd, path } = tab;
  const target = { environmentId, cwd, relativePath: path };
  const [pending, setPending] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  // A file rich editing would reformat opens as source.
  const [source, setSource] = useState(() => !noteRoundTrips(contents));
  const onPendingChange = useStableCallback((_path: string, next: boolean) => setPending(next));
  useFileSaveSession(target, onPendingChange);

  const change = (next: string) => {
    if (next === getProjectFileContents(environmentId, cwd, path)) return;
    setProjectFileQueryData(environmentId, cwd, path, next, contents);
    changeFileSaveSession(target, next);
  };
  const controls = (
    <>
      {pending ? (
        <span className="shrink-0 px-1 text-xs text-muted-foreground">
          <T>Saving…</T>
        </span>
      ) : null}
      <Button
        aria-label={gt`Markdown source`}
        aria-pressed={source}
        data-pressed={source ? "" : undefined}
        onClick={() => {
          setSource(!source);
          focusFloatingTab();
        }}
        size="icon-xs"
        title={gt`Markdown source`}
        variant="ghost-muted"
      >
        <CodeXmlIcon />
      </Button>
      <Button
        aria-label={gt`Save as`}
        onClick={() => setSaveAsOpen(true)}
        size="icon-xs"
        title={gt`Save as`}
        variant="ghost-muted"
      >
        <SaveIcon />
      </Button>
    </>
  );

  return (
    <div className="relative h-full">
      {source ? (
        <div className="flex h-full flex-col">
          <div className="flex h-9 shrink-0 items-center justify-end gap-0.5 border-b border-border/70 px-1.5">
            {controls}
          </div>
          <textarea
            aria-label={gt`Markdown source`}
            className="min-h-0 flex-1 resize-none bg-transparent px-6 py-4 font-mono text-xs leading-relaxed outline-none"
            onChange={(event) => change(event.target.value)}
            spellCheck={false}
            value={contents}
          />
        </div>
      ) : (
        <FloatingNoteEditor contents={contents} onChange={change}>
          {controls}
        </FloatingNoteEditor>
      )}
      {saveAsOpen ? (
        <SaveAsForm
          contents={contents}
          environmentId={environmentId}
          file={tab}
          floatingRoot={props.floatingRoot}
          onCancel={() => setSaveAsOpen(false)}
          onSaved={(file) => useFloatingWorkspaceStore.getState().moveMarkdown(tab.id, file)}
          writableRoots={props.writableRoots}
        />
      ) : null}
    </div>
  );
}
