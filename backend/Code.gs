/**
 * AUTH SPIKE - Option C backend (Google Apps Script, bound to the test spreadsheet).  Revision 11.
 *
 * Deploy as web app: Execute as = Me, Who has access = Anyone.
 * Required Script Property: GOOGLE_CLIENT_ID  (your OAuth Web client ID).
 * Optional Script Property : ENABLE_ACCESS_STATUS = true  -> Option B (NOT approved yet). Leave it UNSET.
 *
 * USERS SHEET SCHEMA (single source of truth: USERS_HEADERS below; setup, authorization and tests all use it)
 *   Email | GoogleSub | Role | EmployeeID | EmploymentStatus | AccessStatus
 *   There is no generic "Status" column. A sheet that still has one is refused (USER_CONFIG_ERROR).
 *
 * IDENTITY MODEL
 *   - Primary identity is Google's stable account ID (the token's "sub"). Users are looked up by GoogleSub.
 *   - Email is used ONLY once, to bind a new account: the first time a verified token arrives whose email matches
 *     a Users row that has no GoogleSub yet, that row is bound to the token's sub. After that, email is never
 *     used to find the user.
 *   - Role and EmployeeID come ONLY from the Users sheet. Nothing the browser sends is trusted for identity.
 *
 * TOKEN VALIDATION
 *   The ID token's signature is verified IN THIS SCRIPT against Google's published keys (JWKS), cached for up to
 *   6 hours. There is no per-request call to Google, so an unauthenticated caller cannot spend the script's daily
 *   URL Fetch quota: the only outbound call left is a key refresh, at most a few times a day. Rejected tokens are
 *   remembered for 60 seconds, so a flood of the same bad token costs one cache read instead of a verification.
 *   After the signature: issuer is Google, audience equals our OAuth client ID, email_verified is true, sub and
 *   email are present, and the token is not expired. Authorization is re-read from the sheet at most every
 *   10 seconds (AUTHZ_TTL_SECONDS): an edit to the Users sheet takes effect within 10 seconds, not instantly.
 *   If Google's keys are unreachable and none are cached, the request is refused with AUTH_UNAVAILABLE: we fail
 *   closed, and we say it is our dependency that is down rather than blaming the caller's token.
 *   An expired token is answered with INVALID_TOKEN, never a separate expiry code: expiry and revocation are the
 *   same answer from Google's keys, and the caller's only correct reaction to either is to sign in again.
 *
 * STATUS CONCEPTS (kept completely separate)
 *   EmploymentStatus ACTIVE | INACTIVE : administrative label for the Admin only. NEVER read by any access
 *                                        decision and never returned to anyone.
 *   AccessStatus     ACTIVE | SUSPENDED: Option A (DEFAULT, this prototype): ignored completely.
 *                                        Option B (needs your approval of Q28): enforced only when the Script
 *                                        Property ENABLE_ACCESS_STATUS is exactly "true". Dormant otherwise.
 *
 * FAIL CLOSED
 *   A duplicate Email or GoogleSub anywhere in Users makes every request fail with USER_CONFIG_ERROR until fixed.
 *   A Users or Clients_Canary sheet that is missing, has no header row, is missing a required column, holds a row
 *   shorter than its header, or holds a non-blank row with no ClientID, is USER_CONFIG_ERROR too: a broken
 *   configuration is never a crash and never a per-user answer, and never an empty list that looks like data.
 *
 * PHASE 2 (Revision 11)
 *   The product screens read through one action, `dashboard`. Every number in it comes from Store.gs, the single
 *   module that owns application data. Authentication and authorization are unchanged: the action is in POLICY,
 *   the scope comes from the signed-in user, and an employee's figures are their own rows only.
 *
 * THE ACTIVITY LOG (Revision 31)
 *   WRITE_ACTIONS is the list of every action that changes a sheet. After one of them succeeds, doPost drops the
 *   read cache and calls storeLogCover_: the write path has normally written its own row already (storeLog_), and
 *   if it has not, a row is written saying the details are missing. So the log covers every write action by
 *   construction, and an action that is not in WRITE_ACTIONS does not write anything.
 *
 * The canary actions above stay throwaway test code; the dashboard action is the first real product read.
 */

