/* Kintsugi PWA — logique complète, données 100 % locales (localStorage). */
'use strict';

/* ============ Utilitaires ============ */
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function announce(msg) { const el = $('#sr-status'); if (el) el.textContent = msg; }
function fmtDateTime(ts) {
  return new Date(ts).toLocaleString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
function fmtTime(ts) {
  return new Date(ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}
function countdownText(ts) {
  const diff = ts - Date.now();
  if (diff <= 0) return "c'est maintenant";
  const min = Math.round(diff / 60000);
  if (min < 60) return 'dans ' + min + ' minute' + (min > 1 ? 's' : '');
  const h = Math.floor(min / 60); const m = min % 60;
  if (h < 24) return 'dans ' + h + ' h' + (m ? ' ' + String(m).padStart(2, '0') : '');
  const d = Math.floor(h / 24);
  return 'dans ' + d + ' jour' + (d > 1 ? 's' : '');
}
function speak(text) {
  try {
    if (!('speechSynthesis' in window)) { announce("La lecture à voix haute n'est pas disponible sur cet appareil."); return; }
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR'; u.rate = 0.95;
    speechSynthesis.speak(u);
  } catch (e) { announce("La lecture à voix haute n'a pas pu démarrer."); }
}
function stopSpeak() { try { speechSynthesis.cancel(); } catch (e) { /* rien */ } }

/* ============ Stockage local ============ */
const LS_KEY = 'kintsugi-pwa-v1';
const defaultState = () => ({
  account: null, // {id, salt, hash, roles:{aide:bool, aidant:bool}, createdAt}
  session: false,
  activeProfile: 'aide',
  settings: { theme: 'clair', textsize: 'standard' },
  security: {
    lockEnabled: false, pinSalt: null, pinHash: null,
    webauthn: null, // {credId, publicKeyJwk, alg}
    totp: null // {secret, recovery:[hashes]}
  },
  moods: [], // {id, level, fields:{quoi,pourquoi,evenement,besoin}, quick, ts}
  agenda: [], // {id, title, ts, prepare, done, remindAt}
  meds: [], // {id, name, dose, times:['08:00'], note}
  medDoses: [], // {id, medId, ts, status:'pris'|'plus_tard'|'non_pris', reason}
  fiche: { qui: '', allergies: '', sante: '', aide: '', eviter: '', personnes: '', updatedAt: null },
  binomes: [], // {id, prenom, role, contract, energy, helps:[{id,text,ts,done}]}
  circlesJoined: [],
  filDoux: [], // {id, text, ts, supports:{la:0,crois:0,courage:0}}
  installDismissed: false
});
let S = loadState();
function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const d = defaultState();
    return Object.assign(d, parsed, {
      settings: Object.assign(d.settings, parsed.settings || {}),
      security: Object.assign(d.security, parsed.security || {}),
      fiche: Object.assign(d.fiche, parsed.fiche || {})
    });
  } catch (e) { return defaultState(); }
}
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) { /* stockage plein : on continue en mémoire */ }
}

/* ============ Cryptographie (WebCrypto) ============ */
function bufToB64(buf) {
  const bytes = new Uint8Array(buf); let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}
function b64ToBuf(b64) {
  const bin = atob(b64); const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}
function randomSalt() {
  const a = new Uint8Array(16); crypto.getRandomValues(a); return bufToB64(a.buffer);
}
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function hashSecret(secret, salt) { return sha256Hex(salt + ':' + secret); }

/* ============ TOTP (RFC 6238, SHA-1) ============ */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32Encode(bytes) {
  let bits = 0, val = 0, out = '';
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(str) {
  const clean = str.replace(/[^A-Z2-7]/gi, '').toUpperCase();
  let bits = 0, val = 0; const out = [];
  for (const ch of clean) {
    val = (val << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}
async function totpCode(secretB32, counter) {
  const key = await crypto.subtle.importKey('raw', base32Decode(secretB32), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new ArrayBuffer(8); const dv = new DataView(msg);
  dv.setUint32(4, counter >>> 0); dv.setUint32(0, Math.floor(counter / 4294967296));
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = sig[sig.length - 1] & 0x0f;
  const code = (((sig[off] & 0x7f) << 24) | (sig[off + 1] << 16) | (sig[off + 2] << 8) | sig[off + 3]) % 1000000;
  return String(code).padStart(6, '0');
}
async function verifyTotp(secretB32, code) {
  const clean = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return false;
  const counter = Math.floor(Date.now() / 30000);
  for (const c of [counter - 1, counter, counter + 1]) {
    if (await totpCode(secretB32, c) === clean) return true;
  }
  return false;
}
function newTotpSecret() {
  const a = new Uint8Array(20); crypto.getRandomValues(a); return base32Encode(a);
}
function newRecoveryCode() {
  const a = new Uint8Array(5); crypto.getRandomValues(a);
  return base32Encode(a).slice(0, 8).replace(/(.{4})(.{4})/, '$1-$2');
}

/* ============ WebAuthn (biométrie locale) ============ */
function b64url(buf) {
  return bufToB64(buf).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlToBuf(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return b64ToBuf(s);
}
function parseAuthData(buf) {
  const dv = new DataView(buf);
  const flags = dv.getUint8(32);
  const out = { flags, signCount: dv.getUint32(33), attested: null };
  if (flags & 0x40) {
    let off = 37 + 16; // rpIdHash(32)+flags(1)+signCount(4)+aaguid(16)
    const credLen = dv.getUint16(off); off += 2;
    out.attested = { credId: buf.slice(off, off + credLen), coseStart: off + credLen };
  }
  return out;
}
/* Décodeur CBOR minimal (cartes, entiers, chaînes d'octets/texte, tableaux) */
function cborDecode(buf, offset) {
  const dv = new DataView(buf); let pos = offset || 0;
  function read() {
    const b = dv.getUint8(pos++); const major = b >> 5; let info = b & 31; let len;
    if (info < 24) len = info;
    else if (info === 24) len = dv.getUint8(pos++);
    else if (info === 25) { len = dv.getUint16(pos); pos += 2; }
    else if (info === 26) { len = dv.getUint32(pos); pos += 4; }
    else if (info === 27) { len = dv.getUint32(pos + 4); pos += 8; }
    else throw new Error('CBOR non pris en charge');
    if (major === 0) return len;
    if (major === 1) return -1 - len;
    if (major === 2) { const v = buf.slice(pos, pos + len); pos += len; return v; }
    if (major === 3) { const v = new TextDecoder().decode(new Uint8Array(buf, pos, len)); pos += len; return v; }
    if (major === 4) { const arr = []; for (let i = 0; i < len; i++) arr.push(read()); return arr; }
    if (major === 5) { const map = {}; for (let i = 0; i < len; i++) { const k = read(); map[k] = read(); } return map; }
    throw new Error('CBOR major non pris en charge');
  }
  return read();
}
async function coseToJwk(cose) {
  const kty = cose[1];
  if (kty === 2) { // EC2
    return { kty: 'EC', crv: 'P-256', x: b64url(cose[-2]), y: b64url(cose[-3]), ext: true };
  }
  if (kty === 3) { // RSA
    return { kty: 'RSA', n: b64url(cose[-1]), e: b64url(cose[-2]), ext: true };
  }
  throw new Error('Type de clé non pris en charge');
}
function webauthnSupported() {
  return !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
}
async function platformAuthenticatorAvailable() {
  if (!webauthnSupported()) return false;
  try {
    if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
  } catch (e) { /* on continue */ }
  return true;
}
function webauthnErrorMessage(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError') return "La vérification a été refusée ou annulée. Réessaie en regardant l'écran, ou utilise ton code PIN.";
  if (name === 'InvalidStateError') return "Cette empreinte ou ce visage est déjà enregistré pour Kintsugi sur cet appareil. Tu peux l'utiliser pour déverrouiller.";
  if (name === 'SecurityError') return "Le navigateur refuse la biométrie sur cette page. Vérifie que l'adresse commence bien par https, ou utilise ton code PIN.";
  if (name === 'NotSupportedError') return "Cet appareil ou ce navigateur ne permet pas la biométrie pour Kintsugi. Le code PIN reste disponible.";
  if (name === 'AbortError') return "La vérification a été interrompue. Réessaie tranquillement.";
  return "La biométrie n'a pas pu aboutir. Tu peux réessayer ou utiliser ton code PIN.";
}
async function registerBiometric() {
  if (!webauthnSupported()) throw new Error('WebAuthn non disponible dans ce navigateur ou hors contexte sécurisé (https).');
  const challenge = new Uint8Array(32); crypto.getRandomValues(challenge);
  const userId = new Uint8Array(16); crypto.getRandomValues(userId);
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: 'Kintsugi', id: location.hostname },
      user: { id: userId, name: (S.account && S.account.id) || 'kintsugi', displayName: 'Kintsugi' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
      timeout: 60000,
      attestation: 'none'
    }
  });
  const authData = parseAuthData(cred.response.getAuthenticatorData
    ? cred.response.getAuthenticatorData()
    : cborDecode(cred.response.attestationObject).authData);
  if (!authData.attested) throw new Error("L'enregistrement biométrique n'a pas renvoyé de clé.");
  const cose = cborDecode(
    cred.response.getAuthenticatorData ? cred.response.getAuthenticatorData() : cborDecode(cred.response.attestationObject).authData,
    authData.attested.coseStart
  );
  const jwk = await coseToJwk(cose);
  S.security.webauthn = { credId: b64url(cred.rawId), publicKeyJwk: jwk, alg: cose[3] };
  S.security.lockEnabled = true;
  save();
}
async function verifyBiometric() {
  const stored = S.security.webauthn;
  if (!stored) throw new Error("Aucune biométrie n'est enregistrée sur cet appareil.");
  if (!webauthnSupported()) throw new Error('WebAuthn non disponible dans ce navigateur ou hors contexte sécurisé (https).');
  const challenge = new Uint8Array(32); crypto.getRandomValues(challenge);
  const assertion = await navigator.credentials.get({
    publicKey: {
      challenge,
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: b64urlToBuf(stored.credId) }],
      userVerification: 'required',
      timeout: 60000
    }
  });
  const resp = assertion.response;
  const authData = parseAuthData(resp.authenticatorData);
  if (!(authData.flags & 0x04)) throw new Error("La vérification par le visage ou l'empreinte n'a pas été confirmée.");
  const clientData = JSON.parse(new TextDecoder().decode(resp.clientDataJSON));
  if (clientData.type !== 'webauthn.get') throw new Error('Réponse biométrique inattendue.');
  if (b64urlToBuf(clientData.challenge).byteLength !== 32) throw new Error('Défi biométrique invalide.');
  const clientHash = await crypto.subtle.digest('SHA-256', resp.clientDataJSON);
  const signed = new Uint8Array(resp.authenticatorData.byteLength + clientHash.byteLength);
  signed.set(new Uint8Array(resp.authenticatorData), 0);
  signed.set(new Uint8Array(clientHash), resp.authenticatorData.byteLength);
  const jwk = stored.publicKeyJwk;
  let ok = false;
  if (jwk.kty === 'EC') {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRawEcdsa(resp.signature), signed);
  } else if (jwk.kty === 'RSA') {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    ok = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, resp.signature, signed);
  }
  if (!ok) throw new Error("La signature biométrique n'a pas pu être vérifiée.");
}
function derToRawEcdsa(der) {
  const bytes = new Uint8Array(der);
  if (bytes[0] !== 0x30) return der;
  let off = 2;
  if (bytes[1] & 0x80) off += (bytes[1] & 0x7f);
  function readInt() {
    if (bytes[off++] !== 0x02) throw new Error('Signature invalide');
    const len = bytes[off++];
    let v = bytes.slice(off, off + len); off += len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32); out.set(v, 32 - v.length); return out;
  }
  const r = readInt(); const s = readInt();
  const raw = new Uint8Array(64); raw.set(r, 0); raw.set(s, 32);
  return raw.buffer;
}

/* ============ Navigation / écrans ============ */
let currentTab = 'accueil';
let currentView = null; // vue détail éventuelle
let jdReturnTo = 'welcome';
let locked = false;

