/* Kintsugi PWA — logique complète.
   Données synchronisées via Supabase quand le branchement ci-dessous est
   rempli ; sinon, repli propre sur le mode local (localStorage), comme avant. */
'use strict';

/* ============ Branchement Supabase (À REMPLIR) ============
   Remplir ces deux valeurs avec celles du projet Supabase « kintsugi »
   (Settings > API) : l'URL du projet et la clé PUBLIQUE.
   Clé publique acceptée : « publishable » (sb_publishable_…) ou ancienne
   clé « anon » (eyJ…). Ne jamais mettre ici de clé secret / service_role.
   Tant que SUPABASE_URL est vide, l'application fonctionne en mode local. */
const SUPABASE_URL = 'https://unrjhidhftleqeruoqra.supabase.co'; // Projet « kintsugi » de Ginette (région Frankfurt)
const SUPABASE_KEY = 'sb_publishable_Qkd-0ZtXgNzL_6NwSnDY-Q_tgxnQEXT'; // Clé publishable publique (jamais la clé service_role)
/* Clé publique VAPID des notifications push : elle est publique par nature
   (le navigateur s'en sert pour vérifier que les notifications viennent
   bien du serveur Kintsugi). La clé privée reste côté serveur. */
const VAPID_PUBLIC_KEY = 'BHf_iSyLYrDaSCmwPoNwY1LgPazu_x9h_jNUOeNdnfsw-AdWoJhhGu6Os3DTX5-7eqdbwy1I6eRdVzTiP1CLANM';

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
/* « il y a 5 minutes », « hier », sinon la date — pour les forums. */
function fmtRelative(ts) {
  const diff = Date.now() - ts;
  if (diff < 60000) return "à l'instant";
  const min = Math.floor(diff / 60000);
  if (min < 60) return 'il y a ' + min + ' minute' + (min > 1 ? 's' : '');
  const h = Math.floor(min / 60);
  if (h < 24) return 'il y a ' + h + ' heure' + (h > 1 ? 's' : '');
  const d = Math.floor(h / 24);
  if (d === 1) return 'hier';
  if (d < 7) return 'il y a ' + d + ' jours';
  return fmtDateTime(ts);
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
/* ============ Lecture à voix haute (mode « Tout écouter ») ============
   Moteur commun : file de phrases lues une à une, Pause/Reprendre fiables,
   surlignage du passage en cours. Les boutons Écouter existants passent
   par le même moteur (speak/stopSpeak gardent leur rôle). */
const APP_VERSION = 'v16';
const SPEECH_RATES = { lente: 0.8, normale: 0.95, rapide: 1.2 };
let ttsQueue = []; // [{text, el}]
let ttsIndex = 0;
let ttsState = 'idle'; // idle | playing | paused
let ttsUnlocked = false;
let ttsCurrentEl = null;
let ttsLastScreenSig = '';
let moodSpeakTimer = null;
let lastMoodSpoken = null;

function ttsSupported() {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    && typeof SpeechSynthesisUtterance !== 'undefined';
}
function listenAllOn() { return !!(typeof S !== 'undefined' && S && S.settings && S.settings.listenAll); }
function speechRate() { return SPEECH_RATES[(S.settings && S.settings.speechRate) || 'normale'] || 0.95; }
function frenchVoices() {
  try {
    const voices = speechSynthesis.getVoices() || [];
    return voices.filter((v) => /^fr([-_]|$)/i.test(v.lang || ''));
  } catch (e) { return []; }
}
function voiceScore(v) {
  const n = String(v.name || '').toLowerCase();
  let s = 0;
  if (/fr[-_]fr/i.test(v.lang || '')) s += 4;
  if (/enhanced|premium|am[ée]lior|neural|natural|wavenet|studio/.test(n)) s += 10;
  if (/am[ée]lie|thomas|audrey|virginie|marie|daniel|h[ée]l[èe]ne|julie|paul/.test(n)) s += 5;
  if (/compact|low|robot|eloquence/.test(n)) s -= 8;
  if (v.default) s += 1;
  return s;
}
function frenchVoice() {
  const list = frenchVoices();
  if (!list.length) return null;
  const wanted = S && S.settings && S.settings.voiceName;
  if (wanted) {
    const chosen = list.find((v) => v.name === wanted);
    if (chosen) return chosen;
  }
  return list.slice().sort((a, b) => voiceScore(b) - voiceScore(a))[0];
}
function voicePickerHtml() {
  const list = frenchVoices().slice().sort((a, b) => voiceScore(b) - voiceScore(a));
  if (!list.length) return '';
  const current = frenchVoice();
  const opts = list.map((v) => {
    const quality = voiceScore(v) >= 10 ? ' (améliorée)' : '';
    const sel = current && v.name === current.name ? ' selected' : '';
    return '<option value="' + esc(v.name) + '"' + sel + '>' + esc(v.name) + quality + '</option>';
  }).join('');
  return '<label class="field"><span>Voix de lecture</span><select id="set-voice">' + opts + '</select></label>';
}
function makeUtterance(text) {
  const u = new SpeechSynthesisUtterance(text);
  u.lang = 'fr-FR'; u.rate = speechRate(); u.pitch = 1.0;
  const v = frenchVoice(); if (v) u.voice = v;
  return u;
}
function splitSentences(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return [];
  const parts = t.match(/[^.!?…]+[.!?…]+["»']?\s*|[^.!?…]+$/g) || [t];
  const out = [];
  parts.map((p) => p.trim()).filter(Boolean).forEach((sentence) => {
    if (sentence.length <= 90) { out.push(sentence); return; }
    /* Longues phrases : groupes de souffle aux virgules, pour une voix plus naturelle. */
    const groups = sentence.split(/(?<=[,;:])\s+/);
    let buf = '';
    groups.forEach((g) => {
      if ((buf + ' ' + g).trim().length > 90 && buf) { out.push(buf.trim()); buf = g; }
      else buf = (buf + ' ' + g).trim();
    });
    if (buf) out.push(buf.trim());
  });
  return out;
}
function cleanSpoken(text) {
  return String(text || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{2190}-\u{21FF}]/gu, ' ')
    .replace(/(\d)\s*\/\s*(\d)/g, '$1 sur $2')
    .replace(/%/g, ' pour cent')
    .replace(/&/g, ' et ')
    .replace(/…/g, '.')
    .replace(/\s+/g, ' ').trim();
}
function clearTtsHighlight() {
  if (ttsCurrentEl && ttsCurrentEl.classList) ttsCurrentEl.classList.remove('tts-reading');
  ttsCurrentEl = null;
}
function setTtsHighlight(el) {
  clearTtsHighlight();
  if (!el || !el.classList) return;
  ttsCurrentEl = el;
  el.classList.add('tts-reading');
  try { el.scrollIntoView({ block: 'nearest', behavior: 'auto' }); } catch (e) { /* rien */ }
}
function updateListenBarButtons() {
  const pauseBtn = document.getElementById('listen-pause');
  const stopBtn = document.getElementById('listen-stop');
  if (pauseBtn) {
    if (ttsState === 'paused') { pauseBtn.textContent = 'Reprendre'; pauseBtn.setAttribute('aria-label', 'Reprendre la lecture'); }
    else { pauseBtn.textContent = 'Pause'; pauseBtn.setAttribute('aria-label', 'Mettre la lecture en pause'); }
    pauseBtn.disabled = ttsState === 'idle';
  }
  if (stopBtn) stopBtn.disabled = ttsState === 'idle';
}
function ttsPlayCurrent() {
  if (ttsState !== 'playing') return;
  if (ttsIndex >= ttsQueue.length) { stopReading(); return; }
  const chunk = ttsQueue[ttsIndex];
  setTtsHighlight(chunk.el);
  const u = makeUtterance(chunk.text);
  const next = () => {
    if (ttsState !== 'playing') return;
    ttsIndex += 1;
    /* Petite respiration entre les phrases, pour une voix moins robotisée. */
    setTimeout(() => { if (ttsState === 'playing') ttsPlayCurrent(); }, 180);
  };
  u.onend = next;
  u.onerror = next;
  try { speechSynthesis.speak(u); }
  catch (e) { stopReading(); announce("La lecture à voix haute n'a pas pu démarrer."); }
}
function speakChunks(chunks) {
  if (!ttsSupported()) {
    announce("La lecture à voix haute n'est pas disponible sur cet appareil. Tu peux utiliser le lecteur d'écran de ton téléphone : VoiceOver sur iPhone, TalkBack sur Android.");
    return false;
  }
  const clean = (chunks || []).filter((c) => c && c.text && c.text.trim());
  if (!clean.length) return false;
  try { speechSynthesis.cancel(); } catch (e) { /* rien */ }
  ttsQueue = clean; ttsIndex = 0; ttsState = 'playing';
  updateListenBarButtons();
  ttsPlayCurrent();
  return true;
}
function pauseReading() {
  if (ttsState !== 'playing') return;
  ttsState = 'paused';
  try { speechSynthesis.cancel(); } catch (e) { /* rien */ }
  updateListenBarButtons();
  announce('Lecture en pause. Touche Reprendre pour continuer.');
}
function resumeReading() {
  if (ttsState !== 'paused') return;
  ttsState = 'playing';
  updateListenBarButtons();
  ttsPlayCurrent();
}
function stopReading() {
  ttsState = 'idle'; ttsQueue = []; ttsIndex = 0;
  try { if (ttsSupported()) speechSynthesis.cancel(); } catch (e) { /* rien */ }
  clearTtsHighlight();
  updateListenBarButtons();
}
function speak(text) { speakChunks(splitSentences(cleanSpoken(text)).map((t) => ({ text: t, el: null }))); }
function stopSpeak() { stopReading(); }
/* iOS Safari exige un geste pour démarrer la synthèse : le premier toucher
   déverrouille la voix, ensuite les lectures automatiques courtes passent. */
function unlockTts() {
  if (ttsUnlocked || !ttsSupported()) return;
  ttsUnlocked = true;
  try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } catch (e) { /* rien */ }
}

/* ---- Extraction des textes lisibles d'un écran, dans l'ordre ---- */
function elText(el) { return (el && el.textContent ? el.textContent : '').replace(/\s+/g, ' ').trim(); }
function hasLetterOrDigit(t) { return /[0-9A-Za-zÀ-ÖØ-öø-ÿ]/.test(t); }
function isReadableVisible(el) {
  let n = el;
  while (n && n !== document.body) {
    if (n.hidden) return false;
    if (n.getAttribute && n.getAttribute('aria-hidden') === 'true') return false;
    if (n.classList && n.classList.contains('sr-only')) return false;
    if (n.id === 'listen-bar' || n.id === 'tabbar' || n.id === 'topbar' || n.id === 'install-bar' || n.id === 'sr-status') return false;
    n = n.parentElement;
  }
  return true;
}
function textWithoutInteractive(el) {
  let out = '';
  Array.from(el.childNodes || []).forEach((n) => {
    if (n.nodeType === 3) out += n.textContent + ' ';
    else if (n.nodeType === 1) {
      const t = n.tagName.toLowerCase();
      if (t === 'button' || t === 'a' || t === 'input' || t === 'textarea' || t === 'select' || t === 'script' || t === 'style') return;
      if (n.getAttribute && n.getAttribute('aria-hidden') === 'true') return;
      out += textWithoutInteractive(n) + ' ';
    }
  });
  return out.replace(/\s+/g, ' ').trim();
}
function fieldTextOf(field) {
  const label = field.closest ? field.closest('label') : null;
  let name = field.getAttribute && field.getAttribute('aria-label');
  if (!name && label) {
    const span = label.querySelector('span');
    name = span ? elText(span) : textWithoutInteractive(label);
  }
  name = cleanSpoken(name || 'Champ');
  const type = (field.getAttribute && field.getAttribute('type')) || field.tagName.toLowerCase();
  if (type === 'checkbox' || type === 'radio') return name + (field.checked ? ' : coché' : ' : non coché');
  if (type === 'password') return name + ' : mot de passe masqué';
  if (type === 'range') return name + ' : ' + cleanSpoken(field.getAttribute('aria-valuetext') || field.value || '');
  const val = (field.value || '').trim();
  return name + (val ? ' : ' + val : ' : vide');
}
function readableTextOf(el) {
  const tag = el.tagName.toLowerCase();
  if (tag === 'button') { const t = cleanSpoken(elText(el)); return t ? 'Bouton : ' + t : ''; }
  if (tag === 'a') { const t = cleanSpoken(elText(el)); return t ? 'Lien : ' + t : ''; }
  if (tag === 'input' || tag === 'textarea' || tag === 'select') return fieldTextOf(el);
  if (tag === 'label') {
    const field = el.querySelector('input,textarea,select');
    return field ? fieldTextOf(field) : cleanSpoken(textWithoutInteractive(el));
  }
  return cleanSpoken(textWithoutInteractive(el));
}
function visibleScreenRoot() {
  const overlay = document.getElementById('reminder-overlay');
  if (overlay && !overlay.hidden) return overlay.querySelector('.overlay-card') || overlay;
  const screens = $$('.screen');
  for (const s of screens) { if (!s.hidden) return s; }
  return document.getElementById('app-view');
}
function collectReadableChunks(root) {
  const scope = root || visibleScreenRoot();
  if (!scope) return [];
  const candidates = Array.from(scope.querySelectorAll('h1,h2,h3,h4,p,li,button,a,legend,label,input,textarea,select'));
  const accepted = [];
  candidates.forEach((el) => {
    if (!isReadableVisible(el)) return;
    const tag = el.tagName.toLowerCase();
    const isField = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (isField && el.closest && el.closest('label')) return; // lu via son étiquette
    const interactive = tag === 'button' || tag === 'a' || isField;
    for (const acc of accepted) {
      if (acc.el.contains(el) && !interactive) return; // doublon dans un texte déjà pris
    }
    const text = readableTextOf(el);
    if (!text || !hasLetterOrDigit(text)) return;
    accepted.push({ el, interactive, text });
  });
  const chunks = [];
  accepted.forEach(({ el, text }) => {
    splitSentences(text).forEach((s) => chunks.push({ text: s, el }));
  });
  return chunks;
}
function readCurrentPage() {
  const chunks = collectReadableChunks();
  if (!chunks.length) { announce("Il n'y a rien à lire sur cet écran."); return; }
  speakChunks(chunks);
}
function currentScreenTitle() {
  const root = visibleScreenRoot();
  if (!root) return '';
  const h = root.querySelector('h1') || root.querySelector('h2');
  return h ? cleanSpoken(elText(h)) : '';
}
function screenSignature() {
  return currentScreenTitle() + '|' + currentTab + '|' + (currentView ? 'detail' : 'tab');
}
function announceScreenIfChanged() {
  if (!listenAllOn()) return;
  const title = currentScreenTitle();
  if (!title) return;
  const sig = screenSignature();
  if (sig === ttsLastScreenSig) return;
  ttsLastScreenSig = sig;
  speakChunks([{ text: 'Écran : ' + title + '.', el: null }]);
}
function updateListenBar() {
  const bar = document.getElementById('listen-bar');
  if (!bar) return;
  bar.hidden = !listenAllOn();
  if (document.body) document.body.classList.toggle('listen-on', listenAllOn());
  updateListenBarButtons();
}
function setupListenMode() {
  const bar = document.getElementById('listen-bar');
  if (!bar) return;
  $('#listen-page').addEventListener('click', () => { unlockTts(); readCurrentPage(); });
  $('#listen-pause').addEventListener('click', () => { if (ttsState === 'paused') resumeReading(); else pauseReading(); });
  $('#listen-stop').addEventListener('click', () => { stopReading(); announce('Lecture arrêtée.'); });
  $('#listen-collapse').addEventListener('click', () => {
    const collapsed = bar.classList.toggle('collapsed');
    const b = $('#listen-collapse');
    b.textContent = collapsed ? '🔊 Écoute' : 'Réduire';
    b.setAttribute('aria-expanded', String(!collapsed));
    b.setAttribute('aria-label', collapsed ? "Ouvrir la barre d'écoute" : "Réduire la barre d'écoute");
  });
  // Toucher un texte le lit (sans intercepter boutons, liens ni champs).
  document.addEventListener('click', (e) => {
    if (!listenAllOn()) return;
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#listen-bar,button,a,input,textarea,select,label,.tab,[data-action]')) return;
    const el = t.closest('h1,h2,h3,h4,p,li,legend,.card');
    if (!el || !isReadableVisible(el)) return;
    const chunks = (el.classList && el.classList.contains('card'))
      ? collectReadableChunks(el)
      : splitSentences(cleanSpoken(textWithoutInteractive(el))).map((s) => ({ text: s, el }));
    if (chunks.length) { unlockTts(); speakChunks(chunks); }
  });
  document.addEventListener('pointerdown', unlockTts);
  document.addEventListener('visibilitychange', () => { if (document.hidden) stopReading(); });
  if (ttsSupported() && speechSynthesis.addEventListener) {
    try { speechSynthesis.addEventListener('voiceschanged', () => { if (typeof currentView !== 'undefined' && currentView === viewSettings) renderApp(); }); } catch (e) { /* rien */ }
  }
  updateListenBar();
}

/* ============ Stockage local ============ */
const LS_KEY = 'kintsugi-pwa-v1';
const defaultState = () => ({
  account: null, // {id, salt, hash, roles:{aide:bool, aidant:bool}, createdAt}
  session: false,
  activeProfile: 'aide',
  settings: { theme: 'noel', themeChosen: false, textsize: 'standard', listenAll: false, speechRate: 'normale' },
  security: {
    lockEnabled: false, pinSalt: null, pinHash: null,
    webauthn: null, // {credId, publicKeyJwk, alg}
    totp: null // {secret, recovery:[hashes]}
  },
  // Notifications push sur ce téléphone : interrupteur principal + par type.
  pushPrefs: { enabled: false, humeur: true, soutiens: true, aide: true, agenda: true, traitements: true, fil: true, forum: true },
  moods: [], // {id, level, fields:{quoi,pourquoi,evenement,besoin}, quick, ts}
  agenda: [], // {id, title, ts, prepare, done, remindAt}
  meds: [], // {id, name, dose, times:['08:00'], note}
  medDoses: [], // {id, medId, ts, status:'pris'|'plus_tard'|'non_pris', reason}
  fiche: { qui: '', allergies: '', sante: '', aide: '', eviter: '', personnes: '', updatedAt: null },
  ficheShared: [], // sections de la fiche partagées avec l'aidant (choix de la personne)
  partnerFiche: null, // fiche du partenaire visible par l'aidant (sections partagées seulement)
  partnerMeds: [], // traitements du partenaire avec alerte douce activée (vue aidant)
  circleIds: {}, // nom du cercle -> identifiant serveur
  binomes: [], // {id, prenom, role, contract, energy, helps:[{id,text,ts,done}]}
  circlesJoined: [],
  filDoux: [], // {id, text, ts, supports:{la:0,crois:0,courage:0}}
  profile: { display_name: '', disorders: [], aide_profile: {}, aidant_profile: {} },
  installDismissed: false
});
/* Troubles / situations proposés au choix (information, jamais un diagnostic). */
const DISORDER_OPTIONS = [
  'Dépression', 'Anxiété', 'Trouble bipolaire', 'Borderline',
  'TDI et dissociation', 'ATDS', 'TDAH', 'Autisme',
  'Troubles du comportement alimentaire', 'Deuil', 'Jeunes adultes',
  'Reconstruction après un choc', 'Autre situation'
];
let S = loadState();
function loadState() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    const d = defaultState();
    /* Thème Noël par défaut (demande de Ginette, 2026-12-22) : tant qu'aucun
       thème n'a été explicitement choisi dans les Paramètres, on applique Noël.
       Un choix explicite (themeChosen) n'est jamais écrasé. */
    if (!parsed.settings || !parsed.settings.themeChosen) {
      parsed.settings = Object.assign({}, parsed.settings, { theme: 'noel' });
    }
    return Object.assign(d, parsed, {
      settings: Object.assign(d.settings, parsed.settings || {}),
      security: Object.assign(d.security, parsed.security || {}),
      pushPrefs: Object.assign(d.pushPrefs, parsed.pushPrefs || {}),
      fiche: Object.assign(d.fiche, parsed.fiche || {}),
      profile: Object.assign(d.profile, parsed.profile || {})
    });
  } catch (e) { return defaultState(); }
}
function save() {
  try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (e) { /* stockage plein : on continue en mémoire */ }
}