var CODE_VERSION = 'auth-spike-r35';
var SHEET_USERS = 'Users';
var SHEET_CLIENTS = 'Clients_Canary';
var USERS_HEADERS = ['Email', 'GoogleSub', 'Role', 'EmployeeID', 'EmploymentStatus', 'AccessStatus'];
// Optional, additive: when the column exists its value is the name a screen shows. A sheet without it behaves
// exactly as before, and the column is never read for any access decision.
var USERS_OPTIONAL_HEADERS = ['DisplayName'];
var CLIENTS_HEADERS = ['ClientID', 'EmployeeID', 'Name'];
var ROLES = ['ADMIN', 'EMPLOYEE'];
var JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
var JWKS_CACHE_KEY = 'google_jwks_v1';
var JWKS_TTL_SECONDS = 21600;      // CacheService's maximum: 6 hours
var NEGATIVE_CACHE_SECONDS = 60;   // how long a rejected token stays rejected without re-checking
var JWKS_REFETCH_KEY = 'jwksRefetchedAt';   // when the key set was last fetched, so a caller cannot force a fetch each time
var JWKS_REFETCH_MIN_SECONDS = 300;         // at most one key refetch per five minutes, whatever kid arrives
var IDENTITY_TTL_SECONDS = 300;    // how long a verified identity is reused
var AUTHZ_TTL_SECONDS = 10;        // the authorization cache window: a sheet edit lands within 10 seconds

// Default-deny policy: an action not listed here does not exist; a role not listed for an action is refused.
// Every action that changes the sheets. After one of these the read cache is dropped, so the next read is the sheet.
// The activity log is written from that same place (doPost), so a new write cannot forget to be logged.
var WRITE_ACTIONS = {
  addBooking: 1, updateBooking: 1, payBooking: 1, unpayBooking: 1, sellPackage: 1, addExpense: 1,
  setShares: 1, setupExpenses: 1, setupLog: 1, backfillPatients: 1, backfillPayments: 1, migratePatientCodes: 1,
  updatePatient: 1
};

var POLICY = {
  whoami:     ['ADMIN', 'EMPLOYEE'],
  dashboard:  ['ADMIN', 'EMPLOYEE'],
  bookings:   ['ADMIN', 'EMPLOYEE'],
  addBooking: ['ADMIN', 'EMPLOYEE'],
  updateBooking: ['ADMIN', 'EMPLOYEE'],
  payBooking: ['ADMIN', 'EMPLOYEE'],
  unpayBooking: ['ADMIN', 'EMPLOYEE'],
  backfillPayments: ['ADMIN'],
  backfillPatients: ['ADMIN'],
  migratePatientCodes: ['ADMIN'],
  setShares: ['ADMIN'],
  setupExpenses: ['ADMIN'],
  setupLog:   ['ADMIN'],
  activity:   ['ADMIN'],
  expenses: ['ADMIN'],
  addExpense: ['ADMIN'],
  report: ['ADMIN'],
  sellPackage: ['ADMIN', 'EMPLOYEE'],
  packages: ['ADMIN', 'EMPLOYEE'],
  patients:   ['ADMIN', 'EMPLOYEE'],
  patientSearch: ['ADMIN', 'EMPLOYEE'],
  patientCard: ['ADMIN', 'EMPLOYEE'],
  updatePatient: ['ADMIN', 'EMPLOYEE'],
  myClients:  ['EMPLOYEE'],
  getClient:  ['ADMIN', 'EMPLOYEE'],
  allClients: ['ADMIN']
};

/* ---------- ONE-TIME SETUP (run from the editor) ---------- */

