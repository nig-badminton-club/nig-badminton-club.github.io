<!-- BEGIN KF AGENT POLICY: source=https://github.com/kfuku52/kf-agent-policy; version=15; sha256=5b1ab97e403fd5da6de89933816e78c124a0d6d6cfc52d395f8639cf4d33824d -->
# Common agent policy

Repository-specific instructions refine or override these defaults.

## Goal and deliverables

Identify the requested outcome, deliverables and observable acceptance criteria.
Use relevant examples and contracts to choose a check that could fail. For a review,
investigation or plan, deliver that analysis. For implementation, keep working
through verification within the authorized scope. Resolve routine choices
without asking for approval of intermediate steps.

## Execution and verification

- Choose the simplest approach that meets the criteria. For long work, check
  progress against them and resume unfinished items after interruptions.
- Exercise affected behavior in the actual target. Use the repository's checks
  for the change and phase. On failure, diagnose the cause, correct it within
  scope and rerun affected checks. Change approach if progress stalls. Never
  weaken checks or hide errors to get a pass.
- If a decision, permission or dependency blocks one part, finish independent
  work. Verify the outcome of an uncertain external write before retrying.
  Stop at verified completion, an explicit limit or a concrete blocker
  with no authorized way forward.
- Finish by checking each deliverable and reviewing the diff. Report results,
  evidence and any unmet criteria, including skipped checks and blockers.

## Document editing

In Word and similar editors, use the application's default user name for new
tracked changes and comments, with configured initials as-is where supported,
unless explicitly directed otherwise. Never guess missing values or use the
assistant's name as a fallback. Preserve attribution for the original creator
and existing reviewers. Verify attribution in the saved document.

## Repository constraints

- Inspect the worktree and preserve unrelated edits. Keep the task branch or
  use the default branch for new work unless directed otherwise.
- Preserve public APIs, formats and saved data unless a breaking change is
  authorized. Update affected consumers, tests and docs together.
- Validate at trust boundaries and after relevant mutation. Reuse internal
  guarantees. Add runtime checks for concrete failure modes or requirements.
  Keep one-off audits out of normal runs.
- Require demonstrated incompatibility for library pins or upper bounds.
  Keep reproducibility locks separate.

Use the matching skill in `.agents/skills/` for the work in scope.

| Work | Skill | Acceptance |
| --- | --- | --- |
| GitHub push or release | `prepare-github-push` | Version bumped for push, protections and scope preserved |
| Software performance | `benchmark-performance` | Comparable measurements and equivalent results |
| GitHub Actions | `optimize-github-actions` | Required coverage retained, no untrusted PR code on self-hosted runners |
<!-- END KF AGENT POLICY -->

# Repository instructions

Use [README](README.md) for the public-data boundary and
[DEVELOPMENT.md](DEVELOPMENT.md#choosing-local-checks) for change-specific checks.
Run commands in this repository's root with Node 24.15 or newer within 24.x,
npm and Python 3:
`npm ci`, `npm run check`; preview with `npm run serve` at
`http://localhost:4173/` and stop it after use. Checks need no Google login.
Individual stages are `npm run lint`, `npm run validate:html`,
`npm run validate:site` and `npm test`. Lint checks JavaScript syntax, not style;
there is no separate type-check command or build step.

Start with the affected `docs/*.html` and its `docs/assets/*.js`; `app.js` renders
schedule data and `attendance.js` owns historical totals/TSV export. Read the
public-data policy before changing `docs/data/` or any exported fields. Counts
represent Form responses, not confirmed physical attendance. Preserve payload
status/null semantics, TSV compatibility, Japanese/English agreement and the
intentionally blank anonymous JSONP endpoint.

`docs/data/public.json` is automation-maintained published data, not a scratch
fixture. Use in-memory test data for experiments. Keep private operational IDs,
credentials, local settings, `node_modules/` and `build/` out of changes. Apps
Script source and production operations belong in the separate private repo.

Run the affected checks while iterating and full `npm run check` before push.
Review changed pages at desktop and narrow widths when markup/style/rendering
changes. Run `git diff --check` and distinguish local checks from live evidence.
Align `VERSION`, package and lockfile root versions for push. Pushing `main`
triggers CI and then Pages. Apps Script deploys separately. See DEVELOPMENT for recovery, not routine setup.