function showScreen(name) {
  ['welcome', 'login', 'lock', 'app', 'jd'].forEach((n) => {
    const el = $('#screen-' + n);
    if (el) el.hidden = (n !== name);
  });
  const inApp = name === 'app';
  $('#topbar').hidden = !inApp;
  $('#tabbar').hidden = !inApp;
  updateTopbar();
  window.scrollTo(0, 0);
}
function updateTopbar() {
  const p = $('#topbar-profile');
  if (p && S.account) p.textContent = S.activeProfile === 'aidant' ? 'Profil aidant' : 'Profil aidé';
}
function applySettings() {
  document.documentElement.dataset.theme = S.settings.theme === 'fonce' ? 'dark' : 'light';
  document.documentElement.dataset.textsize = S.settings.textsize;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', S.settings.theme === 'fonce' ? '#2a1622' : '#db2777');
}
function goTab(tab) {
  currentTab = tab; currentView = null;
  $$('#tabbar .tab').forEach((b) => {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  });
  renderApp();
}
function renderApp() {
  const view = $('#app-view');
  if (!view) return;
  stopSpeak();
  if (currentView) { currentView(view); return; }
  if (currentTab === 'accueil') viewAccueil(view);
  else if (currentTab === 'binome') viewBinome(view);
  else if (currentTab === 'agenda') viewAgenda(view);
  else if (currentTab === 'communaute') viewCommunaute(view);
  else viewPlus(view);
  $('#contenu').focus({ preventScroll: true });
}
function openView(fn) { currentView = fn; renderApp(); }
function backBtn(label) {
  return '<button type="button" class="btn btn-ghost" data-action="back">← ' + esc(label || 'Retour') + '</button>';
}

/* ============ Installation PWA ============ */
let deferredInstall = null;
function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent); }
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
function setupInstall() {
  const bar = $('#install-bar');
  if (isStandalone() || S.installDismissed) { bar.hidden = true; return; }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstall = e;
    $('#install-btn').hidden = false;
    bar.hidden = false;
  });
  if (isIOS()) {
    $('#install-ios').hidden = false;
    bar.hidden = false;
  }
  $('#install-btn').addEventListener('click', async () => {
    if (!deferredInstall) return;
    deferredInstall.prompt();
    try { await deferredInstall.userChoice; } catch (e) { /* rien */ }
    deferredInstall = null;
    bar.hidden = true;
  });
  $('#install-close').addEventListener('click', () => {
    S.installDismissed = true; save(); bar.hidden = true;
  });
}

/* ============ Service worker ============ */
function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then((reg) => {
      if (reg.update) reg.update().catch(() => {});
    }).catch(() => { /* hors ligne non disponible */ });
    let swReloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (swReloaded) return;
      swReloaded = true;
      window.location.reload();
    });
  });
}

/* ============ Connexion ============ */
let loginNeedsTotp = false;
function setupLogin() {
  const form = $('#login-form');
  const pwToggle = $('#login-pw-toggle');
  pwToggle.addEventListener('click', () => {
    const pw = $('#login-pw');
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    pwToggle.textContent = show ? 'Masquer' : 'Afficher';
  });
  $('#login-id').addEventListener('input', () => {
    const isNew = !S.account || S.account.id !== $('#login-id').value.trim().toLowerCase();
    $('#login-pw2-wrap').hidden = !isNew;
    $('#login-pw-label').textContent = isNew ? 'Crée ton mot de passe' : 'Mot de passe';
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#login-error');
    err.hidden = true;
    const id = $('#login-id').value.trim().toLowerCase();
    const pw = $('#login-pw').value;
    const aide = $('#role-aide').checked;
    const aidant = $('#role-aidant').checked;
    function fail(msg) { err.textContent = msg; err.hidden = false; announce(msg); }
    if (!id) return fail('Indique ton adresse e-mail ou ton numéro de téléphone.');
    if (!aide && !aidant) return fail('Choisis au moins un rôle : personne aidée, aidant, ou les deux.');

    if (!S.account || S.account.id !== id) {
      const pw2 = $('#login-pw2').value;
      if (pw.length < 8) return fail('Ton mot de passe doit faire au moins 8 caractères.');
      if (pw !== pw2) return fail('Les deux mots de passe ne sont pas identiques. Réessaie doucement.');
      const salt = randomSalt();
      S.account = { id, salt, hash: await hashSecret(pw, salt), roles: { aide, aidant }, createdAt: Date.now() };
      S.activeProfile = aide ? 'aide' : 'aidant';
      S.session = true; save();
      enterApp();
      announce('Bienvenue dans Kintsugi. Ton compte est créé sur ce téléphone.');
      return;
    }
    const hash = await hashSecret(pw, S.account.salt);
    if (hash !== S.account.hash) return fail("Ce mot de passe ne correspond pas. Réessaie tranquillement.");
    S.account.roles = { aide: aide || S.account.roles.aide, aidant: aidant || S.account.roles.aidant };
    if (S.security.totp && !loginNeedsTotp) {
      loginNeedsTotp = true;
      $('#login-totp-wrap').hidden = false;
      $('#login-submit').textContent = 'Valider le code';
      announce('Mot de passe accepté. Entre maintenant ton code à 6 chiffres.');
      $('#login-totp').focus();
      return;
    }
    if (S.security.totp && loginNeedsTotp) {
      const code = $('#login-totp').value.trim();
      const okTotp = await verifyTotp(S.security.totp.secret, code);
      let okRecovery = false;
      if (!okTotp) {
        const h = await sha256Hex(code.toUpperCase());
        const idx = S.security.totp.recovery.indexOf(h);
        if (idx >= 0) { okRecovery = true; S.security.totp.recovery.splice(idx, 1); }
      }
      if (!okTotp && !okRecovery) return fail("Ce code n'est pas valide. Vérifie ton application d'authentification et réessaie.");
      loginNeedsTotp = false;
    }
    S.session = true; save();
    enterApp();
  });
  $('#login-back').addEventListener('click', () => showScreen('welcome'));
  $('#login-jd').addEventListener('click', () => openJourDifficile('login'));
}
function enterApp() {
  locked = false;
  showScreen('app');
  goTab('accueil');
  startReminderEngine();
}
function logout() {
  S.session = false; save();
  stopReminderEngine();
  showScreen('welcome');
  announce('Tu es déconnecté·e. À bientôt.');
}

/* ============ Verrouillage ============ */
async function maybeLock() {
  if (!S.session) { showScreen('welcome'); return; }
  if (S.security.lockEnabled && (S.security.webauthn || S.security.pinHash)) {
    locked = true;
    showScreen('lock');
    const bioBtn = $('#lock-bio');
    const msg = $('#lock-bio-msg');
    msg.hidden = true;
    if (S.security.webauthn) {
      bioBtn.hidden = false;
      // Biométrie proposée automatiquement à l'ouverture
      setTimeout(() => tryBiometricUnlock(true), 350);
    } else {
      bioBtn.hidden = true;
      $('#lock-pin').focus();
    }
    return;
  }
  enterApp();
}
async function tryBiometricUnlock(auto) {
  const msg = $('#lock-bio-msg');
  const err = $('#lock-error');
  err.hidden = true;
  msg.hidden = false;
  msg.textContent = 'Préparation de Face ID / empreinte…';
  try {
    await verifyBiometric();
    msg.textContent = 'C\'est toi. Bienvenue.';
    locked = false;
    enterApp();
  } catch (e) {
    msg.textContent = webauthnErrorMessage(e);
    if (!auto) announce(msg.textContent);
    $('#lock-pin').focus();
  }
}
function setupLock() {
  $('#lock-bio').addEventListener('click', () => tryBiometricUnlock(false));
  $('#lock-pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#lock-error');
    const pin = $('#lock-pin').value.trim();
    if (!S.security.pinHash) {
      err.textContent = "Aucun code PIN n'est créé. Utilise ton mot de passe complet ci-dessous.";
      err.hidden = false; return;
    }
    const h = await hashSecret(pin, S.security.pinSalt);
    if (h === S.security.pinHash) {
      $('#lock-pin').value = '';
      locked = false;
      enterApp();
    } else {
      err.textContent = "Ce code PIN n'est pas le bon. Réessaie doucement.";
      err.hidden = false;
    }
  });
  $('#lock-password').addEventListener('click', () => {
    S.session = false; save();
    showScreen('login');
  });
  $('#lock-jd').addEventListener('click', () => openJourDifficile('lock'));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && S.session && S.security.lockEnabled && !locked && $('#screen-app').hidden === false) {
      maybeLock();
    }
  });
}