function setupSpike() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  var u = ss.getSheetByName(SHEET_USERS) || ss.insertSheet(SHEET_USERS);
  u.clear();
  u.getRange('A1:Z100').clearDataValidations();
  u.getRange('B:B').setNumberFormat('@'); // GoogleSub is a long number: keep it as text
  u.getRange(1, 1, 3, USERS_HEADERS.length).setValues([
    USERS_HEADERS,
    ['PUT_GMAIL_1_HERE@gmail.com', '', 'ADMIN', '', 'ACTIVE', 'ACTIVE'],
    ['PUT_GMAIL_2_HERE@gmail.com', '', 'EMPLOYEE', 'EMP-A', 'ACTIVE', 'ACTIVE']
  ]);
  // Dropdowns help, but invalid values are still accepted (with a warning) so the guide's negative tests can run.
  setList_(u.getRange('C2:C100'), ['ADMIN', 'EMPLOYEE']);
  setList_(u.getRange('E2:E100'), ['ACTIVE', 'INACTIVE']);
  setList_(u.getRange('F2:F100'), ['ACTIVE', 'SUSPENDED']);
  u.getRange('B1').setNote('Filled automatically at first sign-in. After that this is the login identity.');
  u.getRange('E1').setNote('Admin-only label. Never read by the backend, never shown to employees.');
  u.getRange('F1').setNote('Ignored by default (Option A). Enforced only if Script Property ENABLE_ACCESS_STATUS = true (Option B, not approved).');

  var c = ss.getSheetByName(SHEET_CLIENTS) || ss.insertSheet(SHEET_CLIENTS);
  c.clear();
  c.getRange(1, 1, 5, 3).setValues([
    ['ClientID', 'EmployeeID', 'Name'],
    ['CLI-A1', 'EMP-A', 'CANARY-A-Alice'],
    ['CLI-A2', 'EMP-A', 'CANARY-A-Amal'],
    ['CLI-B1', 'EMP-B', 'CANARY-B-Bassem'],
    ['CLI-B2', 'EMP-B', 'CANARY-B-Basma']
  ]);

  // Triggers the one-time permission prompt for outbound requests (the key set is the only outbound call left).
  UrlFetchApp.fetch(JWKS_URL, { muteHttpExceptions: true });
  Logger.log('Setup done (' + CODE_VERSION + '). Now edit the Users sheet and set GOOGLE_CLIENT_ID in Script Properties.');
}

// ONE-TIME, run from the editor: a payment row for every session already marked paid that has none. Safe to run
// twice. It runs as an admin and touches only MEEAD_DB.
function runBackfillPayments() {
  var result = storeBackfillPayments_({ role: 'ADMIN', email: Session.getEffectiveUser().getEmail(), employeeId: '' });
  Logger.log('BACKFILL ' + JSON.stringify(result));
  return result;
}

function setList_(range, values) {
  range.setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(values, true).setAllowInvalid(true).build()
  );
}

/* ---------- ENTRY POINTS ---------- */

// GET is only a probe of Apps Script's native identity (authentication Option A). Not used for login.
function doGet() {
  return json_({
    ok: true,
    data: {
      version: CODE_VERSION,
      activeUserEmail: Session.getActiveUser().getEmail(),
      note: 'Populated only for a top-level navigation by a signed-in user; always empty for a cross-origin fetch, so it is never the authorization input.'
    }
  });
}

function doPost(e) {
  var t0 = Date.now();
  var reqId = null;
  try {
    // 1. Validate the request before touching any property of it.
    if (!e || !e.postData || typeof e.postData.contents !== 'string' || !e.postData.contents) throw fail_('BAD_REQUEST');
    var req;
    try { req = JSON.parse(e.postData.contents); } catch (x) { throw fail_('BAD_REQUEST'); }
    if (!req || typeof req !== 'object' || Array.isArray(req)) throw fail_('BAD_REQUEST');
    if (typeof req.action !== 'string' || !req.action) throw fail_('BAD_REQUEST');
    reqId = typeof req.requestId === 'string' ? req.requestId.slice(0, 64) : null;
    var payload = normalizePayload_(req.payload);
    storeLogReset_();                    // this request has not written its log row yet

    // 2. Authenticate, then authorize. Only idToken is read for identity.
    var ident = verifyIdToken_(req.idToken);
    var tVerify = Date.now();
    var user = authorize_(ident);        // invalid roles never get past this line
    var tAuthz = Date.now();

    // 3. Route (default deny).
    var data = route_(req.action, payload, user);
    // A write must never leave a cached read behind it. One place, so a new write cannot forget to say so.
    if (WRITE_ACTIONS[req.action]) {
      storeCacheBust_();
      // ...and a write must never finish without a row in the activity log. A write path that logged its own change
      // is left alone; one that did not gets a row saying its details are missing, instead of no row at all.
      data = storeLogCover_(user, req.action, payload, data);
    }
    // Timing marks, so the cost of each stage is measured rather than guessed. They never enter the response.
    console.log('t ' + req.action + ' verify=' + (tVerify - t0) + 'ms authz=' + (tAuthz - tVerify)
      + 'ms total=' + (Date.now() - t0) + 'ms');
    return json_({ ok: true, requestId: reqId, data: data });
  } catch (err) {
    var code = (err && err.code) ? err.code : 'SERVER_ERROR';
    if (code === 'SERVER_ERROR') console.error(err);
    console.log('t ' + (reqId ? 'request' : 'request') + ' failed=' + code + ' total=' + (Date.now() - t0) + 'ms');
    return json_({ ok: false, requestId: reqId, error: { code: code } });
  }
}

