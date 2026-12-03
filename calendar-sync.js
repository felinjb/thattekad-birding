/* =====================================================================
   Thattekad Birding · Google / Apple Calendar sync (add-on)
   - One Google Calendar per booking stage, each with its own colour
     (Enquiry, Quote Sent, Awaiting Payment, Confirmed, Completed)
   - Changing a booking's stage moves its event to the matching calendar
   - Apple Calendar shows the same calendars once your Google account is added
   - Lost / deleted bookings are removed from the calendar
   ===================================================================== */
(function () {
  'use strict';

  /* >>>>> PASTE YOUR GOOGLE OAUTH CLIENT ID HERE (see setup steps) <<<<< */
  const CLIENT_ID = '275449434614-eie31fcjc0ei85142ifsqb2c5avvk243.apps.googleusercontent.com';
  const TIMEZONE = 'Asia/Kolkata';

  const SCOPE = 'https://www.googleapis.com/auth/calendar';
  const API = 'https://www.googleapis.com/calendar/v3';
  const STAGES = ['Enquiry', 'Quote Sent', 'Awaiting Payment', 'Confirmed', 'Completed'];
  const COLORS = {            // [background, text]
    'Enquiry': ['#f1c40f', '#000000'],
    'Quote Sent': ['#f39c12', '#000000'],
    'Awaiting Payment': ['#e8734a', '#ffffff'],
    'Confirmed': ['#2e9e6a', '#ffffff'],
    'Completed': ['#3d7be0', '#ffffff']
  };
  const calName = (s) => 'Thattekad – ' + s;
  const enc = encodeURIComponent;
  const $ = (id) => document.getElementById(id);

  let token = '', tokenExp = 0, tokenClient = null, calIds = {}, chain = Promise.resolve(), hinted = false;
  const TB = () => window.TB;
  const configured = () => CLIENT_ID.indexOf('PASTE_YOUR') < 0;
  const wasConnected = () => { try { return localStorage.getItem('tb_gcal_on') === '1'; } catch (e) { return false; } };

  /* ---------- Google sign-in (token only lives in memory) ---------- */
  function loadGis() {
    return new Promise((res, rej) => {
      if (window.google && google.accounts && google.accounts.oauth2) return res();
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client'; s.onload = () => res();
      s.onerror = () => rej(new Error('Could not load Google sign-in. Check your internet.'));
      document.head.appendChild(s);
    });
  }
  function getToken() {
    if (token && Date.now() < tokenExp - 60000) return Promise.resolve(token);
    return loadGis().then(() => new Promise((res, rej) => {
      if (!tokenClient) tokenClient = google.accounts.oauth2.initTokenClient({ client_id: CLIENT_ID, scope: SCOPE, callback: () => {} });
      tokenClient.callback = (r) => {
        if (r.error) return rej(new Error(r.error));
        token = r.access_token; tokenExp = Date.now() + (r.expires_in || 3600) * 1000;
        try { localStorage.setItem('tb_gcal_on', '1'); } catch (e) { /* ignore */ }
        paintStatus(); res(token);
      };
      tokenClient.error_callback = (e) => rej(new Error('Google sign-in was blocked or closed (' + (e && e.type || 'popup') + '). Click "Connect Google Calendar".'));
      tokenClient.requestAccessToken({ prompt: '' });
    }));
  }
  async function api(path, opt) {
    const t = await getToken();
    const r = await fetch(API + path, Object.assign({}, opt, { headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' } }));
    if (r.status === 204) return {};
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error((j.error && j.error.message) || ('HTTP ' + r.status)); e.status = r.status; throw e; }
    return j;
  }

  /* ---------- the five coloured calendars ---------- */
  async function ensureCalendars() {
    if (STAGES.every((s) => calIds[s])) return;
    let list = [], pt = '';
    do {
      const j = await api('/users/me/calendarList?maxResults=250' + (pt ? '&pageToken=' + enc(pt) : ''));
      list = list.concat(j.items || []); pt = j.nextPageToken;
    } while (pt);
    for (const s of STAGES) {
      let c = list.find((x) => x.summary === calName(s)), created = false;
      if (!c) { c = await api('/calendars', { method: 'POST', body: JSON.stringify({ summary: calName(s), timeZone: TIMEZONE }) }); created = true; }
      calIds[s] = c.id;
      if (created) await api('/users/me/calendarList/' + enc(c.id) + '?colorRgbFormat=true', { method: 'PUT', body: JSON.stringify({ backgroundColor: COLORS[s][0], foregroundColor: COLORS[s][1] }) });
    }
  }

  /* ---------- booking -> event ---------- */
  function sigOf(b) {
    const t = TB();
    return JSON.stringify([b.status, b.name, b.package, b.date, t.endOf(b), b.phone, b.email, b.guide, b.boat, b.vehicle, b.pax, b.country, b.total, t.paidOf(b), b.itinerary, b.stay, b.target]);
  }
  function eventBody(b) {
    const t = TB(), end = t.endOf(b);
    const lines = [
      'Status: ' + b.status,
      b.phone ? 'Phone: ' + b.phone : '', b.email ? 'Email: ' + b.email : '',
      b.pax ? 'Guests: ' + b.pax + (b.country ? ' (' + b.country + ')' : '') : '',
      b.guide ? 'Guide: ' + b.guide : '', b.boat ? 'Boat: ' + b.boat : '', b.vehicle ? 'Vehicle: ' + b.vehicle : '', b.stay ? 'Stay: ' + b.stay : '',
      b.target ? 'Target species: ' + b.target : '',
      b.total > 0 ? 'Total: Rs ' + b.total + ' | Paid: Rs ' + t.paidOf(b) + ' | Balance: Rs ' + t.balanceOf(b) : '',
      b.itinerary ? '\nItinerary:\n' + b.itinerary : ''
    ].filter(Boolean);
    return {
      summary: (b.name || 'Guest') + ' – ' + (b.package || 'Tour'),
      description: lines.join('\n'),
      start: { date: b.date },
      end: { date: t.addDays(end, 1) },        // all-day end is exclusive
      transparency: 'transparent'
    };
  }
  function persist(id, fields) {
    const cur = TB().getBooking(id); if (!cur) return;
    const c = JSON.parse(JSON.stringify(cur)); Object.assign(c, fields);
    TB().Store.save('bookings', c);              // onSave sees an unchanged signature and stops
  }
  async function delEvent(calId, evId) {
    if (!calId || !evId) return;
    try { await api('/calendars/' + enc(calId) + '/events/' + enc(evId), { method: 'DELETE' }); }
    catch (e) { if (e.status !== 404 && e.status !== 410) throw e; }
  }
  async function syncOne(id) {
    const b = TB().getBooking(id); if (!b) return;
    const sig = sigOf(b);
    if (b.status === 'Lost' || !b.date) {
      if (b.gcalEventId) { await delEvent(b.gcalCalId, b.gcalEventId); persist(id, { gcalEventId: '', gcalCalId: '', gcalSig: '' }); }
      return;
    }
    await ensureCalendars();
    const target = calIds[b.status]; if (!target) return;
    if (b.gcalEventId && b.gcalSig === sig && b.gcalCalId === target) return;     // nothing changed
    let evId = b.gcalEventId, calId = b.gcalCalId;
    const body = eventBody(b);
    if (evId && calId) {
      try {
        if (calId !== target) { await api('/calendars/' + enc(calId) + '/events/' + enc(evId) + '/move?destination=' + enc(target), { method: 'POST' }); calId = target; }
        await api('/calendars/' + enc(calId) + '/events/' + enc(evId), { method: 'PUT', body: JSON.stringify(body) });
      } catch (e) { if (e.status === 404 || e.status === 410) evId = ''; else throw e; }
    }
    if (!evId) { const r = await api('/calendars/' + enc(target) + '/events', { method: 'POST', body: JSON.stringify(body) }); evId = r.id; calId = target; }
    persist(id, { gcalEventId: evId, gcalCalId: calId, gcalSig: sig });
  }

  /* ---------- queue + errors ---------- */
  function fail(e) {
    console.error('Calendar sync', e);
    TB().toast('Calendar sync: ' + (e.message || e), true, { label: 'Reconnect', fn: connect });
  }
  function enqueue(fn) { chain = chain.then(fn).catch(fail); return chain; }

  /* ---------- hooks called by the dashboard ---------- */
  function onSave(b) {
    if (!configured()) return;
    if (!wasConnected()) {
      if (!hinted && b.date && b.status !== 'Lost') { hinted = true; TB().toast('Booking saved. Connect Google Calendar to show it there.', false, { label: 'Connect', fn: connect }); }
      return;
    }
    enqueue(() => syncOne(b.id));
  }
  function onSaveMany(items) { if (configured() && wasConnected()) items.forEach((b) => enqueue(() => syncOne(b.id))); }
  function onRemove(b) {
    if (!configured() || !wasConnected() || !b || !b.gcalEventId) return;
    enqueue(() => delEvent(b.gcalCalId, b.gcalEventId));
  }

  /* ---------- settings card ---------- */
  function paintStatus() {
    const el = $('gcStatus'); if (!el) return;
    el.innerHTML = !configured()
      ? '<i class="fa-solid fa-triangle-exclamation" style="color:var(--gold-dark)"></i> Not set up yet: paste your Google Client ID at the top of <code>calendar-sync.js</code>.'
      : (token && Date.now() < tokenExp)
        ? '<i class="fa-solid fa-circle-check" style="color:var(--green-2)"></i> <strong>Connected.</strong> New and edited bookings sync automatically.'
        : '<i class="fa-regular fa-circle"></i> Not connected in this session. Click Connect (needed once after each login/refresh).';
  }
  async function connect() {
    if (!configured()) return TB().toast('Add your Google Client ID in calendar-sync.js first', true);
    try { await getToken(); await ensureCalendars(); TB().toast('Google Calendar connected'); paintStatus(); }
    catch (e) { fail(e); }
  }
  async function syncAll() {
    if (!configured()) return TB().toast('Add your Google Client ID in calendar-sync.js first', true);
    try { await getToken(); } catch (e) { return fail(e); }
    const list = TB().DB.bookings.filter((b) => b.date && b.status !== 'Lost');
    TB().toast('Syncing ' + list.length + ' booking(s)…');
    list.forEach((b) => enqueue(() => syncOne(b.id)));
    enqueue(async () => TB().toast('Calendar sync finished'));
  }
  function disconnect() {
    if (token && window.google) google.accounts.oauth2.revoke(token, () => {});
    token = ''; tokenExp = 0; calIds = {}; try { localStorage.removeItem('tb_gcal_on'); } catch (e) { /* ignore */ }
    paintStatus(); TB().toast('Disconnected. Existing calendar events stay in Google.');
  }

  function mount() {
    const tab = $('tabSettings'); if (!tab || $('gcCard')) return;
    tab.insertAdjacentHTML('afterbegin',
      '<div class="card" id="gcCard"><h2><i class="fa-brands fa-google"></i> Google &amp; Apple Calendar</h2>' +
      '<p class="info" id="gcStatus"></p>' +
      '<p class="info">Each stage gets its own colour: ' + STAGES.map((s) => '<span class="wk-tag" style="background:' + COLORS[s][0] + ';color:' + COLORS[s][1] + '">' + s + '</span>').join(' ') +
      '<br>Apple Calendar: on iPhone/Mac add the same Google account (Settings → Calendar → Accounts → Add Account → Google) and these five calendars appear with the same colours.</p>' +
      '<div class="toolbar"><div class="group">' +
      '<button class="btn btn-primary btn-sm" id="gcConnect" type="button"><i class="fa-brands fa-google"></i> Connect Google Calendar</button>' +
      '<button class="btn btn-gold btn-sm" id="gcSyncAll" type="button"><i class="fa-solid fa-rotate"></i> Sync all existing bookings</button>' +
      '<button class="btn btn-outline btn-sm" id="gcOff" type="button">Disconnect</button>' +
      '</div></div></div>');
    $('gcConnect').addEventListener('click', connect);
    $('gcSyncAll').addEventListener('click', syncAll);
    $('gcOff').addEventListener('click', disconnect);
    paintStatus();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();

  window.TBCal = { onSave, onSaveMany, onRemove };
})();
