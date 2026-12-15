# GitHub Issues

Track custom frontend specs and tickets exclusively in [curtismoncoq/t3code](https://github.com/curtismoncoq/t3code/issues).
Pass `--repo curtismoncoq/t3code` to every `gh issue` command so the CLI always targets the fork.

- Publish a spec or ticket with `gh issue create --repo curtismoncoq/t3code --title "..." --body-file -`. Supply the body on stdin.
- Fetch a ticket with `gh issue view NUMBER --repo curtismoncoq/t3code --json number,title,body,labels,comments,state`.
- Find open work with `gh issue list --repo curtismoncoq/t3code --state open`. Filter by [triage label](triage-labels.md) when appropriate.
- Use `gh issue edit`, `gh issue comment` and `gh issue close` with the same explicit repository.

**PRs as a request surface: no.**
