#!/usr/bin/env node
// Mechanical half of /update-fork. `start` prepares the merge in its own worktree,
// `finish` lands it. Everything between them needs judgement; see ../SKILL.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const BRANCH = "custom-frontend";
const UPSTREAM = "https://github.com/pingdotgg/t3code.git";
const APP_PLIST = "/Applications/T3 Code (Nightly).app/Contents/Info.plist";
const CATALOGS = /^apps\/[^/]+\/src\/i18n\/translations\/[^/]+\.json$/;

const fail = (message) => {
  console.error(`update-fork: ${message}`);
  process.exit(1);
};
const out = (cwd, cmd, ...args) =>
  NodeChildProcess.execFileSync(cmd, args, { cwd, encoding: "utf8", maxBuffer: 1 << 28 }).trim();
const git = (cwd, ...args) => out(cwd, "git", ...args);
const lines = (text) => text.split("\n").filter(Boolean);
const run = (cwd, cmd, ...args) => {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const { status } = NodeChildProcess.spawnSync(cmd, args, { cwd, stdio: "inherit" });
  if (status !== 0) fail(`"${cmd} ${args.join(" ")}" failed in ${cwd}`);
};

// The first worktree git lists is the main checkout, whose build folder the desktop app loads.
const root = lines(git(process.cwd(), "worktree", "list", "--porcelain"))[0].slice(
  "worktree ".length,
);
const worktree = NodePath.join(NodePath.dirname(root), "t3code-update");

const requireCleanCheckout = () => {
  const branch = git(root, "branch", "--show-current");
  if (branch !== BRANCH) fail(`${root} is on "${branch}", expected "${BRANCH}"`);
  if (git(root, "status", "--porcelain")) fail(`${root} has uncommitted work; commit it first`);
};

// Both sides append to the end of every catalog, so git always conflicts there. Merge by key:
// upstream's file, plus the fork's own keys and rewordings. `i18n:generate` drops stale keys later.
const mergeCatalog = (path) => {
  const stage = (n) => {
    const result = NodeChildProcess.spawnSync("git", ["show", `:${n}:${path}`], {
      cwd: worktree,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    return result.status === 0 ? JSON.parse(result.stdout) : {};
  };
  const [base, ours, theirs] = [stage(1), stage(2), stage(3)];
  const merged = { ...theirs };
  for (const [key, value] of Object.entries(ours)) {
    if (JSON.stringify(value) !== JSON.stringify(base[key])) merged[key] = value;
  }
  NodeFS.writeFileSync(NodePath.join(worktree, path), `${JSON.stringify(merged, null, 2)}\n`);
  git(worktree, "add", path);
};

const start = (requested) => {
  if (NodeFS.existsSync(worktree)) fail(`${worktree} already exists; an update is in progress`);
  requireCleanCheckout();
  const version =
    requested?.replace(/^v/, "") ??
    out(root, "defaults", "read", APP_PLIST, "CFBundleShortVersionString");
  const tag = `v${version}`;

  if (!lines(git(root, "remote")).includes("upstream"))
    git(root, "remote", "add", "upstream", UPSTREAM);
  git(root, "config", "rerere.enabled", "true");
  // Only the tag: upstream has thousands of branches, and a plain `git fetch upstream` takes them all.
  if (!git(root, "tag", "-l", tag)) {
    run(root, "git", "fetch", "--no-tags", "upstream", `refs/tags/${tag}:refs/tags/${tag}`);
  }
  if (Number(git(root, "rev-list", "--count", `HEAD..${tag}`)) === 0) {
    console.log(`Already up to date with ${tag}.`);
    return;
  }

  const base = git(root, "merge-base", "HEAD", tag);
  const changed = (to) => new Set(lines(git(root, "diff", "--name-only", base, to)));
  const [ours, theirs] = [changed("HEAD"), changed(tag)];

  git(root, "branch", "-f", `backup/before-${version}`, "HEAD");
  run(root, "git", "worktree", "add", "-q", "-b", `update/${version}`, worktree, "HEAD");
  NodeChildProcess.spawnSync("git", ["merge", "--no-commit", "--no-ff", tag], {
    cwd: worktree,
    stdio: "ignore",
  });
  if (
    !NodeFS.existsSync(
      git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD"),
    )
  ) {
    fail(`git could not start the merge in ${worktree}`);
  }
  const unmerged = () => lines(git(worktree, "diff", "--name-only", "--diff-filter=U"));
  unmerged()
    .filter((path) => CATALOGS.test(path))
    .forEach(mergeCatalog);

  run(worktree, "vp", "i");

  const conflicts = unmerged();
  const both = [...ours].filter((path) => theirs.has(path) && !CATALOGS.test(path));
  const show = (title, paths) => console.log(`\n${title} (${paths.length})\n${paths.join("\n")}`);
  console.log(`\nMerging ${tag} in ${worktree}\nBackup: backup/before-${version}`);
  show("CONFLICTS", conflicts);
  show(
    "CHANGED ON BOTH SIDES, MERGED BY GIT",
    both.filter((path) => !conflicts.includes(path)),
  );
  show(
    "DELETED UPSTREAM, CHANGED HERE",
    lines(git(root, "diff", "--name-only", "--diff-filter=D", "--no-renames", base, tag)).filter(
      (path) => ours.has(path),
    ),
  );
};

const finish = () => {
  if (!NodeFS.existsSync(worktree)) fail("no update in progress; run start first");
  if (git(worktree, "status", "--porcelain")) fail(`commit the merge in ${worktree} first`);
  requireCleanCheckout();
  const branch = git(worktree, "branch", "--show-current");

  run(root, "git", "merge", "--ff-only", branch);
  run(root, "vp", "i");
  run(NodePath.join(root, "apps/web"), "vp", "build");
  run(root, "git", "push", "origin", BRANCH);
  run(root, "git", "worktree", "remove", worktree);
  git(root, "branch", "-d", branch);
  console.log(`\n${BRANCH} is at ${git(root, "log", "-1", "--format=%h %s")}`);
  console.log(`Build folder: ${NodePath.join(root, "apps/web/dist")}`);
};

const [command, argument] = process.argv.slice(2);
if (command === "start") start(argument);
else if (command === "finish") finish();
else fail("usage: update-fork.mjs start [version] | finish");
