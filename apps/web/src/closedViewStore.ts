import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import { ChatFileAttachment } from "@t3tools/contracts/chatAttachment";
import { ScopedThreadRef } from "@t3tools/contracts/environment";
import { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { decodeLinkedThreadSurface } from "./linkedThreadSurface";
import { createMemoryStorage, resolveStorage } from "./lib/storage";
import { randomUUID } from "./lib/utils";
import type { MainFile } from "./mainFileTabs";
import { decodeThreadSurface, type RightPanelSurface } from "./rightPanelStore";

const HISTORY_LIMIT = 20;

export type ClosedView =
  | { kind: "agent-tab"; threadRef: ScopedThreadRef }
  | {
      kind: "panel-tab";
      threadRef: ScopedThreadRef;
      surface: Exclude<RightPanelSurface, { kind: "terminal" }>;
    }
  | {
      kind: "file-tab";
      threadRef: ScopedThreadRef;
      file: Pick<MainFile, "path" | "attachment" | "folderTrail" | "revealLine">;
    }
  | {
      kind: "browser";
      main?: boolean;
      threadRef: ScopedThreadRef;
      snapshot: PreviewSessionSnapshot;
    };

export type ClosedViewEntry = ClosedView & { id: string };

interface ClosedViewStoreState {
  entries: ClosedViewEntry[];
  remember: (view: ClosedView) => string;
  rememberAgentTabs: (refs: readonly ScopedThreadRef[]) => void;
  defer: (id: string) => void;
  remove: (id: string) => void;
  forget: (view: ClosedView) => void;
}

const sameTarget = (entry: ClosedViewEntry, view: ClosedView): boolean => {
  if (
    entry.kind !== view.kind ||
    scopedThreadKey(entry.threadRef) !== scopedThreadKey(view.threadRef)
  ) {
    return false;
  }
  switch (entry.kind) {
    case "agent-tab":
      return true;
    case "panel-tab":
      return view.kind === "panel-tab" && entry.surface.id === view.surface.id;
    case "file-tab":
      return (
        view.kind === "file-tab" &&
        entry.file.path === view.file.path &&
        entry.file.attachment?.id === view.file.attachment?.id
      );
    case "browser":
      return view.kind === "browser" && entry.snapshot.tabId === view.snapshot.tabId;
  }
};

const isPersistentView = (entry: ClosedViewEntry) =>
  entry.kind !== "browser" || entry.snapshot.profileId !== INCOGNITO_BROWSER_PROFILE_ID;

const isThreadRef = Schema.is(ScopedThreadRef);
const isSnapshot = Schema.is(PreviewSessionSnapshot);
const isClosedFile = Schema.is(
  Schema.Struct({
    path: Schema.String,
    revealLine: Schema.NullOr(Schema.Int),
    attachment: Schema.optional(ChatFileAttachment),
    folderTrail: Schema.optional(Schema.String),
  }),
);

const isClosedViewEntry = (entry: unknown): entry is ClosedViewEntry => {
  const view = entry as ClosedViewEntry | null;
  if (!view || typeof view.id !== "string" || !isThreadRef(view.threadRef)) return false;
  if (view.kind === "agent-tab") return true;
  if (view.kind === "browser") return isSnapshot(view.snapshot);
  if (view.kind === "file-tab") return isClosedFile(view.file);
  if (view.kind !== "panel-tab") return false;
  const surface = view.surface;
  if (!surface || typeof surface.id !== "string") return false;
  switch (surface.kind) {
    case "diff":
    case "files":
    case "subagents":
      return surface.id === surface.kind;
    case "preview":
      return surface.resourceId === null || typeof surface.resourceId === "string";
    case "device":
      return (
        (surface.title === undefined || typeof surface.title === "string") &&
        (surface.target === undefined ||
          (surface.target !== null &&
            typeof surface.target.hostId === "string" &&
            typeof surface.target.deviceId === "string" &&
            typeof surface.target.name === "string" &&
            (surface.target.platform === "ios" || surface.target.platform === "android")))
      );
    case "thread":
      return typeof surface.threadId === "string" && surface.id === `thread:${surface.threadId}`;
    case "linked-thread":
      return (
        (surface.title === null || typeof surface.title === "string") &&
        decodeLinkedThreadSurface(surface)?.id === surface.id
      );
    case "pull-request":
      return (
        typeof surface.projectId === "string" &&
        typeof surface.repository === "string" &&
        Number.isSafeInteger(surface.number) &&
        surface.number > 0 &&
        (surface.own === undefined || surface.own === true) &&
        (surface.environmentId === undefined || typeof surface.environmentId === "string") &&
        (surface.host === undefined || typeof surface.host === "string") &&
        (surface.url === undefined || typeof surface.url === "string")
      );
    case "issue":
      return (
        typeof surface.projectId === "string" &&
        typeof surface.tracker === "string" &&
        typeof surface.scope === "string" &&
        typeof surface.key === "string" &&
        (surface.listed === undefined || surface.listed === true) &&
        (surface.environmentId === undefined || typeof surface.environmentId === "string") &&
        (surface.host === undefined || typeof surface.host === "string") &&
        (surface.url === undefined || typeof surface.url === "string")
      );
    case "workflow-run":
      return (
        typeof surface.environmentId === "string" &&
        typeof surface.runId === "string" &&
        typeof surface.title === "string"
      );
    default:
      return false;
  }
};

/** A closed side chat tab saved before its surface became `thread`. */
const renamedSideChatTab = (entry: unknown): unknown => {
  const view = entry as { kind?: unknown; surface?: { kind?: unknown } | null } | null;
  if (view?.kind !== "panel-tab" || view.surface?.kind !== "side-chat") return entry;
  return { ...view, surface: decodeThreadSurface(view.surface) };
};

export const useClosedViewStore = create<ClosedViewStoreState>()(
  persist(
    (set) => ({
      entries: [],
      remember: (view) => {
        const id = randomUUID();
        set((state) => ({
          entries: [
            { ...view, id },
            ...state.entries.filter((entry) => !sameTarget(entry, view)),
          ].slice(0, HISTORY_LIMIT),
        }));
        return id;
      },
      rememberAgentTabs: (refs) => {
        const closed = new Set(refs.map(scopedThreadKey));
        set((state) => ({
          entries: [
            ...refs
              .slice(0, HISTORY_LIMIT)
              .map((threadRef) => ({ kind: "agent-tab" as const, threadRef, id: randomUUID() })),
            ...state.entries.filter(
              (entry) =>
                entry.kind !== "agent-tab" || !closed.has(scopedThreadKey(entry.threadRef)),
            ),
          ].slice(0, HISTORY_LIMIT),
        }));
      },
      defer: (id) =>
        set((state) => {
          const entry = state.entries.find((entry) => entry.id === id);
          return entry
            ? { entries: [...state.entries.filter((entry) => entry.id !== id), entry] }
            : state;
        }),
      remove: (id) =>
        set((state) => ({ entries: state.entries.filter((entry) => entry.id !== id) })),
      forget: (view) =>
        set((state) => {
          const entries = state.entries.filter((entry) => !sameTarget(entry, view));
          return entries.length === state.entries.length ? state : { entries };
        }),
    }),
    {
      name: "t3code:closed-views:v2",
      storage: createJSONStorage(() => {
        try {
          return resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined);
        } catch {
          return createMemoryStorage();
        }
      }),
      version: 5,
      migrate: (persisted) => {
        const entries = (persisted as Partial<Pick<ClosedViewStoreState, "entries">> | null)
          ?.entries;
        return {
          entries: Array.isArray(entries)
            ? entries.map(renamedSideChatTab).filter(isClosedViewEntry).filter(isPersistentView)
            : [],
        };
      },
      partialize: ({ entries }) => ({ entries: entries.filter(isPersistentView) }),
    },
  ),
);