/* ============ Couche réseau Supabase (fetch direct, aucun SDK) ============ */
const SESSION_KEY = 'kintsugi-session';
const OUTBOX_KEY = 'kintsugi-outbox';
function isRemoteEnabled() {
  return typeof SUPABASE_URL === 'string' && SUPABASE_URL.trim().length > 0
    && typeof SUPABASE_KEY === 'string' && SUPABASE_KEY.trim().length > 0;
}
function supabaseBase() { return SUPABASE_URL.trim().replace(/\/+$/, ''); }
function isLegacyKey() { return SUPABASE_KEY.trim().indexOf('eyJ') === 0; }
function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}
function saveSession(sess) {
  try {
    if (sess) localStorage.setItem(SESSION_KEY, JSON.stringify(sess));
    else localStorage.removeItem(SESSION_KEY);
  } catch (e) { /* stockage indisponible */ }
}
function sessionFromAuthResponse(data) {
  if (!data || !data.access_token) return null;
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || null,
    expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + (data.expires_in || 3600)),
    user: data.user || null
  };
}
function sessionExpired(sess) {
  if (!sess || !sess.access_token) return true;
  const expMs = (sess.expires_at || 0) * 1000;
  return expMs > 0 && expMs < Date.now() + 60000;
}
function supabaseHeaders(useSession) {
  const h = { apikey: SUPABASE_KEY.trim(), 'Content-Type': 'application/json' };
  const sess = loadSession();
  if (useSession && sess && sess.access_token) {
    h.Authorization = 'Bearer ' + sess.access_token;
  } else if (isLegacyKey()) {
    // Ancienne clé anon (JWT) : elle sert aussi de Bearer quand on est déconnecté.
    h.Authorization = 'Bearer ' + SUPABASE_KEY.trim();
  }
  // Clé publishable (sb_publishable_…) déconnecté : en-tête apikey seul,
  // Authorization n'apparaît qu'avec le jeton de session de l'utilisateur.
  return h;
}
function localModeError() {
  const err = new Error('Mode local : le serveur Kintsugi n\'est pas encore branché.');
  err.code = 'LOCAL_MODE';
  return err;
}
function softNetworkError() {
  const err = new Error('Pas de connexion pour l\'instant. Tes informations restent sur ce téléphone et partiront dès que le réseau reviendra.');
  err.code = 'NETWORK';
  return err;
}
function softServerError(status, payload) {
  const raw = (payload && (payload.msg || payload.message || payload.error_description || payload.error)) || '';
  let msg = 'Le serveur n\'a pas pu répondre comme prévu. Réessaie dans un moment.';
  if (status === 400 && /already registered|already exists/i.test(raw)) msg = 'Un compte existe déjà avec cette adresse e-mail. Connecte-toi, ou utilise « Mot de passe oublié ? ».';
  else if (/invalid login credentials/i.test(raw)) msg = 'Cette adresse e-mail ou ce mot de passe ne correspond pas. Réessaie tranquillement.';
  else if (/email not confirmed/i.test(raw)) msg = 'Ton adresse e-mail n\'est pas encore confirmée. Vérifie ta boîte e-mail, puis connecte-toi.';
  else if (/password/i.test(raw) && status === 422) msg = 'Ce mot de passe est trop court ou trop simple. Choisis-en un d\'au moins 8 caractères.';
  else if (/invitation introuvable/i.test(raw)) msg = 'Ce code d\'invitation ne correspond à aucune invitation valide : il est peut-être expiré ou déjà utilisé.';
  else if (/propre invitation/i.test(raw)) msg = 'On ne peut pas accepter sa propre invitation. Partage ce code avec ton proche.';
  else if (status === 401 || status === 403) msg = 'Ta session a expiré. Reconnecte-toi pour continuer.';
  else if (status === 409) msg = 'C\'est déjà fait : rien de plus à envoyer.';
  const err = new Error(msg);
  err.status = status;
  err.raw = raw;
  return err;
}
async function parseResponse(res) {
  const text = await res.text();
  if (!text) return null;
  try { return JSON.parse(text); } catch (e) { return text; }
}
/* Appels Auth (/auth/v1/…). useSession=true pour logout et /user. */
async function authFetch(path, opts) {
  if (!isRemoteEnabled()) throw localModeError();
  const o = opts || {};
  let res;
  try {
    res = await fetch(supabaseBase() + path, {
      method: o.method || 'POST',
      headers: Object.assign(supabaseHeaders(!!o.useSession), o.headers || {}),
      body: o.body == null ? undefined : JSON.stringify(o.body)
    });
  } catch (e) { throw softNetworkError(); }
  const data = await parseResponse(res);
  if (!res.ok) throw softServerError(res.status, data);
  return data;
}
let refreshPromise = null;
async function refreshSession() {
  const sess = loadSession();
  if (!sess || !sess.refresh_token) return null;
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    try {
      const data = await authFetch('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: sess.refresh_token } });
      const fresh = sessionFromAuthResponse(data);
      if (fresh) { saveSession(fresh); return fresh; }
      return null;
    } catch (e) {
      saveSession(null);
      return null;
    } finally { refreshPromise = null; }
  })();
  return refreshPromise;
}
async function ensureFreshSession() {
  const sess = loadSession();
  if (!sess) return null;
  if (!sessionExpired(sess)) return sess;
  return refreshSession();
}
/* Appels données (/rest/v1/…), avec session utilisateur et un réessai après rafraîchissement. */
async function apiFetch(path, opts) {
  if (!isRemoteEnabled()) throw localModeError();
  const o = opts || {};
  const sess = await ensureFreshSession();
  if (!sess) {
    const err = new Error('Ta session a expiré. Reconnecte-toi pour continuer.');
    err.code = 'SESSION_EXPIRED';
    throw err;
  }
  async function attempt() {
    let res;
    try {
      res = await fetch(supabaseBase() + path, {
        method: o.method || 'GET',
        headers: Object.assign(supabaseHeaders(true), o.prefer ? { Prefer: o.prefer } : {}, o.headers || {}),
        body: o.body == null ? undefined : JSON.stringify(o.body)
      });
    } catch (e) { throw softNetworkError(); }
    const data = await parseResponse(res);
    if (!res.ok) throw softServerError(res.status, data);
    return data;
  }
  try {
    return await attempt();
  } catch (e) {
    if (e && e.status === 401) {
      const fresh = await refreshSession();
      if (fresh) return attempt();
    }
    throw e;
  }
}
function currentUserId() {
  const sess = loadSession();
  return sess && sess.user ? sess.user.id : null;
}
function currentUserEmail() {
  const sess = loadSession();
  return sess && sess.user ? (sess.user.email || '') : '';
}
/* Validation douce de l'identifiant : e-mail uniquement côté serveur pour l'instant. */
function loginIdentifierError(id) {
  const v = String(id || '').trim();
  if (!v) return 'Indique ton adresse e-mail.';
  if (v.indexOf('@') === -1) {
    return 'Pour l\'instant, la connexion se fait avec une adresse e-mail (pas encore par numéro de téléphone). Indique ton adresse e-mail.';
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return 'Cette adresse e-mail semble incomplète. Vérifie-la doucement.';
  return null;
}
async function supabaseSignUp(email, password, displayName) {
  const data = await authFetch('/auth/v1/signup', {
    body: { email, password, data: { display_name: displayName || '' } }
  });
  const sess = sessionFromAuthResponse(data);
  if (sess) {
    saveSession(sess);
    return { ok: true, session: sess, needsConfirmation: false };
  }
  // Confirmation e-mail activée : compte créé sans session.
  return {
    ok: true,
    session: null,
    needsConfirmation: true,
    message: 'Vérifie ta boîte e-mail pour confirmer ton compte, puis connecte-toi.'
  };
}
async function supabaseSignIn(email, password) {
  const data = await authFetch('/auth/v1/token?grant_type=password', { body: { email, password } });
  const sess = sessionFromAuthResponse(data);
  if (!sess) throw softServerError(400, data);
  saveSession(sess);
  return { ok: true, session: sess };
}
async function supabaseSignOut() {
  try { await authFetch('/auth/v1/logout', { useSession: true, body: {} }); } catch (e) { /* on ferme localement quand même */ }
  saveSession(null);
}
async function supabaseRecover(email) {
  await authFetch('/auth/v1/recover', { body: { email } });
  return { ok: true };
}
async function supabaseUpdatePassword(newPassword) {
  await authFetch('/auth/v1/user', { method: 'PUT', useSession: true, body: { password: newPassword } });
  return { ok: true };
}
/* ---- File d'attente hors ligne (écritures à renvoyer) ---- */
function loadOutbox() {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); } catch (e) { return []; }
}
function saveOutbox(list) {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(list)); } catch (e) { /* rien */ }
}
function queueOutbox(entry) {
  const list = loadOutbox();
  list.push(Object.assign({ ts: Date.now() }, entry));
  saveOutbox(list);
}
async function flushOutbox() {
  if (!isRemoteEnabled() || !loadSession()) return;
  const list = loadOutbox();
  if (!list.length) return;
  const remaining = [];
  for (const entry of list) {
    try {
      const data = await apiFetch(entry.path, { method: entry.method, body: entry.body, prefer: entry.prefer });
      if (entry.kind === 'mood' && entry.localId && Array.isArray(data) && data[0]) {
        const m = S.moods.find((x) => x.id === entry.localId);
        if (m) { m.id = data[0].id; m._pending = false; }
      }
      if (entry.kind === 'agenda' && entry.localId && Array.isArray(data) && data[0]) {
        const ev = S.agenda.find((x) => x.id === entry.localId);
        if (ev) { ev.id = data[0].id; ev._pending = false; }
      }
      if (entry.kind === 'med' && entry.localId && Array.isArray(data) && data[0]) {
        const med = S.meds.find((x) => x.id === entry.localId);
        if (med) {
          const oldId = med.id;
          med.id = data[0].id; med.remote = true; med._pending = false;
          S.medDoses.forEach((d) => { if (d.medId === oldId) d.medId = med.id; });
        }
      }
      if (entry.kind === 'post' && entry.localId && Array.isArray(data) && data[0]) {
        const p = S.filDoux.find((x) => x.id === entry.localId);
        if (p) { p.id = data[0].id; p.remote = true; p.author_id = currentUserId(); }
      }
    } catch (e) {
      if (e && e.code === 'NETWORK') remaining.push(entry);
      /* autre erreur : on abandonne l'entrée, l'instantané local reste affiché */
    }
  }
  saveOutbox(remaining);
  save();
}
/* ---- Profil ---- */
async function fetchMyProfile() {
  const uidUser = currentUserId();
  if (!uidUser) return null;
  const rows = await apiFetch('/rest/v1/profiles?id=eq.' + encodeURIComponent(uidUser) + '&select=*');
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
async function ensureMyProfile(patch) {
  const uidUser = currentUserId();
  if (!uidUser) return null;
  let profile = await fetchMyProfile();
  if (!profile) {
    // Le déclencheur serveur crée normalement la ligne ; repli si elle manque encore.
    const created = await apiFetch('/rest/v1/profiles', {
      method: 'POST', prefer: 'return=representation',
      body: Object.assign({ id: uidUser }, patch || {})
    });
    profile = Array.isArray(created) ? created[0] : created;
    return profile;
  }
  if (patch && Object.keys(patch).length) {
    const updated = await apiFetch('/rest/v1/profiles?id=eq.' + encodeURIComponent(uidUser), {
      method: 'PATCH', prefer: 'return=representation', body: patch
    });
    profile = Array.isArray(updated) && updated[0] ? updated[0] : profile;
  }
  return profile;
}
function applyProfileToState(profile) {
  if (!profile) return;
  S.profile = {
    display_name: profile.display_name || '',
    disorders: profile.disorders || [],
    aide_profile: profile.aide_profile || {},
    aidant_profile: profile.aidant_profile || {}
  };
  if (!S.account) S.account = { id: currentUserEmail(), remote: true, uid: profile.id, roles: { aide: false, aidant: false } };
  S.account.roles = { aide: !!profile.is_aide, aidant: !!profile.is_aidant };
  if (S.activeProfile === 'aidant' && !S.account.roles.aidant && S.account.roles.aide) S.activeProfile = 'aide';
  if (S.activeProfile === 'aide' && !S.account.roles.aide && S.account.roles.aidant) S.activeProfile = 'aidant';
  save();
}
/* ---- Binômes, invitations ---- */
function generateInvitationCode() {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans caractères confus (I, L, O, 0, 1)
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 8; i++) code += alphabet[bytes[i] % alphabet.length];
  return code;
}
function normalizeInvitationCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}
async function createInvitation(invitedRole, message) {
  const code = generateInvitationCode();
  const rows = await apiFetch('/rest/v1/invitations', {
    method: 'POST', prefer: 'return=representation',
    body: { code, inviter_id: currentUserId(), invited_role: invitedRole, message: message || '' }
  });
  return Array.isArray(rows) && rows[0] ? rows[0] : { code, invited_role: invitedRole };
}
async function getInvitation(code) {
  const rows = await apiFetch('/rest/v1/rpc/get_invitation', {
    method: 'POST', body: { p_code: normalizeInvitationCode(code) }
  });
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}
async function acceptInvitation(code) {
  const data = await apiFetch('/rest/v1/rpc/accept_invitation', {
    method: 'POST', body: { p_code: normalizeInvitationCode(code) }
  });
  return data; // identifiant du binôme créé ou rejoint
}
async function syncBinomes() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const mine = await apiFetch('/rest/v1/binome_members?user_id=eq.' + encodeURIComponent(uidUser) + '&select=role,binome_id,binomes(id,contract,energy,paused)');
  const remote = [];
  for (const row of (Array.isArray(mine) ? mine : [])) {
    const b = row.binomes || {};
    const members = await apiFetch('/rest/v1/binome_members?binome_id=eq.' + encodeURIComponent(row.binome_id) + '&select=role,user_id,profiles(display_name)');
    const partner = (Array.isArray(members) ? members : []).find((m) => m.user_id !== uidUser);
    remote.push({
      id: row.binome_id,
      remote: true,
      myRole: row.role,
      partnerId: partner ? partner.user_id : null,
      prenom: partner && partner.profiles ? (partner.profiles.display_name || 'Ton proche') : 'Ton proche',
      role: partner ? partner.role : (row.role === 'aide' ? 'aidant' : 'aide'),
      contract: b.contract && b.contract.texte ? b.contract.texte : '',
      energy: b.energy || 3,
      paused: !!b.paused,
      helps: []
    });
  }
  const localOnly = S.binomes.filter((x) => !x.remote);
  S.binomes = remote.concat(localOnly);
  save();
}
async function patchBinome(binomeId, patch) {
  return apiFetch('/rest/v1/binomes?id=eq.' + encodeURIComponent(binomeId), {
    method: 'PATCH', prefer: 'return=representation', body: patch
  });
}
/* ---- Humeurs ---- */
function moodToLocal(row) {
  const fields = row.fields || {};
  return {
    id: row.id,
    remote: true,
    binome_id: row.binome_id,
    author_id: row.author_id,
    level: row.level,
    fields: {
      quoi: fields.quoi || '', pourquoi: fields.pourquoi || '',
      evenement: fields.evenement || '', besoin: fields.besoin || ''
    },
    quick: Array.isArray(fields.quick) ? fields.quick : [],
    ts: new Date(row.created_at).getTime(),
    supports: { la: 0, crois: 0, courage: 0 },
    mySupports: []
  };
}
async function syncMoods() {
  const remoteBinomes = S.binomes.filter((b) => b.remote);
  if (!remoteBinomes.length) return;
  let all = [];
  for (const b of remoteBinomes) {
    const rows = await apiFetch('/rest/v1/moods?binome_id=eq.' + encodeURIComponent(b.id) + '&order=created_at.desc&limit=30');
    all = all.concat((Array.isArray(rows) ? rows : []).map(moodToLocal));
  }
  if (all.length) {
    const ids = all.map((m) => m.id).join(',');
    try {
      const supports = await apiFetch('/rest/v1/mood_supports?mood_id=in.(' + ids + ')&select=mood_id,author_id,kind');
      const me = currentUserId();
      (Array.isArray(supports) ? supports : []).forEach((s) => {
        const m = all.find((x) => x.id === s.mood_id);
        if (!m) return;
        if (m.supports[s.kind] != null) m.supports[s.kind]++;
        if (s.author_id === me) m.mySupports.push(s.kind);
      });
    } catch (e) { /* les soutiens réessaieront au prochain cycle */ }
  }
  const pending = S.moods.filter((m) => m._pending);
  // Les humeurs notées avant le branchement (mode local) restent visibles.
  const localHistory = S.moods.filter((m) => !m.remote && !m._pending);
  S.moods = all.sort((a, b2) => a.ts - b2.ts).concat(localHistory, pending)
    .sort((a, b2) => a.ts - b2.ts);
  save();
}
async function sendMoodRemote(binomeId, level, fields, quick) {
  const body = {
    binome_id: binomeId,
    author_id: currentUserId(),
    level,
    fields: {
      quoi: fields.quoi || '', pourquoi: fields.pourquoi || '',
      evenement: fields.evenement || '', besoin: fields.besoin || '',
      quick: Array.isArray(quick) ? quick : []
    }
  };
  const rows = await apiFetch('/rest/v1/moods', { method: 'POST', prefer: 'return=representation', body });
  return Array.isArray(rows) && rows[0] ? moodToLocal(rows[0]) : null;
}
async function sendMoodSupport(moodId, kind) {
  return apiFetch('/rest/v1/mood_supports', {
    method: 'POST', prefer: 'return=representation',
    body: { mood_id: moodId, author_id: currentUserId(), kind }
  });
}
/* ---- Agenda partagé ---- */
function agendaToLocal(row) {
  return {
    id: row.id, remote: true, binome_id: row.binome_id, created_by: row.created_by,
    title: row.title, ts: new Date(row.ts).getTime(), prepare: row.prepare || '', done: !!row.done
  };
}
async function syncAgenda() {
  const remoteBinomes = S.binomes.filter((b) => b.remote);
  if (!remoteBinomes.length) return;
  let all = [];
  for (const b of remoteBinomes) {
    const rows = await apiFetch('/rest/v1/agenda_events?binome_id=eq.' + encodeURIComponent(b.id) + '&order=ts.asc');
    all = all.concat((Array.isArray(rows) ? rows : []).map(agendaToLocal));
  }
  const localOnly = S.agenda.filter((e) => !e.remote);
  S.agenda = all.concat(localOnly);
  save();
}
/* ---- Demandes d'aide ---- */
async function syncHelps() {
  for (const b of S.binomes.filter((x) => x.remote)) {
    const rows = await apiFetch('/rest/v1/help_requests?binome_id=eq.' + encodeURIComponent(b.id) + '&order=created_at.desc');
    b.helps = (Array.isArray(rows) ? rows : []).map((r) => ({
      id: r.id, remote: true, text: r.message, ts: new Date(r.created_at).getTime(), done: !!r.resolved_at, author_id: r.author_id
    }));
  }
  save();
}
/* ---- Traitements et prises ---- */
function medToLocal(row) {
  return {
    id: row.id, remote: true, owner_id: row.owner_id, binome_id: row.binome_id || null,
    name: row.name, dose: row.dose || '', times: Array.isArray(row.times) ? row.times : [],
    note: row.note || '', alert_aidant: !!row.alert_aidant
  };
}
function doseDayString(dayTs) {
  const d = new Date(dayTs);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
async function syncMeds() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const rows = await apiFetch('/rest/v1/meds?owner_id=eq.' + encodeURIComponent(uidUser) + '&order=created_at.asc');
  const remote = (Array.isArray(rows) ? rows : []).map(medToLocal);
  const pending = S.meds.filter((m) => m._pending);
  S.meds = remote.concat(pending);
  const since = new Date(); since.setDate(since.getDate() - 13);
  const doses = await apiFetch('/rest/v1/med_doses?owner_id=eq.' + encodeURIComponent(uidUser) + '&day=gte.' + doseDayString(since.getTime()) + '&order=created_at.asc');
  const remoteDoses = (Array.isArray(doses) ? doses : []).map((r) => ({
    id: r.id, remote: true, medId: r.med_id, slot: r.slot,
    day: new Date(r.day + 'T00:00:00').getTime(), ts: new Date(r.created_at).getTime(), status: r.status
  }));
  const localDoses = S.medDoses.filter((d) => !d.remote);
  S.medDoses = remoteDoses.concat(localDoses);
  // Vue aidant : traitements du partenaire dont l'alerte douce est activée.
  S.partnerMeds = [];
  for (const b of S.binomes.filter((x) => x.remote && x.myRole === 'aidant' && x.partnerId)) {
    try {
      const pmeds = await apiFetch('/rest/v1/meds?owner_id=eq.' + encodeURIComponent(b.partnerId) + '&alert_aidant=eq.true');
      for (const pm of (Array.isArray(pmeds) ? pmeds : [])) {
        const todayDoses = await apiFetch('/rest/v1/med_doses?med_id=eq.' + encodeURIComponent(pm.id) + '&day=eq.' + doseDayString(Date.now()));
        S.partnerMeds.push({
          binome_id: b.id, prenom: b.prenom, name: pm.name, dose: pm.dose || '',
          times: Array.isArray(pm.times) ? pm.times : [],
          today: (Array.isArray(todayDoses) ? todayDoses : []).map((d) => ({ slot: d.slot, status: d.status }))
        });
      }
    } catch (e) { /* réessaiera au prochain cycle */ }
  }
  save();
}
async function pushMedRemote(med) {
  const b = pickBinomeForMood();
  const body = {
    owner_id: currentUserId(), binome_id: b ? b.id : null,
    name: med.name, dose: med.dose || '', times: med.times, note: med.note || '',
    alert_aidant: !!med.alert_aidant
  };
  const rows = await apiFetch('/rest/v1/meds', { method: 'POST', prefer: 'return=representation', body });
  return Array.isArray(rows) && rows[0] ? medToLocal(rows[0]) : null;
}
async function pushDoseRemote(med, slot, day, status) {
  const body = { med_id: med.id, owner_id: currentUserId(), slot, day: doseDayString(day), status };
  return apiFetch('/rest/v1/med_doses?on_conflict=med_id,slot,day', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=representation', body
  });
}
/* ---- Fiche incident ---- */
const FICHE_SECTIONS = [
  ['qui', 'Qui je suis'], ['allergies', 'Allergies (et quoi faire)'],
  ['sante', 'Traitements et santé importante'], ['aide', 'Ce qui m\'aide en crise'],
  ['eviter', 'À éviter'], ['personnes', 'Personnes à prévenir']
];
async function pushFicheRemote() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const sections = {};
  FICHE_SECTIONS.forEach(([k]) => { sections[k] = S.fiche[k] || ''; });
  await apiFetch('/rest/v1/incident_cards', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=representation',
    body: { user_id: uidUser, sections, shared_sections: S.ficheShared || [], updated_at: new Date().toISOString() }
  });
}
async function syncFiche() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const rows = await apiFetch('/rest/v1/incident_cards?user_id=eq.' + encodeURIComponent(uidUser) + '&select=*');
  const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
  const localTs = S.fiche.updatedAt || 0;
  if (row) {
    const remoteTs = new Date(row.updated_at).getTime();
    if (remoteTs > localTs) {
      const sec = row.sections || {};
      S.fiche = {
        qui: sec.qui || '', allergies: sec.allergies || '', sante: sec.sante || '',
        aide: sec.aide || '', eviter: sec.eviter || '', personnes: sec.personnes || '',
        updatedAt: remoteTs
      };
      S.ficheShared = Array.isArray(row.shared_sections) ? row.shared_sections : [];
    } else if (localTs > remoteTs) {
      await pushFicheRemote();
    }
  } else if (localTs) {
    await pushFicheRemote();
  }
  // Vue aidant : la fiche du partenaire, limitée aux sections qu'il partage.
  S.partnerFiche = null;
  for (const b of S.binomes.filter((x) => x.remote && x.myRole === 'aidant' && x.partnerId)) {
    try {
      const prows = await apiFetch('/rest/v1/incident_cards?user_id=eq.' + encodeURIComponent(b.partnerId) + '&select=*');
      const prow = Array.isArray(prows) && prows[0] ? prows[0] : null;
      if (prow) {
        const shared = Array.isArray(prow.shared_sections) ? prow.shared_sections : [];
        const sec = prow.sections || {};
        const visible = {};
        shared.forEach((k) => { if (sec[k]) visible[k] = sec[k]; });
        S.partnerFiche = { prenom: b.prenom, sections: visible, updatedAt: new Date(prow.updated_at).getTime() };
      }
    } catch (e) { /* réessaiera au prochain cycle */ }
  }
  save();
}
/* ---- Communauté : cercles et fil doux ---- */
async function syncCommunity() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const circles = await apiFetch('/rest/v1/circles?select=id,name&order=name.asc');
  S.circleIds = {};
  (Array.isArray(circles) ? circles : []).forEach((c) => { S.circleIds[c.name] = c.id; });
  const mine = await apiFetch('/rest/v1/circle_members?user_id=eq.' + encodeURIComponent(uidUser) + '&select=circle_id');
  const byId = {};
  Object.keys(S.circleIds).forEach((n) => { byId[S.circleIds[n]] = n; });
  S.circlesJoined = (Array.isArray(mine) ? mine : []).map((m) => byId[m.circle_id]).filter(Boolean);
  const posts = await apiFetch('/rest/v1/posts?select=id,author_id,body,created_at&order=created_at.desc&limit=50');
  const remotePosts = (Array.isArray(posts) ? posts : []).map((p) => ({
    id: p.id, remote: true, author_id: p.author_id, text: p.body,
    ts: new Date(p.created_at).getTime(), supports: { la: 0, crois: 0, courage: 0 }, mySupports: [], authorName: ''
  }));
  if (remotePosts.length) {
    const ids = remotePosts.map((p) => p.id).join(',');
    try {
      const sup = await apiFetch('/rest/v1/post_supports?post_id=in.(' + ids + ')&select=post_id,author_id,kind');
      (Array.isArray(sup) ? sup : []).forEach((s) => {
        const p = remotePosts.find((x) => x.id === s.post_id);
        if (!p) return;
        if (p.supports[s.kind] != null) p.supports[s.kind]++;
        if (s.author_id === uidUser) p.mySupports.push(s.kind);
      });
    } catch (e) { /* réessaiera */ }
    try {
      const authorIds = Array.from(new Set(remotePosts.map((p) => p.author_id)));
      const names = await apiFetch('/rest/v1/rpc/get_display_names', { method: 'POST', body: { p_ids: authorIds } });
      const nameById = {};
      (Array.isArray(names) ? names : []).forEach((n) => { nameById[n.id] = n.display_name; });
      remotePosts.forEach((p) => { p.authorName = nameById[p.author_id] || ''; });
    } catch (e) { /* correctif prénoms pas encore appliqué : affichage sans prénom */ }
  }
  const localPosts = S.filDoux.filter((p) => !p.remote);
  S.filDoux = remotePosts.concat(localPosts).sort((a, b) => a.ts - b.ts);
  save();
}
/* ---- Notes « reprendre le fil » ---- */
async function syncRepriseNotes() {
  const uidUser = currentUserId();
  if (!uidUser) return;
  const rows = await apiFetch('/rest/v1/reprise_notes?user_id=eq.' + encodeURIComponent(uidUser) + '&order=created_at.asc&limit=100');
  const key = 'kintsugi-reprise-notes';
  let notes = [];
  try { notes = JSON.parse(localStorage.getItem(key) || '[]'); } catch (e) { notes = []; }
  const seen = new Set(notes.map((n) => n.text + '|' + n.ts));
  (Array.isArray(rows) ? rows : []).forEach((r) => {
    const ts = new Date(r.created_at).getTime();
    if (!seen.has(r.body + '|' + ts)) notes.push({ text: r.body, ts, remote: true });
  });
  notes.sort((a, b) => a.ts - b.ts);
  try { localStorage.setItem(key, JSON.stringify(notes.slice(-100))); } catch (e) { /* rien */ }
}
async function pushRepriseNote(text) {
  return apiFetch('/rest/v1/reprise_notes', {
    method: 'POST', prefer: 'return=representation',
    body: { user_id: currentUserId(), body: text }
  });
}

/* ---- Synchronisation complète + polling ---- */
let syncInFlight = false;
async function syncAll() {
  if (!isRemoteEnabled() || !loadSession() || syncInFlight) return;
  syncInFlight = true;
  try {
    await flushOutbox();
    const profile = await fetchMyProfile();
    if (profile) applyProfileToState(profile);
    await syncBinomes();
    await syncMoods();
    await syncAgenda();
    await syncHelps();
    // Chaque domaine réessaiera au cycle suivant si le réseau flanche.
    try { await syncMeds(); } catch (e) { /* traitements : prochain cycle */ }
    try { await syncFiche(); } catch (e) { /* fiche : prochain cycle */ }
    try { await syncCommunity(); } catch (e) { /* communauté : prochain cycle */ }
    try { await syncRepriseNotes(); } catch (e) { /* notes : prochain cycle */ }
    save();
  } catch (e) {
    if (e && e.code === 'SESSION_EXPIRED') {
      S.session = false; save();
      showScreen('welcome');
      announce('Ta session a expiré. Reconnecte-toi pour continuer.');
    }
    /* hors ligne : l'instantané local reste affiché */
  } finally { syncInFlight = false; }
}
let pollTimer = null;
function startPolling() {
  stopPolling();
  if (!isRemoteEnabled()) return;
  pollTimer = setInterval(async () => {
    if (locked || document.hidden || !S.session) return;
    await syncAll();
    const active = document.activeElement;
    const typing = active && /INPUT|TEXTAREA|SELECT/.test(active.tagName || '');
    if (!typing && !$('#screen-app').hidden) renderApp();
  }, 20000);
}
function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}
function remoteBinomesForRole(role) {
  return S.binomes.filter((b) => b.remote && b.myRole === role);
}
function pickBinomeForMood() {
  const mine = remoteBinomesForRole('aide');
  if (mine.length) return mine[0];
  const any = S.binomes.filter((b) => b.remote);
  return any.length ? any[0] : null;
}
function binomeName(binomeId) {
  const b = S.binomes.find((x) => x.id === binomeId);
  return b ? b.prenom : '';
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

let lastScreenName = '';
function showScreen(name) {
  ['welcome', 'login', 'lock', 'app', 'jd'].forEach((n) => {
    const el = $('#screen-' + n);
    if (el) el.hidden = (n !== name);
  });
  const inApp = name === 'app';
  $('#topbar').hidden = !inApp;
  $('#tabbar').hidden = !inApp;
  if (document.body) document.body.classList.toggle('has-tabbar', inApp);
  updateTopbar();
  window.scrollTo(0, 0);
  if (name !== lastScreenName) {
    lastScreenName = name;
    stopSpeak();
    ttsLastScreenSig = '';
    announceScreenIfChanged();
  }
}
function updateTopbar() {
  const p = $('#topbar-profile');
  if (p && S.account) p.textContent = S.activeProfile === 'aidant' ? 'Profil aidant' : 'Profil aidé';
}
function applySettings() {
  document.documentElement.dataset.theme =
    S.settings.theme === 'fonce' ? 'dark' : S.settings.theme === 'noel' ? 'noel' : 'light';
  document.documentElement.dataset.textsize = S.settings.textsize;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content',
    S.settings.theme === 'fonce' ? '#2a1622' : S.settings.theme === 'noel' ? '#14532d' : '#db2777');
  const wt = document.getElementById('welcome-title');
  if (wt) wt.textContent = S.settings.theme === 'noel' ? 'Joyeux Noël !' : 'Bonjour, bienvenue';
  updateListenBar();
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
  const beforeSig = screenSignature();
  if (currentView) currentView(view);
  else if (currentTab === 'accueil') viewAccueil(view);
  else if (currentTab === 'binome') viewBinome(view);
  else if (currentTab === 'agenda') viewAgenda(view);
  else if (currentTab === 'communaute') viewCommunaute(view);
  else if (currentTab === 'amis') viewSysteme(view, true);
  else viewPlus(view);
  // Nouvel écran : on arrête la lecture en cours et on annonce le titre.
  // Même écran re-rendu (synchronisation) : on ne coupe pas la lecture.
  if (screenSignature() !== beforeSig) {
    stopSpeak();
    announceScreenIfChanged();
  }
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
    navigator.serviceWorker.addEventListener('message', (e) => {
      const d = e.data || {};
      if (d.type === 'kintsugi-notif') applyNotifTarget(notifTargetFromUrl(d.url));
      else if (d.type === 'kintsugi-push-resubscribed') refreshPushState();
    });
  });
}

