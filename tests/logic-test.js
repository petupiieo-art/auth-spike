// Offline logic test for backend/Code.gs (Apps Script services are mocked).
// Run from the repository root:   node tests/logic-test.js
// It tests authorization, routing and the local ID-token verification only. It does NOT test the real Google
// sign-in, CORS, spreadsheet sharing or phones; those are the manual tests in the guide.
const fs = require('fs'), vm = require('vm'), crypto = require('crypto'), path = require('path');
const CODE_PATH = path.join(__dirname, '..', 'backend', 'Code.gs');
const STORE_PATH = path.join(__dirname, '..', 'backend', 'Store.gs');
// Both files run in one context: Store.gs is the data module Code.gs calls into.
const SRC = fs.readFileSync(CODE_PATH, 'utf8') + '\n' + fs.readFileSync(STORE_PATH, 'utf8');
const SHA = crypto.createHash('sha256').update(SRC).digest('hex');
const EXPECTED_HEADERS = ['Email','GoogleSub','Role','EmployeeID','EmploymentStatus','AccessStatus'];
const now = () => Math.floor(Date.now() / 1000);
const tk = o => Object.assign({ aud:'CID', iss:'accounts.google.com', email_verified:'true', exp: now()+3000 }, o);

// ---- A real RSA key pair stands in for Google's signing keys, so the signature path is exercised, not mocked ----
const TEST_KEYS = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER_KEYS = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const TEST_KID = 'test-kid-1';
const TEST_JWK = TEST_KEYS.publicKey.export({ format: 'jwk' });
const JWKS_BODY = { keys: [{ kty:'RSA', alg:'RS256', use:'sig', kid: TEST_KID, n: TEST_JWK.n, e: TEST_JWK.e }] };
const b64u = buf => Buffer.from(buf).toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function jwt(claims, opts) {
  opts = opts || {};
  const header = opts.header || { alg: 'RS256', kid: opts.kid || TEST_KID, typ: 'JWT' };
  const h = b64u(Buffer.from(JSON.stringify(header)));
  const p = b64u(Buffer.from(JSON.stringify(claims)));
  const sig = opts.noSig ? Buffer.alloc(0) : crypto.sign('RSA-SHA256', Buffer.from(h + '.' + p), opts.key || TEST_KEYS.privateKey);
  return h + '.' + p + '.' + b64u(sig);
}
const TOKENS = {
  'tok-admin': jwt(tk({ sub:'900', email:'gmail1@gmail.com' })),
  'tok-emp': jwt(tk({ sub:'111', email:'gmail2@gmail.com' })),
  'tok-emp-renamed': jwt(tk({ sub:'111', email:'gmail2-renamed@gmail.com' })),
  'tok-admin-named': jwt(tk({ sub:'900', email:'gmail1@gmail.com', name:'ياسين اشرف' })),
  'tok-emp-other-sub': jwt(tk({ sub:'222', email:'gmail2@gmail.com' })),
  'tok-stranger': jwt(tk({ sub:'333', email:'stranger@gmail.com' })),
  'tok-wrong-aud': jwt(tk({ aud:'OTHER', sub:'111', email:'gmail2@gmail.com' })),
  'tok-wrong-iss': jwt(tk({ iss:'evil.example.com', sub:'111', email:'gmail2@gmail.com' })),
  'tok-expired': jwt(tk({ exp: now()-10, sub:'111', email:'gmail2@gmail.com' })),
  'tok-expired-at-google': jwt(tk({ exp: now()-3600, sub:'111', email:'gmail2@gmail.com' })),
  'tok-unverified': jwt(tk({ email_verified:'false', sub:'111', email:'gmail2@gmail.com' })),
  'tok-no-sub': jwt(tk({ sub:'', email:'gmail2@gmail.com' })),
  'tok-signed-by-someone-else': jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { key: OTHER_KEYS.privateKey }),
  'tok-unknown-kid': jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { kid: 'a-kid-google-never-published' }),
  'tok-alg-none': jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { header: { alg:'none', kid: TEST_KID }, noSig: true }),
  'tok-alg-hs256': jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { header: { alg:'HS256', kid: TEST_KID } }),
  'tok-no-kid': jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { header: { alg:'RS256', typ:'JWT' } }),
  // exp: undefined is dropped by JSON.stringify, so this token really carries no exp claim.
  'tok-no-exp': jwt(tk({ exp: undefined, sub:'111', email:'gmail2@gmail.com' })),
  'tok-exp-not-a-number': jwt(tk({ exp: 'tomorrow', sub:'111', email:'gmail2@gmail.com' }))
};
// A valid token with one character of its signature changed.
TOKENS['tok-tampered'] = (() => { const t = TOKENS['tok-emp']; const i = t.length - 2;
  return t.slice(0, i) + (t[i] === 'A' ? 'B' : 'A') + t.slice(i + 1); })();
const realToken = name => TOKENS[name] || name;

// The backend reads the clock only through Date.now(), so a test can move that clock instead of waiting 65
// real minutes to prove what an expired token replay does.
function clockDate(clock) {
  // new Date() with no argument must read the test clock too, or a backend that asks for "now" gets an
  // Invalid Date in the harness and only the harness sees it.
  const D = function (v) { return arguments.length ? new Date(v) : new Date(clock.t); };
  D.now = () => clock.t;
  return D;
}

function makeCtx(sheetsInit, props, opts) {
  opts = opts || {};
  const clock = opts.clock || { t: Date.now() };
  const sheets = sheetsInit, cache = {}, written = {}, stats = { opens: 0, reads: 0, fetches: 0 };
  const rangeObj = (name) => ({
    setValues(v) { written[name] = v; return this; }, setNumberFormat() { return this; }, clearDataValidations() { return this; },
    setDataValidation() { return this; }, setNote() { return this; }, setValue() { return this; }
  });
  const newSheet = name => ({ clear() {}, getRange: () => rangeObj(name) });
  const sheetFromRows = rows => ({
    getDataRange: () => { stats.reads++; return { getValues: () => rows.map(r => r.slice()) }; },
    getLastRow: () => rows.length,
    getLastColumn: () => rows.reduce((n, r) => Math.max(n, r.length), 0),
    getRange: (r, c, nr, nc) => ({
      setNumberFormat() { return this; },
      // Sheets keeps a cell whose text was written with a leading apostrophe as that text, without the marker.
      setValue(v) { rows[r-1][c-1] = typeof v === 'string' && v.charAt(0) === "'" ? v.slice(1) : v; return this; },
      getValues() { const out = []; for (let i = 0; i < (nr || 1); i++) { const row = rows[r-1+i] || []; const line = [];
        for (let j = 0; j < (nc || 1); j++) line.push(row[c-1+j] === undefined ? '' : row[c-1+j]); out.push(line); } return out; },
      clearContent() { for (let i = 0; i < (nr || 1); i++) { const row = rows[r-1+i]; if (!row) continue;
        for (let j = 0; j < (nc || 1); j++) row[c-1+j] = ''; } return this; },
      setValues(v) { for (let i = 0; i < v.length; i++) { const ri = r-1+i; if (!rows[ri]) rows[ri] = [];
        for (let j = 0; j < v[i].length; j++) { const cell = v[i][j];
          rows[ri][c-1+j] = typeof cell === 'string' && cell.charAt(0) === "'" ? cell.slice(1) : cell; } } return this; }
    })
  });
  const wrapped = {};
  Object.keys(sheets).forEach(n => { wrapped[n] = sheetFromRows(sheets[n]); });
  const storeWrapped = {};
  Object.keys(opts.store || {}).forEach(n => { storeWrapped[n] = sheetFromRows(opts.store[n]); });
  const ctx = vm.createContext({
    console, JSON, Math, Date: clockDate(clock), Number, String, Object, Array, Error, BigInt,
    Logger: { log() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => ({ getSheetByName: n => wrapped[n], insertSheet: n => newSheet(n) }),
      // The product data lives in its own workbook (Script Property MEEAD_DB_ID), so a test can supply its tabs.
      openById: id => { stats.opens++; if (id !== 'DB1') throw new Error('no such spreadsheet');
        return {
          getSheetByName: n => storeWrapped[n] || null,
          // A tab that does not exist yet is created the way Sheets creates it, so a path that makes its own tab is
          // exercised here instead of being mocked away.
          insertSheet: n => {
            // The new tab's rows are the same array the test holds in opts.store, so a test can read what was written.
            const rows = [];
            if (opts.store) opts.store[n] = rows;
            return (storeWrapped[n] = sheetFromRows(rows));
          }
        }; },
      newDataValidation: () => ({ requireValueInList() { return this; }, setAllowInvalid() { return this; }, build() { return {}; } })
    },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] || null, put: (k, v) => { cache[k] = v; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => ({ GOOGLE_CLIENT_ID: 'CID', ...props })[k] || null }) },
    // Google's key set is served from here; every other URL is a failure, so any leftover call to Google would show up.
    UrlFetchApp: { fetch: url => {
      stats.fetches++;
      if (String(url).indexOf('oauth2/v3/certs') !== -1) {
        if (opts.jwksFail) return { getResponseCode: () => 500, getContentText: () => 'unavailable' };
        if (opts.jwksEmpty) return { getResponseCode: () => 200, getContentText: () => '{"keys":[]}' };
        return { getResponseCode: () => 200, getContentText: () => JSON.stringify(JWKS_BODY) };
      }
      return { getResponseCode: () => 404, getContentText: () => '{}' };
    } },
    Utilities: { DigestAlgorithm: { SHA_256: 1 }, Charset: { UTF_8: 1 },
      // The backend formats "now" in Africa/Cairo; the mock follows the same timezone rules as production.
      formatDate: (d, tz, fmt) => {
        const dt = d instanceof Date ? d : new Date(d);
        const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(dt);
        const get = k => (parts.find(x => x.type === k) || {}).value;
        const h24 = get('hour') === '24' ? '00' : get('hour');
        if (fmt === 'yyyy-MM-dd') return get('year') + '-' + get('month') + '-' + get('day');
        if (fmt === 'HH:mm') return h24 + ':' + get('minute');
        if (fmt === "yyyy-MM-dd'T'HH:mm:ss") return get('year') + '-' + get('month') + '-' + get('day') + 'T' + h24 + ':' + get('minute') + ':' + get('second');
        if (fmt === 'yyyyMMdd') return get('year') + get('month') + get('day');
        if (fmt === 'u') return ({ Mon: '1', Tue: '2', Wed: '3', Thu: '4', Fri: '5', Sat: '6', Sun: '7' })[new Intl.DateTimeFormat('en-GB', { timeZone: tz, weekday: 'short' }).format(dt)];
        return '';
      },
      computeDigest: (a, s) => Array.from(crypto.createHash('sha256').update(s).digest()).map(b => b > 127 ? b - 256 : b),
      base64Decode: s => Array.from(Buffer.from(String(s), 'base64')).map(b => b > 127 ? b - 256 : b),
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes.map(b => b & 0xff)).toString('utf8') }),
      getUuid: () => crypto.randomUUID() },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: s => ({ text: s, setMimeType() { return this; } }) },
    Session: { getActiveUser: () => ({ getEmail: () => '' }) }
  });
  vm.runInContext(SRC, ctx);
  return { ctx, sheets, written, cache, clock, stats };
}

// ---- Fail fast if the backend under test is not the expected revision ----
console.log('Testing backend/Code.gs  sha256=' + SHA);
const probe = makeCtx({}, {});
if (typeof probe.ctx.CODE_VERSION !== 'string' || !Array.isArray(probe.ctx.USERS_HEADERS)) {
  console.error('\nSTOP: this backend/Code.gs is an OLD revision (no CODE_VERSION / USERS_HEADERS).');
  console.error('Replace it with the latest delivered Code.gs and run again.');
  process.exit(2);
}
console.log('CODE_VERSION=' + probe.ctx.CODE_VERSION);

// ---- Version guard: the backend under test must be exactly the reviewed bytes and revision ----
// Printing the sha256 is not a check. Without comparing it, a modified Code.gs still prints "177 passed",
// so the suite would certify the wrong file. Any mismatch stops the run before a single test executes.
const EXPECTED_SHA = '9f148abb35f78a6f96f167ec65ecafa73b4d34ad221082ee846e3616a77fb868';
const EXPECTED_VERSION = 'auth-spike-r35';
const guardErrors = [];
if (SHA !== EXPECTED_SHA) {
  guardErrors.push('  sha256 of backend/Code.gs does not match the reviewed file\n'
    + '    expected: ' + EXPECTED_SHA + '\n'
    + '    actual:   ' + SHA);
}
if (probe.ctx.CODE_VERSION !== EXPECTED_VERSION) {
  guardErrors.push('  CODE_VERSION is not the reviewed revision\n'
    + '    expected: ' + EXPECTED_VERSION + '\n'
    + '    actual:   ' + String(probe.ctx.CODE_VERSION));
}
if (guardErrors.length) {
  console.error('');
  console.error('==================================================================');
  console.error('STOP: VERSION GUARD FAILED. backend/Code.gs is not the reviewed revision.');
  console.error(guardErrors.join('\n'));
  console.error('No tests were run: their results would certify the wrong file.');
  console.error('Restore backend/Code.gs to the reviewed bytes and run again.');
  console.error('==================================================================');
  process.exit(1);
}
console.log('Version guard OK: sha256 and CODE_VERSION match the reviewed revision.');
const H = probe.ctx.USERS_HEADERS.slice();

// ---- Test helpers ----
let pass = 0, fail = 0, group = '';
const failures = [], perGroup = {};
function G(name) { group = name; perGroup[name] = { pass: 0, fail: 0 }; }
function t(name, fn) {
  let ok = false, msg = '';
  try { ok = fn() === true; if (!ok) msg = 'assertion false'; } catch (e) { msg = 'threw: ' + e.message; }
  if (ok) { pass++; perGroup[group].pass++; } else { fail++; perGroup[group].fail++; failures.push(`[${group}] ${name} (${msg})`); }
}
const USER = (o) => H.map(n => (o[n] !== undefined ? o[n] : (n === 'EmploymentStatus' || n === 'AccessStatus') ? 'ACTIVE' : ''));
const ADMIN = () => USER({ Email:'gmail1@gmail.com', Role:'ADMIN' });
const EMP = (o) => USER(Object.assign({ Email:'gmail2@gmail.com', Role:'EMPLOYEE', EmployeeID:'EMP-A' }, o || {}));
const CLIENTS = () => [['ClientID','EmployeeID','Name'],['CLI-A1','EMP-A','CANARY-A-Alice'],['CLI-A2','EMP-A','CANARY-A-Amal'],
  ['CLI-B1','EMP-B','CANARY-B-Bassem'],['CLI-B2','EMP-B','CANARY-B-Basma'],['CLI-X','','CANARY-BLANK-OWNER']];
function env(userRows, props, headers, opts) { // returns { ctx, users, clients, cache }
  const users = [(headers || H).slice(), ...userRows.map(r => r.slice())];
  const e = makeCtx({ Users: users, Clients_Canary: CLIENTS() }, props || {}, opts || {});
  e.users = users; return e;
}
function call(e, action, payload, token, extra) {
  const body = JSON.stringify(Object.assign({}, extra || {}, { action, payload, requestId: 'r1', idToken: typeof token === 'string' ? realToken(token) : token }));
  return JSON.parse(e.ctx.doPost({ postData: { contents: body } }).text);
}
function raw(e, contents) { // same name-to-JWT mapping as call(), for tests that hand-build the body
  let body = contents;
  if (typeof body === 'string') {
    try { const o = JSON.parse(body); if (o && typeof o.idToken === 'string') { o.idToken = realToken(o.idToken); body = JSON.stringify(o); } }
    catch (x) { /* not JSON: leave it exactly as the test wrote it */ }
  }
  return JSON.parse(e.ctx.doPost(body === undefined ? {} : { postData: { contents: body } }).text);
}
const code = r => r.ok ? 'OK' : r.error.code;
// The authorization cache is 10 seconds by design, so a test that edits the sheet advances the clock past it,
// exactly like a person clicking again after a few seconds.
const pastAuthzWindow = e => { e.clock.t += 11 * 1000; return e; };
const cacheKey = tok => 'tok:' + crypto.createHash('sha256').update(realToken(tok)).digest('hex');
function throwsCode(fn) { try { fn(); return 'NO_THROW'; } catch (e) { return e.code || 'ERR:' + e.message; } }

// ======================= TESTS =======================
G('1 Schema is identical everywhere');
t('CODE_VERSION is set', () => /^auth-spike-r\d+$/.test(probe.ctx.CODE_VERSION));
t('USERS_HEADERS is exactly the six approved columns', () => JSON.stringify(H) === JSON.stringify(EXPECTED_HEADERS));
t('no generic Status column in USERS_HEADERS', () => H.indexOf('Status') === -1);
t('setupSpike writes exactly USERS_HEADERS as the Users header row', () => {
  const s = makeCtx({}, {}); s.ctx.setupSpike(); return JSON.stringify(s.written.Users[0]) === JSON.stringify(EXPECTED_HEADERS); });
