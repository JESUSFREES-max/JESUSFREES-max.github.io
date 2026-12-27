/* ============================================================================
   Redemption Mobile Service — Client Portal shared client (rms-portal.js)
   Stage 2: phone-number + password login (the phone number is the user
   ID; the customer creates the password — no texts are ever sent, so
   login costs nothing) + the free garage log: vehicles, projects +
   journal, saved parts, saved resources, saved manuals, saved videos.

   HOW IT CONNECTS: each page sets window.RMS_PORTAL_CONFIG before loading
   this file. Only the Supabase ANON (public) key belongs here — it is safe
   to publish because Row-Level Security in the database does the guarding.
   NEVER put a service-role key in this file or any web page.

   PREVIEW MODE: if a page passes a placeholder key (one starting with
   PASTE_), this file runs in a clearly-labeled PREVIEW mode backed by
   the browser's own local storage, so the whole flow can be clicked
   through and reviewed: any phone number + any password of 6+
   characters creates an account and signs in. The project's real anon
   key is now the built-in default below (and is set in every staged
   page's config), so as shipped this code talks to the real Supabase
   project — PREVIEW only engages when a placeholder is supplied
   deliberately, which is what the verification harness does.
   ============================================================================ */
(function () {
  'use strict';

  var cfg = window.RMS_PORTAL_CONFIG || {};
  var SUPABASE_URL = cfg.supabaseUrl || 'https://eolxznhihtycmtpfkuta.supabase.co';
  var SUPABASE_ANON_KEY = cfg.supabaseAnonKey || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImVvbHh6bmhpaHR5Y210cGZrdXRhIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgwMzk0MjYsImV4cCI6MjExMzYxNTQyNn0.qOLZHN-7S67ibz0E2mKjrX3_FVS73WhwIEKdlCfkiEs';
  var PORTAL_URL = cfg.portalUrl || 'portal.html';
  var DEMO = !SUPABASE_ANON_KEY || SUPABASE_ANON_KEY.indexOf('PASTE_') === 0;
  var SUPABASE_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js';

  /* ---------------- small helpers ---------------- */
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = (Math.random() * 16) | 0, v = c === 'x' ? r : (r & 0x3) | 0x8;
      return v.toString(16);
    });
  }
  function normalizePhone(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length === 10) d = '1' + d;
    if (d.length === 11 && d.charAt(0) === '1') return '+' + d;
    if (String(raw || '').charAt(0) === '+' && d.length >= 11 && d.length <= 15) return '+' + d;
    return null;
  }
  function prettyPhone(e164) {
    var d = String(e164 || '').replace(/\D/g, '');
    if (d.length === 11 && d.charAt(0) === '1') {
      return '(' + d.slice(1, 4) + ') ' + d.slice(4, 7) + '-' + d.slice(7);
    }
    return e164 || '';
  }
  function hostLabel(url) {
    try {
      var h = new URL(url).hostname.replace(/^www\./, '').toLowerCase();
      var map = {
        'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'vimeo.com': 'Vimeo',
        'lemon-manuals.la': 'LEMON Manuals', 'charm.li': 'Operation CHARM',
        'partsouq.com': 'PartSouq', 'realoem.com': 'RealOEM', 'catcar.info': 'CatCar.info',
        'multcolib.org': 'Chilton Library', 'fvrl.org': 'Chilton Library',
        'ifixit.com': 'iFixit', 'manualslib.com': 'ManualsLib', 'nhtsa.gov': 'NHTSA',
        'jesusfrees-max.github.io': 'Redemption Mobile Service'
      };
      return map[h] || h;
    } catch (e) { return ''; }
  }
  function toast(msg) {
    var t = document.getElementById('rmsToast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'rmsToast';
      t.className = 'rms-toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ---------------- demo (preview) store ---------------- */
  var DEMO_KEY = 'rmsPortalPreviewV1';
  function demoLoad() {
    try {
      var raw = localStorage.getItem(DEMO_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* fall through */ }
    return { vehicles: [], projects: [], project_entries: [], saved_resources: [], saved_parts: [], saved_manuals: [], saved_videos: [] };
  }
  function demoSave(data) {
    try { localStorage.setItem(DEMO_KEY, JSON.stringify(data)); } catch (e) { /* private mode */ }
  }

  /* ---------------- auth + data layer ---------------- */
  var sb = null;          // supabase client (real mode)
  var sbLoading = null;   // promise while CDN loads
  var currentUser = null; // { id, phone }
  var listeners = [];

  function loadSupabase() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    if (sbLoading) return sbLoading;
    sbLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SUPABASE_CDN;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Could not load the sign-in library. Check your connection and try again.')); };
      document.head.appendChild(s);
    });
    return sbLoading;
  }
  function client() {
    if (DEMO) return Promise.resolve(null);
    if (sb) return Promise.resolve(sb);
    return loadSupabase().then(function () {
      sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      sb.auth.onAuthStateChange(function (_evt, session) {
        setUser(session && session.user ? { id: session.user.id, phone: phoneOfUser(session.user) } : null);
      });
      return sb;
    });
  }
  function setUser(u) {
    currentUser = u;
    listeners.forEach(function (fn) { try { fn(u); } catch (e) { /* keep going */ } });
    renderBar();
  }
  function getSession() {
    if (DEMO) {
      var phone = null;
      try { phone = sessionStorage.getItem('rmsPreviewPhone'); } catch (e) { /* ignore */ }
      setUser(phone ? { id: 'preview-user', phone: phone } : null);
      return Promise.resolve(currentUser);
    }
    return client().then(function (c) {
      return c.auth.getSession().then(function (res) {
        var s = res.data && res.data.session;
        setUser(s && s.user ? { id: s.user.id, phone: phoneOfUser(s.user) } : null);
        if (s && s.user) { claimPortalPreload(c); } // a preload may have been seeded after this account was created
        return currentUser;
      });
    });
  }
  /* Phone + password auth. The phone number is the user ID; the customer
     creates the password at signup. Real mode runs on Supabase's EMAIL
     provider, NOT its Phone provider: the dashboard will not save the
     Phone provider without an SMS provider's credentials, and none exist
     here by design (no texts, $0). Instead the client maps the phone
     number to a synthetic email-format account ID (see accountEmailFor)
     and uses ordinary email+password sign-up / sign-in, with "Confirm
     email" OFF in the dashboard so nothing is ever emailed either. The
     customer never sees the derived address — they only ever type their
     phone number + password (see SETUP.md step B).

     Preview mode keeps throwaway accounts in a separate local store (a
     simple hash, never the plain password — and nothing leaves this
     browser). First sign-in with an unknown number creates the account
     on the spot, so any phone + any 6+ character password signs in,
     exactly like the old code preview did. */
  var ACCOUNT_DOMAIN = 'portal.redemption-mobile.local';
  function accountEmailFor(phone) {
    // '+13605550144' -> '13605550144@portal.redemption-mobile.local'
    var digits = String(phone || '').replace(/^\+/, '');
    return digits ? digits + '@' + ACCOUNT_DOMAIN : '';
  }
  function phoneFromAccountId(email) {
    var m = /^(\d+)@portal\.redemption-mobile\.local$/.exec(String(email || ''));
    return m ? '+' + m[1] : '';
  }
  function phoneOfUser(u, fallback) {
    if (!u) return fallback || '';
    return u.phone || phoneFromAccountId(u.email) || fallback || '';
  }
  /* Best-effort profile sync: under email signup the auth trigger creates
     the profile row with a null phone, so after a successful signup or
     sign-in we stamp the real E.164 number onto the customer's own row
     (the "profiles: update own" RLS policy permits exactly that). Any
     failure here is swallowed — it must never break the login or the
     save flows; the next sign-in retries it. */
  function syncProfilePhone(c, userId, phone) {
    if (!c || !userId || !phone) return Promise.resolve();
    try {
      return Promise.resolve(
        c.from('profiles').update({ phone: phone }).eq('id', userId)
      ).then(function () { /* synced */ }, function () { /* best-effort */ });
    } catch (e) { return Promise.resolve(); }
  }
  /* Pre-loaded garages (De's portal standard, Dec 27, 2026 — Ben Shedd
     pilot): when Redemption sets up a customer's portal ahead of time —
     their car, their quotes/invoice lines, and the parts picked for
     their quote — the garage waits in the database keyed to the
     customer's phone number. On sign-in, claimPortalPreload() asks the
     database (the claim_portal_preload function) to move that waiting
     garage into this account; the function only ever hands a preload to
     the account whose own phone number it was keyed to, and only once.
     Best-effort by design: no preload waiting — or the function not
     applied yet — means nothing happens and login is never blocked. */
  var claimTried = false;
  function claimPortalPreload(c) {
    if (!c || claimTried) return Promise.resolve();
    claimTried = true;
    try {
      return Promise.resolve(c.rpc('claim_portal_preload')).then(function (res) {
        var d = res && res.data;
        if (d && d.claimed) {
          toast('Good news — we already set up your garage: your car, your quotes and the parts we picked for you are saved below ★');
          listeners.forEach(function (fn) { try { fn(currentUser); } catch (e) { /* keep going */ } });
        }
      }, function () { /* no preload waiting — stay silent */ });
    } catch (e) { return Promise.resolve(); }
  }
  var DEMO_ACCOUNTS_KEY = 'rmsPortalPreviewAccountsV1';
  function pwHash(pw) {
    var h = 5381, s = 'rms-preview:' + String(pw || '');
    for (var i = 0; i < s.length; i++) { h = ((h << 5) + h + s.charCodeAt(i)) | 0; }
    return 'h' + (h >>> 0).toString(16);
  }
  function demoAccounts() {
    try {
      var raw = localStorage.getItem(DEMO_ACCOUNTS_KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* fall through */ }
    return {};
  }
  function demoSaveAccounts(a) {
    try { localStorage.setItem(DEMO_ACCOUNTS_KEY, JSON.stringify(a)); } catch (e) { /* private mode */ }
  }
  function demoStartSession(phone) {
    try { sessionStorage.setItem('rmsPreviewPhone', phone); } catch (e) { /* ignore */ }
    setUser({ id: 'preview-user', phone: phone });
    return currentUser;
  }
  function passwordProblem(pw) {
    if (!pw || pw.length < 6) return 'Your password needs at least 6 characters.';
    return null;
  }
  function signUp(phone, password) {
    var bad = passwordProblem(password);
    if (bad) return Promise.reject(new Error(bad));
    if (DEMO) {
      var accounts = demoAccounts();
      if (accounts[phone]) {
        return Promise.reject(new Error('This number already has an account — use “Sign in” instead. (Preview accounts live in this browser only.)'));
      }
      accounts[phone] = { h: pwHash(password), created_at: new Date().toISOString() };
      demoSaveAccounts(accounts);
      return Promise.resolve(demoStartSession(phone));
    }
    return client().then(function (c) {
      return c.auth.signUp({ email: accountEmailFor(phone), password: password }).then(function (res) {
        if (res.error) throw res.error;
        var u = res.data && res.data.user;
        if (u) setUser({ id: u.id, phone: phoneOfUser(u, phone) });
        return syncProfilePhone(c, u && u.id, phone)
          .then(function () { return claimPortalPreload(c); })
          .then(function () { return currentUser; });
      });
    });
  }
  function signIn(phone, password) {
    var bad = passwordProblem(password);
    if (bad) return Promise.reject(new Error(bad));
    if (DEMO) {
      var accounts = demoAccounts();
      if (accounts[phone]) {
        if (accounts[phone].h !== pwHash(password)) {
          return Promise.reject(new Error('That password doesn’t match this number. Try again — or if you’re new here, use “Create account”.'));
        }
      } else {
        accounts[phone] = { h: pwHash(password), created_at: new Date().toISOString() };
        demoSaveAccounts(accounts);
      }
      return Promise.resolve(demoStartSession(phone));
    }
    return client().then(function (c) {
      return c.auth.signInWithPassword({ email: accountEmailFor(phone), password: password }).then(function (res) {
        if (res.error) throw res.error;
        var u = res.data && res.data.user;
        setUser(u ? { id: u.id, phone: phoneOfUser(u, phone) } : null);
        return syncProfilePhone(c, u && u.id, phone)
          .then(function () { return claimPortalPreload(c); })
          .then(function () { return currentUser; });
      });
    });
  }
  function friendlyAuthError(e, isCreate) {
    var msg = (e && e.message) || '';
    if (/invalid login credentials/i.test(msg)) {
      return 'That phone number and password don’t match. New here? Use “Create account”. Forgot your password? Call or text us at 360-772-8205 and we’ll reset it for you.';
    }
    if (/already registered|already exists|user already/i.test(msg)) {
      return 'This number already has an account — use “Sign in” instead.';
    }
    if (/password/i.test(msg) && /weak|short|least|characters/i.test(msg)) {
      return 'That password is too short — use at least 6 characters.';
    }
    return msg || (isCreate ? 'Could not create the account. Try again.' : 'Could not sign in. Try again.');
  }
  function signOut() {
    if (DEMO) {
      try { sessionStorage.removeItem('rmsPreviewPhone'); } catch (e) { /* ignore */ }
      setUser(null);
      return Promise.resolve();
    }
    return client().then(function (c) {
      return c.auth.signOut().then(function () { setUser(null); });
    });
  }

  /* Generic table access. Real mode leans on RLS: every row carries the
     signed-in customer's id, and the database refuses anything else. */
  function dbList(table) {
    if (!currentUser) return Promise.reject(new Error('Sign in first.'));
    if (DEMO) {
      var rows = (demoLoad()[table] || []).slice();
      rows.sort(function (a, b) { return (b.created_at || '') < (a.created_at || '') ? -1 : 1; });
      return Promise.resolve(rows);
    }
    return client().then(function (c) {
      return c.from(table).select('*').order('created_at', { ascending: false }).then(function (res) {
        if (res.error) throw res.error;
        return res.data || [];
      });
    });
  }
  function dbInsert(table, row) {
    if (!currentUser) return Promise.reject(new Error('Sign in first.'));
    var toSave = {};
    Object.keys(row).forEach(function (k) { toSave[k] = row[k]; });
    if (table !== 'profiles') toSave.user_id = currentUser.id;
    if (DEMO) {
      var data = demoLoad();
      var dupeTables = { saved_resources: 'url', saved_manuals: 'url', saved_videos: 'url' };
      if (dupeTables[table]) {
        var dupe = (data[table] || []).some(function (r) { return r[dupeTables[table]] === toSave[dupeTables[table]]; });
        if (dupe) { var err = new Error('Already in your library.'); err.code = '23505'; return Promise.reject(err); }
      }
      toSave.id = uuid();
      toSave.created_at = new Date().toISOString();
      toSave.updated_at = toSave.created_at;
      data[table] = data[table] || [];
      data[table].push(toSave);
      demoSave(data);
      return Promise.resolve(toSave);
    }
    return client().then(function (c) {
      return c.from(table).insert(toSave).select().single().then(function (res) {
        if (res.error) throw res.error;
        return res.data;
      });
    });
  }
  function dbUpdate(table, id, patch) {
    if (!currentUser) return Promise.reject(new Error('Sign in first.'));
    if (DEMO) {
      var data = demoLoad();
      (data[table] || []).forEach(function (r) {
        if (r.id === id) { Object.keys(patch).forEach(function (k) { r[k] = patch[k]; }); r.updated_at = new Date().toISOString(); }
      });
      demoSave(data);
      return Promise.resolve();
    }
    return client().then(function (c) {
      return c.from(table).update(patch).eq('id', id).then(function (res) {
        if (res.error) throw res.error;
      });
    });
  }
  function dbDelete(table, id) {
    if (!currentUser) return Promise.reject(new Error('Sign in first.'));
    if (DEMO) {
      var data = demoLoad();
      data[table] = (data[table] || []).filter(function (r) { return r.id !== id; });
      demoSave(data);
      return Promise.resolve();
    }
    return client().then(function (c) {
      return c.from(table).delete().eq('id', id).then(function (res) {
        if (res.error) throw res.error;
      });
    });
  }

  /* ---------------- styles (injected so every surface matches) ---------------- */
  var CSS = [
    '.rms-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;background:#0f2439;color:#fff;border-radius:12px;padding:10px 14px;margin-bottom:14px;font-size:13.5px;}',
    '.rms-bar a{color:#fbbf24;font-weight:800;text-decoration:none;}',
    '.rms-bar .rms-bar-right{margin-left:auto;display:flex;gap:8px;align-items:center;flex-wrap:wrap;}',
    '.rms-bar .rms-preview{background:#7c3aed;color:#fff;font-size:11px;font-weight:900;letter-spacing:.05em;padding:2px 8px;border-radius:999px;}',
    '.rms-btn{display:inline-block;background:#b48327;color:#fff;border:none;padding:8px 14px;border-radius:8px;font-weight:800;font-size:13.5px;cursor:pointer;text-decoration:none;}',
    '.rms-btn.navy{background:#0f2439;}',
    '.rms-btn.ghost{background:transparent;color:#fff;border:1.5px solid #64748b;}',
    '.rms-save-btn{display:inline-flex;align-items:center;gap:6px;background:#fff;color:#0f2439;border:1.5px solid #64748b;padding:6px 12px;border-radius:999px;font-weight:800;font-size:13px;cursor:pointer;margin-top:8px;}',
    '.rms-save-btn:hover{background:#f1f5f9;}',
    '.rms-save-btn.saved{background:#14532d;color:#fff;border-color:#14532d;}',
    '.rms-overlay{position:fixed;inset:0;background:rgba(2,6,16,.66);display:none;align-items:flex-start;justify-content:center;overflow:auto;padding:22px 12px;z-index:9999;}',
    '.rms-overlay.open{display:flex;}',
    '.rms-modal{background:#fff;border-radius:14px;max-width:460px;width:100%;padding:20px 18px;box-shadow:0 12px 40px rgba(0,0,0,.35);}',
    '.rms-modal h3{margin:0 0 6px;font-size:18px;color:#0f2439;}',
    '.rms-modal p{font-size:13.5px;color:#334155;line-height:1.55;}',
    '.rms-modal label{display:block;font-size:12.5px;font-weight:800;color:#0f2439;margin:10px 0 4px;}',
    '.rms-modal input,.rms-modal select,.rms-modal textarea{width:100%;font-size:15px;padding:10px 12px;border:1.5px solid #94a3b8;border-radius:9px;font-family:inherit;}',
    '.rms-modal .rms-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px;}',
    '.rms-modal .rms-err{color:#b91c1c;font-size:13px;font-weight:700;min-height:16px;}',
    '.rms-modal .rms-note{font-size:12px;color:#64748b;}',
    '.rms-toast{position:fixed;left:50%;bottom:22px;transform:translateX(-50%) translateY(20px);background:#0f2439;color:#fff;font-weight:800;font-size:14px;padding:11px 18px;border-radius:999px;opacity:0;pointer-events:none;transition:all .25s;z-index:10000;box-shadow:0 8px 24px rgba(0,0,0,.3);max-width:92vw;text-align:center;}',
    '.rms-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}'
  ].join('\n');
  var styleEl = document.createElement('style');
  styleEl.textContent = CSS;
  document.head.appendChild(styleEl);

  /* ---------------- portal bar ---------------- */
  function renderBar() {
    var bar = document.getElementById('rmsPortalBar');
    if (!bar) return;
    var html = '<span>★ <a href="' + esc(PORTAL_URL) + '">My Garage</a> — your free garage notebook: cars, projects, parts, manuals &amp; videos.</span>';
    html += '<span class="rms-bar-right">';
    if (DEMO) html += '<span class="rms-preview">PREVIEW</span>';
    if (currentUser) {
      html += '<span>Signed in · ' + esc(prettyPhone(currentUser.phone)) + '</span>';
      html += '<button type="button" class="rms-btn ghost" id="rmsBarOut">Sign out</button>';
    } else {
      html += '<button type="button" class="rms-btn" id="rmsBarIn">Sign in with your phone</button>';
    }
    html += '</span>';
    bar.className = 'rms-bar';
    bar.innerHTML = html;
    var inBtn = document.getElementById('rmsBarIn');
    if (inBtn) inBtn.addEventListener('click', function () { openLogin(); });
    var outBtn = document.getElementById('rmsBarOut');
    if (outBtn) outBtn.addEventListener('click', function () { signOut().then(function () { toast('Signed out.'); }); });
  }

  /* ---------------- modal plumbing ---------------- */
  function ensureOverlay() {
    var ov = document.getElementById('rmsOverlay');
    if (ov) return ov;
    ov = document.createElement('div');
    ov.id = 'rmsOverlay';
    ov.className = 'rms-overlay';
    ov.innerHTML = '<div class="rms-modal" role="dialog" aria-modal="true"></div>';
    ov.addEventListener('click', function (e) { if (e.target === ov) closeModal(); });
    document.body.appendChild(ov);
    return ov;
  }
  function openModal(html) {
    var ov = ensureOverlay();
    ov.querySelector('.rms-modal').innerHTML = html;
    ov.classList.add('open');
    var first = ov.querySelector('input, select, textarea, button');
    if (first) try { first.focus(); } catch (e) { /* ignore */ }
    return ov.querySelector('.rms-modal');
  }
  function closeModal() {
    var ov = document.getElementById('rmsOverlay');
    if (ov) ov.classList.remove('open');
  }

  /* ---------------- phone + password login ---------------- */
  var pendingAfterLogin = null;
  var loginPhoneDraft = '';
  function openLogin(after, mode) {
    if (after) pendingAfterLogin = after;
    var isCreate = mode !== 'signin';
    var m = openModal(
      '<h3>' + (isCreate ? 'Create your free account' : 'Welcome back — sign in') + '</h3>' +
      '<p>' + (isCreate
        ? 'Your phone number is your user ID, and you create the password. That&rsquo;s the whole signup — no texts, no email, no cost, no spam.'
        : 'Your phone number is your user ID — enter it with the password you created.') + '</p>' +
      (DEMO ? '<p class="rms-note"><strong>Preview mode:</strong> the portal isn&rsquo;t connected yet, so any phone number and any password (6 characters or more) will work here.</p>' : '') +
      '<label for="rmsPhone">Cell phone (your user ID)</label>' +
      '<input id="rmsPhone" type="tel" autocomplete="tel" placeholder="(360) 555-0144">' +
      '<label for="rmsPassword">' + (isCreate ? 'Create a password (6+ characters)' : 'Your password') + '</label>' +
      '<input id="rmsPassword" type="password" autocomplete="' + (isCreate ? 'new-password' : 'current-password') + '" placeholder="&bull;&bull;&bull;&bull;&bull;&bull;&bull;&bull;">' +
      '<div class="rms-err" id="rmsLoginErr"></div>' +
      '<div class="rms-row"><button type="button" class="rms-btn" id="rmsAuthGo">' + (isCreate ? 'Create my free account' : 'Sign in') + '</button>' +
      '<button type="button" class="rms-btn navy" id="rmsCancelLogin">Cancel</button></div>' +
      '<p class="rms-note">' + (isCreate
        ? 'Already have an account? <a href="#" id="rmsSwitchMode">Sign in instead</a>'
        : 'New here? <a href="#" id="rmsSwitchMode">Create your free account</a>') + '</p>' +
      '<p class="rms-note">Forgot your password? Call or text Redemption at <strong>360-772-8205</strong> and we&rsquo;ll reset it for you.</p>'
    );
    var phoneInput = m.querySelector('#rmsPhone');
    if (loginPhoneDraft) phoneInput.value = loginPhoneDraft;
    m.querySelector('#rmsCancelLogin').addEventListener('click', closeModal);
    m.querySelector('#rmsSwitchMode').addEventListener('click', function (ev) {
      ev.preventDefault();
      loginPhoneDraft = phoneInput.value;
      openLogin(null, isCreate ? 'signin' : 'create');
    });
    m.querySelector('#rmsAuthGo').addEventListener('click', function () {
      var phone = normalizePhone(phoneInput.value);
      var pw = m.querySelector('#rmsPassword').value;
      var err = m.querySelector('#rmsLoginErr');
      if (!phone) { err.textContent = 'That number doesn’t look complete — check it and try again.'; return; }
      err.textContent = isCreate ? 'Creating your account…' : 'Signing in…';
      var attempt = isCreate ? signUp(phone, pw) : signIn(phone, pw);
      attempt.then(function () {
        toast(isCreate ? 'Account created — welcome to your garage.' : 'Signed in — welcome back to your garage.');
        loginPhoneDraft = '';
        var next = pendingAfterLogin;
        pendingAfterLogin = null;
        if (next) { next(); } else { closeModal(); }
        listeners.forEach(function (fn) { try { fn(currentUser); } catch (e) { /* keep going */ } });
      }).catch(function (e) {
        err.textContent = friendlyAuthError(e, isCreate);
      });
    });
  }

  /* ---------------- save chooser ---------------- */
  var KIND_TABLE = { resource: 'saved_resources', manual: 'saved_manuals', video: 'saved_videos', part: 'saved_parts' };
  var KIND_LABEL = { resource: 'resource', manual: 'manual', video: 'video', part: 'part' };

  function vehicleProjectSelects(cb) {
    if (!currentUser) { cb([], []); return; }
    Promise.all([dbList('vehicles'), dbList('projects')]).then(function (res) {
      cb(res[0] || [], res[1] || []);
    }).catch(function () { cb([], []); });
  }
  function vehicleName(v) {
    if (!v) return '';
    var base = [v.year, v.make, v.model].filter(Boolean).join(' ');
    return v.nickname ? v.nickname + (base ? ' (' + base + ')' : '') : (base || 'Vehicle');
  }
  function openSaveChooser(item) {
    if (!currentUser) {
      openLogin(function () { openSaveChooser(item); });
      return;
    }
    vehicleProjectSelects(function (vehicles, projects) {
      var kind = item.kind || 'resource';
      var isPart = kind === 'part';
      var kindOptions = ['resource', 'manual', 'video', 'part'].map(function (k) {
        return '<option value="' + k + '"' + (k === kind ? ' selected' : '') + '>Save as ' + KIND_LABEL[k] + '</option>';
      }).join('');
      var vehOptions = '<option value="">No vehicle</option>' + vehicles.map(function (v) {
        return '<option value="' + esc(v.id) + '">' + esc(vehicleName(v)) + '</option>';
      }).join('');
      var projOptions = '<option value="">No project</option>' + projects.map(function (p) {
        return '<option value="' + esc(p.id) + '">' + esc(p.name) + '</option>';
      }).join('');
      var html =
        '<h3>Save to My Garage</h3>' +
        '<p><strong>' + esc(item.title || 'Untitled') + '</strong></p>' +
        '<label for="rmsKind">Save it as</label><select id="rmsKind">' + kindOptions + '</select>' +
        '<div id="rmsPartFields" style="display:' + (isPart ? 'block' : 'none') + '">' +
          '<label for="rmsOe">OE part number</label><input id="rmsOe" type="text" value="' + esc(item.oe || '') + '">' +
          '<label for="rmsAfter">Aftermarket part number</label><input id="rmsAfter" type="text" value="' + esc(item.aftermarket || '') + '">' +
          '<label for="rmsStoreName">Store</label><input id="rmsStoreName" type="text" value="' + esc(item.storeName || '') + '">' +
          '<label for="rmsPrice">Price you saw ($)</label><input id="rmsPrice" type="text" inputmode="decimal" value="' + esc(item.price || '') + '">' +
        '</div>' +
        '<div id="rmsLinkFields" style="display:' + (isPart ? 'none' : 'block') + '">' +
          '<label for="rmsVeh">For which vehicle? (optional)</label><select id="rmsVeh">' + vehOptions + '</select>' +
          '<label for="rmsProj">For which project? (optional)</label><select id="rmsProj">' + projOptions + '</select>' +
        '</div>' +
        '<label for="rmsNotes">Notes (optional)</label><textarea id="rmsNotes" rows="2" placeholder="Anything you want to remember about this one"></textarea>' +
        '<div class="rms-err" id="rmsSaveErr"></div>' +
        '<div class="rms-row"><button type="button" class="rms-btn" id="rmsDoSave">☆ Save it — free</button>' +
        '<button type="button" class="rms-btn navy" id="rmsCancelSave">Cancel</button></div>' +
        '<p class="rms-note">Saved under your phone number only — nobody else can see your garage.</p>';
      var m = openModal(html);
      var kindSel = m.querySelector('#rmsKind');
      kindSel.addEventListener('change', function () {
        // Part fields (numbers/store/price) show only for parts; the
        // vehicle/project link selects stay available for every kind
        // except plain resources, whose table carries no vehicle link.
        var k = kindSel.value;
        m.querySelector('#rmsPartFields').style.display = k === 'part' ? 'block' : 'none';
        m.querySelector('#rmsLinkFields').style.display = k === 'resource' ? 'none' : 'block';
      });
      // apply the initial kind's field visibility
      kindSel.dispatchEvent(new Event('change'));
      m.querySelector('#rmsCancelSave').addEventListener('click', closeModal);
      m.querySelector('#rmsDoSave').addEventListener('click', function () {
        var k = kindSel.value;
        var veh = m.querySelector('#rmsVeh').value || null;
        var proj = m.querySelector('#rmsProj').value || null;
        var notes = m.querySelector('#rmsNotes').value.trim() || null;
        var err = m.querySelector('#rmsSaveErr');
        var row;
        if (k === 'resource') {
          row = { title: item.title, url: item.url, section: item.section || null, notes: notes };
        } else if (k === 'manual') {
          row = { title: item.title, url: item.url, source: item.source || hostLabel(item.url), vehicle_id: veh, project_id: proj, notes: notes };
        } else if (k === 'video') {
          row = { title: item.title, url: item.url, platform: item.source || hostLabel(item.url), vehicle_id: veh, project_id: proj, notes: notes };
        } else {
          var priceRaw = m.querySelector('#rmsPrice').value.replace(/[^0-9.]/g, '');
          row = {
            part_name: item.title, oe_number: m.querySelector('#rmsOe').value.trim() || null,
            aftermarket_number: m.querySelector('#rmsAfter').value.trim() || null,
            store_name: m.querySelector('#rmsStoreName').value.trim() || null,
            store_url: item.url || null, tracked_url: item.trackedUrl || null,
            price_seen: priceRaw ? parseFloat(priceRaw) : null,
            source: item.trackedUrl ? 'finder' : 'manual',
            vehicle_id: veh, project_id: proj, notes: notes
          };
        }
        err.textContent = 'Saving…';
        dbInsert(KIND_TABLE[k], row).then(function () {
          closeModal();
          toast('Saved to your garage ★');
          markSavedButtons(item);
          listeners.forEach(function (fn) { try { fn(currentUser); } catch (e) { /* keep going */ } });
        }).catch(function (e) {
          if (e && e.code === '23505') { err.textContent = 'Already in your library — no need to save it twice.'; }
          else { err.textContent = (e && e.message) || 'Could not save. Try again.'; }
        });
      });
    });
  }
  function markSavedButtons(item) {
    $all('.rms-save-btn').forEach(function (b) {
      if (b.getAttribute('data-rms-url') === (item.url || '')) {
        b.classList.add('saved');
        b.innerHTML = '★ Saved';
      }
    });
  }

  /* ---------------- save-button discovery ---------------- */
  function makeSaveButton(item) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'rms-save-btn';
    b.setAttribute('data-rms-url', item.url || '');
    b.innerHTML = '☆ Save';
    b.title = 'Save this to your free garage — cars, projects, parts, manuals & videos, all under your phone number';
    b.addEventListener('click', function (ev) {
      ev.preventDefault();
      openSaveChooser(item);
    });
    return b;
  }
  function cleanTitle(text) {
    return String(text || '').replace(/★\s*DE'S PICK/i, '').replace(/\s+/g, ' ').trim();
  }
  function guessKind(sectionId, sectionText, url) {
    var s = ((sectionId || '') + ' ' + (sectionText || '')).toLowerCase();
    if (s.indexOf('video') !== -1 || /youtube\.com|youtu\.be|vimeo\.com/.test(url || '')) return 'video';
    if (s.indexOf('manual') !== -1 || s.indexOf('wiring') !== -1 || s.indexOf('catalog') !== -1 || s.indexOf('diagram') !== -1) return 'manual';
    return 'resource';
  }

  function discoverStandalone() {
    $all('.resource').forEach(function (r) {
      if (r.querySelector('.rms-save-btn')) return;
      var titleEl = r.querySelector('.item-title');
      var link = r.querySelector('a[href]');
      if (!titleEl || !link) return;
      var sectionEl = r.closest('.cat-section') || r.closest('section');
      var head = sectionEl ? sectionEl.querySelector('.card-head') : null;
      var item = {
        title: cleanTitle(titleEl.textContent),
        url: link.href,
        section: head ? head.textContent.replace(/\s+/g, ' ').trim() : '',
        source: hostLabel(link.href)
      };
      item.kind = guessKind(sectionEl ? sectionEl.id : '', item.section, item.url);
      var p = link.closest('p') || r;
      p.parentNode.insertBefore(makeSaveButton(item), p.nextSibling);
    });
  }

  function discoverHomepage() {
    var view = document.getElementById('viewResources');
    if (!view) return;
    $all('section.card', view).forEach(function (card) {
      var head = card.querySelector('.card-head');
      var sectionText = head ? head.textContent.replace(/\s+/g, ' ').trim() : '';
      var titles = $all('div[style*="font-weight:900"]', card);
      titles.forEach(function (t) {
        if (t.getAttribute('data-rms-wired')) return;
        // walk forward to this item's link paragraph, stopping at the next title
        var node = t.nextElementSibling;
        var linkP = null, link = null;
        while (node && !(node.matches && node.matches('div[style*="font-weight:900"]'))) {
          var a = node.tagName === 'A' ? node : node.querySelector && node.querySelector('a[href]');
          if (a) { link = a; linkP = node.tagName === 'P' ? node : (a.closest('p') || node); break; }
          node = node.nextElementSibling;
        }
        if (!link || !linkP) return;
        t.setAttribute('data-rms-wired', '1');
        var item = {
          title: cleanTitle(t.textContent),
          url: link.href,
          section: sectionText,
          source: hostLabel(link.href)
        };
        item.kind = guessKind('', sectionText, item.url);
        linkP.parentNode.insertBefore(makeSaveButton(item), linkP.nextSibling);
      });
    });
  }

  function discoverHooked() {
    $all('[data-rms-save]').forEach(function (el) {
      if (el.getAttribute('data-rms-wired')) return;
      el.setAttribute('data-rms-wired', '1');
      var item = {
        kind: el.getAttribute('data-rms-save') || 'resource',
        title: el.getAttribute('data-title') || el.textContent.replace(/\s+/g, ' ').trim(),
        url: el.getAttribute('data-url') || '',
        section: el.getAttribute('data-section') || '',
        source: el.getAttribute('data-source') || '',
        oe: el.getAttribute('data-oe') || '',
        aftermarket: el.getAttribute('data-aftermarket') || '',
        storeName: el.getAttribute('data-store-name') || '',
        trackedUrl: el.getAttribute('data-tracked-url') || '',
        price: el.getAttribute('data-price') || ''
      };
      var btn = makeSaveButton(item);
      if (el.getAttribute('data-rms-save') === 'part' || el.getAttribute('data-rms-save') === 'manual') {
        btn.innerHTML = item.kind === 'part' ? '☆ Save this part' : '☆ Save this manual';
      }
      el.parentNode.insertBefore(btn, el.nextSibling);
    });
  }

  function discover() {
    try { discoverStandalone(); } catch (e) { /* one bad item must not break the page */ }
    try { discoverHomepage(); } catch (e) { /* same */ }
    try { discoverHooked(); } catch (e) { /* same */ }
  }

  /* Dynamic surfaces (the Parts Finder renders part entries on tap, long
     after page load) keep adding [data-rms-save] hooks over time. Watch
     for DOM changes and re-run discovery, debounced. Discovery is
     idempotent — already-wired elements carry data-rms-wired and are
     skipped — and the observer pauses while discovery runs so the
     buttons it inserts don't retrigger it. */
  var discoverTimer = null;
  function watchForHooks() {
    if (!window.MutationObserver || !document.body) return;
    var obs = new MutationObserver(function () {
      if (discoverTimer) return;
      discoverTimer = setTimeout(function () {
        discoverTimer = null;
        obs.disconnect();
        try { discover(); } catch (e) { /* keep going */ }
        obs.observe(document.body, { childList: true, subtree: true });
      }, 250);
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }

  /* ---------------- public API (portal.html builds on this) ---------------- */
  window.RMSPortal = {
    ready: null, // set below
    isDemo: function () { return DEMO; },
    user: function () { return currentUser; },
    onUser: function (fn) { listeners.push(fn); if (currentUser !== null) { /* portal re-renders on ready */ } },
    openLogin: openLogin,
    signOut: signOut,
    signUp: signUp,
    signIn: signIn,
    list: dbList,
    insert: dbInsert,
    update: dbUpdate,
    remove: dbDelete,
    saveItem: openSaveChooser,
    vehicleName: vehicleName,
    prettyPhone: prettyPhone,
    hostLabel: hostLabel,
    toast: toast,
    esc: esc
  };

  function init() {
    renderBar();
    discover();
    watchForHooks();
    getSession().then(function () {
      renderBar();
      listeners.forEach(function (fn) { try { fn(currentUser); } catch (e) { /* keep going */ } });
    }).catch(function () { renderBar(); });
  }
  window.RMSPortal.ready = new Promise(function (resolve) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () { init(); resolve(); });
    } else { init(); resolve(); }
  });
})();