/* ============ Connexion ============ */
let loginNeedsTotp = false;
let loginMode = 'login'; // 'login' | 'signup' (mode serveur uniquement)
let pendingRemoteFinish = null;
function selectedDisorders(container) {
  return $$('input[type="checkbox"][data-disorder]:checked', container).map((c) => c.value);
}
function renderDisorderChoices(container, selected) {
  if (!container) return;
  container.innerHTML = DISORDER_OPTIONS.map((name) =>
    '<label class="check"><input type="checkbox" data-disorder value="' + esc(name) + '"' +
    ((selected || []).includes(name) ? ' checked' : '') + '> <span>' + esc(name) + '</span></label>'
  ).join('');
}
function setLoginMode(mode) {
  loginMode = mode;
  const signup = mode === 'signup';
  $('#login-pw2-wrap').hidden = !signup;
  const nameWrap = $('#login-name-wrap');
  if (nameWrap) nameWrap.hidden = !signup;
  const disWrap = $('#login-disorders-wrap');
  if (disWrap) disWrap.hidden = !signup;
  $('#login-pw-label').textContent = signup ? 'Crée ton mot de passe' : 'Mot de passe';
  $('#login-submit').textContent = signup ? 'Créer mon compte' : 'Entrer dans Kintsugi';
  const toggle = $('#login-mode-toggle');
  if (toggle) toggle.textContent = signup ? 'J\'ai déjà un compte : me connecter' : 'Je n\'ai pas encore de compte : en créer un';
  $('#login-title').textContent = signup ? 'Créer mon compte' : 'Connexion';
}
function setupLogin() {
  const form = $('#login-form');
  const pwToggle = $('#login-pw-toggle');
  pwToggle.addEventListener('click', () => {
    const pw = $('#login-pw');
    const show = pw.type === 'password';
    pw.type = show ? 'text' : 'password';
    pwToggle.textContent = show ? 'Masquer' : 'Afficher';
  });
  renderDisorderChoices($('#login-disorders'), S.profile.disorders);
  const modeToggle = $('#login-mode-toggle');
  if (modeToggle) {
    modeToggle.hidden = !isRemoteEnabled();
    modeToggle.addEventListener('click', () => setLoginMode(loginMode === 'signup' ? 'login' : 'signup'));
  }
  const forgot = $('#login-forgot');
  if (forgot) {
    forgot.hidden = !isRemoteEnabled();
    forgot.addEventListener('click', async () => {
      const err = $('#login-error'); const info = $('#login-info');
      err.hidden = true;
      const id = $('#login-id').value.trim().toLowerCase();
      const idErr = loginIdentifierError(id);
      if (idErr) { err.textContent = idErr; err.hidden = false; announce(idErr); return; }
      try {
        await supabaseRecover(id);
        const msg = 'Si un compte existe avec cette adresse, tu vas recevoir un e-mail pour choisir un nouveau mot de passe. Pense à regarder aussi dans les courriers indésirables.';
        if (info) { info.textContent = msg; info.hidden = false; }
        announce(msg);
      } catch (e2) {
        err.textContent = e2.message; err.hidden = false; announce(e2.message);
      }
    });
  }
  if (isRemoteEnabled()) setLoginMode('login');
  else {
    $('#login-id').addEventListener('input', () => {
      const isNew = !S.account || S.account.id !== $('#login-id').value.trim().toLowerCase();
      $('#login-pw2-wrap').hidden = !isNew;
      $('#login-pw-label').textContent = isNew ? 'Crée ton mot de passe' : 'Mot de passe';
    });
  }
  async function checkTotpStep(fail) {
    if (S.security.totp && !loginNeedsTotp) {
      loginNeedsTotp = true;
      $('#login-totp-wrap').hidden = false;
      $('#login-submit').textContent = 'Valider le code';
      announce('Mot de passe accepté. Entre maintenant ton code à 6 chiffres.');
      $('#login-totp').focus();
      return false;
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
      if (!okTotp && !okRecovery) { fail("Ce code n'est pas valide. Vérifie ton application d'authentification et réessaie."); return false; }
      loginNeedsTotp = false;
    }
    return true;
  }
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#login-error');
    const info = $('#login-info');
    err.hidden = true;
    if (info) info.hidden = true;
    const id = $('#login-id').value.trim().toLowerCase();
    const pw = $('#login-pw').value;
    const aide = $('#role-aide').checked;
    const aidant = $('#role-aidant').checked;
    function fail(msg) { err.textContent = msg; err.hidden = false; announce(msg); }
    if (!id) return fail('Indique ton adresse e-mail ou ton numéro de téléphone.');
    if (!aide && !aidant) return fail('Choisis au moins un rôle : personne aidée, aidant, ou les deux.');

    /* ---- Mode serveur (Supabase branché) ---- */
    if (isRemoteEnabled()) {
      const idErr = loginIdentifierError(id);
      if (idErr) return fail(idErr);
      if (pendingRemoteFinish) {
        if (!(await checkTotpStep(fail))) return;
        const finish = pendingRemoteFinish;
        pendingRemoteFinish = null;
        await finish();
        return;
      }
      try {
        if (loginMode === 'signup') {
          const pw2 = $('#login-pw2').value;
          if (pw.length < 8) return fail('Ton mot de passe doit faire au moins 8 caractères.');
          if (pw !== pw2) return fail('Les deux mots de passe ne sont pas identiques. Réessaie doucement.');
          const displayName = ($('#login-name') ? $('#login-name').value.trim() : '');
          const disorders = selectedDisorders($('#login-disorders'));
          const result = await supabaseSignUp(id, pw, displayName);
          if (result.needsConfirmation) {
            setLoginMode('login');
            if (info) { info.textContent = result.message; info.hidden = false; }
            announce(result.message);
            return;
          }
          const finishSignup = async () => {
            S.account = { id, remote: true, uid: currentUserId(), roles: { aide, aidant }, createdAt: Date.now() };
            S.activeProfile = aide ? 'aide' : 'aidant';
            S.session = true; save();
            const profile = await ensureMyProfile({
              display_name: displayName, is_aide: aide, is_aidant: aidant, disorders,
              aide_profile: {}, aidant_profile: {}
            });
            applyProfileToState(profile);
            await syncAll();
            enterApp();
            announce('Bienvenue dans Kintsugi. Ton compte est créé : tu peux maintenant inviter ton proche dans l\'onglet Binôme.');
          };
          if (S.security.totp) { pendingRemoteFinish = finishSignup; if (!(await checkTotpStep(fail))) return; pendingRemoteFinish = null; }
          await finishSignup();
          return;
        }
        await supabaseSignIn(id, pw);
        const finishLogin = async () => {
          S.account = { id, remote: true, uid: currentUserId(), roles: { aide, aidant } };
          S.session = true; save();
          let profile = await fetchMyProfile();
          if (!profile) {
            profile = await ensureMyProfile({ display_name: '', is_aide: aide, is_aidant: aidant, disorders: S.profile.disorders || [] });
          } else if ((aide && !profile.is_aide) || (aidant && !profile.is_aidant)) {
            profile = await ensureMyProfile({ is_aide: aide || profile.is_aide, is_aidant: aidant || profile.is_aidant });
          }
          applyProfileToState(profile);
          if (aide) S.activeProfile = 'aide'; else if (aidant) S.activeProfile = 'aidant';
          save();
          await syncAll();
          enterApp();
          announce('Bon retour dans Kintsugi.');
        };
        if (S.security.totp) { pendingRemoteFinish = finishLogin; if (!(await checkTotpStep(fail))) return; pendingRemoteFinish = null; }
        await finishLogin();
        return;
      } catch (e2) {
        return fail(e2 && e2.message ? e2.message : 'La connexion n\'a pas pu aboutir. Réessaie dans un moment.');
      }
    }

    /* ---- Mode local (serveur non branché) : comportement d'origine ---- */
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
    if (!(await checkTotpStep(fail))) return;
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
  startPolling();
  refreshPushState();
  if (pendingNotifTarget) {
    const t = pendingNotifTarget; pendingNotifTarget = null;
    applyNotifTarget(t);
  }
}
async function logout() {
  S.session = false; save();
  stopReminderEngine();
  stopPolling();
  if (isRemoteEnabled()) { await removePushFromServer(); await supabaseSignOut(); }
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
    // Mot de passe complet = nouvelle connexion complète (Supabase si branché).
    S.session = false; save();
    if (isRemoteEnabled()) saveSession(null);
    showScreen('login');
    if (S.account && S.account.id) $('#login-id').value = S.account.id;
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

/* ============ Notifications push (Web Push) ============
   Les notifications arrivent dans la barre de notification normale du
   téléphone (Android et iPhone), même quand Kintsugi est fermée.
   Sur iPhone, Apple exige que Kintsugi soit installée sur l'écran
   d'accueil (iOS 16.4 ou plus récent) : on le dit honnêtement. */
const PUSH_TYPES = [
  ['humeur', 'Humeur de mon binôme', 'Quand ton binôme partage son humeur'],
  ['soutiens', 'Soutiens reçus', 'Quand ton binôme répond à ton humeur'],
  ['aide', 'Demandes d\'aide', 'Quand ton binôme envoie une demande d\'aide'],
  ['agenda', 'Agenda partagé', 'Quand ton binôme ajoute ou modifie un rendez-vous'],
  ['traitements', 'Traitements', 'Alerte douce si ton binôme indique un traitement non pris (si tu es son aidant et qu\'il l\'a choisi)'],
  ['fil', 'Fil doux', 'Quand quelqu\'un soutient ton mot dans le fil doux'],
  ['forum', 'Réponses du forum', 'Quand quelqu\'un répond dans une discussion de cercle à laquelle tu participes']
];
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function arrayBufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function pushSupported() {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function pushNeedsInstall() {
  return isIOS() && !isStandalone();
}
async function getPushRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  return navigator.serviceWorker.ready;
}
async function getCurrentPushSubscription() {
  const reg = await getPushRegistration();
  if (!reg || !reg.pushManager) return null;
  return reg.pushManager.getSubscription();
}
function pushSubscriptionBody(sub) {
  const json = sub.toJSON();
  return {
    user_id: currentUserId(),
    endpoint: json.endpoint,
    p256dh: json.keys.p256dh,
    auth: json.keys.auth,
    prefs: Object.assign({}, S.pushPrefs)
  };
}
async function savePushSubscription(sub) {
  if (!isRemoteEnabled() || !currentUserId()) return;
  await apiFetch('/rest/v1/push_subscriptions?on_conflict=user_id,endpoint', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal',
    body: pushSubscriptionBody(sub)
  });
}
async function deletePushSubscriptionRow(endpoint) {
  if (!isRemoteEnabled() || !currentUserId() || !endpoint) return;
  await apiFetch('/rest/v1/push_subscriptions?user_id=eq.' + encodeURIComponent(currentUserId()) +
    '&endpoint=eq.' + encodeURIComponent(endpoint), {
    method: 'DELETE', prefer: 'return=minimal'
  });
}
async function updatePushPrefsRemote() {
  const sub = await getCurrentPushSubscription();
  if (sub) await savePushSubscription(sub);
}
/* Active les notifications sur ce téléphone.
   Retourne : 'active' | 'denied' | 'dismissed' | 'unsupported' | 'needs-install' | 'local'. */
async function enablePush() {
  if (!isRemoteEnabled()) return 'local';
  if (pushNeedsInstall()) return 'needs-install';
  if (!pushSupported()) return 'unsupported';
  const perm = await askNotifications();
  if (perm === 'denied') return 'denied';
  if (perm !== 'granted') return 'dismissed';
  const reg = await getPushRegistration();
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY)
    });
  }
  S.pushPrefs.enabled = true; save();
  await savePushSubscription(sub);
  return 'active';
}
async function disablePush() {
  S.pushPrefs.enabled = false; save();
  const sub = await getCurrentPushSubscription().catch(() => null);
  if (sub) {
    try { await deletePushSubscriptionRow(sub.endpoint); } catch (e) { /* on désabonne quand même */ }
    try { await sub.unsubscribe(); } catch (e) { /* rien */ }
  }
}
/* À l'entrée dans l'application : si les notifications sont activées sur
   ce téléphone, rattache l'abonnement au compte actuel (changement de
   compte sur le même téléphone, abonnement renouvelé par le navigateur…). */
async function refreshPushState() {
  try {
    if (!isRemoteEnabled() || !currentUserId()) return;
    if (!S.pushPrefs.enabled) return;
    if (!pushSupported() || Notification.permission !== 'granted') return;
    const sub = await getCurrentPushSubscription();
    if (sub) await savePushSubscription(sub);
  } catch (e) { /* silencieux : on réessaiera à la prochaine ouverture */ }
}
/* À la déconnexion : retire l'abonnement du serveur pour que ce téléphone
   ne reçoive plus les notifications de ce compte. */
async function removePushFromServer() {
  try {
    const sub = await getCurrentPushSubscription();
    if (sub) await deletePushSubscriptionRow(sub.endpoint);
  } catch (e) { /* rien */ }
}
/* Lien profond des notifications : #notif-binome, #notif-agenda… */
let pendingNotifTarget = null;
function notifTargetFromUrl(url) {
  const m = /#notif-([a-z]+)/.exec(url || '');
  return m ? m[1] : null;
}
function applyNotifTarget(target) {
  const map = { binome: 'binome', agenda: 'agenda', communaute: 'communaute', accueil: 'accueil', plus: 'plus' };
  const tab = map[target];
  if (!tab) return;
  if (S.session && !locked) { showScreen('app'); goTab(tab); }
  else pendingNotifTarget = target;
}
/* Section « Notifications » des Paramètres. */
async function renderNotifications(zone) {
  if (!zone) return;
  const rerender = () => renderNotifications(zone);
  const intro = '<p>Reçois une notification sur ce téléphone quand ton binôme partage son humeur, t\'envoie un soutien, te demande de l\'aide ou modifie votre agenda — même quand Kintsugi est fermée. Les textes restent discrets : aucun détail de santé sur l\'écran verrouillé.</p>';
  if (!isRemoteEnabled()) {
    zone.innerHTML = intro + '<p class="notice">Les notifications arrivent avec le serveur Kintsugi : en mode local, tout reste sur ce téléphone et les nouveautés s\'affichent quand tu ouvres l\'application.</p>';
    return;
  }
  if (pushNeedsInstall()) {
    zone.innerHTML = intro +
      '<p class="notice"><strong>Sur iPhone, une étape d\'abord :</strong> les notifications ne fonctionnent que si Kintsugi est installée sur ton écran d\'accueil (iOS 16.4 ou plus récent). Ouvre Kintsugi dans Safari, touche <strong>Partager</strong>, puis <strong>« Sur l\'écran d\'accueil »</strong>. Ouvre ensuite Kintsugi depuis son icône et reviens ici pour activer les notifications.</p>';
    return;
  }
  if (!pushSupported()) {
    zone.innerHTML = intro + '<p class="notice">Ce navigateur ne permet pas les notifications push. Essaie avec Safari sur iPhone (application installée sur l\'écran d\'accueil) ou Chrome sur Android. En attendant, les nouveautés de ton binôme arrivent quand tu ouvres Kintsugi.</p>';
    return;
  }
  const perm = Notification.permission;
  const sub = perm === 'granted' ? await getCurrentPushSubscription().catch(() => null) : null;
  const active = S.pushPrefs.enabled && perm === 'granted' && !!sub;
  const needsRepair = S.pushPrefs.enabled && perm === 'granted' && !sub;
  let html = intro;
  if (perm === 'denied') {
    html += '<p class="notice"><strong>Les notifications sont bloquées pour Kintsugi sur ce téléphone.</strong> Pour les réactiver : sur iPhone, Réglages → Notifications → Kintsugi → Autoriser les notifications. Sur Android, Réglages → Applications → Kintsugi → Notifications. Dans un navigateur, les réglages du site (icône à côté de l\'adresse) permettent aussi de réautoriser les notifications. Reviens ensuite ici.</p>';
  }
  html += '<label class="switch-row"><span class="switch-text"><strong>Notifications sur ce téléphone</strong><span class="muted">L\'interrupteur principal. Éteint, aucune notification n\'arrive sur ce téléphone.</span></span>' +
    '<input type="checkbox" class="switch" id="notif-master" role="switch" aria-checked="' + (S.pushPrefs.enabled && perm !== 'denied') + '"' +
    (S.pushPrefs.enabled && perm !== 'denied' ? ' checked' : '') + (perm === 'denied' ? ' disabled' : '') + '></label>';
  html += PUSH_TYPES.map(([key, label, desc]) =>
    '<label class="switch-row"><span class="switch-text"><strong>' + esc(label) + '</strong><span class="muted">' + esc(desc) + '</span></span>' +
    '<input type="checkbox" class="switch" id="notif-type-' + key + '" role="switch" aria-checked="' + (S.pushPrefs[key] !== false) + '"' +
    (S.pushPrefs[key] !== false ? ' checked' : '') + (perm === 'denied' ? ' disabled' : '') + '></label>'
  ).join('');
  html += '<p id="notif-msg" class="info" role="status"></p>';
  if (active) {
    html += '<p>✅ Les notifications sont actives sur ce téléphone.</p>' +
      '<button type="button" class="btn btn-ghost btn-big" id="notif-test">Envoyer une notification d\'essai</button>';
  } else if (needsRepair) {
    html += '<button type="button" class="btn btn-primary btn-big" id="notif-enable">Réabonner ce téléphone aux notifications</button>';
  } else if (perm !== 'denied') {
    html += '<button type="button" class="btn btn-primary btn-big" id="notif-enable">Activer les notifications sur ce téléphone</button>';
  }
  zone.innerHTML = html;
  const msg = $('#notif-msg', zone);
  const doEnable = async () => {
    msg.textContent = 'Activation en cours…';
    try {
      const r = await enablePush();
      if (r === 'active') announce('Notifications activées sur ce téléphone.');
      else if (r === 'denied') announce('Les notifications sont bloquées sur ce téléphone.');
      else if (r === 'dismissed') announce('La demande du téléphone a été fermée sans réponse.');
      rerender();
    } catch (e) {
      msg.textContent = 'L\'activation n\'a pas abouti. Vérifie ta connexion et réessaie.';
    }
  };
  const enableBtn = $('#notif-enable', zone);
  if (enableBtn) enableBtn.addEventListener('click', doEnable);
  const master = $('#notif-master', zone);
  if (master) master.addEventListener('change', async () => {
    master.setAttribute('aria-checked', String(master.checked));
    if (master.checked) { await doEnable(); }
    else {
      await disablePush();
      announce('Notifications éteintes sur ce téléphone.');
      rerender();
    }
  });
  PUSH_TYPES.forEach(([key]) => {
    const input = $('#notif-type-' + key, zone);
    if (!input) return;
    input.addEventListener('change', async () => {
      input.setAttribute('aria-checked', String(input.checked));
      S.pushPrefs[key] = input.checked; save();
      try { await updatePushPrefsRemote(); }
      catch (e) { msg.textContent = 'Ton choix est gardé sur ce téléphone, mais n\'a pas pu partir. Il partira à la prochaine ouverture.'; }
    });
  });
  const testBtn = $('#notif-test', zone);
  if (testBtn) testBtn.addEventListener('click', () => {
    notify('Kintsugi', 'Voici à quoi ressemble une notification Kintsugi. Tout fonctionne !');
    msg.textContent = 'Notification d\'essai envoyée : regarde la barre de notifications de ton téléphone.';
  });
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
  if (listenAllOn()) {
    const chunks = splitSentences(cleanSpoken(title + '. ' + text)).map((s) => ({ text: s, el: $('#reminder-text') }));
    const labels = actions.map((a) => a.label).concat(['Fermer']);
    chunks.push({ text: 'Choix : ' + labels.join(', ') + '.', el: box });
    speakChunks(chunks);
  }
  const first = box.querySelector('button');
  if (first) first.focus();
}
function hideReminder() { $('#reminder-overlay').hidden = true; stopSpeak(); }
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
          { label: "J'ai compris", primary: true, fn: () => { markAgendaDone(ev); } },
          { label: 'Je pars maintenant', fn: () => { markAgendaDone(ev); } },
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
  const dose = { id: uid(), medId: med.id, slot, day, ts: Date.now(), status };
  S.medDoses.push(dose);
  save();
  announce(status === 'pris' ? 'Prise notée. Bravo de prendre soin de toi.' : 'Noté, sans jugement.');
  renderApp();
  if (isRemoteEnabled() && loadSession() && med.remote) {
    pushDoseRemote(med, slot, day, status).then(() => { dose.remote = true; save(); }).catch((e) => {
      if (e && e.code === 'NETWORK') {
        queueOutbox({ kind: 'dose', method: 'POST', path: '/rest/v1/med_doses?on_conflict=med_id,slot,day', prefer: 'resolution=merge-duplicates,return=representation', body: { med_id: med.id, owner_id: currentUserId(), slot, day: doseDayString(day), status } });
      }
    });
  }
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
function partnerLastMood() {
  const me = currentUserId();
  const others = S.moods.filter((m) => m.remote && m.author_id && m.author_id !== me);
  return others.length ? others[others.length - 1] : null;
}
function viewAccueil(view) {
  const mood = lastMood();
  const partnerMood = S.activeProfile === 'aidant' ? partnerLastMood() : null;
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
    systemHomeCardHtml() +
    (partnerMood
      ? '<div class="card"><h2>L\'humeur de ' + esc(binomeName(partnerMood.binome_id) || 'la personne que tu aides') + '</h2>' +
        '<p class="mood-emoji" aria-hidden="true">' + MOOD_STEPS[partnerMood.level - 1].e + '</p>' +
        '<p class="mood-word">' + esc(MOOD_STEPS[partnerMood.level - 1].w) + ' <span class="muted">(' + partnerMood.level + '/10, ' + esc(fmtDateTime(partnerMood.ts)) + ')</span></p>' +
        '<button type="button" class="btn btn-primary" data-action="go-mood">Voir et soutenir</button></div>'
      : '') +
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
    '<p class="notice">' + (isRemoteEnabled()
      ? 'Ton compte est relié au serveur Kintsugi : ton binôme voit ton humeur et votre agenda partagé. Les traitements, la fiche incident et la communauté restent pour l\'instant sur ce téléphone.'
      : 'Version PWA : tes données restent sur ce téléphone, sans synchronisation entre téléphones pour l\'instant.') + '</p>';
  bindCommon(view);
  bindSystemHome(view);
}

/* ============ Vue Humeur ============ */
function viewMood(view) {
  let level = 6;
  const quickSel = new Set();
  const moodBinomes = S.binomes.filter((b) => b.remote);
  view.innerHTML =
    backBtn('Accueil') +
    '<h1>Comment je vais ?</h1><p class="screen-sub">Fais glisser la barre, du plus mal au meilleur.' +
    (isRemoteEnabled() && moodBinomes.length
      ? ' Ton humeur part tout de suite vers ton binôme.'
      : ' Ton humeur est notée sur ce téléphone' + (isRemoteEnabled() ? ' ; crée un binôme dans l\'onglet Binôme pour l\'envoyer à ton aidant.' : ' et partagée avec ton binôme quand vous serez connectés.')) + '</p>' +
    '<div class="card">' +
    (isRemoteEnabled() && moodBinomes.length > 1
      ? '<label class="field"><span>Envoyer à quel binôme ?</span><select id="mood-binome">' +
        moodBinomes.map((b) => '<option value="' + esc(b.id) + '">' + esc(b.prenom) + '</option>').join('') + '</select></label>'
      : '') +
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
    if (listenAllOn() && level !== lastMoodSpoken) {
      lastMoodSpoken = level;
      clearTimeout(moodSpeakTimer);
      moodSpeakTimer = setTimeout(() => {
        if (listenAllOn()) speak('Humeur : ' + step.w + ', ' + level + ' sur 10.');
      }, 800);
    }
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
  $('#mood-send', view).addEventListener('click', async () => {
    const fields = {
      quoi: $('#mood-quoi', view).value.trim(), pourquoi: $('#mood-pourquoi', view).value.trim(),
      evenement: $('#mood-evenement', view).value.trim(), besoin: $('#mood-besoin', view).value.trim()
    };
    const quick = Array.from(quickSel);
    const hasText = Object.values(fields).some(Boolean) || quickSel.size > 0;
    if (level <= 5 && !hasText) {
      const err = $('#mood-error', view);
      err.textContent = 'Ajoute quelques mots ou choisis une phrase rapide : ton aidant comprendra mieux.';
      err.hidden = false; return;
    }
    const err = $('#mood-error', view);
    err.hidden = true;
    const binomeSel = $('#mood-binome', view);
    const target = isRemoteEnabled()
      ? (binomeSel ? S.binomes.find((b) => b.id === binomeSel.value) : pickBinomeForMood())
      : null;
    if (isRemoteEnabled() && target) {
      try {
        const sent = await sendMoodRemote(target.id, level, fields, quick);
        if (sent) S.moods.push(sent);
        save();
        announce('Humeur envoyée à ' + target.prenom + ' : ' + MOOD_STEPS[level - 1].w + '. Merci de prendre soin de toi.');
        currentView = null; goTab('accueil');
        return;
      } catch (e2) {
        if (e2 && e2.code === 'NETWORK') {
          const local = { id: uid(), level, fields, quick, ts: Date.now(), _pending: true, binome_id: target.id, supports: { la: 0, crois: 0, courage: 0 }, mySupports: [] };
          S.moods.push(local);
          queueOutbox({
            kind: 'mood', localId: local.id, method: 'POST', path: '/rest/v1/moods', prefer: 'return=representation',
            body: { binome_id: target.id, author_id: currentUserId(), level, fields: { quoi: fields.quoi, pourquoi: fields.pourquoi, evenement: fields.evenement, besoin: fields.besoin, quick } }
          });
          save();
          announce('Pas de connexion : ton humeur est gardée sur ce téléphone et partira dès que le réseau reviendra.');
          currentView = null; goTab('accueil');
          return;
        }
        err.textContent = e2 && e2.message ? e2.message : 'Ton humeur n\'a pas pu partir. Réessaie dans un moment.';
        err.hidden = false;
        return;
      }
    }
    S.moods.push({ id: uid(), level, fields, quick, ts: Date.now() });
    save();
    announce(isRemoteEnabled()
      ? 'Humeur notée sur ce téléphone. Crée un binôme pour l\'envoyer à ton aidant.'
      : 'Humeur envoyée : ' + MOOD_STEPS[level - 1].w + '. Merci de prendre soin de toi.');
    currentView = null; goTab('accueil');
  });
  const hist = $('#mood-history', view);
  const items = S.moods.slice().reverse().slice(0, 20);
  const me = currentUserId();
  hist.innerHTML = items.length ? '' : '<li class="muted">Aucune humeur envoyée pour l\'instant.</li>';
  items.forEach((m) => {
    const li = document.createElement('li');
    const mine = !m.remote || m.author_id === me;
    const detail = [m.quick && m.quick.join(', '), m.fields && m.fields.quoi, m.fields && m.fields.besoin ? 'Besoin : ' + m.fields.besoin : ''].filter(Boolean).join(' — ');
    li.innerHTML = MOOD_STEPS[m.level - 1].e + ' <strong>' + esc(MOOD_STEPS[m.level - 1].w) + '</strong> (' + m.level + '/10) · ' +
      (mine ? 'moi' : esc(binomeName(m.binome_id) || 'mon binôme')) + ' · ' + esc(fmtDateTime(m.ts)) +
      (m._pending ? ' <span class="muted">(en attente d\'envoi)</span>' : '') +
      (detail ? '<br><span class="muted">' + esc(detail) + '</span>' : '');
    if (m.remote && !mine) {
      const row = document.createElement('div'); row.className = 'row';
      [['la', 'Je suis là'], ['crois', 'Je te crois'], ['courage', 'Courage']].forEach(([kind, label]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'btn btn-ghost btn-small';
        const count = m.supports && m.supports[kind] ? m.supports[kind] : 0;
        const sent = m.mySupports && m.mySupports.includes(kind);
        b.textContent = label + (count ? ' (' + count + ')' : '') + (sent ? ' ✓' : '');
        b.disabled = !!sent;
        b.addEventListener('click', async () => {
          try {
            await sendMoodSupport(m.id, kind);
            m.supports[kind] = (m.supports[kind] || 0) + 1;
            m.mySupports = (m.mySupports || []).concat(kind);
            save(); renderApp();
            announce('Soutien envoyé : « ' + label + ' ».');
          } catch (e2) {
            if (e2 && e2.status === 409) { announce('Tu as déjà envoyé ce soutien.'); renderApp(); return; }
            announce(e2 && e2.message ? e2.message : 'Le soutien n\'a pas pu partir. Réessaie dans un moment.');
          }
        });
        row.appendChild(b);
      });
      li.appendChild(row);
    } else if (m.remote && m.supports && (m.supports.la || m.supports.crois || m.supports.courage)) {
      const words = [];
      if (m.supports.la) words.push('« Je suis là » × ' + m.supports.la);
      if (m.supports.crois) words.push('« Je te crois » × ' + m.supports.crois);
      if (m.supports.courage) words.push('« Courage » × ' + m.supports.courage);
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Soutiens reçus : ' + words.join(', ');
      li.appendChild(p);
    }
    hist.appendChild(li);
  });
  refresh();
  bindCommon(view);
}