// Always a plain object with own, safe keys only (never an array, string, null or a prototype carrier).
function normalizePayload_(p) {
  var out = {};
  if (!p || typeof p !== 'object' || Array.isArray(p)) return out;
  Object.keys(p).forEach(function (k) {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return;
    out[k] = p[k];
  });
  return out;
}

/* ---------- AUTHENTICATION: validate the Google ID token (see header) ---------- */

function verifyIdToken_(token) {
  if (!token || typeof token !== 'string' || token.length > 4096) throw fail_('NO_TOKEN');

  var cache = CacheService.getScriptCache();
  var key = 'tok:' + sha256_(token);
  var hit = cache.get(key);
  if (hit) {
    var c = JSON.parse(hit);
    if (c.exp * 1000 > Date.now()) return c;
  }
  // A token this script already rejected stays rejected from memory: repeating the same bad request costs one
  // cache read and never reaches the signature check. That is what makes a flood cheaper, not more expensive.
  if (cache.get('bad:' + key)) throw fail_('INVALID_TOKEN');

  var claims;
  try {
    claims = verifyJwt_(token);
  } catch (err) {
    if (err && err.code === 'INVALID_TOKEN') cache.put('bad:' + key, '1', NEGATIVE_CACHE_SECONDS);
    throw err;
  }

  var clientId = PropertiesService.getScriptProperties().getProperty('GOOGLE_CLIENT_ID');
  if (!clientId) throw fail_('SERVER_NOT_CONFIGURED');

  var okIssuer = claims.iss === 'accounts.google.com' || claims.iss === 'https://accounts.google.com';
  var okEmail = claims.email_verified === true || claims.email_verified === 'true';
  if (claims.aud !== clientId || !okIssuer || !okEmail || !claims.sub || !claims.email) throw fail_('INVALID_TOKEN');

  var exp = Number(claims.exp);
  if (!(exp * 1000 > Date.now())) throw fail_('INVALID_TOKEN');

  // The display name is Google's own claim. It is never an authorization input: role and employeeId come from the
  // Users sheet alone, and an employee's name comes from Staff.
  var ident = { sub: String(claims.sub), email: String(claims.email).toLowerCase(), exp: exp,
                name: String(claims.name || '').trim() };
  var ttl = Math.min(IDENTITY_TTL_SECONDS, Math.floor(exp - Date.now() / 1000));
  if (ttl > 0) cache.put(key, JSON.stringify(ident), ttl);
  return ident;
}

// Signature verification, locally, against Google's published keys. No call to Google per request: the keys are
// fetched once and cached, so an unauthenticated caller cannot spend the script's daily URL Fetch quota.
function verifyJwt_(token) {
  var parts = String(token).split('.');
  if (parts.length !== 3) throw fail_('INVALID_TOKEN');
  var header, claims;
  try {
    header = JSON.parse(b64uToText_(parts[0]));
    claims = JSON.parse(b64uToText_(parts[1]));
  } catch (x) { throw fail_('INVALID_TOKEN'); }
  if (!header || header.alg !== 'RS256') throw fail_('INVALID_TOKEN'); // refuses "none" and HMAC tokens
  if (!header.kid || typeof header.kid !== 'string') throw fail_('INVALID_TOKEN');
  var key = jwksKey_(header.kid);
  if (!key) throw fail_('INVALID_TOKEN');
  if (!rs256Verify_(key.n, key.e, parts[2], parts[0] + '.' + parts[1])) throw fail_('INVALID_TOKEN');
  return claims;
}

