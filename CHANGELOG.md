# Auth prototype change log

## Packages: sessions bought up front (Revision 20)

**A package is 2, 4 or 8 sessions, priced at the sale, lasting three months or open with no expiry. Its money is
recorded once, at the sale; the sessions drawn against it carry no amount, the way the clinic sheet already works.**

- **Packages tab**: PackageID, PatientCode, EmployeeID, Size, Price, PurchasedAt, ExpiresAt, Remaining, Status. A
  session row gained a PackageID column, so a session can say which package paid for it.
- **sellPackage** takes a patient code, a size of 2, 4 or 8, and a price that must be typed (an empty price is
  AMOUNT_REQUIRED, a zero is BAD_PACKAGE). The price is never set by the app. The expiry is the purchase date plus
  three months, worked out on the date itself so a machine's timezone cannot move it; open: true leaves ExpiresAt
  empty, which means no expiry at all. The patient must be one the caller may see.
- **addBooking** accepts a packageId. The session then carries no amount of its own, needs no price, and one session
  is taken off the package in the same locked pass. The package must belong to that patient and that employee, must
  still have sessions left (PACKAGE_EMPTY) and must not have run out (PACKAGE_EXPIRED); anything else answers
  PACKAGE_NOT_FOUND, exactly like a missing one.
- **packages** lists what the caller may see: an employee's own patients' packages, or every package for the admin,
  each with its remaining count, expiry and whether it is still usable.
- **Tests.** 356 checks in 21 groups. Group 21 is new: 11 checks covering the size, the price, the three-month
  expiry, an open package, an unknown size, a blank and a zero price, another employee's patient, a session that
  uses one and carries no amount, a session with no price of its own, an empty package, an expired one, a package
  used by another patient, and the scoping of the list.

## Expenses and the report (Revision 19)

**The centre's spending is a screen of its own, and a report for any period reads the same rows the dashboard does.**

- **`المصروفات` tab** in the app's own sheet, created once by the admin action `setupExpenses`: `ExpenseID`, `Date`,
  `Month`, `Item`, `Category`, `Amount`, `Method`, `Notes`. The nine categories are the ones his own sheet already
  uses: إيجار، مرتبات، مرافق، أدوات ومستلزمات، اشتراكات وبرامج، مواصلات، ملابس، أكل ومشروبات، أخرى. A category
  outside the list is refused, so the month summary can never grow a column nobody agreed on.
- **`addExpense`** validates the date, the category and the amount. An empty amount is refused with `AMOUNT_REQUIRED`
  (the same rule as an empty price on a session), and a zero or negative amount is not an expense. Every write goes
  through Store.gs; nothing else touches the tab.
- **`expenses`** returns one period (default: this month) with the total and the split by category.
- **`report`** returns revenue, the employees' share, the centre's share, the expenses and the net for the same
  period, plus a row per employee and the expenses by category. Revenue is the sum of the payment rows, so it can
  never disagree with the dashboard. The net is the centre's share less the expenses, and it is labelled that way.
- Both screens are admin only: an employee sees «الشاشة دي للمدير بس» and the two tabs stay hidden for him.
- **Tests.** 345 checks in 20 groups. Group 20 is new: 11 checks covering a recorded expense and its month, a blank
  amount, a zero and a negative amount, an unknown category, the period total and split, a row outside the period,
  the report's revenue adding up, the report's expenses matching the expenses screen, a per-employee row, a
  backwards period, and admin-only on all three actions.

## A share change moves the money with it (Revision 18)

**Changing an employee's percentage used to leave every payment already recorded at the old split. Now the
percentage in Staff and the split on that employee's existing payment rows change in the same locked pass.**

- **`setShares`** (admin only) takes `[{employeeId, pct}]`, writes the percentage into Staff, then re-splits every
  payment row of those employees with the same `storeSplit_` the live path uses: `EmployeeShare` is the employee's
  percentage of the amount actually taken, `AdminShare` is the rest, and the two always add back to that amount.
- Only the named employees are touched; everyone else's rows are left exactly as they were. The answer reports, per
  employee, the percentage, the number of payment rows, both sides of the split and whether they add up.