/* ============ Vue Agenda ============ */
async function markAgendaDone(ev) {
  ev.done = true; save(); renderApp();
  if (ev.remote && isRemoteEnabled()) {
    try {
      await apiFetch('/rest/v1/agenda_events?id=eq.' + encodeURIComponent(ev.id), {
        method: 'PATCH', prefer: 'return=representation', body: { done: true }
      });
    } catch (e) {
      if (e && e.code === 'NETWORK') queueOutbox({ kind: 'agenda_patch', method: 'PATCH', path: '/rest/v1/agenda_events?id=eq.' + encodeURIComponent(ev.id), prefer: 'return=representation', body: { done: true } });
    }
  }
}
async function deleteAgendaEvent(ev) {
  S.agenda = S.agenda.filter((x) => x.id !== ev.id); save(); renderApp();
  if (ev.remote && isRemoteEnabled()) {
    try {
      await apiFetch('/rest/v1/agenda_events?id=eq.' + encodeURIComponent(ev.id), { method: 'DELETE' });
    } catch (e) {
      if (e && e.code === 'NETWORK') queueOutbox({ kind: 'agenda_delete', method: 'DELETE', path: '/rest/v1/agenda_events?id=eq.' + encodeURIComponent(ev.id) });
    }
  }
}
function viewAgenda(view) {
  const upcoming = S.agenda.filter((e) => !e.done).sort((a, b) => a.ts - b.ts);
  const past = S.agenda.filter((e) => e.done).sort((a, b) => b.ts - a.ts).slice(0, 10);
  const agendaBinomes = S.binomes.filter((b) => b.remote);
  view.innerHTML =
    '<h1>Agenda</h1><p class="screen-sub">Tes rendez-vous et les choses importantes, avec ce qu\'il faut préparer.' +
    (isRemoteEnabled() && agendaBinomes.length
      ? ' Cet agenda est partagé avec ton binôme : vous voyez les mêmes rendez-vous.'
      : isRemoteEnabled()
        ? ' Crée un binôme dans l\'onglet Binôme pour partager cet agenda ; en attendant, il reste sur ce téléphone.'
        : ' Sur cette version, l\'agenda reste sur ce téléphone.') + '</p>' +
    '<p class="notice">Les rappels s\'affichent dans l\'application ouverte. Sur iPhone, ils sonnent quand l\'application est ouverte ; autorise les notifications pour être prévenu·e aussi en arrière-plan quand c\'est possible.</p>' +
    '<div class="card"><h2>Ajouter un rendez-vous</h2>' +
    '<label class="field"><span>Quoi ?</span><input type="text" id="ag-title" placeholder="Ex. : rendez-vous chez le médecin"></label>' +
    '<label class="field"><span>Quand ?</span><input type="datetime-local" id="ag-when"></label>' +
    '<label class="field"><span>À préparer / apporter</span><input type="text" id="ag-prepare" placeholder="Ex. : carte vitale, mutuelle"></label>' +
    (isRemoteEnabled() && agendaBinomes.length > 1
      ? '<label class="field"><span>Partager avec quel binôme ?</span><select id="ag-binome">' +
        agendaBinomes.map((b) => '<option value="' + esc(b.id) + '">' + esc(b.prenom) + '</option>').join('') + '</select></label>'
      : '') +
    '<p id="ag-error" class="error" role="alert" hidden></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="ag-add">Ajouter</button></div>' +
    '<div class="card"><h2>À venir</h2><ul class="list" id="ag-list"></ul></div>' +
    (past.length ? '<div class="card"><h2>Terminés</h2><ul class="list">' + past.map((e) => '<li>✅ ' + esc(e.title) + ' · ' + esc(fmtDateTime(e.ts)) + '</li>').join('') + '</ul></div>' : '');
  const list = $('#ag-list', view);
  list.innerHTML = upcoming.length ? '' : '<li class="muted">Aucun rendez-vous à venir.</li>';
  upcoming.forEach((ev) => {
    const li = document.createElement('li');
    li.innerHTML = '<strong>' + esc(ev.title) + '</strong><br>' + esc(fmtDateTime(ev.ts)) + ' — ' + esc(countdownText(ev.ts)) +
      (ev.remote && agendaBinomes.length > 1 ? '<br><span class="muted">Binôme : ' + esc(binomeName(ev.binome_id)) + '</span>' : '') +
      (ev._pending ? '<br><span class="muted">(en attente d\'envoi)</span>' : '') +
      (ev.prepare ? '<br>À préparer / apporter : ' + esc(ev.prepare) : '');
    const row = document.createElement('div'); row.className = 'row';
    [['J\'ai compris', () => { markAgendaDone(ev); }], ['Je pars maintenant', () => { markAgendaDone(ev); }],
     ['Rappelle-moi dans 10 minutes', () => { snoozed['agenda:' + ev.id] = Date.now() + 10 * 60000; ev._shown = false; announce('D\'accord, rappel dans 10 minutes.'); }],
     ['Supprimer', () => { deleteAgendaEvent(ev); }]].forEach(([label, fn]) => {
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
    err.hidden = true;
    const ts = new Date(when).getTime();
    const prepare = $('#ag-prepare', view).value.trim();
    const binomeSel = $('#ag-binome', view);
    const target = isRemoteEnabled()
      ? (binomeSel ? S.binomes.find((b) => b.id === binomeSel.value) : agendaBinomes[0])
      : null;
    if (isRemoteEnabled() && target) {
      const body = { binome_id: target.id, created_by: currentUserId(), title, ts: new Date(ts).toISOString(), prepare };
      try {
        const rows = await apiFetch('/rest/v1/agenda_events', { method: 'POST', prefer: 'return=representation', body });
        S.agenda.push(Array.isArray(rows) && rows[0] ? agendaToLocal(rows[0]) : { id: uid(), title, ts, prepare, done: false, remote: true, binome_id: target.id });
        save();
        await askNotifications();
        announce('Rendez-vous ajouté et partagé avec ' + target.prenom + ' : ' + title);
        renderApp();
        return;
      } catch (e2) {
        if (e2 && e2.code === 'NETWORK') {
          const local = { id: uid(), title, ts, prepare, done: false, _pending: true };
          S.agenda.push(local);
          queueOutbox({ kind: 'agenda', localId: local.id, method: 'POST', path: '/rest/v1/agenda_events', prefer: 'return=representation', body });
          save();
          announce('Pas de connexion : le rendez-vous est gardé sur ce téléphone et partira dès que le réseau reviendra.');
          renderApp();
          return;
        }
        err.textContent = e2 && e2.message ? e2.message : 'Le rendez-vous n\'a pas pu être ajouté. Réessaie dans un moment.';
        err.hidden = false;
        return;
      }
    }
    S.agenda.push({ id: uid(), title, ts, prepare, done: false });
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
    b.addEventListener('click', async () => {
      S.meds = S.meds.filter((x) => x.id !== med.id); save(); renderApp();
      if (med.remote && isRemoteEnabled() && loadSession()) {
        try { await apiFetch('/rest/v1/meds?id=eq.' + encodeURIComponent(med.id), { method: 'DELETE' }); }
        catch (e) { if (e && e.code === 'NETWORK') queueOutbox({ kind: 'med_delete', method: 'DELETE', path: '/rest/v1/meds?id=eq.' + encodeURIComponent(med.id) }); }
      }
    });
    if (isRemoteEnabled() && loadSession()) {
      const lbl = document.createElement('label'); lbl.className = 'check';
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!med.alert_aidant;
      cb.addEventListener('change', async () => {
        med.alert_aidant = cb.checked; save();
        announce(cb.checked ? 'Alerte douce activée : ton aidant pourra voir si une prise est oubliée.' : 'Alerte douce désactivée pour ce traitement.');
        if (med.remote) {
          try { await apiFetch('/rest/v1/meds?id=eq.' + encodeURIComponent(med.id), { method: 'PATCH', prefer: 'return=representation', body: { alert_aidant: cb.checked, binome_id: (pickBinomeForMood() || {}).id || med.binome_id || null } }); }
          catch (e) { if (e && e.code === 'NETWORK') queueOutbox({ kind: 'med_patch', method: 'PATCH', path: '/rest/v1/meds?id=eq.' + encodeURIComponent(med.id), prefer: 'return=representation', body: { alert_aidant: cb.checked } }); }
        }
      });
      lbl.appendChild(cb);
      lbl.appendChild(document.createTextNode(' Prévenir doucement mon aidant si j\'oublie une prise'));
      li.appendChild(document.createElement('br')); li.appendChild(lbl);
    }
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
    const newMed = { id: uid(), name, dose: $('#med-dose', view).value.trim(), times, note: $('#med-note', view).value.trim(), alert_aidant: false };
    S.meds.push(newMed);
    save();
    await askNotifications();
    announce('Traitement ajouté : ' + name);
    renderApp();
    if (isRemoteEnabled() && loadSession()) {
      try {
        const created = await pushMedRemote(newMed);
        if (created) {
          const oldId = newMed.id;
          Object.assign(newMed, created);
          S.medDoses.forEach((d) => { if (d.medId === oldId) d.medId = newMed.id; });
          save(); renderApp();
        }
      } catch (e) {
        if (e && e.code === 'NETWORK') {
          newMed._pending = true; save();
          queueOutbox({ kind: 'med', localId: newMed.id, method: 'POST', path: '/rest/v1/meds', prefer: 'return=representation', body: { owner_id: currentUserId(), binome_id: (pickBinomeForMood() || {}).id || null, name: newMed.name, dose: newMed.dose, times: newMed.times, note: newMed.note, alert_aidant: false } });
          announce('Traitement gardé sur ce téléphone : il partira dès que le réseau reviendra.');
        }
      }
    }
  });
  bindCommon(view);
}

/* ============ Vue Binôme ============ */
function viewBinome(view) {
  const roleLabel = S.activeProfile === 'aidant' ? 'aidant' : 'personne aidée';
  const remote = isRemoteEnabled();
  view.innerHTML =
    '<h1>Mon binôme</h1><p class="screen-sub">Une personne aidée, un aidant : vous avancez ensemble. Tu es ici en profil ' + esc(roleLabel) + '.</p>' +
    (remote
      ? '<p class="notice">Ton compte est relié au serveur Kintsugi : invite ton proche avec un code, ou rejoins son binôme avec le code qu\'il t\'a donné. Vous partagerez ensuite humeur, agenda et demandes d\'aide.</p>' +
        '<div class="card"><h2>Inviter un proche</h2>' +
        '<label class="field"><span>Le rôle que tu proposes à ton proche</span><select id="inv-role"><option value="aidant">Mon aidant</option><option value="aide">La personne que j\'aide</option></select></label>' +
        '<label class="field"><span>Un petit mot (facultatif)</span><input type="text" id="inv-message" placeholder="Ex. : pour avancer ensemble, à notre rythme"></label>' +
        '<button type="button" class="btn btn-primary btn-big" id="inv-create">Créer un code d\'invitation</button>' +
        '<p id="inv-error" class="error" role="alert" hidden></p><div id="inv-result"></div>' +
        '<h3>Mes invitations en attente</h3><ul class="list" id="inv-list"><li class="muted">Chargement…</li></ul></div>' +
        '<div class="card"><h2>J\'ai un code d\'invitation</h2>' +
        '<label class="field"><span>Le code reçu de ton proche</span><input type="text" id="join-code" placeholder="Ex. : ABCD2345" autocapitalize="characters"></label>' +
        '<button type="button" class="btn btn-primary btn-big" id="join-lookup">Voir cette invitation</button>' +
        '<p id="join-error" class="error" role="alert" hidden></p><div id="join-result"></div></div>'
      : '<p class="notice">Sur cette version PWA, les binômes restent sur ce téléphone : l\'ajout se fait à la main, et rien n\'est partagé à distance pour l\'instant.</p>' +
        '<div class="card"><h2>Ajouter un binôme</h2>' +
        '<label class="field"><span>Prénom de l\'autre personne</span><input type="text" id="bi-prenom"></label>' +
        '<label class="field"><span>Son rôle pour toi</span><select id="bi-role"><option value="aidant">Mon aidant</option><option value="aide">La personne que j\'aide</option></select></label>' +
        '<button type="button" class="btn btn-primary btn-big" id="bi-add">Ajouter ce binôme</button></div>') +
    '<div id="bi-list"></div>' +
    '<div class="card"><h2>Mon humeur partagée</h2><p>' +
    (remote && S.binomes.some((b) => b.remote)
      ? 'Ton binôme voit ton humeur dès que tu l\'envoies, et peut te répondre « Je suis là », « Je te crois » ou « Courage ».'
      : 'Ton aidant verra ton humeur quand vous serez connectés. En attendant, elle est notée ici.') + '</p>' +
    '<button type="button" class="btn btn-primary" data-action="go-mood">Envoyer mon humeur</button></div>';
  if (remote) {
    $('#inv-create', view).addEventListener('click', async () => {
      const err = $('#inv-error', view); err.hidden = true;
      try {
        const inv = await createInvitation($('#inv-role', view).value, $('#inv-message', view).value.trim());
        const pretty = inv.code.slice(0, 4) + ' ' + inv.code.slice(4);
        $('#inv-result', view).innerHTML =
          '<p>Ton code d\'invitation (valable 7 jours) :</p>' +
          '<p class="mood-word"><strong>' + esc(pretty) + '</strong></p>' +
          '<p class="muted">Donne ce code à ton proche : il crée son compte Kintsugi, puis entre ce code dans « J\'ai un code d\'invitation ».</p>' +
          '<button type="button" class="btn btn-ghost" id="inv-copy">Copier le code</button>';
        const copyBtn = $('#inv-copy', view);
        copyBtn.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(inv.code); announce('Code copié : ' + inv.code); }
          catch (e) { announce('Le code est : ' + inv.code + '. Tu peux le recopier à la main.'); }
        });
        announce('Invitation créée. Ton code est ' + inv.code + ', valable 7 jours.');
        loadMyInvitations(view);
      } catch (e) {
        err.textContent = e && e.message ? e.message : 'L\'invitation n\'a pas pu être créée. Réessaie dans un moment.';
        err.hidden = false;
      }
    });
    loadMyInvitations(view);
    $('#join-lookup', view).addEventListener('click', async () => {
      const err = $('#join-error', view); err.hidden = true;
      const code = $('#join-code', view).value;
      if (!normalizeInvitationCode(code)) { err.textContent = 'Entre le code que ton proche t\'a donné.'; err.hidden = false; return; }
      try {
        const inv = await getInvitation(code);
        if (!inv) {
          err.textContent = 'Ce code ne correspond à aucune invitation valide : il est peut-être expiré ou déjà utilisé. Vérifie-le avec ton proche.';
          err.hidden = false; return;
        }
        const roleTxt = inv.invited_role === 'aidant' ? 'son aidant' : 'la personne aidée';
        $('#join-result', view).innerHTML =
          '<p><strong>' + esc(inv.inviter_name || 'Ton proche') + '</strong> t\'invite à devenir ' + esc(roleTxt) + ' dans son binôme.</p>' +
          (inv.message ? '<p>« ' + esc(inv.message) + ' »</p>' : '') +
          '<p class="muted">Invitation valable jusqu\'au ' + esc(fmtDateTime(new Date(inv.expires_at).getTime())) + '.</p>' +
          '<button type="button" class="btn btn-primary btn-big" id="join-accept">Accepter et rejoindre le binôme</button>';
        $('#join-accept', view).addEventListener('click', async () => {
          try {
            await acceptInvitation(code);
            await syncAll();
            announce('Bienvenue dans le binôme de ' + (inv.inviter_name || 'ton proche') + '. Vous partagez maintenant humeur, agenda et demandes d\'aide.');
            renderApp();
          } catch (e) {
            err.textContent = e && e.message ? e.message : 'L\'invitation n\'a pas pu être acceptée. Réessaie dans un moment.';
            err.hidden = false;
          }
        });
      } catch (e) {
        err.textContent = e && e.message ? e.message : 'Cette invitation n\'a pas pu être lue. Réessaie dans un moment.';
        err.hidden = false;
      }
    });
  }
  const box = $('#bi-list', view);
  if (!S.binomes.length) {
    box.innerHTML = '<div class="card"><p class="muted">Aucun binôme pour l\'instant. ' +
      (remote ? 'Crée un code d\'invitation ci-dessus, ou entre celui de ton proche.' : 'Ajoute la personne qui t\'accompagne, ou celle que tu accompagnes.') + '</p></div>';
  }
  S.binomes.forEach((bi) => {
    const card = document.createElement('div');
    card.className = 'card';
    const energyLabels = ['😞', '😐', '🙂', '😊', '🤩'];
    const partnerMoods = bi.remote ? S.moods.filter((m) => m.remote && m.binome_id === bi.id && m.author_id !== currentUserId()) : [];
    const lastPartnerMood = partnerMoods.length ? partnerMoods[partnerMoods.length - 1] : null;
    card.innerHTML =
      '<h2>' + esc(bi.prenom) + ' <span class="muted">(' + (bi.role === 'aidant' ? 'mon aidant' : 'personne que j\'aide') + ')</span></h2>' +
      (bi.paused ? '<p class="notice">Ce binôme est en pause : prenez le temps qu\'il faut, vous pourrez reprendre quand vous le souhaitez.</p>' : '') +
      (lastPartnerMood
        ? '<h3>Dernière humeur de ' + esc(bi.prenom) + '</h3><p>' + MOOD_STEPS[lastPartnerMood.level - 1].e + ' <strong>' + esc(MOOD_STEPS[lastPartnerMood.level - 1].w) + '</strong> (' + lastPartnerMood.level + '/10) · ' + esc(fmtDateTime(lastPartnerMood.ts)) + '</p>' +
          '<button type="button" class="btn btn-primary btn-small" data-action="go-mood">Voir l\'historique et soutenir</button>'
        : '') +
      (bi.remote && bi.myRole === 'aidant' && S.partnerFiche && S.partnerFiche.prenom === bi.prenom
        ? '<h3>Fiche incident de ' + esc(bi.prenom) + ' (parties partagées)</h3>' +
          (Object.keys(S.partnerFiche.sections).length
            ? FICHE_SECTIONS.filter(([k]) => S.partnerFiche.sections[k]).map(([k, label]) => '<p><strong>' + esc(label) + ' :</strong><br>' + esc(S.partnerFiche.sections[k]) + '</p>').join('')
            : '<p class="muted">' + esc(bi.prenom) + ' n\'a pas encore partagé de partie de sa fiche.</p>')
        : '') +
      (bi.remote && bi.myRole === 'aidant' && (S.partnerMeds || []).filter((m) => m.binome_id === bi.id).length
        ? '<h3>Traitements de ' + esc(bi.prenom) + ' (alerte douce)</h3>' +
          S.partnerMeds.filter((m) => m.binome_id === bi.id).map((m) => {
            const doneSlots = m.today.filter((d) => d.status === 'pris').map((d) => d.slot);
            const missing = m.times.filter((t) => !doneSlots.includes(t));
            return '<p><strong>' + esc(m.name) + '</strong>' + (m.dose ? ' — ' + esc(m.dose) : '') + ' · heures : ' + esc(m.times.join(', ')) +
              (missing.length ? '<br>⏳ Pas encore noté aujourd\'hui : ' + esc(missing.join(', ')) : '<br>✅ Toutes les prises du jour sont notées.') + '</p>';
          }).join('')
        : '') +
      '<h3>Notre contrat</h3>' +
      '<label class="field"><span>Ce qu\'on se promet (fréquence, horaires, mot de pause…)</span><textarea rows="3" data-contract>' + esc(bi.contract || '') + '</textarea></label>' +
      '<button type="button" class="btn btn-ghost btn-small" data-save-contract>Enregistrer le contrat</button>' +
      '<h3>Boussole d\'énergie de l\'aidant</h3><p class="muted">Comment va l\'énergie de l\'aidant aujourd\'hui ?</p>' +
      '<div class="energy" role="group" aria-label="Niveau d\'énergie de 1 à 5">' +
      energyLabels.map((e, i) => '<button type="button" data-energy="' + (i + 1) + '" aria-pressed="' + (bi.energy === i + 1) + '" aria-label="Énergie ' + (i + 1) + ' sur 5">' + e + '</button>').join('') +
      '</div>' +
      (bi.remote ? '<div class="row"><button type="button" class="btn btn-ghost btn-small" data-pause>' + (bi.paused ? 'Reprendre le binôme' : 'Mettre le binôme en pause') + '</button></div>' : '') +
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
        b.addEventListener('click', async () => {
          h.done = true; save(); renderApp();
          if (h.remote && isRemoteEnabled()) {
            try {
              await apiFetch('/rest/v1/help_requests?id=eq.' + encodeURIComponent(h.id), {
                method: 'PATCH', prefer: 'return=representation', body: { resolved_at: new Date().toISOString() }
              });
            } catch (e) {
              if (e && e.code === 'NETWORK') queueOutbox({ kind: 'help_patch', method: 'PATCH', path: '/rest/v1/help_requests?id=eq.' + encodeURIComponent(h.id), prefer: 'return=representation', body: { resolved_at: new Date().toISOString() } });
            }
          }
        });
        li.appendChild(document.createElement('br')); li.appendChild(b);
      }
      helps.appendChild(li);
    });
    $('[data-save-contract]', card).addEventListener('click', async () => {
      bi.contract = $('[data-contract]', card).value.trim(); save();
      if (bi.remote && isRemoteEnabled()) {
        try {
          await patchBinome(bi.id, { contract: { texte: bi.contract } });
          announce('Contrat enregistré et partagé avec ' + bi.prenom + '.');
        } catch (e) {
          announce(e && e.message ? e.message : 'Le contrat est gardé sur ce téléphone, mais n\'a pas pu partir. Réessaie dans un moment.');
        }
        return;
      }
      announce('Contrat enregistré.');
    });
    $$('[data-energy]', card).forEach((b) => b.addEventListener('click', async () => {
      bi.energy = Number(b.dataset.energy); save(); renderApp();
      if (bi.remote && isRemoteEnabled()) {
        try { await patchBinome(bi.id, { energy: bi.energy }); }
        catch (e) { announce(e && e.message ? e.message : 'L\'énergie est gardée ici, mais n\'a pas pu partir.'); }
      }
    }));
    const pauseBtn = $('[data-pause]', card);
    if (pauseBtn) pauseBtn.addEventListener('click', async () => {
      const next = !bi.paused;
      bi.paused = next; save(); renderApp();
      try {
        await patchBinome(bi.id, { paused: next });
        announce(next ? 'Binôme mis en pause, en douceur.' : 'Binôme repris. Bon retour à vous deux.');
      } catch (e) {
        announce(e && e.message ? e.message : 'La pause est notée ici, mais n\'a pas pu partir.');
      }
    });
    $('[data-help-add]', card).addEventListener('click', async () => {
      const input = $('[data-help-input]', card);
      const text = input.value.trim();
      if (!text) return;
      if (bi.remote && isRemoteEnabled()) {
        try {
          const rows = await apiFetch('/rest/v1/help_requests', {
            method: 'POST', prefer: 'return=representation',
            body: { binome_id: bi.id, author_id: currentUserId(), message: text }
          });
          const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
          bi.helps.push(row
            ? { id: row.id, remote: true, text: row.message, ts: new Date(row.created_at).getTime(), done: false, author_id: row.author_id }
            : { id: uid(), text, ts: Date.now(), done: false });
          save(); renderApp();
          announce('Demande envoyée à ' + bi.prenom + '.');
          return;
        } catch (e) {
          if (e && e.code === 'NETWORK') {
            bi.helps.push({ id: uid(), text, ts: Date.now(), done: false });
            queueOutbox({ kind: 'help', method: 'POST', path: '/rest/v1/help_requests', prefer: 'return=representation', body: { binome_id: bi.id, author_id: currentUserId(), message: text } });
            save(); renderApp();
            announce('Pas de connexion : ta demande est gardée ici et partira dès que le réseau reviendra.');
            return;
          }
          announce(e && e.message ? e.message : 'La demande n\'a pas pu partir. Réessaie dans un moment.');
          return;
        }
      }
      bi.helps.push({ id: uid(), text, ts: Date.now(), done: false });
      save(); renderApp();
    });
    $('[data-bi-del]', card).addEventListener('click', async () => {
      if (bi.remote && isRemoteEnabled()) {
        try {
          await apiFetch('/rest/v1/binome_members?binome_id=eq.' + encodeURIComponent(bi.id) + '&user_id=eq.' + encodeURIComponent(currentUserId()), { method: 'DELETE' });
        } catch (e) {
          announce(e && e.message ? e.message : 'Le binôme n\'a pas pu être retiré côté serveur. Réessaie dans un moment.');
          return;
        }
      }
      S.binomes = S.binomes.filter((x) => x.id !== bi.id); save(); renderApp();
      announce('Binôme retiré.');
    });
    box.appendChild(card);
  });
  if (!remote) {
    $('#bi-add', view).addEventListener('click', () => {
      const prenom = $('#bi-prenom', view).value.trim();
      if (!prenom) { announce('Indique le prénom de l\'autre personne.'); return; }
      S.binomes.push({ id: uid(), prenom, role: $('#bi-role', view).value, contract: '', energy: 3, helps: [] });
      save(); renderApp();
    });
  }
  bindCommon(view);
}
async function loadMyInvitations(view) {
  const list = $('#inv-list', view);
  if (!list) return;
  try {
    const rows = await apiFetch('/rest/v1/invitations?inviter_id=eq.' + encodeURIComponent(currentUserId()) + '&accepted_at=is.null&revoked=eq.false&order=created_at.desc');
    const pending = (Array.isArray(rows) ? rows : []).filter((r) => new Date(r.expires_at).getTime() > Date.now());
    list.innerHTML = pending.length ? '' : '<li class="muted">Aucune invitation en attente.</li>';
    pending.forEach((inv) => {
      const li = document.createElement('li');
      li.innerHTML = '<strong>' + esc(inv.code.slice(0, 4) + ' ' + inv.code.slice(4)) + '</strong> — pour ' +
        (inv.invited_role === 'aidant' ? 'mon aidant' : 'la personne que j\'aide') +
        ' <span class="muted">· valable jusqu\'au ' + esc(fmtDateTime(new Date(inv.expires_at).getTime())) + '</span>';
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost btn-small'; b.textContent = 'Révoquer';
      b.addEventListener('click', async () => {
        try {
          await apiFetch('/rest/v1/invitations?id=eq.' + encodeURIComponent(inv.id), {
            method: 'PATCH', prefer: 'return=representation', body: { revoked: true }
          });
          announce('Invitation révoquée : ce code ne fonctionnera plus.');
          loadMyInvitations(view);
        } catch (e) {
          announce(e && e.message ? e.message : 'La révocation n\'a pas pu aboutir. Réessaie dans un moment.');
        }
      });
      li.appendChild(document.createElement('br')); li.appendChild(b);
      list.appendChild(li);
    });
  } catch (e) {
    list.innerHTML = '<li class="muted">Les invitations en attente n\'ont pas pu être chargées pour l\'instant.</li>';
  }
}

