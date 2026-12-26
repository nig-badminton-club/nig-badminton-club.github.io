# Development and Pages delivery

Use Node 24 (`.node-version`), npm and Python 3. After `npm ci`, `npm run check`
runs all public JavaScript syntax checks, HTML validation, static file/data/link
checks, the private-data pattern scan, jsdom/axe rendering tests and Pages
recovery tests. This is the same command CI runs. No Google credentials are
needed. The public `scripts/` directory now holds only these development tools;
Apps Script source and deployment bindings remain in the private operations repo.

The check entrypoint runs JavaScript syntax, HTML validation, static validation
and the test stage concurrently. It waits for every stage and returns failure
if any stage fails, retaining all diagnostics. The test stage includes Node
behavior/recovery tests and Python public-data/link validation tests. Python
bytecode output is disabled so the tests leave no cache files in the checkout.

`VERSION`, `package.json` and `package-lock.json` must share the release version.
The 0.1.3 update also replaces the affected transitive URI parser with compatible
`fast-uri` 3.1.6. It is a validation dependency, not browser code shipped in `docs`.

`ci.yml` validates each commit once. After the checks pass on `main` outside a
pull request, the validation job uploads that checkout's `docs` with one-day
artifact retention. The reusable `pages.yml` publishes the artifact named by
the successful validation job, so the deploy job needs no checkout or build.
Artifact names include the validation attempt, allowing a deploy-only rerun to
reuse the original artifact while a full rerun uploads a distinct one.
Superseded CI runs are cancelled.

An upload can succeed before its artifact is visible to the deployment service.
The deploy job checks the current run for its named, unexpired artifact
immediately and retries after 1, 2, 4, and 8 seconds when needed. If the lookup
still fails, the workflow fails and the normal recovery path can dispatch CI
again. Use a full CI run if the original artifact has expired.

For an authorized manual delivery, dispatch **CI** on `main`:

```sh
gh workflow run ci.yml --ref main
```

Recovery listens for unsuccessful CI completion on the trusted repository's
`main` and retains a six-hourly check for missed push events, plus manual dispatch.
It uses only the default-branch API helper, not the failed run's checkout. It
does not install or execute pull-request dependencies with its write token.

The helper checks only the current head's runs. It skips a successful or active
run, caps recovery dispatches at three per head, and verifies the head again
before dispatch. A recovery attempt reruns CI, so validation is never bypassed.
Inspect Actions after the cap is reached; do not raise it to mask a code failure.
Tests execute the actual shell helper with a fake GitHub CLI for success, active
runs, failed/missing runs, API errors, the retry cap and head advancement.

The schedule retains cancellation and tentative-state text after the fourth
practice, including accessible text in the compact date list. Public payload
fields are unchanged. The operations repository owns historical attendance
snapshots; deploying this static site does not deploy or migrate that system.

## Choosing local checks

The 0.1.16 browser scripts share `assets/public-data.js` for loading, validation
and safe links. JSONP calls have distinct callbacks, retain timeout cleanup and
fall back only on transport failure. Successful malformed responses still fail
validation. About skips schedule filtering/sorting and practice-date formatter
creation; its photograph reserves its dimensions and loads lazily. Chart hover
work runs at most once per animation frame, uses the latest pointer position and
keeps tooltip DOM when the selected point is unchanged. Details taller than the
canvas appear between it and the caption. Taps select immediately unless these
details are open, when selection waits for a click so a swipe can scroll the page.
Rendering tests cover these paths, cancellation text, TSV output and unsafe links.
These changes have no payload, participant-rule or endpoint configuration change.

Run from this repository's root. Confirm `node --version` is v24.15 or newer within 24.x and
`python3 --version` succeeds, then `npm ci`. `.node-version` is a selection file,
not an automatic runtime switch. The locked jsdom requires at least Node 24.15
on the 24.x line. Installation needs the npm registry; checks use local fixtures
and mocked fetch/GitHub CLI, with no Google credentials.

