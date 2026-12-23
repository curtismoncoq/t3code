import type { Editor, TiptapEditorHTMLElement } from "@tiptap/core";
import { newlineInCode, splitBlockKeepMarks } from "@tiptap/pm/commands";
import { EditorState } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { T, useGT } from "gt-react";
import {
  BoldIcon,
  Code2Icon,
  Heading1Icon,
  Heading2Icon,
  Heading3Icon,
  ImageIcon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  ListTodoIcon,
  type LucideIcon,
  MinusIcon,
  PilcrowIcon,
  QuoteIcon,
  StrikethroughIcon,
} from "lucide-react";
import {
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  convertCodeFenceOnEnter,
  exitCodeBlockOnClosingFence,
  exitCodeBlockOnTrailingBlankLines,
  indentCodeBlock,
  indentedNewlineInCodeBlock,
  selectionInOneCodeBlock,
} from "@t3tools/client-runtime/composer-editor/code-block";
import { collapseShownMarkdownSource } from "@t3tools/client-runtime/composer-editor/markdown-source";
import {
  serializeSelection,
  splitOrLiftListItem,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import { indentMarkdownList, type MarkdownBlock, setMarkdownBlock } from "../floatingMarkdown";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { editNote, NOTE_EXTENSIONS, noteDocJson, readNote } from "./floatingNoteExtensions";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";

interface BlockChoice {
  readonly block: MarkdownBlock;
  readonly label: string;
  readonly icon: LucideIcon;
}

function useBlockChoices(): readonly BlockChoice[] {
  const gt = useGT();
  return [
    { block: "paragraph", label: gt`Paragraph`, icon: PilcrowIcon },
    { block: "heading1", label: gt`Heading 1`, icon: Heading1Icon },
    { block: "heading2", label: gt`Heading 2`, icon: Heading2Icon },
    { block: "heading3", label: gt`Heading 3`, icon: Heading3Icon },
    { block: "bullet", label: gt`Bulleted list`, icon: ListIcon },
    { block: "ordered", label: gt`Numbered list`, icon: ListOrderedIcon },
    { block: "task", label: gt`Task list`, icon: ListTodoIcon },
    { block: "quote", label: gt`Quote`, icon: QuoteIcon },
    { block: "code", label: gt`Code block`, icon: Code2Icon },
    { block: "rule", label: gt`Divider`, icon: MinusIcon },
  ];
}

const TOOLBAR_BLOCKS: ReadonlySet<MarkdownBlock> = new Set([
  "paragraph",
  "heading1",
  "heading2",
  "heading3",
  "bullet",
  "ordered",
  "task",
  "quote",
]);

function activeBlock(editor: Editor): MarkdownBlock {
  if (editor.isActive("codeBlock")) return "code";
  if (editor.isActive("taskItem")) return "task";
  if (editor.isActive("orderedList")) return "ordered";
  if (editor.isActive("bulletList")) return "bullet";
  if (editor.isActive("blockquote")) return "quote";
  for (const level of [1, 2, 3] as const) {
    if (editor.isActive("heading", { level })) return `heading${level}`;
  }
  return "paragraph";
}

/** `/` typed alone on a line, with what follows it. */
function slashQuery(state: EditorState): { from: number; query: string } | null {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type.name !== "paragraph") return null;
  if ($from.parentOffset !== $from.parent.content.size) return null;
  const match = /^\/([^\s/]*)$/.exec($from.parent.textContent);
  return match ? { from: $from.start(), query: match[1]!.toLowerCase() } : null;
}

function ToolbarButton(props: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  const Icon = props.icon;
  return (
    <SharedTooltipTrigger
      label={props.label}
      side="bottom"
      render={
        <Button
          aria-label={props.label}
          aria-pressed={props.pressed}
          data-pressed={props.pressed ? "" : undefined}
          disabled={props.disabled}
          onClick={props.onClick}
          // Keeps the selection the button acts on.
          onMouseDown={(event) => event.preventDefault()}
          size="icon-xs"
          variant="ghost-muted"
        />
      }
    >
      <Icon />
    </SharedTooltipTrigger>
  );
}