/* ============ Vue Communauté ============ */
const CIRCLES = [
  'Dépression', 'Anxiété', 'Trouble bipolaire', 'Borderline', 'TDI et dissociation',
  'ATDS', 'TDAH', 'Autisme', 'Troubles du comportement alimentaire', 'Deuil',
  'Aidants', 'Jeunes adultes', 'Reconstruction après un choc'
];
const CIRCLE_DESCRIPTIONS = {
  'Dépression': 'Pour les jours où tout pèse, et pour se soutenir sans se juger.',
  'Anxiété': 'Partager ce qui apaise quand l\'inquiétude prend toute la place.',
  'Trouble bipolaire': 'Vivre avec les hauts et les bas, et se comprendre entre pairs.',
  'Borderline': 'Émotions intenses, relations, peur de l\'abandon : on en parle ici.',
  'TDI et dissociation': 'Parties, trous de mémoire, ancrage : un espace qui comprend.',
  'ATDS': 'Autre trouble dissociatif spécifié : vécu partagé et soutien.',
  'TDAH': 'Attention, organisation, épuisement : astuces et entraide.',
  'Autisme': 'Sensoriel, social, fatigue : échanger entre personnes concernées.',
  'Troubles du comportement alimentaire': 'Un espace doux, sans chiffres ni conseils médicaux.',
  'Deuil': 'Perdre quelqu\'un, avancer à son rythme, ne pas rester seule.',
  'Aidants': 'Pour celles et ceux qui accompagnent : souffler et se soutenir.',
  'Jeunes adultes': 'Entrer dans la vie adulte avec ses fragilités, entre pairs.',
  'Reconstruction après un choc': 'Après un événement qui a tout bousculé, se reconstruire doucement.'
};
function viewCommunaute(view) {
  view.innerHTML =
    '<h1>Communauté</h1><p class="screen-sub">Des cercles par vécu partagé, chacun avec son forum de discussion, et un fil doux où l\'on se soutient par des mots, pas par des likes.</p>' +
    (isRemoteEnabled() && loadSession()
      ? '<p class="notice">La communauté est partagée entre les téléphones : les mots que tu déposes ici seront lus par les autres membres connectés. Dans chaque cercle, le forum n\'est visible que par ses membres. Reste douce et bienveillante, comme toujours.</p>'
      : '<p class="notice">Sur cette version PWA, la communauté reste sur ce téléphone : tes mots et tes cercles ne partent pas sur un serveur pour l\'instant. Les forums des cercles s\'ouvriront une fois connectée à ton compte.</p>') +
    '<div class="card"><h2>Les forums des cercles</h2>' +
    '<p class="muted">Chaque cercle est un forum de discussion entre personnes qui vivent la même chose. Touche « Rejoindre le cercle » et tu entres directement dans son forum.</p>' +
    '<ul class="list forum-index" id="circles"></ul></div>' +
    '<div class="card"><h2>Le fil doux</h2>' +
    '<label class="field"><span>Déposer un mot</span><textarea id="fil-text" rows="3" placeholder="Un mot pour la communauté…"></textarea></label>' +
    '<button type="button" class="btn btn-primary btn-big" id="fil-add">Déposer mon mot</button>' +
    '<ul class="list" id="fil-list"></ul></div>';
  const circles = $('#circles', view);
  const canForum = isRemoteEnabled() && !!loadSession();
  if (canForum && S.circlesJoined.length &&
      (!forumIndexStats || Date.now() - forumIndexStatsAt > 60000)) {
    loadForumIndexStats();
  }
  CIRCLES.forEach((name) => {
    const joined = S.circlesJoined.includes(name);
    const li = document.createElement('li');
    li.className = 'forum-section' + (joined ? ' forum-section-joined' : '');
    let statsHtml = '';
    if (joined && canForum) {
      const cid = S.circleIds && S.circleIds[name];
      const st = (forumIndexStats && cid) ? forumIndexStats[cid] : null;
      if (st) {
        statsHtml = '<p class="forum-stats">' +
          st.topics + ' discussion' + (st.topics > 1 ? 's' : '') + ' · ' +
          st.messages + ' message' + (st.messages > 1 ? 's' : '') +
          (st.members ? ' · ' + st.members + ' membre' + (st.members > 1 ? 's' : '') : '') +
          (st.lastTs ? '<br>Dernier message ' + esc(fmtRelative(st.lastTs)) : '<br>Aucun message pour l\'instant') +
          '</p>';
      } else {
        statsHtml = '<p class="forum-stats muted">Chargement du forum…</p>';
      }
    }
    li.innerHTML =
      '<p class="forum-section-name">💬 ' + esc(name) +
      (joined ? ' <span class="forum-badge">Membre</span>' : '') + '</p>' +
      '<p class="muted forum-section-desc">' + esc(CIRCLE_DESCRIPTIONS[name] || '') + '</p>' +
      statsHtml;
    const b = document.createElement('button');
    b.type = 'button';
    if (joined && canForum) {
      b.className = 'btn btn-primary btn-small';
      b.textContent = 'Entrer dans le forum';
      b.addEventListener('click', (e) => { e.stopPropagation(); openForumCircle(name); });
      li.addEventListener('click', () => openForumCircle(name));
      li.setAttribute('role', 'button');
      li.setAttribute('tabindex', '0');
      li.setAttribute('aria-label', 'Entrer dans le forum du cercle ' + name);
      li.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openForumCircle(name); }
      });
    } else if (joined) {
      b.className = 'btn btn-ghost btn-small';
      b.textContent = 'Quitter le cercle';
      b.addEventListener('click', () => leaveCircle(name));
    } else {
      b.className = 'btn btn-primary btn-small';
      b.textContent = 'Rejoindre le cercle';
      b.setAttribute('aria-label', 'Rejoindre le cercle ' + name + ' et entrer dans son forum');
      b.addEventListener('click', () => joinCircleAndEnter(name));
    }
    li.appendChild(b);
    circles.appendChild(li);
  });
  const fil = $('#fil-list', view);
  const posts = S.filDoux.slice().reverse();
  fil.innerHTML = posts.length ? '' : '<li class="muted">Aucun mot déposé pour l\'instant. Le premier peut être le tien.</li>';
  posts.forEach((post) => {
    const li = document.createElement('li');
    li.innerHTML = '<p>' + esc(post.text) + '</p><p class="muted">' + (post.authorName ? esc(post.authorName) + ' · ' : '') + esc(fmtDateTime(post.ts)) + '</p>';
    const row = document.createElement('div'); row.className = 'row';
    [['la', 'Je suis là'], ['crois', 'Je te crois'], ['courage', 'Courage']].forEach(([key, label]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn btn-ghost btn-small';
      const mine = post.mySupports && post.mySupports.includes(key);
      b.textContent = label + (post.supports[key] ? ' (' + post.supports[key] + ')' : '') + (mine ? ' ✓' : '');
      b.setAttribute('aria-pressed', mine ? 'true' : 'false');
      b.addEventListener('click', async () => {
        if (post.remote && isRemoteEnabled() && loadSession()) {
          try {
            if (mine) {
              await apiFetch('/rest/v1/post_supports?post_id=eq.' + encodeURIComponent(post.id) + '&author_id=eq.' + encodeURIComponent(currentUserId()) + '&kind=eq.' + key, { method: 'DELETE' });
              post.supports[key] = Math.max(0, post.supports[key] - 1);
              post.mySupports = post.mySupports.filter((k) => k !== key);
            } else {
              await apiFetch('/rest/v1/post_supports', { method: 'POST', prefer: 'return=representation', body: { post_id: post.id, author_id: currentUserId(), kind: key } });
              post.supports[key]++; post.mySupports = (post.mySupports || []).concat(key);
            }
            save(); renderApp();
          } catch (e) { announce(e && e.message ? e.message : 'Le soutien n\'a pas pu partir. Réessaie dans un moment.'); }
        } else { post.supports[key]++; save(); renderApp(); }
      });
      row.appendChild(b);
    });
    li.appendChild(row);
    fil.appendChild(li);
  });
  $('#fil-add', view).addEventListener('click', async () => {
    const text = $('#fil-text', view).value.trim();
    if (!text) return;
    const post = { id: uid(), text, ts: Date.now(), supports: { la: 0, crois: 0, courage: 0 }, mySupports: [], authorName: (S.profile && S.profile.display_name) || '' };
    S.filDoux.push(post);
    save(); renderApp();
    if (isRemoteEnabled() && loadSession()) {
      try {
        const rows = await apiFetch('/rest/v1/posts', { method: 'POST', prefer: 'return=representation', body: { author_id: currentUserId(), body: text } });
        if (Array.isArray(rows) && rows[0]) { post.id = rows[0].id; post.remote = true; post.author_id = currentUserId(); save(); renderApp(); }
      } catch (e) {
        if (e && e.code === 'NETWORK') {
          queueOutbox({ kind: 'post', localId: post.id, method: 'POST', path: '/rest/v1/posts', prefer: 'return=representation', body: { author_id: currentUserId(), body: text } });
          announce('Ton mot est gardé sur ce téléphone : il partira dès que le réseau reviendra.');
        } else announce(e && e.message ? e.message : 'Ton mot n\'a pas pu partir. Réessaie dans un moment.');
      }
    }
  });
  bindCommon(view);
}

/* ============ Forums des cercles ============
   Chaque cercle a son forum de discussion, visible uniquement par ses
   membres (règles RLS côté serveur). Soutiens nommés comme le fil doux,
   aucun like. Charte douce en haut de chaque cercle ; signalement sur
   chaque message ; 3 signalements masquent le message automatiquement. */
const FORUM_CHARTE = 'Ici on s\'écoute, on ne juge pas, et on ne donne pas de conseils médicaux. ' +
  'Ce qui se dit dans le cercle reste entre ses membres. En cas d\'urgence, appelle le 3114, le 15 ou le 112.';
let forumCircleName = '';
let forumCircleId = null;
let forumTopics = null; // null = en cours de chargement
let forumTopicsError = '';
let forumSearch = '';
let forumNewOpen = false;
let forumDraftTitle = '';
let forumDraftBody = '';
let forumTopic = null;
let forumMessages = null;
let forumMessagesError = '';
let forumDraftReply = '';
const forumReported = {}; // messageId -> true (signalé pendant cette session)
let forumMemberCount = null;
let forumIndexStats = null; // circleId -> {topics, messages, members, lastTs}
let forumIndexStatsAt = 0;
let forumIndexLoading = false;

async function ensureCircleIds() {
  if (S.circleIds && Object.keys(S.circleIds).length) return;
  const circles = await apiFetch('/rest/v1/circles?select=id,name&order=name.asc');
  S.circleIds = {};
  (Array.isArray(circles) ? circles : []).forEach((c) => { S.circleIds[c.name] = c.id; });
  save();
}
/* Statistiques de l'index des forums, pour les cercles rejoints seulement :
   le contenu des forums non rejoints n'est jamais demandé ni révélé. */
async function loadForumIndexStats() {
  if (forumIndexLoading) return;
  forumIndexLoading = true;
  try {
    await ensureCircleIds();
    const joinedIds = S.circlesJoined.map((n) => S.circleIds[n]).filter(Boolean);
    const stats = {};
    if (joinedIds.length) {
      const inList = '(' + joinedIds.join(',') + ')';
      const topics = await apiFetch('/rest/v1/forum_topics?circle_id=in.' + inList +
        '&select=id,circle_id,last_activity_at&limit=500');
      const list = Array.isArray(topics) ? topics : [];
      const topicCircle = {};
      list.forEach((t) => {
        topicCircle[t.id] = t.circle_id;
        if (!stats[t.circle_id]) stats[t.circle_id] = { topics: 0, messages: 0, members: 0, lastTs: 0 };
        stats[t.circle_id].topics++;
        const ts = new Date(t.last_activity_at).getTime();
        if (ts > stats[t.circle_id].lastTs) stats[t.circle_id].lastTs = ts;
      });
      if (list.length) {
        try {
          const msgs = await apiFetch('/rest/v1/forum_messages?topic_id=in.(' +
            list.map((t) => t.id).join(',') + ')&select=topic_id&limit=2000');
          (Array.isArray(msgs) ? msgs : []).forEach((m) => {
            const cid = topicCircle[m.topic_id];
            if (cid && stats[cid]) stats[cid].messages++;
          });
        } catch (e) { /* compteurs facultatifs */ }
      }
      try {
        const members = await apiFetch('/rest/v1/circle_members?circle_id=in.' + inList +
          '&select=circle_id&limit=2000');
        (Array.isArray(members) ? members : []).forEach((m) => {
          if (!stats[m.circle_id]) stats[m.circle_id] = { topics: 0, messages: 0, members: 0, lastTs: 0 };
          stats[m.circle_id].members++;
        });
      } catch (e) { /* compteurs facultatifs */ }
    }
    forumIndexStats = stats;
    forumIndexStatsAt = Date.now();
  } catch (e) {
    forumIndexStats = {};
    forumIndexStatsAt = Date.now();
  }
  forumIndexLoading = false;
  if (!currentView && currentTab === 'communaute') renderApp();
}
/* « Rejoindre le cercle » : adhésion + entrée immédiate dans le forum. */
async function joinCircleAndEnter(name) {
  if (!S.circlesJoined.includes(name)) {
    S.circlesJoined = S.circlesJoined.concat(name);
    save();
  }
  if (isRemoteEnabled() && loadSession()) {
    try {
      await ensureCircleIds();
      const cid = S.circleIds && S.circleIds[name];
      if (cid) {
        await apiFetch('/rest/v1/circle_members', {
          method: 'POST', prefer: 'return=representation',
          body: { circle_id: cid, user_id: currentUserId() }
        });
      }
    } catch (e) {
      if (e && e.status === 409) { /* déjà membre côté serveur : parfait */ }
      else if (e && e.code === 'NETWORK') {
        const cid = S.circleIds && S.circleIds[name];
        if (cid) queueOutbox({ kind: 'circle', method: 'POST', path: '/rest/v1/circle_members', prefer: 'return=representation', body: { circle_id: cid, user_id: currentUserId() } });
        announce('Pas de connexion : ton adhésion au cercle ' + name + ' partira dès que le réseau reviendra.');
        renderApp();
        return;
      } else {
        announce(e && e.message ? e.message : 'L\'adhésion n\'a pas pu aboutir. Réessaie dans un moment.');
        renderApp();
        return;
      }
    }
    forumIndexStats = null;
    openForumCircle(name);
    announce('Bienvenue dans le forum du cercle ' + name + '.');
  } else {
    announce('Tu as rejoint le cercle ' + name + '. Son forum s\'ouvrira une fois connectée à ton compte.');
    renderApp();
  }
}
async function leaveCircle(name) {
  S.circlesJoined = S.circlesJoined.filter((c) => c !== name);
  save();
  forumIndexStats = null;
  const cid = S.circleIds && S.circleIds[name];
  if (cid && isRemoteEnabled() && loadSession()) {
    try {
      await apiFetch('/rest/v1/circle_members?circle_id=eq.' + encodeURIComponent(cid) +
        '&user_id=eq.' + encodeURIComponent(currentUserId()), { method: 'DELETE' });
    } catch (e) {
      if (e && e.code === 'NETWORK') {
        queueOutbox({ kind: 'circle', method: 'DELETE', path: '/rest/v1/circle_members?circle_id=eq.' + encodeURIComponent(cid) + '&user_id=eq.' + encodeURIComponent(currentUserId()), prefer: 'return=representation' });
      }
    }
  }
  announce('Tu as quitté le cercle ' + name + '. Tu pourras le rejoindre à nouveau quand tu voudras.');
  currentView = null;
  renderApp();
}
function forumBreadcrumb(topicTitle) {
  let html = '<nav class="forum-breadcrumb" aria-label="Fil d\'Ariane">' +
    '<button type="button" class="forum-crumb" id="crumb-communaute">Communauté</button>' +
    '<span aria-hidden="true"> › </span>' +
    (topicTitle
      ? '<button type="button" class="forum-crumb" id="crumb-circle">' + esc(forumCircleName) + '</button>' +
        '<span aria-hidden="true"> › </span><span aria-current="page">' + esc(topicTitle) + '</span>'
      : '<span aria-current="page">' + esc(forumCircleName) + '</span>') +
    '</nav>';
  return html;
}
function bindBreadcrumb(view) {
  const c = $('#crumb-communaute', view);
  if (c) c.addEventListener('click', () => { currentView = null; forumTopic = null; renderApp(); });
  const k = $('#crumb-circle', view);
  if (k) k.addEventListener('click', () => {
    forumTopic = null;
    openView(viewForumCircle);
    loadForumTopics();
  });
}
const AVATAR_COLORS = ['#fde68a', '#bbf7d0', '#bfdbfe', '#fbcfe8', '#ddd6fe', '#fed7aa', '#a7f3d0', '#fecaca'];
function avatarHtml(name) {
  const initial = name ? name.trim().charAt(0).toUpperCase() : '?';
  let hash = 0;
  const str = name || '?';
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  const bg = AVATAR_COLORS[hash % AVATAR_COLORS.length];
  return '<span class="forum-avatar" aria-hidden="true" style="background:' + bg + '">' + esc(initial) + '</span>';
}