- A percentage outside 0-100, an unknown employee id, or a room that carries its own percentage (a payment row does
  not say which room it came from, so a per-employee recompute would mis-split it) is refused before anything is
  written. Running it twice with the same numbers reports `changed: 0`.
- **Tests.** 334 checks in 19 groups. Group 19 is new: 7 checks covering the re-split, the per-employee answer, the
  untouched neighbour, the second run, a bad percentage, an unknown id, and admin-only.

## Patient codes are plain numbers (Revision 17)

**A patient code is 60, not PT-0060: a plain whole number, no letters, no dashes, no leading zeros. The codes
already in the sheet were migrated in one pass, and every session row that pointed at an old code moved with them.**

- `storePatientNumber_` reads a code as a number and still understands the old `PT-0060` form, so a half-migrated
  sheet or an old row can never point at nothing. `storePatientCode_` writes a number: the sheet holds `60`, not the
  text `'60'`.
- The picker treats a number as a code and nothing else: it matches exactly or returns nothing. Only text is a name
  search. A number no patient has comes back empty instead of being searched as a name.
- **`migratePatientCodes`** (admin only, run once from the editor as `runMigratePatientCodes`) numbers each patient
  by its own row, `1..N`, then rewrites the `PatientCode` column of every employee tab through the old-to-new map. A
  blank row keeps its place. It is safe to run again: a code that already equals its row number is left alone, so a
  second run reports `renamed: 0, relinked: 0`.
- **Tests.** 327 checks in 18 groups. Group 18 is new: 10 checks covering a new patient's plain number, the session
  row carrying that same number, a number search, a number that matches nobody, the old form still resolving, the
  migration moving patients and rows together, a session saved by its new number, the second run, and admin-only.

## A price has to be said (Revision 16)

**An empty price field used to save the session with a real-looking zero. Now it is refused and the screen names the
field; a zero somebody actually typed is still a price and still saves.**

- `storeBookingInput_` refuses a blank price with `PRICE_REQUIRED`: a new session must carry one, and clearing the
  price on an edit is refused too. An edit that does not touch the price keeps the stored one. The number itself is
  unchanged otherwise — `0` is accepted, `-5` is still `BAD_BOOKING`.
- The booking form checks the price before it sends anything, shows «السعر مطلوب — اكتب سعر الجلسة في خانة «السعر
  (ج.م)»، أو 0 لو الجلسة ببلاش.» and puts the cursor back in the field. The same message is used when the backend
  answers `PRICE_REQUIRED`, so the two paths say one thing.
- Nothing is invented: no default price, no copying the patient's last price.
- **Tests.** 317 checks in 17 groups. Group 17 is new: 5 checks covering a blank price on a new session (nothing
  written), a payload with no price at all, a typed zero that saves as zero, clearing the price on an edit, and an
  edit that leaves the price alone.

## Payments: one row per payment, and the split read from the sheet (Revision 15)

**The money is now a record, not a flag. Marking a session paid writes a payment row; undoing it takes the row back
out and leaves the session untouched.**

- `payBooking` records one payment for a session: amount, method, employee, and the split into `EmployeeShare` and
  `AdminShare`. `unpayBooking` removes it and clears the paid flag. Marking a session paid from the edit form runs the
  same path, so the flag and the money can never disagree.
- **The percentage comes from the sheet.** Each employee's own `EmployeeSharePct` in the Staff tab decides the split,
  read on every call with nothing cached; a room may carry its own `EmployeeSharePct` column (optional, empty by
  default) for a room that pays a different share. Paying a session that already has a payment replaces it rather
  than adding a second one.
- **`backfillPayments`** (admin only, run once from the editor as `runBackfillPayments`) writes a payment row for every
  session already marked paid that has none, dated the session's own date. Safe to run twice: a session that has a
  payment is skipped. Sessions with no amount are counted, not paid.
- The day list carries each session's payment (id, amount, date), and a session with more than one payment shows the
  total taken and the date of the last one.
- The screen: a method picker when a session is marked paid, the payment shown on the session, and a «تراجع عن الدفع»
  action.
