import {
  type Editor,
  Extension,
  getSchemaByResolvedExtensions,
  resolveExtensions,
} from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import {
  buildDocJson,
  flatToMarkdown,
  flatToPm,
  markdownToFlat,
  pmToFlat,
  serializedMarkdownOffset,
  serializeEditorDoc,
} from "@t3tools/client-runtime/composer-editor/rich-text-doc";
import { findMarkdownLinks, type MarkdownEdit, type MarkdownLink } from "../floatingMarkdown";
import { readLocalApi } from "../localApi";
import { createComposerExtensions } from "./ComposerPromptEditorTiptap";

export function noteDocJson(value: string) {
  return buildDocJson(value, () => null, { chips: false });
}

export function readNote(state: EditorState): string {
  return serializeEditorDoc(state.doc).value;
}

/** Edits the note as Markdown source, so every block it makes is one the note can store. */
export function editNote(editor: Editor, edit: (note: MarkdownEdit) => MarkdownEdit): void {
  const { state, view } = editor;
  const map = serializeEditorDoc(state.doc);
  const offsetOf = (pos: number) => flatToMarkdown(map, pmToFlat(map, pos));
  const next = edit({
    value: map.value,
    start: offsetOf(state.selection.from),
    end: offsetOf(state.selection.to),
  });
  const tr = state.tr;
  if (next.value !== map.value) {
    const doc = state.schema.nodeFromJSON(noteDocJson(next.value));
    tr.replaceWith(0, state.doc.content.size, doc.content);
  }
  const nextMap = serializeEditorDoc(tr.doc);
  const posOf = (offset: number) =>
    tr.doc.resolve(
      flatToPm(
        nextMap,
        markdownToFlat(nextMap, serializedMarkdownOffset(next.value, nextMap.value, offset)),
      ),
    );
  tr.setSelection(TextSelection.between(posOf(next.start), posOf(next.end)));
  view.dispatch(closeHistory(tr).scrollIntoView());
  view.focus();
}

interface PlacedLink extends MarkdownLink {
  readonly pos: number;
}

const linksByDoc = new WeakMap<ProseMirrorNode, readonly PlacedLink[]>();

function noteLinks(doc: ProseMirrorNode): readonly PlacedLink[] {
  const cached = linksByDoc.get(doc);
  if (cached) return cached;
  const links: PlacedLink[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    const code = doc.type.schema.marks.code;
    const text = node.textBetween(0, node.content.size, undefined, "\ufffc");
    for (const link of findMarkdownLinks(text)) {
      if (code && node.rangeHasMark(link.from, link.to, code)) continue;
      links.push({ ...link, pos: pos + 1 });
    }
    return false;
  });
  linksByDoc.set(doc, links);
  return links;
}

function imageElement(link: MarkdownLink, alt: string): HTMLElement {
  const image = document.createElement("img");
  image.src = link.url;
  image.alt = alt;
  image.className = "my-1 inline-block max-h-96 max-w-full rounded-md";
  return image;
}

/** Links stay Markdown source in the note; away from the caret they show as links and images. */
function linkDecorations(state: EditorState): DecorationSet {
  const { from, to } = state.selection;
  const decorations: Decoration[] = [];
  for (const link of noteLinks(state.doc)) {
    const start = link.pos + link.from;
    const end = link.pos + link.to;
    const labelStart = link.pos + link.labelFrom;
    const labelEnd = link.pos + link.labelTo;
    const label = state.doc.textBetween(labelStart, labelEnd);
    const shownImage = link.image && /^(?:https?:|data:image\/)/i.test(link.url);
    if (shownImage) {
      decorations.push(
        Decoration.widget(end, () => imageElement(link, label), {
          key: `image:${link.url}:${label}`,
          side: 1,
        }),
      );
    }
    const edited = from <= end && to >= start;
    if (!edited && shownImage) {
      decorations.push(Decoration.inline(start, end, { class: "hidden" }));
      continue;
    }
    decorations.push(
      Decoration.inline(
        labelStart < labelEnd ? labelStart : start,
        labelStart < labelEnd ? labelEnd : end,
        {
          class: "text-primary underline underline-offset-2",
          title: link.url,
        },
      ),
    );
    if (edited || labelStart === labelEnd || link.image) continue;
    if (start < labelStart)
      decorations.push(Decoration.inline(start, labelStart, { class: "hidden" }));
    if (labelEnd < end) decorations.push(Decoration.inline(labelEnd, end, { class: "hidden" }));
  }
  return DecorationSet.create(state.doc, decorations);
}

const NoteLinksExtension = Extension.create({
  name: "note-links",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations: linkDecorations,
          handleClick(view, pos, event) {
            if (!event.metaKey && !event.ctrlKey) return false;
            const link = noteLinks(view.state.doc).find(
              (candidate) =>
                pos >= candidate.pos + candidate.from && pos <= candidate.pos + candidate.to,
            );
            if (!link || !/^(?:https?|mailto):/i.test(link.url)) return false;
            void readLocalApi()?.shell.openExternal(link.url);
            return true;
          },
        },
      }),
    ];
  },
});

export const NOTE_EXTENSIONS = [...createComposerExtensions(true, []), NoteLinksExtension];

const NOTE_SCHEMA = getSchemaByResolvedExtensions(resolveExtensions(NOTE_EXTENSIONS));

/** Whether rich editing stores this note's untouched lines exactly as they are. */
export function noteRoundTrips(value: string): boolean {
  return serializeEditorDoc(NOTE_SCHEMA.nodeFromJSON(noteDocJson(value))).value === value;
}