/* ============ Notifications & rappels ============ */
let reminderTimer = null;
const snoozed = {}; // clé -> timestamp de réaffichage
function notify(title, body) {
  try {
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then((reg) => {
        if (reg.showNotification) reg.showNotification(title, { body, icon: 'icon-192.png', badge: 'icon-192.png' });
      }).catch(() => { try { new Notification(title, { body, icon: 'icon-192.png' }); } catch (e) { /* rien */ } });
    } else {
      new Notification(title, { body, icon: 'icon-192.png' });
    }
  } catch (e) { /* notifications non disponibles */ }
}
async function askNotifications() {
  if (!('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try { return await Notification.requestPermission(); } catch (e) { return 'denied'; }
}
function showReminder(title, text, actions) {
  $('#reminder-title').textContent = title;
  $('#reminder-text').textContent = text;
  const box = $('#reminder-actions');
  box.innerHTML = '';
  actions.forEach((a) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ' + (a.primary ? 'btn-primary' : a.jd ? 'btn-jd' : 'btn-ghost') + ' btn-big';
    b.textContent = a.label;
    b.addEventListener('click', () => { hideReminder(); a.fn && a.fn(); });
    box.appendChild(b);
  });
  $('#reminder-overlay').hidden = false;
  announce(title + '. ' + text);
  const first = box.querySelector('button');
  if (first) first.focus();
}
function hideReminder() { $('#reminder-overlay').hidden = true; }
document.addEventListener('DOMContentLoaded', () => {
  const closeBtn = document.getElementById('reminder-close');
  if (closeBtn) closeBtn.addEventListener('click', hideReminder);
});
function startReminderEngine() {
  stopReminderEngine();
  checkReminders();
  reminderTimer = setInterval(checkReminders, 20000);
}
function stopReminderEngine() {
  if (reminderTimer) { clearInterval(reminderTimer); reminderTimer = null; }
}
function checkReminders() {
  if (!S.session || locked) return;
  if (!$('#reminder-overlay').hidden) return;
  const now = Date.now();
  // Agenda : rappel à l'heure du rendez-vous (ou à l'heure snoozée)
  for (const ev of S.agenda) {
    if (ev.done) continue;
    const key = 'agenda:' + ev.id;
    const when = snoozed[key] || ev.ts;
    if (now >= when && now - when < 30 * 60000 && !ev._shown) {
      ev._shown = true;
      notify('Rappel Kintsugi', ev.title + ' — ' + fmtTime(ev.ts));
      showReminder('C\'est bientôt l\'heure',
        ev.title + ' à ' + fmtTime(ev.ts) + (ev.prepare ? '. À préparer / apporter : ' + ev.prepare : ''),
        [
          { label: "J'ai compris", primary: true, fn: () => { ev.done = true; save(); renderApp(); } },
          { label: 'Je pars maintenant', fn: () => { ev.done = true; save(); renderApp(); } },
          { label: 'Rappelle-moi dans 10 minutes', fn: () => { snoozed[key] = Date.now() + 10 * 60000; ev._shown = false; } },
          { label: "J'ai besoin d'aide", jd: true, fn: () => openJourDifficile('app') }
        ]);
      return;
    }
  }
  // Traitements : fenêtre de rappel à l'heure de prise
  const today = new Date(); today.setHours(0, 0, 0, 0);
  for (const med of S.meds) {
    for (const t of med.times) {
      const [h, m] = t.split(':').map(Number);
      const ts = today.getTime() + (h * 60 + m) * 60000;
      const key = 'med:' + med.id + ':' + t;
      const already = S.medDoses.some((d) => d.medId === med.id && d.slot === t && d.day === today.getTime());
      if (already) continue;
      const when = snoozed[key] || ts;
      if (now >= when && now - when < 3 * 3600000) {
        notify('Traitement', med.name + (med.dose ? ' — ' + med.dose : ''));
        showReminder('C\'est l\'heure de ton traitement',
          med.name + (med.dose ? ' — ' + med.dose : '') + (med.note ? '. ' + med.note : ''),
          [
            { label: 'Pris', primary: true, fn: () => recordDose(med, t, today.getTime(), 'pris') },
            { label: 'Plus tard (10 minutes)', fn: () => { snoozed[key] = Date.now() + 10 * 60000; } },
            { label: 'Je ne le prends pas', fn: () => recordDose(med, t, today.getTime(), 'non_pris') }
          ]);
        return;
      }
    }
  }
}
function recordDose(med, slot, day, status) {
  S.medDoses.push({ id: uid(), medId: med.id, slot, day, ts: Date.now(), status });
  save();
  announce(status === 'pris' ? 'Prise notée. Bravo de prendre soin de toi.' : 'Noté, sans jugement.');
  renderApp();
}

/* ============ Vue Accueil ============ */
const MOOD_STEPS = [
  { e: '😭', w: 'Au plus bas' }, { e: '😖', w: 'Très mal' }, { e: '😢', w: 'Mal' },
  { e: '😟', w: 'Pas bien' }, { e: '😕', w: 'Bof' }, { e: '😐', w: 'Moyen' },
  { e: '🙂', w: 'Ça va' }, { e: '😊', w: 'Bien' }, { e: '😄', w: 'Très bien' }, { e: '🤩', w: 'Au top' }
];
const MOOD_QUICK = ["Je n'arrive pas à expliquer", 'Je suis épuisée', "J'ai besoin qu'on m'écoute", "Il s'est passé quelque chose de difficile"];
function lastMood() { return S.moods.length ? S.moods[S.moods.length - 1] : null; }
function nextEvent() {
  const now = Date.now();
  return S.agenda.filter((e) => !e.done && e.ts >= now - 30 * 60000).sort((a, b) => a.ts - b.ts)[0] || null;
}
function nextDose() {
  const now = new Date(); const today = new Date(now); today.setHours(0, 0, 0, 0);
  let best = null;
  for (const med of S.meds) {
    for (const t of med.times) {
      const [h, m] = t.split(':').map(Number);
      let ts = today.getTime() + (h * 60 + m) * 60000;
      if (ts < now.getTime()) ts += 86400000;
      if (!best || ts < best.ts) best = { med, t, ts };
    }
  }
  return best;
}
function viewAccueil(view) {
  const mood = lastMood();
  const ev = nextEvent();
  const dose = nextDose();
  view.innerHTML =
    '<h1>Aujourd\'hui</h1><p class="screen-sub">L\'essentiel de ta journée, en un coup d\'œil.</p>' +
    '<div class="card"><h2>Mon humeur du jour</h2>' +
    (mood
      ? '<p class="mood-emoji" aria-hidden="true">' + MOOD_STEPS[mood.level - 1].e + '</p>' +
        '<p class="mood-word">' + esc(MOOD_STEPS[mood.level - 1].w) + ' <span class="muted">(' + mood.level + '/10, ' + esc(fmtTime(mood.ts)) + ')</span></p>'
      : '<p>Tu n\'as pas encore indiqué ton humeur aujourd\'hui.</p>') +
    '<button type="button" class="btn btn-primary btn-big" data-action="go-mood">' + (mood ? 'Mettre à jour mon humeur' : 'Dire comment je vais') + '</button></div>' +
    '<div class="card"><h2>Prochain rendez-vous</h2>' +
    (ev
      ? '<p><strong>' + esc(ev.title) + '</strong><br>' + esc(fmtDateTime(ev.ts)) + ' — ' + esc(countdownText(ev.ts)) + '</p>' +
        (ev.prepare ? '<p>À préparer / apporter : ' + esc(ev.prepare) + '</p>' : '')
      : '<p>Aucun rendez-vous à venir.</p>') +
    '<button type="button" class="btn btn-ghost" data-action="go-agenda">Voir mon agenda</button></div>' +
    '<div class="card"><h2>Prochaine prise de traitement</h2>' +
    (dose
      ? '<p><strong>' + esc(dose.med.name) + '</strong>' + (dose.med.dose ? ' — ' + esc(dose.med.dose) : '') + '<br>à ' + esc(dose.t) + ' (' + esc(countdownText(dose.ts)) + ')</p>'
      : '<p>Aucun traitement enregistré.</p>') +
    '<button type="button" class="btn btn-ghost" data-action="go-meds">Mes traitements</button></div>' +
    '<div class="card card-soft"><h2>Un moment difficile ?</h2><p>Ancrage, respiration, numéros d\'urgence : tout est là, tout de suite.</p>' +
    '<button type="button" class="btn btn-jd btn-big" data-action="go-jd">Jour difficile</button></div>' +
    '<div class="card"><h2>Découvrir</h2><p>Des fiches simples pour comprendre les troubles, sans diagnostic.</p>' +
    '<button type="button" class="btn btn-ghost" data-action="go-fiches">Voir les fiches des troubles</button></div>' +
    '<p class="notice">Version PWA : tes données restent sur ce téléphone, sans synchronisation entre téléphones pour l\'instant.</p>';
  bindCommon(view);
}

/* ============ Vue Humeur ============ */
function viewMood(view) {
  let level = 6;
  const quickSel = new Set();
  view.innerHTML =
    backBtn('Accueil') +
    '<h1>Comment je vais ?</h1><p class="screen-sub">Fais glisser la barre, du plus mal au meilleur. Ton humeur est notée sur ce téléphone et partagée avec ton binôme quand vous serez connectés.</p>' +
    '<div class="card">' +
    '<p class="mood-emoji" id="mood-emoji" aria-hidden="true">🙂</p>' +
    '<p class="mood-word" id="mood-word">Ça va (6/10)</p>' +
    '<label class="field"><span>Mon humeur</span>' +
    '<input type="range" class="mood-range" id="mood-range" min="1" max="10" step="1" value="6" aria-label="Humeur de 1 à 10"></label>' +
    '<div class="mood-scale" aria-hidden="true"><span>😭</span><span>😐</span><span>🤩</span></div>' +
    '<div class="row"><button type="button" class="btn btn-ghost" id="mood-minus" aria-label="Baisser l\'humeur">−</button>' +
    '<button type="button" class="btn btn-ghost" id="mood-plus" aria-label="Monter l\'humeur">+</button></div>' +
    '<p id="mood-comment-note" class="info"></p>' +
    '<div class="chips" id="mood-quick" role="group" aria-label="Phrases rapides"></div>' +
    '<label class="field"><span>Qu\'est-ce qui ne va pas ?</span><textarea id="mood-quoi" rows="2"></textarea></label>' +
    '<label class="field"><span>Pourquoi je me sens comme ça ?</span><textarea id="mood-pourquoi" rows="2"></textarea></label>' +
    '<label class="field"><span>Il s\'est passé quelque chose ?</span><textarea id="mood-evenement" rows="2"></textarea></label>' +
    '<label class="field"><span>De quoi j\'aurais besoin ?</span><textarea id="mood-besoin" rows="2"></textarea></label>' +
    '<p id="mood-error" class="error" role="alert" hidden></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="mood-send">Envoyer mon humeur</button>' +
    '<button type="button" class="btn btn-jd btn-big" data-action="go-jd">J\'ai besoin d\'aide maintenant</button>' +
    '</div>' +
    '<div class="card"><h2>Historique</h2><ul class="list" id="mood-history"></ul></div>';
  const range = $('#mood-range', view);
  function refresh() {
    const step = MOOD_STEPS[level - 1];
    $('#mood-emoji', view).textContent = step.e;
    $('#mood-word', view).textContent = step.w + ' (' + level + '/10)';
    range.value = level;
    range.setAttribute('aria-valuetext', step.w + ', ' + level + ' sur 10');
    const needs = level <= 5;
    $('#mood-comment-note', view).textContent = needs
      ? 'Quand ça ne va pas (1 à 5), un petit commentaire est demandé : quelques mots, ou une phrase rapide ci-dessous. Ça aide ton aidant à comprendre.'
      : 'Quand ça va bien (6 à 10), le commentaire est facultatif : tu peux envoyer tout de suite.';
    const hasText = ['quoi', 'pourquoi', 'evenement', 'besoin'].some((k) => $('#mood-' + k, view).value.trim()) || quickSel.size > 0;
    $('#mood-send', view).disabled = needs && !hasText;
  }
  const quickBox = $('#mood-quick', view);
  MOOD_QUICK.forEach((q) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.textContent = q; b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      if (quickSel.has(q)) { quickSel.delete(q); b.setAttribute('aria-pressed', 'false'); }
      else { quickSel.add(q); b.setAttribute('aria-pressed', 'true'); }
      refresh();
    });
    quickBox.appendChild(b);
  });
  range.addEventListener('input', () => { level = Number(range.value); refresh(); });
  $('#mood-minus', view).addEventListener('click', () => { level = Math.max(1, level - 1); refresh(); });
  $('#mood-plus', view).addEventListener('click', () => { level = Math.min(10, level + 1); refresh(); });
  ['quoi', 'pourquoi', 'evenement', 'besoin'].forEach((k) => $('#mood-' + k, view).addEventListener('input', refresh));
  $('#mood-send', view).addEventListener('click', () => {
    const fields = {
      quoi: $('#mood-quoi', view).value.trim(), pourquoi: $('#mood-pourquoi', view).value.trim(),
      evenement: $('#mood-evenement', view).value.trim(), besoin: $('#mood-besoin', view).value.trim()
    };
    const hasText = Object.values(fields).some(Boolean) || quickSel.size > 0;
    if (level <= 5 && !hasText) {
      const err = $('#mood-error', view);
      err.textContent = 'Ajoute quelques mots ou choisis une phrase rapide : ton aidant comprendra mieux.';
      err.hidden = false; return;
    }
    S.moods.push({ id: uid(), level, fields, quick: Array.from(quickSel), ts: Date.now() });
    save();
    announce('Humeur envoyée : ' + MOOD_STEPS[level - 1].w + '. Merci de prendre soin de toi.');
    currentView = null; goTab('accueil');
  });
  const hist = $('#mood-history', view);
  const items = S.moods.slice().reverse().slice(0, 14);
  hist.innerHTML = items.length ? items.map((m) => {
    const detail = [m.quick && m.quick.join(', '), m.fields && m.fields.quoi].filter(Boolean).join(' — ');
    return '<li>' + MOOD_STEPS[m.level - 1].e + ' <strong>' + esc(MOOD_STEPS[m.level - 1].w) + '</strong> (' + m.level + '/10) · ' + esc(fmtDateTime(m.ts)) +
      (detail ? '<br><span class="muted">' + esc(detail) + '</span>' : '') + '</li>';
  }).join('') : '<li class="muted">Aucune humeur envoyée pour l\'instant.</li>';
  refresh();
  bindCommon(view);
}