| Change | Focused command while iterating |
| --- | --- |
| Browser JavaScript, rendering, schedule or attendance/export data | `npm run lint` then `node --test tests/site.test.mjs` |
| HTML, links, config or public JSON | `npm run validate:html` then `npm run validate:site`; also rendering tests for displayed data |
| Pages recovery helper or delivery wiring | `node --test tests/recovery.test.mjs` |
| Static validation or the check entrypoint | `python3 -B -m unittest discover -s tests -p '*_test.py'` and `node --test tests/check.test.mjs` |
| Styles, bilingual prose, analytics or other browser configuration | Static checks plus direct review of the affected page/configuration; tests do not establish prose accuracy or analytics delivery |

Use `npm run check` before push, including development-document changes because
the private-data scan reads those too. Success means exit 0 with no failed tests
or validation errors. There is no separate type checker. Recovery tests create
and remove temporary fake CLI fixtures; running `scripts/recover_pages.sh`
directly is an external GitHub action, not a local test.

For page changes, `npm run serve` serves `docs/` at `http://localhost:4173/`.
Check desktop and narrow layouts, then stop the server with Ctrl-C. Browser
preview may load configured third-party resources; it is separate from the local
mock suite. Do not modify automation-maintained `docs/data/public.json` just to
simulate a state: rendering tests accept in-memory fixtures.

### Optional browser checklist

For page edits, use the preview above to catch layout and keyboard issues
jsdom can miss. To test offline, block third-party requests and intercept
`data/public.json` with an in-memory request fixture. No live edits are needed.

- Check 320px, 375px and desktop (1280px) widths at 100% and 200% text size.
  In the console, set `document.documentElement.style.fontSize = "200%"`
  and restore the default with `document.documentElement.style.fontSize = ""`.
- At each size, check for clipped text. In the console,
  `document.documentElement.scrollWidth > document.documentElement.clientWidth`
  should return `false` even when a table scrolls inside its wrapper.
- Check for visible focus as you Tab to the officers table wrapper on
  `about.html` at 320px. ArrowRight should scroll only the table horizontally.
- In the fixture, give a past cancellation a long `publicNote` (try
  `"Closed. ".repeat(200)`). Hover or tap its × on `attendance.html`. Oversized
  details should appear in full between canvas and caption and close on Escape.

## Public data loading and TSV output

The browser reads `docs/data/config.js`. With the intentionally blank
`NIG_BADMINTON_PUBLIC_JSONP_URL`, it fetches `data/public.json` relative to the
page with `cache: "no-cache"`. The browser revalidates on each load and can reuse
the response body when the server reports it unchanged. The static fetch has a
10-second timeout that includes reading the response body. After a load failure,
select **Retry / 再試行** to reload the page. There is no automatic retry.

A configured JSONP URL is tried first. A load error or five-second timeout
falls back to the committed JSON. There is no
server-side environment-variable or CLI override and no local build/cache to
regenerate. Use the HTTP preview rather than opening HTML via `file:`.
The schedule, About, attendance and membership pages use the same loading order
and reject unsuccessful HTTP responses before rendering their JSON bodies.
Keep the versioned URLs for `public-data.js` and `app.js` in sync between
`index.html` and `about.html` when either script changes.

On About, Retry reloads the published data. It cannot refresh the member counts
at the source. A pending count has no snapshot yet. If the latest update failed
(`unavailable`), About labels any retained counts as previous values and shows
`lastSuccessAt` in Japan time.

The schedule temporarily displays the four-member rule for older summaries
that counted guests. Remove that translation once the publisher and published
data both use the new rule.

The entire JSON file is public, including values the schedule hides.
`npm run validate:site` rejects duplicate keys within any object (including
equivalent JSON escapes) and unquoted `NaN`, `Infinity` and `-Infinity` before
checking fields. Test these cases through the CLI with temporary raw JSON
fixtures. Serializing a dictionary would erase duplicates.

Session fields `time`, `location`, `reservationTime`, `reservationStatus` and
`publicNote` are optional. When present, they must be strings. Empty strings,
free text such as `TBD` and bilingual notes are valid.