- **Tests.** 292 checks in 16 groups. Group 16 is new: 16 checks covering the split, a room-level percentage, paying
  twice, undoing, the form path both ways, the dashboard totals following the payments, an employee seeing only their
  share, another employee's session refused, a zero-amount session refused, the payment on the day list, the backfill
  and its second run, and the admin-only rule.

## Bookings: add, edit and the day list (Revision 12)

**Three actions on the same module, and one rule for every write: the employee id comes from the session.**

- `bookings` returns one day for the scope (default today), in time order. `addBooking` appends a row;
  `updateBooking` changes only the fields it is given. All three are in `POLICY` for both roles.
- **No double booking.** Two live bookings cannot share a room at the same minute, and one person cannot be in two
  rooms at once. A cancelled or no-show row does not block the slot. The check runs on the same locked pass that
  writes, so two phones saving at once cannot both win.
- **Input is checked, not assumed.** Date, time, room, client, amount, duration and status are validated in one
  place; a bad value answers `BAD_BOOKING`, a taken slot `BOOKING_CLASH`, another employee's row `NOT_FOUND` (it
  looks exactly like a missing one). An employee's own id is never taken from the browser.
- **Booking ids** are `BK-YYYYMMDD-XXXX`, checked against the ids already in the sheet so one is never reused.
- **Tests.** 271 checks in 15 groups. Group 15 is new: 21 checks covering the forced employee id, an admin booking
  for someone else, a room clash, a person clash, a cancelled row not blocking, each invalid field, the day list and
  its order, an edit landing on the row, an edit refused for another employee's booking, and no store.
- **Not deployed yet.** The test deployment still serves Revision 11; the bookings actions go out with the screen.


## Phase 2 starts: the first two screens, and one module for the data (Revision 11)

**One new action, `dashboard`, and one new file that owns every read and write of application data.**

- **The action.** `dashboard` is in `POLICY` for both roles. The scope comes from the signed-in user, never from the
  payload: an EMPLOYEE gets only rows whose `EmployeeID` is their own, and their money figures are their own share;
  an ADMIN gets the whole place. Authentication and authorization are untouched; the action is one case in `route_`.
- **`backend/Store.gs` is the single module.** Rooms, staff, bookings and money are read only through it, so moving
  to a real database later means rewriting that file and nothing else. It owns its own workbook, named by the Script
  Property `MEEAD_DB_ID`, with four tabs: Staff, Rooms, Bookings, Payments. A missing property, workbook, tab or
  header answers `STORE_NOT_READY`: a configuration fault, never a screen of plausible zeros.
- **Conventions the module enforces.** Dates are `yyyy-mm-dd` text and times `HH:mm` text, so no locale can reorder
  them (a real date or time typed into the sheet is normalized on read); money is EGP; "now" is Africa/Cairo; the
  week starts on Saturday. A booking status that is not SCHEDULED, COMPLETED, CANCELLED or NOSHOW counts as neither
  booked nor completed, so a typo cannot make the day look fuller than it is. Open slots are capacity minus booked
  and completed, never below zero.
- **The screens.** `docs/preview/` holds the sign-in and the dashboard in Arabic RTL: one palette, one type scale,
  Western digits, ج.م, 12-hour times with ص/م, and `assets/data.js` as the one module the front end reads through.
  It points at a separate test deployment, not at the live one.
- **Tests.** 250 checks in 14 groups, all passing. Group 14 is new: 22 checks for the dashboard, including employee
  isolation, an unknown status, an overbooked day, a missing store, a renamed column, a time typed as a fraction of
  a day, and the Saturday week boundary.
- **Proven in the real project, not only in the harness.** Run from the editor against the real workbook and the
  real Script Property, the action returned the shape the tests expect: `capacity 36`, `open 36`, zeroed money and
  an empty `next` list for an empty store, with `today 2026-12-26`, `weekday السبت`.


## Unreleased (branch fix/clients-schema-fault)

**T12 applied to the Clients sheet: a broken configuration is answered as a fault, never as data (Revision 10).**