/* ============ Vue Agenda ============ */
function viewAgenda(view) {
  const upcoming = S.agenda.filter((e) => !e.done).sort((a, b) => a.ts - b.ts);
  const past = S.agenda.filter((e) => e.done).sort((a, b) => b.ts - a.ts).slice(0, 10);
  view.innerHTML =
    '<h1>Agenda</h1><p class="screen-sub">Tes rendez-vous et les choses importantes, avec ce qu\'il faut préparer. Sur cette version, l\'agenda reste sur ce téléphone.</p>' +
    '<p class="notice">Les rappels s\'affichent dans l\'application ouverte. Sur iPhone, ils sonnent quand l\'application est ouverte ; autorise les notifications pour être prévenu·e aussi en arrière-plan quand c\'est possible.</p>' +
    '<div class="card"><h2>Ajouter un rendez-vous</h2>' +
    '<label class="field"><span>Quoi ?</span><input type="text" id="ag-title" placeholder="Ex. : rendez-vous chez le médecin"></label>' +
    '<label class="field"><span>Quand ?</span><input type="datetime-local" id="ag-when"></label>' +
    '<label class="field"><span>À préparer / apporter</span><input type="text" id="ag-prepare" placeholder="Ex. : carte vitale, mutuelle"></label>' +
    '<p id="ag-error" class="error" role="alert" hidden></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="ag-add">Ajouter</button></div>' +
    '<div class="card"><h2>À venir</h2><ul class="list" id="ag-list"></ul></div>' +
    (past.length ? '<div class="card"><h2>Terminés</h2><ul class="list">' + past.map((e) => '<li>✅ ' + esc(e.title) + ' · ' + esc(fmtDateTime(e.ts)) + '</li>').join('') + '</ul></div>' : '');
  const list = $('#ag-list', view);
  list.innerHTML = upcoming.length ? '' : '<li class="muted">Aucun rendez-vous à venir.</li>';
  upcoming.forEach((ev) => {
    const li = document.createElement('li');
    li.innerHTML = '<strong>' + esc(ev.title) + '</strong><br>' + esc(fmtDateTime(ev.ts)) + ' — ' + esc(countdownText(ev.ts)) +
      (ev.prepare ? '<br>À préparer / apporter : ' + esc(ev.prepare) : '');
    const row = document.createElement('div'); row.className = 'row';
    [['J\'ai compris', () => { ev.done = true; }], ['Je pars maintenant', () => { ev.done = true; }],
     ['Rappelle-moi dans 10 minutes', () => { snoozed['agenda:' + ev.id] = Date.now() + 10 * 60000; ev._shown = false; announce('D\'accord, rappel dans 10 minutes.'); }],
     ['Supprimer', () => { S.agenda = S.agenda.filter((x) => x.id !== ev.id); }]].forEach(([label, fn]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost btn-small'; b.textContent = label;
      b.addEventListener('click', () => { fn(); save(); renderApp(); });
      row.appendChild(b);
    });
    const help = document.createElement('button');
    help.type = 'button'; help.className = 'btn btn-jd btn-small'; help.textContent = "J'ai besoin d'aide";
    help.addEventListener('click', () => openJourDifficile('app'));
    row.appendChild(help);
    li.appendChild(row);
    list.appendChild(li);
  });
  $('#ag-add', view).addEventListener('click', async () => {
    const title = $('#ag-title', view).value.trim();
    const when = $('#ag-when', view).value;
    const err = $('#ag-error', view);
    if (!title || !when) { err.textContent = 'Indique le rendez-vous et sa date/heure.'; err.hidden = false; return; }
    S.agenda.push({ id: uid(), title, ts: new Date(when).getTime(), prepare: $('#ag-prepare', view).value.trim(), done: false });
    save();
    await askNotifications();
    announce('Rendez-vous ajouté : ' + title);
    renderApp();
  });
  bindCommon(view);
}

/* ============ Vue Traitements ============ */
function viewMeds(view) {
  view.innerHTML =
    backBtn('Accueil') +
    '<h1>Mes traitements</h1><p class="screen-sub">Tes médicaments et leurs heures de prise. À l\'heure, une fenêtre te proposera Pris, Plus tard ou Je ne le prends pas.</p>' +
    '<div class="card"><h2>Ajouter un traitement</h2>' +
    '<label class="field"><span>Nom du traitement</span><input type="text" id="med-name" placeholder="Ex. : Paracétamol"></label>' +
    '<label class="field"><span>Dosage, en mots simples</span><input type="text" id="med-dose" placeholder="Ex. : 1 comprimé, avec un repas"></label>' +
    '<label class="field"><span>Heures de prise (séparées par des virgules)</span><input type="text" id="med-times" placeholder="Ex. : 08:00, 20:00" inputmode="numeric"></label>' +
    '<label class="field"><span>Remarque (facultatif)</span><input type="text" id="med-note"></label>' +
    '<p id="med-error" class="error" role="alert" hidden></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="med-add">Ajouter</button></div>' +
    '<div class="card"><h2>Mes traitements</h2><ul class="list" id="med-list"></ul></div>' +
    '<div class="card"><h2>Historique récent</h2><ul class="list" id="med-history"></ul></div>';
  const list = $('#med-list', view);
  list.innerHTML = S.meds.length ? '' : '<li class="muted">Aucun traitement pour l\'instant.</li>';
  S.meds.forEach((med) => {
    const li = document.createElement('li');
    li.innerHTML = '<strong>' + esc(med.name) + '</strong>' + (med.dose ? ' — ' + esc(med.dose) : '') + '<br>Heures : ' + esc(med.times.join(', ')) + (med.note ? '<br>' + esc(med.note) : '');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-ghost btn-small'; b.textContent = 'Supprimer';
    b.addEventListener('click', () => { S.meds = S.meds.filter((x) => x.id !== med.id); save(); renderApp(); });
    li.appendChild(document.createElement('br')); li.appendChild(b);
    list.appendChild(li);
  });
  const hist = $('#med-history', view);
  const doses = S.medDoses.slice().reverse().slice(0, 14);
  hist.innerHTML = doses.length ? doses.map((d) => {
    const med = S.meds.find((m) => m.id === d.medId);
    const label = d.status === 'pris' ? '✅ Pris' : '⏭️ Non pris';
    return '<li>' + label + ' — ' + esc(med ? med.name : 'Traitement') + ' · ' + esc(fmtDateTime(d.ts)) + '</li>';
  }).join('') : '<li class="muted">Aucune prise notée pour l\'instant.</li>';
  $('#med-add', view).addEventListener('click', async () => {
    const name = $('#med-name', view).value.trim();
    const timesRaw = $('#med-times', view).value.split(',').map((s) => s.trim()).filter(Boolean);
    const times = timesRaw.filter((t) => /^\d{1,2}:\d{2}$/.test(t)).map((t) => {
      const [h, m] = t.split(':'); return String(Number(h)).padStart(2, '0') + ':' + m;
    });
    const err = $('#med-error', view);
    if (!name || !times.length) { err.textContent = 'Indique le nom et au moins une heure au format 08:00.'; err.hidden = false; return; }
    S.meds.push({ id: uid(), name, dose: $('#med-dose', view).value.trim(), times, note: $('#med-note', view).value.trim() });
    save();
    await askNotifications();
    announce('Traitement ajouté : ' + name);
    renderApp();
  });
  bindCommon(view);
}

/* ============ Vue Binôme ============ */
function viewBinome(view) {
  const roleLabel = S.activeProfile === 'aidant' ? 'aidant' : 'personne aidée';
  view.innerHTML =
    '<h1>Mon binôme</h1><p class="screen-sub">Une personne aidée, un aidant : vous avancez ensemble. Tu es ici en profil ' + esc(roleLabel) + '.</p>' +
    '<p class="notice">Sur cette version PWA, les binômes restent sur ce téléphone : l\'ajout se fait à la main, et rien n\'est partagé à distance pour l\'instant.</p>' +
    '<div class="card"><h2>Ajouter un binôme</h2>' +
    '<label class="field"><span>Prénom de l\'autre personne</span><input type="text" id="bi-prenom"></label>' +
    '<label class="field"><span>Son rôle pour toi</span><select id="bi-role"><option value="aidant">Mon aidant</option><option value="aide">La personne que j\'aide</option></select></label>' +
    '<button type="button" class="btn btn-primary btn-big" id="bi-add">Ajouter ce binôme</button></div>' +
    '<div id="bi-list"></div>' +
    '<div class="card"><h2>Mon humeur partagée</h2><p>Ton aidant verra ton humeur quand vous serez connectés. En attendant, elle est notée ici.</p>' +
    '<button type="button" class="btn btn-primary" data-action="go-mood">Envoyer mon humeur</button></div>';
  const box = $('#bi-list', view);
  if (!S.binomes.length) {
    box.innerHTML = '<div class="card"><p class="muted">Aucun binôme pour l\'instant. Ajoute la personne qui t\'accompagne, ou celle que tu accompagnes.</p></div>';
  }
  S.binomes.forEach((bi) => {
    const card = document.createElement('div');
    card.className = 'card';
    const energyLabels = ['😞', '😐', '🙂', '😊', '🤩'];
    card.innerHTML =
      '<h2>' + esc(bi.prenom) + ' <span class="muted">(' + (bi.role === 'aidant' ? 'mon aidant' : 'personne que j\'aide') + ')</span></h2>' +
      '<h3>Notre contrat</h3>' +
      '<label class="field"><span>Ce qu\'on se promet (fréquence, horaires, mot de pause…)</span><textarea rows="3" data-contract>' + esc(bi.contract || '') + '</textarea></label>' +
      '<button type="button" class="btn btn-ghost btn-small" data-save-contract>Enregistrer le contrat</button>' +
      '<h3>Boussole d\'énergie de l\'aidant</h3><p class="muted">Comment va l\'énergie de l\'aidant aujourd\'hui ?</p>' +
      '<div class="energy" role="group" aria-label="Niveau d\'énergie de 1 à 5">' +
      energyLabels.map((e, i) => '<button type="button" data-energy="' + (i + 1) + '" aria-pressed="' + (bi.energy === i + 1) + '" aria-label="Énergie ' + (i + 1) + ' sur 5">' + e + '</button>').join('') +
      '</div>' +
      '<h3>Demandes d\'aide</h3><ul class="list" data-helps></ul>' +
      '<label class="field"><span>Je demande…</span><input type="text" data-help-input placeholder="Ex. : m\'accompagner à un rendez-vous"></label>' +
      '<div class="row"><button type="button" class="btn btn-primary btn-small" data-help-add>Envoyer la demande</button>' +
      '<button type="button" class="btn btn-ghost btn-small" data-bi-del>Retirer ce binôme</button></div>';
    const helps = $('[data-helps]', card);
    helps.innerHTML = bi.helps.length ? '' : '<li class="muted">Aucune demande pour l\'instant.</li>';
    bi.helps.forEach((h) => {
      const li = document.createElement('li');
      li.innerHTML = (h.done ? '✅ ' : '🕐 ') + esc(h.text) + ' <span class="muted">· ' + esc(fmtDateTime(h.ts)) + '</span>';
      if (!h.done) {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-ghost btn-small'; b.textContent = 'Marquer comme fait';
        b.addEventListener('click', () => { h.done = true; save(); renderApp(); });
        li.appendChild(document.createElement('br')); li.appendChild(b);
      }
      helps.appendChild(li);
    });
    $('[data-save-contract]', card).addEventListener('click', () => {
      bi.contract = $('[data-contract]', card).value.trim(); save();
      announce('Contrat enregistré.');
    });
    $$('[data-energy]', card).forEach((b) => b.addEventListener('click', () => {
      bi.energy = Number(b.dataset.energy); save(); renderApp();
    }));
    $('[data-help-add]', card).addEventListener('click', () => {
      const input = $('[data-help-input]', card);
      const text = input.value.trim();
      if (!text) return;
      bi.helps.push({ id: uid(), text, ts: Date.now(), done: false });
      save(); renderApp();
    });
    $('[data-bi-del]', card).addEventListener('click', () => {
      S.binomes = S.binomes.filter((x) => x.id !== bi.id); save(); renderApp();
    });
    box.appendChild(card);
  });
  $('#bi-add', view).addEventListener('click', () => {
    const prenom = $('#bi-prenom', view).value.trim();
    if (!prenom) { announce('Indique le prénom de l\'autre personne.'); return; }
    S.binomes.push({ id: uid(), prenom, role: $('#bi-role', view).value, contract: '', energy: 3, helps: [] });
    save(); renderApp();
  });
  bindCommon(view);
}