Static validation checks `membership.formUrl` and every `sessions[].formUrl`,
even when the schedule hides the link. Both fields may be omitted or set to
`""`, except that manual sessions require `""`. Otherwise use an HTTP(S) URL
with a dotted domain name and no credentials. Google Forms respondent links
end in `d/e/<id>/viewform` or `d/<id>/viewform`. The `/forms/` segment is
required on `docs.google.com` and optional on `forms.google.com`. An account
or domain prefix may appear on either side of that segment. Short links from
`forms.gle` and `goo.gl/forms/` are supported. The check rejects individual
response edits and key-pickup confirmations in queries and fragments. It runs
offline and cannot verify the destination of an opaque redirect.

Static validation limits `keyPickupStatus` to the aggregate states recognized by
`keyPickupStatusBlock` in `app.js` (`confirmed`, `pending`, `awaiting-assignment`,
`unassigned`, `not-required`). The field may also be absent, empty or null.
Keep assignee details, confirmation times, links and tokens private. Session
errors use zero-based array indexes so logs do not expose session IDs.

Open pages use the loaded snapshot until reloaded. At 17:00 JST on the Thursday
on or before the practice date, Next Practice and the schedule card display
`changes-open` for a non-cancelled weekly session published as `open`. They
reuse the published form link if available. With a usable link, Next Practice
asks members to submit changes before the JST cutoff if practice goes ahead.
It uses the watcher's cutoff, or the 30-minute rule if the start time is
unknown. The card explains that late signups do not count toward the four-member
minimum or qualify for automatic roles. Closure takes precedence for both
`open` and `changes-open` starting 30 minutes before practice. The clock never
decides whether practice goes ahead or changes the published counts.

The schedule advances Next Practice at the end and keeps today's cards until
midnight in Tokyo. Both the schedule and attendance history roll over at Tokyo
midnight and catch up when a suspended tab returns.
The freshness warning appears once the snapshot is older than seven days plus
15 minutes. To check rollover with a viewer still on the previous calendar day,
run `TZ=America/Los_Angeles node --test tests/site.test.mjs`.

`attendance.html` derives its chart, records table and download from `sessions`: valid
`YYYY-MM-DD` dates strictly before today in Asia/Tokyo, non-`cancelled` status,
and finite numeric `attendingCount` are required. Today and future dates are
excluded; a null/missing attendance count is unavailable, not zero. Missing or
non-numeric `guestCount` is rendered as zero; negative numeric counts are
clamped to zero by the consumer. This is display behavior, not a substitute for
validating source data.

Hovering or tapping a dot compares the practices whose circles overlap that
dot, without shifting their dates or totals. The tooltip shows up to four
breakdowns, closest first and newest first for ties, and points to Recorded
practices for the rest. Escape dismisses the tooltip even before a queued
hover renders.

Optional `noPracticeWeeks` records use only `weekStart` (Monday), `weekEnd`
(Sunday), and `reason: "no-reservation"`. The operations publisher records these
from successful reservation syncs. The attendance page shows current and past
confirmed weeks as squares and week ranges in the breaks table. Cancellations
and reservation-free weeks share one chart bar per calendar year. Overlapping
marks show their nearby dates and reasons together in the tooltip, keeping each
mark at its actual date. It does not
infer missing weeks, count them as zero participants, or add them to the TSV.
An actual session in the same week takes precedence over a no-practice record.

The download is generated in the browser as `nig-badminton-attendance.tsv`;
the browser chooses its destination and handles repeat-download filenames.
No TSV is written into the repository by `serve` or `check`. It is UTF-8 with
a BOM, tab separators and CRLF line endings, ordered by ascending date:

| Column | Meaning |
| --- | --- |
| `date` | Practice date, `YYYY-MM-DD` |
| `attending_count` | Members whose Form response indicates attendance, people |
| `guest_count` | Registered guests, people |
| `total_participants` | Sum of the preceding two counts, people |

These are planned participation counts, not confirmed physical attendance or
unique people across multiple practices. The chart caption links to the records
heading. The table shows the latest 20 qualifying practices by default, newest
first. When more qualify, a button switches between all records and the latest
20 without moving keyboard focus. Tokyo midnight refreshes keep the selected
view. The chart and TSV always include all qualifying records. The download
is disabled when no records qualify.