// Google's public keys, cached for up to 6 hours. Keys unreachable and nothing cached is AUTH_UNAVAILABLE: we fail
// closed, but we say the dependency is down instead of blaming the caller's token.
// The key set, and the one refetch a rotation is worth.
// A kid that is not in the cached set may mean Google rotated its keys, so one refetch is worth doing - but a caller
// who sends a made-up kid must not be able to make that happen on every request: the fetch costs the script's URL
// Fetch quota, and a stranger can send a different kid a thousand times a minute. So a refetch happens at most once
// every JWKS_REFETCH_MIN_SECONDS, tracked in the cache, whatever kid arrives. The answer is unchanged either way:
// no key means the token is refused (INVALID_TOKEN). V-01: an unauthenticated caller cannot spend the quota.
function jwksKey_(kid) {
  var cache = CacheService.getScriptCache();
  var keys = null;
  var raw = cache.get(JWKS_CACHE_KEY);
  if (raw) { try { keys = JSON.parse(raw).keys; } catch (x) { keys = null; } }
  if (!keys || !keys.length) keys = fetchJwks_();
  var found = null;
  for (var i = 0; i < keys.length; i++) if (keys[i] && keys[i].kid === kid) found = keys[i];
  if (found) return found;
  // Not in the set: refetch only if we have not fetched recently, so a stream of unknown kids cannot cost a call each.
  var last = 0;
  try { last = Number(cache.get(JWKS_REFETCH_KEY) || 0) || 0; } catch (x) { last = 0; }
  if (last && (Date.now() - last) < JWKS_REFETCH_MIN_SECONDS * 1000) return null;
  keys = fetchJwks_();
  for (var j = 0; j < keys.length; j++) if (keys[j] && keys[j].kid === kid) found = keys[j];
  return found;
}

function fetchJwks_() {
  var res = UrlFetchApp.fetch(JWKS_URL, { muteHttpExceptions: true });
  if (!res || res.getResponseCode() !== 200) throw fail_('AUTH_UNAVAILABLE');
  var body;
  try { body = JSON.parse(res.getContentText()); } catch (x) { throw fail_('AUTH_UNAVAILABLE'); }
  if (!body || !body.keys || !body.keys.length) throw fail_('AUTH_UNAVAILABLE');
  var cache = CacheService.getScriptCache();
  cache.put(JWKS_CACHE_KEY, JSON.stringify({ keys: body.keys }), JWKS_TTL_SECONDS);
  // The moment of the fetch, so jwksKey_ can refuse to fetch again for a while whatever kid a caller sends.
  cache.put(JWKS_REFETCH_KEY, String(Date.now()), JWKS_TTL_SECONDS);
  return body.keys;
}

// RS256 (RSASSA-PKCS1-v1_5 with SHA-256) verification, built on BigInt. Apps Script has no RSA primitive of its
// own, and this is small enough to audit instead of vendoring a whole crypto library into the project.
function rs256Verify_(nB64u, eB64u, sigB64u, signingInput) {
  var n = BigInt('0x' + bytesToHex_(b64uToBytes_(nB64u)));
  var e = BigInt('0x' + bytesToHex_(b64uToBytes_(eB64u)));
  var s = BigInt('0x' + bytesToHex_(b64uToBytes_(sigB64u)));
  if (n <= BigInt(0) || s >= n) return false;
  var k = Math.ceil(n.toString(16).length / 2);           // modulus length in bytes
  var em = modPow_(s, e, n).toString(16);
  if (em.length > 2 * k) return false;
  while (em.length < 2 * k) em = '0' + em;
  var digestInfo = '3031300d060960864801650304020105000420' + sha256_(signingInput);
  var ps = k - 3 - (digestInfo.length / 2);
  if (ps < 8) return false;                               // RFC 8017 wants at least 8 bytes of padding
  return em === '0001' + repeat_('ff', ps) + '00' + digestInfo;
}

