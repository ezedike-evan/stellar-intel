# Working standard

**Last reviewed:** 2026-11-29

How work gets into Stellar Intel. It applies to maintainers, contributors and
coding agents alike. [CONTRIBUTING.md](../CONTRIBUTING.md) covers setup and code
style; this file covers what has to be true before something merges or ships.

## Branches

| Branch | What it is   | How it changes                        |
| ------ | ------------ | ------------------------------------- |
| `dev`  | Integration  | Pull requests only                    |
| `main` | What is live | Fast-forwarded to `dev`, nothing else |

Vercel builds `main` and nothing else. There are no preview deployments.

To release, with `dev` green:

```bash
git fetch origin
git push origin origin/dev:main
```

Release when there is something users should have, and at least daily while the
anchor health ledger has changed: the live site reads the ledger from `main`.

## The rules

1. **One issue, one pull request.** A single `Closes #N`, and the whole issue. A
   partial slice does not close it.
2. **Green before merge.** If `dev` or `main` goes red, merging stops until it is
   green again. A flaky test is a bug to fix, not a run to repeat.
3. **Browser tests run before the merge.** The `E2E` check must pass on the pull
   request.
4. **A test must point at the thing it names.** Scope locators to the table,
   dialog or form under test. See the failing case before trusting the passing one.
5. **Merging is not releasing.** Releases are deliberate, and batched.
6. **Unfinished features stay behind a flag that is off by default.**
7. **No new roadmap wave until the current wave's gate is measured** and met, or
   the gate is changed in writing.
8. **Docs claim only what is live.** Regenerate `llms-full` and OpenAPI in the
   same pull request that changes their sources.
9. **Every outside pull request is checked before its code runs:** no hidden or
   unrelated code, no undisclosed changes to endpoints or account addresses, and
   the commits belong to the person who opened it.
10. **Say what was verified.** A pull request states what was run and what was not.

## Done means

- The issue's acceptance criteria are met.
- Tests cover the change and its failure cases.
- Checks are green on the pull request, including `E2E`.
- A user-visible change was looked at in a browser.