Recorded past sessions with `status` or `responseStatus` equal to `cancelled`
are shown separately: year-specific × marks below the participant chart, with
hover/tap details, and a complete reverse-chronological cancellation table.
Valid dates strictly before today in Asia/Tokyo are required; counts may be null.
`publicNote` supplies the public reason/notices; blank notes display
"Reason not recorded / 理由未記録". Cancellation-only years remain visible.
Cancelled sessions do not become zero-person data points or enter the attendance
TSV. Dates absent from `sessions` are not inferred to be cancellations.

## Test review policy

Keep tests for plausible user-visible failures, not a target count or coverage
percentage. The September 2026 review covered all three test files:

- `site.test.mjs` retains dynamic schedule states, date/list boundaries, form
  availability, private-data exclusion, injection prevention, stale-data warnings,
  attendance totals/exports and structural accessibility. Date and key-pickup
  assertions share existing rendering scenarios instead of opening extra DOMs.
- `recovery.test.mjs` retains the actual shell helper's dispatch decisions,
  independent error/branch/rerun boundaries and the same-commit validation gate.
- `workflows.test.mjs` was removed: runner choice and a fixed timeout are deployment
  preferences rather than evidence that recovery works.

Static prose, analytics attributes/tag IDs, search-verification text and chart
source spelling are no longer frozen by tests. This accepts loss of those
configuration/copy smoke checks; the deleted analytics tests never checked event
emission. Review such changes directly. HTML, local links and private-data patterns
are checked by `npm run check`; the duplicate private-sheet URL assertion was
removed from the HTML test. Accessibility checks remain despite their higher cost
because malformed rendered page structure can prevent actual use.

The 2026-10-26 review tests HTTP rejection and JSONP success/error/timeout fallback
once at the shared loader boundary. Each consuming page still has a rendering
test for load/validation errors. Concurrent callbacks, malformed successful
responses and cleanup remain covered. Formatter allocation and date-property
read counts on About are implementation choices and no longer have a test.
The cancellation guidance copy test is also removed; mixed schedule fixtures
retain cancellation states, unavailable forms and key-pickup behavior. Review
wording directly. These reductions preserve input validation, injection/privacy
checks, all accessibility scans and every Pages recovery scenario.

The October 2026 follow-up retains accessibility scans on all four rendered
pages and every recovery-shell scenario in the default suite. Fake GitHub CLI
responses use Bash and prewritten JSON while the real recovery shell and jq
filters still execute. Rendering fixtures observe the DOM update instead of
waiting 20 ms on every page; missing rendering fails after a bounded timeout.
The fee-copy test was merged into the existing injection scenario, which now
checks that dynamic policy text is displayed safely. No suite is skipped.

Measured on macOS with Node v24.19.0 on 2026-10-09, against `2e48bb5`, running
`node --test --test-reporter=tap tests/*.test.mjs` three times before and after,
with no concurrent repository tests or builds: median full-suite wall time fell
from 2.34 s to 1.85 s (21%). The respective trial ranges were 2.25–2.52 s and
1.78–2.18 s. All tests passed (30 before, 29 after consolidation); these local
timings do not include dependency installation or predict CI runner timings.

The 2026-10-13 audit expands structural accessibility scans to all eight club
pages. Response states, reservation details, privacy and the four-card boundary
share one mixed schedule fixture; all earlier assertions remain. Each scan
uses an independent DOM and closes it immediately. Real browser checks also
cover color contrast, which jsdom cannot establish. Static validation now
checks calendar dates, unique session IDs, numeric/null count semantics,
cancellation consistency, approved session fields and internal anchors.

Measured on macOS with Node v24.19.0, using the same 33 Node tests, five Python
tests, locked dependencies and validation stages, with one warmup and three
timed runs per candidate and no concurrent repository tests/builds: changing
`npm run check` from sequential stages to `scripts/check.mjs` reduced median
wall time from 5.674 s to 2.642 s (53%). Ranges were 5.066–5.976 s and
2.564–2.702 s. Peak RSS stayed about 446 MiB. Reproduce the sequential workload
with `npm run lint && npm run validate:html && npm run validate:site && npm test`,
and compare with `npm run check`. All checks remain mandatory; these local
measurements exclude installation and do not predict CI runner timings.

## 2026-10-15 efficiency review