t('setupSpike sample rows have one cell per column', () => {
  const s = makeCtx({}, {}); s.ctx.setupSpike(); return s.written.Users.every(r => r.length === EXPECTED_HEADERS.length); });
t('setupSpike sample rows are ADMIN and EMPLOYEE only, both ACTIVE/ACTIVE', () => {
  const s = makeCtx({}, {}); s.ctx.setupSpike(); const u = s.written.Users;
  return u[1][2] === 'ADMIN' && u[2][2] === 'EMPLOYEE' && u[1][4] === 'ACTIVE' && u[1][5] === 'ACTIVE' && u[2][4] === 'ACTIVE' && u[2][5] === 'ACTIVE'; });
t('legacy single Status column is refused', () => { const h = ['Email','GoogleSub','Role','EmployeeID','EmploymentStatus','AccessStatus','Status'];
  return code(call(env([[...EMP(), 'ACTIVE']], {}, h), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'; });
t('old 5-column sheet (Status instead of the two status columns) is refused', () => {
  const h = ['Email','GoogleSub','Role','EmployeeID','Status']; const e = env([['gmail2@gmail.com','','EMPLOYEE','EMP-A','ACTIVE']], {}, h);
  return code(call(e, 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'; });
for (const missing of H) t(`missing header ${missing} is refused`, () => {
  const h = H.filter(n => n !== missing); const idx = H.indexOf(missing);
  const e = env([EMP().filter((_, i) => i !== idx)], {}, h); return code(call(e, 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'; });

G('2 Strict role validation (default deny)');
for (const bad of ['admin','Admin','employee','Employee','MANAGER','','EMPLOYEE ',' ADMIN','SUPERUSER','null','undefined','ADMIN,EMPLOYEE']) {
  for (const [a, p] of [['whoami',{}],['getClient',{clientId:'CLI-B1'}],['getClient',{clientId:'CLI-A1'}],['allClients',{}],['myClients',{}]]) {
    t(`role "${bad}" -> ${a} ${p.clientId || ''} is ROLE_INVALID and returns no data`, () => {
      const r = call(env([ADMIN(), EMP({ Role: bad })]), a, p, 'tok-emp'); return !r.ok && r.error.code === 'ROLE_INVALID' && r.data === undefined; });
  }
}
t('ADMIN is accepted', () => code(call(env([ADMIN()]), 'whoami', {}, 'tok-admin')) === 'OK');
t('EMPLOYEE is accepted', () => code(call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-emp')) === 'OK');
t('route_ itself refuses an unknown role on every action (defense in depth)', () =>
  ['whoami','myClients','getClient','allClients'].every(a => throwsCode(() => probe.ctx.route_(a, { clientId:'CLI-B1' }, { role:'OWNER', employeeId:'EMP-B' })) === 'FORBIDDEN'));
t('route_ refuses a missing user object', () => throwsCode(() => probe.ctx.route_('whoami', {}, null)) === 'FORBIDDEN');
t('route_ getClient: EMPLOYEE without employeeId cannot read an ownerless client', () =>
  throwsCode(() => probe.ctx.route_('getClient', { clientId:'CLI-X' }, { role:'EMPLOYEE', employeeId:'' })) !== 'NO_THROW');

G('3 Duplicates and required fields');
t('duplicate email (both unbound) -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP(), EMP({ Role:'ADMIN', EmployeeID:'' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('duplicate email (one bound, one unbound) -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP({ GoogleSub:'111' }), EMP({ Role:'ADMIN', EmployeeID:'' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('duplicate email (different case) -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP(), EMP({ Email:'GMAIL2@gmail.com' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('duplicate email rows never authorize the first match', () => { const r = call(env([EMP(), EMP({ Role:'ADMIN', EmployeeID:'' })]), 'allClients', {}, 'tok-emp'); return !r.ok && r.error.code === 'USER_CONFIG_ERROR'; });
t('duplicate GoogleSub -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP({ GoogleSub:'111' }), USER({ Email:'x@y.com', Role:'ADMIN', GoogleSub:'111' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('a duplicate elsewhere fails closed for everyone, admin included', () => code(call(env([ADMIN(), EMP(), EMP()]), 'whoami', {}, 'tok-admin')) === 'USER_CONFIG_ERROR');
t('EMPLOYEE with empty EmployeeID -> EMPLOYEE_ID_MISSING', () => code(call(env([ADMIN(), EMP({ EmployeeID:'' })]), 'myClients', {}, 'tok-emp')) === 'EMPLOYEE_ID_MISSING');
t('EMPLOYEE with blank-space EmployeeID -> EMPLOYEE_ID_MISSING', () => code(call(env([ADMIN(), EMP({ EmployeeID:'   ' })]), 'myClients', {}, 'tok-emp')) === 'EMPLOYEE_ID_MISSING');
t('empty-EmployeeID employee cannot read the ownerless client row', () => code(call(env([ADMIN(), EMP({ EmployeeID:'' })]), 'getClient', { clientId:'CLI-X' }, 'tok-emp')) === 'EMPLOYEE_ID_MISSING');
t('matched row with empty Email -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP({ Email:'', GoogleSub:'111' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('matched row with malformed Email -> USER_CONFIG_ERROR', () => code(call(env([ADMIN(), EMP({ Email:'not-an-email', GoogleSub:'111' })]), 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('blank rows are ignored', () => code(call(env([ADMIN(), USER({}), EMP(), USER({})]), 'whoami', {}, 'tok-emp')) === 'OK');
t('unknown user -> NOT_AUTHORIZED', () => code(call(env([ADMIN()]), 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED');

G('4 Identity is the Google sub; email only binds');
t('first login binds GoogleSub', () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); return e.users[2][H.indexOf('GoogleSub')] === '111'; });
t('after binding, changing the sheet email does not matter', () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); e.users[2][0] = 'someone.else@example.com'; return code(call(e, 'whoami', {}, 'tok-emp')) === 'OK'; });
t('after binding, a renamed Google email still works', () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); return code(call(e, 'whoami', {}, 'tok-emp-renamed')) === 'OK'; });
t('same email, different Google account -> IDENTITY_MISMATCH', () => { const e = env([ADMIN(), EMP({ GoogleSub:'111' })]); return code(call(e, 'whoami', {}, 'tok-emp-other-sub')) === 'IDENTITY_MISMATCH'; });
t('tampered GoogleSub cell -> IDENTITY_MISMATCH', () => code(call(env([ADMIN(), EMP({ GoogleSub:'112' })]), 'whoami', {}, 'tok-emp')) === 'IDENTITY_MISMATCH');
t('unbound row with typo email -> NOT_AUTHORIZED', () => code(call(env([ADMIN(), EMP({ Email:'typo@gmail.com' })]), 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED');
t('cleared GoogleSub with right email binds again', () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); e.users[2][1] = ''; pastAuthzWindow(e); return code(call(e, 'whoami', {}, 'tok-emp')) === 'OK' && e.users[2][1] === '111'; });
t('deleted row -> NOT_AUTHORIZED', () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); e.users.splice(2, 1); pastAuthzWindow(e); return code(call(e, 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED'; });
t('stranger -> NOT_AUTHORIZED', () => code(call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-stranger')) === 'NOT_AUTHORIZED');

G('5 Employee A/B isolation');
t('A sees only A clients', () => JSON.stringify(call(env([ADMIN(), EMP()]), 'myClients', {}, 'tok-emp').data.map(c => c.name)) === '["CANARY-A-Alice","CANARY-A-Amal"]');
t('B sees only B clients', () => JSON.stringify(call(env([ADMIN(), EMP({ EmployeeID:'EMP-B' })]), 'myClients', {}, 'tok-emp').data.map(c => c.name)) === '["CANARY-B-Bassem","CANARY-B-Basma"]');
t('A reads own client', () => code(call(env([ADMIN(), EMP()]), 'getClient', { clientId:'CLI-A1' }, 'tok-emp')) === 'OK');
t('A reading B client = NOT_FOUND', () => code(call(env([ADMIN(), EMP()]), 'getClient', { clientId:'CLI-B1' }, 'tok-emp')) === 'NOT_FOUND');
t('missing client = NOT_FOUND (indistinguishable from B client)', () => code(call(env([ADMIN(), EMP()]), 'getClient', { clientId:'CLI-ZZZ' }, 'tok-emp')) === 'NOT_FOUND');
t('B reading A client = NOT_FOUND', () => code(call(env([ADMIN(), EMP({ EmployeeID:'EMP-B' })]), 'getClient', { clientId:'CLI-A1' }, 'tok-emp')) === 'NOT_FOUND');
t('ownerless client hidden from employee', () => code(call(env([ADMIN(), EMP()]), 'getClient', { clientId:'CLI-X' }, 'tok-emp')) === 'NOT_FOUND');
t('employee cannot call allClients', () => code(call(env([ADMIN(), EMP()]), 'allClients', {}, 'tok-emp')) === 'FORBIDDEN');
t('admin allClients returns all 5', () => call(env([ADMIN(), EMP()]), 'allClients', {}, 'tok-admin').data.length === 5);
t('admin cannot call myClients', () => code(call(env([ADMIN(), EMP()]), 'myClients', {}, 'tok-admin')) === 'FORBIDDEN');
t('admin getClient works on any client', () => code(call(env([ADMIN(), EMP()]), 'getClient', { clientId:'CLI-B1' }, 'tok-admin')) === 'OK');

G('6 Forged browser values are ignored');
t('forged email/role/employeeId (payload and top level)', () => {
  const r = call(env([ADMIN(), EMP()]), 'whoami', { role:'ADMIN', employeeId:'EMP-B', email:'x@y.z' }, 'tok-emp', { role:'ADMIN', employeeId:'EMP-B', email:'x@y.z' });
  return r.data.role === 'EMPLOYEE' && r.data.employeeId === 'EMP-A' && r.data.email === 'gmail2@gmail.com' && r.data.ignoredFromRequest.length === 3; });
t('forged admin role cannot call allClients', () => code(call(env([ADMIN(), EMP()]), 'allClients', { role:'ADMIN' }, 'tok-emp', { role:'ADMIN' })) === 'FORBIDDEN');
t('forged employeeId cannot widen myClients', () => call(env([ADMIN(), EMP()]), 'myClients', { employeeId:'EMP-B' }, 'tok-emp', { employeeId:'EMP-B' }).data.every(c => c.name.indexOf('CANARY-A') === 0));
t('forged email cannot become another user', () => call(env([ADMIN(), EMP()]), 'whoami', { email:'gmail1@gmail.com' }, 'tok-emp', { email:'gmail1@gmail.com' }).data.role === 'EMPLOYEE');

G('7 Inactive label and Option A default');
for (const emps of ['INACTIVE', '', 'banana']) {
  t(`EmploymentStatus "${emps}": login and work allowed`, () => { const e = env([ADMIN(), EMP({ EmploymentStatus: emps })]);
    return code(call(e, 'whoami', {}, 'tok-emp')) === 'OK' && code(call(e, 'myClients', {}, 'tok-emp')) === 'OK' && code(call(e, 'getClient', { clientId:'CLI-A1' }, 'tok-emp')) === 'OK'; });
  t(`EmploymentStatus "${emps}": never appears in any response`, () => { const e = env([ADMIN(), EMP({ EmploymentStatus: emps })]);
    const s = JSON.stringify(['whoami','myClients'].map(a => call(e, a, {}, 'tok-emp'))).toLowerCase(); return !s.includes('employmentstatus') && !s.includes('inactive'); });
}
for (const acc of ['SUSPENDED', '', 'banana', 'INACTIVE']) {
  t(`Option A default: AccessStatus "${acc}" is ignored`, () => code(call(env([ADMIN(), EMP({ AccessStatus: acc })]), 'whoami', {}, 'tok-emp')) === 'OK'); }
t('Option A default: whoami reports suspensionEnforced=false', () => call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-emp').data.suspensionEnforced === false);
t('Option A default: INACTIVE + SUSPENDED values together still do not block', () => code(call(env([ADMIN(), EMP({ EmploymentStatus:'INACTIVE', AccessStatus:'SUSPENDED' })]), 'myClients', {}, 'tok-emp')) === 'OK');

G('8 Option B is dormant and only runs when explicitly enabled');
const ON = { ENABLE_ACCESS_STATUS: 'true' };
for (const v of ['TRUE', '1', 'yes', 'false', ' true', 'true ']) t(`flag value "${v}" does NOT enable Option B`, () => code(call(env([ADMIN(), EMP({ AccessStatus:'SUSPENDED' })], { ENABLE_ACCESS_STATUS: v }), 'whoami', {}, 'tok-emp')) === 'OK');
t('flag "true": SUSPENDED is blocked', () => code(call(env([ADMIN(), EMP({ AccessStatus:'SUSPENDED' })], ON), 'whoami', {}, 'tok-emp')) === 'ACCOUNT_SUSPENDED');
t('flag "true": ACTIVE works', () => code(call(env([ADMIN(), EMP()], ON), 'whoami', {}, 'tok-emp')) === 'OK');
t('flag "true": INACTIVE employment + ACTIVE access works', () => code(call(env([ADMIN(), EMP({ EmploymentStatus:'INACTIVE' })], ON), 'myClients', {}, 'tok-emp')) === 'OK');
t('flag "true": only AccessStatus decides', () => code(call(env([ADMIN(), EMP({ EmploymentStatus:'ACTIVE', AccessStatus:'SUSPENDED' })], ON), 'whoami', {}, 'tok-emp')) === 'ACCOUNT_SUSPENDED'
  && code(call(env([ADMIN(), EMP({ EmploymentStatus:'INACTIVE', AccessStatus:'SUSPENDED' })], ON), 'whoami', {}, 'tok-emp')) === 'ACCOUNT_SUSPENDED');
t('flag "true": empty AccessStatus denied', () => code(call(env([ADMIN(), EMP({ AccessStatus:'' })], ON), 'whoami', {}, 'tok-emp')) === 'ACCESS_STATUS_INVALID');
t('flag "true": AccessStatus INACTIVE is not valid access', () => code(call(env([ADMIN(), EMP({ AccessStatus:'INACTIVE' })], ON), 'whoami', {}, 'tok-emp')) === 'ACCESS_STATUS_INVALID');
t('flag "true": whoami reports suspensionEnforced=true', () => call(env([ADMIN(), EMP()], ON), 'whoami', {}, 'tok-emp').data.suspensionEnforced === true);

G('9 Request validation and routing');
const E0 = () => env([ADMIN(), EMP()]);
t('no request object', () => code(JSON.parse(E0().ctx.doPost().text)) === 'BAD_REQUEST');
t('no postData', () => code(raw(E0())) === 'BAD_REQUEST');
t('empty body', () => code(raw(E0(), '')) === 'BAD_REQUEST');
t('body "null"', () => code(raw(E0(), 'null')) === 'BAD_REQUEST');
t('body is an array', () => code(raw(E0(), '[]')) === 'BAD_REQUEST');
t('body is a number', () => code(raw(E0(), '5')) === 'BAD_REQUEST');
t('body is a JSON string', () => code(raw(E0(), '"whoami"')) === 'BAD_REQUEST');
t('body is not JSON', () => code(raw(E0(), '{{')) === 'BAD_REQUEST');
t('missing action', () => code(raw(E0(), JSON.stringify({ idToken:'tok-emp' }))) === 'BAD_REQUEST');
t('non-string action', () => code(raw(E0(), JSON.stringify({ action:{ a:1 }, idToken:'tok-emp' }))) === 'BAD_REQUEST');
t('empty action', () => code(raw(E0(), JSON.stringify({ action:'', idToken:'tok-emp' }))) === 'BAD_REQUEST');
for (const a of ['nope','__proto__','constructor','toString','hasOwnProperty','prototype','WHOAMI','whoami ']) t(`unknown action "${a}" -> UNKNOWN_ACTION`, () => code(call(E0(), a, {}, 'tok-emp')) === 'UNKNOWN_ACTION');
for (const [label, p] of [['string','x'],['array',[1,2]],['null',null],['number',7],['missing',undefined]]) t(`payload ${label} is normalized to an empty object`, () => {
  const r = raw(E0(), JSON.stringify({ action:'whoami', idToken:'tok-emp', payload:p })); return r.ok && r.data.ignoredFromRequest.length === 0; });
t('payload __proto__ key is dropped and cannot elevate', () => {
  const r = raw(E0(), '{"action":"whoami","idToken":"tok-emp","payload":{"__proto__":{"role":"ADMIN"},"constructor":{"x":1},"role":"ADMIN"}}');
  return r.ok && r.data.role === 'EMPLOYEE' && r.data.ignoredFromRequest.join() === 'role'; });
t('normalizePayload_ returns a plain object', () => { const o = probe.ctx.normalizePayload_([1]); return Object.getPrototypeOf(o) === Object.prototype || Object.getPrototypeOf(o).constructor !== undefined && Object.keys(o).length === 0; });
t('invalid role never reaches a business endpoint even with a valid action', () => code(call(env([ADMIN(), EMP({ Role:'GUEST' })]), 'getClient', { clientId:'CLI-B1' }, 'tok-emp')) === 'ROLE_INVALID');

G('10 Token claims (the signature itself is exercised in group 12)');
t('no token', () => code(call(E0(), 'whoami', {}, null)) === 'NO_TOKEN');
t('non-string token', () => code(call(E0(), 'whoami', {}, 12345)) === 'NO_TOKEN');
t('garbage token', () => code(call(E0(), 'whoami', {}, 'garbage')) === 'INVALID_TOKEN');
t('wrong audience', () => code(call(E0(), 'whoami', {}, 'tok-wrong-aud')) === 'INVALID_TOKEN');
t('wrong issuer', () => code(call(E0(), 'whoami', {}, 'tok-wrong-iss')) === 'INVALID_TOKEN');
t('expired token -> INVALID_TOKEN', () => code(call(E0(), 'whoami', {}, 'tok-expired-at-google')) === 'INVALID_TOKEN');
t('expired token, one second past its exp -> INVALID_TOKEN', () => code(call(E0(), 'whoami', {}, 'tok-expired')) === 'INVALID_TOKEN');
t('expiry is never reported separately: Code.gs contains no TOKEN_EXPIRED path', () => SRC.indexOf('TOKEN_EXPIRED') === -1);
t('unverified email', () => code(call(E0(), 'whoami', {}, 'tok-unverified')) === 'INVALID_TOKEN');
t('missing sub', () => code(call(E0(), 'whoami', {}, 'tok-no-sub')) === 'INVALID_TOKEN');
t('missing GOOGLE_CLIENT_ID property', () => { const e = makeCtx({ Users: [H.slice(), ADMIN()], Clients_Canary: CLIENTS() }, { GOOGLE_CLIENT_ID: '' }); return code(call(e, 'whoami', {}, 'tok-admin')) === 'SERVER_NOT_CONFIGURED'; });

G('11 Phase 1B closeout: T12 deleted row, T15 expiry replay, B2 typo email');

// ---- T12: the guide's "delete Gmail 2's whole row, click whoami -> NOT_AUTHORIZED" ----
const t12 = () => { const e = env([ADMIN(), EMP()]); call(e, 'whoami', {}, 'tok-emp'); e.users.splice(2, 1); pastAuthzWindow(e); return e; };
t('T12: deleting the signed-in row answers NOT_AUTHORIZED', () => code(call(t12(), 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED');
t('T12: it is NOT_AUTHORIZED and never USER_CONFIG_ERROR', () => {
  const c = code(call(t12(), 'whoami', {}, 'tok-emp')); return c === 'NOT_AUTHORIZED' && c !== 'USER_CONFIG_ERROR'; });
t('T12: the refused request carries no data', () => { const r = call(t12(), 'whoami', {}, 'tok-emp'); return r.ok === false && r.data === undefined; });
t('T12: every action is refused for the deleted user, not just whoami', () => {
  const e = t12(); return ['whoami','myClients','getClient'].every(a => code(call(e, a, { clientId:'CLI-A1' }, 'tok-emp')) === 'NOT_AUTHORIZED'); });
t('T12: the other users are unaffected (the admin still works)', () => code(call(t12(), 'whoami', {}, 'tok-admin')) === 'OK');
t('T12: re-adding the row lets the email bind the GoogleSub again', () => {
  const e = t12(); e.users.push(EMP()); const r = call(e, 'whoami', {}, 'tok-emp');
  return r.ok && e.users[2][H.indexOf('GoogleSub')] === '111'; });
// The other half of T12: a broken configuration must never be answered as "no such user".
t('T12: a broken configuration is USER_CONFIG_ERROR, never NOT_AUTHORIZED', () => {
  const duplicate = env([ADMIN(), EMP(), EMP()]);
  const headerless = makeCtx({ Users: [], Clients_Canary: CLIENTS() }, {});
  const noSheet = makeCtx({ Clients_Canary: CLIENTS() }, {});
  const h = H.filter(n => n !== 'Role'), idx = H.indexOf('Role');
  const missingColumn = env([EMP().filter((_, i) => i !== idx)], {}, h);
  return [duplicate, headerless, noSheet, missingColumn].every(e => code(call(e, 'whoami', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'); });
t('T12: an empty roster (header row only) is NOT_AUTHORIZED, not a configuration fault', () => {
  const e = makeCtx({ Users: [H.slice()], Clients_Canary: CLIENTS() }, {});
  return code(call(e, 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED'; });
t('T12: a missing Clients_Canary sheet is USER_CONFIG_ERROR, not a crash', () => {
  const e = makeCtx({ Users: [H.slice(), ['gmail2@gmail.com','111','EMPLOYEE','EMP-A','ACTIVE','ACTIVE']] }, {});
  return code(call(e, 'myClients', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'; });

// ---- T15: "leave the tab open 65 minutes, then replay the original token" ----
t('T15: an expired replay is refused with INVALID_TOKEN, with no separate expiry code', () => {
  const clock = { t: Date.now() };
  const e = env([ADMIN(), EMP()], {}, null, { clock });
  const first = code(call(e, 'whoami', {}, 'tok-emp'));   // valid now, and its identity is cached
  clock.t = Date.now() + 65 * 60 * 1000;                  // 65 minutes later, same token, same cache
  return first === 'OK' && code(call(e, 'whoami', {}, 'tok-emp')) === 'INVALID_TOKEN'; });
t('T15: a cached identity is not served past the token\'s own exp (the cache cannot extend a token\'s life)', () => {
  const clock = { t: Date.now() };
  const e = env([ADMIN(), EMP()], {}, null, { clock });
  call(e, 'whoami', {}, 'tok-emp');
  const cached = JSON.parse(e.cache[cacheKey('tok-emp')]);
  clock.t = (cached.exp + 1) * 1000;                      // one second past the token's exp, entry still in the cache
  return cached.exp > 0 && code(call(e, 'whoami', {}, 'tok-emp')) === 'INVALID_TOKEN'; });
t('T15: a token with no exp claim is refused (no expiry must never mean no expiry)', () =>
  code(call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-no-exp')) === 'INVALID_TOKEN');
t('T15: a token whose exp is not a number is refused', () =>
  code(call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-exp-not-a-number')) === 'INVALID_TOKEN');
t('T15: a stale cache entry does not break a token Google still accepts', () => {
  const e = env([ADMIN(), EMP()]);
  e.cache[cacheKey('tok-emp')] = JSON.stringify({ sub:'111', email:'gmail2@gmail.com', exp: now() - 60 });
  return code(call(e, 'whoami', {}, 'tok-emp')) === 'OK'; });
t('T15: a stale cache entry cannot revive a token Google rejects', () => {
  const e = env([ADMIN(), EMP()]);
  e.cache[cacheKey('tok-expired-at-google')] = JSON.stringify({ sub:'111', email:'gmail2@gmail.com', exp: now() - 60 });
  return code(call(e, 'whoami', {}, 'tok-expired-at-google')) === 'INVALID_TOKEN'; });

// ---- B2: clear the GoogleSub and put a typo in the email ----
const b2 = () => env([ADMIN(), EMP({ Email:'gmail2@gmial.com' })]);
t('B2: a typo in the email with an empty GoogleSub answers NOT_AUTHORIZED', () => code(call(b2(), 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED');
t('B2: the typo row is not bound and no cell is written', () => {
  const e = b2(); const r = call(e, 'whoami', {}, 'tok-emp');
  return !r.ok && r.data === undefined && e.users[2][H.indexOf('GoogleSub')] === '' && e.users[2][0] === 'gmail2@gmial.com'; });
t('B2: the refusal repeats on a second click (it is not a one-off)', () => {
  const e = b2(); return code(call(e, 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED' && code(call(e, 'whoami', {}, 'tok-emp')) === 'NOT_AUTHORIZED'; });
t('B2: fixing the email lets the same token bind and work, so the typo was the cause', () => {
  const e = b2(); call(e, 'whoami', {}, 'tok-emp'); e.users[2][0] = 'gmail2@gmail.com';
  const r = call(e, 'whoami', {}, 'tok-emp');
  return r.ok && r.data.employeeId === 'EMP-A' && e.users[2][H.indexOf('GoogleSub')] === '111'; });
t('B2: the typo row never authorizes anyone else', () => code(call(b2(), 'whoami', {}, 'tok-stranger')) === 'NOT_AUTHORIZED');

t('the authorization cache lasts 10 seconds: an edit lands within the window and not before', () => {
  const e = env([ADMIN(), EMP()]);
  const before = call(e, 'whoami', {}, 'tok-emp').data.role;          // EMPLOYEE, and now cached
  e.users[2][H.indexOf('Role')] = 'ADMIN';                            // the admin changes the sheet
  const inside = call(e, 'whoami', {}, 'tok-emp').data.role;          // still cached: within the 10 seconds
  e.clock.t += 11 * 1000;                                             // eleven seconds later
  const after = call(e, 'whoami', {}, 'tok-emp').data.role;           // re-read from the sheet
  return before === 'EMPLOYEE' && inside === 'EMPLOYEE' && after === 'ADMIN'; });
t('a configuration fault is reported as soon as the window closes, and is never itself cached', () => {
  const e = env([ADMIN(), EMP()]);
  call(e, 'whoami', {}, 'tok-emp');
  e.users.push(EMP());                                                // duplicate email -> config fault
  const inside = code(call(e, 'whoami', {}, 'tok-emp'));              // the 10-second window still applies
  pastAuthzWindow(e);
  const first = code(call(e, 'whoami', {}, 'tok-emp'));
  const second = code(call(e, 'whoami', {}, 'tok-emp'));              // and it keeps being reported
  return inside === 'OK' && first === 'USER_CONFIG_ERROR' && second === 'USER_CONFIG_ERROR'; });

// ---- The three codes must stay distinct: none of them may swap with another ----
t('closeout: each failure keeps its own code and none of them swap', () => {
  const seen = {
    deletedRow: code(call(t12(), 'whoami', {}, 'tok-emp')),
    typoEmail: code(call(b2(), 'whoami', {}, 'tok-emp')),
    expired: code(call(env([ADMIN(), EMP()]), 'whoami', {}, 'tok-expired-at-google')),
    duplicate: code(call(env([ADMIN(), EMP(), EMP()]), 'whoami', {}, 'tok-emp')),
    headerless: code(call(makeCtx({ Users: [], Clients_Canary: CLIENTS() }, {}), 'whoami', {}, 'tok-emp'))
  };
  return seen.deletedRow === 'NOT_AUTHORIZED' && seen.typoEmail === 'NOT_AUTHORIZED'
    && seen.expired === 'INVALID_TOKEN' && seen.duplicate === 'USER_CONFIG_ERROR' && seen.headerless === 'USER_CONFIG_ERROR'; });

G('12 Local signature verification (V-01)');
t('a correctly signed token is accepted', () => code(call(E0(), 'whoami', {}, 'tok-emp')) === 'OK');
t('a token signed by any other key is refused', () => code(call(E0(), 'whoami', {}, 'tok-signed-by-someone-else')) === 'INVALID_TOKEN');
t('a token with one character of signature changed is refused', () => code(call(E0(), 'whoami', {}, 'tok-tampered')) === 'INVALID_TOKEN');
t('alg "none" is refused, whatever the signature field holds', () => code(call(E0(), 'whoami', {}, 'tok-alg-none')) === 'INVALID_TOKEN');
t('alg HS256 is refused (no algorithm confusion)', () => code(call(E0(), 'whoami', {}, 'tok-alg-hs256')) === 'INVALID_TOKEN');
t('an unknown kid is refused', () => code(call(E0(), 'whoami', {}, 'tok-unknown-kid')) === 'INVALID_TOKEN');
t('a token with no kid is refused', () => code(call(E0(), 'whoami', {}, 'tok-no-kid')) === 'INVALID_TOKEN');
t('a token that is not three dot-separated parts is refused', () => ['a.b', 'a.b.c.d', 'not-a-jwt'].every(t => code(call(E0(), 'whoami', {}, t)) === 'INVALID_TOKEN'));
t('Google keys unreachable and nothing cached -> AUTH_UNAVAILABLE, not a guess', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {}, { jwksFail: true });
  return code(call(e, 'whoami', {}, 'tok-emp')) === 'AUTH_UNAVAILABLE'; });
t('an empty key set is AUTH_UNAVAILABLE too', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {}, { jwksEmpty: true });
  return code(call(e, 'whoami', {}, 'tok-emp')) === 'AUTH_UNAVAILABLE'; });
t('cached keys keep working when Google is unreachable later', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {});
  const first = code(call(e, 'whoami', {}, 'tok-emp'));
  e.ctx.UrlFetchApp.fetch = () => ({ getResponseCode: () => 500, getContentText: () => 'down' });
  const second = code(call(e, 'whoami', {}, 'tok-emp-renamed'));
  return first === 'OK' && second === 'OK'; });
t('the keys are fetched once and then cached, not per request', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {});
  let calls = 0; const real = e.ctx.UrlFetchApp.fetch;
  e.ctx.UrlFetchApp.fetch = u => { calls++; return real(u); };
  call(e, 'whoami', {}, 'tok-emp'); call(e, 'whoami', {}, 'tok-emp-renamed'); call(e, 'whoami', {}, 'tok-stranger');
  return calls === 1; });
t('a rejected token is remembered, so the repeat never reaches the verifier', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {});
  let verifies = 0; const realVerify = e.ctx.verifyJwt_;
  e.ctx.verifyJwt_ = t => { verifies++; return realVerify(t); };
  const a = code(call(e, 'whoami', {}, 'tok-tampered'));
  const b = code(call(e, 'whoami', {}, 'tok-tampered'));
  return a === 'INVALID_TOKEN' && b === 'INVALID_TOKEN' && verifies === 1; });
t('no request makes a tokeninfo call any more: the only outbound URL is the key set', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, {});
  const seen = []; const real = e.ctx.UrlFetchApp.fetch;
  e.ctx.UrlFetchApp.fetch = u => { seen.push(String(u)); return real(u); };
  call(e, 'whoami', {}, 'tok-emp'); call(e, 'whoami', {}, 'garbage'); call(e, 'whoami', {}, 'tok-tampered');
  return seen.length > 0 && seen.every(u => u.indexOf('oauth2/v3/certs') !== -1); });
t('the backend source contains no tokeninfo call at all', () => SRC.indexOf('tokeninfo') === -1);

G('13 A broken Clients sheet is a configuration fault, never a plausible answer (T12, Clients side)');
const clientsSheet = rows => makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: rows }, {});
t('an empty Clients sheet answers USER_CONFIG_ERROR, not an empty client list', () =>
  code(call(clientsSheet([]), 'myClients', {}, 'tok-emp')) === 'USER_CONFIG_ERROR');
t('a Clients sheet with a renamed column answers USER_CONFIG_ERROR, never one {} per client', () => {
  const r = call(clientsSheet([['ID','Owner','Title'],['CLI-A1','EMP-A','CANARY-A-Alice']]), 'allClients', {}, 'tok-admin');
  return !r.ok && r.error.code === 'USER_CONFIG_ERROR' && r.data === undefined; });
for (const missing of ['ClientID','EmployeeID','Name']) t(`a Clients sheet with no ${missing} column answers USER_CONFIG_ERROR`, () => {
  const h = ['ClientID','EmployeeID','Name'].filter(n => n !== missing);
  const row = ['CLI-A1','EMP-A','CANARY-A-Alice'].filter((_, i) => ['ClientID','EmployeeID','Name'][i] !== missing);
  return code(call(clientsSheet([h, row]), 'myClients', {}, 'tok-emp')) === 'USER_CONFIG_ERROR'; });
t('a short row answers USER_CONFIG_ERROR instead of leaking "undefined" into a name', () =>
  code(call(clientsSheet([['ClientID','EmployeeID','Name'],['CLI-A1','EMP-A']]), 'allClients', {}, 'tok-admin')) === 'USER_CONFIG_ERROR');
t('a row with no ClientID answers USER_CONFIG_ERROR', () =>
  code(call(clientsSheet([['ClientID','EmployeeID','Name'],['','EMP-A','CANARY-A-Alice']]), 'allClients', {}, 'tok-admin')) === 'USER_CONFIG_ERROR');
t('blank rows are skipped and the real rows still read', () => {
  const r = call(clientsSheet([['ClientID','EmployeeID','Name'],['','',''],['CLI-A1','EMP-A','CANARY-A-Alice']]), 'myClients', {}, 'tok-emp');
  return r.ok && r.data.length === 1 && r.data[0].name === 'CANARY-A-Alice'; });
t('the extra columns a real sheet carries do not break it (headers are matched by name)', () => {
  const r = call(clientsSheet([['Notes','ClientID','Name','EmployeeID'],['x','CLI-A1','CANARY-A-Alice','EMP-A']]), 'myClients', {}, 'tok-emp');
  return r.ok && r.data.length === 1 && r.data[0].clientId === 'CLI-A1'; });
t('a valid Clients sheet still answers normally', () => {
  const e = clientsSheet(CLIENTS());
  return code(call(e, 'myClients', {}, 'tok-emp')) === 'OK'
    && call(e, 'allClients', {}, 'tok-admin').data.length === 5
    && code(call(e, 'getClient', { clientId:'CLI-A1' }, 'tok-emp')) === 'OK'; });
t('the Clients fault is not a per-user answer: the admin is refused too', () =>
  code(call(clientsSheet([['ID','Owner','Title']]), 'allClients', {}, 'tok-admin')) === 'USER_CONFIG_ERROR');

G('14 Phase 2 dashboard: real numbers, from the session, never from the browser');
// The product store is its own workbook; these fixtures are the four tabs the screens read.
const STAFF = () => [['EmployeeID','Name','RoomID','EmployeeSharePct','Status','BookingsTab'],
  ['EMP-A','ياسمين','R1',70,'ACTIVE','BookEMP-A'],['EMP-B','منة','R2',65,'ACTIVE','BookEMP-B']];
const ROOMS = () => [['RoomID','Name','OpenFrom','OpenTo'],['R1','غرفة 1','10:00','18:00'],['R2','غرفة 2','12:00','20:00']];
const BOOK_HEAD = ['BookingID','Date','Time','DurationMin','RoomID','EmployeeID','ClientName','Status','Amount','Paid','Method','Notes','PatientCode','PackageID','CreatedBy'];
const PACK_HEAD = ['PackageID','PatientCode','EmployeeID','Size','Price','PurchasedAt','ExpiresAt','Remaining','Status'];
const PACK = (o) => PACK_HEAD.map(h => o[h] !== undefined ? o[h] : '');
const PACKAGES = () => [PACK_HEAD];
const PAT_HEAD = ['PatientCode','Name','Phone','EmployeeID','CreatedAt'];
const PAT = (o) => PAT_HEAD.map(h => o[h] !== undefined ? o[h] : '');
// Each patient belongs to the employee who registered them.
const PATIENTS = () => [PAT_HEAD,
  PAT({ PatientCode:'PT-0001', Name:'منة الله', EmployeeID:'EMP-A' }),
  PAT({ PatientCode:'PT-0002', Name:'يوسف', EmployeeID:'EMP-A' }),
  PAT({ PatientCode:'PT-0003', Name:'أميرة', EmployeeID:'EMP-A' }),
  PAT({ PatientCode:'PT-0004', Name:'نور', EmployeeID:'EMP-A' }),
  PAT({ PatientCode:'PT-0005', Name:'سلمى', EmployeeID:'EMP-B' }),
  PAT({ PatientCode:'PT-0006', Name:'هدى', EmployeeID:'EMP-B' })];
const PAY_HEAD = ['PaymentID','Date','BookingID','Amount','Method','EmployeeID','EmployeeShare','AdminShare','RecordedAt'];
const cairoIso = (offsetDays) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric',
  month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + (offsetDays || 0) * 86400000));
const cairoDow = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', weekday: 'short' })
  .formatToParts(new Date()).find(x => x.type === 'weekday').value.replace(/Mon/, '1').replace(/Tue/, '2')
  .replace(/Wed/, '3').replace(/Thu/, '4').replace(/Fri/, '5').replace(/Sat/, '6').replace(/Sun/, '7'));
const weekStartIso = () => cairoIso(-((cairoDow() + 1) % 7));
const BOOK = (o) => BOOK_HEAD.map(h => o[h] !== undefined ? o[h] : '');
const PAY = (o) => PAY_HEAD.map(h => o[h] !== undefined ? o[h] : '');
const BOOKINGS = () => [BOOK_HEAD,
  BOOK({ BookingID:'B1', Date:cairoIso(0), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'منة الله', Status:'COMPLETED', Amount:250, Paid:'TRUE' }),
  BOOK({ BookingID:'B2', Date:cairoIso(0), Time:'23:30', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'يوسف', Status:'SCHEDULED', Amount:250, Paid:'FALSE' }),
  BOOK({ BookingID:'B3', Date:cairoIso(0), Time:'13:00', RoomID:'R2', EmployeeID:'EMP-B', ClientName:'سلمى', Status:'SCHEDULED', Amount:400, Paid:'FALSE' }),
  BOOK({ BookingID:'B4', Date:cairoIso(0), Time:'15:00', RoomID:'R2', EmployeeID:'EMP-B', ClientName:'هدى', Status:'CANCELLED', Amount:400, Paid:'FALSE' }),
  BOOK({ BookingID:'B5', Date:cairoIso(1), Time:'10:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'أميرة', Status:'SCHEDULED', Amount:250, Paid:'FALSE' }),
  BOOK({ BookingID:'B6', Date:cairoIso(0), Time:'12:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'نور', Status:'DONE-ISH', Amount:250, Paid:'FALSE' })];
// Each employee keeps their sessions in their own tab, and Staff says which tab is whose. These fixtures describe
// sessions flat and this splits them into those tabs, so a test still reads as the situation it describes.
const tabsFor = (bookRows, staffRows) => {
  const head = bookRows[0], ei = head.indexOf('EmployeeID'), out = {};
  // Every employee named in Staff has a tab, even before anything is booked into it.
  const rows = staffRows || STAFF();
  const si = rows[0].indexOf('EmployeeID');
  rows.slice(1).forEach(r => {
    const id = String(r[si] || '').trim();
    if (id) out['Book' + id] = [head.slice()];
  });
  bookRows.slice(1).forEach(r => {
    const id = String(r[ei] || 'EMP-A').trim() || 'EMP-A';
    if (!out['Book' + id]) out['Book' + id] = [head.slice()];
    out['Book' + id].push(r);
  });
  return out;
};
const EXP_HEAD = ['ExpenseID','Date','Month','Item','Category','Amount','Method','Notes'];
const EXP = (o) => EXP_HEAD.map(h => o[h] !== undefined ? o[h] : '');
const EXPENSES = () => [EXP_HEAD,
  EXP({ ExpenseID:'EXP-1', Date:cairoIso(0), Month:cairoIso(0).slice(0,7), Item:'إيجار الشهر', Category:'إيجار', Amount:1000, Method:'CASH' }),
  EXP({ ExpenseID:'EXP-2', Date:cairoIso(0), Month:cairoIso(0).slice(0,7), Item:'نت', Category:'مرافق', Amount:300, Method:'CASH' })];
const STORE = (o) => {
  o = o || {};
  const store = {};
  store['المصروفات'] = o.expenses || EXPENSES();
  store.Packages = o.packages || PACKAGES();
  if (o.staff !== null) store.Staff = o.staff || STAFF();
  if (o.rooms !== null) store.Rooms = o.rooms || ROOMS();
  if (o.payments !== null) store.Payments = o.payments || PAYMENTS();
  if (o.patients !== null) store.Patients = o.patients || PATIENTS();
  Object.assign(store, tabsFor(o.bookings || BOOKINGS(), store.Staff));
  return store;
};
const tabRows = (e, id) => e.store['Book' + id] || [];
const allTabs = (e) => ['EMP-A', 'EMP-B'].reduce((a, i) => a.concat(tabRows(e, i)), []);
const PAYMENTS = () => [PAY_HEAD,
  PAY({ PaymentID:'P1', Date:cairoIso(0), BookingID:'B1', Amount:250, Method:'CASH', EmployeeID:'EMP-A', EmployeeShare:175, AdminShare:75 }),
  PAY({ PaymentID:'P2', Date:cairoIso(0), BookingID:'B3', Amount:400, Method:'CASH', EmployeeID:'EMP-B', EmployeeShare:260, AdminShare:140 }),
  PAY({ PaymentID:'P3', Date:weekStartIso(), BookingID:'B1', Amount:100, Method:'WALLET', EmployeeID:'EMP-A', EmployeeShare:70, AdminShare:30 }),
  PAY({ PaymentID:'P4', Date:cairoIso(-((cairoDow() + 1) % 7) - 1), BookingID:'B1', Amount:900, Method:'CASH', EmployeeID:'EMP-A', EmployeeShare:630, AdminShare:270 })];
const dashEnv = (o) => {
  o = o || {};
  return makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() },
    { MEEAD_DB_ID: o.noDb ? '' : 'DB1' },
    { store: o.store || STORE() });
};
const dash = (e, token) => call(e, 'dashboard', {}, token || 'tok-admin');
t('the admin gets the whole place: today\'s five rows, counted by status', () => {
  const r = dash(dashEnv());
  return r.ok && r.data.scope === 'ADMIN' && r.data.todayStats.sessions === 5
    && r.data.todayStats.booked === 2 && r.data.todayStats.completed === 1 && r.data.todayStats.cancelled === 1
    && r.data.todayStats.noshow === 0; });
t('a DisplayName column, when the sheet has one, is the name both screens show', () => {
  const H7 = H.concat(['DisplayName']);
  const users = [H7, USER({ Email:'gmail1@gmail.com', Role:'ADMIN' }).concat(['ياسين اشرف']),
                 USER({ Email:'gmail2@gmail.com', Role:'EMPLOYEE', EmployeeID:'EMP-A' }).concat(['ياسمين'])];
  const store = STORE({});
  const e = makeCtx({ Users: users, Clients_Canary: CLIENTS() }, { MEEAD_DB_ID: 'DB1' }, { store: store });
  e.store = store;
  const adm = call(e, 'whoami', {}, 'tok-admin');
  const emp = call(e, 'whoami', {}, 'tok-emp');
  const d = call(e, 'dashboard', {}, 'tok-admin');
  return adm.ok && adm.data.name === 'ياسين اشرف' && emp.ok && emp.data.name === 'ياسمين' && d.ok && d.data.me.name === 'ياسين اشرف';
});
t('a sheet with no DisplayName column still names the admin from Google, as before', () => {
  const e = dashEnv();
  const adm = call(e, 'whoami', {}, 'tok-admin-named');
  return adm.ok && adm.data.name === 'ياسين اشرف';
});
t('whoami carries the name a screen should show: Staff for an employee, Google for the admin', () => {
  const e = dashEnv();
  const emp = call(e, 'whoami', {}, 'tok-emp');
  const adm = call(e, 'whoami', {}, 'tok-admin-named');
  return emp.ok && emp.data.name === 'ياسمين' && adm.ok && adm.data.name === 'ياسين اشرف';
});
t('an employee whose EmployeeID is not in Staff is told, not shown a day of zeros', () => {
  const store = STORE({});
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP({ EmployeeID:'EMP-Z' })], Clients_Canary: CLIENTS() },
    { MEEAD_DB_ID: 'DB1' }, { store: store });
  e.store = store;
  const d = call(e, 'dashboard', {}, 'tok-emp');
  const b = call(e, 'bookings', { date: cairoIso(0) }, 'tok-emp');
  return code(d) === 'NOT_LINKED' && code(b) === 'NOT_LINKED';
});
t('the admin keeps working with no Staff row, and shows the Google name from the token', () => {
  const store = STORE({});
  const e = makeCtx({ Users: [H.slice(), ADMIN()], Clients_Canary: CLIENTS() }, { MEEAD_DB_ID: 'DB1' }, { store: store });
  e.store = store;
  const r = call(e, 'dashboard', {}, 'tok-admin-named');
  return r.ok && r.data.scope === 'ADMIN' && r.data.me.name === 'ياسين اشرف';
});
t('the employee gets only their own rows (Employee Data Isolation holds on the new action)', () => {
  const r = dash(dashEnv(), 'tok-emp');
  return r.ok && r.data.scope === 'EMPLOYEE' && r.data.todayStats.sessions === 3
    && r.data.todayStats.booked === 1 && r.data.todayStats.completed === 1; });
t('a booking with an unknown status counts in the day but as neither booked nor completed', () => {
  const r = dash(dashEnv());
  return r.ok && r.data.todayStats.sessions === 5 && r.data.todayStats.booked + r.data.todayStats.completed === 3; });
t('capacity comes from the rooms in scope: both rooms for the admin, only their own for the employee', () => {
  const a = dash(dashEnv()), m = dash(dashEnv(), 'tok-emp');
  return a.data.todayStats.capacity === 16 && m.data.todayStats.capacity === 8; });
t('open slots are what is left', () => dash(dashEnv()).data.todayStats.open === 13);
t('an overbooked day reports 0 open, not a minus', () => {
  const store = STORE({ rooms: [['RoomID','Name','OpenFrom','OpenTo'],['R1','غرفة 1','10:00','11:00']], payments: [PAY_HEAD],
    bookings: [BOOK_HEAD, BOOK({ BookingID:'B1', Date:cairoIso(0), Time:'10:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'x', Status:'SCHEDULED', Amount:1 }),
      BOOK({ BookingID:'B2', Date:cairoIso(0), Time:'10:30', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'y', Status:'SCHEDULED', Amount:1 })] });
  return dash(dashEnv({ store: store })).data.todayStats.open === 0; });
t('money: the admin sees what the place took, the employee sees their own share', () => {
  const a = dash(dashEnv()), m = dash(dashEnv(), 'tok-emp');
  return a.data.money.today === 750 && a.data.money.todayPayments === 3
    && m.data.money.today === 245 && m.data.money.todayPayments === 2; });
t('the week starts on Saturday: the week start is in, the day before it is out', () => {
  const a = dash(dashEnv());
  return a.data.weekStart === weekStartIso() && a.data.money.week === 750; });
t('next sessions: scheduled only, in time order, the employee\'s own only', () => {
  const a = dash(dashEnv()), m = dash(dashEnv(), 'tok-emp');
  const key = x => x.date + ' ' + x.time;
  const sorted = a.data.next.map(key).every((k, i, all) => i === 0 || all[i - 1] <= k);
  const names = a.data.next.map(x => x.client);
  return sorted && a.data.next.length <= 5
    && names.indexOf('هدى') === -1 && names.indexOf('نور') === -1
    && names.indexOf('أميرة') !== -1
    && m.data.next.every(x => x.client === 'يوسف' || x.client === 'أميرة'); });
t('a next row carries what the list shows: time, client, room name, amount, paid flag', () => {
  const n = dash(dashEnv()).data.next.filter(x => x.client === 'أميرة')[0];
  return !!n && n.time === '10:00' && n.room === 'غرفة 1' && n.amount === 250 && n.paid === false; });
t('the employee\'s own name, room and share come from Staff, not from the request', () => {
  const r = dash(dashEnv(), 'tok-emp');
  return r.data.me.name === 'ياسمين' && r.data.me.room === 'غرفة 1' && r.data.me.sharePct === 70; });
t('a forged scope in the payload changes nothing', () => {
  const r = call(dashEnv(), 'dashboard', { role:'ADMIN', employeeId:'EMP-B', scope:'ADMIN' }, 'tok-emp');
  return r.ok && r.data.scope === 'EMPLOYEE' && r.data.todayStats.sessions === 3; });
t('dashboard needs a token like every other action', () => code(call(dashEnv(), 'dashboard', {}, null)) === 'NO_TOKEN');
t('route_ refuses the dashboard to an unknown role', () => throwsCode(() => probe.ctx.route_('dashboard', {}, { role:'OWNER' })) === 'FORBIDDEN');
t('an employee row with no EmployeeID is refused before any data is read', () =>
  code(call(env([ADMIN(), EMP({ EmployeeID:'' })]), 'dashboard', {}, 'tok-emp')) === 'EMPLOYEE_ID_MISSING');
t('no store configured -> STORE_NOT_READY, never a screen of zeros', () => code(dash(dashEnv({ noDb: true }))) === 'STORE_NOT_READY');
t('a missing tab -> STORE_NOT_READY', () => {
  const store = STORE({ payments: null });
  return code(dash(dashEnv({ store: store }))) === 'STORE_NOT_READY'; });
t('a renamed column -> STORE_NOT_READY', () => {
  const store = STORE({ payments: PAYMENTS(), bookings: [['ID','Date','Time','DurationMin','RoomID','EmployeeID','ClientName','Status','Amount','Paid','Method','Notes']] });
  return code(dash(dashEnv({ store: store }))) === 'STORE_NOT_READY'; });
t('a workbook that cannot be opened -> STORE_NOT_READY', () => {
  const e = makeCtx({ Users: [H.slice(), ADMIN(), EMP()], Clients_Canary: CLIENTS() }, { MEEAD_DB_ID: 'OTHER' }, { store: {} });
  return code(dash(e)) === 'STORE_NOT_READY'; });
t('a time typed as a fraction of a day reads as HH:mm', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD, BOOK({ BookingID:'B2', Date:cairoIso(0), Time:0.5, RoomID:'R1', EmployeeID:'EMP-A', ClientName:'typed', Status:'SCHEDULED', Amount:1 })] });
  // Read it from the day list, not from the next-up list: that one only holds sessions later than the moment the
  // test runs, so the assertion would pass in the morning and fail in the afternoon.
  return call(dashEnv({ store: store }), 'bookings', { date: cairoIso(0) }, 'tok-admin').data.bookings[0].time === '12:00'; });
t('a blank row in the middle of a tab is ignored', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD, BOOK({ BookingID:'B1', Date:cairoIso(0), Time:'10:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'x', Status:'SCHEDULED', Amount:1 }),
      ['','','','','','','','','','','',''], BOOK({ BookingID:'B2', Date:cairoIso(0), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'y', Status:'SCHEDULED', Amount:1 })] });
  return dash(dashEnv({ store: store })).data.todayStats.sessions === 2; });
t('Code.gs itself never opens a spreadsheet for product data (Store.gs owns it)', () => {
  const code = fs.readFileSync(CODE_PATH, 'utf8');
  return code.indexOf('openById') === -1 && code.indexOf('storeDashboard_') !== -1; });

G('15 Bookings: add, edit, and the day list, all through Store.gs');
const bookEnv = (o) => {
  o = o || {};
  const store = o.store || STORE();
  const e = dashEnv({ store: store });
  e.store = store;
  return e;
};
const lastBooking = (e, id) => { const t = tabRows(e, id || 'EMP-A'); return t[t.length - 1]; };
const bookCol = (name) => BOOK_HEAD.indexOf(name);
t('an employee adds a booking and it lands on their own row, whatever the payload says', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-emp');
  const row = lastBooking(e);
  return r.ok && /^BK-\d{8}-[0-9A-F]{4}$/.test(r.data.bookingId)
    && row[bookCol('EmployeeID')] === 'EMP-A' && row[bookCol('ClientName')] === 'سارة'
    && row[bookCol('Status')] === 'SCHEDULED' && row[bookCol('Date')] === cairoIso(2);
});
t('an admin books for another employee by naming them', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'هدى', amount: 300, employeeId: 'EMP-B' }, 'tok-admin');
  return r.ok && lastBooking(e, 'EMP-B')[bookCol('ClientName')] === 'هدى'
    && tabRows(e, 'EMP-A').filter(x => x[bookCol('ClientName')] === 'هدى').length === 0;
});
t('an admin booking with no employee is refused rather than guessed', () =>
  code(call(bookEnv(), 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'x', amount: 1 }, 'tok-admin')) === 'BAD_BOOKING');
t('two live bookings cannot share a room at the same minute', () =>
  code(call(bookEnv(), 'addBooking', { date: cairoIso(0), time: '23:30', roomId: 'R1', clientName: 'x', amount: 1, employeeId: 'EMP-B' }, 'tok-admin')) === 'BOOKING_CLASH');
t('one person cannot be in two rooms at the same minute', () =>
  code(call(bookEnv(), 'addBooking', { date: cairoIso(0), time: '23:30', roomId: 'R2', clientName: 'x', amount: 1 }, 'tok-emp')) === 'BOOKING_CLASH');
t('a cancelled booking at that minute does not block a new one', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD, BOOK({ BookingID:'B9', Date:cairoIso(0), Time:'09:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'ملغي', Status:'CANCELLED', Amount:100 })] });
  return code(call(bookEnv({ store: store }), 'addBooking', { date: cairoIso(0), time: '09:00', roomId: 'R1', clientName: 'x', amount: 1, employeeId: 'EMP-B' }, 'tok-admin')) === 'OK';
});
for (const bad of [{ clientName: '' }, { time: 'noon' }, { roomId: 'R9' }, { amount: -5 }, { date: '' }]) {
  t(`a booking with ${JSON.stringify(bad)} is BAD_BOOKING`, () => {
    const p = Object.assign({ date: cairoIso(3), time: '10:00', roomId: 'R1', clientName: 'x', amount: 100, employeeId: 'EMP-B' }, bad);
    return code(call(bookEnv(), 'addBooking', p, 'tok-admin')) === 'BAD_BOOKING';
  });
}
t('a session tab that Staff names but the workbook does not have is STORE_NOT_READY, never a quiet zero', () => {
  const store = STORE();
  delete store['BookEMP-B'];
  return code(dash(dashEnv({ store: store }))) === 'STORE_NOT_READY';
});
t('two employees may not share one session tab', () => {
  const staff = [['EmployeeID','Name','RoomID','EmployeeSharePct','Status','BookingsTab'],
    ['EMP-A','ياسمين','R1',70,'ACTIVE','BookOne'],['EMP-B','منة','R2',65,'ACTIVE','BookOne']];
  const store = STORE({ staff: staff });
  return code(dash(dashEnv({ store: store }))) === 'STORE_NOT_READY';
});
t('an employee row with no tab named is STORE_NOT_READY', () => {
  const staff = [['EmployeeID','Name','RoomID','EmployeeSharePct','Status','BookingsTab'],['EMP-A','ياسمين','R1',70,'ACTIVE','']];
  return code(dash(dashEnv({ store: STORE({ staff: staff }) }))) === 'STORE_NOT_READY';
});
t('a row belongs to the employee whose tab it sits in, whatever its EmployeeID column says', () => {
  const rows = [BOOK_HEAD, BOOK({ BookingID:'BX', Date:cairoIso(0), Time:'09:00', RoomID:'R1', EmployeeID:'EMP-B', ClientName:'مكتوب غلط', Status:'SCHEDULED', Amount:1 })];
  const store = STORE({ bookings: [BOOK_HEAD] });
  store['BookEMP-A'].push(rows[1]);   // the row physically sits in ياسمين's tab
  const d = call(dashEnv({ store: store }), 'bookings', { date: cairoIso(0) }, 'tok-admin').data;
  const bx = d.bookings.filter(b => b.bookingId === 'BX')[0];
  // It is ياسمين's session because it sits in her tab, and the other tab still holds nothing but its header.
  return bx && bx.employeeId === 'EMP-A' && store['BookEMP-B'].length === 1;
});
t('an added session is written into the employee\'s own tab, not a shared one', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const inB = tabRows(e, 'EMP-B').filter(x => String(x[bookCol('BookingID')]).trim() === r.data.bookingId).length;
  const inA = tabRows(e, 'EMP-A').filter(x => String(x[bookCol('BookingID')]).trim() === r.data.bookingId).length;
  return r.ok && inB === 1 && inA === 0;
});
t('the day list is the scope: the employee sees only their own rows, in time order', () => {
  const r = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-emp');
  return r.ok && r.data.bookings.every(b => b.employeeId === 'EMP-A') && r.data.bookings.map(b => b.time).join() === '11:00,12:00,23:30'
    && r.data.bookings[0].room === 'غرفة 1' && r.data.bookings[0].status === 'COMPLETED';
});
t('the admin sees the whole day', () => call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin').data.bookings.length === 5);
t('the day comes with the rooms and the people the form may use, and an employee only ever gets themselves', () => {
  const a = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin').data;
  const m = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-emp').data;
  return a.rooms.length === 2 && a.staff.length === 2 && m.staff.length === 1 && m.staff[0].employeeId === 'EMP-A';
});
t('an edit sets the status and the money flags on the row', () => {
  const e = bookEnv();
  const r = call(e, 'updateBooking', { bookingId: 'B2', status: 'COMPLETED', paid: true, method: 'CASH' }, 'tok-emp');
  const row = tabRows(e, 'EMP-A').filter(x => x[bookCol('BookingID')] === 'B2')[0];
  return r.ok && row[bookCol('Status')] === 'COMPLETED' && row[bookCol('Paid')] === 'TRUE' && row[bookCol('Method')] === 'CASH';
});
t('a session imported with no time can be edited without inventing one', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD, BOOK({ BookingID:'B7', Date:cairoIso(1), Time:'', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'من الشيت', Status:'COMPLETED', Amount:500, Paid:'FALSE' })] });
  const e = bookEnv({ store: store });
  const r = call(e, 'updateBooking', { bookingId: 'B7', paid: true }, 'tok-emp');
  const row = tabRows(e, 'EMP-A')[1];
  return r.ok && row[bookCol('Paid')] === 'TRUE' && row[bookCol('Time')] === '' && row[bookCol('ClientName')] === 'من الشيت';
});
t('a new booking still needs a time, whatever the imported rows look like', () =>
  code(call(bookEnv(), 'addBooking', { date: cairoIso(2), time: '', roomId: 'R1', clientName: 'x', amount: 1, employeeId: 'EMP-B' }, 'tok-admin')) === 'BAD_BOOKING');
t('two sessions with no time do not clash with each other', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD,
      BOOK({ BookingID:'B8', Date:cairoIso(1), Time:'', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'أ', Status:'COMPLETED', Amount:500 }),
      BOOK({ BookingID:'B9', Date:cairoIso(1), Time:'', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'ب', Status:'COMPLETED', Amount:500 })] });
  const e = bookEnv({ store: store });
  return code(call(e, 'updateBooking', { bookingId: 'B8', paid: true }, 'tok-emp')) === 'OK'
    && code(call(e, 'updateBooking', { bookingId: 'B9', paid: true }, 'tok-emp')) === 'OK';
});
t('the day puts sessions with a time first and the untimed ones after', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD,
      BOOK({ BookingID:'B1', Date:cairoIso(1), Time:'', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'بدون وقت', Status:'COMPLETED', Amount:100 }),
      BOOK({ BookingID:'B2', Date:cairoIso(1), Time:'10:00', RoomID:'R2', EmployeeID:'EMP-A', ClientName:'بعشرة', Status:'SCHEDULED', Amount:100 })] });
  const r = call(bookEnv({ store: store }), 'bookings', { date: cairoIso(1) }, 'tok-emp');
  return r.ok && r.data.bookings.map(b => b.client).join() === 'بعشرة,بدون وقت';
});
t('an employee cannot edit another employee\'s booking: it looks exactly like a missing one', () =>
  code(call(bookEnv(), 'updateBooking', { bookingId: 'B3', status: 'CANCELLED' }, 'tok-emp')) === 'NOT_FOUND');
t('an unknown booking id is NOT_FOUND', () =>
  code(call(bookEnv(), 'updateBooking', { bookingId: 'BK-NOPE', status: 'CANCELLED' }, 'tok-admin')) === 'NOT_FOUND');
t('an edit that would double-book the room is refused', () =>
  code(call(bookEnv(), 'updateBooking', { bookingId: 'B1', time: '23:30' }, 'tok-emp')) === 'BOOKING_CLASH');
t('a status outside the four approved values is refused', () =>
  code(call(bookEnv(), 'updateBooking', { bookingId: 'B2', status: 'PENDING' }, 'tok-emp')) === 'BAD_BOOKING');
t('bookings and writes need a token like everything else', () => {
  const e = bookEnv();
  return code(call(e, 'bookings', {}, null)) === 'NO_TOKEN'
    && code(call(e, 'addBooking', { date: cairoIso(4), time: '10:00', roomId: 'R1', clientName: 'x', amount: 1 }, null)) === 'NO_TOKEN';
});
t('route_ refuses the write actions to an unknown role', () =>
  ['bookings', 'addBooking', 'updateBooking'].every(a => throwsCode(() => probe.ctx.route_(a, {}, { role: 'OWNER' })) === 'FORBIDDEN'));
t('a booking write with no store is STORE_NOT_READY, not a silent success', () =>
  code(call(dashEnv({ noDb: true }), 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'x', amount: 1, employeeId: 'EMP-B' }, 'tok-admin')) === 'STORE_NOT_READY');

G('16 Payments: one row per payment, and the flag and the money move together');
const payEnv = (o) => {
  o = o || {};
  const store = o.store || STORE();
  const e = dashEnv({ store: store });
  e.store = store;
  return e;
};
const payCol = (name) => PAY_HEAD.indexOf(name);
const payRows = (e) => e.store.Payments.slice(1).filter(r => String(r[payCol('PaymentID')]).trim() !== '');
const bookRow = (e, id) => allTabs(e).filter(r => String(r[bookCol('BookingID')]).trim() === id)[0];
t('paying a session writes one payment row, split by the employee percentage', () => {
  const e = payEnv();
  const r = call(e, 'payBooking', { bookingId: 'B2', method: 'CASH' }, 'tok-admin');
  const row = payRows(e).filter(x => x[payCol('BookingID')] === 'B2')[0];
  return r.ok && !!row && row[payCol('Amount')] === 250 && row[payCol('EmployeeShare')] === 175
    && row[payCol('AdminShare')] === 75 && row[payCol('Method')] === 'CASH'
    && bookRow(e, 'B2')[bookCol('Paid')] === 'TRUE';
});
t('a room that names its own percentage pays the employee that share instead', () => {
  const rooms = [['RoomID','Name','OpenFrom','OpenTo','EmployeeSharePct'],['R1','غرفة 1','10:00','18:00',100],['R2','غرفة 2','12:00','20:00','']];
  const e = payEnv({ store: STORE({ rooms: rooms }) });
  const r = call(e, 'payBooking', { bookingId: 'B2', method: 'TRANSFER' }, 'tok-admin');
  const row = payRows(e).filter(x => x[payCol('BookingID')] === 'B2')[0];
  return r.ok && row[payCol('EmployeeShare')] === 250 && row[payCol('AdminShare')] === 0;
});
t('paying the same session twice replaces the payment instead of adding a second one', () => {
  const e = payEnv();
  call(e, 'payBooking', { bookingId: 'B2', method: 'CASH' }, 'tok-admin');
  const first = payRows(e).length;
  const r = call(e, 'payBooking', { bookingId: 'B2', method: 'WALLET' }, 'tok-admin');
  const mine = payRows(e).filter(x => x[payCol('BookingID')] === 'B2');
  return r.ok && payRows(e).length === first && mine.length === 1 && mine[0][payCol('Method')] === 'WALLET';
});
t('undoing a payment removes the money and clears the flag, and leaves the session alone', () => {
  const e = payEnv();
  call(e, 'payBooking', { bookingId: 'B2', method: 'CASH' }, 'tok-admin');
  const r = call(e, 'unpayBooking', { bookingId: 'B2' }, 'tok-admin');
  const row = bookRow(e, 'B2');
  return r.ok && r.data.removed === 1 && payRows(e).filter(x => x[payCol('BookingID')] === 'B2').length === 0
    && row[bookCol('Paid')] === 'FALSE' && row[bookCol('ClientName')] === 'يوسف' && row[bookCol('Amount')] === 250;
});
t('marking a session paid from the edit form records its payment too', () => {
  const e = payEnv();
  const r = call(e, 'updateBooking', { bookingId: 'B3', paid: true, method: 'CASH' }, 'tok-admin');
  const row = payRows(e).filter(x => x[payCol('BookingID')] === 'B3')[0];
  return r.ok && !!row && row[payCol('Amount')] === 400 && row[payCol('EmployeeShare')] === 260;
});
t('unmarking it from the form takes the payment back out', () => {
  const e = payEnv();
  call(e, 'updateBooking', { bookingId: 'B3', paid: true, method: 'CASH' }, 'tok-admin');
  const r = call(e, 'updateBooking', { bookingId: 'B3', paid: false }, 'tok-admin');
  return r.ok && payRows(e).filter(x => x[payCol('BookingID')] === 'B3').length === 0
    && bookRow(e, 'B3')[bookCol('Paid')] === 'FALSE';
});
t('the dashboard money follows the payments that were recorded', () => {
  const e = payEnv();
  const before = dash(e).data.money;
  call(e, 'payBooking', { bookingId: 'B2', method: 'CASH' }, 'tok-admin');
  const after = dash(e).data.money;
  return after.today === before.today + 250 && after.todayPayments === before.todayPayments + 1;
});
t('the picker carries each employee\'s own percentage, straight from the sheet', () => {
  const d = call(payEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin').data;
  return d.staff.length === 2 && d.staff[0].sharePct === 70 && d.staff[1].sharePct === 65;
});
t('a percentage he changes in the sheet is the one the split uses, with nothing cached', () => {
  const staff = [['EmployeeID','Name','RoomID','EmployeeSharePct','Status','BookingsTab'],['EMP-A','ياسمين','R1',50,'ACTIVE','BookEMP-A']];
  const e = payEnv({ store: STORE({ staff: staff, payments: [PAY_HEAD] }) });
  call(e, 'payBooking', { bookingId: 'B2', method: 'CASH' }, 'tok-admin');
  const row = payRows(e)[0];
  return row[payCol('EmployeeShare')] === 125 && row[payCol('AdminShare')] === 125;
});
t('an employee sees only their own share of the money', () => {
  const store = STORE({ payments: [PAY_HEAD,
      PAY({ PaymentID:'P1', Date:cairoIso(0), BookingID:'B1', Amount:250, Method:'CASH', EmployeeID:'EMP-A', EmployeeShare:175, AdminShare:75 }),
      PAY({ PaymentID:'P2', Date:cairoIso(0), BookingID:'B3', Amount:400, Method:'CASH', EmployeeID:'EMP-B', EmployeeShare:260, AdminShare:140 })] });
  const e = payEnv({ store: store });
  const admin = dash(e, 'tok-admin').data.money;
  const m = dash(e, 'tok-emp').data.money;
  return admin.today === 650 && m.today === 175 && m.todayPayments === 1;
});
t('a session belonging to someone else is NOT_FOUND, never paid by mistake', () =>
  code(call(payEnv(), 'payBooking', { bookingId: 'B3', method: 'CASH' }, 'tok-emp')) === 'NOT_FOUND');
t('a payment with nothing to record is refused', () => {
  const store = STORE({ payments: PAYMENTS(), bookings: [BOOK_HEAD, BOOK({ BookingID:'B0', Date:cairoIso(0), Time:'09:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'صفر', Status:'COMPLETED', Amount:0, Paid:'FALSE' })] });
  return code(call(payEnv({ store: store }), 'payBooking', { bookingId: 'B0', method: 'CASH' }, 'tok-admin')) === 'BAD_PAYMENT';
});
t('the day list carries the payment behind each paid session', () => {
  const d = call(payEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin').data;
  const b1 = d.bookings.filter(b => b.bookingId === 'B1')[0];
  const b2 = d.bookings.filter(b => b.bookingId === 'B2')[0];
  // B1 carries three payments in the fixture; the day shows what was taken in total and when it was last paid.
  return b1.paidAmount === 1250 && b1.paidDate === cairoIso(0) && b1.paymentId !== '' && b2.paymentId === '' && b2.paidAmount === 0;
});
t('the backfill pays every flagged session that has no payment, and nothing else', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD,
      BOOK({ BookingID:'B1', Date:cairoIso(-2), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'أ', Status:'COMPLETED', Amount:500, Paid:'TRUE' }),
      BOOK({ BookingID:'B2', Date:cairoIso(-2), Time:'12:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'ب', Status:'COMPLETED', Amount:390, Paid:'TRUE' }),
      BOOK({ BookingID:'B3', Date:cairoIso(-2), Time:'13:00', RoomID:'R2', EmployeeID:'EMP-B', ClientName:'ج', Status:'SCHEDULED', Amount:400, Paid:'FALSE' }),
      BOOK({ BookingID:'B4', Date:cairoIso(-2), Time:'14:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'د', Status:'COMPLETED', Amount:0, Paid:'TRUE' })] });
  const e = payEnv({ store: store });
  const r = call(e, 'backfillPayments', {}, 'tok-admin');
  const rows = payRows(e);
  return r.ok && r.data.created === 2 && r.data.skipped === 0 && r.data.noAmount === 1
    && rows.length === 2 && r.data.total === 890 && r.data.employeeTotal === 623
    && rows[0][payCol('Date')] === cairoIso(-2);
});
t('running the backfill twice creates nothing the second time', () => {
  const store = STORE({ payments: [PAY_HEAD], bookings: [BOOK_HEAD, BOOK({ BookingID:'B1', Date:cairoIso(-2), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'أ', Status:'COMPLETED', Amount:500, Paid:'TRUE' })] });
  const e = payEnv({ store: store });
  call(e, 'backfillPayments', {}, 'tok-admin');
  const again = call(e, 'backfillPayments', {}, 'tok-admin');
  return again.ok && again.data.created === 0 && again.data.skipped === 1 && payRows(e).length === 1;
});
t('the backfill is admin-only', () =>
  code(call(payEnv(), 'backfillPayments', {}, 'tok-emp')) === 'FORBIDDEN');

// ---- Patients: each employee's own list ----
t('an employee searches only their own patients, and sees nobody else\'s', () => {
  const e = bookEnv();
  const mine = call(e, 'patientSearch', { q: 'منة' }, 'tok-emp');
  const theirs = call(e, 'patientSearch', { q: 'سلمى' }, 'tok-emp');
  return mine.ok && mine.data.results.length === 1 && mine.data.results[0].patientCode === 'PT-0001'
    && mine.data.results[0].employeeId === undefined && theirs.ok && theirs.data.results.length === 0;
});
t('a code matches exactly and wins outright', () => {
  const e = bookEnv();
  const r = call(e, 'patientSearch', { q: 'pt-0003' }, 'tok-emp');
  return r.ok && r.data.results.length === 1 && r.data.results[0].name === 'أميرة';
});
t('the admin sees every patient and whose each one is', () => {
  const e = bookEnv();
  const r = call(e, 'patientSearch', { q: 'سلمى' }, 'tok-admin');
  return r.ok && r.data.results.length === 1 && r.data.results[0].employeeId === 'EMP-B';
});
t('a booking by code stores that patient\'s code and name', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0003', amount: 250 }, 'tok-emp');
  const row = lastBooking(e);
  return r.ok && row[bookCol('PatientCode')] === 'PT-0003' && row[bookCol('ClientName')] === 'أميرة';
});
t('another employee\'s code is simply not found, never used', () => {
  const e = bookEnv();
  const before = tabRows(e, 'EMP-A').length;
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0005', amount: 250 }, 'tok-emp');
  return code(r) === 'PATIENT_NOT_FOUND' && tabRows(e, 'EMP-A').length === before;
});
t('a new name becomes a patient owned by that employee, and the session carries its code', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250 }, 'tok-emp');
  const row = lastBooking(e);
  const added = e.store.Patients[e.store.Patients.length - 1];
  return r.ok && added[1] === 'سارة' && added[3] === 'EMP-A' && row[bookCol('PatientCode')] === added[0];
});
t('a name that is already in that employee\'s list links to it instead of duplicating it', () => {
  const e = bookEnv();
  const before = e.store.Patients.length;
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'أميرة', amount: 250 }, 'tok-emp');
  return r.ok && e.store.Patients.length === before && lastBooking(e)[bookCol('PatientCode')] === 'PT-0003';
});
t('the patient backfill turns the names already in a tab into patients and links every row', () => {
  const store = STORE({ patients: [PAT_HEAD] });
  const e = bookEnv({ store: store });
  const r = call(e, 'backfillPatients', {}, 'tok-admin');
  const rows = e.store['BookEMP-A'];
  const linked = rows.slice(1).filter(x => String(x[bookCol('PatientCode')]).trim()).length;
  const names = e.store.Patients.slice(1).map(x => x[1]).sort();
  return r.ok && r.data.created === 6 && linked === 4 && names.length === 6;
});
t('the patient backfill is safe to run twice', () => {
  const store = STORE({ patients: [PAT_HEAD] });
  const e = bookEnv({ store: store });
  call(e, 'backfillPatients', {}, 'tok-admin');
  const n = e.store.Patients.length;
  const again = call(e, 'backfillPatients', {}, 'tok-admin');
  return again.ok && again.data.created === 0 && e.store.Patients.length === n;
});
t('the patient backfill is admin-only', () =>
  code(call(bookEnv(), 'backfillPatients', {}, 'tok-emp')) === 'FORBIDDEN');

// ---- A price has to be said: an empty field must never land in the sheet as a real-looking zero ----
G('17 A price has to be said: an empty field is refused, a typed zero is a price');
t('a new booking with an empty price is refused, and nothing is written', () => {
  const e = bookEnv();
  const before = tabRows(e, 'EMP-A').length;
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: '' }, 'tok-emp');
  return code(r) === 'PRICE_REQUIRED' && tabRows(e, 'EMP-A').length === before;
});
t('a new booking with no price field at all is refused too', () => {
  const e = bookEnv();
  const before = tabRows(e, 'EMP-A').length;
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة' }, 'tok-emp');
  return code(r) === 'PRICE_REQUIRED' && tabRows(e, 'EMP-A').length === before;
});
t('a zero the employee typed is a real price and is saved as one', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 0 }, 'tok-emp');
  const row = lastBooking(e);
  return r.ok && Number(row[bookCol('Amount')]) === 0;
});
t('clearing the price on an edit is refused, and the stored price stays', () => {
  const e = bookEnv();
  const r = call(e, 'updateBooking', { bookingId: 'B1', amount: '' }, 'tok-emp');
  const row = tabRows(e, 'EMP-A').filter(x => String(x[bookCol('BookingID')]).trim() === 'B1')[0];
  return code(r) === 'PRICE_REQUIRED' && Number(row[bookCol('Amount')]) === 250;
});
t('an edit that leaves the price alone keeps the price it had', () => {
  const e = bookEnv();
  const r = call(e, 'updateBooking', { bookingId: 'B1', status: 'COMPLETED' }, 'tok-emp');
  const row = tabRows(e, 'EMP-A').filter(x => String(x[bookCol('BookingID')]).trim() === 'B1')[0];
  return r.ok && Number(row[bookCol('Amount')]) === 250;
});

// ---- Patient codes are plain numbers, and the migration moves every row with them ----
G('18 Patient codes are plain numbers, and the migration moves every row with them');
t('a new patient gets a plain number, no letters, no dashes, no leading zeros', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250 }, 'tok-emp');
  const added = e.store.Patients[e.store.Patients.length - 1];
  return r.ok && added[0] === 7 && typeof added[0] === 'number';
});
t('the session row carries the same number the patients row does', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250 }, 'tok-emp');
  const added = e.store.Patients[e.store.Patients.length - 1];
  return r.ok && lastBooking(e)[bookCol('PatientCode')] === added[0];
});
t('a number is searched as a code and finds that patient', () => {
  const e = bookEnv();
  const r = call(e, 'patientSearch', { q: '3' }, 'tok-emp');
  return r.ok && r.data.results.length === 1 && r.data.results[0].name === 'أميرة'
    && r.data.results[0].patientCode === 'PT-0003';
});
t('after the migration the search shows the plain number', () => {
  const e = migEnv();
  call(e, 'migratePatientCodes', {}, 'tok-admin');
  const r = call(e, 'patientSearch', { q: '3' }, 'tok-emp');
  return r.ok && r.data.results.length === 1 && r.data.results[0].patientCode === '3';
});
t('a number no patient has comes back empty, never as a name match', () => {
  const e = bookEnv();
  const r = call(e, 'patientSearch', { q: '999' }, 'tok-emp');
  return r.ok && r.data.results.length === 0;
});
t('the old PT- form still finds its patient while a sheet is half-migrated', () => {
  const e = bookEnv();
  const r = call(e, 'patientSearch', { q: 'PT-0003' }, 'tok-emp');
  return r.ok && r.data.results.length === 1 && r.data.results[0].name === 'أميرة';
});
function migEnv() {
  const store = STORE({ bookings: [BOOK_HEAD,
    BOOK({ BookingID:'B1', Date:cairoIso(0), Time:'10:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'منة الله', Status:'SCHEDULED', Amount:1, PatientCode:'PT-0001' }),
    BOOK({ BookingID:'B2', Date:cairoIso(0), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'أميرة', Status:'SCHEDULED', Amount:1, PatientCode:'PT-0003' }),
    BOOK({ BookingID:'B3', Date:cairoIso(0), Time:'13:00', RoomID:'R2', EmployeeID:'EMP-B', ClientName:'سلمى', Status:'SCHEDULED', Amount:1, PatientCode:'PT-0005' }),
    BOOK({ BookingID:'B4', Date:cairoIso(1), Time:'09:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'بلا كود', Status:'SCHEDULED', Amount:1, PatientCode:'' })] });
  return bookEnv({ store: store });
}
t('the migration numbers every patient and moves every session row with them', () => {
  const e = migEnv();
  const r = call(e, 'migratePatientCodes', {}, 'tok-admin');
  const codes = e.store.Patients.slice(1).map(x => x[0]);
  const a = e.store['BookEMP-A'].slice(1).map(x => x[bookCol('PatientCode')]);
  const b = e.store['BookEMP-B'].slice(1).map(x => x[bookCol('PatientCode')]);
  return r.ok && r.data.patients === 6 && r.data.renamed === 6 && r.data.relinked === 3
    && JSON.stringify(codes) === JSON.stringify([1, 2, 3, 4, 5, 6])
    && a[0] === 1 && a[1] === 3 && b[0] === 5
    && String(a[2]).trim() === '';
});
t('after the migration a session saved by its number links to that patient', () => {
  const e = migEnv();
  call(e, 'migratePatientCodes', {}, 'tok-admin');
  const r = call(e, 'addBooking', { date: cairoIso(3), time: '10:00', roomId: 'R1', patientCode: '3', amount: 250 }, 'tok-emp');
  return r.ok && lastBooking(e)[bookCol('PatientCode')] === 3
    && String(lastBooking(e)[bookCol('ClientName')]) === 'أميرة';
});
t('the migration is safe to run twice: the second run changes nothing', () => {
  const e = migEnv();
  const first = call(e, 'migratePatientCodes', {}, 'tok-admin');
  const codesAfterFirst = JSON.stringify(e.store.Patients.slice(1).map(x => x[0]));
  const rowsAfterFirst = JSON.stringify(e.store['BookEMP-A'].slice(1).map(x => x[bookCol('PatientCode')]));
  const second = call(e, 'migratePatientCodes', {}, 'tok-admin');
  return first.ok && second.ok && second.data.renamed === 0 && second.data.relinked === 0
    && JSON.stringify(e.store.Patients.slice(1).map(x => x[0])) === codesAfterFirst
    && JSON.stringify(e.store['BookEMP-A'].slice(1).map(x => x[bookCol('PatientCode')])) === rowsAfterFirst;
});
t('the migration is admin-only', () =>
  code(call(bookEnv(), 'migratePatientCodes', {}, 'tok-emp')) === 'FORBIDDEN');

// ---- Shares: a percentage change moves the money rows with it ----
G('19 Shares: the percentage and the payment rows move together');
function shareEnv() {
  const store = STORE();
  return bookEnv({ store: store });
}
t('an admin sets a percentage and every payment row of that employee is re-split at it', () => {
  const e = shareEnv();
  const r = call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 60 }] }, 'tok-admin');
  const staffRow = e.store.Staff.slice(1).filter(x => String(x[0]).trim() === 'EMP-A')[0];
  const pays = e.store.Payments.slice(1).filter(x => String(x[5]).trim() === 'EMP-A');
  return r.ok && Number(staffRow[3]) === 60
    && pays.every(x => Number(x[6]) === Math.round(Number(x[3]) * 60) / 100)
    && pays.every(x => Math.round((Number(x[6]) + Number(x[7])) * 100) / 100 === Math.round(Number(x[3]) * 100) / 100);
});
t('the answer carries, per employee, the percentage, the row count and both sides of the split', () => {
  const e = shareEnv();
  const r = call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 70 }] }, 'tok-admin');
  const p = r.data.employees[0];
  const pays = e.store.Payments.slice(1).filter(x => String(x[5]).trim() === 'EMP-A');
  const sum = pays.reduce((a, x) => a + Number(x[6]), 0);
  return r.ok && p.employeeId === 'EMP-A' && p.pct === 70 && p.payments === pays.length
    && Math.abs(p.employeeShare - sum) < 0.01 && p.balanced === true;
});
t('a share change leaves the other employees alone', () => {
  const e = shareEnv();
  const before = JSON.stringify(e.store.Payments.slice(1).filter(x => String(x[5]).trim() === 'EMP-B'));
  call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 60 }] }, 'tok-admin');
  const after = JSON.stringify(e.store.Payments.slice(1).filter(x => String(x[5]).trim() === 'EMP-B'));
  return before === after;
});
t('running the same percentages again changes nothing', () => {
  const e = shareEnv();
  const first = call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 60 }, { employeeId: 'EMP-B', pct: 70 }] }, 'tok-admin');
  const second = call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 60 }, { employeeId: 'EMP-B', pct: 70 }] }, 'tok-admin');
  return first.ok && second.ok && first.data.changed > 0 && second.data.changed === 0;
});
t('a percentage that is not a number between 0 and 100 is refused, and nothing is written', () => {
  const e = shareEnv();
  const before = JSON.stringify(e.store.Staff);
  const r = call(e, 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 140 }] }, 'tok-admin');
  return code(r) === 'BAD_SHARE' && JSON.stringify(e.store.Staff) === before;
});
t('an employee id that is not in Staff is refused', () => {
  const e = shareEnv();
  return code(call(e, 'setShares', { shares: [{ employeeId: 'EMP-Z', pct: 60 }] }, 'tok-admin')) === 'NOT_FOUND';
});
t('setting shares is admin-only', () =>
  code(call(shareEnv(), 'setShares', { shares: [{ employeeId: 'EMP-A', pct: 60 }] }, 'tok-emp')) === 'FORBIDDEN');