function modPow_(base, exp, mod) {
  var r = BigInt(1), b = base % mod, e = exp, two = BigInt(2);
  while (e > BigInt(0)) {
    if (e % two === BigInt(1)) r = (r * b) % mod;
    b = (b * b) % mod;
    e = e / two;
  }
  return r;
}

function b64uToBytes_(s) {
  var t = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  return Utilities.base64Decode(t);
}

function b64uToText_(s) {
  return Utilities.newBlob(b64uToBytes_(s)).getDataAsString();
}

function bytesToHex_(bytes) {
  var out = '';
  for (var i = 0; i < bytes.length; i++) out += ('0' + ((bytes[i] & 0xff)).toString(16)).slice(-2);
  return out;
}

function repeat_(s, n) {
  var out = '';
  for (var i = 0; i < n; i++) out += s;
  return out;
}

/* ---------- AUTHORIZATION: identity by sub, role from the Users sheet, default deny ---------- */

function accessStatusEnforced_() { // Option B switch. Anything other than the exact string "true" means Option A.
  return PropertiesService.getScriptProperties().getProperty('ENABLE_ACCESS_STATUS') === 'true';
}

// AUTHORIZATION CACHE: an authorization result is reused for at most 10 seconds (AUTHZ_TTL_SECONDS), so an edit
// to the Users sheet takes effect within 10 seconds rather than on the next request. The guarantee is 10 seconds,
// not "immediately", and the expiry is stored with the entry so it holds even if the cache keeps it longer.
// Only successful authorizations are cached: a configuration fault must be seen on the very next request.
function authorize_(ident) {
  var enforceAccess = accessStatusEnforced_();
  var cache = CacheService.getScriptCache();
  var authzKey = 'authz:' + sha256_(ident.sub + '|' + ident.email + '|' + (enforceAccess ? 'b' : 'a'));
  var cached = cache.get(authzKey);
  if (cached) {
    try {
      var entry = JSON.parse(cached);
      if (entry && entry.u && entry.exp > Date.now()) return entry.u;
    } catch (x) { /* a corrupt entry is simply ignored and recomputed */ }
  }
  var lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (x) { throw fail_('BUSY'); } // first-time binding must not race
  try {
    var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_USERS);
    if (!sh) throw fail_('USER_CONFIG_ERROR');
    var rows = sh.getDataRange().getValues();
    if (!rows.length || !rows[0]) throw fail_('USER_CONFIG_ERROR'); // no header row at all: config fault, not a crash

    // Schema: exactly the approved columns; the old generic "Status" column is refused.
    var h = rows[0].map(function (x) { return String(x).trim(); });
    var col = {};
    USERS_HEADERS.forEach(function (n) {
      col[n] = h.indexOf(n);
      if (col[n] === -1) throw fail_('USER_CONFIG_ERROR');
    });
    if (h.indexOf('Status') !== -1) throw fail_('USER_CONFIG_ERROR');
    // DisplayName is optional: absent means every row falls back to the Google name, as before.
    var dnCol = h.indexOf('DisplayName');

    // Read records and fail closed on duplicates anywhere (never "first match wins").
    var records = [], seenEmail = Object.create(null), seenSub = Object.create(null);
    for (var i = 1; i < rows.length; i++) {
      var rec = {
        i: i,
        email: String(rows[i][col.Email]).trim().toLowerCase(),
        sub: String(rows[i][col.GoogleSub]).trim(),
        role: String(rows[i][col.Role]),                 // exact value: no trimming, no case folding
        employeeId: String(rows[i][col.EmployeeID]).trim(),
        displayName: dnCol === -1 ? '' : String(rows[i][dnCol] || '').trim()
      };
      if (!rec.email && !rec.sub && !rec.role.trim() && !rec.employeeId) continue; // blank row
      if (rec.email) { if (seenEmail[rec.email]) throw fail_('USER_CONFIG_ERROR'); seenEmail[rec.email] = true; }
      if (rec.sub) { if (seenSub[rec.sub]) throw fail_('USER_CONFIG_ERROR'); seenSub[rec.sub] = true; }
      records.push(rec);
    }

    // Find the user: primary path is the sub; email only binds a not-yet-bound row.
    var match = null, bindNow = false;
    var bySub = records.filter(function (r) { return r.sub && r.sub === ident.sub; });
    if (bySub.length === 1) {
      match = bySub[0];
    } else {
      var byEmail = records.filter(function (r) { return r.email && r.email === ident.email; });
      if (byEmail.length === 0) throw fail_('NOT_AUTHORIZED');
      if (byEmail[0].sub) throw fail_('IDENTITY_MISMATCH'); // that email is bound to a different Google account
      match = byEmail[0];
      bindNow = true;
    }

    // Required fields of the matched user.
    if (!match.email || match.email.indexOf('@') < 1) throw fail_('USER_CONFIG_ERROR');
    if (ROLES.indexOf(match.role) === -1) throw fail_('ROLE_INVALID');
    if (match.role === 'EMPLOYEE' && !match.employeeId) throw fail_('EMPLOYEE_ID_MISSING');

    // Option B only (dormant unless explicitly enabled). EmploymentStatus is never consulted.
    if (enforceAccess) {
      var access = String(rows[match.i][col.AccessStatus]);
      if (access === 'SUSPENDED') throw fail_('ACCOUNT_SUSPENDED');
      if (access !== 'ACTIVE') throw fail_('ACCESS_STATUS_INVALID');
    }

    if (bindNow) sh.getRange(match.i + 1, col.GoogleSub + 1).setNumberFormat('@').setValue(ident.sub);

    var user = {
      email: ident.email,
      sub: ident.sub,
      name: ident.name || '',
      displayName: match.displayName || '',
      role: match.role,
      employeeId: match.role === 'EMPLOYEE' ? match.employeeId : '',
      suspensionEnforced: enforceAccess
    };
    cache.put(authzKey, JSON.stringify({ u: user, exp: Date.now() + AUTHZ_TTL_SECONDS * 1000 }), AUTHZ_TTL_SECONDS);
    return user;
  } finally {
    lock.releaseLock();
  }
}