The review covered public-data loading, schedule and attendance rendering,
chart/export work, styles/assets, membership/admin links, validation, tests and
Pages recovery. Schedule dates now share one Japanese `Intl.DateTimeFormat` per
page instead of constructing one for the next practice and every displayed date.
For 52 upcoming dates that reduces practice-date formatter constructions from
53 to one. Tokyo timezone, labels, cancellation states, payload fields, loading
order and downloads are unchanged. Script query versions were updated on both
pages that load `app.js`.

The public-data pattern scan now prunes `.git`, `node_modules` and `build` before
descending into them. The same source files and patterns remain covered, with
real-entrypoint fixtures for nested excluded trees and hidden source files.
Data/link validation, every accessibility scan and all recovery cases still run.

Reproduce the date-formatting comparison from this root with Node 24:

```sh
node --expose-gc scripts/benchmark_schedule.mjs
```

The default baseline is `5fa30a77144e1e82fceafd7c9790f8b8a34852bb`; an optional
first argument selects another locally available commit containing `app.js`.
The benchmark extracts the actual date-formatting code from both candidates,
includes formatter initialization per page, warms both paths and alternates five
trials of 20 simulated pages. Values below are per-page CPU medians for the next
practice plus every upcoming date. Each trial compares formatted strings; complete
jsdom-generated schedule HTML also matches for every fixture.

Measured on macOS arm64 with Node v24.19.0 and the locked dependencies, on
2026-10-15, with benchmarks run serially without repository checks/builds:

| Upcoming dates | Previous formatting median | Reused formatter median |
| --- | ---: | ---: |
| 12 | 0.787 ms | 0.272 ms |
| 52 | 3.173 ms | 0.126 ms |
| 260 | 33.767 ms | 1.526 ms |

The largest fixture ranged from 12.10–54.03 ms before and 0.32–2.48 ms after.
These measure date formatting only. Full-page jsdom rendering was noisy, so no
overall page-load speedup is claimed. Network, browser layout and DOM setup are
excluded. Optional explicit GC runs between batches outside the timed workload;
whole-process peak RSS was 362.3 MiB across compatibility checks and both paths,
not a comparison of browser memory use.

For the static validator, keep the same installed dependencies and working tree:

```sh
git show 5fa30a77144e1e82fceafd7c9790f8b8a34852bb:scripts/validate_site.py > /tmp/nig-site-validation-before.py
python3 /tmp/nig-site-validation-before.py
python3 scripts/validate_site.py
```

With Python 3.9.6, one warmup per path and five alternating subprocess timings,
median validation time fell from 313.99 ms to 130.64 ms (58%); ranges were
270–627 ms and 107–172 ms. Exit status and output matched. Peak child RSS across
the comparisons was 19.9 MiB, not a per-path memory measurement. Installation and
whole-suite time are excluded. Local browser review of schedule and about pages
at 1280×900 and 390×844 found matching dates/member counts, no horizontal overflow
and no JavaScript console errors.

## Documentation changes

Keep the Japanese and English explanations aligned with the deployed behavior.
The role page is the participant-facing reference for selection order, workload
points, newcomer grace and manual exceptions. Review it together with the
workflow page whenever deadlines or replacement instructions change. The
private operations repository owns the corresponding implementation and Form,
email and admin-console text.

The privacy page must describe the actual use of responses and private member
records, as well as current and retained historical public aggregates. Keep the
README's public-data policy aligned with it. Do not add private diagnostics or
operational identifiers to public documentation.

Run `npm run check`, verify internal links and view affected pages at desktop
and narrow widths before pushing. Existing checks catch markup, data and
rendering problems; they do not prove that prose matches the business rules.

## Initial site setup reference

The current organization site is already configured. The following is only a
reference for recreating a site, not a routine deployment sequence:

1. An organization root site uses a repository named
   `nig-badminton-club.github.io` under the `nig-badminton-club` organization.
2. Push the site source and workflows to the default branch.
3. Select GitHub Actions as the GitHub Pages source in repository settings.
4. Confirm successful CI and Pages delivery at the organization site URL.

A different repository name produces a project-site URL with a repository path,
so check URL and asset handling before using that layout. Do not change the
existing repository's Pages configuration as part of ordinary maintenance.