function UrlButton(props: {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly disabled: boolean;
  readonly onSubmit: (url: string) => void;
}) {
  const gt = useGT();
  const Icon = props.icon;
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState("");
  const submit = () => {
    const value = url.trim();
    if (!value) return;
    setOpen(false);
    setUrl("");
    props.onSubmit(value);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            aria-label={props.label}
            disabled={props.disabled}
            size="icon-xs"
            title={props.label}
            variant="ghost-muted"
          />
        }
      >
        <Icon />
      </PopoverTrigger>
      <PopoverPopup align="start" finalFocus={false} padding="compact" width="md">
        <form
          className="flex items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Input
            aria-label={gt`URL`}
            autoFocus
            onChange={(event) => setUrl(event.target.value)}
            placeholder="https://"
            size="compact"
            value={url}
          />
          <Button disabled={url.trim() === ""} size="compact" type="submit">
            <T>Insert</T>
          </Button>
        </form>
      </PopoverPopup>
    </Popover>
  );
}

function editorOf(view: EditorView): Editor | null {
  return (view.dom as TiptapEditorHTMLElement).editor ?? null;
}

function handleEnter(editor: Editor, view: EditorView): boolean {
  const dispatch = (tr: typeof view.state.tr) => view.dispatch(tr.scrollIntoView());
  if (selectionInOneCodeBlock(view.state)) {
    return (
      exitCodeBlockOnClosingFence(view.state, dispatch) ||
      exitCodeBlockOnTrailingBlankLines(view) ||
      indentedNewlineInCodeBlock(view.state, dispatch) ||
      newlineInCode(view.state, dispatch)
    );
  }
  if (convertCodeFenceOnEnter(view.state, dispatch)) return true;
  if (
    (editor.isActive("taskItem") || editor.isActive("listItem")) &&
    splitOrLiftListItem(editor, collapseShownMarkdownSource)
  ) {
    return true;
  }
  if (
    editor.isActive("blockquote") &&
    view.state.selection.$from.parent.content.size === 0 &&
    editor.commands.lift("blockquote")
  ) {
    return true;
  }
  return editor
    .chain()
    .command(collapseShownMarkdownSource)
    .command(({ state, dispatch: split }) => splitBlockKeepMarks(state, split))
    .scrollIntoView()
    .run();
}

interface SlashMenuHandle {
  /** Whether the open menu used the key. */
  readonly handleKey: (event: KeyboardEvent) => boolean;
}