/* ---------- ROUTER (default deny) ---------- */

function route_(action, payload, user) {
  if (!Object.prototype.hasOwnProperty.call(POLICY, action)) throw fail_('UNKNOWN_ACTION');
  if (!user || ROLES.indexOf(user.role) === -1 || POLICY[action].indexOf(user.role) === -1) throw fail_('FORBIDDEN');

  switch (action) {
    case 'whoami':
      return {
        // The running revision, so a screen (or a person checking a deployment) can see which build answered.
        version: CODE_VERSION,
        email: user.email,
        name: storeDisplayNameSafe_(user),
        role: user.role,
        employeeId: user.employeeId,
        suspensionEnforced: !!user.suspensionEnforced,
        ignoredFromRequest: ['role', 'employeeId', 'email'].filter(function (k) {
          return Object.prototype.hasOwnProperty.call(payload, k);
        })
      };

    case 'myClients': // scope comes from the session, never from the payload
      if (!user.employeeId) throw fail_('FORBIDDEN');
      return clients_()
        .filter(function (c) { return c.EmployeeID === user.employeeId; })
        .map(function (c) { return { clientId: c.ClientID, name: c.Name }; });

    case 'getClient': { // explicit allow rules; everything else looks exactly like a missing ID
      var c = clients_().filter(function (x) { return x.ClientID === String(payload.clientId); })[0];
      if (!c) throw fail_('NOT_FOUND');
      if (user.role === 'ADMIN') return { clientId: c.ClientID, name: c.Name };
      if (user.role === 'EMPLOYEE' && user.employeeId && c.EmployeeID === user.employeeId) {
        return { clientId: c.ClientID, name: c.Name };
      }
      throw fail_('NOT_FOUND');
    }

    case 'allClients':
      return clients_().map(function (c) {
        return { clientId: c.ClientID, employeeId: c.EmployeeID, name: c.Name };
      });

    case 'dashboard': // the product screens: every number comes from Store.gs
      return storeDashboard_(user);

    case 'bookings':
      return storeBookings_(user, payload.date);

    case 'patients':        // the employee's own list; the admin sees every patient and whose it is
      return storePatientList_(user);

    case 'patientSearch':   // a code matches exactly, a name comes back as a list to pick from
      return { results: storePatientSearch_(user, payload.q) };

    case 'patientCard':     // one patient: their sessions, their packages, their own figures
      return storePatientCard_(user, payload);

    case 'updatePatient':   // the name and the phone, and nothing else
      return storeUpdatePatient_(user, payload);

    case 'backfillPatients':
      return storeBackfillPatients_(user);

    case 'migratePatientCodes':   // one-off: plain numbers for every patient, and every session moved with them
      return storeMigratePatientCodes_(user);

    case 'setShares':       // an employee's percentage and their existing payment rows move together
      return storeSetShares_(user, payload);

    case 'setupExpenses':   // create the المصروفات tab once, with the nine categories' headers
      return storeSetupExpenses_(user);

    case 'setupLog':        // create the السجل tab once, with its headers
      return storeSetupLog_(user);

    case 'activity':        // every change made in the app, newest first; admin only
      return storeActivity_(user, payload);

    case 'expenses':        // the centre's spending for a period; admin only
      return storeExpenses_(user, payload);

    case 'addExpense':
      return storeAddExpense_(user, payload);

    case 'report':          // revenue, shares, expenses and the net for any period, from the same rows
      return storeReport_(user, payload);

    case 'sellPackage':     // 2, 4 or 8 sessions, priced at the sale, three months or open
      return storeSellPackage_(user, payload);

    case 'packages':        // the packages this person may see: their own patients, or all of them for the admin
      return storePackages_(user, payload);

    case 'addBooking':
      return storeAddBooking_(user, payload);

    case 'updateBooking':
      return storeUpdateBooking_(user, payload);

    case 'payBooking': // the money for one session: one payment row, the split worked out in Store.gs
      return storeSettleBooking_(user, { bookingId: payload.bookingId },
        { amount: payload.amount, method: payload.method, date: payload.date });

    case 'unpayBooking': // undo the money, leave the session alone
      return storeUnsettleBooking_(user, payload.bookingId);

    case 'backfillPayments': // one-time, admin only: a payment row for every session marked paid that has none
      return storeBackfillPayments_(user);

    default:
      throw fail_('UNKNOWN_ACTION');
  }
}

