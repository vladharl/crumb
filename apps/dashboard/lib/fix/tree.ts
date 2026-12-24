import { offLimits, sensitivePath } from "./rules";

// The folders and files behind "Files it never changes". What the team picks is
// a list of paths, and a folder covers all that is in it, also files that come
// later. Compared without case, like offLimits. Pure.

export type TreeNode = { path: string; name: string; depth: number; children: TreeNode[] | null };

/** Folders first, then files, each by name. `children` is null on a file. */
export function buildTree(files: readonly string[], folders: readonly string[] = []): TreeNode[] {
  const top: TreeNode[] = [];
  const known = new Map<string, TreeNode>();
  const add = (path: string, folder: boolean): TreeNode => {
    const old = known.get(path);
    if (old) return old;
    const cut = path.lastIndexOf("/");
    const parent = cut < 0 ? null : add(path.slice(0, cut), true);
    const node: TreeNode = { path, name: path.slice(cut + 1), depth: parent ? parent.depth + 1 : 0, children: folder ? [] : null };
    known.set(path, node);
    (parent ? parent.children! : top).push(node);
    return node;
  };
  for (const f of folders) add(f, true);
  for (const f of files) add(f, false);
  const sort = (list: TreeNode[]) => {
    list.sort((a, b) => Number(!a.children) - Number(!b.children) || a.name.localeCompare(b.name));
    for (const n of list) if (n.children) sort(n.children);
  };
  sort(top);
  return top;
}

export const everyNode = (nodes: readonly TreeNode[]): TreeNode[] => nodes.flatMap((n) => [n, ...(n.children ? everyNode(n.children) : [])]);
/** What shows while only the folders in `open` are unfolded. */
export const shownNodes = (nodes: readonly TreeNode[], open: ReadonlySet<string>): TreeNode[] =>
  nodes.flatMap((n) => [n, ...(n.children && open.has(n.path) ? shownNodes(n.children, open) : [])]);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

//   always   Crumb never changes it, whatever the team picks (./rules)
//   folder   covered by a folder the team picked
//   on       picked
//   some     a folder with something picked in it
export type Mark = "always" | "folder" | "on" | "some" | "off";
export function markOf(path: string, never: readonly string[]): Mark {
  if (sensitivePath(path)) return "always";
  if (never.some((n) => same(n, path))) return "on";
  if (offLimits(path, never)) return "folder";
  return never.some((n) => offLimits(n, [path])) ? "some" : "off";
}

/** Picking a folder takes the place of what was picked in it. */
export function togglePath(never: readonly string[], path: string): string[] {
  if (never.some((n) => same(n, path))) return never.filter((n) => !same(n, path));
  return [...never.filter((n) => !offLimits(n, [path])), path];
}