/* ============ Vue Communauté ============ */
const CIRCLES = [
  'Dépression', 'Anxiété', 'Trouble bipolaire', 'Borderline', 'TDI et dissociation',
  'ATDS', 'TDAH', 'Autisme', 'Troubles du comportement alimentaire', 'Deuil',
  'Aidants', 'Jeunes adultes', 'Reconstruction après un choc'
];
function viewCommunaute(view) {
  view.innerHTML =
    '<h1>Communauté</h1><p class="screen-sub">Des cercles par vécu partagé, et un fil doux où l\'on se soutient par des mots, pas par des likes.</p>' +
    '<p class="notice">Sur cette version PWA, la communauté reste sur ce téléphone : tes mots et tes cercles ne partent pas sur un serveur pour l\'instant.</p>' +
    '<div class="card"><h2>Les cercles</h2><ul class="list" id="circles"></ul></div>' +
    '<div class="card"><h2>Le fil doux</h2>' +
    '<label class="field"><span>Déposer un mot</span><textarea id="fil-text" rows="3" placeholder="Un mot pour la communauté…"></textarea></label>' +
    '<button type="button" class="btn btn-primary btn-big" id="fil-add">Déposer mon mot</button>' +
    '<ul class="list" id="fil-list"></ul></div>';
  const circles = $('#circles', view);
  CIRCLES.forEach((name) => {
    const joined = S.circlesJoined.includes(name);
    const li = document.createElement('li');
    li.innerHTML = '<strong>' + esc(name) + '</strong> ' + (joined ? '<span class="muted">(membre)</span>' : '');
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn btn-ghost btn-small';
    b.textContent = joined ? 'Quitter le cercle' : 'Rejoindre le cercle';
    b.addEventListener('click', () => {
      S.circlesJoined = joined ? S.circlesJoined.filter((c) => c !== name) : S.circlesJoined.concat(name);
      save(); renderApp();
    });
    li.appendChild(document.createElement('br')); li.appendChild(b);
    circles.appendChild(li);
  });
  const fil = $('#fil-list', view);
  const posts = S.filDoux.slice().reverse();
  fil.innerHTML = posts.length ? '' : '<li class="muted">Aucun mot déposé pour l\'instant. Le premier peut être le tien.</li>';
  posts.forEach((post) => {
    const li = document.createElement('li');
    li.innerHTML = '<p>' + esc(post.text) + '</p><p class="muted">' + esc(fmtDateTime(post.ts)) + '</p>';
    const row = document.createElement('div'); row.className = 'row';
    [['la', 'Je suis là'], ['crois', 'Je te crois'], ['courage', 'Courage']].forEach(([key, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost btn-small';
      b.textContent = label + (post.supports[key] ? ' (' + post.supports[key] + ')' : '');
      b.addEventListener('click', () => { post.supports[key]++; save(); renderApp(); });
      row.appendChild(b);
    });
    li.appendChild(row);
    fil.appendChild(li);
  });
  $('#fil-add', view).addEventListener('click', () => {
    const text = $('#fil-text', view).value.trim();
    if (!text) return;
    S.filDoux.push({ id: uid(), text, ts: Date.now(), supports: { la: 0, crois: 0, courage: 0 } });
    save(); renderApp();
  });
  bindCommon(view);
}

/* ============ Vue Plus ============ */
function viewPlus(view) {
  view.innerHTML =
    '<h1>Plus</h1><p class="screen-sub">Tout le reste de Kintsugi, rangé simplement.</p>' +
    '<div class="card"><ul class="list">' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-fiche">🆘 Ma fiche incident</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-fiches">📖 Fiches des troubles</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-meds">💊 Mes traitements</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-how">🧭 Comment ça marche</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-settings">⚙ Paramètres</button></li>' +
    '<li><button type="button" class="btn btn-jd btn-big" data-action="go-jd">Jour difficile</button></li>' +
    '</ul></div>' +
    '<p class="notice">Version PWA de Kintsugi : elle s\'installe sur l\'écran d\'accueil (Android et iPhone) et tes données restent sur ce téléphone, sans synchronisation entre téléphones pour l\'instant.</p>';
  bindCommon(view);
}
function viewHow(view) {
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Comment ça marche</h1><p class="screen-sub">Kintsugi en quatre idées simples.</p>' +
    '<div class="card"><h2>1. Ton binôme</h2><p>Une personne aidée et un aidant avancent ensemble : humeur du jour, contrat, demandes d\'aide. Une personne aidée peut aussi aider quelqu\'un d\'autre, avec un second profil.</p></div>' +
    '<div class="card"><h2>2. Ton quotidien</h2><p>L\'agenda te rappelle tes rendez-vous et ce qu\'il faut préparer. Les traitements te proposent Pris, Plus tard ou Je ne le prends pas, sans jugement.</p></div>' +
    '<div class="card"><h2>3. La communauté</h2><p>Des cercles par vécu partagé et un fil doux : on dépose un mot, on répond « Je suis là », « Je te crois », « Courage ». Pas de likes, pas de classement.</p></div>' +
    '<div class="card"><h2>4. Les jours difficiles</h2><p>Le mode Jour difficile est toujours là, même sans connexion : ancrage 5-4-3-2-1, respiration, et les numéros 3114, 15 et 112.</p></div>';
  bindCommon(view);
}

/* ============ Fiche incident ============ */
function viewFiche(view) {
  const f = S.fiche;
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Ma fiche incident</h1><p class="screen-sub">Tout ce qui est important à savoir sur toi en cas de problème. Tout est facultatif, tout reste sur ce téléphone.</p>' +
    '<div class="card">' +
    '<label class="field"><span>Qui je suis</span><textarea id="fi-qui" rows="2">' + esc(f.qui) + '</textarea></label>' +
    '<label class="field"><span>Allergies (et quoi faire)</span><textarea id="fi-allergies" rows="2">' + esc(f.allergies) + '</textarea></label>' +
    '<label class="field"><span>Traitements et santé importante</span><textarea id="fi-sante" rows="3">' + esc(f.sante) + '</textarea></label>' +
    '<label class="field"><span>Ce qui m\'aide en crise</span><textarea id="fi-aide" rows="2">' + esc(f.aide) + '</textarea></label>' +
    '<label class="field"><span>À éviter</span><textarea id="fi-eviter" rows="2">' + esc(f.eviter) + '</textarea></label>' +
    '<label class="field"><span>Personnes à prévenir (prénom et numéro)</span><textarea id="fi-personnes" rows="2">' + esc(f.personnes) + '</textarea></label>' +
    (f.updatedAt ? '<p class="muted">Dernière mise à jour : ' + esc(fmtDateTime(f.updatedAt)) + '</p>' : '') +
    '<button type="button" class="btn btn-primary btn-big" id="fi-save">Enregistrer ma fiche</button>' +
    '<button type="button" class="btn btn-ghost btn-big" id="fi-show">Montrer aux secours</button>' +
    '</div>' +
    '<div class="card"><h2>Urgences</h2><div class="urgent-grid">' +
    '<a class="btn btn-urgent" href="tel:3114">📞 3114 — prévention du suicide</a>' +
    '<a class="btn btn-urgent" href="tel:15">📞 15 — SAMU</a>' +
    '<a class="btn btn-urgent" href="tel:112">📞 112 — urgences européennes</a>' +
    '</div></div>';
  $('#fi-save', view).addEventListener('click', () => {
    S.fiche = {
      qui: $('#fi-qui', view).value.trim(), allergies: $('#fi-allergies', view).value.trim(),
      sante: $('#fi-sante', view).value.trim(), aide: $('#fi-aide', view).value.trim(),
      eviter: $('#fi-eviter', view).value.trim(), personnes: $('#fi-personnes', view).value.trim(),
      updatedAt: Date.now()
    };
    save(); announce('Fiche incident enregistrée.'); renderApp();
  });
  $('#fi-show', view).addEventListener('click', () => openView(viewFicheSecours));
  bindCommon(view);
}
function viewFicheSecours(view) {
  const f = S.fiche;
  const rows = [
    ['Qui je suis', f.qui], ['Allergies', f.allergies], ['Traitements et santé importante', f.sante],
    ['Ce qui m\'aide en crise', f.aide], ['À éviter', f.eviter], ['Personnes à prévenir', f.personnes]
  ].filter(([, v]) => v);
  view.innerHTML =
    backBtn('Ma fiche') +
    '<h1>À montrer aux secours</h1>' +
    '<div class="card big-text">' +
    (rows.length ? rows.map(([k, v]) => '<p><strong>' + esc(k) + ' :</strong><br>' + esc(v) + '</p>').join('') : '<p>La fiche est encore vide.</p>') +
    '</div>' +
    '<button type="button" class="btn btn-primary btn-big" id="secours-listen">🔊 Écouter</button>' +
    '<button type="button" class="btn btn-ghost btn-big" id="secours-stop">Arrêter la lecture</button>';
  $('#secours-listen', view).addEventListener('click', () => {
    speak(rows.map(([k, v]) => k + ' : ' + v).join('. ') || 'La fiche est encore vide.');
  });
  $('#secours-stop', view).addEventListener('click', stopSpeak);
  bindCommon(view);
}

/* ============ Fiches d'information ============ */
const FICHE_DISCLAIMER = "Information générale : elle ne remplace pas l'avis d'un professionnel de santé et ne pose pas de diagnostic.";
const FICHES = [
  ['Dépression', "Un trouble de l'humeur qui dure : tristesse profonde, perte d'envie et d'énergie, parfois des semaines ou des mois. Ce n'est ni de la paresse ni un manque de volonté.", "Fatigue immense, sommeil et appétit perturbés, difficulté à se concentrer, sentiment de vide ou de culpabilité. Les petites choses du quotidien peuvent sembler insurmontables.", "Des rythmes réguliers (sommeil, repas, lumière du jour), de tout petits pas, garder un lien même léger avec les autres. Les soins existent : psychothérapies et, si besoin, médicaments prescrits par un médecin.", "Être présent sans forcer, proposer des choses simples et concrètes, croire la personne quand elle dit qu'elle n'y arrive pas. Éviter les « secoue-toi ».", "Si la tristesse dure plus de deux semaines, s'aggrave, ou si des idées de mort apparaissent : consulter un médecin, un psychiatre ou appeler le 3114."],
  ['Anxiété', "Une inquiétude excessive et durable, difficile à contrôler, qui s'accompagne souvent de tensions dans le corps.", "Ruminations, cœur qui s'emballe, tensions musculaires, sommeil léger, peur de ce qui pourrait arriver.", "Respiration lente, activité physique douce, limiter caféine et écrans le soir, thérapies cognitivo-comportementales (TCC) très efficaces.", "Rassurer sans minimiser, aider à découper les problèmes en petites étapes, ne pas alimenter les scénarios catastrophes.", "Si l'anxiété empêche de travailler, de dormir ou de sortir : consulter un médecin ou un psychologue."],
  ['Trouble bipolaire', "Un trouble de l'humeur avec des phases d'exaltation (manie ou hypomanie) et des phases de dépression, séparées par des périodes plus stables.", "En phase haute : énergie débordante, peu de sommeil, projets grandioses, impulsivité. En phase basse : les symptômes de la dépression.", "Un suivi psychiatrique régulier, un traitement stabilisateur, des rythmes de vie très réguliers, repérer ses signes avant-coureurs.", "Aider à garder les rythmes (sommeil surtout), signaler doucement les changements inhabituels, sans juger.", "Un suivi médical est indispensable. En cas de phase haute intense ou d'idées suicidaires : urgences ou 3114."],
  ['Schizophrénie', "Un trouble psychique qui peut modifier la perception de la réalité : entendre des voix, avoir des idées de persécution, se replier sur soi. Il se soigne et beaucoup de personnes vivent bien avec.", "Voix, méfiance, pensées désorganisées, perte d'élan, difficultés sociales. Chaque parcours est différent.", "Un suivi psychiatrique, des médicaments antipsychotiques, un accompagnement psychosocial, des routines rassurantes.", "Parler calmement, ne pas contredire frontalement les idées de persécution ni les valider, encourager les soins et l'autonomie.", "Dès les premiers signes inhabituels qui durent (retrait, méfiance, voix) : consulter rapidement, le traitement précoce aide beaucoup."],
  ['Trouble de la personnalité borderline', "Une grande sensibilité émotionnelle : les émotions montent fort et vite, les relations sont intenses, la peur de l'abandon est très présente.", "Colères, tristesse soudaine, sentiment de vide, relations en montagnes russes, parfois des gestes d'automutilation.", "Des thérapies spécialisées (TDC, thérapies centrées sur les émotions), apprendre à nommer et traverser les émotions, des relations stables.", "Rester stable et prévisible, valider l'émotion sans valider les gestes dangereux, poser des limites claires et bienveillantes.", "Un suivi psychologique et psychiatrique est recommandé. En cas de crise ou de gestes d'automutilation : 3114 ou urgences."],
  ['TDI (trouble dissociatif de l\'identité)', "Un trouble dissociatif où la personne vit avec plusieurs états d'identité distincts (souvent appelés « parties » ou alters), avec des trous de mémoire entre eux. Il est lié à des traumatismes précoces.", "Pertes de temps, se retrouver quelque part sans savoir comment, changements de voix ou d'attitude, sentiment d'être plusieurs en soi.", "Une thérapie spécialisée en dissociation et en trauma, des repères écrits, un environnement sûr et prévisible.", "Accueillir la partie présente avec respect, ne pas chercher les souvenirs traumatiques, aider à reprendre le fil après un trou de mémoire, sans insister.", "Un accompagnement par un professionnel formé à la dissociation est important. En détresse aiguë : 3114."],
  ['ATDS (autre trouble dissociatif spécifié)', "Un trouble dissociatif proche du TDI, mais qui ne remplit pas tous ses critères : par exemple des parties moins distinctes, ou pas de trous de mémoire nets.", "Sentiment d'être plusieurs, voix intérieures, dépersonnalisation, parfois des pertes de temps partielles.", "Comme pour le TDI : thérapie du trauma et de la dissociation, ancrage, routines rassurantes.", "Croire la personne, s'adapter à la partie présente, proposer des repères écrits doux (heure, lieu, ce qui s'est passé).", "Consulter un professionnel connaissant les troubles dissociatifs. En crise : 3114."],
  ['Dépersonnalisation / déréalisation', "Un sentiment d'être détaché de soi-même ou que le monde semble irréel, comme dans un rêve ou derrière une vitre.", "Impression d'être spectateur de sa vie, corps engourdi, monde flou ou lointain. C'est angoissant mais ce n'est pas « devenir fou ».", "Ancrage sensoriel (5-4-3-2-1), sommeil régulier, réduire le stress, thérapie si cela dure.", "Rassurer : nommer ce qui se passe, proposer de l'eau, un contact avec le présent (objets, sons, température).", "Si ces épisodes sont fréquents ou durent : consulter un médecin ou un psychologue."],
  ['TDAH', "Un trouble de l'attention avec ou sans hyperactivité : difficulté à se concentrer, impulsivité, agitation intérieure. Il commence dans l'enfance et peut durer à l'âge adulte.", "Oublis, désorganisation, difficulté à finir les tâches, impatience, parfois une grande créativité.", "Des listes et rappels, découper les tâches, bouger régulièrement, aménagements au travail ou à l'école, parfois un traitement médical.", "Être clair et concret, une consigne à la fois, valoriser les efforts plutôt que les résultats.", "Un bilan par un professionnel (psychiatre, neuropsychologue) permet de poser le diagnostic et d'aménager le quotidien."],
  ['Autisme (TSA)', "Un fonctionnement neurodéveloppemental : une autre façon de percevoir, communiquer et interagir. Ce n'est pas une maladie à guérir, mais une différence qui peut demander des aménagements.", "Sensibilité aux bruits et lumières, besoin de routines, communication parfois littérale, intérêts passionnés, fatigue sociale.", "Des environnements prévisibles, des consignes claires et écrites, des temps de récupération sensorielle, le respect des routines.", "Dire les choses simplement et directement, prévenir des changements, ne pas forcer les contacts physiques ou visuels.", "Un diagnostic par une équipe spécialisée peut ouvrir des droits et des aménagements."],
  ['TOC (troubles obsessionnels compulsifs)', "Des pensées intrusives angoissantes (obsessions) et des gestes répétés pour les calmer (compulsions) : vérifier, laver, compter…", "Peur de la contamination, du mal fait à autrui, doutes incessants, rituels qui prennent du temps et épuisent.", "La TCC avec exposition progressive est très efficace ; parfois un traitement médicamenteux aide.", "Ne pas participer aux rituels de réassurance sans fin, mais rester bienveillant : la personne ne « fait pas exprès ».", "Si les rituels prennent plus d'une heure par jour ou empêchent de vivre : consulter."],
  ['Troubles du comportement alimentaire', "Des relations douloureuses à la nourriture et au corps : anorexie, boulimie, hyperphagie. Ce sont des maladies, pas des caprices.", "Restriction, crises, vomissements, obsession du poids et de l'image, honte et isolement.", "Un suivi pluridisciplinaire (médecin, psychologue, diététicien), des repas réguliers, un entourage sans commentaires sur le corps.", "Ne jamais commenter le poids ou l'assiette, proposer une présence calme aux repas, encourager les soins.", "Une perte de poids rapide, des malaises ou des vomissements fréquents demandent une consultation médicale rapide."],
  ['Stress post-traumatique (TSPT)', "Après un événement traumatique, le cerveau reste en alerte : reviviscences, cauchemars, évitement de tout ce qui rappelle l'événement.", "Flashbacks, sursauts, insomnie, irritabilité, sentiment d'être coupé des autres.", "Des thérapies du trauma (EMDR, TCC centrées trauma), l'ancrage, un sentiment de sécurité retrouvé pas à pas.", "Croire la personne, ne jamais forcer le récit du trauma, respecter ses limites et ses déclencheurs connus.", "Si les symptômes durent plus d'un mois ou s'aggravent : consulter un professionnel du trauma."],
  ['Phobies', "Une peur intense et disproportionnée d'une situation ou d'un objet précis : araignées, foule, sang, avion…", "Évitement, panique à l'idée d'être confronté, cœur qui bat fort, tremblements.", "L'exposition progressive accompagnée (TCC) fonctionne très bien, souvent en quelques séances.", "Ne pas moquer ni forcer brutalement ; accompagner les petits pas.", "Si la phobie limite la vie quotidienne : un psychologue en TCC peut aider rapidement."],
  ['Trouble panique', "Des crises d'angoisse soudaines et intenses, avec la peur d'en refaire : le corps sonne l'alarme sans danger réel.", "Palpitations, souffle court, vertiges, peur de mourir ou de perdre le contrôle, pendant quelques minutes.", "Respiration lente pendant la crise, TCC pour désamorcer la peur des sensations, parfois un traitement de fond.", "Rester calme et présent, respirer lentement avec la personne, rappeler que la crise va passer.", "Un premier épisode doit être vu par un médecin pour écarter une cause physique."],
  ['Insomnie', "Une difficulté durable à s'endormir ou à rester endormi, qui retentit sur la journée.", "Fatigue, irritabilité, concentration en baisse, anxiété du coucher.", "Heures régulières, lumière du jour le matin, écrans réduits le soir, TCC de l'insomnie (très efficace).", "Respecter les routines du soir, éviter de minimiser (« tu n'as qu'à dormir »).", "Si l'insomnie dure plus de trois semaines : en parler au médecin."],
  ['Burn-out', "Un épuisement lié au travail ou à une charge durable : le corps et la tête n'en peuvent plus.", "Fatigue qui ne passe pas avec le repos, cynisme, perte de sens, troubles du sommeil, douleurs.", "Repos réel, arrêt si nécessaire, rééquilibrer la charge, accompagnement psychologique, reprise progressive.", "Valider l'épuisement, aider concrètement (courses, démarches), ne pas pousser à « tenir encore un peu ».", "Consulter le médecin traitant dès les signes d'épuisement profond ; en cas d'idées suicidaires : 3114."],
  ['Deuil', "La réaction à la perte d'un être cher. Le deuil n'est pas une maladie : c'est un chemin, avec des vagues.", "Tristesse, colère, culpabilité, fatigue, parfois un sentiment d'irréalité. Il n'y a pas de calendrier « normal ».", "Parler de la personne disparue, garder des rituels, accepter les vagues, s'entourer.", "Écouter sans vouloir consoler à tout prix, nommer la personne disparue, proposer une présence régulière.", "Si le deuil reste bloqué des mois, avec dépression ou idées suicidaires : consulter ou appeler le 3114."],
  ['Troubles de la personnalité', "Des façons durables de penser, ressentir et entrer en relation qui font souffrir la personne ou son entourage. Il en existe plusieurs formes (borderline, évitante, narcissique…), très différentes les unes des autres.", "Difficultés relationnelles répétées, émotions intenses ou au contraire très contenues, image de soi fragile.", "Des psychothérapies au long cours, un cadre stable, travailler les relations pas à pas.", "Poser des limites claires et constantes, rester bienveillant sans tout accepter.", "Un suivi psychologique et psychiatrique aide à poser un diagnostic précis et un accompagnement adapté."],
  ['Trouble de la personnalité évitante', "Une peur intense du rejet et de la critique, qui pousse à éviter les relations malgré un grand désir de lien.", "Timidité extrême, sentiment d'infériorité, évitement du travail en groupe ou des rencontres.", "Thérapies pour l'estime de soi et l'exposition sociale progressive, petits pas relationnels.", "Inviter sans forcer, rassurer sur l'absence de jugement, valoriser chaque petit pas.", "Si l'évitement isole durablement : consulter un psychologue."],
  ['Trouble de la personnalité narcissique', "Un besoin important d'être admiré, une image de soi fragile derrière une apparence sûre, et une difficulté à se mettre à la place des autres.", "Recherche de reconnaissance, réactions vives à la critique, relations parfois utilitaires.", "Une psychothérapie au long cours peut aider à construire une estime de soi plus stable.", "Poser des limites fermes et calmes, ne pas entrer dans les jeux de valorisation/dévalorisation.", "Un accompagnement professionnel est recommandé, pour la personne comme pour l'entourage."],
  ['Addictions', "Une dépendance à une substance (alcool, tabac, drogues) ou à un comportement (jeux, écrans), avec perte de contrôle malgré les conséquences.", "Envies irrépressibles, tolérance, symptômes de manque, vie qui se réorganise autour de la consommation.", "Un accompagnement en addictologie, des groupes d'entraide, traiter aussi l'anxiété ou la dépression associées. La rechute fait partie du parcours, sans honte.", "Soutenir sans juger ni couvrir, encourager les soins, poser ses propres limites.", "Consulter un centre d'addictologie ou le médecin ; en cas de sevrage d'alcool, un avis médical est indispensable."],
  ['Troubles du sommeil (apnée, etc.)', "Au-delà de l'insomnie : apnée du sommeil, jambes sans repos, cauchemars fréquents… Le sommeil perturbé use le moral.", "Ronflements avec pauses respiratoires, somnolence le jour, réveils en sursaut.", "Un bilan du sommeil peut être prescrit ; hygiène de sommeil régulière ; traitement de l'apnée si besoin.", "Prendre au sérieux la fatigue de l'autre, encourager le bilan médical.", "Somnolence dangereuse (au volant) ou pauses respiratoires observées : consulter rapidement."],
  ['Anxiété sociale', "La peur d'être jugé, observé ou humilié en situation sociale, bien au-delà d'une simple timidité.", "Évitement des prises de parole, des repas en groupe, rougissement, tremblements, rumination après coup.", "TCC avec exposition progressive, entraînement aux compétences sociales, parfois un traitement de fond.", "Inviter en douceur, en petits groupes, sans mettre la personne sous les projecteurs.", "Si la vie sociale ou professionnelle est bloquée : consulter."],
  ['Trouble de l\'humeur saisonnier', "Une baisse de moral qui revient chaque automne-hiver, quand la lumière diminue.", "Fatigue, envie de sucre, sommeil augmenté, repli, puis amélioration au printemps.", "Luminothérapie le matin, sorties en plein jour, activité physique, suivi si la dépression s'installe.", "Proposer des sorties en journée, garder le lien pendant la saison sombre.", "Si la dépression saisonnière est marquée : en parler au médecin, des traitements existent."],
  ['Psychose (premier épisode)', "Une perte de contact avec la réalité : idées étranges, voix, méfiance intense. Un premier épisode demande une prise en charge rapide.", "Changement brutal de comportement, propos incohérents, agitation ou retrait extrême, insomnie totale.", "Une évaluation psychiatrique rapide, un traitement adapté, un environnement calme et sûr.", "Rester calme, parler simplement, ne pas contredire frontalement, accompagner vers les soins.", "C'est une urgence : urgences, 15 ou 112 si la personne est en danger ou très agitée."],
  ['Idées suicidaires', "Des pensées de mort ou de se faire du mal. En parler ne donne pas l'idée : au contraire, cela peut protéger.", "Sentiment d'être un poids, désespoir, retrait, parfois un calme soudain après une période sombre.", "En parler à quelqu'un de confiance, un plan de sécurité préparé à l'avance, un suivi professionnel. Le 3114 répond 24 h/24, gratuitement et en confidentialité.", "Poser la question directement et calmement, écouter sans paniquer, ne pas laisser la personne seule si le danger semble immédiat, appeler le 3114 ou le 112.", "En cas de danger immédiat : 112 ou 15. Sinon, le 3114 est là jour et nuit."],
  ['Automutilation', "Se faire du mal volontairement (se couper, se brûler…) pour faire face à une douleur émotionnelle intense. Ce n'est pas « pour attirer l'attention ».", "Cicatrices, honte, besoin de relâcher une tension, difficulté à dire la souffrance autrement.", "Apprendre d'autres façons de traverser les pics d'émotion (froid, mouvement, ancrage), une thérapie adaptée, soigner les blessures.", "Réagir sans choc ni jugement, soigner si besoin, encourager l'aide professionnelle.", "En cas de blessure grave ou de risque suicidaire : urgences ou 3114."],
  ['Épuisement de l\'aidant', "Aider un proche malade ou en difficulté use aussi : fatigue, irritabilité, culpabilité de ne pas en faire assez.", "Épuisement physique et moral, sommeil troublé, perte de plaisir, sentiment d'être seul·e à porter.", "Des relais réguliers, du temps pour soi sans culpabilité, des associations d'aidants, un suivi médical pour soi aussi.", "Proposer des relais concrets, reconnaître la charge, ne pas attendre que l'aidant « craque ».", "Si l'épuisement devient dépression : consulter pour soi, c'est aussi prendre soin de l'autre."],
  ['Haut potentiel et hypersensibilité', "Certaines personnes ressentent tout plus fort : émotions, bruits, lumières, ambiances. Ce n'est pas un trouble, mais cela peut fatiguer.", "Réactivité émotionnelle, saturation sensorielle, besoin de sens et de calme.", "Des environnements adaptés, des temps de récupération, apprendre ses seuils.", "Respecter les besoins de calme, ne pas moquer la sensibilité.", "Si la souffrance est importante (anxiété, épuisement) : un psychologue peut aider à aménager le quotidien."]
];
function viewFiches(view) {
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Fiches des troubles</h1><p class="screen-sub">Comprendre, en mots simples, sans poser de diagnostic. Touche une fiche pour la lire ou l\'écouter.</p>' +
    '<label class="field"><span>Rechercher une fiche</span><input type="search" id="fiche-search" placeholder="Ex. : anxiété, TDI…"></label>' +
    '<ul class="list" id="fiche-list"></ul>';
  const list = $('#fiche-list', view);
  function renderList(filter) {
    list.innerHTML = '';
    FICHES.forEach(([name], i) => {
      if (filter && !name.toLowerCase().includes(filter.toLowerCase())) return;
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost btn-big'; b.textContent = '📖 ' + name;
      b.addEventListener('click', () => openView((v) => viewFicheDetail(v, i)));
      li.appendChild(b);
      list.appendChild(li);
    });
    if (!list.children.length) list.innerHTML = '<li class="muted">Aucune fiche ne correspond à cette recherche.</li>';
  }
  renderList('');
  $('#fiche-search', view).addEventListener('input', (e) => renderList(e.target.value));
  bindCommon(view);
}
function viewFicheDetail(view, i) {
  const [name, quoi, vivre, aider, aidant, consulter] = FICHES[i];
  const sections = [
    ["Ce que c'est", quoi], ['Ce que ça peut faire vivre', vivre],
    ['Ce qui peut aider au quotidien', aider], ["Comment l'aidant peut soutenir", aidant],
    ['Quand demander l\'aide d\'un professionnel', consulter]
  ];
  view.innerHTML =
    backBtn('Fiches des troubles') +
    '<h1>' + esc(name) + '</h1>' +
    '<div class="card">' +
    sections.map(([t, txt]) => '<h2>' + esc(t) + '</h2><p>' + esc(txt) + '</p>').join('') +
    '<p class="notice">' + esc(FICHE_DISCLAIMER) + '</p>' +
    '<button type="button" class="btn btn-primary btn-big" id="fiche-listen">🔊 Écouter la fiche</button>' +
    '<button type="button" class="btn btn-ghost btn-big" id="fiche-stop">Arrêter la lecture</button>' +
    '</div>';
  $('#fiche-listen', view).addEventListener('click', () => {
    speak(name + '. ' + sections.map(([t, txt]) => t + ' : ' + txt).join(' ') + ' ' + FICHE_DISCLAIMER);
  });
  $('#fiche-stop', view).addEventListener('click', stopSpeak);
  bindCommon(view);
}

/* ============ Paramètres & Sécurité ============ */
function segControl(id, options, current) {
  return '<div class="seg" role="group" id="' + id + '">' + options.map(([val, label]) =>
    '<button type="button" class="chip" data-val="' + val + '" aria-pressed="' + (current === val) + '">' + esc(label) + '</button>').join('') + '</div>';
}
function viewSettings(view) {
  const roles = S.account ? S.account.roles : { aide: false, aidant: false };
  const sec = S.security;
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Paramètres</h1><p class="screen-sub">Tous les réglages de Kintsugi sont ici, et nulle part ailleurs.</p>' +
    '<div class="card settings-group"><h2>Mes profils</h2>' +
    '<p>Profil actif : <strong>' + (S.activeProfile === 'aidant' ? 'Aidant' : 'Personne aidée') + '</strong></p>' +
    '<div class="row">' +
    (roles.aide ? '<button type="button" class="btn ' + (S.activeProfile === 'aide' ? 'btn-primary' : 'btn-ghost') + '" id="prof-aide">Utiliser mon profil aidé</button>' : '<button type="button" class="btn btn-ghost" id="prof-add-aide">Chercher aussi un aidant</button>') +
    (roles.aidant ? '<button type="button" class="btn ' + (S.activeProfile === 'aidant' ? 'btn-primary' : 'btn-ghost') + '" id="prof-aidant">Utiliser mon profil aidant</button>' : '<button type="button" class="btn btn-ghost" id="prof-add-aidant">Devenir aussi aidant·e</button>') +
    '</div><p class="muted">Le changement s\'applique immédiatement et est mémorisé.</p></div>' +
    '<div class="card settings-group"><h2>Apparence</h2>' +
    '<p>Thème</p>' + segControl('set-theme', [['clair', 'Clair (blanc)'], ['fonce', 'Foncé'], ['auto', 'Automatique']], S.settings.theme) +
    '</div>' +
    '<div class="card settings-group"><h2>Accessibilité</h2>' +
    '<p>Taille du texte</p>' + segControl('set-text', [['standard', 'Standard'], ['confort', 'Confort'], ['malvoyance', 'Malvoyance']], S.settings.textsize) +
    '<p class="muted">Les boutons Écouter, les étiquettes pour lecteurs d\'écran et les informations jamais par la couleur seule sont toujours actifs.</p></div>' +
    '<div class="card settings-group"><h2>Sécurité</h2><div id="security-zone"></div></div>' +
    '<div class="card settings-group"><h2>Compte</h2>' +
    '<p>Connecté·e avec : <strong>' + esc(S.account ? S.account.id : '') + '</strong></p>' +
    '<label class="field"><span>Changer mon mot de passe</span><input type="password" id="acc-newpw" autocomplete="new-password" placeholder="Nouveau mot de passe (8 caractères minimum)"></label>' +
    '<button type="button" class="btn btn-ghost" id="acc-pw-save">Changer le mot de passe</button>' +
    '<p id="acc-msg" class="info" role="status"></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="acc-logout">Me déconnecter</button>' +
    '<p class="muted">Tu restes connecté·e entre les ouvertures, sauf si tu te déconnectes ou désinstalles l\'application.</p></div>';
  // Profils
  const pa = $('#prof-aide', view); if (pa) pa.addEventListener('click', () => { S.activeProfile = 'aide'; save(); renderApp(); });
  const pd = $('#prof-aidant', view); if (pd) pd.addEventListener('click', () => { S.activeProfile = 'aidant'; save(); renderApp(); });
  const paa = $('#prof-add-aide', view); if (paa) paa.addEventListener('click', () => { S.account.roles.aide = true; S.activeProfile = 'aide'; save(); renderApp(); });
  const pad = $('#prof-add-aidant', view); if (pad) pad.addEventListener('click', () => { S.account.roles.aidant = true; S.activeProfile = 'aidant'; save(); renderApp(); });
  // Thème
  $$('#set-theme .chip', view).forEach((b) => b.addEventListener('click', () => {
    let t = b.dataset.val;
    if (t === 'auto') t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'fonce' : 'clair';
    S.settings.theme = t; save(); applySettings(); renderApp();
  }));
  $$('#set-text .chip', view).forEach((b) => b.addEventListener('click', () => {
    S.settings.textsize = b.dataset.val; save(); applySettings(); renderApp();
  }));
  // Compte
  $('#acc-pw-save', view).addEventListener('click', async () => {
    const pw = $('#acc-newpw', view).value;
    const msg = $('#acc-msg', view);
    if (pw.length < 8) { msg.textContent = 'Le mot de passe doit faire au moins 8 caractères.'; return; }
    S.account.salt = randomSalt();
    S.account.hash = await hashSecret(pw, S.account.salt);
    save();
    msg.textContent = 'Mot de passe changé.';
    $('#acc-newpw', view).value = '';
  });
  $('#acc-logout', view).addEventListener('click', logout);
  renderSecurity($('#security-zone', view));
  bindCommon(view);
}
async function renderSecurity(zone) {
  const sec = S.security;
  const bioAvailable = await platformAuthenticatorAvailable();
  const diag =
    '<ul class="list">' +
    '<li>Connexion sécurisée (https) : <strong>' + (window.isSecureContext ? 'oui' : 'non') + '</strong></li>' +
    '<li>Face ID / empreinte accessible à cette application : <strong>' + (bioAvailable ? 'oui' : 'non') + '</strong></li>' +
    '<li>Code PIN : <strong>' + (sec.pinHash ? 'activé' : 'non activé') + '</strong></li>' +
    '<li>Authentification à deux facteurs : <strong>' + (sec.totp ? 'activée' : 'non activée') + '</strong></li>' +
    '</ul>';
  zone.innerHTML =
    '<h3>Diagnostic</h3>' + diag +
    '<h3>Verrouillage à chaque ouverture</h3>' +
    '<p>Verrouillage : <strong>' + (sec.lockEnabled ? 'activé' : 'désactivé') + '</strong>. Quand il est activé, Kintsugi demande ton visage, ton empreinte ou ton code PIN à chaque ouverture. Jour difficile et les numéros d\'urgence restent accessibles sans déverrouiller.</p>' +
    '<p id="sec-bio-msg" class="info" role="status"></p>' +
    (sec.webauthn
      ? '<p>✅ Face ID / empreinte est enregistré sur cet appareil.</p>' +
        '<div class="row"><button type="button" class="btn btn-primary btn-small" id="sec-bio-test">Essaie maintenant</button>' +
        '<button type="button" class="btn btn-ghost btn-small" id="sec-bio-reset">Réinitialiser l\'enregistrement</button></div>'
      : '<button type="button" class="btn btn-primary btn-big" id="sec-bio-register">Enregistrer Face ID / empreinte</button>' +
        (bioAvailable ? '' : '<p class="notice">Ton téléphone a peut-être Face ID ou une empreinte, mais ce navigateur ne permet pas à Kintsugi de l\'utiliser ici (il faut une adresse https et Safari ou Chrome récent). Le code PIN ci-dessous fonctionne partout.</p>')) +
    '<h3>Code PIN</h3>' +
    '<label class="field"><span>' + (sec.pinHash ? 'Nouveau code PIN (4 ou 6 chiffres)' : 'Créer un code PIN (4 ou 6 chiffres)') + '</span>' +
    '<input type="password" id="sec-pin" inputmode="numeric" maxlength="6" autocomplete="off"></label>' +
    '<div class="row"><button type="button" class="btn btn-primary btn-small" id="sec-pin-save">' + (sec.pinHash ? 'Changer le code PIN' : 'Activer le verrouillage par code PIN') + '</button>' +
    (sec.pinHash ? '<button type="button" class="btn btn-ghost btn-small" id="sec-pin-off">Retirer le code PIN</button>' : '') + '</div>' +
    '<h3>Authentification à deux facteurs</h3><div id="sec-totp-zone"></div>' +
    (sec.lockEnabled ? '<button type="button" class="btn btn-ghost btn-big" id="sec-lock-off">Désactiver le verrouillage</button>' : '');
  const bioMsg = $('#sec-bio-msg', zone);
  const reg = $('#sec-bio-register', zone);
  if (reg) reg.addEventListener('click', async () => {
    bioMsg.textContent = 'Préparation de Face ID / empreinte…';
    try {
      await registerBiometric();
      bioMsg.textContent = '✅ Face ID / empreinte enregistré. Il te sera demandé à chaque ouverture.';
      renderSecurity(zone);
    } catch (e) {
      bioMsg.textContent = webauthnErrorMessage(e);
    }
  });
  const test = $('#sec-bio-test', zone);
  if (test) test.addEventListener('click', async () => {
    bioMsg.textContent = 'Préparation de Face ID / empreinte…';
    try { await verifyBiometric(); bioMsg.textContent = '✅ Ça marche : ton visage ou ton empreinte déverrouille Kintsugi.'; }
    catch (e) { bioMsg.textContent = webauthnErrorMessage(e); }
  });
  const reset = $('#sec-bio-reset', zone);
  if (reset) reset.addEventListener('click', () => {
    S.security.webauthn = null;
    if (!S.security.pinHash) S.security.lockEnabled = false;
    save(); renderSecurity(zone);
    announce('Enregistrement biométrique effacé. Tu peux le refaire proprement.');
  });
  $('#sec-pin-save', zone).addEventListener('click', async () => {
    const pin = $('#sec-pin', zone).value.trim();
    if (!/^\d{4}$|^\d{6}$/.test(pin)) { bioMsg.textContent = 'Le code PIN doit faire 4 ou 6 chiffres.'; return; }
    S.security.pinSalt = randomSalt();
    S.security.pinHash = await hashSecret(pin, S.security.pinSalt);
    S.security.lockEnabled = true;
    save();
    bioMsg.textContent = '✅ Code PIN enregistré. Kintsugi te le demandera à chaque ouverture.';
    renderSecurity(zone);
  });
  const pinOff = $('#sec-pin-off', zone);
  if (pinOff) pinOff.addEventListener('click', () => {
    S.security.pinHash = null; S.security.pinSalt = null;
    if (!S.security.webauthn) S.security.lockEnabled = false;
    save(); renderSecurity(zone);
  });
  const lockOff = $('#sec-lock-off', zone);
  if (lockOff) lockOff.addEventListener('click', () => {
    S.security.lockEnabled = false; save(); renderSecurity(zone);
    announce('Verrouillage désactivé. Tu resteras connecté·e à l\'ouverture.');
  });
  renderTotp($('#sec-totp-zone', zone));
}
function renderTotp(zone) {
  if (S.security.totp) {
    zone.innerHTML =
      '<p>✅ Activée. Chaque connexion complète demandera un code à 6 chiffres après le mot de passe. Codes de secours restants : ' + S.security.totp.recovery.length + '.</p>' +
      '<label class="field"><span>Pour désactiver : ton mot de passe</span><input type="password" id="totp-off-pw" autocomplete="current-password"></label>' +
      '<label class="field"><span>Et un code à 6 chiffres valide</span><input type="text" id="totp-off-code" inputmode="numeric"></label>' +
      '<button type="button" class="btn btn-ghost" id="totp-off">Désactiver la 2FA</button>' +
      '<p id="totp-msg" class="info" role="status"></p>';
    $('#totp-off', zone).addEventListener('click', async () => {
      const msg = $('#totp-msg', zone);
      const h = await hashSecret($('#totp-off-pw', zone).value, S.account.salt);
      if (h !== S.account.hash) { msg.textContent = 'Mot de passe incorrect.'; return; }
      if (!(await verifyTotp(S.security.totp.secret, $('#totp-off-code', zone).value))) { msg.textContent = 'Code invalide.'; return; }
      S.security.totp = null; save();
      announce('Authentification à deux facteurs désactivée.');
      renderSecurity(zone.closest('#security-zone'));
    });
    return;
  }
  zone.innerHTML =
    '<p>Protège ta connexion avec un code à 6 chiffres généré par une application d\'authentification (Google Authenticator, Microsoft Authenticator, 2FAS…).</p>' +
    '<button type="button" class="btn btn-primary btn-big" id="totp-start">Activer l\'authentification à deux facteurs</button>' +
    '<div id="totp-setup"></div>';
  $('#totp-start', zone).addEventListener('click', () => {
    const secret = newTotpSecret();
    const setup = $('#totp-setup', zone);
    setup.innerHTML =
      '<p><strong>Étape 1 :</strong> dans ton application d\'authentification, ajoute un compte manuellement avec cette clé :</p>' +
      '<code class="secret">' + esc(secret) + '</code>' +
      '<p><strong>Étape 2 :</strong> entre le code à 6 chiffres affiché par ton application :</p>' +
      '<label class="field"><span>Code à 6 chiffres</span><input type="text" id="totp-code" inputmode="numeric" autocomplete="one-time-code"></label>' +
      '<button type="button" class="btn btn-primary" id="totp-confirm">Confirmer et activer</button>' +
      '<p id="totp-msg" class="info" role="status"></p><div id="totp-recovery"></div>';
    $('#totp-confirm', setup).addEventListener('click', async () => {
      const msg = $('#totp-msg', setup);
      if (!(await verifyTotp(secret, $('#totp-code', setup).value))) {
        msg.textContent = 'Ce code ne correspond pas. Vérifie l\'heure de ton téléphone et réessaie.';
        return;
      }
      const codes = [];
      for (let i = 0; i < 8; i++) codes.push(newRecoveryCode());
      const hashes = [];
      for (const c of codes) hashes.push(await sha256Hex(c.toUpperCase()));
      S.security.totp = { secret, recovery: hashes };
      save();
      $('#totp-recovery', setup).innerHTML =
        '<p><strong>Étape 3 :</strong> garde ces 8 codes de secours précieusement (photo ou papier). Chacun ne sert qu\'une fois.</p>' +
        '<code class="secret">' + codes.map(esc).join('<br>') + '</code>' +
        '<p>✅ Authentification à deux facteurs activée.</p>';
      msg.textContent = '';
    });
  });
}

/* ============ Jour difficile ============ */
function openJourDifficile(from) {
  jdReturnTo = from || (S.session ? 'app' : 'welcome');
  showScreen('jd');
  renderJourDifficile($('#jd-view'));
}
function renderJourDifficile(view) {
  view.innerHTML =
    '<div class="card"><h2>Urgences</h2><div class="urgent-grid">' +
    '<a class="btn btn-urgent" href="tel:3114">📞 3114 — prévention du suicide (24 h/24)</a>' +
    '<a class="btn btn-urgent" href="tel:15">📞 15 — SAMU</a>' +
    '<a class="btn btn-urgent" href="tel:112">📞 112 — urgences européennes</a>' +
    '</div></div>' +
    '<div class="card"><h2>Ancrage 5-4-3-2-1</h2><p>Ramène ton attention au présent, un sens à la fois.</p><div id="jd-anchor"></div></div>' +
    '<div class="card"><h2>Respiration</h2><div class="breath-circle" id="jd-breath">Prêt·e ?</div>' +
    '<button type="button" class="btn btn-primary btn-big" id="jd-breath-btn">Commencer la respiration guidée</button></div>' +
    '<div class="card"><h2>Reprendre le fil</h2><p>Après un moment flou ou un trou de mémoire, voici tes repères :</p>' +
    '<p>🕐 Il est <strong>' + esc(fmtTime(Date.now())) + '</strong>, le ' + esc(new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })) + '.</p>' +
    '<div id="jd-reprise"></div>' +
    '<label class="field"><span>Note pour toi-même (ce qui vient de se passer, ce que tu faisais…)</span><textarea id="jd-note" rows="3"></textarea></label>' +
    '<button type="button" class="btn btn-ghost" id="jd-note-save">Garder cette note</button></div>';
  // Ancrage pas à pas
  const steps = [
    ['5 choses que tu vois', 'Regarde autour de toi et nomme 5 choses, lentement.'],
    ['4 choses que tu peux toucher', 'Touche 4 surfaces différentes : leur texture, leur température.'],
    ['3 sons que tu entends', 'Écoute : 3 sons, même lointains.'],
    ['2 odeurs que tu sens', 'Respire doucement : 2 odeurs autour de toi.'],
    ['1 goût dans ta bouche', 'Un goût, ou une gorgée d\'eau fraîche.']
  ];
  let idx = 0;
  const anchor = $('#jd-anchor', view);
  function renderAnchor() {
    if (idx >= steps.length) {
      anchor.innerHTML = '<p>🌸 Tu es revenu·e au présent. Reste un moment ici, tu fais de ton mieux.</p>' +
        '<button type="button" class="btn btn-ghost" id="jd-anchor-restart">Recommencer l\'ancrage</button>';
      $('#jd-anchor-restart', anchor).addEventListener('click', () => { idx = 0; renderAnchor(); });
      return;
    }
    anchor.innerHTML = '<p><strong>' + esc(steps[idx][0]) + '</strong></p><p>' + esc(steps[idx][1]) + '</p>' +
      '<button type="button" class="btn btn-primary" id="jd-anchor-next">' + (idx === steps.length - 1 ? 'Terminer' : 'Suivant') + '</button>';
    $('#jd-anchor-next', anchor).addEventListener('click', () => { idx++; renderAnchor(); });
  }
  renderAnchor();
  // Respiration
  let breathing = false;
  const circle = $('#jd-breath', view);
  const breathBtn = $('#jd-breath-btn', view);
  breathBtn.addEventListener('click', () => {
    breathing = !breathing;
    breathBtn.textContent = breathing ? 'Arrêter' : 'Commencer la respiration guidée';
    if (!breathing) { circle.textContent = 'Prêt·e ?'; circle.classList.remove('grow'); return; }
    (function cycle() {
      if (!breathing) return;
      circle.textContent = 'Inspire…'; circle.classList.add('grow');
      setTimeout(() => {
        if (!breathing) return;
        circle.textContent = 'Expire…'; circle.classList.remove('grow');
        setTimeout(cycle, 4000);
      }, 4000);
    })();
  });
  // Reprendre le fil : repères
  const reprise = $('#jd-reprise', view);
  const mood = lastMood();
  const ev = nextEvent();
  reprise.innerHTML =
    (mood ? '<p>💛 Ta dernière humeur : ' + MOOD_STEPS[mood.level - 1].e + ' ' + esc(MOOD_STEPS[mood.level - 1].w) + ' à ' + esc(fmtTime(mood.ts)) + '.</p>' : '') +
    (ev ? '<p>🗓️ Prochain rendez-vous : ' + esc(ev.title) + ' (' + esc(countdownText(ev.ts)) + ').</p>' : '<p>🗓️ Aucun rendez-vous imminent.</p>');
  $('#jd-note-save', view).addEventListener('click', () => {
    const note = $('#jd-note', view).value.trim();
    if (!note) return;
    const key = 'kintsugi-reprise-notes';
    let notes = [];
    try { notes = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { notes = []; }
    notes.push({ text: note, ts: Date.now() });
    try { localStorage.setItem(key, JSON.stringify(notes)); } catch (e) { /* rien */ }
    announce('Note gardée. Elle t\'attend ici quand tu reviendras.');
    $('#jd-note', view).value = '';
  });
}