function forumNames(ids) {
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  if (!uniq.length) return Promise.resolve({});
  return apiFetch('/rest/v1/rpc/get_display_names', { method: 'POST', body: { p_ids: uniq } })
    .then((names) => {
      const byId = {};
      (Array.isArray(names) ? names : []).forEach((n) => { byId[n.id] = n.display_name; });
      return byId;
    })
    .catch(() => ({}));
}
function firstName(full) {
  return full ? String(full).trim().split(/\s+/)[0] : '';
}
/* Bouton en deux temps : premier toucher arme, second confirme. */
function armConfirm(btn, armedLabel, fn) {
  let armed = false;
  const original = btn.textContent;
  btn.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      btn.textContent = armedLabel;
      setTimeout(() => { armed = false; btn.textContent = original; }, 4000);
      return;
    }
    fn();
  });
}
function openForumCircle(name) {
  forumCircleName = name;
  forumCircleId = (S.circleIds && S.circleIds[name]) || null;
  forumTopics = null; forumTopicsError = ''; forumSearch = '';
  forumNewOpen = false; forumDraftTitle = ''; forumDraftBody = '';
  forumTopic = null; forumMemberCount = null;
  openView(viewForumCircle);
  loadForumTopics();
}
async function loadForumTopics() {
  try {
    if (!forumCircleId) {
      await ensureCircleIds();
      forumCircleId = S.circleIds[forumCircleName] || null;
    }
    if (!forumCircleId) throw new Error('Cercle introuvable.');
    try {
      const members = await apiFetch('/rest/v1/circle_members?circle_id=eq.' +
        encodeURIComponent(forumCircleId) + '&select=user_id&limit=2000');
      forumMemberCount = Array.isArray(members) ? members.length : null;
    } catch (e) { forumMemberCount = null; }
    const topics = await apiFetch('/rest/v1/forum_topics?circle_id=eq.' + encodeURIComponent(forumCircleId) +
      '&select=id,author_id,title,created_at,last_activity_at&order=last_activity_at.desc&limit=100');
    const list = Array.isArray(topics) ? topics : [];
    const counts = {};
    const lastAuthor = {};
    if (list.length) {
      try {
        const msgs = await apiFetch('/rest/v1/forum_messages?topic_id=in.(' + list.map((t) => t.id).join(',') +
          ')&select=topic_id,author_id,created_at&order=created_at.desc&limit=2000');
        (Array.isArray(msgs) ? msgs : []).forEach((m) => {
          counts[m.topic_id] = (counts[m.topic_id] || 0) + 1;
          if (!lastAuthor[m.topic_id]) lastAuthor[m.topic_id] = m.author_id;
        });
      } catch (e) { /* compteurs facultatifs */ }
    }
    const names = await forumNames(
      list.map((t) => t.author_id).concat(Object.values(lastAuthor)));
    forumTopics = list.map((t) => ({
      id: t.id, title: t.title, author_id: t.author_id,
      authorName: firstName(names[t.author_id]),
      lastAuthorName: firstName(names[lastAuthor[t.id]]),
      createdTs: new Date(t.created_at).getTime(),
      lastTs: new Date(t.last_activity_at).getTime(),
      replies: Math.max(0, (counts[t.id] || 1) - 1)
    }));
    forumTopicsError = '';
  } catch (e) {
    forumTopics = [];
    forumTopicsError = (e && e.code === 'NETWORK')
      ? 'Pas de réseau pour l\'instant : les discussions du cercle se chargeront dès que la connexion reviendra.'
      : 'Les discussions n\'ont pas pu être chargées. Réessaie dans un moment.';
  }
  if (currentView === viewForumCircle) renderApp();
}
function viewForumCircle(view) {
  const q = forumSearch.trim().toLowerCase();
  const topics = (forumTopics || []).filter((t) => !q || t.title.toLowerCase().includes(q));
  const totalMessages = (forumTopics || []).reduce((n, t) => n + t.replies + 1, 0);
  view.innerHTML =
    forumBreadcrumb(null) +
    '<div class="forum-header">' +
    '<h1>💬 Forum · ' + esc(forumCircleName) + '</h1>' +
    '<p class="screen-sub">' + esc(CIRCLE_DESCRIPTIONS[forumCircleName] || 'Les discussions entre membres du cercle.') + '</p>' +
    '<p class="forum-header-stats">' +
    (forumMemberCount != null ? forumMemberCount + ' membre' + (forumMemberCount > 1 ? 's' : '') + ' · ' : '') +
    (forumTopics ? forumTopics.length + ' discussion' + (forumTopics.length > 1 ? 's' : '') +
      ' · ' + totalMessages + ' message' + (totalMessages > 1 ? 's' : '') : 'Chargement…') +
    '</p></div>' +
    '<div class="card">' +
    '<button type="button" class="btn btn-primary btn-big" id="forum-new-toggle">' +
    (forumNewOpen ? 'Fermer le formulaire' : '✏️ Nouvelle discussion') + '</button>' +
    (forumNewOpen
      ? '<label class="field"><span>Titre de la discussion</span>' +
        '<input type="text" id="forum-new-title" maxlength="120" placeholder="De quoi veux-tu parler ?" value="' + esc(forumDraftTitle) + '"></label>' +
        '<label class="field"><span>Ton premier message</span>' +
        '<textarea id="forum-new-body" rows="4" maxlength="2000" placeholder="Écris doucement, à ton rythme…">' + esc(forumDraftBody) + '</textarea></label>' +
        '<button type="button" class="btn btn-primary btn-big" id="forum-new-send">Publier la discussion</button>' +
        '<p class="muted" id="forum-new-msg" role="status"></p>'
      : '') +
    '<label class="field"><span>Rechercher une discussion</span>' +
    '<input type="search" id="forum-search" placeholder="Un mot du titre…" value="' + esc(forumSearch) + '"></label>' +
    '</div>' +
    '<div class="card"><h2>Sujets du forum</h2><ul class="list forum-topics" id="forum-topics"></ul></div>' +
    '<div class="card"><button type="button" class="btn btn-ghost" id="forum-leave">Quitter le cercle ' +
    esc(forumCircleName) + '</button>' +
    '<p class="muted">Tu ne verras plus les discussions de ce forum, et tu pourras le rejoindre à nouveau quand tu voudras.</p></div>';
  bindBreadcrumb(view);
  const list = $('#forum-topics', view);
  if (!q) {
    const pin = document.createElement('li');
    pin.className = 'forum-topic forum-topic-pinned';
    pin.innerHTML = '<p class="forum-topic-title">📌 Charte du cercle</p>' +
      '<p class="muted">' + esc(FORUM_CHARTE) + '</p>';
    list.appendChild(pin);
  }
  if (forumTopics === null) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'Chargement des discussions…';
    list.appendChild(li);
  } else if (forumTopicsError) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = forumTopicsError;
    list.appendChild(li);
  } else if (!topics.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = q
      ? 'Aucune discussion ne contient ce mot. Essaie un autre mot, ou lance la discussion.'
      : 'Aucune discussion pour l\'instant dans ce cercle. La première peut être la tienne.';
    list.appendChild(li);
  } else {
    topics.forEach((t) => {
      const li = document.createElement('li');
      li.className = 'forum-topic';
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'forum-topic-row';
      row.setAttribute('aria-label', 'Ouvrir la discussion : ' + t.title);
      row.innerHTML =
        '<span class="forum-topic-main">' +
        '<span class="forum-topic-title">' + esc(t.title) + '</span>' +
        '<span class="forum-topic-meta">' +
        (t.authorName ? 'par ' + esc(t.authorName) + ' · ' : '') +
        'ouvert ' + esc(fmtRelative(t.createdTs)) + '</span>' +
        '<span class="forum-topic-meta">Dernière réponse ' +
        (t.lastAuthorName ? 'par ' + esc(t.lastAuthorName) + ' · ' : '') +
        esc(fmtRelative(t.lastTs)) + '</span>' +
        '</span>' +
        '<span class="forum-topic-count"><strong>' + t.replies + '</strong>' +
        '<span>réponse' + (t.replies > 1 ? 's' : '') + '</span></span>';
      row.addEventListener('click', () => openForumTopic(t));
      li.appendChild(row);
      if (t.author_id === currentUserId()) {
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'btn btn-ghost btn-small';
        del.textContent = 'Supprimer ma discussion';
        armConfirm(del, 'Confirmer la suppression ?', async () => {
          try {
            await apiFetch('/rest/v1/forum_topics?id=eq.' + encodeURIComponent(t.id), { method: 'DELETE' });
            announce('Ta discussion a été supprimée.');
            forumTopics = null; forumIndexStats = null; renderApp(); loadForumTopics();
          } catch (e) { announce(e && e.message ? e.message : 'La suppression n\'a pas pu aboutir. Réessaie dans un moment.'); }
        });
        li.appendChild(del);
      }
      list.appendChild(li);
    });
  }
  const search = $('#forum-search', view);
  search.addEventListener('input', () => { forumSearch = search.value; });
  search.addEventListener('change', () => renderApp());
  $('#forum-new-toggle', view).addEventListener('click', () => {
    forumNewOpen = !forumNewOpen;
    renderApp();
  });
  const leaveBtn = $('#forum-leave', view);
  armConfirm(leaveBtn, 'Confirmer : quitter le cercle ?', () => leaveCircle(forumCircleName));
  if (forumNewOpen) {
    const titleEl = $('#forum-new-title', view);
    const bodyEl = $('#forum-new-body', view);
    titleEl.addEventListener('input', () => { forumDraftTitle = titleEl.value; });
    bodyEl.addEventListener('input', () => { forumDraftBody = bodyEl.value; });
    $('#forum-new-send', view).addEventListener('click', async () => {
      const title = titleEl.value.trim();
      const body = bodyEl.value.trim();
      const msg = $('#forum-new-msg', view);
      if (!title) { msg.textContent = 'Donne un titre à ta discussion.'; return; }
      if (!body) { msg.textContent = 'Écris ton premier message.'; return; }
      msg.textContent = 'Publication en cours…';
      try {
        const rows = await apiFetch('/rest/v1/forum_topics', {
          method: 'POST', prefer: 'return=representation',
          body: { circle_id: forumCircleId, author_id: currentUserId(), title }
        });
        const topic = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!topic) throw new Error('La discussion n\'a pas pu être créée.');
        try {
          await apiFetch('/rest/v1/forum_messages', {
            method: 'POST', prefer: 'return=representation',
            body: { topic_id: topic.id, author_id: currentUserId(), body }
          });
        } catch (e2) {
          try { await apiFetch('/rest/v1/forum_topics?id=eq.' + encodeURIComponent(topic.id), { method: 'DELETE' }); } catch (e3) { /* rien */ }
          throw e2;
        }
        forumDraftTitle = ''; forumDraftBody = ''; forumNewOpen = false;
        forumIndexStats = null;
        announce('Ta discussion est publiée dans le cercle ' + forumCircleName + '.');
        openForumTopic({
          id: topic.id, title, author_id: currentUserId(),
          authorName: firstName(S.profile && S.profile.display_name),
          createdTs: Date.now(), lastTs: Date.now(), replies: 0
        });
      } catch (e) {
        msg.textContent = (e && e.code === 'NETWORK')
          ? 'Pas de réseau pour l\'instant : ton texte est gardé ici, réessaie dès que la connexion revient.'
          : (e && e.message ? e.message : 'La publication n\'a pas pu aboutir. Réessaie dans un moment.');
      }
    });
  }
  bindCommon(view);
}
function openForumTopic(topic) {
  forumTopic = topic;
  forumMessages = null; forumMessagesError = ''; forumDraftReply = '';
  openView(viewForumTopic);
  loadForumMessages();
}
async function loadForumMessages() {
  if (!forumTopic) return;
  const topicId = forumTopic.id;
  try {
    const rows = await apiFetch('/rest/v1/forum_messages?topic_id=eq.' + encodeURIComponent(topicId) +
      '&select=id,author_id,body,hidden,created_at&order=created_at.asc&limit=200');
    const list = Array.isArray(rows) ? rows : [];
    const supports = {};
    if (list.length) {
      try {
        const sup = await apiFetch('/rest/v1/forum_message_supports?message_id=in.(' +
          list.map((m) => m.id).join(',') + ')&select=message_id,author_id,kind');
        (Array.isArray(sup) ? sup : []).forEach((s) => {
          if (!supports[s.message_id]) supports[s.message_id] = { counts: { la: 0, crois: 0, courage: 0 }, mine: [] };
          if (supports[s.message_id].counts[s.kind] != null) supports[s.message_id].counts[s.kind]++;
          if (s.author_id === currentUserId()) supports[s.message_id].mine.push(s.kind);
        });
      } catch (e) { /* soutiens facultatifs */ }
    }
    const names = await forumNames(list.map((m) => m.author_id));
    if (!forumTopic || forumTopic.id !== topicId) return;
    forumMessages = list.map((m) => ({
      id: m.id, author_id: m.author_id, body: m.body, hidden: !!m.hidden,
      ts: new Date(m.created_at).getTime(),
      authorName: firstName(names[m.author_id]),
      supports: (supports[m.id] && supports[m.id].counts) || { la: 0, crois: 0, courage: 0 },
      mySupports: (supports[m.id] && supports[m.id].mine) || []
    }));
    forumMessagesError = '';
  } catch (e) {
    if (!forumTopic || forumTopic.id !== topicId) return;
    forumMessages = [];
    forumMessagesError = (e && e.code === 'NETWORK')
      ? 'Pas de réseau pour l\'instant : la discussion se chargera dès que la connexion reviendra.'
      : 'La discussion n\'a pas pu être chargée. Réessaie dans un moment.';
  }
  if (currentView === viewForumTopic) renderApp();
}
function viewForumTopic(view) {
  const t = forumTopic || { title: '', author_id: null };
  view.innerHTML =
    forumBreadcrumb(t.title) +
    '<h1>' + esc(t.title) + '</h1>' +
    '<p class="screen-sub">Discussion du forum ' + esc(forumCircleName) +
    (t.authorName ? ', ouverte par ' + esc(t.authorName) : '') +
    (t.createdTs ? ' · ' + esc(fmtRelative(t.createdTs)) : '') + '</p>' +
    '<div class="card"><ul class="list" id="forum-messages"></ul></div>' +
    '<div class="card"><label class="field"><span>Répondre à la discussion</span>' +
    '<textarea id="forum-reply" rows="3" maxlength="2000" placeholder="Ta réponse, en douceur…">' + esc(forumDraftReply) + '</textarea></label>' +
    '<button type="button" class="btn btn-primary btn-big" id="forum-reply-send">Envoyer ma réponse</button>' +
    '<p class="muted" id="forum-reply-msg" role="status"></p></div>' +
    (t.author_id === currentUserId()
      ? '<div class="card"><button type="button" class="btn btn-ghost" id="forum-topic-delete">Supprimer ma discussion</button></div>'
      : '');
  const list = $('#forum-messages', view);
  if (forumMessages === null) {
    list.innerHTML = '<li class="muted">Chargement de la discussion…</li>';
  } else if (forumMessagesError) {
    list.innerHTML = '<li class="muted">' + esc(forumMessagesError) + '</li>';
  } else if (!forumMessages.length) {
    list.innerHTML = '<li class="muted">Aucun message pour l\'instant.</li>';
  } else {
    forumMessages.forEach((m, idx) => {
      const li = document.createElement('li');
      li.className = 'forum-message' + (m.author_id === currentUserId() ? ' forum-message-mine' : '');
      if (m.hidden) {
        li.innerHTML = '<p class="muted"><em>Message masqué après signalements.</em></p>';
      } else {
        li.innerHTML =
          '<div class="forum-message-head">' + avatarHtml(m.authorName) +
          '<span class="forum-message-author">' + esc(m.authorName || 'Membre du cercle') +
          (m.author_id === currentUserId() ? ' (toi)' : '') + '</span>' +
          '<span class="muted forum-message-when">' + esc(fmtRelative(m.ts)) +
          (idx === 0 ? ' · message d\'ouverture' : '') + '</span></div>' +
          '<p class="forum-message-body">' + esc(m.body) + '</p>';
        const row = document.createElement('div'); row.className = 'row';
        [['la', 'Je suis là'], ['crois', 'Je te crois'], ['courage', 'Courage']].forEach(([key, label]) => {
          const b = document.createElement('button');
          b.type = 'button'; b.className = 'btn btn-ghost btn-small';
          const mine = m.mySupports.includes(key);
          b.textContent = label + (m.supports[key] ? ' (' + m.supports[key] + ')' : '') + (mine ? ' ✓' : '');
          b.setAttribute('aria-pressed', mine ? 'true' : 'false');
          b.addEventListener('click', async () => {
            try {
              if (mine) {
                await apiFetch('/rest/v1/forum_message_supports?message_id=eq.' + encodeURIComponent(m.id) +
                  '&author_id=eq.' + encodeURIComponent(currentUserId()) + '&kind=eq.' + key, { method: 'DELETE' });
                m.supports[key] = Math.max(0, m.supports[key] - 1);
                m.mySupports = m.mySupports.filter((k) => k !== key);
              } else {
                await apiFetch('/rest/v1/forum_message_supports', {
                  method: 'POST', prefer: 'return=representation',
                  body: { message_id: m.id, author_id: currentUserId(), kind: key }
                });
                m.supports[key]++; m.mySupports = m.mySupports.concat(key);
              }
              renderApp();
            } catch (e) { announce(e && e.message ? e.message : 'Le soutien n\'a pas pu partir. Réessaie dans un moment.'); }
          });
          row.appendChild(b);
        });
        li.appendChild(row);
      }
      const actions = document.createElement('div'); actions.className = 'row';
      if (m.author_id === currentUserId()) {
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'btn btn-ghost btn-small';
        del.textContent = 'Supprimer mon message';
        armConfirm(del, 'Confirmer la suppression ?', async () => {
          try {
            await apiFetch('/rest/v1/forum_messages?id=eq.' + encodeURIComponent(m.id), { method: 'DELETE' });
            announce('Ton message a été supprimé.');
            forumMessages = null; renderApp(); loadForumMessages();
          } catch (e) { announce(e && e.message ? e.message : 'La suppression n\'a pas pu aboutir. Réessaie dans un moment.'); }
        });
        actions.appendChild(del);
      } else if (!m.hidden) {
        const rep = document.createElement('button');
        rep.type = 'button'; rep.className = 'btn btn-ghost btn-small';
        rep.textContent = forumReported[m.id] ? 'Signalé ✓' : 'Signaler';
        rep.disabled = !!forumReported[m.id];
        armConfirm(rep, 'Confirmer le signalement ?', async () => {
          try {
            await apiFetch('/rest/v1/forum_reports', {
              method: 'POST', prefer: 'return=representation',
              body: { message_id: m.id, reporter_id: currentUserId() }
            });
            forumReported[m.id] = true;
            announce('Merci, ton signalement est enregistré. Après 3 signalements, le message est masqué en attendant modération.');
            renderApp();
          } catch (e) {
            if (e && e.status === 409) {
              forumReported[m.id] = true;
              announce('Tu avais déjà signalé ce message : il est bien pris en compte.');
              renderApp();
            } else {
              announce(e && e.message ? e.message : 'Le signalement n\'a pas pu partir. Réessaie dans un moment.');
            }
          }
        });
        actions.appendChild(rep);
      }
      if (actions.childNodes.length) li.appendChild(actions);
      list.appendChild(li);
    });
  }
  bindBreadcrumb(view);
  const backRow = document.createElement('p');
  const backBtnEl = document.createElement('button');
  backBtnEl.type = 'button'; backBtnEl.className = 'btn btn-ghost';
  backBtnEl.textContent = '← Retour aux sujets du forum ' + forumCircleName;
  backBtnEl.addEventListener('click', () => {
    forumTopic = null;
    openView(viewForumCircle);
    loadForumTopics();
  });
  backRow.appendChild(backBtnEl);
  view.appendChild(backRow);
  const replyEl = $('#forum-reply', view);
  replyEl.addEventListener('input', () => { forumDraftReply = replyEl.value; });
  $('#forum-reply-send', view).addEventListener('click', async () => {
    const body = replyEl.value.trim();
    const msg = $('#forum-reply-msg', view);
    if (!body) { msg.textContent = 'Écris ta réponse avant de l\'envoyer.'; return; }
    msg.textContent = 'Envoi en cours…';
    try {
      await apiFetch('/rest/v1/forum_messages', {
        method: 'POST', prefer: 'return=representation',
        body: { topic_id: forumTopic.id, author_id: currentUserId(), body }
      });
      forumDraftReply = '';
      forumIndexStats = null;
      announce('Ta réponse est publiée.');
      forumMessages = null; renderApp(); loadForumMessages();
    } catch (e) {
      msg.textContent = (e && e.code === 'NETWORK')
        ? 'Pas de réseau pour l\'instant : ton texte est gardé ici, réessaie dès que la connexion revient.'
        : (e && e.message ? e.message : 'Ta réponse n\'a pas pu partir. Réessaie dans un moment.');
    }
  });
  const topicDel = $('#forum-topic-delete', view);
  if (topicDel) {
    armConfirm(topicDel, 'Confirmer la suppression de la discussion ?', async () => {
      try {
        await apiFetch('/rest/v1/forum_topics?id=eq.' + encodeURIComponent(forumTopic.id), { method: 'DELETE' });
        announce('Ta discussion a été supprimée.');
        forumTopic = null;
        openView(viewForumCircle);
        loadForumTopics();
      } catch (e) { announce(e && e.message ? e.message : 'La suppression n\'a pas pu aboutir. Réessaie dans un moment.'); }
    });
  }
  bindCommon(view);
}

/* ============ Vue Plus ============ */
function viewPlus(view) {
  view.innerHTML =
    '<h1>Plus</h1><p class="screen-sub">Tout le reste de Kintsugi, rangé simplement.</p>' +
    '<div class="card"><ul class="list">' +
     '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-systeme">🌸 Système et alters</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-fiche">🆘 Ma fiche incident</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-fiches">📖 Fiches des troubles</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-meds">💊 Mes traitements</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-how">🧭 Comment ça marche</button></li>' +
    '<li><button type="button" class="btn btn-ghost btn-big" data-action="go-settings">⚙ Paramètres</button></li>' +
    '<li><button type="button" class="btn btn-jd btn-big" data-action="go-jd">Jour difficile</button></li>' +
    '</ul></div>' +
    '<p class="notice">Version PWA de Kintsugi : elle s\'installe sur l\'écran d\'accueil (Android et iPhone). ' +
    (isRemoteEnabled()
      ? 'Ton compte, ton binôme, ton humeur, ton agenda partagé, tes traitements, ta fiche incident et la communauté sont synchronisés entre téléphones.'
      : 'Tes données restent sur ce téléphone, sans synchronisation entre téléphones pour l\'instant.') + '</p>';
  bindCommon(view);
}
function viewHow(view) {
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Comment ça marche</h1><p class="screen-sub">Kintsugi en quatre idées simples.</p>' +
    '<div class="card"><h2>1. Ton binôme</h2><p>Une personne aidée et un aidant avancent ensemble : humeur du jour, contrat, demandes d\'aide. Une personne aidée peut aussi aider quelqu\'un d\'autre, avec un second profil.</p></div>' +
    '<div class="card"><h2>2. Ton quotidien</h2><p>L\'agenda te rappelle tes rendez-vous et ce qu\'il faut préparer. Les traitements te proposent Pris, Plus tard ou Je ne le prends pas, sans jugement.</p></div>' +
    '<div class="card"><h2>3. La communauté</h2><p>Des cercles par vécu partagé, chacun avec son forum de discussion entre membres, et un fil doux : on dépose un mot, on répond « Je suis là », « Je te crois », « Courage ». Pas de likes, pas de classement.</p></div>' +
    '<div class="card"><h2>4. Les jours difficiles</h2><p>Le mode Jour difficile est toujours là, même sans connexion : ancrage 5-4-3-2-1, respiration, et les numéros 3114, 15 et 112.</p></div>';
  bindCommon(view);
}

/* ============ Fiche incident ============ */
function viewFiche(view) {
  const f = S.fiche;
  view.innerHTML =
    backBtn('Plus') +
    '<h1>Ma fiche incident</h1><p class="screen-sub">Tout ce qui est important à savoir sur toi en cas de problème. Tout est facultatif.' +
    (isRemoteEnabled() && loadSession() ? ' Ta fiche est sauvegardée sur ton compte Kintsugi ; tu choisis ci-dessous les parties que ton aidant peut voir.' : ' Tout reste sur ce téléphone.') + '</p>' +
    '<div class="card">' +
    '<label class="field"><span>Qui je suis</span><textarea id="fi-qui" rows="2">' + esc(f.qui) + '</textarea></label>' +
    '<label class="field"><span>Allergies (et quoi faire)</span><textarea id="fi-allergies" rows="2">' + esc(f.allergies) + '</textarea></label>' +
    '<label class="field"><span>Traitements et santé importante</span><textarea id="fi-sante" rows="3">' + esc(f.sante) + '</textarea></label>' +
    '<label class="field"><span>Ce qui m\'aide en crise</span><textarea id="fi-aide" rows="2">' + esc(f.aide) + '</textarea></label>' +
    '<label class="field"><span>À éviter</span><textarea id="fi-eviter" rows="2">' + esc(f.eviter) + '</textarea></label>' +
    '<label class="field"><span>Personnes à prévenir (prénom et numéro)</span><textarea id="fi-personnes" rows="2">' + esc(f.personnes) + '</textarea></label>' +
    (f.updatedAt ? '<p class="muted">Dernière mise à jour : ' + esc(fmtDateTime(f.updatedAt)) + '</p>' : '') +
    (isRemoteEnabled() && loadSession()
      ? '<h2>Ce que mon aidant peut voir</h2><p class="muted">Coche les parties de ta fiche que ton aidant pourra consulter. Le reste reste pour toi seule.</p>' +
        FICHE_SECTIONS.map(([k, label]) => '<label class="check"><input type="checkbox" data-fi-share="' + k + '"' + ((S.ficheShared || []).includes(k) ? ' checked' : '') + '><span>' + esc(label) + '</span></label>').join('')
      : '') +
    '<button type="button" class="btn btn-primary btn-big" id="fi-save">Enregistrer ma fiche</button>' +
    '<button type="button" class="btn btn-ghost btn-big" id="fi-show">Montrer aux secours</button>' +
    '</div>' +
    '<div class="card"><h2>Urgences</h2><div class="urgent-grid">' +
    '<a class="btn btn-urgent" href="tel:3114">📞 3114 — prévention du suicide</a>' +
    '<a class="btn btn-urgent" href="tel:15">📞 15 — SAMU</a>' +
    '<a class="btn btn-urgent" href="tel:112">📞 112 — urgences européennes</a>' +
    '</div></div>';
  $('#fi-save', view).addEventListener('click', async () => {
    S.fiche = {
      qui: $('#fi-qui', view).value.trim(), allergies: $('#fi-allergies', view).value.trim(),
      sante: $('#fi-sante', view).value.trim(), aide: $('#fi-aide', view).value.trim(),
      eviter: $('#fi-eviter', view).value.trim(), personnes: $('#fi-personnes', view).value.trim(),
      updatedAt: Date.now()
    };
    S.ficheShared = Array.from(view.querySelectorAll('[data-fi-share]:checked')).map((c) => c.dataset.fiShare);
    save(); announce('Fiche incident enregistrée.'); renderApp();
    if (isRemoteEnabled() && loadSession()) {
      try { await pushFicheRemote(); }
      catch (e) {
        if (e && e.code === 'NETWORK') {
          queueOutbox({ kind: 'fiche', method: 'POST', path: '/rest/v1/incident_cards', prefer: 'resolution=merge-duplicates,return=representation', body: { user_id: currentUserId(), sections: { qui: S.fiche.qui, allergies: S.fiche.allergies, sante: S.fiche.sante, aide: S.fiche.aide, eviter: S.fiche.eviter, personnes: S.fiche.personnes }, shared_sections: S.ficheShared, updated_at: new Date().toISOString() } });
          announce('Fiche gardée sur ce téléphone : elle partira dès que le réseau reviendra.');
        }
      }
    }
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
    '<div class="card settings-group"><h2>Mon profil</h2>' +
    '<label class="field"><span>Mon prénom (visible par mon binôme)</span><input type="text" id="prof-name" value="' + esc(S.profile.display_name || '') + '"></label>' +
    '<fieldset class="roles"><legend>Mes troubles / situations (au choix, sans diagnostic)</legend><div id="prof-disorders"></div></fieldset>' +
    '<label class="field"><span>Profil aidé : ce qui m\'aide, mes besoins</span><textarea id="prof-aide-notes" rows="2">' + esc((S.profile.aide_profile && S.profile.aide_profile.besoins) || '') + '</textarea></label>' +
    '<label class="field"><span>Profil aidant : mes disponibilités, mes limites</span><textarea id="prof-aidant-notes" rows="2">' + esc((S.profile.aidant_profile && S.profile.aidant_profile.disponibilites) || '') + '</textarea></label>' +
    '<button type="button" class="btn btn-primary" id="prof-save">Enregistrer mon profil</button>' +
    '<p id="prof-msg" class="info" role="status"></p></div>' +
    systemSettingsHtml() +
    '<div class="card settings-group"><h2>Apparence</h2>' +
    '<p>Thème</p>' + segControl('set-theme', [['clair', 'Clair (blanc)'], ['fonce', 'Foncé'], ['auto', 'Automatique'], ['noel', 'Noël 🎄']], S.settings.theme) +
    '</div>' +
    '<div class="card settings-group"><h2>Accessibilité</h2>' +
    '<p>Taille du texte</p>' + segControl('set-text', [['standard', 'Standard'], ['confort', 'Confort'], ['malvoyance', 'Malvoyance']], S.settings.textsize) +
    '<label class="switch-row"><span class="switch-text"><strong>Tout écouter</strong><span class="muted">Kintsugi lit les écrans à voix haute. Touchez un texte pour l\'entendre, ou utilisez la barre d\'écoute.</span></span><input type="checkbox" class="switch" id="set-listen-all"' + (S.settings.listenAll ? ' checked' : '') + '></label>' +
    '<p>Vitesse de lecture</p>' + segControl('set-rate', [['lente', 'Lente'], ['normale', 'Normale'], ['rapide', 'Rapide']], S.settings.speechRate || 'normale') +
    voicePickerHtml() +
    '<button type="button" class="btn btn-ghost" id="set-voice-test">🔊 Essayer la voix</button>' +
    '<p class="muted">Pour une voix plus naturelle sur iPhone : Réglages du téléphone &gt; Accessibilité &gt; Contenu énoncé &gt; Voix &gt; Français, puis télécharge une voix « améliorée ». Elle apparaîtra ensuite dans la liste ci-dessus. Sur Android : Réglages &gt; Accessibilité &gt; Synthèse vocale, puis installe les voix françaises de haute qualité.</p>' +
    (ttsSupported() ? '' : '<p class="notice">La lecture à voix haute n\'est pas disponible sur cet appareil. Tu peux utiliser le lecteur d\'écran de ton téléphone : VoiceOver sur iPhone, TalkBack sur Android.</p>') +
    '<p class="muted">Les boutons Écouter, les étiquettes pour lecteurs d\'écran et les informations jamais par la couleur seule sont toujours actifs.</p></div>' +
    '<div class="card settings-group"><h2>Sécurité</h2><div id="security-zone"></div></div>' +
    '<div class="card settings-group"><h2>Notifications</h2><div id="notif-zone"></div></div>' +
    '<div class="card settings-group"><h2>Compte</h2>' +
    '<p>Connecté·e avec : <strong>' + esc(S.account ? S.account.id : '') + '</strong></p>' +
    '<p class="muted">' + (isRemoteEnabled()
      ? 'Serveur Kintsugi branché : ton binôme, ton humeur et ton agenda partagé sont synchronisés entre téléphones.'
      : 'Mode local : le serveur Kintsugi n\'est pas encore branché, tout reste sur ce téléphone.') + '</p>' +
    '<label class="field"><span>Changer mon mot de passe</span><input type="password" id="acc-newpw" autocomplete="new-password" placeholder="Nouveau mot de passe (8 caractères minimum)"></label>' +
    '<button type="button" class="btn btn-ghost" id="acc-pw-save">Changer le mot de passe</button>' +
    '<p id="acc-msg" class="info" role="status"></p>' +
    '<button type="button" class="btn btn-primary btn-big" id="acc-logout">Me déconnecter</button>' +
    '<p class="muted">Tu restes connecté·e entre les ouvertures, sauf si tu te déconnectes ou désinstalles l\'application.</p>' +
    '<p class="muted">Kintsugi ' + APP_VERSION + '</p></div>';
  // Profils
  const pa = $('#prof-aide', view); if (pa) pa.addEventListener('click', () => { S.activeProfile = 'aide'; save(); renderApp(); });
  const pd = $('#prof-aidant', view); if (pd) pd.addEventListener('click', () => { S.activeProfile = 'aidant'; save(); renderApp(); });
  const paa = $('#prof-add-aide', view); if (paa) paa.addEventListener('click', async () => {
    S.account.roles.aide = true; S.activeProfile = 'aide'; save(); renderApp();
    if (isRemoteEnabled()) { try { applyProfileToState(await ensureMyProfile({ is_aide: true })); renderApp(); } catch (e) { announce(e.message); } }
  });
  const pad = $('#prof-add-aidant', view); if (pad) pad.addEventListener('click', async () => {
    S.account.roles.aidant = true; S.activeProfile = 'aidant'; save(); renderApp();
    if (isRemoteEnabled()) { try { applyProfileToState(await ensureMyProfile({ is_aidant: true })); renderApp(); } catch (e) { announce(e.message); } }
  });
  renderDisorderChoices($('#prof-disorders', view), S.profile.disorders);
  bindSystemSettings(view);
  bindCommon(view);
  $('#prof-save', view).addEventListener('click', async () => {
    const msg = $('#prof-msg', view);
    S.profile = {
      display_name: $('#prof-name', view).value.trim(),
      disorders: selectedDisorders($('#prof-disorders', view)),
      aide_profile: { besoins: $('#prof-aide-notes', view).value.trim() },
      aidant_profile: { disponibilites: $('#prof-aidant-notes', view).value.trim() }
    };
    save();
    if (isRemoteEnabled()) {
      try {
        const profile = await ensureMyProfile({
          display_name: S.profile.display_name,
          is_aide: S.account.roles.aide, is_aidant: S.account.roles.aidant,
          disorders: S.profile.disorders,
          aide_profile: S.profile.aide_profile, aidant_profile: S.profile.aidant_profile
        });
        applyProfileToState(profile);
        await syncBinomes();
        msg.textContent = 'Profil enregistré et partagé avec ton binôme.';
      } catch (e) {
        msg.textContent = e && e.message ? e.message : 'Le profil est gardé sur ce téléphone, mais n\'a pas pu partir. Réessaie dans un moment.';
      }
      return;
    }
    msg.textContent = 'Profil enregistré sur ce téléphone.';
  });
  // Thème
  $$('#set-theme .chip', view).forEach((b) => b.addEventListener('click', () => {
    let t = b.dataset.val;
    if (t === 'auto') t = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'fonce' : 'clair';
    S.settings.theme = t; S.settings.themeChosen = true; save(); applySettings(); renderApp();
  }));
  $$('#set-text .chip', view).forEach((b) => b.addEventListener('click', () => {
    S.settings.textsize = b.dataset.val; save(); applySettings(); renderApp();
  }));
  // Tout écouter
  $('#set-listen-all', view).addEventListener('change', (e) => {
    S.settings.listenAll = e.target.checked; save(); applySettings();
    if (S.settings.listenAll) {
      unlockTts();
      speak('Mode Tout écouter activé. Touche un texte pour l\'entendre, ou le bouton Écouter cette page dans la barre d\'écoute.');
    } else {
      stopReading();
      announce('Mode Tout écouter désactivé.');
    }
  });
  $$('#set-rate .chip', view).forEach((b) => b.addEventListener('click', () => {
    S.settings.speechRate = b.dataset.val; save(); renderApp();
    if (listenAllOn()) speak('Vitesse de lecture : ' + b.textContent + '.');
  }));
  const voiceSel = $('#set-voice', view);
  if (voiceSel) voiceSel.addEventListener('change', (e) => {
    S.settings.voiceName = e.target.value; save();
    unlockTts();
    speak('Bonjour, je suis la voix de Kintsugi. Je peux te lire tous les écrans, à ton rythme.');
  });
  $('#set-voice-test', view).addEventListener('click', () => {
    unlockTts();
    speak('Bonjour, je suis la voix de Kintsugi. Je peux te lire tous les écrans, à ton rythme.');
  });
  // Compte
  $('#acc-pw-save', view).addEventListener('click', async () => {
    const pw = $('#acc-newpw', view).value;
    const msg = $('#acc-msg', view);
    if (pw.length < 8) { msg.textContent = 'Le mot de passe doit faire au moins 8 caractères.'; return; }
    if (isRemoteEnabled()) {
      try {
        await supabaseUpdatePassword(pw);
        msg.textContent = 'Mot de passe changé. Il servira à ta prochaine connexion complète.';
        $('#acc-newpw', view).value = '';
      } catch (e) {
        msg.textContent = e && e.message ? e.message : 'Le mot de passe n\'a pas pu être changé. Réessaie dans un moment.';
      }
      return;
    }
    S.account.salt = randomSalt();
    S.account.hash = await hashSecret(pw, S.account.salt);
    save();
    msg.textContent = 'Mot de passe changé.';
    $('#acc-newpw', view).value = '';
  });
  $('#acc-logout', view).addEventListener('click', logout);
  renderSecurity($('#security-zone', view));
  renderNotifications($('#notif-zone', view));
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
      if (isRemoteEnabled()) {
        try { await supabaseSignIn(S.account.id, $('#totp-off-pw', zone).value); }
        catch (e) { msg.textContent = 'Mot de passe incorrect.'; return; }
      } else {
        const h = await hashSecret($('#totp-off-pw', zone).value, S.account.salt);
        if (h !== S.account.hash) { msg.textContent = 'Mot de passe incorrect.'; return; }
      }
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
    if (isRemoteEnabled() && loadSession()) {
      pushRepriseNote(note).catch((e) => {
        if (e && e.code === 'NETWORK') queueOutbox({ kind: 'note', method: 'POST', path: '/rest/v1/reprise_notes', prefer: 'return=representation', body: { user_id: currentUserId(), body: note } });
      });
    }
  });
}

