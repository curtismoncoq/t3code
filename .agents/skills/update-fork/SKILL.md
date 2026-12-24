---
name: update-fork
description: Bring this fork's custom-frontend branch up to the T3 Code version installed on this Mac, then rebuild and push it.
disable-model-invocation: true
---

# Update the fork

The installed desktop app loads this fork's `apps/web/dist` against its own bundled server, so merge the
release tag the app is on, not `upstream/main`: a newer frontend can call server features the app lacks.
Backend changes in the fork are kept, but only run in a desktop app built from it.

The script does the mechanical work in a separate worktree, `../t3code-update`, so the checkout and the
build the app is using stay intact until the merge is proven.

## 1. Start

```sh
node .agents/skills/update-fork/scripts/update-fork.mjs start
```

Pass a version (`0.1.18-nightly.20261224.6733`) to override the installed one. It backs up the branch,
fetches only the tag, merges, resolves the translation catalogs by key, installs dependencies, and prints
the files that need you. If it says the tag is missing, stop and tell the user: their app may be a local
build. If it says up to date, only rebuild (`vp build` in `apps/web`) if the user asked for it.

## 2. Resolve

For every file under CONFLICTS, read upstream's side (`git log -p HEAD..MERGE_HEAD -- <file>`) and find the
commit behind the change. Keep the fork's design and carry upstream's fix into it. When upstream fixes
something the fork does its own way elsewhere, apply the fix there too.

The fork's design, where most conflicts land:

- Files, browsers and terminals open as main-view tabs (`mainFileTabs.ts`, `mainBrowserTabs.ts`,
  `ThreadTabs.tsx`), not as right-panel surfaces. Upstream code or tests that call
  `rightPanelStore.openFile` become `openMainFile`.
- Panel files take `showComposer`, `onQuote` and `onSettleReveal` as props instead of reading a context
  or the panel store.
- The timeline folds tool calls into step groups.

Git can remember an earlier resolution (rerere) and leave a file without markers but still listed; read it
before staging it. Skim CHANGED ON BOTH SIDES for changes that merged as text but no longer fit, and decide
for each DELETED UPSTREAM file whether the fork still needs it.

Ask the user only when keeping both sides is impossible and the choice changes how the app behaves.

Done when no conflict markers remain and every listed file is accounted for.

## 3. Check

In the worktree, regenerate and format the catalogs first, since the generator's output is unformatted:

```sh
(cd apps/web && vp run i18n:generate) && vp fmt apps/web/src/i18n/translations && git add -A
vp run check
```

Translate any new fork string left in English. Then run these, the first group together, the second after it
(all at once overloads the machine and causes timeouts):

1. `vp run i18n:check`; `vp test run --project unit` in `apps/web`; the tests beside any server or package
   file changed on both sides.
2. `vp test run --project browser --shard=1/2` and `--shard=2/2` in `apps/web`.

Failures that predate this command and are not regressions:

- `session-logic.runtime-diagnostics.test.ts`, "keeps a diagnostic separate…": step groups fold errors in.
- `FilePreviewPanel.browser.test.tsx`, "does not rewrite a file with mixed line endings…": presses
  Ctrl+Home, which macOS ignores.

Any other failure is yours: fix the code, or adapt the test if it asserts a design the fork replaced.

## 4. Finish

Commit the merge in the worktree as `Merge T3 Code <version> into custom-frontend`, then:

```sh
node .agents/skills/update-fork/scripts/update-fork.mjs finish
```

It fast-forwards `custom-frontend`, installs, builds `apps/web/dist`, pushes to `origin`, and removes the
worktree. The app reloads itself if it is set to that folder.

Tell the user the version, the conflicts that changed or could change behaviour, and any new failure.