/* ============ Actions communes ============ */
function bindCommon(view) {
  $$('[data-action]', view).forEach((b) => {
    b.addEventListener('click', () => {
      const a = b.dataset.action;
      if (a === 'back') { currentView = null; renderApp(); }
      else if (a === 'go-mood') openView(viewMood);
      else if (a === 'go-agenda') goTab('agenda');
      else if (a === 'go-meds') openView(viewMeds);
      else if (a === 'go-fiches') openView(viewFiches);
      else if (a === 'go-fiche') openView(viewFiche);
      else if (a === 'go-how') openView(viewHow);
      else if (a === 'go-settings') openView(viewSettings);
      else if (a === 'go-jd') openJourDifficile('app');
    });
  });
}

/* ============ Initialisation ============ */
function init() {
  hideReminder();
  applySettings();
  registerSW();
  setupInstall();
  setupLogin();
  setupLock();
  $('#welcome-login').addEventListener('click', () => {
    if (S.session) { maybeLock(); return; }
    showScreen('login');
    $('#login-id').dispatchEvent(new Event('input'));
  });
  $('#welcome-jd').addEventListener('click', () => openJourDifficile('welcome'));
  $('#jd-back').addEventListener('click', () => {
    if (jdReturnTo === 'app' && S.session) { showScreen('app'); renderApp(); }
    else if (jdReturnTo === 'lock') showScreen('lock');
    else if (jdReturnTo === 'login') showScreen('login');
    else showScreen('welcome');
  });
  $('#topbar-jd').addEventListener('click', () => openJourDifficile('app'));
  $('#topbar-settings').addEventListener('click', () => openView(viewSettings));
  $$('#tabbar .tab').forEach((b) => b.addEventListener('click', () => goTab(b.dataset.tab)));
  // Raccourcis du manifeste (#jour-difficile, #humeur)
  if (location.hash === '#jour-difficile') openJourDifficile(S.session ? 'app' : 'welcome');
  else if (S.session) maybeLock();
  else showScreen('welcome');
  if (location.hash === '#humeur' && S.session && !locked) openView(viewMood);
}
document.addEventListener('DOMContentLoaded', init);