- **What was wrong.** `clients_` read the Clients_Canary sheet leniently. The note for r6 said a Clients sheet that
  is missing or has no header row answers `USER_CONFIG_ERROR`, but only the missing-sheet case was implemented.
  Measured against r9 in the harness, three broken configurations answered `ok: true`:
  - an empty Clients sheet returned an empty client list, so an employee saw "no clients" instead of a fault;
  - a sheet whose columns had been renamed returned `[{}]` from `allClients` and `NOT_FOUND` from `getClient`,
    which cannot be told apart from real data;
  - a row missing its last cell returned the literal name `"undefined"`.
- **What it does now.** The sheet is held to the same rule as the Users sheet: no header row, a missing
  `ClientID` / `EmployeeID` / `Name` column, a row shorter than the header, or a non-blank row with no `ClientID`
  answers `USER_CONFIG_ERROR`. Columns are matched by name, so extra columns and a different column order still
  work, and fully blank rows are skipped the way they are in Users.
- **Why fail closed.** All three of those answers were plausible: an empty list, a not-found client, and a client
  whose name is the word "undefined". T12 is about exactly this - a configuration fault must never be answered as
  a normal answer, because the person reading it cannot tell the difference.
- **T15, two more boundaries.** A token with no `exp` claim and a token whose `exp` is not a number are both
  `INVALID_TOKEN`, proved through `doPost`: the verifier refuses instead of reading a missing expiry as "never
  expires".
- **T12, one more boundary.** An empty roster (the header row and nothing else) is `NOT_AUTHORIZED`, not
  `USER_CONFIG_ERROR`: an empty user list is not a broken sheet, and the two answers must not swap in either
  direction.
- **Tests.** 228 checks in 13 groups. Group 13 is new (11 checks) and covers each Clients fault above, the valid
  sheet, the extra-column case and the blank-row case.
- **Deployment note.** `CODE_VERSION` is now `auth-spike-r10`, sha256
  `18c408334623fa676f23164b1d34fcfbf4d359ecabfc2ddeb80bcb7ef7d9e68f`. The live deployment keeps serving
  `auth-spike-r4`; pasting the file and redeploying is the owner's decision. One thing to know before that paste:
  if the real Clients_Canary sheet does not carry the three documented columns, r10 answers `USER_CONFIG_ERROR`
  where r4 answered an empty list. `setupSpike` writes the exact schema.

## Unreleased (branch fix/v01-local-token-verification)

**V-01: the ID token is verified inside the script, so no request spends Google's quota (Revision 7).**

- **What was wrong.** Every authenticated request called Google's tokeninfo endpoint. That call is the script's
  only use of URL Fetch, capped at 20,000 calls a day, and the cache key is a hash of the token, so an
  unauthenticated caller sending unique garbage tokens could spend the whole day's quota and lock everyone out.
- **What it does now.** The token's RS256 signature is checked in the script against Google's published keys
  (`https://www.googleapis.com/oauth2/v3/certs`), fetched once and cached for up to six hours. The only outbound
  call left is a key refresh, at most a few times a day, and it happens whether or not anyone is attacking.
- **No library was vendored.** Apps Script has no RSA primitive, so the verifier is a small RSASSA-PKCS1-v1_5
  check built on BigInt, with SHA-256 from `Utilities.computeDigest`. It is about 40 lines and can be read in one
  sitting, which is not true of a 340 KB crypto bundle in a project this size.
- **Rejections are cheap and sticky.** `alg` must be RS256 (so `none` and HS256 are refused), `kid` must match a
  published key, and a token that fails is remembered for 60 seconds: repeating the same bad request costs one
  cache read and never reaches the verifier.
- **Failing closed, honestly.** If Google's keys are unreachable and none are cached, the answer is
  `AUTH_UNAVAILABLE`, not `INVALID_TOKEN`: the caller's token is not at fault and the difference matters when
  reading logs.
- **Measured, not guessed.** Live, before: a request with a tampered token took 1,513 ms and one with no token
  1,173 ms, so the tokeninfo round trip cost roughly 0.34 s of every authenticated request. After: the local
  check takes 0.29 ms per token in the harness, and the only outbound call is the cached key fetch. Timing marks
  now print `verify=`, `authz=` and `total=` per request in the Apps Script log, so the next change is measured
  the same way.