/* ---------- helpers ---------- */

// The Clients sheet is held to the same rule as the Users sheet: a broken configuration is answered as a
// configuration fault, never as a normal answer. A missing sheet, no header row, a missing column, a short row or
// a row with no ClientID is USER_CONFIG_ERROR. Reading it leniently would be worse than an error: a renamed column
// answers every client as {} and a blank sheet answers an empty list, both of which look like real data.
function clients_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CLIENTS);
  if (!sh) throw fail_('USER_CONFIG_ERROR'); // a missing canary sheet is a configuration fault, not a crash
  var rows = sh.getDataRange().getValues();
  if (!rows.length || !rows[0] || !rows[0].length) throw fail_('USER_CONFIG_ERROR'); // no header row at all

  var h = rows[0].map(function (x) { return String(x).trim(); });
  var col = {}, width = 0;
  CLIENTS_HEADERS.forEach(function (n) {
    col[n] = h.indexOf(n);
    if (col[n] === -1) throw fail_('USER_CONFIG_ERROR');
    if (col[n] + 1 > width) width = col[n] + 1;
  });

  var out = [];
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i] || [];
    if (r.length < width) throw fail_('USER_CONFIG_ERROR'); // a row that is missing a cell is not a blank cell
    var o = {};
    CLIENTS_HEADERS.forEach(function (n) { o[n] = String(r[col[n]] === undefined ? '' : r[col[n]]).trim(); });
    if (!o.ClientID && !o.EmployeeID && !o.Name) continue; // blank row
    if (!o.ClientID) throw fail_('USER_CONFIG_ERROR');     // a client that cannot be addressed is a fault
    out.push(o);
  }
  return out;
}

function fail_(code) {
  var e = new Error(code);
  e.code = code;
  return e;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sha256_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}