/* ============ Espace Système (alters, front, inner world, proches) ============ */
let SYS = { loaded: false, loading: false, profile: null, alters: [], places: [], front: [],
  access: [], shared: [], invitations: [], error: '', tab: 'alters', search: '',
  sharedOwner: null, sharedData: null, pendingCode: '' };
function sysNorm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
function sysEsc(s) { return esc(s == null ? '' : s); }
function presenceLabel(p) { return p === 'front' ? 'Front' : p === 'co-front' ? 'Co-front' : 'Co-conscient'; }
async function sysLoad(force) {
  if (!isRemoteEnabled() || !currentUserId()) { SYS.loaded = true; return; }
  if (SYS.loading || (SYS.loaded && !force)) return;
  SYS.loading = true;
  try {
    const me = currentUserId();
    const [prof, alters, places, front, access, shared, inv] = await Promise.all([
      apiFetch('/rest/v1/system_profiles?owner_id=eq.' + me + '&select=*'),
      apiFetch('/rest/v1/system_alters?owner_id=eq.' + me + '&select=*&order=name.asc'),
      apiFetch('/rest/v1/system_places?owner_id=eq.' + me + '&select=*&order=name.asc'),
      apiFetch('/rest/v1/system_front?owner_id=eq.' + me + '&select=*'),
      apiFetch('/rest/v1/system_access?owner_id=eq.' + me + '&select=*&order=created_at.asc'),
      apiFetch('/rest/v1/system_access?viewer_id=eq.' + me + '&select=*&order=created_at.asc'),
      apiFetch('/rest/v1/system_invitations?owner_id=eq.' + me + '&accepted_at=is.null&revoked=eq.false&order=created_at.desc&select=*')
    ]);
    SYS.profile = prof && prof[0] ? prof[0] : null;
    SYS.alters = alters || []; SYS.places = places || [];
    SYS.front = front && front[0] ? (front[0].entries || []) : [];
    SYS.access = access || []; SYS.shared = shared || []; SYS.invitations = inv || [];
    SYS.error = '';
  } catch (e) { SYS.error = e.message || 'Chargement impossible.'; }
  SYS.loading = false; SYS.loaded = true;
}
async function sysSetChoice(isSystem) {
  const me = currentUserId();
  const body = { owner_id: me, is_system: isSystem,
    system_name: SYS.profile ? SYS.profile.system_name || '' : '', updated_at: new Date().toISOString() };
  const rows = await apiFetch('/rest/v1/system_profiles?on_conflict=owner_id', {
    method: 'POST', prefer: 'resolution=merge-duplicates,return=representation', body });
  SYS.profile = rows && rows[0] ? rows[0] : body;
}
function sysAlterById(id, list) { return (list || SYS.alters).find((a) => a.id === id) || null; }
function sysAvatar(a, size) {
  const s = size || 52;
  if (a && a.photo) return '<img class="sys-avatar" style="width:' + s + 'px;height:' + s + 'px" src="' + sysEsc(a.photo) + '" alt="">';
  return '<span class="sys-avatar sys-avatar-fallback" style="width:' + s + 'px;height:' + s + 'px;background:' +
    sysEsc((a && a.color) || '#db2777') + '" aria-hidden="true">' + sysEsc((a && a.symbol) || '🌸') + '</span>';
}
function sysFrontHtml(entries, alters) {
  if (!entries || !entries.length) return '<p class="muted">Personne n’est noté au front pour l’instant.</p>';
  return '<ul class="list">' + entries.map((e) => {
    const a = sysAlterById(e.alter_id, alters);
    return '<li><div class="row">' + sysAvatar(a, 48) + '<span class="grow"><strong>' +
      sysEsc(a ? a.name : 'Alter') + '</strong>' + (a && a.pronouns ? ' <span class="muted">(' + sysEsc(a.pronouns) + ')</span>' : '') +
      '<br><span class="chip">' + presenceLabel(e.presence) + '</span></span></div></li>';
  }).join('') + '</ul>';
}
function systemHomeCardHtml() {
  if (!isRemoteEnabled() || !currentUserId()) return '';
  if (!SYS.loaded) {
    sysLoad().then(() => { if (currentTab === 'accueil' && !currentView) renderApp(); });
    return '<div class="card"><h2>🌸 Système et alters</h2><p class="muted">Chargement…</p></div>';
  }
  if (!SYS.profile || SYS.profile.is_system === null || SYS.profile.is_system === undefined) {
    return '<div class="card"><h2>🌸 Es-tu un système ?</h2>' +
      '<p>Si tu es un système, tu pourras noter tes alters, qui front et ton inner world, et inviter des proches à les regarder. ' +
      'Si tu n’es pas un système, tu pourras regarder les systèmes des personnes qui t’invitent. Rien n’est visible sans invitation.</p>' +
      '<button type="button" class="btn btn-primary btn-big" id="sys-choice-yes">Je suis un système</button>' +
      '<button type="button" class="btn btn-ghost btn-big" id="sys-choice-no">Je ne suis pas un système</button>' +
      '<p id="sys-home-msg" class="info" role="status"></p></div>';
  }
  if (SYS.profile.is_system) {
    return '<div class="card"><h2>🌸 Mon système</h2>' + sysFrontHtml(SYS.front, SYS.alters) +
      '<button type="button" class="btn btn-primary btn-big" data-action="go-systeme">Ouvrir mon espace système</button></div>';
  }
  return '<div class="card"><h2>🌸 Systèmes que je peux regarder</h2><p>' +
    (SYS.shared.length ? SYS.shared.length + ' système(s) partagé(s) avec toi.' :
      'Aucun pour l’instant. Si un système t’invite avec un code ou un lien, tu pourras regarder son front, ses alters et son inner world.') +
    '</p><button type="button" class="btn btn-primary btn-big" data-action="go-systeme">Ouvrir les systèmes partagés</button></div>';
}
function bindSystemHome(view) {
  const yes = $('#sys-choice-yes', view), no = $('#sys-choice-no', view);
  const choose = async (v) => {
    try { await sysSetChoice(v); openView(viewSysteme); }
    catch (e) { const m = $('#sys-home-msg', view); if (m) m.textContent = e.message; }
  };
  if (yes) yes.addEventListener('click', () => choose(true));
  if (no) no.addEventListener('click', () => choose(false));
}
async function sysCompressImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const scale = Math.min(1, 800 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let d = c.toDataURL('image/jpeg', 0.75);
    if (d.length > 450000) d = c.toDataURL('image/jpeg', 0.55);
    if (d.length > 650000) throw new Error('Cette image reste trop lourde. Essaie une image plus petite.');
    return d;
  } finally { URL.revokeObjectURL(url); }
}
function sysSearchHtml(id, value) {
  return '<label class="field"><span>🔎 Rechercher un alter</span>' +
    '<input type="search" id="' + id + '" value="' + sysEsc(value || '') + '" placeholder="Tape un nom…" autocomplete="off"></label>';
}
function bindAlterSearch(view, inputId, rowAttr) {
  const input = $('#' + inputId, view); if (!input) return;
  const rows = $$('[' + rowAttr + ']', view);
  const apply = () => {
    const q = sysNorm(input.value.trim());
    rows.forEach((r) => { r.hidden = !!q && !r.getAttribute(rowAttr).includes(q); });
  };
  input.addEventListener('input', apply); apply();
}
function viewSysteme(view, asTab) {
  if (!SYS.loaded) {
    view.innerHTML = (asTab ? '' : backBtn('Accueil')) + '<h1>' + (asTab ? 'Amis' : 'Système') + '</h1><p class="muted">Chargement…</p>';
    bindCommon(view);
    sysLoad(true).then(() => { if (currentView === viewSysteme || currentTab === 'amis') renderApp(); });
    return;
  }
  const isSys = SYS.profile && SYS.profile.is_system;
  if (asTab && isSys && SYS.tab === 'alters') SYS.tab = 'proches';
  let html = (asTab ? '' : backBtn('Accueil')) + '<h1>' + (asTab ? 'Amis' : (isSys ? 'Mon système' : 'Systèmes partagés avec moi')) + '</h1>' +
    '<p class="screen-sub">' + (isSys
      ? 'Tes alters, ton front et ton inner world. Privé par défaut : seuls les proches que tu invites peuvent regarder.'
      : 'Tu peux regarder le front, les alters et l’inner world des systèmes qui t’ont invité·e, en lecture seule.') + '</p>';
  if (SYS.error) html += '<p class="error" role="alert">' + sysEsc(SYS.error) + '</p>';
  if (SYS.pendingCode) {
    html += '<div class="card"><h2>Invitation reçue</h2><p>Un système t’invite à regarder son front, ses alters et son inner world.</p>' +
      '<button type="button" class="btn btn-primary btn-big" id="sys-accept-pending">Accepter l’invitation</button>' +
      '<p id="sys-join-msg" class="info" role="status"></p></div>';
  }
  if (isSys) html += sysOwnHtml();
  html += sysSharedHtml();
  view.innerHTML = html;
  bindCommon(view);
  bindSysteme(view);
}
function sysOwnHtml() {
  const name = SYS.profile.system_name || '';
  let html = '<div class="card"><h2>Qui front ?</h2>' + sysFrontHtml(SYS.front, SYS.alters) +
    '<button type="button" class="btn btn-primary btn-big" id="sys-front-edit">Noter qui front</button>' +
    '<label class="field"><span>Nom du système (facultatif)</span><input type="text" id="sys-name" value="' + sysEsc(name) + '"></label>' +
    '<button type="button" class="btn btn-ghost" id="sys-name-save">Enregistrer le nom</button></div>';
  html += '<div class="card"><div class="row" role="tablist" aria-label="Espace système">' +
    [['alters', 'Alters'], ['inner', 'Inner world'], ['proches', 'Proches invités']].map(([k, l]) =>
      '<button type="button" class="btn ' + (SYS.tab === k ? 'btn-primary' : 'btn-ghost') + '" data-sys-tab="' + k + '" aria-pressed="' + (SYS.tab === k) + '">' + l + '</button>').join('') +
    '</div>';
  if (SYS.tab === 'alters') {
    html += sysSearchHtml('sys-alter-search', SYS.search) +
      '<button type="button" class="btn btn-primary btn-big" id="sys-alter-new">+ Ajouter un alter</button>' +
      '<label class="field"><span>Importer depuis Identiss (fichier d’export JSON)</span>' +
      '<input type="file" id="sys-import" accept="application/json,.json"></label>' +
      '<p id="sys-import-msg" class="info" role="status"></p>' +
      sysAlterListHtml(SYS.alters, true);
  } else if (SYS.tab === 'inner') {
    html += '<button type="button" class="btn btn-primary btn-big" id="sys-place-new">+ Ajouter un lieu</button>' +
      sysInnerHtml(SYS.places, SYS.alters, true);
  } else {
    html += sysProchesHtml();
  }
  return html + '</div>';
}
function sysAlterListHtml(alters, editable) {
  const list = alters.slice().sort((a, b) => (a.archived - b.archived) || a.name.localeCompare(b.name, 'fr'));
  if (!list.length) return '<p class="muted">Aucun alter pour l’instant.</p>';
  return '<ul class="list">' + list.map((a) =>
    '<li data-sys-alter-row="' + sysEsc(sysNorm(a.name + ' ' + (a.pronouns || ''))) + '">' +
    '<div class="row">' + sysAvatar(a, 52) + '<span class="grow"><strong>' + sysEsc(a.name) + '</strong>' +
    (a.pronouns ? ' <span class="muted">(' + sysEsc(a.pronouns) + ')</span>' : '') +
    (a.archived ? ' <span class="chip">Archivé</span>' : '') +
    (a.role ? '<br><span class="muted">' + sysEsc(a.role) + '</span>' : '') + '</span>' +
    '<button type="button" class="btn btn-ghost" data-sys-alter="' + a.id + '">Profil</button></div></li>').join('') + '</ul>';
}
function sysInnerHtml(places, alters, editable) {
  let html = '<div class="sys-map" role="group" aria-label="Carte de l’inner world">' +
    places.map((p) => '<button type="button" class="sys-place" style="left:' + Number(p.x) + '%;top:' + Number(p.y) +
      '%;border-color:' + sysEsc(p.color || '#db2777') + '" data-sys-place="' + p.id + '" aria-label="Lieu ' + sysEsc(p.name) + '">' +
      (p.image ? '<img src="' + sysEsc(p.image) + '" alt="">' : '<span aria-hidden="true">' + sysEsc(p.symbol || '🏡') + '</span>') +
      '<strong>' + sysEsc(p.name) + '</strong></button>').join('') +
    (places.length ? '' : '<p class="sys-map-empty">Aucun lieu pour l’instant.</p>') + '</div>';
  html += '<h3>Lieux</h3>' + (places.length ? '<ul class="list">' + places.map((p) => {
    const residents = (p.resident_ids || []).map((id) => sysAlterById(id, alters)).filter(Boolean);
    return '<li><div class="row"><span aria-hidden="true">' + sysEsc(p.symbol || '🏡') + '</span>' +
      '<span class="grow"><strong>' + sysEsc(p.name) + '</strong>' +
      (residents.length ? '<br><span class="muted">Y vivent : ' + sysEsc(residents.map((r) => r.name).join(', ')) + '</span>' : '') +
      '</span><button type="button" class="btn btn-ghost" data-sys-place="' + p.id + '">' + (editable ? 'Ouvrir' : 'Regarder') + '</button></div></li>';
  }).join('') + '</ul>' : '<p class="muted">Aucun lieu.</p>');
  return html;
}
function sysProchesHtml() {
  const now = Date.now();
  let html = '<p>Invite un proche avec un code ou un lien. Il pourra regarder ton front, tes alters et ton inner world, sans rien modifier. ' +
    'Chaque invitation vaut 7 jours, sert une fois, et tu peux retirer un accès à tout moment.</p>' +
    '<button type="button" class="btn btn-primary btn-big" id="sys-invite-new">Créer une invitation</button>' +
    '<p id="sys-invite-msg" class="info" role="status"></p>';
  const active = SYS.invitations.filter((i) => new Date(i.expires_at).getTime() > now);
  if (active.length) {
    html += '<h3>Invitations en attente</h3><ul class="list">' + active.map((i) => {
      const link = location.origin + location.pathname + '?systeme=' + encodeURIComponent(i.code);
      return '<li><p>Code : <strong>' + sysEsc(i.code) + '</strong><br><span class="muted">Expire le ' +
        sysEsc(fmtDateTime(new Date(i.expires_at).getTime())) + '</span></p>' +
        '<div class="row"><button type="button" class="btn btn-ghost" data-sys-copy="' + sysEsc(i.code) + '">Copier le code</button>' +
        '<button type="button" class="btn btn-ghost" data-sys-copy="' + sysEsc(link) + '">Copier le lien</button>' +
        '<button type="button" class="btn btn-ghost" data-sys-share="' + sysEsc(link) + '">Partager le lien</button>' +
        '<button type="button" class="btn btn-ghost" data-sys-revoke="' + i.id + '">Révoquer</button></div></li>';
    }).join('') + '</ul>';
  }
  html += '<h3>Proches qui peuvent regarder</h3>' + (SYS.access.length
    ? '<ul class="list">' + SYS.access.map((a) => '<li><div class="row"><span class="grow"><strong>' +
      sysEsc(a.viewer_name || 'Un proche') + '</strong><br><span class="muted">Depuis le ' +
      sysEsc(fmtDateTime(new Date(a.created_at).getTime())) + '</span></span>' +
      '<button type="button" class="btn btn-ghost" data-sys-remove-access="' + a.viewer_id + '">Retirer l’accès</button></div></li>').join('') + '</ul>'
    : '<p class="muted">Personne pour l’instant.</p>');
  return html;
}
function sysSharedHtml() {
  let html = '<div class="card"><h2>Systèmes partagés avec moi</h2>' +
    '<label class="field"><span>Code d’invitation reçu</span><input type="text" id="sys-join-code" autocomplete="off" autocapitalize="characters" placeholder="Par exemple ABCD2345"></label>' +
    '<button type="button" class="btn btn-primary" id="sys-join">Rejoindre avec ce code</button>' +
    '<p id="sys-join-msg2" class="info" role="status"></p>';
  if (!SYS.shared.length) html += '<p class="muted">Aucun système partagé avec toi pour l’instant.</p>';
  else html += '<ul class="list">' + SYS.shared.map((a) =>
    '<li><div class="row"><span class="grow"><strong>' + sysEsc(a.owner_name || 'Un système') + '</strong></span>' +
    '<button type="button" class="btn btn-primary" data-sys-shared="' + a.owner_id + '">Regarder</button>' +
    '<button type="button" class="btn btn-ghost" data-sys-leave="' + a.owner_id + '">Quitter</button></div></li>').join('') + '</ul>';
  if (SYS.sharedOwner && SYS.sharedData) {
    const d = SYS.sharedData;
    html += '<h3>' + sysEsc(d.profile && d.profile.system_name ? d.profile.system_name : 'Système partagé') + '</h3>' +
      '<h4>Qui front ?</h4>' + sysFrontHtml(d.front, d.alters) +
      '<h4>Alters</h4>' + sysSearchHtml('sys-shared-search', '') + sysAlterListHtml(d.alters, false) +
      '<h4>Inner world</h4>' + sysInnerHtml(d.places, d.alters, false);
  }
  return html + '</div>';
}
function bindSysteme(view) {
  $$('[data-sys-tab]', view).forEach((b) => b.addEventListener('click', () => { SYS.tab = b.dataset.sysTab; renderApp(); }));
  const search = $('#sys-alter-search', view);
  if (search) { bindAlterSearch(view, 'sys-alter-search', 'data-sys-alter-row');
    search.addEventListener('input', () => { SYS.search = search.value; }); }
  bindAlterSearch(view, 'sys-shared-search', 'data-sys-alter-row');
  const nameSave = $('#sys-name-save', view);
  if (nameSave) nameSave.addEventListener('click', async () => {
    try {
      const rows = await apiFetch('/rest/v1/system_profiles?owner_id=eq.' + currentUserId(), {
        method: 'PATCH', prefer: 'return=representation',
        body: { system_name: $('#sys-name', view).value.trim(), updated_at: new Date().toISOString() } });
      if (rows && rows[0]) SYS.profile = rows[0];
      announce('Nom du système enregistré.');
    } catch (e) { announce(e.message); }
  });
  const frontBtn = $('#sys-front-edit', view);
  if (frontBtn) frontBtn.addEventListener('click', () => openView(viewSysFront));
  const newAlter = $('#sys-alter-new', view);
  if (newAlter) newAlter.addEventListener('click', () => openView((v) => viewSysAlterForm(v, null)));
  const newPlace = $('#sys-place-new', view);
  if (newPlace) newPlace.addEventListener('click', () => openView((v) => viewSysPlaceForm(v, null)));
  $$('[data-sys-alter]', view).forEach((b) => b.addEventListener('click', () => {
    const inShared = SYS.sharedData && SYS.sharedData.alters.some((a) => a.id === b.dataset.sysAlter);
    const a = inShared ? sysAlterById(b.dataset.sysAlter, SYS.sharedData.alters) : sysAlterById(b.dataset.sysAlter);
    openView((v) => viewSysAlterDetail(v, a, !inShared));
  }));
  $$('[data-sys-place]', view).forEach((b) => b.addEventListener('click', () => {
    const inShared = SYS.sharedData && SYS.sharedData.places.some((p) => p.id === b.dataset.sysPlace);
    const p = inShared ? SYS.sharedData.places.find((x) => x.id === b.dataset.sysPlace)
      : SYS.places.find((x) => x.id === b.dataset.sysPlace);
    openView((v) => viewSysPlaceDetail(v, p, inShared ? SYS.sharedData.alters : SYS.alters, !inShared));
  }));
  const inviteBtn = $('#sys-invite-new', view);
  if (inviteBtn) inviteBtn.addEventListener('click', async () => {
    try {
      const code = generateInvitationCode() + generateInvitationCode().slice(0, 4);
      const rows = await apiFetch('/rest/v1/system_invitations', { method: 'POST',
        prefer: 'return=representation', body: { owner_id: currentUserId(), code } });
      if (rows && rows[0]) SYS.invitations.unshift(rows[0]);
      renderApp();
    } catch (e) { const m = $('#sys-invite-msg', view); if (m) m.textContent = e.message; }
  });
  $$('[data-sys-copy]', view).forEach((b) => b.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(b.dataset.sysCopy); announce('Copié.'); }
    catch (e) { announce('Copie impossible ici : sélectionne le texte à la main.'); }
  }));
  $$('[data-sys-share]', view).forEach((b) => b.addEventListener('click', async () => {
    const link = b.dataset.sysShare;
    if (navigator.share) { try { await navigator.share({ title: 'Invitation Kintsugi', text: 'Je t’invite à regarder mon système dans Kintsugi : ' + link, url: link }); } catch (e) { /* annulé */ } }
    else { try { await navigator.clipboard.writeText(link); announce('Lien copié.'); } catch (e) { announce(link); } }
  }));
  $$('[data-sys-revoke]', view).forEach((b) => b.addEventListener('click', async () => {
    try {
      await apiFetch('/rest/v1/system_invitations?id=eq.' + b.dataset.sysRevoke,
        { method: 'PATCH', body: { revoked: true } });
      SYS.invitations = SYS.invitations.filter((i) => i.id !== b.dataset.sysRevoke);
      renderApp();
    } catch (e) { announce(e.message); }
  }));
  $$('[data-sys-remove-access]', view).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Retirer l’accès de ce proche à ton système ?')) return;
    try {
      await apiFetch('/rest/v1/system_access?owner_id=eq.' + currentUserId() + '&viewer_id=eq.' + b.dataset.sysRemoveAccess,
        { method: 'DELETE' });
      SYS.access = SYS.access.filter((a) => a.viewer_id !== b.dataset.sysRemoveAccess);
      renderApp(); announce('Accès retiré.');
    } catch (e) { announce(e.message); }
  }));
  const accept = async (code, msgEl) => {
    try {
      await apiFetch('/rest/v1/rpc/accept_system_invitation', { method: 'POST', body: { p_code: code } });
      SYS.pendingCode = '';
      await sysLoad(true);
      renderApp(); announce('Invitation acceptée : tu peux regarder ce système.');
    } catch (e) { if (msgEl) msgEl.textContent = e.message; }
  };
  const join = $('#sys-join', view);
  if (join) join.addEventListener('click', () => accept($('#sys-join-code', view).value, $('#sys-join-msg2', view)));
  const pending = $('#sys-accept-pending', view);
  if (pending) pending.addEventListener('click', () => accept(SYS.pendingCode, $('#sys-join-msg', view)));
  $$('[data-sys-shared]', view).forEach((b) => b.addEventListener('click', async () => {
    const owner = b.dataset.sysShared;
    try {
      const [prof, alters, places, front] = await Promise.all([
        apiFetch('/rest/v1/system_profiles?owner_id=eq.' + owner + '&select=*'),
        apiFetch('/rest/v1/system_alters?owner_id=eq.' + owner + '&select=*&order=name.asc'),
        apiFetch('/rest/v1/system_places?owner_id=eq.' + owner + '&select=*&order=name.asc'),
        apiFetch('/rest/v1/system_front?owner_id=eq.' + owner + '&select=*')]);
      SYS.sharedOwner = owner;
      SYS.sharedData = { profile: prof && prof[0], alters: alters || [], places: places || [],
        front: front && front[0] ? front[0].entries || [] : [] };
      renderApp();
    } catch (e) { announce(e.message); }
  }));
  $$('[data-sys-leave]', view).forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Quitter ce système partagé ? Tu ne pourras plus le regarder sans nouvelle invitation.')) return;
    try {
      await apiFetch('/rest/v1/system_access?owner_id=eq.' + b.dataset.sysLeave + '&viewer_id=eq.' + currentUserId(),
        { method: 'DELETE' });
      SYS.shared = SYS.shared.filter((a) => a.owner_id !== b.dataset.sysLeave);
      if (SYS.sharedOwner === b.dataset.sysLeave) { SYS.sharedOwner = null; SYS.sharedData = null; }
      renderApp();
    } catch (e) { announce(e.message); }
  }));
  const imp = $('#sys-import', view);
  if (imp) imp.addEventListener('change', () => sysImportIdentiss(imp.files && imp.files[0], view));
}
async function sysImportIdentiss(file, view) {
  const msg = $('#sys-import-msg', view);
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const members = data.members || data.alters || [];
    const places = data.places || [];
    if (!Array.isArray(members)) throw new Error('Ce fichier ne ressemble pas à un export Identiss.');
    if (!confirm('Importer ' + members.length + ' alter(s) et ' + places.length +
      ' lieu(x) depuis Identiss ? Les alters déjà présents (même nom) ne seront pas doublés.')) return;
    const byName = {};
    SYS.alters.forEach((a) => { byName[sysNorm(a.name)] = a.id; });
    const idMap = {};
    const toInsert = [];
    members.forEach((m) => {
      const name = String(m.name || '').trim(); if (!name) return;
      if (byName[sysNorm(name)]) { idMap[m.id] = byName[sysNorm(name)]; return; }
      toInsert.push({ owner_id: currentUserId(), name, pronouns: m.pronouns || '', role: m.role || '',
        color: m.color || '#db2777', symbol: m.symbol || '🌸',
        photo: (m.photo || '').length <= 650000 ? m.photo || '' : '',
        banner: (m.banner || '').length <= 650000 ? m.banner || '' : '',
        about: m.about || m.description || '', soothes: m.soothes || '', avoid: m.avoid || '',
        archived: !!m.archived, _oldId: m.id });
    });
    for (let i = 0; i < toInsert.length; i += 50) {
      const chunk = toInsert.slice(i, i + 50).map(({ _oldId, ...rest }) => rest);
      const rows = await apiFetch('/rest/v1/system_alters', { method: 'POST',
        prefer: 'return=representation', body: chunk });
      (rows || []).forEach((r, j) => { idMap[toInsert[i + j]._oldId] = r.id; });
    }
    const placeNames = {};
    SYS.places.forEach((p) => { placeNames[sysNorm(p.name)] = true; });
    const newPlaces = places.filter((p) => p.name && !placeNames[sysNorm(p.name)]).map((p) => ({
      owner_id: currentUserId(), name: p.name, description: p.description || '',
      image: (p.image || '').length <= 650000 ? p.image || '' : '',
      symbol: p.symbol || '🏡', color: p.color || '#db2777',
      x: Math.min(100, Math.max(0, Number(p.x) || 50)), y: Math.min(100, Math.max(0, Number(p.y) || 50)),
      resident_ids: (p.residentIds || p.resident_ids || []).map((id) => idMap[id]).filter(Boolean)
    }));
    if (newPlaces.length) await apiFetch('/rest/v1/system_places', { method: 'POST', body: newPlaces });
    await sysLoad(true);
    renderApp();
    announce('Import terminé : ' + toInsert.length + ' alter(s) et ' + newPlaces.length + ' lieu(x) ajoutés.');
  } catch (e) { if (msg) msg.textContent = e.message || 'Import impossible.'; }
}
function viewSysFront(view) {
  const current = {};
  SYS.front.forEach((e) => { current[e.alter_id] = e.presence; });
  const alters = SYS.alters.filter((a) => !a.archived)
    .sort((a, b) => ((current[b.id] ? 1 : 0) - (current[a.id] ? 1 : 0)) || a.name.localeCompare(b.name, 'fr'));
  view.innerHTML = backBtn('Mon système') + '<h1>Qui front ?</h1>' +
    '<p class="screen-sub">Cherche un alter, puis choisis Front, Co-front ou Co-conscient. Laisse « Absent » pour les autres.</p>' +
    '<div class="card">' + sysSearchHtml('sys-front-search', '') +
    '<p id="sys-front-count" class="muted" aria-live="polite"></p>' +
    (alters.length ? '<ul class="list">' + alters.map((a) =>
      '<li data-sys-front-row="' + sysEsc(sysNorm(a.name + ' ' + (a.pronouns || ''))) + '">' +
      '<div class="row">' + sysAvatar(a, 48) + '<span class="grow"><strong>' + sysEsc(a.name) + '</strong></span>' +
      '<label class="sr-only" for="front-' + a.id + '">Présence de ' + sysEsc(a.name) + '</label>' +
      '<select id="front-' + a.id + '" data-sys-front="' + a.id + '" style="min-height:52px">' +
      [['', 'Absent'], ['front', 'Front'], ['co-front', 'Co-front'], ['co-conscient', 'Co-conscient']]
        .map(([v, l]) => '<option value="' + v + '"' + ((current[a.id] || '') === v ? ' selected' : '') + '>' + l + '</option>').join('') +
      '</select></div></li>').join('') + '</ul>'
      : '<p class="muted">Ajoute d’abord un alter.</p>') +
    '<button type="button" class="btn btn-primary btn-big" id="sys-front-save">Enregistrer le front</button>' +
    '<p id="sys-front-msg" class="info" role="status"></p></div>';
  bindCommon(view);
  const updateCount = () => {
    const chosen = $$('[data-sys-front]', view).filter((s) => s.value).length;
    const el = $('#sys-front-count', view);
    if (el) el.textContent = chosen + ' alter(s) présent(s).';
  };
  bindAlterSearch(view, 'sys-front-search', 'data-sys-front-row');
  $$('[data-sys-front]', view).forEach((s) => s.addEventListener('change', updateCount));
  updateCount();
  $('#sys-front-save', view).addEventListener('click', async () => {
    const entries = $$('[data-sys-front]', view).filter((s) => s.value)
      .map((s) => ({ alter_id: s.dataset.sysFront, presence: s.value }));
    try {
      await apiFetch('/rest/v1/system_front?on_conflict=owner_id', { method: 'POST',
        prefer: 'resolution=merge-duplicates',
        body: { owner_id: currentUserId(), entries, updated_at: new Date().toISOString() } });
      SYS.front = entries;
      openView(viewSysteme); announce('Front enregistré.');
    } catch (e) { $('#sys-front-msg', view).textContent = e.message; }
  });
}
function viewSysAlterDetail(view, a, editable) {
  if (!a) { view.innerHTML = backBtn('Système') + '<p>Alter introuvable.</p>'; bindCommon(view); return; }
  const places = (editable ? SYS.places : (SYS.sharedData ? SYS.sharedData.places : []))
    .filter((p) => (p.resident_ids || []).includes(a.id));
  view.innerHTML = backBtn('Système') +
    (a.banner ? '<img class="sys-banner" src="' + sysEsc(a.banner) + '" alt="">' : '') +
    '<div class="card"><div class="row">' + sysAvatar(a, 72) + '<span class="grow"><h1>' + sysEsc(a.name) + '</h1>' +
    (a.pronouns ? '<p class="muted">Pronoms : ' + sysEsc(a.pronouns) + '</p>' : '') +
    (a.role ? '<p>Rôle : ' + sysEsc(a.role) + '</p>' : '') + '</span></div>' +
    (a.about ? '<h2>À propos</h2><p>' + sysEsc(a.about).replace(/\n/g, '<br>') + '</p>' : '') +
    (a.soothes ? '<h2>Ce qui l’apaise</h2><p>' + sysEsc(a.soothes).replace(/\n/g, '<br>') + '</p>' : '') +
    (a.avoid ? '<h2>À éviter</h2><p>' + sysEsc(a.avoid).replace(/\n/g, '<br>') + '</p>' : '') +
    (places.length ? '<h2>Vit dans l’inner</h2><p>' + sysEsc(places.map((p) => p.name).join(', ')) + '</p>' : '') +
    (editable ? '<button type="button" class="btn btn-primary btn-big" id="sys-alter-edit">Modifier cet alter</button>' : '') +
    '</div>';
  bindCommon(view);
  const edit = $('#sys-alter-edit', view);
  if (edit) edit.addEventListener('click', () => openView((v) => viewSysAlterForm(v, a)));
}
function viewSysAlterForm(view, a) {
  const v = a || { name: '', pronouns: '', role: '', color: '#db2777', symbol: '🌸', about: '', soothes: '', avoid: '', archived: false };
  view.innerHTML = backBtn('Mon système') + '<h1>' + (a ? 'Modifier l’alter' : 'Ajouter un alter') + '</h1>' +
    '<div class="card"><form id="sys-alter-form">' +
    '<label class="field"><span>Nom *</span><input type="text" id="sa-name" required value="' + sysEsc(v.name) + '"></label>' +
    '<label class="field"><span>Pronoms (elle, il, iel…)</span><input type="text" id="sa-pronouns" value="' + sysEsc(v.pronouns) + '"></label>' +
    '<label class="field"><span>Rôle</span><input type="text" id="sa-role" value="' + sysEsc(v.role) + '"></label>' +
    '<div class="row"><label class="field grow"><span>Couleur</span><input type="color" id="sa-color" value="' + sysEsc(v.color || '#db2777') + '"></label>' +
    '<label class="field grow"><span>Symbole</span><input type="text" id="sa-symbol" maxlength="4" value="' + sysEsc(v.symbol || '🌸') + '"></label></div>' +
    '<label class="field"><span>Photo</span><input type="file" id="sa-photo" accept="image/*"></label>' +
    (v.photo ? '<img class="sys-banner" src="' + sysEsc(v.photo) + '" alt="Photo actuelle">' : '') +
    '<label class="field"><span>Bannière</span><input type="file" id="sa-banner" accept="image/*"></label>' +
    (v.banner ? '<img class="sys-banner" src="' + sysEsc(v.banner) + '" alt="Bannière actuelle">' : '') +
    '<label class="field"><span>À propos</span><textarea id="sa-about" rows="3">' + sysEsc(v.about) + '</textarea></label>' +
    '<label class="field"><span>Ce qui l’apaise</span><textarea id="sa-soothes" rows="2">' + sysEsc(v.soothes) + '</textarea></label>' +
    '<label class="field"><span>À éviter</span><textarea id="sa-avoid" rows="2">' + sysEsc(v.avoid) + '</textarea></label>' +
    '<label class="check"><input type="checkbox" id="sa-archived"' + (v.archived ? ' checked' : '') + '> <span>Archivé (n’apparaît plus au front)</span></label>' +
    '<p id="sa-msg" class="error" role="alert"></p>' +
    '<button type="submit" class="btn btn-primary btn-big">Enregistrer</button></form>' +
    (a ? '<button type="button" class="btn btn-ghost btn-big" id="sa-delete">Supprimer cet alter</button>' : '') + '</div>';
  bindCommon(view);
  $('#sys-alter-form', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#sa-msg', view);
    try {
      const body = { owner_id: currentUserId(), name: $('#sa-name', view).value.trim(),
        pronouns: $('#sa-pronouns', view).value.trim(), role: $('#sa-role', view).value.trim(),
        color: $('#sa-color', view).value, symbol: $('#sa-symbol', view).value.trim() || '🌸',
        about: $('#sa-about', view).value.trim(), soothes: $('#sa-soothes', view).value.trim(),
        avoid: $('#sa-avoid', view).value.trim(), archived: $('#sa-archived', view).checked,
        updated_at: new Date().toISOString() };
      if (!body.name) throw new Error('Le nom est obligatoire.');
      const pf = $('#sa-photo', view).files[0], bf = $('#sa-banner', view).files[0];
      if (pf) body.photo = await sysCompressImage(pf);
      if (bf) body.banner = await sysCompressImage(bf);
      if (a) await apiFetch('/rest/v1/system_alters?id=eq.' + a.id, { method: 'PATCH', body });
      else await apiFetch('/rest/v1/system_alters', { method: 'POST', body });
      await sysLoad(true); openView(viewSysteme); announce('Alter enregistré.');
    } catch (ex) { msg.textContent = ex.message; }
  });
  const del = $('#sa-delete', view);
  if (del) del.addEventListener('click', async () => {
    if (!confirm('Supprimer définitivement cet alter ?')) return;
    try {
      await apiFetch('/rest/v1/system_alters?id=eq.' + a.id, { method: 'DELETE' });
      SYS.front = SYS.front.filter((e) => e.alter_id !== a.id);
      await sysLoad(true); openView(viewSysteme);
    } catch (e) { announce(e.message); }
  });
}
function viewSysPlaceDetail(view, p, alters, editable) {
  if (!p) { view.innerHTML = backBtn('Système') + '<p>Lieu introuvable.</p>'; bindCommon(view); return; }
  const residents = (p.resident_ids || []).map((id) => sysAlterById(id, alters)).filter(Boolean);
  view.innerHTML = backBtn('Système') + '<h1>' + sysEsc(p.symbol || '🏡') + ' ' + sysEsc(p.name) + '</h1>' +
    '<div class="card">' + (p.image ? '<img class="sys-banner" src="' + sysEsc(p.image) + '" alt="">' : '') +
    (p.description ? '<p>' + sysEsc(p.description).replace(/\n/g, '<br>') + '</p>' : '') +
    '<h2>Alters qui y vivent</h2>' + (residents.length
      ? '<ul class="list">' + residents.map((r) => '<li><div class="row">' + sysAvatar(r, 48) +
        '<strong class="grow">' + sysEsc(r.name) + '</strong></div></li>').join('') + '</ul>'
      : '<p class="muted">Personne pour l’instant.</p>') +
    (editable ? '<button type="button" class="btn btn-primary btn-big" id="sys-place-edit">Modifier ce lieu</button>' : '') + '</div>';
  bindCommon(view);
  const edit = $('#sys-place-edit', view);
  if (edit) edit.addEventListener('click', () => openView((v) => viewSysPlaceForm(v, p)));
}
function viewSysPlaceForm(view, p) {
  const v = p || { name: '', description: '', symbol: '🏡', color: '#db2777', x: 50, y: 50, resident_ids: [] };
  const residents = v.resident_ids || [];
  const alters = SYS.alters.filter((a) => !a.archived || residents.includes(a.id))
    .sort((a, b) => (residents.includes(b.id) - residents.includes(a.id)) || a.name.localeCompare(b.name, 'fr'));
  view.innerHTML = backBtn('Mon système') + '<h1>' + (p ? 'Modifier le lieu' : 'Ajouter un lieu') + '</h1>' +
    '<div class="card"><form id="sys-place-form">' +
    '<label class="field"><span>Nom du lieu *</span><input type="text" id="sp-name" required value="' + sysEsc(v.name) + '"></label>' +
    '<label class="field"><span>Description</span><textarea id="sp-desc" rows="3">' + sysEsc(v.description) + '</textarea></label>' +
    '<div class="row"><label class="field grow"><span>Symbole</span><input type="text" id="sp-symbol" maxlength="4" value="' + sysEsc(v.symbol || '🏡') + '"></label>' +
    '<label class="field grow"><span>Couleur</span><input type="color" id="sp-color" value="' + sysEsc(v.color || '#db2777') + '"></label></div>' +
    '<label class="field"><span>Image du lieu</span><input type="file" id="sp-image" accept="image/*"></label>' +
    (v.image ? '<img class="sys-banner" src="' + sysEsc(v.image) + '" alt="Image actuelle">' : '') +
    '<p><strong>Position sur la carte</strong><br><span class="muted">Touche la carte pour poser le lieu, ou utilise les curseurs.</span></p>' +
    '<div class="sys-map" id="sp-map" role="button" tabindex="0" aria-label="Carte : toucher pour placer le lieu">' +
    '<span class="sys-place sys-place-preview" id="sp-preview" style="left:' + Number(v.x) + '%;top:' + Number(v.y) + '%"><strong>' + sysEsc(v.name || 'Lieu') + '</strong></span></div>' +
    '<label class="field"><span>Horizontal</span><input type="range" id="sp-x" min="2" max="98" value="' + Number(v.x) + '"></label>' +
    '<label class="field"><span>Vertical</span><input type="range" id="sp-y" min="2" max="98" value="' + Number(v.y) + '"></label>' +
    '<h2>Alters qui y vivent</h2>' + sysSearchHtml('sp-resident-search', '') +
    (alters.length ? alters.map((a) =>
      '<label class="check" data-sp-row="' + sysEsc(sysNorm(a.name + ' ' + (a.pronouns || ''))) + '">' +
      '<input type="checkbox" data-sp-resident value="' + a.id + '"' + (residents.includes(a.id) ? ' checked' : '') + '> ' +
      '<span>' + sysEsc(a.name) + (a.pronouns ? ' (' + sysEsc(a.pronouns) + ')' : '') + '</span></label>').join('')
      : '<p class="muted">Ajoute d’abord un alter.</p>') +
    '<p id="sp-msg" class="error" role="alert"></p>' +
    '<button type="submit" class="btn btn-primary btn-big">Enregistrer</button></form>' +
    (p ? '<button type="button" class="btn btn-ghost btn-big" id="sp-delete">Supprimer ce lieu</button>' : '') + '</div>';
  bindCommon(view);
  bindAlterSearch(view, 'sp-resident-search', 'data-sp-row');
  const preview = $('#sp-preview', view), xIn = $('#sp-x', view), yIn = $('#sp-y', view);
  const syncPreview = () => { preview.style.left = xIn.value + '%'; preview.style.top = yIn.value + '%'; };
  xIn.addEventListener('input', syncPreview); yIn.addEventListener('input', syncPreview);
  const map = $('#sp-map', view);
  const placeFromEvent = (e) => {
    const r = map.getBoundingClientRect();
    xIn.value = Math.min(98, Math.max(2, Math.round((e.clientX - r.left) / r.width * 100)));
    yIn.value = Math.min(98, Math.max(2, Math.round((e.clientY - r.top) / r.height * 100)));
    syncPreview();
  };
  map.addEventListener('click', placeFromEvent);
  map.addEventListener('pointermove', (e) => { if (e.buttons) placeFromEvent(e); });
  $('#sys-place-form', view).addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = { owner_id: currentUserId(), name: $('#sp-name', view).value.trim(),
        description: $('#sp-desc', view).value.trim(), symbol: $('#sp-symbol', view).value.trim() || '🏡',
        color: $('#sp-color', view).value, x: Number(xIn.value), y: Number(yIn.value),
        resident_ids: $$('[data-sp-resident]:checked', view).map((c) => c.value),
        updated_at: new Date().toISOString() };
      if (!body.name) throw new Error('Le nom du lieu est obligatoire.');
      const f = $('#sp-image', view).files[0];
      if (f) body.image = await sysCompressImage(f);
      if (p) await apiFetch('/rest/v1/system_places?id=eq.' + p.id, { method: 'PATCH', body });
      else await apiFetch('/rest/v1/system_places', { method: 'POST', body });
      SYS.tab = 'inner';
      await sysLoad(true); openView(viewSysteme); announce('Lieu enregistré.');
    } catch (ex) { $('#sp-msg', view).textContent = ex.message; }
  });
  const del = $('#sp-delete', view);
  if (del) del.addEventListener('click', async () => {
    if (!confirm('Supprimer définitivement ce lieu ?')) return;
    try {
      await apiFetch('/rest/v1/system_places?id=eq.' + p.id, { method: 'DELETE' });
      SYS.tab = 'inner'; await sysLoad(true); openView(viewSysteme);
    } catch (e) { announce(e.message); }
  });
}
function systemSettingsHtml() {
  const cur = SYS.profile ? SYS.profile.is_system : null;
  return '<div class="card settings-group"><h2>Système et alters</h2>' +
    '<p>' + (cur === true ? 'Tu es noté·e comme <strong>système</strong> : tu peux noter tes alters, ton front et ton inner world, et inviter des proches à les regarder.'
      : cur === false ? 'Tu es noté·e comme <strong>non-système</strong> : tu peux regarder les systèmes des personnes qui t’invitent.'
      : 'Tu n’as pas encore choisi. Tu peux le faire ici ou sur l’accueil.') + '</p>' +
    '<div class="row"><button type="button" class="btn ' + (cur === true ? 'btn-primary' : 'btn-ghost') + '" id="set-sys-yes">Je suis un système</button>' +
    '<button type="button" class="btn ' + (cur === false ? 'btn-primary' : 'btn-ghost') + '" id="set-sys-no">Je ne suis pas un système</button></div>' +
    '<button type="button" class="btn btn-ghost btn-big" data-action="go-systeme">Ouvrir l’espace système</button>' +
    '<p id="set-sys-msg" class="info" role="status"></p></div>';
}
function bindSystemSettings(view) {
  if (!SYS.loaded) sysLoad().then(() => { if (currentView === viewSettings) renderApp(); });
  const choose = async (v) => {
    try { await sysSetChoice(v); renderApp(); announce('Choix enregistré.'); }
    catch (e) { const m = $('#set-sys-msg', view); if (m) m.textContent = e.message; }
  };
  const y = $('#set-sys-yes', view), n = $('#set-sys-no', view);
  if (y) y.addEventListener('click', () => choose(true));
  if (n) n.addEventListener('click', () => choose(false));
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
      else if (a === 'go-systeme') openView(viewSysteme);
      else if (a === 'go-jd') openJourDifficile('app');
    });
  });
}