- **Tests.** 212 checks in 12 groups. Group 12 signs real tokens with a real RSA key pair and covers: a valid
  token, a token signed by another key, a tampered signature, `alg: none`, `alg: HS256`, an unknown `kid`, a
  missing `kid`, a malformed token, keys unreachable with nothing cached, an empty key set, cached keys still
  working while Google is down, one key fetch for many requests, one verification for a repeated bad token, and
  that the backend source contains no tokeninfo call at all.

**Authorization cache: an edit to the Users sheet lands within 10 seconds (Revision 8).**

- `authorize_` now reuses a successful authorization for at most 10 seconds (`AUTHZ_TTL_SECONDS`), keyed by the
  Google `sub` plus the email, so a normal request skips the sheet read and the script lock entirely.
- **The guarantee is 10 seconds, not "immediately".** An edit to a role, an EmployeeID, a suspension or a deleted
  row takes effect within 10 seconds. That includes a configuration fault: while a cached authorization is valid
  the sheet is not read, so a duplicate row added mid-window is reported when the window closes.
- Only successful authorizations are cached. Errors are never stored, so once the window closes a fault keeps
  being reported on every request.
- The expiry is stored inside the cached entry and checked on read, so the window holds even if the cache keeps
  the entry longer than asked.
- **Manual tests are affected.** In the guide, T10, T12 and T13 edit the Users sheet and click again; each of
  those now needs a pause of about ten seconds between the edit and the click, or the click will legitimately
  still see the previous authorization. T11 (EmploymentStatus) and T14 are unaffected.
- New tests: the window expires and the sheet is re-read; inside the window the previous answer stands; a
  configuration fault is reported as soon as the window closes and is never cached itself.

**Response note corrected (Revision 9).**

- The `note` field next to `activeUserEmail` said "Empty = Apps Script cannot identify this caller natively".
  That was wrong, and it is the same wording that produced the T18 conclusion. What is true, measured:
  a top-level navigation in a signed-in browser returns the caller's address, while a cross-origin `fetch()`
  from another site always returns an empty string. So the field is evidence only for a page load, and it can
  never be the authorization input.
- `CODE_VERSION` is `auth-spike-r9`, sha256
  `72813391ab8aff090faec665e535484c79cac15ccd075d4200dcb4e8a8724175`.

**Deployment note (superseded):** `CODE_VERSION` was `auth-spike-r8`, sha256
`d178e9b3eeee91b936f6f827c0f714be0f12c40f0e2fb9e743f35533f40560a9`, and it supersedes r7 below. The live
deployment keeps serving `auth-spike-r4` until Code.gs is pasted into the editor and redeployed.

**Revision 7 deployment note (superseded by r8):** `CODE_VERSION` was `auth-spike-r7`, sha256
`0ed5be245c9435cf3b6a5345bf9ad19f98addcacec10eeca1bacd5b62e8a9a48`. The live deployment keeps serving
`auth-spike-r4` until Code.gs is pasted into the editor and redeployed, which is a separate, explicit step.

## Unreleased (branch fix/p0-structure-and-version-guard)

Two P0 fixes plus one correctness fix found by running the deployed endpoint.