// ---- Expenses and the report: the centre's money, for any period ----
G('20 Expenses and the report: recorded once, and the period always adds up');
function expEnv() { return bookEnv({ store: STORE() }); }
t('an admin records an expense and it lands on the tab with its own month', () => {
  const e = expEnv();
  const r = call(e, 'addExpense', { date: cairoIso(0), item: 'كهربا', category: 'مرافق', amount: 250, notes: 'فاتورة' }, 'tok-admin');
  const rows = e.store['المصروفات'];
  const row = rows[rows.length - 1];
  return r.ok && row[3] === 'كهربا' && row[4] === 'مرافق' && Number(row[5]) === 250
    && row[2] === cairoIso(0).slice(0, 7) && String(row[0]).indexOf('EXP-') === 0;
});
t('an empty amount is refused with its own code, and nothing is written', () => {
  const e = expEnv();
  const before = e.store['المصروفات'].length;
  const r = call(e, 'addExpense', { date: cairoIso(0), category: 'مرافق', amount: '' }, 'tok-admin');
  return code(r) === 'AMOUNT_REQUIRED' && e.store['المصروفات'].length === before;
});
t('a zero or negative amount is not an expense', () => {
  const e = expEnv();
  return code(call(e, 'addExpense', { date: cairoIso(0), category: 'مرافق', amount: 0 }, 'tok-admin')) === 'BAD_EXPENSE'
    && code(call(e, 'addExpense', { date: cairoIso(0), category: 'مرافق', amount: -5 }, 'tok-admin')) === 'BAD_EXPENSE';
});
t('a category outside the nine is refused', () => {
  const e = expEnv();
  return code(call(e, 'addExpense', { date: cairoIso(0), category: 'سفر', amount: 100 }, 'tok-admin')) === 'BAD_EXPENSE';
});
t('the expenses list for a period carries the total and the split by category', () => {
  const e = expEnv();
  const r = call(e, 'expenses', { from: cairoIso(0), to: cairoIso(0) }, 'tok-admin');
  return r.ok && r.data.count === 2 && r.data.total === 1300
    && r.data.byCategory['إيجار'] === 1000 && r.data.byCategory['مرافق'] === 300
    && r.data.categories.length === 9;
});
t('an expense outside the period is left out', () => {
  const e = expEnv();
  const r = call(e, 'expenses', { from: cairoIso(2), to: cairoIso(3) }, 'tok-admin');
  return r.ok && r.data.count === 0 && r.data.total === 0;
});
t('the report adds up the payment rows: revenue equals the employee and centre shares together', () => {
  const e = expEnv();
  const r = call(e, 'report', { from: cairoIso(-40), to: cairoIso(40) }, 'tok-admin');
  return r.ok && Math.abs(r.data.employeeTotal + r.data.centreTotal - r.data.revenue) < 0.01
    && r.data.revenue > 0 && r.data.paymentCount > 0;
});
t('the report subtracts the same expenses the expenses screen shows', () => {
  const e = expEnv();
  const rep = call(e, 'report', { from: cairoIso(-40), to: cairoIso(40) }, 'tok-admin');
  const exp = call(e, 'expenses', { from: cairoIso(-40), to: cairoIso(40) }, 'tok-admin');
  return rep.ok && exp.ok && rep.data.expenses === exp.data.total
    && Math.abs(rep.data.net - (rep.data.centreTotal - rep.data.expenses)) < 0.01;
});
t('each employee in the report has a row with their own share', () => {
  const e = expEnv();
  const r = call(e, 'report', { from: cairoIso(-40), to: cairoIso(40) }, 'tok-admin');
  const a = r.data.employees.filter(x => x.employeeId === 'EMP-A')[0];
  return !!a && a.payments > 0 && a.employeeShare > 0 && a.name === 'ياسمين';
});
t('a period that runs backwards is refused', () => {
  const e = expEnv();
  return code(call(e, 'report', { from: cairoIso(5), to: cairoIso(0) }, 'tok-admin')) === 'BAD_RANGE';
});
t('expenses and the report are admin-only', () => {
  const e = expEnv();
  return code(call(e, 'expenses', {}, 'tok-emp')) === 'FORBIDDEN'
    && code(call(e, 'report', {}, 'tok-emp')) === 'FORBIDDEN'
    && code(call(e, 'addExpense', { date: cairoIso(0), category: 'مرافق', amount: 10 }, 'tok-emp')) === 'FORBIDDEN';
});

