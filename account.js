'use strict';

// Vela accounts (the same file in the Android app and the web app). People sign up with email and password, confirm
// their email, and wait until the admin approves them; only then does Vela open. The admin (the owner's verified email,
// checked by Firestore's rules, not here) gets a Users page to approve, block or remove people. Only who signed up is
// kept online: name, email, platform and when they last used Vela. Chats never leave the phone.
// Talks to Firebase over its REST API (no SDK): Identity Toolkit for sign-in, Firestore for the user list.
(() => {
  // Filled in once the Firebase project exists. Web API keys are public by design; the rules protect the data.
  const FIREBASE = { apiKey: 'AIzaSyBBu1jS9qNIL2G3h7IpBe75Nv21o30o32s', projectId: 'vela-a9e36' };
  const configured = () => !!(FIREBASE.apiKey && FIREBASE.projectId);
  const AUTH = 'https://identitytoolkit.googleapis.com/v1/accounts:';
  const TOKEN = 'https://securetoken.googleapis.com/v1/token?key=';
  const DOCS = () => `https://firestore.googleapis.com/v1/projects/${FIREBASE.projectId}/databases/(default)/documents/`;
  const platform = () => (window.VelaAndroid && !window.VelaAndroid.isWeb ? 'Android' : /iPhone|iPad/.test(navigator.userAgent) ? 'iPhone' : 'Web');

  // ---------------------------------------------------------------- the session (this device only)
  let session = (() => { try { return JSON.parse(localStorage.getItem('vela-session') || 'null'); } catch (e) { return null; } })();
  const save = () => { try { if (session) localStorage.setItem('vela-session', JSON.stringify(session)); else localStorage.removeItem('vela-session'); } catch (e) { /* none */ } };
  const MESSAGES = {
    EMAIL_EXISTS: 'That email already has an account. Sign in instead.',
    EMAIL_NOT_FOUND: 'No account with that email. Check it, or sign up.',
    INVALID_PASSWORD: 'Wrong password. Try again or reset it.',
    INVALID_LOGIN_CREDENTIALS: 'Wrong email or password.',
    INVALID_EMAIL: 'That email doesn’t look right.',
    USER_DISABLED: 'This account was turned off.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many tries. Wait a few minutes and try again.',
    WEAK_PASSWORD: 'Use a password with at least 6 characters.',
    MISSING_PASSWORD: 'Enter your password.',
  };
  const OFFLINE = 'No internet connection.';
  const timed = (url, init) => fetch(url, Object.assign({ signal: AbortSignal.timeout(8000) }, init));
  async function call(url, body, form) {
    let r;
    try {
      r = await timed(url, form ? { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body }
        : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    } catch (e) { throw new Error(OFFLINE); }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      const code = ((data.error || {}).message || '').split(' ')[0].split(':')[0];
      throw new Error(MESSAGES[code] || (code ? `Sign-in problem: ${code.toLowerCase().replace(/_/g, ' ')}` : 'Something went wrong. Try again.'));
    }
    return data;
  }
  function keepTokens(d) {
    session = { uid: d.localId || d.user_id, email: d.email || (session && session.email), idToken: d.idToken || d.id_token,
      refreshToken: d.refreshToken || d.refresh_token, exp: Date.now() + (Number(d.expiresIn || d.expires_in || 3600) - 120) * 1000 };
    save();
  }
  async function token(force) {
    if (!session) throw new Error('Signed out.');
    if (!force && session.exp > Date.now()) return session.idToken;
    keepTokens(await call(TOKEN + FIREBASE.apiKey, `grant_type=refresh_token&refresh_token=${encodeURIComponent(session.refreshToken)}`, true));
    return session.idToken;
  }
  async function verified() {
    const d = await call(AUTH + 'lookup?key=' + FIREBASE.apiKey, { idToken: await token() });
    return !!(((d.users || [])[0] || {}).emailVerified);
  }

  // ---------------------------------------------------------------- the user list (Firestore)
  const enc = (v) => typeof v === 'number' ? { integerValue: String(Math.round(v)) } : { stringValue: String(v) };
  const dec = (f) => { const o = {}; for (const [k, v] of Object.entries(f || {})) o[k] = 'integerValue' in v ? Number(v.integerValue) : v.stringValue; return o; };
  async function fs(method, path, body) {
    let r;
    try { r = await timed(DOCS() + path, { method, headers: { Authorization: `Bearer ${await token()}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error(OFFLINE); }
    if (r.status === 404) return null;
    if (r.status === 403) { const e = new Error('Not allowed.'); e.denied = true; throw e; }
    if (!r.ok) throw new Error('The account service had a problem. Try again.');
    return r.status === 204 ? {} : r.json();
  }
  const mask = (keys) => keys.map((k) => `updateMask.fieldPaths=${k}`).join('&');
  async function myRecord() { const d = await fs('GET', `users/${session.uid}`); return d ? dec(d.fields) : null; }
  async function createRecord(name, status) {
    const now = Date.now();
    await fs('PATCH', `users/${session.uid}?currentDocument.exists=false`, { fields: {
      email: enc(session.email), name: enc(name || ''), status: enc(status), platform: enc(platform()), created: enc(now), lastSeen: enc(now), version: enc(appVersion()) } });
  }
  async function touch(name) {
    const f = { platform: enc(platform()), lastSeen: enc(Date.now()), version: enc(appVersion()) };
    if (name != null) f.name = enc(name);
    await fs('PATCH', `users/${session.uid}?${mask(Object.keys(f))}`, { fields: f }).catch(() => {});
  }
  const appVersion = () => { try { return String((window.__velaVersion || '')); } catch (e) { return ''; } };
  async function isAdmin() { try { await fs('GET', 'users?pageSize=1'); return true; } catch (e) { return false; } }
  async function listUsers() {
    const out = [];
    let page = '';
    do {
      const d = await fs('GET', `users?pageSize=300${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`);
      for (const doc of (d && d.documents) || []) out.push(Object.assign({ uid: doc.name.split('/').pop() }, dec(doc.fields)));
      page = d && d.nextPageToken;
    } while (page);
    return out;
  }
  const setStatus = (uid, status) => fs('PATCH', `users/${uid}?${mask(['status'])}`, { fields: { status: enc(status) } });
  const removeUser = (uid) => fs('DELETE', `users/${uid}`);

  // ---------------------------------------------------------------- the screens
  const $ = (id) => document.getElementById(id);
  let overlay = null, admin = false, onReady = null, me = null;
  function build() {
    overlay = document.createElement('section');
    overlay.id = 'account';
    overlay.className = 'onboard account';
    overlay.setAttribute('aria-label', 'Your Vela account');
    overlay.innerHTML = `
      <div class="ob-step" data-acc="in">
        <div class="orbit hero" aria-hidden="true"><img src="vela.png" alt="" width="96" height="96"></div>
        <p class="hello">Vela</p>
        <h2 id="acc-title">Sign in</h2>
        <p class="ob-text" id="acc-sub">Use the email and password of your Vela account.</p>
        <input id="acc-name" class="ob-input" type="text" maxlength="40" placeholder="Your name" autocomplete="name" hidden>
        <input id="acc-email" class="ob-input" type="email" maxlength="120" placeholder="Email" autocomplete="email" spellcheck="false">
        <input id="acc-pass" class="ob-input" type="password" maxlength="120" placeholder="Password (6+ characters)" autocomplete="current-password">
        <p id="acc-error" class="error" role="alert" hidden></p>
        <button id="acc-go" type="button" class="button accent wide">Sign in</button>
        <button id="acc-switch" type="button" class="link">New here? Create an account</button>
        <button id="acc-forgot" type="button" class="link">Forgot password?</button>
      </div>
      <div class="ob-step" data-acc="wait" hidden>
        <span class="tile-icon t4 big"><svg class="i"><use href="#i-bell"/></svg></span>
        <h2 id="acc-wait-title">Almost there</h2>
        <p class="ob-text" id="acc-wait-text"></p>
        <p id="acc-wait-error" class="error" role="alert" hidden></p>
        <button id="acc-check" type="button" class="button accent wide">Check again</button>
        <button id="acc-resend" type="button" class="link" hidden>Send the email again</button>
        <button id="acc-out" type="button" class="link">Sign out</button>
      </div>`;
    document.body.append(overlay);
    let mode = 'in';
    const err = (text) => { $('acc-error').textContent = text || ''; $('acc-error').hidden = !text; };
    const setMode = (m) => {
      mode = m;
      $('acc-title').textContent = m === 'up' ? 'Create your account' : 'Sign in';
      $('acc-sub').textContent = m === 'up' ? 'The admin approves new accounts. You’ll get in as soon as they do.' : 'Use the email and password of your Vela account.';
      $('acc-name').hidden = m !== 'up';
      $('acc-go').textContent = m === 'up' ? 'Create account' : 'Sign in';
      $('acc-switch').textContent = m === 'up' ? 'Have an account? Sign in' : 'New here? Create an account';
      $('acc-forgot').hidden = m === 'up';
      $('acc-pass').autocomplete = m === 'up' ? 'new-password' : 'current-password';
      err();
    };
    $('acc-switch').addEventListener('click', () => setMode(mode === 'up' ? 'in' : 'up'));
    $('acc-go').addEventListener('click', async () => {
      const email = $('acc-email').value.trim(), password = $('acc-pass').value, name = $('acc-name').value.trim();
      if (!email || !password) { err('Enter your email and password.'); return; }
      if (mode === 'up' && !name) { err('Enter your name so the admin knows who you are.'); return; }
      $('acc-go').disabled = true; err();
      try {
        keepTokens(await call(AUTH + (mode === 'up' ? 'signUp' : 'signInWithPassword') + '?key=' + FIREBASE.apiKey, { email, password, returnSecureToken: true }));
        if (mode === 'up') { await call(AUTH + 'sendOobCode?key=' + FIREBASE.apiKey, { requestType: 'VERIFY_EMAIL', idToken: session.idToken }); session.name = name; save(); }
        $('acc-pass').value = '';
        await check();
      } catch (e) { err(e.message); }
      $('acc-go').disabled = false;
    });
    $('acc-forgot').addEventListener('click', async () => {
      const email = $('acc-email').value.trim();
      if (!email) { err('Type your email first, then tap “Forgot password?”.'); return; }
      try { await call(AUTH + 'sendOobCode?key=' + FIREBASE.apiKey, { requestType: 'PASSWORD_RESET', email }); err(); $('acc-sub').textContent = `We sent a reset link to ${email}. Open it, choose a new password, then sign in.`; }
      catch (e) { err(e.message); }
    });
    $('acc-check').addEventListener('click', () => check(true));
    $('acc-resend').addEventListener('click', async () => {
      try { await call(AUTH + 'sendOobCode?key=' + FIREBASE.apiKey, { requestType: 'VERIFY_EMAIL', idToken: await token() }); waitError(''); $('acc-wait-text').textContent = `We sent it again to ${session.email}. Check your inbox and spam folder.`; }
      catch (e) { waitError(e.message); }
    });
    $('acc-out').addEventListener('click', signOut);
    setMode('in');
  }
  const waitError = (text) => { $('acc-wait-error').textContent = text || ''; $('acc-wait-error').hidden = !text; };
  function show(step) {
    overlay.hidden = false;
    overlay.querySelectorAll('[data-acc]').forEach((s) => { s.hidden = s.dataset.acc !== step; });
  }
  function waiting(title, text, resend) {
    $('acc-wait-title').textContent = title;
    $('acc-wait-text').textContent = text;
    $('acc-resend').hidden = !resend;
    waitError('');
    show('wait');
  }

  // Where this person stands: signed out → sign in; email not confirmed → confirm; pending → wait; approved → Vela.
  async function check(manual) {
    if (!session) { show('in'); return; }
    try {
      if (!(await verified())) { waiting('Confirm your email', `We sent a link to ${session.email}. Open it (check spam too), then tap “Check again”.`, true); return; }
      await token(true); // a fresh pass that knows the email is confirmed
      admin = await isAdmin();
      me = await myRecord();
      if (!me) { await createRecord(session.name || '', admin ? 'approved' : 'pending'); me = await myRecord(); }
      if (admin && me.status !== 'approved') { await setStatus(session.uid, 'approved'); me.status = 'approved'; }
      if (me.status !== 'approved' && session.approved) { session.approved = false; save(); }
      if (me.status === 'blocked') { waiting('Access removed', 'The admin turned off your access to Vela. Ask them if you think this is a mistake.'); return; }
      if (me.status !== 'approved') { waiting('Waiting for approval', `Thanks, ${me.name || 'friend'}! The admin needs to approve your account. Tap “Check again” after they tell you it’s done.`); return; }
      overlay.hidden = true;
      touch(session.name ? session.name : null);
      delete session.name;
      session.approved = true; session.admin = admin; // so Vela still opens here with no internet
      save();
      document.dispatchEvent(new CustomEvent('vela-account', { detail: { email: session.email, admin } }));
      const go = onReady; onReady = null;
      if (go) go();
    } catch (e) {
      if (/Signed out|TOKEN_EXPIRED|INVALID_REFRESH_TOKEN|USER_NOT_FOUND/i.test(e.message)) { signOut(); return; }
      if (e.message === OFFLINE && session && session.approved) { letIn(); return; }
      if (manual || !overlay.hidden) { if (!overlay.querySelector('[data-acc="wait"]').hidden) waitError(e.message); else waiting('Can’t check your account', e.message + ' Tap “Check again” when you’re online.'); }
    }
  }
  // Opens Vela without checking online (no internet, but this device was approved before).
  function letIn() {
    if (overlay) overlay.hidden = true;
    admin = !!session.admin;
    document.dispatchEvent(new CustomEvent('vela-account', { detail: { email: session.email, admin, offline: true } }));
    const go = onReady; onReady = null;
    if (go) go();
    // Check again once the internet is back (a blocked account is stopped then).
    addEventListener('online', () => { if (!onReady) recheck(); }, { once: true });
  }
  async function recheck() {
    try {
      await token(true);
      const rec = await myRecord();
      if (rec && rec.status === 'blocked') { session.approved = false; save(); location.reload(); }
    } catch (e) { /* still offline */ }
  }
  function signOut() { session = null; save(); admin = false; me = null; location.reload(); }

  window.VelaAccount = {
    configured,
    /** Runs ready() once this person may use Vela (at once when accounts aren't set up yet). */
    gate(ready) {
      try { if (window.VelaAndroid && window.VelaAndroid.pageUp) window.VelaAndroid.pageUp(); } catch (e) { /* older bridge */ }
      if (!configured()) { ready(); return; }
      onReady = ready;
      build();
      check();
    },
    /** A new Vela is ready: offer it on the sign-in screens too (they cover the app's own update banner). */
    offerUpdate(version, go) {
      if (!overlay || overlay.hidden || overlay.querySelector('.acc-update')) return;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'button quiet wide acc-update';
      b.textContent = `✨ Update to Vela ${version}`;
      b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Downloading the update…'; go(); });
      overlay.querySelectorAll('.ob-step').forEach((step) => step.append(b.cloneNode(true)));
      overlay.querySelectorAll('.acc-update').forEach((x) => x.addEventListener('click', () => { x.disabled = true; x.textContent = 'Downloading the update…'; go(); }));
    },
    email: () => (session ? session.email : ''),
    isAdmin: () => admin,
    signOut,
    listUsers, setStatus, removeUser,
  };
})();