- **Repository layout.** `Code (2).gs` moved to `backend/Code.gs` byte for byte (sha256 unchanged at the time of the move: `9977b168085860069704eea2bd51015a5a27e8ef67e46f4092b186dce82303cb`), `test/logic-test.js` moved to `tests/logic-test.js`, and the setup guide moved to `guides/`. The documented command `node tests/logic-test.js` now runs from the repository root. `docs/` is untouched, so GitHub Pages keeps publishing the live login page from `/docs`.
- **Version guard in the test harness.** `tests/logic-test.js` used to print the sha256 of `backend/Code.gs` without comparing it, so a modified backend still reported "177 passed". It now asserts that the sha256 equals `7a7dc6a1c3598c0270b7128945032e67083b4e4c0c4d29ade68e82001969e2eb` and that `CODE_VERSION` is `auth-spike-r5`. If either differs, the run stops before any test executes, prints expected against actual, and exits 1.
- **Expired tokens are reported as INVALID_TOKEN (Revision 5).** Google's tokeninfo answers HTTP 400 with `error=invalid_token` for an expired token, the same answer it gives for a revoked one, so the backend cannot tell the two apart. The `TOKEN_EXPIRED` path was unreachable and is gone; the local expiry check stays as defence in depth and reports `INVALID_TOKEN` too. One authentication failure code means one client behaviour: re-authenticate. The harness now models Google's real 400 instead of a 200 carrying a past expiry, and asserts both paths.
- **Phase 1B closeout: T12, T15 and the B2 retest are tests now, and one crash is fixed (Revision 6).**
  - A `Users` sheet with no header row made `authorize_` read `rows[0]` of an empty array and throw, which `doPost` reported as `SERVER_ERROR`; a missing `Clients_Canary` sheet did the same inside `clients_`. Both are configuration faults, so both now answer `USER_CONFIG_ERROR`, the code the guide already promises for a sheet that is not the approved schema. Nothing is authorized either way; the change makes the answer honest and stops the crash.
  - **T12** is now proved both ways: deleting the signed-in row answers `NOT_AUTHORIZED` (not `USER_CONFIG_ERROR`) with no data, the other users keep working, and re-adding the row lets the email bind the `GoogleSub` again; while a duplicate, a missing column, a headerless sheet or a missing sheet stays `USER_CONFIG_ERROR`. The two answers never swap.
  - **T15** is tested instead of claimed: the harness can move the clock, so an expired replay is refused with `INVALID_TOKEN`, and an identity already in the 5-minute cache is not served past its token's `exp`, which is the only way a cached login could outlive the token.
  - **B2** is proved end to end: cleared `GoogleSub` plus a typo in the email answers `NOT_AUTHORIZED`, nothing is written to the row, the refusal repeats, and fixing the email lets the same token bind and work, which shows the typo was the cause.
  - The suite is 197 checks in 11 groups. What these tests cannot cover is the real Google round trip: the manual tests T1-T18, B1-B3 still need the two Gmail accounts, and T18 needs a second deployment, which needs the owner's approval.

**Deployment note:** this branch changes `backend/Code.gs`, so `CODE_VERSION` is now `auth-spike-r6` and its sha256 is `66249578d2c40b961a0132c90b48c9eb713f7d1b3450d5f1943eb96534c33b23`. The Apps Script deployment keeps serving `auth-spike-r4` until Code.gs is pasted into the editor and redeployed. That is expected, and the GET probe reports the version it is actually running.

## Revision 4 (CODE_VERSION auth-spike-r4)
- One schema everywhere: `USERS_HEADERS` in Code.gs = Email, GoogleSub, Role, EmployeeID, EmploymentStatus, AccessStatus. Setup, authorization and test fixtures all use it. The old `Status` column is refused (USER_CONFIG_ERROR).
- Strict roles: only ADMIN and EMPLOYEE; everything else ROLE_INVALID before routing. Router refuses unknown roles again (second layer). getClient has explicit allow rules.
- Duplicate Email or GoogleSub anywhere in Users: USER_CONFIG_ERROR (fail closed, never "first match wins"). Matched row needs a valid Email, an exact Role, and for EMPLOYEE a non-empty EmployeeID.
- Option A is the default: AccessStatus is ignored. Option B (suspension) is dormant and runs only if Script Property ENABLE_ACCESS_STATUS is exactly `true`. EmploymentStatus is never read or returned.
- Request validation: null/array/number/string/empty/missing body or missing/non-string action -> BAD_REQUEST; payload normalized to a plain object (unsafe keys dropped); unknown action -> UNKNOWN_ACTION.
- Identity is the Google `sub`; email only binds a new account once (unchanged from revision 3).
- tests/logic-test.js: 177 isolated checks in 10 groups; one failing check cannot crash the run; refuses to run against an outdated Code.gs; prints the Code.gs sha256.
- Folder `frontend/` renamed `docs/`. Guide delivered as PDF in `guides/`.

## Revision 3
- Identity by Google `sub`; suspension removed; EmploymentStatus never returned; token validation documented.

## Revision 2
- Exact role validation, default-deny policy table, explicit getClient rules, blank EmployeeID refused, duplicate rows refused, BAD_REQUEST handling.

## Revision 1
- First prototype (single Status column).
