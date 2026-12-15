import * as Schema from "effect/Schema";

export type Direction = "left" | "right" | "up" | "down";
export type PaneTree =
  | string
  | {
      readonly id: string;
      readonly vertical: boolean;
      readonly ratio: number;
      readonly first: PaneTree;
      readonly second: PaneTree;
    };
const Tree: Schema.Codec<PaneTree> = Schema.Union([
  Schema.String,
  Schema.Struct({
    id: Schema.String,
    vertical: Schema.Boolean,
    ratio: Schema.Finite.check(Schema.isBetween({ minimum: 0.1, maximum: 0.9 })),
    first: Schema.suspend(() => Tree),
    second: Schema.suspend(() => Tree),
  }),
]);
export const PaneLayout = Schema.Struct({
  tree: Tree,
  placement: Schema.Record(Schema.String, Schema.String),
  selections: Schema.Record(Schema.String, Schema.String),
});
export const defaultPanes: typeof PaneLayout.Type = { tree: "main", placement: {}, selections: {} };
export const panesStorageKey = (workspace: string) => "t3code:panes:v1:" + workspace;
/** The tab, thread or tool, that last had focus in a workspace on this device. */
export const FocusedTab = Schema.NullOr(Schema.String);
export const paneFocusStorageKey = (workspace: string) => "t3code:pane-focus:v1:" + workspace;

export function paneIds(tree: PaneTree): string[] {
  return typeof tree === "string" ? [tree] : [...paneIds(tree.first), ...paneIds(tree.second)];
}
export function occupiedTree(tree: PaneTree, occupied: Set<string>): PaneTree | null {
  if (typeof tree === "string") return occupied.has(tree) ? tree : null;
  const first = occupiedTree(tree.first, occupied),
    second = occupiedTree(tree.second, occupied);
  if (!first || !second) return first ?? second;
  return first === tree.first && second === tree.second ? tree : { ...tree, first, second };
}
export function splitPane(
  tree: PaneTree,
  target: string,
  added: string,
  direction: Direction,
): PaneTree {
  if (typeof tree !== "string")
    return {
      ...tree,
      first: splitPane(tree.first, target, added, direction),
      second: splitPane(tree.second, target, added, direction),
    };
  if (tree !== target) return tree;
  const before = direction === "up" || direction === "left";
  return {
    id: added,
    vertical: direction === "up" || direction === "down",
    ratio: 0.5,
    first: before ? added : target,
    second: before ? target : added,
  };
}
export function resizePane(tree: PaneTree, id: string, ratio: number): PaneTree {
  if (typeof tree === "string") return tree;
  if (tree.id === id) return { ...tree, ratio: Math.max(0.1, Math.min(0.9, ratio)) };
  return {
    ...tree,
    first: resizePane(tree.first, id, ratio),
    second: resizePane(tree.second, id, ratio),
  };
}
export function dropEdge(x: number, y: number): Direction | null {
  if (x < 0.2) return "left";
  if (x > 0.8) return "right";
  if (y < 0.2) return "up";
  return y > 0.8 ? "down" : null;
}

export function siblingSide(tree: PaneTree, source: string, target: string): Direction | null {
  if (typeof tree === "string") return null;
  if (tree.first === source && tree.second === target) return tree.vertical ? "up" : "left";
  if (tree.second === source && tree.first === target) return tree.vertical ? "down" : "right";
  return siblingSide(tree.first, source, target) ?? siblingSide(tree.second, source, target);
}

/** Placement key for the pane that asked for the source thread's next agent draft. */
export const agentDraftSlot = (sourceKey: string) => "agent-draft:" + sourceKey;