// ---- Packages: sessions bought up front, paid once ----
G('21 Packages: 2, 4 or 8 sessions, priced at the sale, three months or open');
function pkgEnv() { return bookEnv({ store: STORE() }); }
t('a package of four records its size, its price and an expiry three months out', () => {
  const e = pkgEnv();
  const r = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 1200 }, 'tok-emp');
  const row = e.store.Packages[e.store.Packages.length - 1];
  const bought = row[5], expires = row[6];
  const want = (() => { const p = String(bought).split('-'); const d = new Date(Number(p[0]), Number(p[1]) - 1 + 3, Number(p[2]), 12);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); })();
  return r.ok && Number(row[3]) === 4 && Number(row[4]) === 1200 && Number(row[7]) === 4
    && expires === want && r.data.patientName === 'أميرة';
});
t('an open package has no expiry at all', () => {
  const e = pkgEnv();
  const r = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 8, price: 2000, open: true }, 'tok-emp');
  const row = e.store.Packages[e.store.Packages.length - 1];
  return r.ok && String(row[6]).trim() === '' && Number(row[7]) === 8;
});
t('a size other than 2, 4 or 8 is refused', () => {
  const e = pkgEnv();
  return code(call(e, 'sellPackage', { patientCode: 'PT-0003', size: 3, price: 900 }, 'tok-emp')) === 'BAD_PACKAGE'
    && code(call(e, 'sellPackage', { patientCode: 'PT-0003', size: 6, price: 900 }, 'tok-emp')) === 'BAD_PACKAGE';
});
t('an empty price is refused, and so is a zero', () => {
  const e = pkgEnv();
  return code(call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: '' }, 'tok-emp')) === 'AMOUNT_REQUIRED'
    && code(call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 0 }, 'tok-emp')) === 'BAD_PACKAGE';
});
t('another employee\'s patient cannot be sold a package', () => {
  const e = pkgEnv();
  return code(call(e, 'sellPackage', { patientCode: 'PT-0005', size: 4, price: 900 }, 'tok-emp')) === 'PATIENT_NOT_FOUND';
});
t('a session drawn against a package carries no amount and uses one session', () => {
  const e = pkgEnv();
  const sold = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 1200 }, 'tok-emp');
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0003',
    packageId: sold.data.packageId, amount: 250 }, 'tok-emp');
  const row = lastBooking(e);
  const pkg = e.store.Packages[e.store.Packages.length - 1];
  return r.ok && Number(row[bookCol('Amount')]) === 0 && String(row[bookCol('PackageID')]) === sold.data.packageId
    && Number(pkg[7]) === 3;
});
t('a package session needs no price of its own', () => {
  const e = pkgEnv();
  const sold = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 2, price: 500 }, 'tok-emp');
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0003',
    packageId: sold.data.packageId }, 'tok-emp');
  return r.ok && Number(lastBooking(e)[bookCol('Amount')]) === 0;
});
t('a package with no sessions left refuses another one', () => {
  const e = pkgEnv();
  const sold = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 2, price: 500 }, 'tok-emp');
  call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0003', packageId: sold.data.packageId }, 'tok-emp');
  call(e, 'addBooking', { date: cairoIso(3), time: '09:00', roomId: 'R1', patientCode: 'PT-0003', packageId: sold.data.packageId }, 'tok-emp');
  const third = call(e, 'addBooking', { date: cairoIso(4), time: '09:00', roomId: 'R1', patientCode: 'PT-0003', packageId: sold.data.packageId }, 'tok-emp');
  return code(third) === 'PACKAGE_EMPTY';
});
t('an expired package refuses a session', () => {
  const e = pkgEnv();
  const sold = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 900, purchasedAt: '2026-01-05' }, 'tok-emp');
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0003', packageId: sold.data.packageId }, 'tok-emp');
  return code(r) === 'PACKAGE_EXPIRED';
});
t('a package sold to another patient is not used by this one', () => {
  const e = pkgEnv();
  const sold = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 900 }, 'tok-emp');
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', patientCode: 'PT-0001', packageId: sold.data.packageId }, 'tok-emp');
  return code(r) === 'PACKAGE_NOT_FOUND';
});
t('an employee sees only their own patients\' packages', () => {
  const e = pkgEnv();
  call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 900 }, 'tok-emp');
  call(e, 'sellPackage', { patientCode: 'PT-0005', size: 8, price: 1600 }, 'tok-admin');
  const mine = call(e, 'packages', {}, 'tok-emp');
  const all = call(e, 'packages', {}, 'tok-admin');
  return mine.ok && mine.data.packages.length === 1 && all.data.packages.length === 2
    && mine.data.sizes.join(',') === '2,4,8' && mine.data.months === 3;
});

