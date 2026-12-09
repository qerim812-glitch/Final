/* The Social Circle — browser app. Talks to Supabase directly; Row Level
   Security on every table is the real access control. Classic script. */

const THEME_KEY = 'socialCircleTheme'; // only thing kept in localStorage

const sb = (window.supabase && window.SC_CONFIG)
  ? window.supabase.createClient(window.SC_CONFIG.supabaseUrl, window.SC_CONFIG.supabaseKey)
  : null;

const REPORT_REASONS = ['inappropriate_behavior', 'harassment', 'fake_profile', 'spam', 'no_show', 'safety_concern', 'other'];
const DONATION_METHODS = ['stripe', 'bank', 'card', 'paypal', 'wallets', 'bitcoin', 'crypto', 'online'];
const REPORT_STATUSES = ['open', 'reviewing', 'actioned', 'dismissed'];
const DONATION_STATUSES = ['pending', 'confirmed', 'failed', 'refunded'];
const BOOKING_STATUSES = ['confirmed', 'cancelled', 'completed'];
const CHAT_LIMIT = 10;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const state = {
  session: null,
  user: null,
  profile: null,
  venues: [],
  locations: [],
  bookings: [],
  favorites: [],
};
let selectedPlace = null;
let dmPeer = '';
let adminMfaFactorId = '';
let adminTabsReady = false;

/* ── Small helpers ─────────────────────────────────────────────────────── */
// Only http(s) URLs may reach an href/src; anything else becomes '#'.
function safeUrl(url) {
  try {
    const u = new URL(String(url ?? ''), window.location.origin);
    return u.protocol === 'https:' || u.protocol === 'http:' ? escapeHTML(u.href) : '#';
  } catch {
    return '#';
  }
}