/** The block list `/` opens. The editor keeps focus and passes its keys here. */
function SlashMenu({
  editor,
  blocks,
  ref,
}: {
  readonly editor: Editor;
  readonly blocks: readonly BlockChoice[];
  readonly ref: Ref<SlashMenuHandle>;
}) {
  const gt = useGT();
  const typed = useEditorState({
    editor,
    selector: ({ editor: current }) => slashQuery(current.state),
  });
  const [dismissed, setDismissed] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  if (typed === null && (dismissed || highlighted !== 0)) {
    setDismissed(false);
    setHighlighted(0);
  }
  const slash = dismissed ? null : typed;
  const choices =
    slash === null
      ? []
      : blocks.filter(({ label, block }) =>
          `${label} ${block}`.toLowerCase().includes(slash.query),
        );
  const activeIndex = Math.min(highlighted, Math.max(0, choices.length - 1));

  const choose = (block: MarkdownBlock) => {
    if (slash === null) return;
    const length = slash.query.length + 1;
    editNote(editor, ({ value, start }) => {
      const at = start - length;
      const cleared = { value: value.slice(0, at) + value.slice(start), start: at, end: at };
      return block === "paragraph" ? cleared : setMarkdownBlock(cleared, block);
    });
  };
  const handleKey = (event: KeyboardEvent) => {
    if (choices.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlighted((activeIndex + step + choices.length) % choices.length);
      return true;
    }
    if (event.key === "Enter" || event.key === "Tab") {
      choose(choices[activeIndex]!.block);
      return true;
    }
    if (event.key !== "Escape") return false;
    setDismissed(true);
    return true;
  };
  useImperativeHandle(ref, () => ({ handleKey }));

  return (
    <Popover
      open={choices.length > 0}
      onOpenChange={(open) => {
        if (!open) setDismissed(true);
      }}
    >
      <PopoverPopup
        align="start"
        anchor={{
          getBoundingClientRect: () => {
            const at = slash ? editor.view.coordsAtPos(slash.from) : null;
            return at ? new DOMRect(at.left, at.top, 0, at.bottom - at.top) : new DOMRect();
          },
        }}
        finalFocus={false}
        initialFocus={false}
        padding="none"
        width="sm"
      >
        <div aria-label={gt`Blocks`} className="p-1" role="listbox">
          {choices.map(({ block, label, icon: Icon }, index) => (
            <div
              aria-selected={index === activeIndex}
              className={cn(
                "flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-sm",
                index === activeIndex && "bg-accent text-accent-foreground",
              )}
              key={block}
              onClick={() => choose(block)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseMove={() => setHighlighted(index)}
              role="option"
              tabIndex={-1}
            >
              <Icon className="size-4 text-muted-foreground" />
              {label}
            </div>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** Edits a note as rich text; the note itself stays Markdown, line for line. */
export function FloatingNoteEditor(props: {
  readonly contents: string;
  readonly onChange: (contents: string) => void;
  /** Controls after the formatting buttons. */
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { contents } = props;
  const blocks = useBlockChoices();
  const noteRef = useRef(contents);
  const [initialDoc] = useState(() => noteDocJson(contents));
  const slashRef = useRef<SlashMenuHandle>(null);

  const handleKeyDown = useStableCallback((view: EditorView, event: KeyboardEvent): boolean => {
    const current = editorOf(view);
    if (!current || event.isComposing || event.keyCode === 229) return false;
    if (slashRef.current?.handleKey(event)) return true;
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    if (event.key === "Enter" && !event.shiftKey) return handleEnter(current, view);
    if (event.key === "Tab") {
      const direction = event.shiftKey ? "out" : "in";
      if (selectionInOneCodeBlock(view.state)) {
        return indentCodeBlock(view.state, direction, (tr) => view.dispatch(tr));
      }
      if (current.isActive("listItem") || current.isActive("taskItem")) {
        editNote(current, (note) => indentMarkdownList(note, direction) ?? note);
        return true;
      }
    }
    return false;
  });
  const handlePaste = useStableCallback((view: EditorView, event: ClipboardEvent): boolean => {
    const text = event.clipboardData?.getData("text/plain").replace(/\r\n?/g, "\n");
    const current = editorOf(view);
    if (!current || !text || selectionInOneCodeBlock(view.state)) return false;
    editNote(current, ({ value, start, end }) => ({
      value: value.slice(0, start) + text + value.slice(end),
      start: start + text.length,
      end: start + text.length,
    }));
    return true;
  });
  const handleChange = useStableCallback((state: EditorState) => {
    const next = readNote(state);
    if (next === noteRef.current) return;
    noteRef.current = next;
    props.onChange(next);
  });
  const copySelection = (view: EditorView, event: ClipboardEvent, cut: boolean) => {
    const { from, to, empty } = view.state.selection;
    if (empty || !event.clipboardData) return false;
    event.preventDefault();
    event.clipboardData.setData("text/plain", serializeSelection(view.state.doc, from, to));
    if (cut) view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
    return true;
  };

  const editor = useEditor(
    {
      extensions: NOTE_EXTENSIONS,
      content: initialDoc,
      // Focus then starts at the end of the note.
      onCreate: ({ editor: created }) =>
        created.commands.setTextSelection(created.state.doc.content.size),
      enablePasteRules: false,
      editorProps: {
        attributes: {
          class:
            "composer-tiptap block min-h-full px-6 py-4 text-sm leading-relaxed whitespace-pre-wrap wrap-break-word text-foreground focus:outline-none",
          "data-composer-rich-text": "true",
          role: "textbox",
          "aria-multiline": "true",
          "aria-label": gt`Note`,
        },
        handleDOMEvents: {
          copy: (view, event) => copySelection(view, event, false),
          cut: (view, event) => copySelection(view, event, true),
        },
        handleKeyDown,
        handlePaste,
      },
      onUpdate: ({ editor: updated }) => handleChange(updated.state),
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads contents that changed on disk into the ProseMirror document
  useLayoutEffect(() => {
    if (!editor || contents === noteRef.current) return;
    noteRef.current = contents;
    editor.view.updateState(
      EditorState.create({
        doc: editor.schema.nodeFromJSON(noteDocJson(contents)),
        plugins: editor.state.plugins,
      }),
    );
  }, [contents, editor]);

  const shown = useEditorState({
    editor,
    selector: ({ editor: current }) =>
      current
        ? {
            block: activeBlock(current),
            bold: current.isActive("bold"),
            italic: current.isActive("italic"),
            strike: current.isActive("strike"),
            empty: readNote(current.state) === "",
          }
        : null,
  });
  const setBlock = (block: MarkdownBlock) => {
    if (editor) editNote(editor, (note) => setMarkdownBlock(note, block));
  };
  const insertLink = (url: string, image: boolean) => {
    if (!editor) return;
    editNote(editor, ({ value, start, end }) => {
      const label = value.slice(start, end).replaceAll("\n", " ") || (image ? "" : url);
      const source = `${image ? "!" : ""}[${label}](${url.replaceAll(" ", "%20")})`;
      const caret = start + source.length;
      return { value: value.slice(0, start) + source + value.slice(end), start: caret, end: caret };
    });
  };
  const inCode = shown?.block === "code";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        aria-label={gt`Formatting`}
        className="flex h-9 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/70 px-1.5"
        role="toolbar"
      >
        {blocks
          .filter(({ block }) => TOOLBAR_BLOCKS.has(block))
          .map(({ block, label, icon }) => (
            <ToolbarButton
              disabled={inCode}
              icon={icon}
              key={block}
              label={label}
              onClick={() => setBlock(block)}
              pressed={shown?.block === block}
            />
          ))}
        <div aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
        <ToolbarButton
          disabled={inCode}
          icon={BoldIcon}
          label={gt`Bold`}
          onClick={() =>
            editor?.chain().focus().command(collapseShownMarkdownSource).toggleMark("bold").run()
          }
          pressed={shown?.bold ?? false}
        />
        <ToolbarButton
          disabled={inCode}
          icon={ItalicIcon}
          label={gt`Italic`}
          onClick={() =>
            editor?.chain().focus().command(collapseShownMarkdownSource).toggleMark("italic").run()
          }
          pressed={shown?.italic ?? false}
        />
        <ToolbarButton
          disabled={inCode}
          icon={StrikethroughIcon}
          label={gt`Strikethrough`}
          onClick={() =>
            editor?.chain().focus().command(collapseShownMarkdownSource).toggleMark("strike").run()
          }
          pressed={shown?.strike ?? false}
        />
        <div aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />
        <UrlButton
          disabled={inCode}
          icon={LinkIcon}
          label={gt`Link`}
          onSubmit={(url) => insertLink(url, false)}
        />
        <UrlButton
          disabled={inCode}
          icon={ImageIcon}
          label={gt`Image`}
          onSubmit={(url) => insertLink(url, true)}
        />
        <div className="min-w-2 flex-1" />
        {props.children}
      </div>
      <div className="relative min-h-0 flex-1 overflow-y-auto">
        {shown?.empty ? (
          <p className="pointer-events-none absolute px-6 py-4 text-sm leading-relaxed text-placeholder">
            <T>Write, or type / for blocks</T>
          </p>
        ) : null}
        <EditorContent className="h-full" editor={editor} />
      </div>
      {editor ? <SlashMenu blocks={blocks} editor={editor} ref={slashRef} /> : null}
    </div>
  );
}