// ---- The cost of a screen: one open, one read per tab, and no read older than a write ----
G('22 A screen pays for one open and one read per tab, and never reads across a write');
t('the dashboard opens the workbook once and reads each tab once', () => {
  const e = bookEnv();
  e.stats.opens = 0; e.stats.reads = 0;
  const r = dash(e, 'tok-admin');
  // One open for the whole screen. Six reads: the Users sheet for the session, then Staff, Rooms, both session tabs
  // and Payments. Before this, every one of those tabs opened the workbook again.
  return r.ok && e.stats.opens === 1 && e.stats.reads === 6;
});
t('a second screen load is served from the cache instead of the sheet', () => {
  const e = bookEnv();
  dash(e, 'tok-admin');
  e.stats.reads = 0;
  const r = dash(e, 'tok-admin');
  return r.ok && e.stats.reads === 0;
});
t('an employee reads only their own session tab', () => {
  const e = bookEnv();
  e.stats.reads = 0;
  const r = dash(e, 'tok-emp');
  // Five reads: Users, Staff, Rooms, their own tab, Payments. The other employee's tab is never opened.
  return r.ok && r.data.scope === 'EMPLOYEE' && e.stats.reads === 5;
});
t('a write drops the cache, so the next read is the sheet', () => {
  const e = bookEnv();
  dash(e, 'tok-admin');
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const day = call(e, 'bookings', { date: cairoIso(2) }, 'tok-admin');
  const seen = (day.data.bookings || []).filter(b => b.bookingId === added.data.bookingId).length;
  return added.ok && seen === 1;
});
t('a read after a write is the sheet, not a copy from before it', () => {
  const e = bookEnv();
  dash(e, 'tok-admin');                       // fills the cache
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'هدى', amount: 300, employeeId: 'EMP-B' }, 'tok-admin');
  const rows = tabRows(e, 'EMP-B');
  const idAt = rows[0].indexOf('BookingID'), nameAt = rows[0].indexOf('ClientName');
  const row = rows.filter(r => String(r[idAt]).trim() === added.data.bookingId)[0];
  row[nameAt] = 'اسم من الشيت';               // edited straight in the sheet, behind the app
  const day = call(e, 'bookings', { date: cairoIso(2) }, 'tok-admin');
  return (day.data.bookings || []).some(b => b.bookingId === added.data.bookingId && b.client === 'اسم من الشيت');
});
t('the day list says who is asking, so the screen needs no second call', () => {
  const admin = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin');
  const emp = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-emp');
  return admin.data.me.role === 'ADMIN' && admin.data.me.name === 'gmail1'
    && emp.data.me.role === 'EMPLOYEE' && emp.data.me.name === 'ياسمين';
});
t('adding a session replies with the row it wrote', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const b = r.data.booking;
  return r.ok && b && b.bookingId === r.data.bookingId && b.status === 'SCHEDULED' && b.amount === 250 && b.paid === false;
});
t('paying replies with the row, paid, and the money behind it', () => {
  const e = bookEnv();
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const paid = call(e, 'payBooking', { bookingId: added.data.bookingId, amount: 250, method: 'CASH' }, 'tok-admin');
  const b = paid.data.booking;
  return paid.ok && b && b.paid === true && b.paidAmount === 250 && b.method === 'CASH' && b.paymentId === paid.data.paymentId;
});
t('undoing a payment replies with the row, unpaid', () => {
  const e = bookEnv();
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  call(e, 'payBooking', { bookingId: added.data.bookingId, amount: 250, method: 'CASH' }, 'tok-admin');
  const back = call(e, 'unpayBooking', { bookingId: added.data.bookingId }, 'tok-admin');
  const b = back.data.booking;
  return back.ok && b && b.paid === false && b.paidAmount === 0 && b.paymentId === '';
});
t('marking a session attended replies with the row, completed, and the money untouched', () => {
  const e = bookEnv();
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const done = call(e, 'updateBooking', { bookingId: added.data.bookingId, date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B', status: 'COMPLETED' }, 'tok-admin');
  const b = done.data.booking;
  return done.ok && b && b.status === 'COMPLETED' && b.paid === false && b.amount === 250;
});
t('marking the same session attended twice changes nothing the second time', () => {
  const e = bookEnv();
  const added = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const p = { bookingId: added.data.bookingId, date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B', status: 'COMPLETED' };
  call(e, 'updateBooking', p, 'tok-admin');
  const again = call(e, 'updateBooking', p, 'tok-admin');
  const rows = tabRows(e, 'EMP-B').filter(r => String(r[0]).trim() === added.data.bookingId);
  return again.ok && again.data.booking.status === 'COMPLETED' && rows.length === 1;
});

// ---- Opening one session: what it carries, and putting it back ----
G('23 A session can be opened, and put back with one action');
t('a new session records the account that wrote it', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  return r.ok && r.data.booking.recordedBy === 'gmail1@gmail.com';
});
t('a session carries the patient phone', () => {
  const d = call(bookEnv(), 'bookings', { date: cairoIso(0) }, 'tok-admin').data;
  const b1 = d.bookings.filter(b => b.bookingId === 'B1')[0];
  const pat = PATIENTS().filter(p => String(p[0]) === 'PT-0001')[0];
  return !!b1 && typeof b1.patientPhone === 'string' && b1.patientPhone === pat[2];
});
t('the next list carries enough to open one', () => {
  const d = call(bookEnv(), 'dashboard', {}, 'tok-admin').data;
  const n = d.next[0];
  return !!n && !!n.bookingId && typeof n.patientPhone === 'string' && typeof n.employeeName === 'string'
    && n.status === 'SCHEDULED' && n.durationMin > 0;
});
t('a completed session goes back to booked', () => {
  const e = bookEnv();
  const done = call(e, 'updateBooking', { bookingId: 'B1', status: 'COMPLETED' }, 'tok-admin');
  const back = call(e, 'updateBooking', { bookingId: 'B1', status: 'SCHEDULED' }, 'tok-admin');
  return done.ok && back.ok && back.data.booking.status === 'SCHEDULED';
});
t('a cancelled session comes back to booked, and a taken slot is still refused', () => {
  const e = bookEnv();
  const back = call(e, 'updateBooking', { bookingId: 'B4', status: 'SCHEDULED' }, 'tok-admin');
  const clash = call(e, 'updateBooking', { bookingId: 'B4', status: 'SCHEDULED', time: '13:00' }, 'tok-admin');
  return back.ok && back.data.booking.status === 'SCHEDULED' && code(clash) === 'BOOKING_CLASH';
});

// ---- The activity log: every change, who made it, and when ----
G('24 Every change is logged, with who made it and when');
const LOGTAB = 'السجل';
const logRows = e => (e.store[LOGTAB] || []);
const logCount = e => Math.max(0, logRows(e).length - 1);
const lastLog = e => { const r = logRows(e); return r[r.length - 1]; };
const logCol = (e, name) => (logRows(e)[0] || []).indexOf(name);
const logField = (e, row, name) => String(row[logCol(e, name)] || '');
const LOG_HEAD = ['LogID', 'At', 'Actor', 'ActorName', 'Role', 'Action', 'Target', 'TargetID', 'Summary', 'Details'];
const ISO_SECONDS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

t('the log tab is created on the first change, with exactly its headers', () => {
  const e = bookEnv();
  call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  return JSON.stringify(logRows(e)[0] || []) === JSON.stringify(LOG_HEAD);
});
t('a new session writes exactly one row: who, what, and the time to the second', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const row = lastLog(e);
  return r.ok && logCount(e) === 1 && logField(e, row, 'Action') === 'addBooking'
    && logField(e, row, 'Actor') === 'gmail1@gmail.com' && logField(e, row, 'Role') === 'ADMIN'
    && ISO_SECONDS.test(logField(e, row, 'At')) && logField(e, row, 'TargetID') === r.data.bookingId
    && String(logField(e, row, 'LogID')).indexOf('LOG-') === 0
    && logField(e, row, 'Summary').indexOf('سارة') !== -1;
});
t('the row carries the values that changed, in a form a screen can read back', () => {
  const e = bookEnv();
  const r = call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const d = JSON.parse(logField(e, lastLog(e), 'Details'));
  return d.bookingId === r.data.bookingId && d.amount === 250 && d.employeeId === 'EMP-B'
    && d.createdBy === 'gmail1@gmail.com';
});
t('paying logs the money, the method and the session it belongs to', () => {
  const e = bookEnv();
  const r = call(e, 'payBooking', { bookingId: 'B2', amount: 250, method: 'CASH' }, 'tok-admin');
  const row = lastLog(e);
  const d = JSON.parse(logField(e, row, 'Details'));
  return r.ok && logField(e, row, 'Action') === 'payBooking' && d.bookingId === 'B2' && d.amount === 250
    && logField(e, row, 'TargetID') === r.data.paymentId && logField(e, row, 'Summary').indexOf('كاش') !== -1;
});
t('undoing the money is logged with what came out', () => {
  const e = bookEnv();
  call(e, 'payBooking', { bookingId: 'B2', amount: 250, method: 'CASH' }, 'tok-admin');
  call(e, 'unpayBooking', { bookingId: 'B2' }, 'tok-admin');
  const row = lastLog(e);
  const d = JSON.parse(logField(e, row, 'Details'));
  return logField(e, row, 'Action') === 'unpayBooking' && d.removedRows === 1 && d.removedTotal === 250;
});
t('an edit logs what changed, in the words of the screen, not a copy of the row', () => {
  const e = bookEnv();
  call(e, 'updateBooking', { bookingId: 'B2', status: 'COMPLETED' }, 'tok-admin');
  const row = lastLog(e);
  const d = JSON.parse(logField(e, row, 'Details'));
  const ch = (d.changes || []).filter(c => c.field === 'الحالة')[0];
  return logField(e, row, 'Action') === 'updateBooking' && !!ch && ch.from === 'لسه جاي' && ch.to === 'تم';
});
t('an edit that changes nothing says so, instead of repeating the row', () => {
  const e = bookEnv();
  // The fixture row carries no duration; give it one, then save exactly the same values again.
  call(e, 'updateBooking', { bookingId: 'B2', durationMin: 60 }, 'tok-admin');
  call(e, 'updateBooking', { bookingId: 'B2', status: 'SCHEDULED', time: '23:30', amount: 250, roomId: 'R1', clientName: 'يوسف', durationMin: 60 }, 'tok-admin');
  const row = lastLog(e);
  return logField(e, row, 'Action') === 'updateBooking'
    && logField(e, row, 'Summary').indexOf('من غير ما يتغير حاجة') !== -1;
});
t('an employee change is logged under the employee, not the admin', () => {
  const e = bookEnv();
  call(e, 'addBooking', { date: cairoIso(2), time: '10:00', roomId: 'R1', clientName: 'نادية', amount: 300, employeeId: 'EMP-B' }, 'tok-emp');
  const row = lastLog(e);
  return logField(e, row, 'Actor') === 'gmail2@gmail.com' && logField(e, row, 'Role') === 'EMPLOYEE'
    && logField(e, row, 'ActorName') === 'ياسمين';
});
t('a write that fails leaves no row: the log never claims a change that did not happen', () => {
  const e = bookEnv();
  const before = logCount(e);
  const bad = call(e, 'addBooking', { date: cairoIso(0), time: '11:00', roomId: 'R1', clientName: 'تكرار', amount: 100, employeeId: 'EMP-A' }, 'tok-admin');
  return code(bad) === 'BOOKING_CLASH' && logCount(e) === before;
});
t('reads are never logged', () => {
  const e = bookEnv();
  call(e, 'dashboard', {}, 'tok-admin');
  call(e, 'bookings', { date: cairoIso(0) }, 'tok-admin');
  call(e, 'patients', {}, 'tok-admin');
  call(e, 'report', { from: cairoIso(-40), to: cairoIso(40) }, 'tok-admin');
  return logCount(e) === 0;
});
t('the log is the admin screen: an employee is refused, and the tab is not created for them', () => {
  const e = bookEnv();
  return code(call(e, 'activity', {}, 'tok-emp')) === 'FORBIDDEN'
    && code(call(e, 'setupLog', {}, 'tok-emp')) === 'FORBIDDEN' && !e.store[LOGTAB];
});
t('the page reads newest first, with the total and the time the log starts', () => {
  const e = bookEnv();
  call(e, 'payBooking', { bookingId: 'B2', amount: 250, method: 'CASH' }, 'tok-admin');
  call(e, 'updateBooking', { bookingId: 'B2', status: 'COMPLETED' }, 'tok-admin');
  const r = call(e, 'activity', {}, 'tok-admin');
  return r.ok && r.data.total === 2 && r.data.rows.length === 2
    && r.data.rows[0].action === 'updateBooking' && r.data.rows[1].action === 'payBooking'
    && r.data.rows[0].actionAr === 'عدّل جلسة' && ISO_SECONDS.test(r.data.startsAt)
    && r.data.rows[0].actor === 'gmail1@gmail.com';
});
t('a fresh log reads empty, and does not pretend to start anywhere', () => {
  const r = call(bookEnv(), 'activity', {}, 'tok-admin');
  return r.ok && r.data.total === 0 && r.data.rows.length === 0 && r.data.startsAt === '';
});
t('a write whose own row is missing still gets one, and it says the details are missing', () => {
  const e = bookEnv();
  e.ctx.storeLogReset_();
  e.ctx.storeLogCover_({ email: 'gmail1@gmail.com', role: 'ADMIN' }, 'mysteryAction', { bookingId: 'B9' }, {});
  const row = lastLog(e);
  return logCount(e) === 1 && logField(e, row, 'Action') === 'mysteryAction'
    && logField(e, row, 'Summary').indexOf('مش متسجلة') !== -1
    && JSON.parse(logField(e, row, 'Details')).bookingId === 'B9';
});
t('a path that logs its own row is not logged twice by the dispatcher', () => {
  const e = bookEnv();
  call(e, 'addExpense', { date: cairoIso(0), item: 'كهربا', category: 'مرافق', amount: 250 }, 'tok-admin');
  return logCount(e) === 1 && logField(e, lastLog(e), 'Action') === 'addExpense'
    && logField(e, lastLog(e), 'Summary').indexOf('كهربا') !== -1;
});
t('a package sale is logged with the size and the price taken', () => {
  const e = bookEnv();
  const r = call(e, 'sellPackage', { patientCode: 'PT-0003', size: 4, price: 1200 }, 'tok-admin');
  const row = lastLog(e);
  const d = JSON.parse(logField(e, row, 'Details'));
  return r.ok && logField(e, row, 'Action') === 'sellPackage' && d.size === 4 && d.price === 1200
    && logField(e, row, 'TargetID') === r.data.packageId;
});
t('every write action is a real action with a policy, so nothing writes outside the logged list', () => {
  const w = probe.ctx.WRITE_ACTIONS, p = probe.ctx.POLICY;
  return Object.keys(w).every(a => Object.prototype.hasOwnProperty.call(p, a))
    && !!w.setupLog && !!p.activity && !!w.addBooking && !!w.payBooking;
});
t('the time is stored as text, so it never comes back as a Date object', () => {
  const e = bookEnv();
  call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const raw = e.store[LOGTAB][1][logCol(e, 'At')];
  return typeof raw === 'string' && ISO_SECONDS.test(raw);
});
t('a cell that arrives as a Date is read back as the same stamp, not as an object', () => {
  const e = bookEnv();
  call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const at = logCol(e, 'At');
  e.store[LOGTAB][1][at] = new Date(Date.UTC(2026, 11, 26, 20, 41, 7));
  const r = call(e, 'activity', {}, 'tok-admin');
  return r.ok && typeof r.data.rows[0].at === 'string' && r.data.rows[0].at.indexOf('T') !== -1
    && typeof r.data.startsAt === 'string' && r.data.startsAt.indexOf('T') !== -1;
});
t('a stamp that came back from the cache as an ISO instant reads as Cairo time, not UTC', () => {
  const e = bookEnv();
  call(e, 'addBooking', { date: cairoIso(2), time: '09:00', roomId: 'R1', clientName: 'سارة', amount: 250, employeeId: 'EMP-B' }, 'tok-admin');
  const at = logCol(e, 'At');
  e.store[LOGTAB][1][at] = '2026-12-26T20:50:40.000Z';
  const r = call(e, 'activity', {}, 'tok-admin');
  // Cairo is two hours ahead of UTC in December, and the stamp comes back in the same shape as a fresh row.
  return r.ok && r.data.rows[0].at === '2026-12-26T22:50:40' && ISO_SECONDS.test(r.data.startsAt);
});
t('setupLog makes the tab once and says so in the log', () => {
  const e = bookEnv();
  const r = call(e, 'setupLog', {}, 'tok-admin');
  return r.ok && r.data.tab === LOGTAB && r.data.rows === 0
    && JSON.stringify(r.data.headers) === JSON.stringify(LOG_HEAD)
    && logField(e, lastLog(e), 'Action') === 'setupLog';
});

// ---- One patient, opened: their sessions, their money, and only their own ----
G('25 One patient can be opened, corrected, and is never another employee\'s');
const BOOK_PC = () => [BOOK_HEAD,
  BOOK({ BookingID:'B1', Date:cairoIso(0), Time:'11:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'منة الله', Status:'COMPLETED', Amount:250, Paid:'TRUE', PatientCode:'PT-0001' }),
  BOOK({ BookingID:'B2', Date:cairoIso(1), Time:'12:00', RoomID:'R1', EmployeeID:'EMP-A', ClientName:'منة الله', Status:'SCHEDULED', Amount:250, Paid:'FALSE', PatientCode:'PT-0001' }),
  BOOK({ BookingID:'B3', Date:cairoIso(0), Time:'13:00', RoomID:'R2', EmployeeID:'EMP-B', ClientName:'سلمى', Status:'SCHEDULED', Amount:400, Paid:'FALSE', PatientCode:'PT-0005' })];
const cardEnv = () => bookEnv({ store: STORE({ bookings: BOOK_PC() }) });
const patRow = (e, code) => e.store.Patients.slice(1).filter(r => String(r[0]).trim() === code)[0] || [];

t('a patient card carries their sessions, their money and their packages', () => {
  const r = call(cardEnv(), 'patientCard', { code: 'PT-0001' }, 'tok-admin');
  const d = r.data;
  return r.ok && d.patientCode === 'PT-0001' && d.name === 'منة الله'
    && d.sessionCount === 2 && d.completedCount === 1 && d.paidTotal === 250
    && d.sessions.length === 2 && d.sessions[0].date === cairoIso(1) && d.sessions[0].status === 'SCHEDULED'
    && Array.isArray(d.packages);
});
t('an employee opens their own patient', () => {
  const r = call(cardEnv(), 'patientCard', { code: 'PT-0001' }, 'tok-emp');
  return r.ok && r.data.patientCode === 'PT-0001';
});
t('an employee opening another employee\'s code gets NOT_FOUND, the same as a code that does not exist', () => {
  const e = cardEnv();
  const theirs = call(e, 'patientCard', { code: 'PT-0005' }, 'tok-emp');
  const nowhere = call(e, 'patientCard', { code: 'PT-9999' }, 'tok-emp');
  return code(theirs) === 'NOT_FOUND' && code(nowhere) === 'NOT_FOUND' && theirs.data === undefined;
});
t('the card never carries another employee\'s sessions', () => {
  const d = call(cardEnv(), 'patientCard', { code: 'PT-0001' }, 'tok-emp').data;
  return d.sessions.every(x => x.employeeId === 'EMP-A');
});
t('a name and a phone are corrected, and the code and the owner stay as they were', () => {
  const e = cardEnv();
  const r = call(e, 'updatePatient', { code: 'PT-0001', name: 'منة الله سامي', phone: '01001234567' }, 'tok-emp');
  const row = patRow(e, 'PT-0001');
  return r.ok && String(row[1]) === 'منة الله سامي' && String(row[2]) === '01001234567'
    && String(row[0]) === 'PT-0001' && String(row[3]) === 'EMP-A' && r.data.name === 'منة الله سامي';
});
t('the correction is logged field by field, under the person who made it', () => {
  const e = cardEnv();
  call(e, 'updatePatient', { code: 'PT-0001', name: 'منة الله سامي' }, 'tok-emp');
  const row = lastLog(e);
  const d = JSON.parse(logField(e, row, 'Details'));
  const name = (d.changes || []).filter(c => c.field === 'الاسم')[0];
  return logField(e, row, 'Action') === 'updatePatient' && logField(e, row, 'Actor') === 'gmail2@gmail.com'
    && !!name && name.from === 'منة الله' && name.to === 'منة الله سامي';
});
t('an employee cannot edit another employee\'s patient, and nothing is written', () => {
  const e = cardEnv();
  const before = JSON.stringify(e.store.Patients);
  const r = call(e, 'updatePatient', { code: 'PT-0005', name: 'اسم تاني' }, 'tok-emp');
  return code(r) === 'NOT_FOUND' && JSON.stringify(e.store.Patients) === before;
});
t('the admin can correct any patient', () => {
  const e = cardEnv();
  const r = call(e, 'updatePatient', { code: 'PT-0005', phone: '01112223344' }, 'tok-admin');
  return r.ok && String(patRow(e, 'PT-0005')[2]) === '01112223344';
});
t('an empty name is refused, and nothing is written', () => {
  const e = cardEnv();
  const before = JSON.stringify(e.store.Patients);
  return code(call(e, 'updatePatient', { code: 'PT-0001', name: '  ' }, 'tok-emp')) === 'BAD_PATIENT'
    && JSON.stringify(e.store.Patients) === before;
});
t('a phone that is not a phone is refused', () => {
  const e = cardEnv();
  return code(call(e, 'updatePatient', { code: 'PT-0001', phone: 'اتصل بي بعدين' }, 'tok-emp')) === 'BAD_PHONE';
});
t('a card for a missing patient is NOT_FOUND, not an empty card', () => {
  return code(call(cardEnv(), 'patientCard', { code: 'PT-9999' }, 'tok-admin')) === 'NOT_FOUND';
});

// ---- V-01: a stranger cannot make the script call Google on every request ----
G('26 V-01: the key set is fetched once, not once per request');
const bogusToken = i => jwt(tk({ sub:'111', email:'gmail2@gmail.com' }), { kid: 'made-up-kid-' + i });
t('a hundred requests carrying unknown kids cost one key fetch, not a hundred', () => {
  const e = env([ADMIN(), EMP()]);
  const before = e.stats.fetches;
  for (let i = 0; i < 100; i++) {
    const r = raw(e, JSON.stringify({ action: 'whoami', payload: {}, requestId: 'x' + i, idToken: bogusToken(i) }));
    if (r.ok || r.error.code !== 'INVALID_TOKEN') return false;   // the answer must stay a refusal
  }
  return (e.stats.fetches - before) <= 1;
});
t('the same unknown kid a hundred times costs one fetch too', () => {
  const e = env([ADMIN(), EMP()]);
  const before = e.stats.fetches;
  for (let i = 0; i < 100; i++) {
    raw(e, JSON.stringify({ action: 'whoami', payload: {}, requestId: 'z' + i, idToken: bogusToken(7) }));
  }
  return (e.stats.fetches - before) <= 1;
});
t('a real token still verifies right after a burst of unknown kids', () => {
  const e = env([ADMIN(), EMP()]);
  for (let i = 0; i < 5; i++) {
    raw(e, JSON.stringify({ action: 'whoami', payload: {}, requestId: 'b' + i, idToken: bogusToken(i) }));
  }
  const r = call(e, 'whoami', {}, 'tok-emp');
  return r.ok && r.data.role === 'EMPLOYEE';
});
t('a rotated key is still picked up: once the refetch window passes, a new kid is looked for again', () => {
  const e = env([ADMIN(), EMP()]);
  raw(e, JSON.stringify({ action: 'whoami', payload: {}, requestId: 'r1', idToken: bogusToken(1) }));
  const before = e.stats.fetches;
  e.clock.t += (e.ctx.JWKS_REFETCH_MIN_SECONDS + 1) * 1000;   // five minutes later
  raw(e, JSON.stringify({ action: 'whoami', payload: {}, requestId: 'r2', idToken: bogusToken(2) }));
  return (e.stats.fetches - before) === 1;                     // it did look again
});

// ---- Report ----
console.log('\nResults by group:');
Object.keys(perGroup).forEach(g => console.log(`  ${g}: ${perGroup[g].pass} passed, ${perGroup[g].fail} failed`));
console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
if (fail) { console.log('\nFAILED TESTS:'); failures.forEach(f => console.log('  - ' + f)); }
process.exit(fail ? 1 : 0);