function escapeHTML(str) {
  const map = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' };
  return String(str ?? '').replace(/[&<>"']/g, (c) => map[c]);
}

function showToast(message, type = 'info') {
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

function errText(error, fallback) {
  return (error && (error.message || error.error_description)) || fallback || 'Something went wrong';
}

// Runs a Supabase query; toasts and returns null on error.
async function run(query, fallbackMsg) {
  try {
    const { data, error } = await query;
    if (error) { showToast(errText(error, fallbackMsg), 'error'); return null; }
    return data ?? [];
  } catch (err) {
    showToast(errText(err, fallbackMsg), 'error');
    return null;
  }
}

function localISODate(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function ageFromDob(dob) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dob || ''));
  if (!m) return null;
  const now = new Date();
  let age = now.getFullYear() - Number(m[1]);
  const md = (now.getMonth() + 1) * 100 + now.getDate();
  if (md < Number(m[2]) * 100 + Number(m[3])) age--;
  return age;
}

function fmtTime(t) { return String(t || '').slice(0, 5); }
function fmtDateTime(ts) { return ts ? new Date(ts).toLocaleString() : '—'; }

function showError(el, msg) {
  if (!el) { if (msg) showToast(msg, 'error'); return; }
  el.textContent = msg || '';
  el.style.display = msg ? 'block' : 'none';
}

function pageName() {
  const p = window.location.pathname.split('/').pop() || 'index.html';
  return p.replace('.html', '') || 'index';
}

window.addEventListener('unhandledrejection', (e) => {
  e.preventDefault();
  showToast(errText(e.reason, 'Unexpected error'), 'error');
});

/* ── Theme / nav ───────────────────────────────────────────────────────── */
function applyTheme(theme) {
  const isDark = theme === 'dark';
  document.body.classList.toggle('dark-mode', isDark);
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
  const btn = document.getElementById('theme-toggle');
  if (btn) btn.textContent = isDark ? '🌙' : '☀️';
}
function initDarkMode() {
  let saved = 'dark';
  try { saved = localStorage.getItem(THEME_KEY) || 'dark'; } catch {}
  applyTheme(saved);
}
function toggleDarkMode() {
  const nextIsDark = !document.body.classList.contains('dark-mode');
  const next = nextIsDark ? 'dark' : 'light';
  try { localStorage.setItem(THEME_KEY, next); } catch {}
  applyTheme(next);
  showToast(nextIsDark ? 'Dark mode on' : 'Light mode on');
}
function toggleNavMenu(event) {
  const toggle = event.currentTarget;
  const nav = toggle.closest('.pill-nav');
  const isOpen = nav.classList.toggle('is-open');
  toggle.setAttribute('aria-expanded', String(isOpen));
}

function setupNavigationState() {
  const name = pageName() === 'index' ? 'home' : pageName();
  document.querySelectorAll('.nav-links a, .side-item, .pill-nav-link').forEach((link) => {
    const target = link.dataset.page || link.dataset.side;
    if (target) link.classList.toggle('active', target === name);
  });
}

async function updateAdminNavLink() {
  const links = document.querySelectorAll('.pill-nav-admin');
  if (!links.length || !state.session) return;
  try {
    const { data, error } = await sb.rpc('is_admin_account');
    links.forEach((l) => l.classList.toggle('hidden', error ? true : !data));
  } catch {}
}

/* ── Session / profile ─────────────────────────────────────────────────── */
async function loadSession() {
  try {
    const { data, error } = await sb.auth.getSession();
    if (error) { showToast(errText(error, 'Session error'), 'error'); return null; }
    state.session = data.session || null;
    state.user = state.session ? state.session.user : null;
    return state.session;
  } catch (err) {
    showToast(errText(err, 'Session error'), 'error');
    return null;
  }
}

async function fetchProfile(uid) {
  const { data, error } = await sb.from('profiles')
    .select('id, email, display_name, date_of_birth, gender, is_suspended, created_at')
    .eq('id', uid).maybeSingle();
  if (error) throw error;
  return data;
}

async function loadProfile() {
  if (!state.user) return null;
  try {
    state.profile = await fetchProfile(state.user.id);
  } catch (err) {
    showToast(errText(err, 'Could not load your profile'), 'error');
    state.profile = null;
  }
  return state.profile;
}

async function signOutQuietly() {
  try { await sb.auth.signOut(); } catch {}
  state.session = null; state.user = null; state.profile = null;
}

function logActivity(action) {
  if (!state.user) return;
  try {
    sb.from('activity_log').insert({ user_id: state.user.id, action })
      .then(() => {}, () => {});
  } catch {}
}

/* ── Venues, locations, bookings, favorites ────────────────────────────── */
async function loadVenues() {
  const [venues, locations] = await Promise.all([
    run(sb.from('venues')
      .select('slug, name, description, image_url, location_url, min_age, max_age, capacity, active_count, total_bookings, has_locations_dropdown, age_breakdown')
      .eq('is_active', true).order('name'), 'Could not load venues'),
    run(sb.from('venue_locations').select('id, venue_slug, name').eq('is_active', true).order('name'),
      'Could not load locations'),
  ]);
  state.venues = venues || [];
  state.locations = locations || [];
}

async function loadBookings() {
  if (!state.user) return;
  const data = await run(sb.from('bookings')
    .select('id, venue_slug, location_id, booking_date, booking_time, party_size, status, created_at')
    .eq('user_id', state.user.id)
    .order('booking_date', { ascending: false }), 'Could not load bookings');
  state.bookings = data || [];
}

async function loadFavorites() {
  if (!state.user) return;
  const data = await run(sb.from('favorites').select('venue_slug').eq('user_id', state.user.id),
    'Could not load favorites');
  state.favorites = (data || []).map((f) => f.venue_slug);
}

function venueName(slug) {
  const v = state.venues.find((x) => x.slug === slug);
  return v ? v.name : slug;
}
function locationName(id) {
  const l = state.locations.find((x) => x.id === id);
  return l ? l.name : '';
}
function locationsFor(slug) {
  return state.locations.filter((l) => l.venue_slug === slug);
}

async function toggleFavorite(slug) {
  if (!state.user) { showToast('Please sign in to save favorites', 'error'); return; }
  const isFav = state.favorites.includes(slug);
  const query = isFav
    ? sb.from('favorites').delete().eq('user_id', state.user.id).eq('venue_slug', slug)
    : sb.from('favorites').insert({ user_id: state.user.id, venue_slug: slug });
  const res = await run(query, 'Could not update favorite');
  if (res === null) return;
  state.favorites = isFav ? state.favorites.filter((s) => s !== slug) : state.favorites.concat(slug);
  updateFavoriteButtons();
  updateAccountUI();
  showToast(isFav ? 'Removed from favorites' : 'Added to favorites', 'success');
}
function updateFavoriteButtons() {
  document.querySelectorAll('.favorite-btn').forEach((btn) => {
    const isFav = state.favorites.includes(btn.dataset.venue);
    btn.classList.toggle('active', isFav);
    btn.textContent = isFav ? '★' : '☆';
  });
}

function filterVenues(term) {
  const q = term.toLowerCase().trim();
  return q
    ? state.venues.filter((v) => v.name.toLowerCase().includes(q) || (v.description || '').toLowerCase().includes(q))
    : state.venues;
}

/* ── Password strength ─────────────────────────────────────────────────── */
function calculatePasswordStrength(password) {
  let s = 0;
  if (password.length >= 8) s++;
  if (password.length >= 12) s++;
  if (/[A-Z]/.test(password)) s++;
  if (/[0-9]/.test(password)) s++;
  if (/[^a-zA-Z0-9]/.test(password)) s++;
  return s >= 4 ? 'strong' : s >= 2 ? 'good' : 'fair';
}
const STRENGTH_PERCENT = { fair: 33, good: 66, strong: 100 };
function updateStrengthBar(barId, password) {
  const bar = document.getElementById(barId);
  if (!bar) return null;
  const s = password ? calculatePasswordStrength(password) : '';
  bar.className = s ? `strength-bar ${s}` : 'strength-bar';
  const meter = bar.closest('.strength-meter');
  if (meter) meter.setAttribute('aria-valuenow', String(STRENGTH_PERCENT[s] || 0));
  return s;
}
function showPasswordStrength(password) {
  if (!document.getElementById('password-strength-bar')) return;
  updateStrengthBar('password-strength-bar', password);
  showError(document.getElementById('registration-password-error'), '');
}

/* ── Venue cards / pages ───────────────────────────────────────────────── */
function createCardHTML(place, showActions) {
  const slug = escapeHTML(place.slug);
  let selectHTML = '';
  if (place.has_locations_dropdown) {
    const locs = locationsFor(place.slug);
    selectHTML = `
      <div class="card-location-select">
        <label>Select Specific Location:</label>
        <select id="card-select-${slug}">
          ${locs.map((l) => `<option value="${escapeHTML(l.id)}">${escapeHTML(l.name)}</option>`).join('')}
        </select>
      </div>`;
  }
  const isFav = state.favorites.includes(place.slug);
  const favBtn = `<button class="favorite-btn${isFav ? ' active' : ''}" data-venue="${slug}" onclick="event.stopPropagation(); toggleFavorite(this.dataset.venue)" aria-label="Toggle favorite">${isFav ? '★' : '☆'}</button>`;
  return `
    <div class="card">
      ${favBtn}
      <div class="card-image-wrap">
        <img src="${safeUrl(place.image_url)}" alt="${escapeHTML(place.name)}" loading="lazy">
      </div>
      <div class="card-body">
        <div class="live-counter">
          <span class="pulse"></span>
          <span id="counter-${slug}">${Number(place.active_count) || 0}</span> people here now
        </div>
        <h3 class="card-title">${escapeHTML(place.name)}</h3>
        <p class="card-text">${escapeHTML(place.description)}</p>
        ${selectHTML}
        <div class="badge-age">Age: <strong>${Number(place.min_age) || 0}–${Number(place.max_age) || 0}</strong></div>
        <a href="${safeUrl(place.location_url)}" target="_blank" rel="noopener noreferrer" class="map-link">📍 Google Maps</a>
        <a class="btn-primary" href="detail.html?id=${encodeURIComponent(place.slug)}">${showActions ? 'Book Here' : 'View Place'}</a>
      </div>
    </div>`;
}

function renderFilteredVenues(venues) {
  const container = document.getElementById('booking-grid');
  if (!container) return;
  container.innerHTML = venues.length
    ? venues.map((p) => createCardHTML(p, true)).join('')
    : '<p class="muted">No venues found.</p>';
  updateFavoriteButtons();
}
function renderFeaturedHome() {
  const container = document.getElementById('home-featured-grid');
  if (!container) return;
  container.innerHTML = state.venues.slice(0, 3).map((p) => createCardHTML(p, false)).join('');
}
function renderBookingList() {
  if (document.getElementById('booking-grid')) renderFilteredVenues(state.venues);
}

function loadDetailPageFromQuery() {
  const detailHeader = document.getElementById('detail-header');
  if (!detailHeader) return;
  const slug = new URLSearchParams(window.location.search).get('id') || '';
  selectedPlace = state.venues.find((p) => p.slug === slug) || null;

  showError(document.getElementById('booking-error'), '');
  const form = document.getElementById('reservation-form');
  if (!selectedPlace) {
    detailHeader.innerHTML = '<h1>Venue not found</h1><p class="detail-sub">This place does not exist or is not taking bookings. <a href="booking.html">See all venues</a>.</p>';
    if (form) form.classList.add('hidden');
    return;
  }
  if (form) form.classList.remove('hidden');

  const locationContainer = document.getElementById('location-select-container');
  const locationSelect = document.getElementById('booking-location');
  if (selectedPlace.has_locations_dropdown) {
    if (locationContainer) locationContainer.style.display = 'block';
    if (locationSelect) {
      locationSelect.innerHTML = '<option value="" disabled selected>Choose a location</option>' +
        locationsFor(selectedPlace.slug).map((l) => `<option value="${escapeHTML(l.id)}">${escapeHTML(l.name)}</option>`).join('');
      locationSelect.required = true;
    }
  } else {
    if (locationContainer) locationContainer.style.display = 'none';
    if (locationSelect) { locationSelect.innerHTML = ''; locationSelect.required = false; }
  }

  const breakdown = selectedPlace.age_breakdown && typeof selectedPlace.age_breakdown === 'object' ? selectedPlace.age_breakdown : {};
  const ageBreakdownHtml = Object.entries(breakdown).map(([range, count]) => `
      <div class="stat-box">
        <div class="number">${Number(count) || 0}</div>
        <div class="label">Age ${escapeHTML(range)} Joined</div>
      </div>`).join('');

  detailHeader.innerHTML = `
    <h1>${escapeHTML(selectedPlace.name)}</h1>
    <p class="detail-sub">${escapeHTML(selectedPlace.description)}</p>
    <a href="${safeUrl(selectedPlace.location_url)}" target="_blank" rel="noopener noreferrer" class="map-link">📍 Open in Google Maps</a>
    <h4>Live age counter for ${escapeHTML(selectedPlace.name)}</h4>
    <div class="stats-grid">
      <div class="stat-box">
        <div class="number" id="detail-active-count">${Number(selectedPlace.active_count) || 0}</div>
        <div class="label">Total live guests</div>
      </div>
      ${ageBreakdownHtml}
      <div class="stat-box">
        <div class="number">${Number(selectedPlace.min_age) || 0}–${Number(selectedPlace.max_age) || 0}</div>
        <div class="label">Required age</div>
      </div>
    </div>`;

  const otherPlaces = document.getElementById('detail-other-places-grid');
  if (otherPlaces) {
    otherPlaces.innerHTML = state.venues
      .filter((p) => p.slug !== selectedPlace.slug)
      .map((p) => createCardHTML(p, true)).join('');
  }
  const emailInput = document.getElementById('user-email');
  if (emailInput && state.profile) emailInput.value = state.profile.email;
  const ageInput = document.getElementById('user-age-display');
  if (ageInput && state.profile) ageInput.value = String(ageFromDob(state.profile.date_of_birth) ?? '');
}

async function handleBookingSubmit(event) {
  event.preventDefault();
  if (!selectedPlace || !state.profile) return;
  const bookingError = document.getElementById('booking-error');
  const age = ageFromDob(state.profile.date_of_birth);
  if (age === null || age < selectedPlace.min_age || age > selectedPlace.max_age) {
    showError(bookingError, `You are outside of this venue's age range (${selectedPlace.min_age}–${selectedPlace.max_age}). You cannot book here.`);
    return;
  }
  showError(bookingError, '');
  const date = document.getElementById('booking-date').value;
  const time = document.getElementById('booking-time').value;
  const party = Number(document.getElementById('booking-party')?.value || 1);
  const locSelect = document.getElementById('booking-location');
  const locationId = selectedPlace.has_locations_dropdown && locSelect ? locSelect.value : '';
  if (!date || !time) return showToast('Please choose a date and time.', 'error');
  if (!Number.isInteger(party) || party < 1 || party > 20) return showToast('Party size must be 1 to 20.', 'error');
  if (selectedPlace.has_locations_dropdown && !locationId) return showToast('Please choose a location.', 'error');

  const booking = await run(sb.rpc('book_venue', {
    p_venue_slug: selectedPlace.slug,
    p_booking_date: date,
    p_booking_time: time,
    p_party_size: party,
    p_location_id: locationId || null,
  }), 'Could not create booking');
  if (booking === null) return;
  await loadBookings();

  const modal = document.getElementById('booking-confirmation-modal');
  if (modal) {
    const loc = locationId ? ` — ${locationName(locationId)}` : '';
    document.getElementById('confirm-place').textContent = selectedPlace.name + loc;
    document.getElementById('confirm-date').textContent = date;
    document.getElementById('confirm-time').textContent = time;
    document.getElementById('confirm-email').textContent = state.profile.email;
    document.getElementById('confirm-userid').textContent = state.profile.id;
    modal.style.display = 'flex';
  } else {
    showToast('Booking confirmed!', 'success');
  }
}

/* ── Account page ──────────────────────────────────────────────────────── */
function upcomingBookings() {
  const today = localISODate();
  return state.bookings
    .filter((b) => b.status === 'confirmed' && b.booking_date >= today)
    .sort((a, b) => (a.booking_date + a.booking_time).localeCompare(b.booking_date + b.booking_time));
}

function updateAccountUI() {
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  const p = state.profile;
  set('stat-bookings', state.bookings.length);
  set('stat-favorites', state.favorites.length);
  set('stat-member', p && p.created_at ? new Date(p.created_at).toLocaleDateString() : 'Today');
  set('stat-reviews', 0);
  if (!document.getElementById('display-user-email')) return;
  const next = upcomingBookings()[0];
  set('display-user-name', p ? p.display_name : '—');
  set('display-user-id', p ? p.id : '—');
  set('display-user-email', p ? p.email : 'Not Registered');
  set('display-user-password', '••••••••');
  const age = p ? ageFromDob(p.date_of_birth) : null;
  set('display-user-age', age === null ? 'Not Specified' : String(age));
  const g = p && p.gender;
  set('display-user-gender', g === 'male' ? 'Male' : g === 'female' ? 'Female' : 'Not Specified');
  set('display-user-booking', next ? venueName(next.venue_slug) + (next.location_id ? ` — ${locationName(next.location_id)}` : '') : 'None');
  set('display-user-date', next ? next.booking_date : 'N/A');
  set('display-user-time', next ? fmtTime(next.booking_time) : 'N/A');
  const emailInput = document.getElementById('user-email');
  if (emailInput && p && !emailInput.value) emailInput.value = p.email;
  const nameInput = document.getElementById('user-display-name');
  if (nameInput && p && !nameInput.value) nameInput.value = p.display_name;
  renderBookingHistory();
}

function renderBookingHistory() {
  const container = document.getElementById('booking-history');
  if (!container) return;
  if (!state.bookings.length) {
    container.innerHTML = '<p class="muted">No bookings yet. Head to Bookings to make one!</p>';
    return;
  }
  const today = localISODate();
  container.innerHTML = '<div class="history-list">' + state.bookings.map((b) => {
    const loc = b.location_id ? locationName(b.location_id) : '';
    const canCancel = b.status === 'confirmed' && b.booking_date >= today;
    return `
      <div class="history-item">
        <strong>${escapeHTML(venueName(b.venue_slug))}${loc ? ` — ${escapeHTML(loc)}` : ''}</strong>
        <small>📅 ${escapeHTML(b.booking_date)} at ${escapeHTML(fmtTime(b.booking_time))} · 👥 ${Number(b.party_size) || 1} · ${escapeHTML(b.status)}</small>
        ${canCancel ? `<button type="button" class="link-danger" data-cancel-booking="${escapeHTML(b.id)}">Cancel</button>` : ''}
      </div>`;
  }).join('') + '</div>';
  container.onclick = (e) => {
    const btn = e.target.closest('[data-cancel-booking]');
    if (btn) cancelMyBooking(btn.dataset.cancelBooking);
  };
}

async function cancelMyBooking(id) {
  if (!confirm('Cancel this booking?')) return;
  const res = await run(sb.from('bookings').update({ status: 'cancelled' }).eq('id', id).eq('user_id', state.user.id),
    'Could not cancel booking');
  if (res === null) return;
  showToast('Booking cancelled', 'success');
  await loadBookings();
  updateAccountUI();
}

async function handleDisplayNameSubmit(event) {
  event.preventDefault();
  const name = (document.getElementById('user-display-name')?.value || '').trim();
  if (name.length < 2 || name.length > 40) return showToast('Display name must be 2–40 characters.', 'error');
  const res = await run(sb.from('profiles').update({ display_name: name }).eq('id', state.user.id),
    'Could not update display name');
  if (res === null) return;
  state.profile.display_name = name;
  updateAccountUI();
  showToast('✅ Display name updated', 'success');
}

async function handleProfileEdit(event) {
  event.preventDefault();
  const email = (document.getElementById('user-email')?.value || '').trim();
  const password = document.getElementById('user-password')?.value || '';
  const confirmPw = document.getElementById('profile-confirm-password')?.value || '';
  const currentInput = document.getElementById('profile-current-password');
  const currentPassword = currentInput ? currentInput.value : '';
  if (!state.profile) return;

  const updates = {};
  if (email && email.toLowerCase() !== String(state.profile.email).toLowerCase()) {
    if (email.length < 6 || !email.includes('@')) return showToast('Please enter a valid email.', 'error');
    updates.email = email;
  }
  if (password) {
    if (password.length < 8) return showToast('Password must be at least 8 characters.', 'error');
    if (password !== confirmPw) return showToast('Passwords do not match.', 'error');
    updates.password = password;
  }
  if (!Object.keys(updates).length) return showToast('Nothing to change.', 'info');
  if (!currentPassword) return showToast('Enter your current password to save changes.', 'error');

  try {
    const { error: authError } = await sb.auth.signInWithPassword({ email: state.profile.email, password: currentPassword });
    if (authError) return showToast('Current password is incorrect.', 'error');
    const { error } = await sb.auth.updateUser(updates, { emailRedirectTo: window.location.origin + '/' });
    if (error) return showToast(errText(error, 'Could not update account'), 'error');
  } catch (err) {
    return showToast(errText(err, 'Could not update account'), 'error');
  }
  if (currentInput) currentInput.value = '';
  ['user-password', 'profile-confirm-password'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
  updateStrengthBar('profile-password-strength', '');
  showToast(updates.email
    ? '✅ Saved. Check your email to confirm the new address.'
    : '✅ Password updated', 'success');
}

async function exportUserData() {
  if (!state.user) return;
  const uid = state.user.id;
  const [profile, bookings, favorites, donations, reports] = await Promise.all([
    run(sb.from('profiles').select('*').eq('id', uid).maybeSingle(), 'Could not export profile'),
    run(sb.from('bookings').select('*').eq('user_id', uid), 'Could not export bookings'),
    run(sb.from('favorites').select('*').eq('user_id', uid), 'Could not export favorites'),
    run(sb.from('donations').select('*').eq('user_id', uid), 'Could not export donations'),
    run(sb.from('reports').select('*').eq('reporter_id', uid), 'Could not export reports'),
  ]);
  if ([profile, bookings, favorites, donations, reports].some((x) => x === null)) return;
  const payload = { exported_at: new Date().toISOString(), profile, bookings, favorites, donations, reports };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `social-circle-data-${localISODate()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Data exported', 'success');
}

async function handleDeleteAccount() {
  if (!confirm('Permanently delete your account and all of your data? This cannot be undone.')) return;
  const res = await run(sb.rpc('delete_my_account'), 'Could not delete account');
  if (res === null) return;
  await signOutQuietly();
  showToast('Your account was deleted', 'success');
  setTimeout(() => window.location.replace('index.html'), 900);
}

async function handleLogout() {
  if (!confirm('Are you sure you want to logout?')) return;
  const btn = document.getElementById('logout-btn');
  if (btn) { btn.disabled = true; btn.innerHTML = '<span class="spinner"></span> Logging out…'; }
  try {
    const { error } = await sb.auth.signOut();
    if (error) showToast(errText(error, 'Logout failed'), 'error');
  } catch (err) {
    showToast(errText(err, 'Logout failed'), 'error');
  }
  showToast('Logged out', 'success');
  setTimeout(() => (window.location.href = 'index.html'), 700);
}

/* ── Sign up / sign in ─────────────────────────────────────────────────── */
async function handleInitialRegistration(event) {
  event.preventDefault();
  const email = document.getElementById('initial-email').value.trim();
  const password = document.getElementById('initial-password').value;
  const confirmPassword = document.getElementById('confirm-password').value;
  const displayName = (document.getElementById('initial-display-name')?.value || '').trim();
  const dob = document.getElementById('initial-dob')?.value || '';
  const gender = document.getElementById('initial-gender')?.value || '';
  const emailError = document.getElementById('registration-email-error');
  const passwordError = document.getElementById('registration-password-error');
  const dobError = document.getElementById('registration-dob-error');
  const successBox = document.getElementById('signup-success');
  showError(successBox, '');

  let hasError = false;
  if (email.length < 6 || !email.includes('@')) { showError(emailError, 'Please enter a valid email.'); hasError = true; }
  else showError(emailError, '');

  if (password.length < 8) { showError(passwordError, 'Password must be at least 8 characters.'); hasError = true; }
  else if (password !== confirmPassword) { showError(passwordError, 'Passwords do not match.'); hasError = true; }
  else showError(passwordError, '');

  const age = ageFromDob(dob);
  if (displayName.length < 2 || displayName.length > 40) {
    showError(dobError, 'Display name must be 2–40 characters.'); hasError = true;
  } else if (age === null || dob > localISODate()) {
    showError(dobError, 'Please enter a valid date of birth.'); hasError = true;
  } else if (age < 18) {
    showError(dobError, 'You must be at least 18 years old to join.'); hasError = true;
  } else showError(dobError, '');
  if (gender !== 'male' && gender !== 'female') {
    showError(dobError, 'Please select your gender.'); hasError = true;
  }
  if (hasError) return;

  try {
    const deviceId = await getDeviceHash();
    const { data: taken } = await sb.rpc('device_has_account', { p_device_hash: deviceId });
    if (taken) {
      showError(emailError, 'An account already exists on this device. Please sign in instead.');
      return;
    }
    const { data, error } = await sb.auth.signUp({
      email,
      password,
      options: {
        data: { display_name: displayName, date_of_birth: dob, gender, device_id: deviceId },
        emailRedirectTo: window.location.origin + '/',
      },
    });
    if (error) {
      const msg = /database error/i.test(error.message || '')
        ? 'Could not create the account. You must be 18+, and only one account is allowed per device.'
        : errText(error, 'Registration failed');
      showError(emailError, msg);
      return;
    }
    if (data && data.session) { window.location.href = 'home.html'; return; }
    document.getElementById('auth-signup-form')?.reset();
    updateStrengthBar('password-strength-bar', '');
    if (successBox) showError(successBox, 'Check your email to confirm your account, then sign in.');
    showToast('Check your email to confirm your account, then sign in.', 'success');
  } catch (err) {
    showError(emailError, errText(err, 'Registration failed'));
  }
}

/* Device id (one account per device, best effort). A random id is kept in
   localStorage, a cookie and IndexedDB so clearing one place doesn't reset it;
   only its SHA-256 hash is sent to the server. */
const DEVICE_KEY = 'sc_device';
function idbDevice(value) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open('sc_device_db', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('kv');
      req.onerror = () => resolve(null);
      req.onsuccess = () => {
        const tx = req.result.transaction('kv', 'readwrite');
        const store = tx.objectStore('kv');
        if (value) { store.put(value, DEVICE_KEY); tx.oncomplete = () => resolve(value); return; }
        const get = store.get(DEVICE_KEY);
        get.onsuccess = () => resolve(get.result || null);
        get.onerror = () => resolve(null);
      };
    } catch { resolve(null); }
  });
}
function cookieDevice() {
  const m = document.cookie.match(/(?:^|; )sc_device=([0-9a-f-]{36,80})/);
  return m ? m[1] : null;
}
async function getDeviceHash() {
  let id = null;
  try { id = localStorage.getItem(DEVICE_KEY); } catch {}
  id = id || cookieDevice() || (await idbDevice());
  if (!id || !/^[0-9a-f-]{36,80}$/.test(id)) id = crypto.randomUUID() + '-' + crypto.randomUUID().slice(0, 8);
  try { localStorage.setItem(DEVICE_KEY, id); } catch {}
  document.cookie = `sc_device=${id}; max-age=${60 * 60 * 24 * 365 * 5}; path=/; SameSite=Lax; Secure`;
  await idbDevice(id);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('sc-device:' + id));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function handleSignIn(event) {
  event.preventDefault();
  const email = document.getElementById('signin-email').value.trim();
  const password = document.getElementById('signin-password').value;
  const errorEl = document.getElementById('signin-error');
  showError(errorEl, '');
  if (!email || !password) return showError(errorEl, 'Email and password are required.');

  try {
    const { data, error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      const msg = error.code === 'email_not_confirmed' || /not confirmed/i.test(error.message || '')
        ? 'Email not confirmed. Please click the link in your confirmation email, then sign in.'
        : error.code === 'invalid_credentials' || /invalid login/i.test(error.message || '')
          ? 'Wrong email or password.'
          : errText(error, 'Sign in failed');
      return showError(errorEl, msg);
    }
    const profile = await fetchProfile(data.user.id);
    if (profile && profile.is_suspended) {
      await signOutQuietly();
      return showError(errorEl, 'This account is suspended. Contact support if you think this is a mistake.');
    }
    const { data: isAdmin } = await sb.rpc('is_admin_account');
    window.location.href = isAdmin ? 'admin.html' : 'home.html';
  } catch (err) {
    showError(errorEl, errText(err, 'Sign in failed'));
  }
}

function setupAuthTabs() {
  const tabs = document.querySelectorAll('.auth-tab');
  if (!tabs.length) return;
  const panels = {
    signin: document.getElementById('auth-signin-form'),
    signup: document.getElementById('auth-signup-form'),
  };
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => {
        t.classList.toggle('active', t === tab);
        t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
      });
      Object.entries(panels).forEach(([key, panel]) => {
        if (panel) panel.classList.toggle('hidden', key !== tab.dataset.authTab);
      });
    });
  });
}

/* ── Donations ─────────────────────────────────────────────────────────── */
function togglePaymentDetails(val) {
  ['bank', 'stripe', 'crypto'].forEach((f) => { const el = document.getElementById(`${f}-fields`); if (el) el.style.display = 'none'; });
  const cryptoDisplay = document.getElementById('crypto-address-display');
  const show = (id) => { const el = document.getElementById(id); if (el) el.style.display = 'block'; };
  const info = (text) => { show('crypto-fields'); if (cryptoDisplay) cryptoDisplay.textContent = text; };
  if (val === 'stripe') show('stripe-fields');
  else if (val === 'bank') show('bank-fields');
  else if (val === 'bitcoin') info('BTC Address: bc1qxy2kgdygjrsqtzq2n0yrf2493p83kkfjhx0wlh');
  else if (val === 'crypto') info('Multi-Crypto Wallet (ETH/USDT/USDC/SOL/BNB): 0x71C7656EC7ab88b098defB751B7401B5f6d8976F');
  else if (val === 'paypal') info('PayPal: donations@socialcircle.al');
  else if (val === 'card') info('Card payments are handled securely by Stripe — choose Stripe Checkout to pay by card now.');
  else if (val === 'wallets' || val === 'online') info('We will contact you with payment instructions for your pledge.');
}

function copyBankDetails() {
  const box = document.getElementById('bank-details-display');
  if (!box) return;
  navigator.clipboard.writeText(box.innerText)
    .then(() => showToast('Bank details copied', 'success'))
    .catch(() => showToast('Unable to copy', 'error'));
}

async function handleDonationSubmit(event) {
  event.preventDefault();
  const method = document.getElementById('payment-method').value;
  const amount = Number(document.getElementById('donation-amount')?.value || 0);
  const successBox = document.getElementById('donation-success');
  if (!DONATION_METHODS.includes(method)) return showToast('Please choose a payment method.', 'error');
  const amountMinor = Math.round(amount * 100);
  if (!Number.isFinite(amount) || amountMinor < 1 || amountMinor > 100000000) {
    return showToast('Please enter an amount between 0.01 and 1,000,000.', 'error');
  }
  const res = await run(sb.from('donations').insert({
    user_id: state.user.id, amount_minor: amountMinor, currency: 'USD', method,
  }), 'Could not record your pledge');
  if (res === null) return;

  if (method === 'stripe') {
    const url = new URL('https://buy.stripe.com/test_00g9Eo5mU4OQ4KQ7');
    url.searchParams.set('amount', String(amountMinor));
    window.location.href = url.toString();
    return;
  }
  if (successBox) {
    successBox.textContent = method === 'bank'
      ? 'Thank you! Your pledge was recorded. Please send the donation using the bank details shown above.'
      : 'Thank you! Your pledge was recorded.';
    successBox.style.display = 'block';
    setTimeout(() => { successBox.style.display = 'none'; }, 6000);
  }
  if (method !== 'bank') {
    document.getElementById('donation-form')?.reset();
    togglePaymentDetails('');
  }
}

/* ── Community chat ────────────────────────────────────────────────────── */
async function fetchDisplayNames(ids) {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return {};
  const rows = await run(sb.rpc('display_names', { p_ids: unique }), 'Could not load names');
  const map = {};
  (rows || []).forEach((r) => { map[r.id] = r.display_name; });
  return map;
}

function setChatLocked(locked) {
  const banner = document.getElementById('chat-error-banner');
  if (banner) banner.style.display = locked ? 'block' : 'none';
  const input = document.getElementById('chat-input');
  const btn = document.getElementById('chat-send-btn');
  if (input) input.disabled = locked;
  if (btn) btn.disabled = locked;
}

async function loadChatHistory() {
  const box = document.getElementById('chat-messages');
  if (!box) return;
  const [rows, countRes] = await Promise.all([
    run(sb.from('chat_messages').select('id, user_id, body, created_at')
      .eq('is_hidden', false).order('created_at', { ascending: false }).limit(100), 'Could not load chat'),
    sb.from('chat_messages').select('id', { count: 'exact', head: true }).eq('user_id', state.user.id)
      .then((r) => r, (e) => ({ error: e })),
  ]);
  if (countRes.error) showToast(errText(countRes.error, 'Could not load your message count'), 'error');
  const mine = countRes.count || 0;
  const countDisplay = document.getElementById('chat-count-display');
  if (countDisplay) countDisplay.textContent = String(mine);
  setChatLocked(mine >= CHAT_LIMIT);
  if (rows === null) return;
  const list = rows.slice().reverse();
  const names = await fetchDisplayNames(list.map((m) => m.user_id));
  box.innerHTML = list.length ? list.map((m) => {
    const isMine = m.user_id === state.user.id;
    return `
      <div class="chat-msg ${isMine ? 'self' : 'other'}">
        <span class="chat-sender">${isMine ? 'You' : escapeHTML(names[m.user_id] || 'Member')}</span>
        ${escapeHTML(m.body)}
      </div>`;
  }).join('') : '<p class="muted" style="padding:1rem;">No messages yet. Say hello!</p>';
  box.scrollTop = box.scrollHeight;
}

async function handleSendChat(event) {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  if (text.length > 500) return showToast('Messages can be at most 500 characters.', 'error');
  try {
    const { error } = await sb.from('chat_messages').insert({ user_id: state.user.id, body: text });
    if (error) {
      if (/limit/i.test(error.message || '')) { setChatLocked(true); showToast('Chat limit reached (10/10)', 'error'); }
      else showToast(errText(error, 'Could not send message'), 'error');
      return;
    }
  } catch (err) {
    return showToast(errText(err, 'Could not send message'), 'error');
  }
  input.value = '';
  await loadChatHistory();
}

/* ── Member pickers (DMs, reports) ─────────────────────────────────────── */
async function fillMemberSelect(select, placeholder) {
  const rows = await run(sb.rpc('member_directory'), 'Could not load members');
  if (rows === null) return [];
  select.innerHTML = `<option value="" disabled selected>${escapeHTML(rows.length ? placeholder : 'No other members yet')}</option>` +
    rows.map((m) => `<option value="${escapeHTML(m.id)}">${escapeHTML(m.display_name)}</option>`).join('');
  return rows;
}

/* ── Direct messages ───────────────────────────────────────────────────── */
async function loadDMHistory() {
  const box = document.getElementById('dm-messages');
  if (!box || !dmPeer || !UUID_RE.test(dmPeer)) return;
  const me = state.user.id;
  const rows = await run(sb.from('direct_messages')
    .select('id, sender_id, recipient_id, body, read_at, created_at')
    .or(`and(sender_id.eq.${me},recipient_id.eq.${dmPeer}),and(sender_id.eq.${dmPeer},recipient_id.eq.${me})`)
    .order('created_at', { ascending: true }).limit(500), 'Could not load messages');
  if (rows === null) return;
  const peerName = document.getElementById('dm-recipient-label')?.textContent || 'Member';
  box.innerHTML = rows.length ? rows.map((m) => {
    const mine = m.sender_id === me;
    return `
      <div class="chat-msg ${mine ? 'self' : 'other'}">
        <span class="chat-sender">${mine ? 'You' : escapeHTML(peerName)}</span>
        ${escapeHTML(m.body)}
      </div>`;
  }).join('') : '<p class="muted" style="padding:1rem;">No messages yet. Start the conversation!</p>';
  box.scrollTop = box.scrollHeight;

  if (rows.some((m) => m.recipient_id === me && !m.read_at)) {
    try {
      const { error } = await sb.from('direct_messages').update({ read_at: new Date().toISOString() })
        .eq('recipient_id', me).eq('sender_id', dmPeer).is('read_at', null);
      if (error) showToast(errText(error, 'Could not mark messages as read'), 'error');
    } catch {}
  }
}

function switchDMRecipient(select) {
  dmPeer = select.value;
  const label = document.getElementById('dm-recipient-label');
  if (label) label.textContent = select.options[select.selectedIndex]?.textContent || '—';
  loadDMHistory();
}

async function handleSendDM(event) {
  event.preventDefault();
  const input = document.getElementById('dm-input');
  if (!input) return;
  const text = input.value.trim();
  if (!text) return;
  if (!dmPeer) return showToast('Choose a member to message first.', 'error');
  if (text.length > 500) return showToast('Messages can be at most 500 characters.', 'error');
  const res = await run(sb.from('direct_messages').insert({ sender_id: state.user.id, recipient_id: dmPeer, body: text }),
    'Could not send DM');
  if (res === null) return;
  input.value = '';
  await loadDMHistory();
}

/* ── Reports ───────────────────────────────────────────────────────────── */
async function handleReportSubmit(event) {
  event.preventDefault();
  const reported = document.getElementById('reported-user-id')?.value || '';
  const reason = document.getElementById('report-reason')?.value || '';
  const description = (document.getElementById('report-description')?.value || '').trim();
  if (!UUID_RE.test(reported) || !REPORT_REASONS.includes(reason) || !description) {
    return showToast('Please fill in all report fields.', 'error');
  }
  if (description.length > 2000) return showToast('Please keep the report under 2000 characters.', 'error');
  const res = await run(sb.from('reports').insert({
    reporter_id: state.user.id, reported_user_id: reported, reason, description,
  }), 'Could not submit report');
  if (res === null) return;
  const successBox = document.getElementById('report-success');
  document.getElementById('report-form')?.reset();
  if (successBox) {
    successBox.style.display = 'block';
    setTimeout(() => (successBox.style.display = 'none'), 5000);
  } else {
    showToast('Report submitted', 'success');
  }
}

/* ── Home "tonight" pane ───────────────────────────────────────────────── */
function renderTonightPane() {
  const pane = document.querySelector('.main-pane');
  if (!pane) return;
  const upcoming = upcomingBookings();
  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('stat-meetups', String(upcoming.length));
  set('stat-seats', String(upcoming.reduce((n, b) => n + (Number(b.party_size) || 0), 0)));
  set('stat-connections', String(state.favorites.length));
  const avatar = document.getElementById('side-avatar');
  if (avatar) avatar.textContent = ((state.profile && state.profile.display_name) || 'A').trim().charAt(0).toUpperCase() || 'A';

  const segs = document.querySelectorAll('.posts-head .seg');
  segs.forEach((s) => s.addEventListener('click', () => {
    segs.forEach((x) => {
      x.classList.toggle('active', x === s);
      x.setAttribute('aria-selected', x === s ? 'true' : 'false');
    });
  }));
  document.getElementById('new-post-btn')?.addEventListener('click', () => showToast('Posts arrive in a future update ✨', 'info'));
  document.querySelector('.story-tile')?.addEventListener('click', () => showToast('Stories arrive in a future update ✨', 'info'));
  document.getElementById('side-create')?.addEventListener('click', (e) => { e.preventDefault(); window.location.href = 'booking.html'; });
  document.getElementById('side-favourites')?.addEventListener('click', (e) => {
    e.preventDefault();
    const n = state.favorites.length;
    showToast(n ? `${n} favourite${n === 1 ? '' : 's'} saved` : 'No favourites yet — tap ☆ on a venue', 'info');
  });
}

/* ══ Admin ═════════════════════════════════════════════════════════════════ */
function adminError(msg) { showError(document.getElementById('admin-auth-error'), msg); }

function showAdminLogin() {
  const login = document.getElementById('admin-login-view');
  const dash = document.getElementById('admin-dashboard-view');
  if (login) login.style.display = 'block';
  if (dash) dash.style.display = 'none';
  document.getElementById('admin-login-form')?.classList.remove('hidden');
  document.getElementById('admin-mfa-form')?.classList.add('hidden');
  document.getElementById('admin-mfa-enroll')?.classList.add('hidden');
  document.querySelectorAll('.pill-nav-admin').forEach((l) => l.classList.add('hidden'));
}

async function handleAdminLogin(event) {
  event.preventDefault();
  adminError('');
  const email = document.getElementById('admin-email').value.trim();
  const password = document.getElementById('admin-password').value;
  if (!email || !password) return adminError('Email and password are required.');
  try {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      return adminError(error.code === 'email_not_confirmed' ? 'Email not confirmed.' : 'Invalid email or password.');
    }
    const { data: isAdmin, error: rpcError } = await sb.rpc('is_admin_account');
    if (rpcError || !isAdmin) {
      await signOutQuietly();
      return adminError(rpcError ? errText(rpcError) : 'Not an admin account');
    }
    await startAdminMfa();
  } catch (err) {
    adminError(errText(err, 'Sign in failed'));
  }
}

async function startAdminMfa() {
  const { data, error } = await sb.auth.mfa.listFactors();
  if (error) return adminError(errText(error, 'Could not load 2FA factors'));
  const totp = (data.all || []).filter((f) => f.factor_type === 'totp');
  const verified = totp.find((f) => f.status === 'verified');
  const enrollBox = document.getElementById('admin-mfa-enroll');
  if (verified) {
    adminMfaFactorId = verified.id;
    enrollBox?.classList.add('hidden');
  } else {
    for (const f of totp) {
      const { error: unErr } = await sb.auth.mfa.unenroll({ factorId: f.id });
      if (unErr) showToast(errText(unErr, 'Could not remove an old 2FA factor'), 'error');
    }
    const { data: enrolled, error: enErr } = await sb.auth.mfa.enroll({
      factorType: 'totp', friendlyName: `Social Circle admin ${Date.now()}`,
    });
    if (enErr) return adminError(errText(enErr, 'Could not start 2FA enrollment'));
    adminMfaFactorId = enrolled.id;
    const img = document.getElementById('admin-mfa-qr');
    if (img) img.src = enrolled.totp.qr_code;
    const secret = document.getElementById('admin-mfa-secret');
    if (secret) secret.textContent = enrolled.totp.secret;
    enrollBox?.classList.remove('hidden');
  }
  document.getElementById('admin-login-form')?.classList.add('hidden');
  document.getElementById('admin-mfa-form')?.classList.remove('hidden');
  document.getElementById('admin-2fa')?.focus();
}

async function handleAdminMfa(event) {
  event.preventDefault();
  adminError('');
  const code = document.getElementById('admin-2fa').value.trim();
  if (!/^\d{6}$/.test(code)) return adminError('Verification code must be 6 digits.');
  if (!adminMfaFactorId) return adminError('Please sign in again.');
  try {
    const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: adminMfaFactorId, code });
    if (error) return adminError(errText(error, 'Invalid code'));
    document.getElementById('admin-2fa').value = '';
    await showAdminDashboard();
  } catch (err) {
    adminError(errText(err, 'Verification failed'));
  }
}

async function adminLogout() {
  await signOutQuietly();
  adminMfaFactorId = '';
  showAdminLogin();
  showToast('Logged out', 'success');
}

async function initAdminPage() {
  showAdminLogin();
  const session = await loadSession();
  if (!session) return;
  try {
    const { data: isAdmin, error } = await sb.rpc('is_admin_account');
    if (error || !isAdmin) return;
    const { data: aal, error: aalErr } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
    if (aalErr) return adminError(errText(aalErr));
    if (aal.currentLevel === 'aal2') await showAdminDashboard();
    else await startAdminMfa();
  } catch (err) {
    adminError(errText(err, 'Could not restore admin session'));
  }
}

async function showAdminDashboard() {
  document.getElementById('admin-login-view').style.display = 'none';
  document.getElementById('admin-dashboard-view').style.display = 'block';
  document.querySelectorAll('.pill-nav-admin').forEach((l) => l.classList.remove('hidden'));
  setupAdminTabs();
  const active = document.querySelector('.admin-tab.active');
  await (ADMIN_LOADERS[active ? active.dataset.adminTab : 'users'] || renderAdminUsers)();
}

async function adminProfilesMap() {
  const rows = await run(sb.from('profiles').select('id, display_name, email'), 'Could not load member names');
  const map = {};
  (rows || []).forEach((p) => { map[p.id] = p; });
  return map;
}
function who(map, id) {
  const p = map[id];
  return p ? `${p.display_name} (${p.email})` : (id ? 'Deleted user' : '—');
}
function emptyRow(cols, text) {
  return `<tr><td colspan="${cols}" style="text-align:center;color:var(--text-muted);">${escapeHTML(text)}</td></tr>`;
}
function statusSelect(attr, id, options, current) {
  return `<select ${attr}="${escapeHTML(id)}">${options.map((o) =>
    `<option value="${o}"${o === current ? ' selected' : ''}>${o}</option>`).join('')}</select>`;
}
async function adminDo(query, okMsg, reload) {
  const res = await run(query, 'Action failed');
  if (res === null) return false;
  if (okMsg) showToast(okMsg, 'success');
  if (reload) await reload();
  return true;
}

/* Users */
async function renderAdminUsers() {
  const body = document.getElementById('admin-users-body');
  if (!body) return;
  const rows = await run(sb.rpc('admin_list_users'), 'Could not load users');
  if (rows === null) return;
  body.innerHTML = rows.length ? rows.map((u) => `
    <tr>
      <td>${escapeHTML(u.display_name)}</td>
      <td>${escapeHTML(u.email)}</td>
      <td>${escapeHTML(ageFromDob(u.date_of_birth) ?? '—')}</td>
      <td>${u.gender === 'male' ? 'Male' : u.gender === 'female' ? 'Female' : '—'}</td>
      <td>${u.email_confirmed ? 'Yes' : 'No'}</td>
      <td>${u.is_admin ? 'Yes' : 'No'}</td>
      <td>${Number(u.bookings) || 0}</td>
      <td>${escapeHTML(fmtDateTime(u.created_at))}</td>
      <td>${escapeHTML(fmtDateTime(u.last_sign_in_at))}</td>
      <td>${u.is_suspended ? 'Suspended' : 'Active'}</td>
      <td><button type="button" class="${u.is_suspended ? 'link' : 'link-danger'}" data-suspend="${escapeHTML(u.id)}" data-to="${u.is_suspended ? '0' : '1'}">${u.is_suspended ? 'Unsuspend' : 'Suspend'}</button></td>
    </tr>`).join('') : emptyRow(11, 'No members yet.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-suspend]');
    if (!btn) return;
    const suspend = btn.dataset.to === '1';
    if (!confirm(suspend ? 'Suspend this member?' : 'Unsuspend this member?')) return;
    adminDo(sb.from('profiles').update({ is_suspended: suspend }).eq('id', btn.dataset.suspend),
      suspend ? 'Member suspended' : 'Member unsuspended', renderAdminUsers);
  };
}

/* Bookings */
let adminBookingsCache = [];
async function renderAdminBookings() {
  const body = document.getElementById('spreadsheet-body');
  if (!body) return;
  const [rows, venues, locs, people] = await Promise.all([
    run(sb.from('bookings').select('id, user_id, venue_slug, location_id, booking_date, booking_time, party_size, status, created_at')
      .order('created_at', { ascending: false }).limit(1000), 'Could not load bookings'),
    run(sb.from('venues').select('slug, name'), 'Could not load venues'),
    run(sb.from('venue_locations').select('id, name'), 'Could not load locations'),
    adminProfilesMap(),
  ]);
  if (rows === null) return;
  adminBookingsCache = rows;
  const vName = {}; (venues || []).forEach((v) => { vName[v.slug] = v.name; });
  const lName = {}; (locs || []).forEach((l) => { lName[l.id] = l.name; });
  body.innerHTML = rows.length ? rows.map((b) => {
    const p = people[b.user_id];
    return `
    <tr>
      <td>${escapeHTML(p ? p.display_name : 'Deleted user')}</td>
      <td>${escapeHTML(p ? p.email : '—')}</td>
      <td>${escapeHTML(vName[b.venue_slug] || b.venue_slug)}</td>
      <td>${escapeHTML(b.location_id ? (lName[b.location_id] || '—') : '—')}</td>
      <td>${escapeHTML(b.booking_date)}</td>
      <td>${escapeHTML(fmtTime(b.booking_time))}</td>
      <td>${Number(b.party_size) || 0}</td>
      <td>${escapeHTML(b.status)}</td>
      <td>${escapeHTML(fmtDateTime(b.created_at))}</td>
      <td>
        ${b.status === 'confirmed' ? `<button type="button" class="link" data-act="cancel" data-id="${escapeHTML(b.id)}">Cancel</button>` : ''}
        <button type="button" class="link" data-act="edit" data-id="${escapeHTML(b.id)}">Edit</button>
        <button type="button" class="link-danger" data-act="delete" data-id="${escapeHTML(b.id)}">Delete</button>
      </td>
    </tr>`;
  }).join('') : emptyRow(10, 'No bookings yet.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (btn) adminBookingAction(btn.dataset.act, btn.dataset.id);
  };
}

async function adminBookingAction(act, id) {
  if (act === 'cancel') {
    if (!confirm('Cancel this booking?')) return;
    return adminDo(sb.from('bookings').update({ status: 'cancelled' }).eq('id', id), 'Booking cancelled', renderAdminBookings);
  }
  if (act === 'delete') {
    if (!confirm('Delete this booking permanently?')) return;
    return adminDo(sb.from('bookings').delete().eq('id', id), 'Booking deleted', renderAdminBookings);
  }
  const b = adminBookingsCache.find((x) => x.id === id);
  if (!b) return;
  const date = prompt('Date (YYYY-MM-DD):', b.booking_date);
  if (date === null) return;
  const time = prompt('Time (HH:MM):', fmtTime(b.booking_time));
  if (time === null) return;
  const party = prompt('Party size (1–20):', String(b.party_size));
  if (party === null) return;
  const status = prompt(`Status (${BOOKING_STATUSES.join(', ')}):`, b.status);
  if (status === null) return;
  const partyN = Number(party);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date.trim())) return showToast('Date must be YYYY-MM-DD.', 'error');
  if (!/^\d{2}:\d{2}$/.test(time.trim())) return showToast('Time must be HH:MM.', 'error');
  if (!Number.isInteger(partyN) || partyN < 1 || partyN > 20) return showToast('Party size must be 1 to 20.', 'error');
  if (!BOOKING_STATUSES.includes(status.trim())) return showToast('Invalid status.', 'error');
  return adminDo(sb.from('bookings').update({
    booking_date: date.trim(), booking_time: time.trim(), party_size: partyN, status: status.trim(),
  }).eq('id', id), 'Booking updated', renderAdminBookings);
}

/* Venues + locations */
let adminVenuesCache = [];
async function renderAdminVenues() {
  const body = document.getElementById('admin-venues-body');
  if (!body) return;
  const rows = await run(sb.from('venues').select('*').order('name'), 'Could not load venues');
  if (rows === null) return;
  adminVenuesCache = rows;
  body.innerHTML = rows.length ? rows.map((v) => `
    <tr>
      <td><code>${escapeHTML(v.slug)}</code></td>
      <td>${escapeHTML(v.name)}</td>
      <td>${Number(v.min_age)}–${Number(v.max_age)}</td>
      <td>${Number(v.capacity)}</td>
      <td>${Number(v.active_count)}</td>
      <td>${Number(v.total_bookings)}</td>
      <td>${v.has_locations_dropdown ? 'Yes' : 'No'}</td>
      <td>${v.is_active ? 'Active' : 'Hidden'}</td>
      <td>
        <button type="button" class="link" data-act="edit" data-slug="${escapeHTML(v.slug)}">Edit</button>
        <button type="button" class="link" data-act="toggle" data-slug="${escapeHTML(v.slug)}">${v.is_active ? 'Deactivate' : 'Activate'}</button>
        <button type="button" class="link-danger" data-act="delete" data-slug="${escapeHTML(v.slug)}">Delete</button>
      </td>
    </tr>`).join('') : emptyRow(9, 'No venues yet.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (btn) adminVenueAction(btn.dataset.act, btn.dataset.slug);
  };

  const sel = document.getElementById('location-venue');
  if (sel) {
    const prev = sel.value;
    sel.innerHTML = rows.map((v) => `<option value="${escapeHTML(v.slug)}">${escapeHTML(v.name)}</option>`).join('');
    if (prev && rows.some((v) => v.slug === prev)) sel.value = prev;
    await renderAdminLocations();
  }
}

function adminVenueAction(act, slug) {
  const v = adminVenuesCache.find((x) => x.slug === slug);
  if (!v) return;
  if (act === 'edit') {
    const setVal = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    setVal('venue-id', v.slug);
    setVal('venue-slug', v.slug);
    setVal('venue-name', v.name);
    setVal('venue-image', v.image_url || '');
    setVal('venue-description', v.description || '');
    setVal('venue-location', v.location_url || '');
    setVal('venue-min', v.min_age);
    setVal('venue-max', v.max_age);
    setVal('venue-capacity', v.capacity);
    setVal('venue-active', v.active_count);
    setVal('venue-total', v.total_bookings);
    setVal('venue-age-breakdown', JSON.stringify(v.age_breakdown || {}, null, 0));
    document.getElementById('venue-dropdown').checked = Boolean(v.has_locations_dropdown);
    document.getElementById('venue-is-active').checked = Boolean(v.is_active);
    document.getElementById('venue-name').focus();
    return;
  }
  if (act === 'toggle') {
    return adminDo(sb.from('venues').update({ is_active: !v.is_active }).eq('slug', slug),
      v.is_active ? 'Venue hidden' : 'Venue activated', renderAdminVenues);
  }
  if (act === 'delete') {
    if (!confirm(`Delete venue "${v.name}"? Venues with bookings cannot be deleted — deactivate them instead.`)) return;
    return adminDo(sb.from('venues').delete().eq('slug', slug), 'Venue deleted', renderAdminVenues);
  }
}

function resetVenueForm() {
  const form = document.getElementById('admin-venue-form');
  if (!form) return;
  form.reset();
  document.getElementById('venue-id').value = '';
  document.getElementById('venue-age-breakdown').value = '{}';
}

function isHttpUrlOrEmpty(s) {
  if (!s) return true;
  try { const u = new URL(s); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
}

async function handleAdminVenueSubmit(event) {
  event.preventDefault();
  const val = (id) => (document.getElementById(id)?.value || '').trim();
  const num = (id) => Number(val(id));
  const original = val('venue-id');
  const row = {
    slug: val('venue-slug'),
    name: val('venue-name'),
    image_url: val('venue-image'),
    description: val('venue-description'),
    location_url: val('venue-location'),
    min_age: num('venue-min'),
    max_age: num('venue-max'),
    capacity: num('venue-capacity'),
    active_count: num('venue-active'),
    total_bookings: num('venue-total'),
    has_locations_dropdown: document.getElementById('venue-dropdown').checked,
    is_active: document.getElementById('venue-is-active').checked,
  };
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(row.slug) || row.slug.length > 64) return showToast('Slug: lowercase letters, digits and single dashes.', 'error');
  if (!row.name || row.name.length > 128) return showToast('Name is required (max 128 chars).', 'error');
  if (row.description.length > 1024) return showToast('Description is too long (max 1024).', 'error');
  if (!isHttpUrlOrEmpty(row.image_url) || !isHttpUrlOrEmpty(row.location_url)) return showToast('URLs must start with http:// or https://', 'error');
  if (![row.min_age, row.max_age].every((n) => Number.isInteger(n) && n >= 18 && n <= 120) || row.max_age < row.min_age) {
    return showToast('Ages must be 18–120 and max ≥ min.', 'error');
  }
  if (!Number.isInteger(row.capacity) || row.capacity < 1) return showToast('Capacity must be at least 1.', 'error');
  if (![row.active_count, row.total_bookings].every((n) => Number.isInteger(n) && n >= 0)) return showToast('Counts must be whole numbers ≥ 0.', 'error');
  try {
    const parsed = JSON.parse(val('venue-age-breakdown') || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    row.age_breakdown = parsed;
  } catch {
    return showToast('Age breakdown must be a JSON object, e.g. {"18-24": 10}', 'error');
  }
  const query = original
    ? sb.from('venues').update(row).eq('slug', original)
    : sb.from('venues').insert(row);
  const ok = await adminDo(query, original ? 'Venue updated' : 'Venue created', renderAdminVenues);
  if (ok) resetVenueForm();
}

async function renderAdminLocations() {
  const body = document.getElementById('admin-locations-body');
  const slug = document.getElementById('location-venue')?.value;
  if (!body) return;
  if (!slug) { body.innerHTML = emptyRow(3, 'Create a venue first.'); return; }
  const rows = await run(sb.from('venue_locations').select('id, name, is_active').eq('venue_slug', slug).order('name'),
    'Could not load locations');
  if (rows === null) return;
  body.innerHTML = rows.length ? rows.map((l) => `
    <tr>
      <td>${escapeHTML(l.name)}</td>
      <td>${l.is_active ? 'Active' : 'Hidden'}</td>
      <td>
        <button type="button" class="link" data-act="toggle" data-id="${escapeHTML(l.id)}" data-active="${l.is_active ? '1' : '0'}">${l.is_active ? 'Deactivate' : 'Activate'}</button>
        <button type="button" class="link-danger" data-act="delete" data-id="${escapeHTML(l.id)}">Delete</button>
      </td>
    </tr>`).join('') : emptyRow(3, 'No locations for this venue.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    if (btn.dataset.act === 'toggle') {
      adminDo(sb.from('venue_locations').update({ is_active: btn.dataset.active !== '1' }).eq('id', btn.dataset.id),
        'Location updated', renderAdminLocations);
    } else if (confirm('Delete this location? Bookings that used it keep no location.')) {
      adminDo(sb.from('venue_locations').delete().eq('id', btn.dataset.id), 'Location deleted', renderAdminLocations);
    }
  };
}

async function handleAdminLocationSubmit(event) {
  event.preventDefault();
  const slug = document.getElementById('location-venue')?.value;
  const input = document.getElementById('location-name');
  const name = (input?.value || '').trim();
  if (!slug) return showToast('Choose a venue.', 'error');
  if (!name || name.length > 128) return showToast('Location name is required (max 128 chars).', 'error');
  const ok = await adminDo(sb.from('venue_locations').insert({ venue_slug: slug, name }), 'Location added', renderAdminLocations);
  if (ok && input) input.value = '';
}

/* Messages */
async function renderAdminMessages() {
  const chatBody = document.getElementById('admin-chat-body');
  const dmBody = document.getElementById('admin-dm-body');
  if (!chatBody && !dmBody) return;
  const [chat, dms, people] = await Promise.all([
    run(sb.from('chat_messages').select('id, user_id, body, is_hidden, created_at')
      .order('created_at', { ascending: false }).limit(500), 'Could not load chat'),
    run(sb.from('direct_messages').select('id, sender_id, recipient_id, body, read_at, created_at')
      .order('created_at', { ascending: false }).limit(500), 'Could not load DMs'),
    adminProfilesMap(),
  ]);
  if (chatBody && chat !== null) {
    chatBody.innerHTML = chat.length ? chat.map((m) => `
      <tr>
        <td>${escapeHTML(fmtDateTime(m.created_at))}</td>
        <td>${escapeHTML(who(people, m.user_id))}</td>
        <td>${escapeHTML(m.body)}</td>
        <td>${m.is_hidden ? 'Hidden' : 'Visible'}</td>
        <td>
          <button type="button" class="link" data-act="hide" data-id="${escapeHTML(m.id)}" data-hidden="${m.is_hidden ? '1' : '0'}">${m.is_hidden ? 'Unhide' : 'Hide'}</button>
          <button type="button" class="link-danger" data-act="delete" data-id="${escapeHTML(m.id)}">Delete</button>
        </td>
      </tr>`).join('') : emptyRow(5, 'No chat messages yet.');
    chatBody.onclick = (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      if (btn.dataset.act === 'hide') {
        adminDo(sb.from('chat_messages').update({ is_hidden: btn.dataset.hidden !== '1' }).eq('id', btn.dataset.id),
          'Message updated', renderAdminMessages);
      } else if (confirm('Delete this chat message?')) {
        adminDo(sb.from('chat_messages').delete().eq('id', btn.dataset.id), 'Deleted', renderAdminMessages);
      }
    };
  }
  if (dmBody && dms !== null) {
    dmBody.innerHTML = dms.length ? dms.map((m) => `
      <tr>
        <td>${escapeHTML(fmtDateTime(m.created_at))}</td>
        <td>${escapeHTML(who(people, m.sender_id))}</td>
        <td>${escapeHTML(who(people, m.recipient_id))}</td>
        <td>${escapeHTML(m.body)}</td>
        <td>${m.read_at ? escapeHTML(fmtDateTime(m.read_at)) : 'Unread'}</td>
        <td><button type="button" class="link-danger" data-id="${escapeHTML(m.id)}">Delete</button></td>
      </tr>`).join('') : emptyRow(6, 'No DMs yet.');
    dmBody.onclick = (e) => {
      const btn = e.target.closest('button[data-id]');
      if (btn && confirm('Delete this DM?')) {
        adminDo(sb.from('direct_messages').delete().eq('id', btn.dataset.id), 'Deleted', renderAdminMessages);
      }
    };
  }
}

/* Reports */
async function renderAdminReports() {
  const body = document.getElementById('reports-spreadsheet-body');
  if (!body) return;
  const [rows, people] = await Promise.all([
    run(sb.from('reports').select('id, reporter_id, reported_user_id, reason, description, status, resolution_note, created_at')
      .order('created_at', { ascending: false }), 'Could not load reports'),
    adminProfilesMap(),
  ]);
  if (rows === null) return;
  body.innerHTML = rows.length ? rows.map((r) => `
    <tr>
      <td>${escapeHTML(fmtDateTime(r.created_at))}</td>
      <td>${escapeHTML(who(people, r.reporter_id))}</td>
      <td>${escapeHTML(who(people, r.reported_user_id))}</td>
      <td>${escapeHTML(r.reason)}</td>
      <td>${escapeHTML(r.description)}</td>
      <td>${statusSelect('data-report-status', r.id, REPORT_STATUSES, r.status)}</td>
      <td><input type="text" maxlength="2000" data-report-note="${escapeHTML(r.id)}" value="${escapeHTML(r.resolution_note || '')}" placeholder="Note"></td>
      <td>
        <button type="button" class="link" data-act="save" data-id="${escapeHTML(r.id)}">Save</button>
        <button type="button" class="link-danger" data-act="delete" data-id="${escapeHTML(r.id)}">Delete</button>
      </td>
    </tr>`).join('') : emptyRow(8, 'No reports yet.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.act === 'delete') {
      if (confirm('Delete this report?')) adminDo(sb.from('reports').delete().eq('id', id), 'Report deleted', renderAdminReports);
      return;
    }
    const status = body.querySelector(`[data-report-status="${CSS.escape(id)}"]`)?.value;
    const note = (body.querySelector(`[data-report-note="${CSS.escape(id)}"]`)?.value || '').trim();
    if (!REPORT_STATUSES.includes(status)) return showToast('Invalid status.', 'error');
    adminDo(sb.from('reports').update({ status, resolution_note: note || null }).eq('id', id), 'Report updated', renderAdminReports);
  };
}

/* Donations */
async function renderAdminDonations() {
  const body = document.getElementById('admin-donations-body');
  if (!body) return;
  const [rows, people] = await Promise.all([
    run(sb.from('donations').select('id, user_id, donor_email, amount_minor, currency, method, status, created_at')
      .order('created_at', { ascending: false }), 'Could not load donations'),
    adminProfilesMap(),
  ]);
  if (rows === null) return;
  body.innerHTML = rows.length ? rows.map((d) => {
    const p = people[d.user_id];
    return `
    <tr>
      <td>${escapeHTML(fmtDateTime(d.created_at))}</td>
      <td>${escapeHTML(p ? `${p.display_name} (${d.donor_email})` : (d.donor_email || '—'))}</td>
      <td>${escapeHTML(d.method)}</td>
      <td>${escapeHTML((Number(d.amount_minor) / 100).toFixed(2))} ${escapeHTML(d.currency)}</td>
      <td>${statusSelect('data-donation-status', d.id, DONATION_STATUSES, d.status)}</td>
      <td>
        <button type="button" class="link" data-act="save" data-id="${escapeHTML(d.id)}">Save</button>
        <button type="button" class="link-danger" data-act="delete" data-id="${escapeHTML(d.id)}">Delete</button>
      </td>
    </tr>`;
  }).join('') : emptyRow(6, 'No donations yet.');
  body.onclick = (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.dataset.id;
    if (btn.dataset.act === 'delete') {
      if (confirm('Delete this donation record?')) adminDo(sb.from('donations').delete().eq('id', id), 'Donation deleted', renderAdminDonations);
      return;
    }
    const status = body.querySelector(`[data-donation-status="${CSS.escape(id)}"]`)?.value;
    if (!DONATION_STATUSES.includes(status)) return showToast('Invalid status.', 'error');
    adminDo(sb.from('donations').update({ status }).eq('id', id), 'Donation updated', renderAdminDonations);
  };
}

const ADMIN_LOADERS = {
  users: renderAdminUsers,
  bookings: renderAdminBookings,
  venues: renderAdminVenues,
  messages: renderAdminMessages,
  reports: renderAdminReports,
  donations: renderAdminDonations,
};

function setupAdminTabs() {
  if (adminTabsReady) return;
  adminTabsReady = true;
  const tabs = document.querySelectorAll('.admin-tab');
  const panels = document.querySelectorAll('.admin-panel');
  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      panels.forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== tab.dataset.adminTab));
      const loader = ADMIN_LOADERS[tab.dataset.adminTab];
      if (loader) loader();
    });
  });
  document.getElementById('admin-venue-form')?.addEventListener('submit', handleAdminVenueSubmit);
  document.getElementById('venue-reset')?.addEventListener('click', resetVenueForm);
  document.getElementById('admin-location-form')?.addEventListener('submit', handleAdminLocationSubmit);
  document.getElementById('location-venue')?.addEventListener('change', renderAdminLocations);
}

/* ══ Boot ══════════════════════════════════════════════════════════════════ */
function wireCommonUI() {
  document.getElementById('theme-toggle')?.addEventListener('click', toggleDarkMode);
  document.querySelector('.pill-nav-menu-toggle')?.addEventListener('click', toggleNavMenu);
}

async function initMemberPage() {
  const session = await loadSession();
  if (!session) { window.location.replace('index.html'); return; }
  const profile = await loadProfile();
  if (!profile) {
    showToast('Your profile could not be loaded. Please sign in again.', 'error');
    await signOutQuietly();
    setTimeout(() => window.location.replace('index.html'), 1500);
    return;
  }
  if (profile.is_suspended) {
    alert('This account is suspended. Contact support if you think this is a mistake.');
    await signOutQuietly();
    window.location.replace('index.html');
    return;
  }

  logActivity('page_visit');
  updateAdminNavLink();

  const needsVenues = ['booking-grid', 'home-featured-grid', 'detail-header', 'booking-history', 'display-user-booking']
    .some((id) => document.getElementById(id));
  await Promise.all([needsVenues ? loadVenues() : null, loadBookings(), loadFavorites()]);

  renderFeaturedHome();
  renderBookingList();
  loadDetailPageFromQuery();
  updateAccountUI();
  updateFavoriteButtons();
  renderTonightPane();

  const dateInput = document.getElementById('booking-date');
  if (dateInput) { const today = localISODate(); dateInput.min = today; dateInput.value = today; }
  document.getElementById('venue-search')?.addEventListener('input', (e) => renderFilteredVenues(filterVenues(e.target.value)));

  if (document.getElementById('chat-messages')) {
    const countDisplay = document.getElementById('chat-count-display');
    if (countDisplay) countDisplay.textContent = '0';
    loadChatHistory();
  }

  const dmSelect = document.getElementById('dm-recipient-select');
  if (dmSelect) {
    dmSelect.addEventListener('change', () => switchDMRecipient(dmSelect));
    fillMemberSelect(dmSelect, 'Select a member to chat with');
  }
  const reportSelect = document.getElementById('reported-user-id');
  if (reportSelect && reportSelect.tagName === 'SELECT') fillMemberSelect(reportSelect, 'Select a member');

  const profilePasswordInput = document.getElementById('user-password');
  if (profilePasswordInput) profilePasswordInput.addEventListener('input', (e) => updateStrengthBar('profile-password-strength', e.target.value));

  document.getElementById('export-data-btn')?.addEventListener('click', exportUserData);
  document.getElementById('delete-account-btn')?.addEventListener('click', handleDeleteAccount);
  document.getElementById('print-booking-btn')?.addEventListener('click', () => window.print());
  document.getElementById('donation-form')?.addEventListener('submit', handleDonationSubmit);
  document.getElementById('chat-form')?.addEventListener('submit', handleSendChat);
  document.getElementById('dm-form')?.addEventListener('submit', handleSendDM);
  document.getElementById('report-form')?.addEventListener('submit', handleReportSubmit);
  document.getElementById('reservation-form')?.addEventListener('submit', handleBookingSubmit);
  document.getElementById('profile-edit-form')?.addEventListener('submit', handleProfileEdit);
  document.getElementById('display-name-form')?.addEventListener('submit', handleDisplayNameSubmit);
  document.getElementById('logout-btn')?.addEventListener('click', handleLogout);
}

async function initAuthPage() {
  const session = await loadSession();
  if (session) {
    try {
      const profile = await fetchProfile(session.user.id);
      if (profile && !profile.is_suspended) { window.location.replace('home.html'); return; }
      if (profile && profile.is_suspended) {
        await signOutQuietly();
        showError(document.getElementById('signin-error'), 'This account is suspended.');
      }
    } catch {}
  }
  setupAuthTabs();
  const passwordInput = document.getElementById('initial-password');
  passwordInput?.addEventListener('input', (e) => showPasswordStrength(e.target.value));
  document.getElementById('confirm-password')?.addEventListener('change', (e) => {
    const mismatch = passwordInput && e.target.value !== passwordInput.value;
    showError(document.getElementById('confirm-password-error'), mismatch ? 'Passwords do not match' : '');
  });
  const dob = document.getElementById('initial-dob');
  if (dob) {
    const max = new Date();
    max.setFullYear(max.getFullYear() - 18);
    dob.max = localISODate(max);
  }
  document.getElementById('auth-signin-form')?.addEventListener('submit', handleSignIn);
  document.getElementById('auth-signup-form')?.addEventListener('submit', handleInitialRegistration);
}

document.addEventListener('DOMContentLoaded', () => {
  initDarkMode();
  wireCommonUI();
  setupNavigationState();
  if (!sb) {
    showToast('App configuration is missing. Please try again later.', 'error');
    return;
  }
  const page = pageName();
  let boot;
  if (page === 'admin') {
    document.getElementById('admin-login-form')?.addEventListener('submit', handleAdminLogin);
    document.getElementById('admin-mfa-form')?.addEventListener('submit', handleAdminMfa);
    document.getElementById('admin-mfa-cancel')?.addEventListener('click', adminLogout);
    document.getElementById('admin-logout-btn')?.addEventListener('click', adminLogout);
    boot = initAdminPage();
  } else if (page === 'index') {
    boot = initAuthPage();
  } else {
    boot = initMemberPage();
  }
  Promise.resolve(boot).catch((err) => showToast(errText(err, 'Could not load the page'), 'error'));
});