/* ============ Initialisation ============ */
function parseRecoveryHash() {
  // Lien « mot de passe oublié » : Supabase renvoie les jetons dans le fragment d'URL.
  if (!location.hash || location.hash.indexOf('access_token=') === -1) return false;
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  const access = params.get('access_token');
  if (!access) return false;
  saveSession({
    access_token: access,
    refresh_token: params.get('refresh_token'),
    expires_at: Number(params.get('expires_at')) || (Math.floor(Date.now() / 1000) + Number(params.get('expires_in') || 3600)),
    user: null
  });
  try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { /* rien */ }
  return true;
}
async function initRemoteSession() {
  const recovered = parseRecoveryHash();
  let sess = loadSession();
  if (!sess) { S.session = false; save(); return; }
  sess = await ensureFreshSession();
  if (!sess) { S.session = false; save(); return; }
  if (!sess.user) {
    try {
      const user = await authFetch('/auth/v1/user', { method: 'GET', useSession: true });
      sess.user = user;
      saveSession(sess);
    } catch (e) { S.session = false; save(); return; }
  }
  if (!S.account || S.account.uid !== sess.user.id) {
    S.account = { id: sess.user.email || '', remote: true, uid: sess.user.id, roles: { aide: false, aidant: false } };
  }
  S.session = true;
  save();
  await syncAll();
  if (recovered) {
    announce('Te revoilà. Choisis ton nouveau mot de passe dans Paramètres, section Compte.');
    setTimeout(() => { if (S.session && !locked) openView(viewSettings); }, 600);
  }
}
function init() {
  hideReminder();
  setupListenMode();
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
  window.addEventListener('online', () => { flushOutbox().then(() => syncAll()); });
  window.addEventListener('hashchange', () => {
    const t = notifTargetFromUrl(location.hash);
    if (t) applyNotifTarget(t);
  });
  const start = () => {
    try {
      const code = new URLSearchParams(location.search).get('systeme');
      if (code) SYS.pendingCode = code;
    } catch (e) { /* rien */ }
    // Lien profond d'une notification (#notif-binome, #notif-agenda…)
    const nt = notifTargetFromUrl(location.hash);
    if (nt) pendingNotifTarget = nt;
    // Raccourcis du manifeste (#jour-difficile, #humeur)
    if (location.hash === '#jour-difficile') openJourDifficile(S.session ? 'app' : 'welcome');
    else if (S.session) maybeLock();
    else showScreen('welcome');
    if (location.hash === '#humeur' && S.session && !locked) openView(viewMood);
  };
  if (isRemoteEnabled()) {
    initRemoteSession().then(start).catch(start);
  } else {
    start();
  }
}
document.addEventListener('DOMContentLoaded', init);

/* Export pour les tests automatisés (ignoré dans le navigateur). */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    isRemoteEnabled, supabaseHeaders, authFetch, apiFetch, refreshSession,
    ensureFreshSession, loadSession, saveSession, loginIdentifierError,
    supabaseSignUp, supabaseSignIn, supabaseSignOut, supabaseRecover,
    sendMoodRemote, sendMoodSupport, getInvitation, acceptInvitation,
    createInvitation, generateInvitationCode, normalizeInvitationCode,
    loadOutbox, queueOutbox, flushOutbox, moodToLocal, agendaToLocal,
    medToLocal, doseDayString, pushMedRemote, pushDoseRemote,
    pushFicheRemote, syncMeds, syncFiche, syncCommunity, syncRepriseNotes,
    pushRepriseNote, syncAll,
    urlBase64ToUint8Array, arrayBufferToBase64Url, pushSupported,
    pushNeedsInstall, enablePush, disablePush, refreshPushState,
    savePushSubscription, pushSubscriptionBody, getCurrentPushSubscription,
    notifTargetFromUrl, PUSH_TYPES,
    APP_VERSION, splitSentences, collectReadableChunks, speakChunks,
    pauseReading, resumeReading, stopReading, readCurrentPage,
    viewSettings, viewAccueil, viewFicheDetail, viewMood, goTab, openView,
    viewCommunaute, viewForumCircle, viewForumTopic, joinCircleAndEnter,
    getState: () => S
  };
}
