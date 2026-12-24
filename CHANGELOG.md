# Auth prototype change log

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
