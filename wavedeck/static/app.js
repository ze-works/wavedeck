// ===========================================================================
// State + helpers
// ===========================================================================
const SIGNAL_PALETTE = ['#569cd6','#4ec9b0','#dcdcaa','#ce9178','#c586c0','#9cdcfe','#b5cea8','#d7ba7d'];

const state = {
  cores: [],          // /api/cores result
  decoders: [],       // /api/decoders result (axi-lite/full/stream configs)
  transactions: {},   // decoder name -> Transaction[] computed from laData
  hiddenSignals: new Set(),  // signal names not to render (in panel and canvas)
  decoderCollapsed: new Set(),  // decoder names whose member signals are folded away
  userDividers: [],   // [{beforeName: 'axi_xxx'}, …]  user-inserted dividers
  unGroupedOrder: null,  // null = probe order; or array of names in display order
  vioRows: {},        // core -> last vio_read
  laData: null,       // {depth, signals}
  cursorIdx: null, altCursorIdx: null,
  zoom: 8, scrollX: 0,
  pollTimer: null,
  continuous: false, continuousLoop: null,
  offline: false,     // true once a VCD has been loaded
  profilePath: '',
  connected: false,   // mirror of /api/status connection state
  hbTimer: null,
};

async function api(path, opts={}) {
  const r = await fetch(path, opts);
  if (!r.ok) {
    let body = await r.text();
    let parsed = null;
    try { parsed = JSON.parse(body); } catch {}
    if (r.status === 503 && parsed && parsed.auto_disconnected) {
      onLinkLost(parsed.message || 'link lost');
    }
    throw new Error((parsed && parsed.message) || body || ('HTTP '+r.status));
  }
  return r.json();
}

// ---------------------------------------------------------------------------
// Disconnect detection / toast
// ---------------------------------------------------------------------------
function toast(msg, kind='err', ms=5000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast ' + (kind==='info'?'info':'');
  t.style.display = '';
  if (t._timer) clearTimeout(t._timer);
  t._timer = setTimeout(()=> { t.style.display = 'none'; }, ms);
}

function uiSetDisconnected(reason) {
  state.connected = false;
  document.getElementById('app') && document.getElementById('app').classList.add('disconnected');
  document.querySelector('.app').classList.add('disconnected');
  setBadge(false, 'disconnected' + (reason ? ' (link lost)' : ''));
  // stop background loops
  if (state.pollTimer)       { clearInterval(state.pollTimer); state.pollTimer = null;
    const cb = document.getElementById('autoPoll'); if (cb) cb.checked = false; }
  if (state.continuousLoop)  { state.continuous = false; state.continuousLoop = null;
    const cb = document.getElementById('continuous'); if (cb) cb.checked = false; }
}
function uiSetConnected() {
  state.connected = true;
  document.querySelector('.app').classList.remove('disconnected');
  setBadge(true, 'connected');
}
function onLinkLost(reason) {
  if (!state.connected) return;    // already disconnected
  uiSetDisconnected(reason);
  toast('⚠ FPGA disconnected: ' + reason, 'err', 7000);
}

async function heartbeat() {
  try {
    const r = await fetch('/api/status?ping=1');
    if (!r.ok) return;
    const s = await r.json();
    if (state.connected && !s.connected) {
      onLinkLost(s.last_error || 'link lost');
    } else if (!state.connected && s.connected) {
      uiSetConnected();
      toast('⮕ FPGA reconnected', 'info', 3000);
    }
  } catch (_e) { /* server itself offline; ignore */ }
}
function startHeartbeat() {
  if (state.hbTimer) return;
  state.hbTimer = setInterval(heartbeat, 2000);
}

// View mode: 'both' | 'vio' | 'la'.  Toggles CSS classes on the root.
function setViewMode(mode) {
  const app = document.querySelector('.app');
  app.classList.remove('view-vio','view-la','view-both');
  app.classList.add('view-'+mode);
  // Re-fit waveform after layout change.
  setTimeout(drawWave, 0);
}

// Disable view options for cores not present in the loaded profile.
// Called after every /api/cores refresh.  Also hides the per-kind
// toolbar groups so the user can't try operations on cores the
// bitstream doesn't have.
function gateViewByCores() {
  const hasVio = state.cores && state.cores.some(c=>c.type==='vio');
  const hasLa  = state.cores && state.cores.some(c=>c.type==='la');
  const sel = document.getElementById('viewMode');
  if (sel) {
    for (const opt of sel.options) {
      if (opt.value === 'vio')       opt.disabled = !hasVio;
      else if (opt.value === 'la')   opt.disabled = !hasLa;
      else if (opt.value === 'both') opt.disabled = !(hasVio && hasLa);
    }
    // If current selection is now invalid, pick the first that works.
    if (sel.selectedOptions[0] && sel.selectedOptions[0].disabled) {
      const pref = hasVio && hasLa ? 'both' : hasLa ? 'la' : hasVio ? 'vio' : 'both';
      sel.value = pref;
      setViewMode(pref);
    }
  }
  // Hide toolbar groups for absent cores. We tag each LA/VIO control
  // with data-needs="la" / "vio" so this is a single CSS-class flip.
  // IMPORTANT: when showing, restore display:contents (the inline
  // markup uses <span data-needs=… style="display:contents">).  Setting
  // display='' would clear that, the <span> would revert to inline, and
  // its children (including .sep divs) would no longer be flex-items of
  // the toolbar — manifesting as height/baseline mismatches.
  document.querySelectorAll('[data-needs="la"]') .forEach(e=>{ e.style.display = hasLa  ? 'contents' : 'none'; });
  document.querySelectorAll('[data-needs="vio"]').forEach(e=>{ e.style.display = hasVio ? 'contents' : 'none'; });
}
function setBadge(connected, text) {
  const b = document.getElementById('connBadge');
  b.className = 'pill ' + (connected===true ? 'ok' : connected===false ? 'err' : '');
  document.getElementById('connText').textContent = text;
  const btnC  = document.getElementById('btnConnect');
  const btnCA = document.getElementById('btnConnectAuto');
  if (btnC)  btnC.disabled  = connected===true;
  if (btnCA) btnCA.disabled = connected===true;
  document.getElementById('btnDisconnect').disabled = connected!==true;
  // Persist for guard checks elsewhere; uiSetConnected/uiSetDisconnected
  // also touch this, but keep it correct when called directly.
  if (connected === true) state.connected = true;
  else if (connected === false) state.connected = false;
}
function setSrcBadge(kind) {
  const b = document.getElementById('srcBadge');
  b.className = 'pill ' + (kind==='offline' ? 'err' : 'ok');
  document.getElementById('srcText').textContent = kind==='offline' ? 'offline VCD' : 'live JTAG';
  document.getElementById('btnExitOffline').style.display = kind==='offline' ? '' : 'none';
}

// ===========================================================================
// Devices / connect
// ===========================================================================
async function api_listDevices() {
  try {
    const d = await api('/api/devices');
    const sel = document.getElementById('dev'); sel.innerHTML='';
    if (d.length===0) {
      const o = document.createElement('option'); o.value=''; o.textContent='(no FTDI devices found)'; sel.appendChild(o);
    } else d.forEach(x => {
      const o = document.createElement('option');
      // value carries the serial number; the port (channel) is selected
      // separately, because `iface` here is the channel count, not a port id.
      o.value = x.sernum;
      o.textContent = `${x.sernum || '(no serial)'} — ${x.desc} [${x.iface} channels]`;
      sel.appendChild(o);
    });
  } catch(e){ alert('listDevices: '+e.message); }
}
async function api_connect() {
  try {
    const sernum = document.getElementById('dev').value;
    const port   = Number(document.getElementById('port').value) || 1;
    if (sernum === undefined || sernum === null) { alert('No device. Click ⟳ Devices.'); return; }
    setBadge(null, 'connecting…');
    await api('/api/connect', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({sernum, port,
        tap:document.getElementById('tap').value,
        user:document.getElementById('user').value})});
    uiSetConnected();
    renderLaSetup();
    vioRead(); laStateRefresh();
  } catch(e){ setBadge(false, 'failed'); toast('connect: '+e.message, 'err'); }
}
async function api_disconnect() {
  try { await api('/api/disconnect', {method:'POST'}); } catch (e) { /* tolerate */ }
  uiSetDisconnected();
}
async function api_connectAuto() {
  try {
    setBadge(null, 'auto-connecting…');
    const r = await api('/api/connect/auto', {method:'POST'});
    uiSetConnected();
    renderLaSetup();
    vioRead(); laStateRefresh();
    toast('connected · ' + (r.cores||[]).map(c=>c.name+'='+(c.uuid||'').slice(0,8)+'…').join(' '), 'info', 4000);
  } catch(e){ setBadge(false, 'failed'); toast('auto-connect: '+e.message, 'err', 8000); }
}
function toggleAdvancedConnect() {
  const el = document.getElementById('advConnect');
  el.style.display = (el.style.display === 'none') ? 'inline-flex' : 'none';
  if (el.style.display !== 'none' && !document.getElementById('dev').options.length) api_listDevices();
}

// ===========================================================================
// Profile selector
// ===========================================================================
async function loadProfileList() {
  try {
    const list = await api('/api/profiles');
    const sel = document.getElementById('profileSel'); sel.innerHTML='';
    list.forEach(p => {
      const o = document.createElement('option');
      o.value = p.path;
      const cs = (p.cores||[]).map(c => `${c.name}(${c.type})`).join(', ');
      o.textContent = `${p.name}  [${cs || (p.error || '?')}]`;
      o.disabled = !p.valid;
      sel.appendChild(o);
    });
    const cur = await api('/api/profile/current');
    if (cur.path) {
      sel.value = cur.path;
      state.profilePath = cur.path;
      document.getElementById('profilePath').textContent = cur.name;
    }
  } catch(e) { console.warn('profile list', e); }
}
async function profileSelect(forcedPath) {
  const path = forcedPath || document.getElementById('profileSel').value;
  if (!path || path === state.profilePath) return;
  if (!confirm(`Switch profile to:\n${path}\n\n(this disconnects any active session)`)) {
    document.getElementById('profileSel').value = state.profilePath;
    return;
  }
  await api('/api/profile/select', {method:'POST',
    headers:{'content-type':'application/json'}, body: JSON.stringify({path})});
  setBadge(false, 'disconnected');
  state.cores = await api('/api/cores');
  state.profilePath = path;
  // Update label: prefer dropdown's text, fall back to basename for paths
  // selected from the file picker that are not in the profile-dir scan.
  const sel = document.getElementById('profileSel');
  const opt = [...sel.options].find(o => o.value === path);
  document.getElementById('profilePath').textContent =
    opt ? opt.textContent : path.split(/[\\/]/).slice(-1)[0];
  state.vioRows = {}; state.laData = null;
  state.cursorIdx = state.altCursorIdx = null;
  document.getElementById('waveEmpty').style.display = '';
  renderSignals(); renderBottomPanel(); drawWave();
  document.getElementById('stCores').textContent = 'cores: ' + state.cores.map(c=>c.name+'('+c.type+')').join(', ');
  gateViewByCores();
  await loadDecoders();
}
// ---------------------------------------------------------------------------
// Decoder loading / saving
// ---------------------------------------------------------------------------
async function loadDecoders() {
  // Pull whatever the profile has on disk; if empty, auto-detect from
  // current LA probes and pre-populate so the user sees suggestions.
  let cfg = [];
  try { cfg = await api('/api/decoders'); } catch(e) { cfg = []; }
  if (!cfg || cfg.length === 0) {
    const la = state.cores.find(c => c.type === 'la');
    if (la) cfg = autoDetectDecoders(la.probes || []);
  }
  state.decoders = cfg.map(d => ({...d, enabled: d.enabled !== false}));
  renderDecoderList();
  runDecoders();
  drawWave();
}

async function saveDecoders() {
  try {
    await api('/api/decoders', {method:'POST',
      headers:{'content-type':'application/json'},
      body: JSON.stringify({decoders: state.decoders})});
    toast('decoders saved to profile', 'info', 2500);
  } catch(e) { toast('save: '+e.message, 'err'); }
}

function renderDecoderList() {
  const root = document.getElementById('decoderList');
  if (!root) return;
  if (!state.decoders.length) {
    root.innerHTML = '<div style="color:var(--fg-dim)">No decoders configured. Click "Auto-detect" to scan probe names.</div>';
    return;
  }
  root.innerHTML = state.decoders.map((d, i) => {
    const sigs = Object.entries(d.signals || {}).map(([k,v])=>`<code>${k}=${v}</code>`).join(' ');
    return `
      <div class="decoder-row" style="border:1px solid var(--border); padding:4px 8px; margin:2px 0; border-radius:3px;">
        <label><input type="checkbox" ${d.enabled !== false ? 'checked':''} onchange="toggleDecoder(${i}, this.checked)">
          <span style="color:${DECODER_COLORS[d.type+'-wr']||DECODER_COLORS[d.type]||'#888'}; font-weight:bold">${d.type}</span>
          <code>${d.name}</code>
          ${d.auto_detected ? '<span style="color:var(--fg-dim); font-size:10px"> auto</span>' : ''}
        </label>
        <button onclick="removeDecoder(${i})" style="float:right">✕</button>
        <div style="font-size:10px; color:var(--fg-dim); margin-top:2px">${sigs}</div>
      </div>`;
  }).join('');
}

function toggleDecoder(i, on) {
  state.decoders[i].enabled = on;
  runDecoders();
  renderSignals(); drawWave();
}

function removeDecoder(i) {
  state.decoders.splice(i, 1);
  renderDecoderList();
  runDecoders();
  renderSignals(); drawWave();
}

function autoDetectAndAdd() {
  const la = state.cores.find(c => c.type === 'la');
  if (!la) return;
  const found = autoDetectDecoders(la.probes || []);
  // Don't re-add a decoder that already covers the same set of probes,
  // even under a different name — e.g. an explicit "axis" mapping must
  // not coexist with an auto-suggested "as" using the same probes.
  const sigSetOf = (d) => JSON.stringify([...new Set(Object.values(d.signals || {}))].sort());
  const existingSets   = new Set(state.decoders.map(sigSetOf));
  const existingNames  = new Set(state.decoders.map(d => d.name + '|' + d.type));
  let added = 0;
  for (const d of found) {
    if (existingNames.has(d.name + '|' + d.type)) continue;
    if (existingSets.has(sigSetOf(d))) continue;
    state.decoders.push({...d, enabled: true});
    added++;
  }
  renderDecoderList();
  runDecoders();
  renderSignals(); drawWave();
  toast(`auto-detect: ${added} decoder(s) added (${found.length} candidate${found.length===1?'':'s'} found)`, 'info', 3500);
}

function toggleDecoderDrawer() {
  const d = document.getElementById('decoderDrawer');
  d.style.display = (d.style.display === 'none') ? '' : 'none';
  if (d.style.display !== 'none') renderDecoderList();
}

async function profileBrowse(ev) {
  const btn = ev?.currentTarget;
  if (btn && btn.disabled) return;        // already in-flight on this tab
  if (btn) btn.disabled = true;
  try {
    const r = await api('/api/profile/browse', {method:'POST'});
    if (r.busy) {
      toast('A file picker is already open — finish it first.', 'info', 3500);
      return;
    }
    if (!r.path) return;  // user cancelled
    await profileSelect(r.path);
  } catch(e) {
    toast('browse: '+e.message, 'err');
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ===========================================================================
// VIO
// ===========================================================================
async function vioRead() {
  for (const core of state.cores.filter(c=>c.type==='vio')) {
    try { state.vioRows[core.name] = await api('/api/vio/'+core.name+'/read'); }
    catch(e) { state.vioRows[core.name] = null; }
  }
  renderSignals();
}
async function vioWriteAll() {
  for (const core of state.cores.filter(c=>c.type==='vio')) {
    const values = [];
    core.probes.forEach((p, idx) => {
      if (p.direction !== 'out') return;
      const el = document.querySelector(`input[data-vio-input="${core.name}/${idx}"]`);
      values.push({idx, hex: (el && el.value) || '0x0'});
    });
    await api('/api/vio/'+core.name+'/write', {method:'POST',
      headers:{'content-type':'application/json'}, body: JSON.stringify({values})});
  }
  vioRead();
}

// ===========================================================================
// LA
// ===========================================================================
async function laRun(imm) {
  // Refuse a conditional run when no trigger probe is enabled — the
  // hardware would otherwise WAIT_TRIG forever (probes_en=0 with AND
  // never fires, see la_trigger_unit.v).
  if (!imm) {
    const enabled = _collectProbes(document.getElementById('trigTbody'));
    if (enabled.length === 0) {
      toast('No trigger probes enabled. Tick at least one row in the Setup drawer (or use ▶▶ Run-imm).', 'err', 7000);
      return;
    }
  }
  // Push all current Setup-drawer values to the hardware first, so the
  // user never has to remember a separate "Apply" step.
  if (!await _applyAllLaSettings()) return;
  for (const core of state.cores.filter(c=>c.type==='la')) {
    await api('/api/la/'+core.name+'/run'+(imm?'?immediate=1':''), {method:'POST'});
  }
  laStateRefresh();
}
async function laStop() {
  for (const core of state.cores.filter(c=>c.type==='la')) {
    await api('/api/la/'+core.name+'/stop', {method:'POST'});
  }
  laStateRefresh();
}
async function laStateRefresh() {
  for (const core of state.cores.filter(c=>c.type==='la')) {
    try {
      const s = await api('/api/la/'+core.name+'/state');
      document.getElementById('stLa').textContent = `la: ${s.state}`;
      document.getElementById('stSamples').textContent = s.samples;
    } catch(e) { document.getElementById('stLa').textContent = 'la: ?'; }
  }
}
async function laRead() {
  const core = state.cores.find(c=>c.type==='la');
  if (!core) return;
  state.laData = await api('/api/la/'+core.name+'/read');
  state.offline = false; setSrcBadge('live');
  state.cursorIdx = state.altCursorIdx = null;
  document.getElementById('waveEmpty').style.display = state.laData.depth ? 'none' : '';
  document.getElementById('stSamples').textContent = state.laData.depth;
  _scrollTriggerToCenter();
  runDecoders();
  renderSignals(); drawWave();
}
async function laRunAndRead(imm) {
  const core = state.cores.find(c=>c.type==='la');
  if (!core) return;
  if (!imm) {
    // No trigger probe ticked? Fall back to immediate run silently —
    // capture filter (if any) still gates which samples land in the
    // buffer.  Run-imm and Run are now the same when there is nothing
    // for the trigger to wait on.
    const enabled = _collectProbes(document.getElementById('trigTbody'));
    if (enabled.length === 0) imm = true;
  }
  if (!await _applyAllLaSettings()) return;
  document.getElementById('stLa').textContent = 'la: running…';
  // Conditional run can wait for a real signal event — give it 15 s by
  // default; immediate run wraps up in a single JTAG round-trip.
  const tout = imm ? 4 : 15;
  const url = '/api/la/'+core.name+'/run_and_read'
    + '?immediate=' + (imm ? '1' : '0') + '&timeout=' + tout;
  state.laData = await api(url, {method:'POST'});
  state.offline = false; setSrcBadge('live');
  state.cursorIdx = state.altCursorIdx = null;
  document.getElementById('waveEmpty').style.display = state.laData.depth ? 'none' : '';
  document.getElementById('stSamples').textContent = state.laData.depth;
  const fired = ['FULL','POST_TRIG_DONE','DONE','RUN_DONE'].includes(state.laData.final_state);
  const nW = state.laData.num_window || 1;
  const wD = state.laData.window_depth || state.laData.depth;
  document.getElementById('stLa').textContent = `la: ${state.laData.final_state}`
    + (fired ? '' : ' (timed out — trigger never matched)')
    + (Number.isInteger(state.laData.trig_pos) ? ` · T@${state.laData.trig_pos}` : '')
    + (nW > 1 ? ` · ${nW}×${wD}` : '');
  if (!fired) {
    toast(`Trigger never matched within timeout — showing pre-trigger samples (final_state=${state.laData.final_state}).`, 'err', 6000);
  }
  _scrollTriggerToCenter();
  runDecoders();
  renderSignals(); drawWave();
}
function laVcd() {
  const core = state.cores.find(c=>c.type==='la');
  if (!core) return;
  window.location.href = '/api/la/'+core.name+'/vcd';
}

// ===========================================================================
// LA setup drawer (Trigger / Capture / Window)
// ===========================================================================
function toggleLaSetup() {
  const d = document.getElementById('laSetup');
  d.style.display = (d.style.display === 'none') ? '' : 'none';
  if (d.style.display !== 'none') renderLaSetup();
}

function _opOptions(width) {
  if (width === 1) {
    return [
      ['nop',       'NOP'],
      ['zero',      '== 0'],
      ['one',       '== 1'],
      ['rise',      'rising edge'],
      ['fall',      'falling edge'],
      ['both_edge', 'either edge'],
      ['no_tran',   'no transition'],
    ];
  }
  return [
    ['nop', 'NOP'], ['eq', '='], ['neq', '!='],
    ['lt', '<'], ['le', '<='], ['gt', '>'], ['ge', '>='],
  ];
}

function _renderProbeRow(probe, defaultOp, defaultEnable) {
  const tr = document.createElement('tr');
  const opts = _opOptions(probe.width);
  const opSel = opts.map(([k, label]) =>
    `<option value="${k}"${k===defaultOp?' selected':''}>${label}</option>`).join('');
  const radixSel =
    `<option value="16">hex</option><option value="2">bin</option><option value="10">dec</option>`;
  tr.innerHTML =
    `<td><input type="checkbox" class="trig-en"${defaultEnable?' checked':''}></td>` +
    `<td>${probe.name}</td>` +
    `<td>${probe.width}</td>` +
    `<td><select class="trig-op">${opSel}</select></td>` +
    `<td><select class="trig-radix">${radixSel}</select></td>` +
    `<td><input type="text" class="trig-val" value="0"></td>`;
  tr.dataset.probeName = probe.name;
  tr.dataset.probeWidth = probe.width;
  // Configuring a row (op / radix / value) auto-checks Enable so users
  // don't have to remember the extra step.
  const enCb = tr.querySelector('.trig-en');
  ['change','input'].forEach(ev => {
    tr.querySelectorAll('.trig-op,.trig-radix,.trig-val').forEach(el =>
      el.addEventListener(ev, () => { enCb.checked = true; }));
  });
  return tr;
}

function renderLaSetup() {
  const core = state.cores.find(c=>c.type==='la');
  const trigT = document.getElementById('trigTbody');
  const capT  = document.getElementById('capTbody');
  trigT.innerHTML = ''; capT.innerHTML = '';
  if (!core) {
    const empty = '<tr><td colspan="6" style="color:var(--fg-dim)">No LA core in profile.</td></tr>';
    trigT.innerHTML = empty; capT.innerHTML = empty;
    return;
  }
  // Efinix probe_type encoding (efx_dbg/define.py LogicNProbe.TID):
  //   1 = DATA AND TRIGGER, 2 = DATA ONLY, 3 = TRIGGER ONLY.
  // So a probe contributes to triggering iff probe_type ∈ {1,3} and to
  // data capture iff probe_type ∈ {1,2}.
  const trigProbes = core.probes.filter(p => p.probe_type === 1 || p.probe_type === 3);
  const dataProbes = core.probes.filter(p => p.probe_type === 1 || p.probe_type === 2);
  // Both tables render every probe disabled.  When the user touches the
  // Op / Value / Radix select on a row, _renderProbeRow auto-checks the
  // Enable box — so configuring a row implicitly enables it, and rows
  // the user didn't touch don't accidentally constrain the AND-of-
  // enabled-probes trigger.  _collectProbes also strips disabled rows
  // before POSTing, so probes_en on the server matches the user's intent.
  trigProbes.forEach(p => trigT.appendChild(
    _renderProbeRow(p, p.width===1?'one':'eq', false)));
  dataProbes.forEach(p => capT.appendChild(
    _renderProbeRow(p, p.width===1?'one':'eq', false)));

  // Capture-condition logic is only present in hardware when the LA
  // core was generated with capture_control=true. If not, dim/disable
  // the section and explain why — otherwise the user wastes time
  // wondering why their tick==1 capture filter does nothing.
  const capUnsupportedEl = document.getElementById('capUnsupported');
  const capControls      = document.getElementById('capControls');
  const capTable         = document.getElementById('capTable');
  if (core.capture_control) {
    capUnsupportedEl.style.display = 'none';
    capControls.style.display = ''; capTable.style.display = '';
  } else {
    capUnsupportedEl.style.display = '';
    capControls.style.display = 'none'; capTable.style.display = 'none';
  }

  // Default values: window_depth = core's full data_depth (i.e., one big
  // window), num_window = 1, trig_pos = centre of the window.  These are
  // re-applied every time the Setup drawer is opened so the user always
  // starts from a "max depth, centred trigger" baseline; their previous
  // edits within the same browser session are intentionally not sticky.
  if (core.data_depth) {
    const wd = document.getElementById('winDepth');
    const nw = document.getElementById('numWin');
    const tp = document.getElementById('trigPos');
    wd.value = String(core.data_depth);
    nw.value = '1';
    tp.value = String(core.data_depth >> 1);
    _refreshWindowMaxes();
  }
}

function _floorPow2(n) { let p=1; while (p*2<=n) p*=2; return Math.max(1, p); }

// Refresh the "max …" hint badges next to each window-input.
function _refreshWindowMaxes() {
  const core = state.cores.find(c=>c.type==='la');
  if (!core || !core.data_depth) return;
  const total = core.data_depth;
  const nw = Math.max(1, Number(document.getElementById('numWin').value) || 1);
  const wd = Math.max(1, Number(document.getElementById('winDepth').value) || total);
  document.getElementById('winDepthMax').textContent = `max ${_floorPow2(total/nw)} (total ${total})`;
  document.getElementById('numWinMax').textContent   = `max ${Math.max(1, Math.floor(total/wd))}`;
  document.getElementById('trigPosMax').textContent  = `0..${wd-1} (centre = ${wd>>1})`;
}

// Window/trig_pos snap-and-couple. Fires on commit (onchange — i.e. blur
// or Enter), not on every keystroke, so the user can freely type a
// "weird" number; on commit we snap to the largest *valid* value that
// is ≤ what they typed.
//
//   window_depth  — must be a power of two ≤ data_depth/num_windows
//   num_windows   — any int ≥ 1, clamped to data_depth/window_depth
//   trig_pos      — any int in [0, window_depth-1]
function onWindowInput(changedId) {
  const core = state.cores.find(c=>c.type==='la');
  if (!core || !core.data_depth) return;
  const total = core.data_depth;
  const wd = document.getElementById('winDepth');
  const nw = document.getElementById('numWin');
  const tp = document.getElementById('trigPos');
  // Parse — non-numeric / negative / blank → fall back to the
  // permissive default (max).
  let numWin = Math.max(1, parseInt(nw.value, 10) || 1);
  let depth  = Math.max(1, parseInt(wd.value, 10) || total);

  if (changedId === 'numWin') {
    // Clamp num_windows so each window holds ≥ 1 sample.
    numWin = Math.min(Math.max(1, numWin), total);
    nw.value = String(numWin);
    depth = _floorPow2(Math.floor(total / numWin));
    wd.value = String(depth);
    tp.value = String(depth >> 1);   // recentre
  } else if (changedId === 'winDepth') {
    // Largest power-of-2 ≤ what the user typed, capped to total/numWin.
    const cap = Math.max(1, Math.floor(total / numWin));
    depth = _floorPow2(Math.min(depth, cap));
    wd.value = String(depth);
    if (numWin * depth > total) {
      numWin = Math.max(1, Math.floor(total / depth));
      nw.value = String(numWin);
    }
    tp.value = String(depth >> 1);   // recentre
  } else {
    // trigPos edit: clamp to [0, depth-1].
    let pos = Math.max(0, Math.min(depth - 1, parseInt(tp.value, 10) || 0));
    tp.value = String(pos);
  }
  _refreshWindowMaxes();
}

// After a fresh capture, scroll horizontally so the *first* trigger
// marker is roughly centred in the wave panel.
function _scrollTriggerToCenter() {
  if (!state.laData || !Number.isInteger(state.laData.trig_pos)) return;
  const cv = document.getElementById('wave-canvas');
  const w = cv.parentElement.getBoundingClientRect().width;
  // First-window trigger sample (collapses to trig_pos for num_window=1).
  const tx = state.laData.trig_pos * state.zoom + state.zoom / 2;
  state.scrollX = Math.max(0, tx - w/2);
}

function _collectProbes(tbody) {
  // Only POST rows the user actually enabled — disabled rows would
  // otherwise constrain the AND-of-enabled trigger to an impossible
  // condition (e.g. counter==0 AND tick==1).
  const rows = [];
  tbody.querySelectorAll('tr').forEach(tr => {
    if (!tr.dataset.probeName) return;
    if (!tr.querySelector('.trig-en').checked) return;
    rows.push({
      name:   tr.dataset.probeName,
      enable: true,
      op:     tr.querySelector('.trig-op').value,
      radix:  Number(tr.querySelector('.trig-radix').value),
      value:  tr.querySelector('.trig-val').value,
    });
  });
  return rows;
}

// Auto-apply LA settings before each Run. Returns truthy if everything
// pushed cleanly; on failure it toasts the error and returns false so
// the caller can abort the run.
async function _applyAllLaSettings() {
  const core = state.cores.find(c=>c.type==='la');
  if (!core) return true;        // nothing to apply
  // Window first — it determines trig_pos / depth used downstream.
  const num = (id) => {
    const v = document.getElementById(id).value.trim();
    return v === '' ? null : Number(v);
  };
  const winBody = {
    trig_pos: num('trigPos'),
    window_depth: num('winDepth'),
    num_window: num('numWin'),
    skip_count: num('skipCount'),
  };
  try {
    const r = await api('/api/la/'+core.name+'/window', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify(winBody)});
    document.getElementById('winStatus').textContent =
      `pos=${r.trig_pos ?? '-'} depth=${r.window_depth} num=${r.num_window} skip=${r.skip_count ?? '-'}`;
    document.getElementById('winStatus').style.color = 'var(--ok)';
  } catch (e) {
    document.getElementById('winStatus').textContent = 'error';
    document.getElementById('winStatus').style.color = 'var(--err)';
    toast('window: ' + e.message, 'err');
    return false;
  }
  // Trigger
  const trigBody = {
    global_op: document.getElementById('trigGlobalOp').value,
    probes: _collectProbes(document.getElementById('trigTbody')),
  };
  try {
    await api('/api/la/'+core.name+'/trigger', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify(trigBody)});
    const en = trigBody.probes.filter(p=>p.enable).length;
    document.getElementById('trigStatus').textContent =
      en ? `${en} probe(s), ${trigBody.global_op}` : 'no enabled probes';
    document.getElementById('trigStatus').style.color = en ? 'var(--ok)' : 'var(--warn)';
  } catch (e) {
    document.getElementById('trigStatus').textContent = 'error';
    document.getElementById('trigStatus').style.color = 'var(--err)';
    toast('trigger: ' + e.message, 'err');
    return false;
  }
  // Capture-condition — skip entirely when the bitstream lacks the
  // hardware support; the server would happily accept the POST but the
  // RTL hard-wires capture_enable=1 in that case.
  if (!core.capture_control) {
    document.getElementById('capStatus').textContent = 'unsupported (capture_control=false)';
    document.getElementById('capStatus').style.color = 'var(--warn)';
    return true;
  }
  const mode = document.getElementById('capMode').value;
  const capBody = {
    mode,
    global_op: document.getElementById('capGlobalOp').value,
    probes: mode === 'BASIC' ? _collectProbes(document.getElementById('capTbody')) : [],
  };
  try {
    await api('/api/la/'+core.name+'/capture', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify(capBody)});
    document.getElementById('capStatus').textContent = `${mode}${mode==='BASIC'?' / '+capBody.global_op:''}`;
    document.getElementById('capStatus').style.color = 'var(--ok)';
  } catch (e) {
    document.getElementById('capStatus').textContent = 'error';
    document.getElementById('capStatus').style.color = 'var(--err)';
    toast('capture: ' + e.message, 'err');
    return false;
  }
  return true;
}

// ----- continuous capture loop -----
function setupContinuous() {
  const cb = document.getElementById('continuous');
  cb.addEventListener('change', () => {
    state.continuous = cb.checked;
    if (cb.checked) {
      const loop = async () => {
        if (!state.continuous) return;
        try { await laRunAndRead(true); }
        catch(e) {
          state.continuous = false; cb.checked = false;
          alert('continuous capture stopped: '+e.message);
          return;
        }
        if (state.continuous) state.continuousLoop = setTimeout(loop, 200);
      };
      state.continuousLoop = setTimeout(loop, 0);
    } else {
      clearTimeout(state.continuousLoop); state.continuousLoop = null;
    }
  });
}

// ===========================================================================
// Render signals (left panel)
// ===========================================================================
function hideSignal(name) {
  state.hiddenSignals.add(name);
  renderSignals(); drawWave();
}
function showAllSignals() {
  state.hiddenSignals.clear();
  renderSignals(); drawWave();
}

// ---------------------------------------------------------------------------
// Context menu
// ---------------------------------------------------------------------------
// All listener references are tracked so closeContextMenu() can detach
// them — otherwise a 2nd right-click would race with a {once:true}
// document listener that closes the just-opened replacement menu.
const _ctx = { el: null, onClick: null, onEsc: null };
function closeContextMenu() {
  if (_ctx.el) { _ctx.el.remove(); _ctx.el = null; }
  if (_ctx.onClick) { document.removeEventListener('click', _ctx.onClick, true); _ctx.onClick = null; }
  if (_ctx.onEsc)   { document.removeEventListener('keydown', _ctx.onEsc);     _ctx.onEsc = null; }
}
function showContextMenu(ev, items) {
  closeContextMenu();
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  for (const it of items) {
    if (it === '-') {
      const sep = document.createElement('div'); sep.className = 'ctx-sep'; menu.appendChild(sep);
      continue;
    }
    if (it.label && !it.action) {
      const lbl = document.createElement('div'); lbl.className = 'ctx-label';
      lbl.textContent = it.label; menu.appendChild(lbl);
      continue;
    }
    const d = document.createElement('div');
    d.className = 'ctx-item';
    d.textContent = it.label;
    d.onclick = (e) => { e.stopPropagation(); const f = it.action; closeContextMenu(); f(); };
    menu.appendChild(d);
  }
  document.body.appendChild(menu);
  _ctx.el = menu;
  // Clamp inside viewport
  const r = menu.getBoundingClientRect();
  const px = Math.min(ev.clientX, window.innerWidth - r.width - 4);
  const py = Math.min(ev.clientY, window.innerHeight - r.height - 4);
  menu.style.left = Math.max(0, px) + 'px';
  menu.style.top  = Math.max(0, py) + 'px';
  // Capture-phase click handler so we close before any inner onclick
  // can fire on stray elements.  Wrapped in a fresh closure each time
  // so closeContextMenu can detach it cleanly on the next open.
  _ctx.onClick = (e) => {
    if (menu.contains(e.target)) return;   // click inside the menu — handled by item.onclick
    closeContextMenu();
  };
  _ctx.onEsc = (e) => { if (e.key === 'Escape') closeContextMenu(); };
  // Defer attaching so the contextmenu event that triggered this call
  // doesn't immediately satisfy the new listener.
  setTimeout(() => {
    if (!_ctx.el) return;   // already closed
    document.addEventListener('click', _ctx.onClick, true);
    document.addEventListener('keydown', _ctx.onEsc);
  }, 0);
}

// When a context menu is OPEN and the user right-clicks somewhere whose
// cursor position lands ON TOP of the menu (which is wider than the row
// it was anchored to), the new contextmenu event has the menu element as
// its target — so the signals-panel listener never sees it and the
// existing menu stays open without being replaced.  This handler closes
// the current menu and re-dispatches the contextmenu event on whatever
// is actually underneath the cursor.
document.addEventListener('contextmenu', (e) => {
  if (!_ctx.el || !_ctx.el.contains(e.target)) return;
  const x = e.clientX, y = e.clientY;
  closeContextMenu();
  e.preventDefault();
  setTimeout(() => {
    const u = document.elementFromPoint(x, y);
    if (u) u.dispatchEvent(new MouseEvent('contextmenu', {
      bubbles:true, cancelable:true, button:2, clientX:x, clientY:y
    }));
  }, 0);
}, true);

// Context-menu items for a signal row.
function _signalRowMenuItems(p, group) {
  return [
    {label: p.name + (group ? '  ('+group+')' : '')},   // label-only header
    '-',
    {label: 'Hide signal',                   action: () => hideSignal(p.name)},
    {label: 'Copy name to clipboard',        action: () => navigator.clipboard?.writeText(p.name).catch(()=>{})},
    '-',
    {label: '▼ Insert divider below',        action: () => _insertDividerNear(p.name, 'below')},
    {label: '▲ Insert divider above',        action: () => _insertDividerNear(p.name, 'above')},
    {label: '⟲ Remove nearby user-divider',  action: () => _removeNearestUserDivider(p.name)},
    '-',
    {label: 'Show all hidden signals',       action: showAllSignals},
  ];
}

function _insertDividerNear(name, where) {
  // The divider is keyed by "the row it appears BEFORE".  "above" =
  // before this name; "below" = before the NEXT name in the rendered
  // un-grouped order.
  const sigs = document.querySelectorAll('.signal-row.la-row:not(.indented)');
  const orderedNames = [...sigs].map(r => r.dataset.name);
  const i = orderedNames.indexOf(name);
  let target;
  if (where === 'above') target = name;
  else target = (i+1 < orderedNames.length) ? orderedNames[i+1] : null;
  if (!target) return;
  // De-dup
  if (!state.userDividers.find(ud => ud.beforeName === target)) {
    state.userDividers.push({beforeName: target});
    renderSignals(); drawWave();
  }
}
function _removeNearestUserDivider(name) {
  // Remove the divider whose beforeName is `name` (if any), else the one
  // immediately preceding the row in the rendered order.
  const idx = state.userDividers.findIndex(ud => ud.beforeName === name);
  if (idx >= 0) {
    state.userDividers.splice(idx, 1);
    renderSignals(); drawWave();
  }
}

// ---------------------------------------------------------------------------
// Drag-and-drop signal reordering
//   - bus rows  (kind=decoder)        → reorder state.decoders
//   - un-grouped la-rows              → reorder state.unGroupedOrder
//   - indented member rows            → not draggable (their order is
//                                        bound to their decoder)
// Cross-kind drops (bus over la-row or vice versa) are rejected with a
// toast.
// ---------------------------------------------------------------------------
function _rowKind(row) {
  if (!row) return null;
  if (row.classList.contains('bus-row')) return 'bus';
  if (row.dataset.group) return 'member';
  if (row.classList.contains('la-row')) return 'ungrouped';
  return null;
}
function _dragInit() {
  const root = document.getElementById('signals');
  if (root._dragWired) return;
  root._dragWired = true;
  let dragSrc = null;     // {kind, name}
  root.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.signal-row');
    if (!row) return;
    const k = _rowKind(row);
    if (k === 'member') {
      e.preventDefault();
      toast('Member of decoder "'+row.dataset.group+'" — disable that decoder first to reorder', 'info', 4000);
      return;
    }
    if (k !== 'bus' && k !== 'ungrouped') { e.preventDefault(); return; }
    dragSrc = {kind: k, name: row.dataset.name};
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/x-row', JSON.stringify(dragSrc));
  });
  const clearHighlights = () =>
    [...root.querySelectorAll('.drag-over-top, .drag-over-bot')]
      .forEach(el => el.classList.remove('drag-over-top','drag-over-bot'));
  root.addEventListener('dragover', (e) => {
    const row = e.target.closest('.signal-row');
    if (!row || !dragSrc) return;
    const k = _rowKind(row);
    // Only allow drops within the same kind.
    if (k !== dragSrc.kind) return;
    if (row.dataset.name === dragSrc.name) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = row.getBoundingClientRect();
    const top = (e.clientY - r.top) < r.height / 2;
    clearHighlights();
    row.classList.add(top ? 'drag-over-top' : 'drag-over-bot');
  });
  root.addEventListener('dragleave', (e) => {
    const row = e.target.closest('.signal-row');
    if (row) row.classList.remove('drag-over-top','drag-over-bot');
  });
  root.addEventListener('drop', (e) => {
    const row = e.target.closest('.signal-row');
    clearHighlights();
    if (!row || !dragSrc) return;
    const k = _rowKind(row);
    if (k !== dragSrc.kind) { dragSrc = null; return; }
    const tgt = row.dataset.name;
    if (tgt === dragSrc.name) { dragSrc = null; return; }
    e.preventDefault();
    const r = row.getBoundingClientRect();
    const before = (e.clientY - r.top) < r.height / 2;

    if (dragSrc.kind === 'bus') {
      // Reorder state.decoders.
      const arr = state.decoders;
      const fromI = arr.findIndex(d => d.name === dragSrc.name);
      let toI    = arr.findIndex(d => d.name === tgt);
      if (fromI < 0 || toI < 0) { dragSrc = null; return; }
      const [moved] = arr.splice(fromI, 1);
      if (fromI < toI) toI -= 1;             // adjust after removal
      if (!before) toI += 1;
      arr.splice(toI, 0, moved);
    } else if (dragSrc.kind === 'ungrouped') {
      const ungroupedRows = [...root.querySelectorAll('.signal-row.la-row:not(.indented)')];
      let order = ungroupedRows.map(r => r.dataset.name).filter(n => n !== dragSrc.name);
      let ti = order.indexOf(tgt);
      if (!before) ti += 1;
      order.splice(ti, 0, dragSrc.name);
      state.unGroupedOrder = order;
    }
    dragSrc = null;
    renderSignals(); drawWave();
  });
}
function renderSignals() {
  const root = document.getElementById('signals'); root.innerHTML = '';
  // Top spacer to align rows with the canvas ruler (RULER_H px tall).
  const spacer = document.createElement('div');
  spacer.className = 'signals-ruler-spacer';
  root.appendChild(spacer);

  state.cores.filter(c=>c.type==='vio').forEach(core => {
    const hdr = document.createElement('div');
    hdr.className = 'group-hdr vio-hdr';
    hdr.innerHTML = `<span>VIO · ${core.name}</span><span class="badge">${core.probes.length}</span>`;
    root.appendChild(hdr);
    const rows = state.vioRows[core.name];
    core.probes.forEach((p, idx) => {
      const row = document.createElement('div');
      row.className = 'signal-row vio-row';
      const cur = rows ? rows[idx] : null;
      const valHtml = p.direction === 'out'
        ? `<input data-vio-input="${core.name}/${idx}" type="text" value="${cur ? cur.hex : '0x0'}">`
        : `<span>${cur ? cur.hex : '—'}</span>`;
      row.innerHTML = `<div class="signal-name">
          <span class="dir ${p.direction}">${p.direction.toUpperCase()}</span>
          <span>${p.name}</span><span class="w">[${p.width-1}:0]</span>
        </div>
        <div class="signal-value">${valHtml}</div>`;
      root.appendChild(row);
    });
  });

  state.cores.filter(c=>c.type==='la').forEach(core => {
    const hdr = document.createElement('div');
    hdr.className = 'group-hdr la-hdr';
    const hiddenCount = core.probes.filter(p => state.hiddenSignals.has(p.name)).length;
    hdr.innerHTML = `<span>LA · ${core.name}</span>
      <span class="badge">depth=${core.data_depth}</span>` +
      (hiddenCount > 0
        ? `<button class="show-all" title="Show all hidden signals" onclick="showAllSignals()">+${hiddenCount} hidden</button>`
        : '');
    root.appendChild(hdr);

    // --- Map: probeName -> the decoder claiming it (first wins) -----
    const probeByName = Object.fromEntries(core.probes.map(p => [p.name, p]));
    const claimedBy = new Map();
    for (const d of (state.decoders || [])) {
      if (d.enabled === false) continue;
      for (const sigName of Object.values(d.signals || {})) {
        if (!claimedBy.has(sigName)) claimedBy.set(sigName, d.name);
      }
    }

    // --- Render each decoder group: bus row + (optional) indented members
    let firstGroup = true;
    for (const d of (state.decoders || [])) {
      if (d.enabled === false) continue;
      const txs = (state.transactions || {})[d.name] || [];
      const memberNames = Object.values(d.signals || {}).filter(n => probeByName[n]);
      if (memberNames.length === 0 && !txs.length) continue;
      const collapsed = state.decoderCollapsed.has(d.name);
      root.appendChild(_makeBusRow(d, txs, collapsed, memberNames.length));
      if (!collapsed) {
        for (const sigName of memberNames) {
          if (state.hiddenSignals.has(sigName)) continue;
          const p = probeByName[sigName];
          const idx = core.probes.indexOf(p);
          root.appendChild(_makeSignalRow(p, idx, {indent: true, group: d.name}));
        }
      }
      firstGroup = false;
    }

    // --- Un-grouped signals (not claimed by any enabled decoder) -----
    let unGrouped = core.probes.filter(p => !claimedBy.has(p.name));
    // Honour user-specified order for un-grouped only.
    if (state.unGroupedOrder) {
      const byName = Object.fromEntries(unGrouped.map(p => [p.name, p]));
      const ordered = state.unGroupedOrder.map(n => byName[n]).filter(Boolean);
      const rest    = unGrouped.filter(p => !state.unGroupedOrder.includes(p.name));
      unGrouped = [...ordered, ...rest];
    }
    if (unGrouped.length && !firstGroup) {
      const div = document.createElement('div'); div.className = 'signal-divider major'; root.appendChild(div);
    }
    let prevPrefix = null;
    for (const p of unGrouped) {
      if (state.hiddenSignals.has(p.name)) continue;
      const userDiv = state.userDividers.some(ud => ud.beforeName === p.name);
      const prefix = (p.name.split('_')[0] || '').toLowerCase();
      if (userDiv) {
        const div = document.createElement('div'); div.className = 'signal-divider user'; root.appendChild(div);
      } else if (prevPrefix !== null && prefix !== prevPrefix) {
        const div = document.createElement('div'); div.className = 'signal-divider'; root.appendChild(div);
      }
      prevPrefix = prefix;
      const idx = core.probes.indexOf(p);
      root.appendChild(_makeSignalRow(p, idx, {indent: false, group: null}));
    }
  });
}

function _makeBusRow(d, txs, collapsed, memberCount) {
  const row = document.createElement('div');
  row.className = 'signal-row bus-row';
  row.dataset.kind = 'decoder';
  row.dataset.name = d.name;
  row.setAttribute('draggable', 'true');
  const col = DECODER_COLORS[d.type+'-wr'] || DECODER_COLORS[d.type] || '#888';
  const glyph = collapsed ? '▶' : '▼';
  row.innerHTML = `
    <div class="signal-name bus-toggle" onclick="toggleDecoderCollapsed('${d.name.replace(/'/g, "\\'")}')" title="Click to ${collapsed?'expand':'collapse'}">
      <span class="bus-glyph">${glyph}</span>
      <span class="dir" style="border-color:${col}; color:${col}">${d.type.replace('axi-','').toUpperCase()}</span>
      <span>${d.name}</span>
      <span class="w">[${memberCount}]</span>
    </div>
    <div class="signal-value" style="color:var(--fg-dim); font-size:10px">${txs.length} tx</div>`;
  return row;
}

function _makeSignalRow(p, idx, opts) {
  const row = document.createElement('div');
  row.className = 'signal-row la-row' + (opts.indent ? ' indented' : '');
  row.dataset.kind = 'la';
  row.dataset.idx  = idx;
  row.dataset.name = p.name;
  if (opts.group) row.dataset.group = opts.group;
  row.setAttribute('draggable', 'true');
  // Drag handlers attached at panel level (delegation) for efficiency.
  let v = '—';
  if (state.laData && state.cursorIdx !== null) {
    const sig = state.laData.signals.find(s => s.name === p.name);
    if (sig && sig.values[state.cursorIdx] !== undefined) {
      v = '0x'+sig.values[state.cursorIdx].toString(16).padStart((p.width+3)>>2, '0');
    }
  }
  const col = SIGNAL_PALETTE[idx % SIGNAL_PALETTE.length];
  row.innerHTML = `<div class="signal-name">
      <span class="dir" style="border-color:${col}; color:${col}">LA</span>
      <span>${p.name}</span><span class="w">[${p.width-1}:0]</span>
    </div>
    <div class="signal-value">
      <button class="vis-toggle" title="Hide signal" onclick="event.stopPropagation(); hideSignal('${p.name.replace(/'/g, "\\'")}')">👁</button>
      <span>${v}</span>
    </div>`;
  return row;
}

function toggleDecoderCollapsed(name) {
  if (state.decoderCollapsed.has(name)) state.decoderCollapsed.delete(name);
  else state.decoderCollapsed.add(name);
  renderSignals(); drawWave();

  // Offline-VCD signals
  if (state.offline && state.laData) {
    const hdr = document.createElement('div');
    hdr.className = 'group-hdr';
    hdr.innerHTML = `<span>VCD · offline</span><span class="badge">${state.laData.signals.length}</span>`;
    root.appendChild(hdr);
    state.laData.signals.forEach((sig, idx) => {
      const row = document.createElement('div');
      row.className = 'signal-row'; row.dataset.kind='la'; row.dataset.idx=idx;
      let v = '—';
      if (state.cursorIdx !== null && sig.values[state.cursorIdx] !== undefined) {
        v = '0x'+sig.values[state.cursorIdx].toString(16).padStart((sig.width+3)>>2, '0');
      }
      const col = SIGNAL_PALETTE[idx % SIGNAL_PALETTE.length];
      row.innerHTML = `<div class="signal-name">
          <span class="dir" style="border-color:${col}; color:${col}">VCD</span>
          <span>${sig.name}</span><span class="w">[${sig.width-1}:0]</span>
        </div>
        <div class="signal-value">${v}</div>`;
      root.appendChild(row);
    });
  }
}

// ===========================================================================
// Bus decoders (AXI4-Lite, AXI4-Full, AXI4-Stream)
// ===========================================================================
// Each decoder reads a {sigName: probeName} mapping and the captured
// values, then emits Transaction[] = [{start, end, kind, text, color}].
// Decoders are pure data-in/data-out functions so we can re-run them
// cheaply on pan/zoom without re-fetching from the FPGA.

const DECODER_COLORS = {
  'axi-lite-wr':   '#54a3ff',
  'axi-lite-rd':   '#7ee787',
  'axi-full-wr':   '#1f8fff',
  'axi-full-rd':   '#3fb950',
  'axi-stream':    '#dcdcaa',
  'error':         '#f85149',
};

// Look up the captured values for a probe name; returns null if absent.
function _decoderProbe(laData, name) {
  if (!laData || !laData.signals) return null;
  const s = laData.signals.find(s => s.name === name);
  return s ? s.values : null;
}

// Detect AXI handshake (VALID&&READY) edges.  Returns indices where
// the channel completed a beat.
function _handshakeBeats(valid, ready) {
  const out = [];
  for (let i=0; i<valid.length; i++) {
    if (valid[i] && ready[i]) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------------------
// AXI4-Lite
// ---------------------------------------------------------------------------
function decodeAxiLite(laData, sigMap) {
  const G = (k) => _decoderProbe(laData, sigMap[k]);
  const aw_v = G('awvalid'), aw_r = G('awready'), aw_a = G('awaddr');
  const w_v  = G('wvalid'),  w_r  = G('wready'),  w_d  = G('wdata');
  const b_v  = G('bvalid'),  b_r  = G('bready'),  b_resp = G('bresp');
  const ar_v = G('arvalid'), ar_r = G('arready'), ar_a = G('araddr');
  const r_v  = G('rvalid'),  r_r  = G('rready'),  r_d  = G('rdata'), r_resp = G('rresp');
  if (!aw_v || !w_v || !b_v || !ar_v || !r_v) return [];

  const out = [];
  // WRITE: queue AW beats and W beats; pair on B.
  const awQ = _handshakeBeats(aw_v, aw_r);
  const wQ  = _handshakeBeats(w_v,  w_r);
  const bQ  = _handshakeBeats(b_v,  b_r);
  for (let i=0; i<bQ.length; i++) {
    const bi = bQ[i];
    const ai = awQ[i], wi = wQ[i];
    if (ai === undefined || wi === undefined) {
      out.push({start: bi, end: bi, kind:'error', text: 'WR? unmatched B beat', color: DECODER_COLORS.error});
      continue;
    }
    const a = aw_a[ai], d = w_d[wi], resp = b_resp ? b_resp[bi] : 0;
    out.push({
      start: Math.min(ai, wi), end: bi,
      kind: 'axi-lite-wr',
      text: `WR 0x${a.toString(16).toUpperCase()} = 0x${(d>>>0).toString(16).padStart(8,'0').toUpperCase()}` + (resp ? ` (resp=${resp})` : ''),
      color: DECODER_COLORS['axi-lite-wr'],
    });
  }
  // READ: pair AR with R
  const arQ = _handshakeBeats(ar_v, ar_r);
  const rQ  = _handshakeBeats(r_v,  r_r);
  for (let i=0; i<rQ.length; i++) {
    const ri = rQ[i], ai = arQ[i];
    if (ai === undefined) {
      out.push({start: ri, end: ri, kind:'error', text:'RD? unmatched R beat', color: DECODER_COLORS.error});
      continue;
    }
    const a = ar_a[ai], d = r_d[ri], resp = r_resp ? r_resp[ri] : 0;
    out.push({
      start: ai, end: ri,
      kind: 'axi-lite-rd',
      text: `RD 0x${a.toString(16).toUpperCase()} → 0x${(d>>>0).toString(16).padStart(8,'0').toUpperCase()}` + (resp ? ` (resp=${resp})` : ''),
      color: DECODER_COLORS['axi-lite-rd'],
    });
  }
  return out.sort((a,b)=>a.start-b.start);
}

// ---------------------------------------------------------------------------
// AXI4-Full (bursts via AWLEN/ARLEN, WLAST/RLAST)
// ---------------------------------------------------------------------------
function decodeAxiFull(laData, sigMap) {
  const G = (k) => _decoderProbe(laData, sigMap[k]);
  const aw_v=G('awvalid'), aw_r=G('awready'), aw_a=G('awaddr'), aw_len=G('awlen');
  const w_v =G('wvalid'),  w_r =G('wready'),  w_d=G('wdata'),   w_last=G('wlast');
  const b_v =G('bvalid'),  b_r =G('bready'),  b_resp=G('bresp');
  const ar_v=G('arvalid'), ar_r=G('arready'), ar_a=G('araddr'), ar_len=G('arlen');
  const r_v =G('rvalid'),  r_r =G('rready'),  r_d=G('rdata'),   r_last=G('rlast'), r_resp=G('rresp');
  if (!aw_v || !w_v || !b_v || !ar_v || !r_v) return [];

  const out = [];
  // WRITE bursts: AW addr/len, then collect wdata beats until WLAST, B closes.
  const awBeats = _handshakeBeats(aw_v, aw_r);
  const wBeats  = _handshakeBeats(w_v,  w_r);
  const bBeats  = _handshakeBeats(b_v,  b_r);
  let wIdx = 0;
  for (let i=0; i<awBeats.length; i++) {
    const ai = awBeats[i];
    const len  = (aw_len ? aw_len[ai] : 0) + 1;
    const addr = aw_a[ai];
    const beats = [];
    let lastBeat = ai;
    while (beats.length < len && wIdx < wBeats.length) {
      const wi = wBeats[wIdx++];
      beats.push({i: wi, data: w_d[wi]});
      lastBeat = wi;
      if (w_last && w_last[wi]) break;
    }
    // Find B beat that closes this transaction (next available)
    const bi = bBeats[i] !== undefined ? bBeats[i] : lastBeat;
    const dataStr = beats.map(b => '0x'+(b.data>>>0).toString(16).padStart(8,'0').toUpperCase()).join(',');
    const resp = b_resp ? b_resp[bi] : 0;
    out.push({
      start: ai, end: Math.max(bi, lastBeat),
      kind: 'axi-full-wr',
      text: `WR burst @0x${addr.toString(16).toUpperCase()} len=${len} [${dataStr}]` + (resp ? ` (resp=${resp})` : ''),
      color: DECODER_COLORS['axi-full-wr'],
    });
  }
  // READ bursts: AR addr/len, then collect rdata beats until RLAST.
  const arBeats = _handshakeBeats(ar_v, ar_r);
  const rBeats  = _handshakeBeats(r_v,  r_r);
  let rIdx = 0;
  for (let i=0; i<arBeats.length; i++) {
    const ai = arBeats[i];
    const len  = (ar_len ? ar_len[ai] : 0) + 1;
    const addr = ar_a[ai];
    const beats = [];
    let lastBeat = ai;
    while (beats.length < len && rIdx < rBeats.length) {
      const ri = rBeats[rIdx++];
      beats.push({i: ri, data: r_d[ri], resp: r_resp ? r_resp[ri] : 0});
      lastBeat = ri;
      if (r_last && r_last[ri]) break;
    }
    const dataStr = beats.map(b => '0x'+(b.data>>>0).toString(16).padStart(8,'0').toUpperCase()).join(',');
    out.push({
      start: ai, end: lastBeat,
      kind: 'axi-full-rd',
      text: `RD burst @0x${addr.toString(16).toUpperCase()} len=${len} → [${dataStr}]`,
      color: DECODER_COLORS['axi-full-rd'],
    });
  }
  return out.sort((a,b)=>a.start-b.start);
}

// ---------------------------------------------------------------------------
// AXI4-Stream — every TVALID&&TREADY is a beat, TLAST closes a frame.
// ---------------------------------------------------------------------------
function decodeAxiStream(laData, sigMap) {
  const G = (k) => _decoderProbe(laData, sigMap[k]);
  const v = G('tvalid'), r = G('tready'), d = G('tdata'), l = G('tlast');
  if (!v || !d) return [];

  const out = [];
  let frame = [];
  let frameStart = -1;
  for (let i=0; i<v.length; i++) {
    const tr = (r ? r[i] : 1);
    if (v[i] && tr) {
      if (frame.length === 0) frameStart = i;
      frame.push(d[i]);
      const isLast = l ? l[i] : false;
      if (isLast) {
        const dataStr = frame.slice(0,6).map(x => '0x'+(x>>>0).toString(16)).join(',')
                      + (frame.length > 6 ? `…(${frame.length} beats)` : '');
        out.push({
          start: frameStart, end: i,
          kind: 'axi-stream',
          text: `frame[${frame.length}] ${dataStr}`,
          color: DECODER_COLORS['axi-stream'],
        });
        frame = []; frameStart = -1;
      }
    }
  }
  if (frame.length) {
    const dataStr = frame.slice(0,6).map(x => '0x'+(x>>>0).toString(16)).join(',')
                  + (frame.length > 6 ? `…(${frame.length} beats, no TLAST)` : ' (no TLAST)');
    out.push({
      start: frameStart, end: v.length - 1,
      kind: 'axi-stream',
      text: `partial ${dataStr}`,
      color: DECODER_COLORS['axi-stream'],
    });
  }
  return out;
}

const DECODER_FUNCS = {
  'axi-lite':   decodeAxiLite,
  'axi-full':   decodeAxiFull,
  'axi-stream': decodeAxiStream,
};

// Re-run all configured decoders against the current state.laData.
// Stores the result on state.transactions, keyed by decoder name.
function runDecoders() {
  state.transactions = {};
  if (!state.laData || !state.decoders) return;
  for (const dec of state.decoders) {
    if (!dec.enabled && dec.enabled !== undefined) continue;
    const fn = DECODER_FUNCS[dec.type];
    if (!fn) continue;
    try {
      state.transactions[dec.name] = fn(state.laData, dec.signals || {});
    } catch (e) {
      console.warn('decoder', dec.name, 'failed', e);
      state.transactions[dec.name] = [];
    }
  }
}

// Name-pattern auto-detect: scan probe names against AXI / AXI-Stream
// conventions and return a list of suggested decoder configs.
function autoDetectDecoders(coreSignals) {
  // coreSignals: array of {name, width} from the LA probe list
  const names = coreSignals.map(s => s.name);
  const suggests = [];

  // Helper: case-insensitive find of name endings like "_awvalid"
  // grouped by common prefix.  E.g. probes "cpu_awvalid", "cpu_awready"
  // → prefix "cpu", AXI-Lite key set.
  const groupByPrefix = (suffixSet) => {
    const map = {};
    for (const n of names) {
      const m = n.toLowerCase().match(/^(.*?)([a-z_]+)$/);
      if (!m) continue;
      for (const suf of suffixSet) {
        if (n.toLowerCase().endsWith(suf)) {
          const prefix = n.slice(0, n.length - suf.length).replace(/_$/, '');
          map[prefix] = map[prefix] || {};
          map[prefix][suf] = n;
        }
      }
    }
    return map;
  };

  const AXIL_SUFS = ['awvalid','awready','awaddr','wvalid','wready','wdata','wstrb',
                     'bvalid','bready','bresp','arvalid','arready','araddr',
                     'rvalid','rready','rdata','rresp'];
  const AXI_SUFS  = [...AXIL_SUFS, 'awlen','awsize','awburst','wlast',
                     'arlen','arsize','arburst','rlast'];
  const AXIS_SUFS = ['tvalid','tready','tdata','tlast'];

  // AXI-Full: prefix matches >=5 AXI-only suffixes (awlen/awburst/...).
  const axiCands = groupByPrefix(AXI_SUFS);
  for (const [prefix, sigs] of Object.entries(axiCands)) {
    const fullKeys = ['awlen','awburst','arlen','arburst','wlast','rlast'];
    const fullMatches = fullKeys.filter(k => sigs[k]).length;
    if (fullMatches >= 3 && sigs.awvalid && sigs.wvalid && sigs.rvalid) {
      suggests.push({
        type: 'axi-full', name: prefix || 'axi', auto_detected: true,
        signals: Object.fromEntries(AXI_SUFS.filter(k => sigs[k]).map(k => [k, sigs[k]])),
      });
    }
  }
  // AXI-Lite: prefix matches handshake signals but NOT AXI-Full-only ones.
  for (const [prefix, sigs] of Object.entries(axiCands)) {
    if (suggests.some(s => s.name === (prefix || 'axi'))) continue;  // already AXI-Full
    const liteHit = AXIL_SUFS.filter(k => sigs[k]).length;
    if (liteHit >= 10 && sigs.awvalid && sigs.wvalid) {
      suggests.push({
        type: 'axi-lite', name: prefix || 'axil', auto_detected: true,
        signals: Object.fromEntries(AXIL_SUFS.filter(k => sigs[k]).map(k => [k, sigs[k]])),
      });
    }
  }
  // AXI-Stream
  const asCands = groupByPrefix(AXIS_SUFS);
  for (const [prefix, sigs] of Object.entries(asCands)) {
    if (sigs.tvalid && sigs.tdata) {
      suggests.push({
        type: 'axi-stream', name: prefix || 'axis', auto_detected: true,
        signals: Object.fromEntries(AXIS_SUFS.filter(k => sigs[k]).map(k => [k, sigs[k]])),
      });
    }
  }
  return suggests;
}

// ===========================================================================
// Waveform rendering
// ===========================================================================
const ROW_H = 22, RULER_H = 22, HEX_PAD = 4;
const DECODER_LANE_H = 18;   // height of one transaction lane

function drawWave() {
  const cv  = document.getElementById('wave-canvas');
  const ctx = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const rect = cv.parentElement.getBoundingClientRect();
  cv.width  = rect.width * dpr; cv.height = rect.height * dpr;
  cv.style.width = rect.width+'px'; cv.style.height = rect.height+'px';
  ctx.setTransform(dpr,0,0,dpr,0,0);
  ctx.clearRect(0,0,rect.width, rect.height);
  if (!state.laData) return;

  const w = rect.width, h = rect.height;
  const zoom = state.zoom;
  const x0 = -state.scrollX;
  const depth = state.laData.depth;

  const leftRoot = document.getElementById('signals');
  const firstLa  = leftRoot.querySelector('.signal-row[data-kind="la"]');
  // yOffset is screen-y of the first LA signal row in the LEFT panel,
  // measured from the top of `.signals`. The left panel now has a 22 px
  // ruler-spacer at the top, so this offset already accounts for the
  // canvas RULER_H — we no longer add RULER_H in the per-signal y below.
  // The canvas is in a separate flex column and does NOT scroll: when
  // the signals panel scrolls, firstLa moves visually relative to the
  // canvas viewport — so we use screen-y of firstLa relative to the
  // canvas top, not the signals' scrolled content y.  This keeps the
  // wave aligned to whichever row is on-screen.
  const canvasTop = cv.getBoundingClientRect().top;
  const yOffset = firstLa
    ? firstLa.getBoundingClientRect().top - canvasTop
    : 22;

  // Window-aware metadata: when the LA was run with num_window>1, the
  // buffer is num_window contiguous slices of window_depth samples,
  // each with its own trigger event at sample (i*window_depth + trig_pos).
  const winDepth = (state.laData && state.laData.window_depth) || depth;
  const numWin   = (state.laData && state.laData.num_window)   || 1;
  const trigPos  = (state.laData && Number.isInteger(state.laData.trig_pos))
                   ? state.laData.trig_pos : null;

  // Alternating background tint per window so multi-window captures
  // are obvious at a glance.  Skip for the trivial single-window case.
  if (numWin > 1) {
    for (let i=0; i<numWin; i++) {
      const xs = x0 + i*winDepth*zoom;
      const xe = xs + winDepth*zoom;
      if (xe < 0 || xs > w) continue;
      ctx.fillStyle = (i % 2 === 0) ? 'rgba(255,255,255,0.025)' : 'rgba(0,122,204,0.06)';
      ctx.fillRect(Math.max(0,xs), RULER_H, Math.min(w,xe)-Math.max(0,xs), h-RULER_H);
    }
  }

  // ruler
  ctx.fillStyle = '#252526'; ctx.fillRect(0, 0, w, RULER_H);
  ctx.strokeStyle = '#3c3c3c';
  ctx.beginPath(); ctx.moveTo(0, RULER_H-0.5); ctx.lineTo(w, RULER_H-0.5); ctx.stroke();
  ctx.fillStyle = '#858585'; ctx.font = '10px Consolas';
  const tickN = Math.max(1, Math.round(80/zoom));
  for (let i=0; i<=depth; i+=tickN) {
    const x = x0 + i*zoom;
    if (x < -20 || x > w+20) continue;
    ctx.fillRect(x, RULER_H-5, 1, 5);
    ctx.fillText(String(i), x+3, RULER_H-7);
  }
  // Window separators (drawn on the ruler) when there's more than one.
  if (numWin > 1) {
    ctx.strokeStyle = '#5a5a5a';
    ctx.fillStyle  = '#dcdcaa';
    ctx.font = 'bold 10px Consolas';
    for (let i=1; i<numWin; i++) {
      const x = x0 + i*winDepth*zoom;
      if (x < -20 || x > w+20) continue;
      ctx.beginPath(); ctx.setLineDash([2,2]);
      ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
      ctx.setLineDash([]);
    }
    // Window labels (W0 / W1 / …) at top of each slice.
    for (let i=0; i<numWin; i++) {
      const cx = x0 + i*winDepth*zoom + winDepth*zoom/2;
      if (cx < -40 || cx > w+40) continue;
      const lbl = `W${i}`;
      const tw = ctx.measureText(lbl).width;
      ctx.fillStyle = '#dcdcaa';
      ctx.fillText(lbl, cx - tw/2, 11);
    }
  }

  // Draw each visible LA row's signal at its actual on-screen y (taken
  // from the corresponding .signal-row in the left panel).  Hidden
  // signals don't have a DOM row and therefore don't draw.
  const sigRows = leftRoot.querySelectorAll('.signal-row[data-kind="la"]');
  sigRows.forEach(row => {
    const name = row.dataset.name;
    if (!name) return;
    const sig = state.laData.signals.find(s => s.name === name);
    if (!sig) return;
    const y = row.getBoundingClientRect().top - canvasTop + 2;
    if (y + ROW_H < 0 || y > h) return;
    drawSignal(ctx, sig, x0, y, ROW_H-4, zoom);
  });

  // User-divider continuation line: 1px horizontal line across the
  // wave panel at the vertical centre of each .signal-divider.user, so
  // the visual cue from the signal-name panel extends into the wave
  // view too.
  const userDivs = leftRoot.querySelectorAll('.signal-divider.user');
  if (userDivs.length) {
    ctx.save();
    ctx.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#1f8fff';
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    userDivs.forEach(div => {
      const r = div.getBoundingClientRect();
      const y = Math.round(r.top + r.height/2 - canvasTop) + 0.5;  // crisp 1px
      if (y < 0 || y > h) return;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    });
    ctx.restore();
  }

  // Decoder transaction lanes — anchored to per-row .signal-row
  // elements with data-kind="decoder" inserted by renderSignals().
  // Drawn ABOVE the raw signal rows so users see decoded transactions
  // without scrolling past dozens of bus probes.
  if (state.transactions && state.decoders && state.decoders.length) {
    ctx.font = '10px Consolas';
    for (const dec of state.decoders) {
      const txs = state.transactions[dec.name];
      if (!txs || !txs.length) continue;
      const rowEl = leftRoot.querySelector(`.signal-row[data-kind="decoder"][data-name="${dec.name}"]`);
      if (!rowEl) continue;
      const laneY = rowEl.getBoundingClientRect().top - canvasTop + 2;
      for (const t of txs) {
        const xs = x0 + t.start * zoom;
        const xe = x0 + (t.end + 1) * zoom;
        if (xe < 0 || xs > w) continue;
        const cw = Math.max(4, xe - xs);
        // Capsule
        ctx.fillStyle = t.color;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        const r = Math.min(6, DECODER_LANE_H/2);
        const cx0 = Math.max(0, xs);
        const cx1 = Math.min(w, xs + cw);
        ctx.moveTo(cx0 + r, laneY);
        ctx.lineTo(cx1 - r, laneY);
        ctx.quadraticCurveTo(cx1, laneY, cx1, laneY + r);
        ctx.lineTo(cx1, laneY + DECODER_LANE_H - r);
        ctx.quadraticCurveTo(cx1, laneY + DECODER_LANE_H, cx1 - r, laneY + DECODER_LANE_H);
        ctx.lineTo(cx0 + r, laneY + DECODER_LANE_H);
        ctx.quadraticCurveTo(cx0, laneY + DECODER_LANE_H, cx0, laneY + DECODER_LANE_H - r);
        ctx.lineTo(cx0, laneY + r);
        ctx.quadraticCurveTo(cx0, laneY, cx0 + r, laneY);
        ctx.closePath();
        ctx.fill();
        ctx.globalAlpha = 1.0;
        // Text — clip to capsule width
        const text = t.text;
        const usableW = cx1 - cx0 - 2*r;
        if (usableW > 30) {
          ctx.fillStyle = '#0d1117';
          ctx.save();
          ctx.beginPath(); ctx.rect(cx0 + r, laneY, usableW, DECODER_LANE_H); ctx.clip();
          ctx.fillText(text, cx0 + r + 2, laneY + 13);
          ctx.restore();
        }
      }
    }
  }

  // Trigger marker(s) — one per window, anchored at
  // (window_index*window_depth + trig_pos).  In the single-window case
  // this collapses to a single marker at trig_pos as before.
  if (trigPos !== null && trigPos >= 0 && trigPos < winDepth) {
    ctx.save();
    for (let i=0; i<numWin; i++) {
      const sample = i*winDepth + trigPos;
      const tx = x0 + sample*zoom + zoom/2;
      if (tx < -40 || tx > w+40) continue;
      ctx.strokeStyle = '#6bd86b';
      ctx.setLineDash([4, 3]);
      ctx.beginPath(); ctx.moveTo(tx, RULER_H); ctx.lineTo(tx, h); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#6bd86b';
      ctx.fillRect(tx-1, 0, 2, RULER_H);
      const lbl = numWin > 1 ? `T${i}@${sample}` : `T@${sample}`;
      ctx.font = 'bold 10px Consolas';
      const lblW = ctx.measureText(lbl).width + 4;
      ctx.fillRect(tx - lblW/2, 2, lblW, 14);
      ctx.fillStyle = '#0a280a';
      ctx.fillText(lbl, tx - lblW/2 + 2, 12);
      ctx.fillStyle = '#6bd86b';
    }
    ctx.restore();
  }

  if (state.cursorIdx !== null) {
    const x = x0 + state.cursorIdx*zoom + zoom/2;
    ctx.strokeStyle = '#ffcc66';
    ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, rect.height); ctx.stroke();
    ctx.fillStyle = '#ffcc66'; ctx.fillRect(x-1, 0, 2, RULER_H);
    ctx.fillStyle = '#1e1e1e'; ctx.fillText('@'+state.cursorIdx, x+4, 12);
  }
  if (state.altCursorIdx !== null) {
    const x = x0 + state.altCursorIdx*zoom + zoom/2;
    ctx.strokeStyle = '#ff66ff';
    ctx.setLineDash([4,4]);
    ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x, rect.height); ctx.stroke();
    ctx.setLineDash([]);
  }
  // Rubber-band overlay (active while right-button is held).
  const rb = document.getElementById('wave-canvas')._rb;
  if (rb) {
    const x = Math.min(rb.x0, rb.x1), bw = Math.abs(rb.x1 - rb.x0);
    ctx.save();
    const dir = (rb.x1 - rb.x0) < 0 ? 'left' : (rb.x1 - rb.x0) > 0 ? 'right' : 'none';
    ctx.fillStyle  = dir === 'left'  ? 'rgba(0, 200, 80, 0.15)'
                  : dir === 'right' ? 'rgba(0, 122, 204, 0.15)'
                                    : 'rgba(255,255,255,0.05)';
    ctx.strokeStyle = dir === 'left'  ? '#00c850'
                   : dir === 'right' ? '#1f8fff'
                                    : '#888';
    ctx.lineWidth = 1; ctx.setLineDash([4,3]);
    ctx.fillRect(x, 0, bw, h);
    ctx.strokeRect(x+0.5, 0.5, bw, h-1);
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff'; ctx.font = 'bold 11px Consolas';
    const lbl = dir === 'left' ? '← zoom in' : dir === 'right' ? 'zoom-to-fit →' : '';
    if (lbl) ctx.fillText(lbl, x + bw/2 - ctx.measureText(lbl).width/2, h - 8);
    ctx.restore();
  }

  document.getElementById('stCursor').textContent =
    state.cursorIdx===null ? '—' : '@'+state.cursorIdx;
  document.getElementById('stZoom').textContent =
    (Math.round(zoom*100)/100) + 'px/sample';
}

function drawSignal(ctx, sig, x0, y, h, zoom) {
  const depth = sig.values.length;
  const isBus = sig.width > 1;
  const color = SIGNAL_PALETTE[hashName(sig.name) % SIGNAL_PALETTE.length];
  ctx.lineWidth = 1; ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.font = '10px Consolas';
  if (!isBus) {
    // 1-bit signal — convention: sample i occupies x ∈ [i*zoom, (i+1)*zoom).
    // A transition between sample i-1 and i is drawn at x = i*zoom (the
    // *start* of sample i), not i*zoom+zoom — that earlier off-by-one
    // shifted single-cycle pulses one sample to the right.
    ctx.beginPath();
    // Pixel-y for HIGH = top of row, LOW = bottom (more conventional).
    const yLow  = y + h;
    const yHigh = y;
    let py = sig.values[0] ? yHigh : yLow;
    let prev = sig.values[0];
    ctx.moveTo(x0, py);
    for (let i=1; i<depth; i++) {
      const cur = sig.values[i];
      if (cur !== prev) {
        const cy = cur ? yHigh : yLow;
        const tx = x0 + i*zoom;
        ctx.lineTo(tx, py);
        ctx.lineTo(tx, cy);
        py = cy; prev = cur;
      }
    }
    ctx.lineTo(x0 + depth*zoom, py);
    ctx.stroke();
    // Always draw a translucent fill across runs of HIGH samples — this
    // is the dominant visual cue.  A 1px stroke at the top of the row
    // alone is too thin to read at typical zoom: the user perceives
    // "toggling" because antialiasing of the thin line fluctuates with
    // pan/zoom.  Alpha is scaled with zoom so the fill is bold at
    // zoomed-out levels and gentle at zoomed-in levels (where the line
    // already does most of the work).  Runs are merged so adjacent HIGH
    // samples never leave sub-pixel gaps.
    {
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = zoom < 6 ? 0.55 : zoom < 16 ? 0.35 : 0.20;
      let runStart = -1;
      for (let i=0; i<=depth; i++) {
        const hi = (i < depth) && !!sig.values[i];
        if (hi && runStart < 0) runStart = i;
        if (!hi && runStart >= 0) {
          const xs = x0 + runStart*zoom;
          const xe = x0 + i*zoom;
          ctx.fillRect(xs, y, Math.max(1, xe-xs), h);
          runStart = -1;
        }
      }
      ctx.restore();
    }
  } else {
    let runStart = 0;
    for (let i=1; i<=depth; i++) {
      if (i===depth || sig.values[i] !== sig.values[runStart]) {
        const xs = x0 + runStart*zoom; const xe = x0 + i*zoom;
        const mid = y + h/2;
        const slope = Math.min(zoom*0.4, 4);
        ctx.beginPath();
        ctx.moveTo(xs+slope, y); ctx.lineTo(xe-slope, y);
        ctx.lineTo(xe, mid);
        ctx.lineTo(xe-slope, y+h); ctx.lineTo(xs+slope, y+h);
        ctx.lineTo(xs, mid); ctx.closePath(); ctx.stroke();
        const hex = '0x'+sig.values[runStart].toString(16).padStart((sig.width+3)>>2, '0');
        const tw = ctx.measureText(hex).width;
        if (xe-xs > tw + HEX_PAD*2) {
          ctx.fillStyle = color;
          ctx.fillText(hex, xs + (xe-xs - tw)/2, mid+3);
        }
        runStart = i;
      }
    }
  }
}
function hashName(s){ let h=0; for(const c of s) h=((h<<5)-h+c.charCodeAt(0))|0; return Math.abs(h); }

// Mouse interaction
function setupCanvas() {
  const cv = document.getElementById('wave-canvas');
  const tip = document.getElementById('tooltip');
  // Left-drag rubber band: drag-left -> zoom into selection,
  // drag-right -> reset to full view (zoom-to-fit).  A click without
  // movement still places the cursor (kept on click handler below).
  let rb = null;        // {x0,y0,x1,y1} in canvas-px while dragging
  let dragMoved = false;
  const DRAG_TOL = 5;   // pixels before we treat as a drag
  // Right-drag pan state: holds the start position + initial scroll so
  // we can compute deltas without accumulating float error.
  let pan = null;       // {sx, sy, scrollX0, sigScrollTop0, moved}
  cv.addEventListener('mousedown', e => {
    if (e.button === 2) {
      // Right-button: start a potential pan.  Suppress the upcoming
      // contextmenu only if the user actually drags (pan.moved goes
      // true once movement crosses DRAG_TOL).
      const sigs = document.getElementById('signals');
      pan = {
        sx: e.clientX, sy: e.clientY,
        scrollX0: state.scrollX,
        sigScrollTop0: sigs ? sigs.scrollTop : 0,
        moved: false,
      };
      return;
    }
    if (e.button !== 0) return;
    const r = cv.getBoundingClientRect();
    rb = {x0: e.clientX - r.left, y0: e.clientY - r.top,
          x1: e.clientX - r.left, y1: e.clientY - r.top};
    dragMoved = false;
    cv._rb = null;        // hidden until movement crosses DRAG_TOL
  });
  // While right-dragging, pan: horizontal motion shifts state.scrollX,
  // vertical motion scrolls the signals panel (which drawWave is
  // already wired to follow).
  window.addEventListener('mousemove', e => {
    if (!pan) return;
    const dx = e.clientX - pan.sx;
    const dy = e.clientY - pan.sy;
    if (!pan.moved && (Math.abs(dx) > DRAG_TOL || Math.abs(dy) > DRAG_TOL)) {
      pan.moved = true;
      cv.style.cursor = 'grabbing';
    }
    if (!pan.moved) return;
    if (state.laData) {
      const r = cv.getBoundingClientRect();
      const maxScrollX = Math.max(0, state.laData.depth * state.zoom - r.width);
      state.scrollX = Math.max(0, Math.min(maxScrollX, pan.scrollX0 - dx));
    }
    const sigs = document.getElementById('signals');
    if (sigs) sigs.scrollTop = Math.max(0, pan.sigScrollTop0 - dy);
    drawWave();
  });
  window.addEventListener('mouseup', e => {
    if (e.button === 2 && pan) {
      const moved = pan.moved;
      pan = null;
      cv.style.cursor = '';
      // Swallow the contextmenu event that follows a pan-drag.
      if (moved) cv._suppressNextContextMenu = true;
    }
  });
  // Suppress the browser's default context menu in two cases:
  // 1) we just panned (mouseup set the flag), or
  // 2) the user right-clicked while a wave area transaction-capsule
  //    menu wants to take over (handled elsewhere).
  cv.addEventListener('contextmenu', (e) => {
    if (cv._suppressNextContextMenu) {
      cv._suppressNextContextMenu = false;
      e.preventDefault();
    }
  });
  window.addEventListener('mousemove', e => {
    if (!rb) return;
    const r = cv.getBoundingClientRect();
    rb.x1 = Math.max(0, Math.min(r.width,  e.clientX - r.left));
    rb.y1 = Math.max(0, Math.min(r.height, e.clientY - r.top));
    if (!dragMoved && Math.abs(rb.x1 - rb.x0) > DRAG_TOL) {
      dragMoved = true; cv._rb = rb;
    }
    if (dragMoved) drawWave();
  });
  window.addEventListener('mouseup', e => {
    if (!rb || e.button !== 0) return;
    const dx = rb.x1 - rb.x0;
    if (dragMoved && state.laData) {
      const r = cv.getBoundingClientRect();
      if (dx < -DRAG_TOL) {
        // Drag went LEFT → zoom into the selected sample range.
        const xMin = Math.min(rb.x0, rb.x1), xMax = Math.max(rb.x0, rb.x1);
        const sMin = Math.max(0, (xMin + state.scrollX) / state.zoom);
        const sMax = Math.min(state.laData.depth, (xMax + state.scrollX) / state.zoom);
        const span = Math.max(1, sMax - sMin);
        state.zoom = Math.max(0.25, Math.min(64, r.width / span));
        state.scrollX = sMin * state.zoom;
      } else if (dx > DRAG_TOL) {
        // Drag went RIGHT → fit whole capture into the panel.
        const w = r.width;
        state.zoom = Math.max(0.25, Math.min(64, w / state.laData.depth));
        state.scrollX = 0;
      }
    }
    if (!dragMoved && state.laData) {
      // Pure click → cursor placement (Alt = secondary).
      const r = cv.getBoundingClientRect();
      const x = e.clientX - r.left;
      const idx = Math.max(0, Math.min(state.laData.depth-1,
                  Math.floor((x + state.scrollX) / state.zoom)));
      if (e.altKey) state.altCursorIdx = idx;
      else state.cursorIdx = idx;
      renderSignals();
    }
    rb = null; cv._rb = null; dragMoved = false;
    drawWave();
  });
  cv.addEventListener('mousemove', e => {
    if (!state.laData) { tip.style.display='none'; return; }
    const r = cv.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const idx = Math.floor((x + state.scrollX) / state.zoom);
    if (idx<0 || idx>=state.laData.depth) { tip.style.display='none'; return; }
    const sigI = Math.floor((y - RULER_H - getYOffset()) / ROW_H);
    if (sigI < 0 || sigI >= state.laData.signals.length) { tip.style.display='none'; return; }
    const sig = state.laData.signals[sigI];
    const v = sig.values[idx]; const w = sig.width;
    const lines = [
      `<b>${sig.name}</b>[${w-1}:0]  @${idx}`,
      `hex: 0x${v.toString(16).padStart((w+3)>>2,'0')}`,
      `dec: ${v}`,
    ];
    if (w<=32) lines.push(`bin: ${v.toString(2).padStart(w,'0')}`);
    tip.innerHTML = lines.join('<br>');
    tip.style.left = (e.pageX + 14) + 'px'; tip.style.top  = (e.pageY + 14) + 'px';
    tip.style.display = '';
  });
  cv.addEventListener('mouseleave', () => { tip.style.display='none'; });
  cv.addEventListener('wheel', e => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const r = cv.getBoundingClientRect();
      const mouseX = e.clientX - r.left;
      const idxAtMouse = (mouseX + state.scrollX) / state.zoom;
      const z = state.zoom * (e.deltaY < 0 ? 1.25 : 0.8);
      state.zoom = Math.max(0.25, Math.min(64, z));
      state.scrollX = idxAtMouse * state.zoom - mouseX;
    } else state.scrollX += e.deltaY;
    state.scrollX = Math.max(0, state.scrollX);
    drawWave();
  }, {passive:false});
}
function getYOffset() {
  const leftRoot = document.getElementById('signals');
  const firstLa  = leftRoot.querySelector('.signal-row[data-kind="la"]');
  return firstLa
    ? firstLa.getBoundingClientRect().top - leftRoot.getBoundingClientRect().top + leftRoot.scrollTop
    : 0;
}

// ===========================================================================
// VCD drag-and-drop (offline mode)
// ===========================================================================
function setupVcdDrop() {
  const wave = document.getElementById('waves');
  const overlay = document.getElementById('dropOverlay');
  ['dragenter','dragover'].forEach(ev =>
    wave.addEventListener(ev, e => { e.preventDefault(); overlay.classList.add('show'); }));
  ['dragleave','drop'].forEach(ev =>
    wave.addEventListener(ev, e => { e.preventDefault(); overlay.classList.remove('show'); }));
  wave.addEventListener('drop', async e => {
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) return;
    const f = files[0];
    if (!/\.vcd$/i.test(f.name)) { alert('expected a .vcd file'); return; }
    try {
      const txt = await f.text();
      const data = parseVCD(txt);
      enterOffline(data, f.name);
    } catch(err) { alert('VCD parse failed: '+err.message); }
  });
}
function enterOffline(data, name) {
  state.laData = data; state.offline = true;
  state.cursorIdx = state.altCursorIdx = null;
  setSrcBadge('offline');
  document.getElementById('profilePath').textContent = '(offline) ' + name;
  document.getElementById('waveEmpty').style.display = data.depth ? 'none' : '';
  document.getElementById('stSamples').textContent = data.depth;
  document.getElementById('stLa').textContent = 'la: offline VCD';
  renderSignals(); drawWave();
}
function exitOffline() {
  state.offline = false; state.laData = null;
  setSrcBadge('live');
  document.getElementById('waveEmpty').style.display = '';
  renderSignals(); drawWave();
  loadProfileList();
}

/**
 * Minimal VCD parser sufficient for la_export_vcd output.
 * Supports: $timescale, $scope, $var wire <w> <id> <name>, $upscope, $enddefinitions,
 * #<t>, b<bits> <id>, <bit><id>, $dumpon/$dumpoff/$end (ignored as separators).
 * Returns { depth, signals: [{name,width,values:[]}] } densified to one value per timestamp.
 */
function parseVCD(text) {
  const tokens = text.split(/\s+/);
  let i = 0;
  const vars = {};       // id_char -> {name, width, idx}
  const order = [];      // declaration order
  // -- header --
  while (i < tokens.length) {
    const t = tokens[i++];
    if (!t) continue;
    if (t === '$enddefinitions') {
      while (i<tokens.length && tokens[i++] !== '$end') {}
      break;
    } else if (t === '$var') {
      // $var wire <width> <id> <name> [bus_range] $end
      // type, width, id, name...
      const _type  = tokens[i++];
      const width  = parseInt(tokens[i++]);
      const id     = tokens[i++];
      // name may include trailing tokens until $end
      const parts = [];
      while (i<tokens.length && tokens[i] !== '$end') parts.push(tokens[i++]);
      i++; // consume $end
      const fullName = parts.join(' ');
      const v = { name: fullName, width, idx: order.length, current: 0 };
      vars[id] = v; order.push(v);
    } else if (t.startsWith('$') ) {
      // skip until $end if a directive starts here
      while (i<tokens.length && tokens[i++] !== '$end') {}
    }
  }
  // -- value-change section --
  // Build per-signal value list at each timestamp we see, plus a final pad.
  const values = order.map(_ => []);
  const stamps = [];
  let curT = null, curVals = order.map(v => 0);
  function flush() {
    if (curT === null) return;
    stamps.push(curT);
    for (let k=0; k<order.length; k++) values[k].push(order[k].current);
  }
  while (i < tokens.length) {
    const t = tokens[i++]; if (!t) continue;
    if (t.startsWith('#')) {
      flush();
      curT = parseInt(t.slice(1));
    } else if (t === '$dumpon' || t === '$dumpoff' || t === '$dumpvars' || t === '$end' || t === '$comment') {
      // ignore — treat values inside as same-timestamp updates
      continue;
    } else if (t[0] === 'b' || t[0] === 'B') {
      // bN id
      const bits = t.slice(1);
      const id = tokens[i++];
      if (vars[id]) {
        let n = 0;
        for (let k=0;k<bits.length;k++){
          const ch = bits[k];
          n = n*2 + (ch==='1' ? 1 : 0);  // x/z treated as 0
        }
        vars[id].current = n;
      }
    } else if (t.length >= 2 && (t[0] === '0' || t[0] === '1' || t[0] === 'x' || t[0] === 'z')) {
      // 1-bit: <bit><id> with no space
      const bit = t[0]; const id = t.slice(1);
      if (vars[id]) vars[id].current = (bit==='1') ? 1 : 0;
    }
  }
  flush();
  if (stamps.length === 0) return { depth: 0, signals: order.map(v => ({name:v.name, width:v.width, values:[]})) };
  // Densify: produce one value per integer timestamp from 0..max.
  const maxT = stamps[stamps.length-1];
  const dense = order.map(_ => new Array(maxT+1).fill(0));
  let cur = order.map(_ => 0);
  let p = 0;
  for (let t=0; t<=maxT; t++) {
    while (p<stamps.length && stamps[p] === t) {
      for (let k=0;k<order.length;k++) cur[k] = values[k][p];
      p++;
    }
    for (let k=0;k<order.length;k++) dense[k][t] = cur[k];
  }
  return {
    depth: maxT+1,
    signals: order.map((v, k) => ({ name: v.name, width: v.width, values: dense[k] })),
  };
}

// ===========================================================================
// Bottom panel: AXI / I2C-APB R/W
// ===========================================================================
function renderBottomPanel() {
  const root = document.getElementById('bottomPanel'); root.innerHTML = '';
  const axi = state.cores.filter(c=>c.type==='axi');
  const i2c = state.cores.filter(c=>c.type==='i2c_apb');
  if (!axi.length && !i2c.length) { root.classList.add('hidden'); return; }
  root.classList.remove('hidden');

  axi.forEach(core => {
    const sec = document.createElement('div'); sec.className='bp-section';
    sec.innerHTML = `<h3>AXI · ${core.name}</h3>
      <div class="bp-row">
        <label>addr</label><input type="text" id="axi_${core.name}_addr" value="0x00000000">
        <label>word_width</label><input type="number" id="axi_${core.name}_ww" value="4" min="1" max="8">
        <label>count</label><input type="number" id="axi_${core.name}_n" value="1" min="1">
        <button onclick="axiRead('${core.name}')">Read</button>
        <span class="bp-result" id="axi_${core.name}_out">—</span>
      </div>
      <div class="bp-row">
        <label>data (hex CSV)</label><input type="text" id="axi_${core.name}_data" value="0xdeadbeef" style="width:18em">
        <button onclick="axiWrite('${core.name}')">Write</button>
      </div>`;
    root.appendChild(sec);
  });

  i2c.forEach(core => {
    const sec = document.createElement('div'); sec.className='bp-section';
    sec.innerHTML = `<h3>I2C-APB · ${core.name}</h3>
      <div class="bp-row">
        <label>slave</label><input type="text" id="i2c_${core.name}_sl" value="0x42">
        <label>addr</label><input type="text" id="i2c_${core.name}_addr" value="0x0000">
        <button onclick="i2cRead('${core.name}')">Read32</button>
        <span class="bp-result" id="i2c_${core.name}_out">—</span>
      </div>
      <div class="bp-row">
        <label>data</label><input type="text" id="i2c_${core.name}_data" value="0x00000000">
        <button onclick="i2cWrite('${core.name}')">Write32</button>
        <button onclick="i2cInfo('${core.name}')">Info</button>
      </div>`;
    root.appendChild(sec);
  });
}
async function axiRead(core) {
  const addr = document.getElementById(`axi_${core}_addr`).value;
  const ww   = document.getElementById(`axi_${core}_ww`).value;
  const n    = document.getElementById(`axi_${core}_n`).value;
  try {
    const r = await api(`/api/axi/${core}/read?addr=${encodeURIComponent(addr)}&word_width=${ww}&count=${n}`);
    document.getElementById(`axi_${core}_out`).textContent = r.data.join(' ');
  } catch(e){ document.getElementById(`axi_${core}_out`).textContent = 'ERR: '+e.message; }
}
async function axiWrite(core) {
  const addr = document.getElementById(`axi_${core}_addr`).value;
  const ww   = parseInt(document.getElementById(`axi_${core}_ww`).value);
  const data = document.getElementById(`axi_${core}_data`).value
                 .split(/[, ]+/).filter(Boolean).map(s => parseInt(s, 16));
  try {
    const r = await api(`/api/axi/${core}/write`, {method:'POST',
      headers:{'content-type':'application/json'},
      body: JSON.stringify({addr: parseInt(addr,16), word_width: ww, data})});
    document.getElementById(`axi_${core}_out`).textContent = `wrote ${r.wrote} word(s)`;
  } catch(e){ document.getElementById(`axi_${core}_out`).textContent = 'ERR: '+e.message; }
}
async function i2cRead(core) {
  const sl = document.getElementById(`i2c_${core}_sl`).value;
  const addr = document.getElementById(`i2c_${core}_addr`).value;
  try {
    const r = await api(`/api/i2c_apb/${core}/read32?slave=${encodeURIComponent(sl)}&addr=${encodeURIComponent(addr)}`);
    document.getElementById(`i2c_${core}_out`).textContent = r.data;
  } catch(e){ document.getElementById(`i2c_${core}_out`).textContent = 'ERR: '+e.message; }
}
async function i2cWrite(core) {
  const sl = document.getElementById(`i2c_${core}_sl`).value;
  const addr = document.getElementById(`i2c_${core}_addr`).value;
  const data = document.getElementById(`i2c_${core}_data`).value;
  try {
    const r = await api(`/api/i2c_apb/${core}/write32`, {method:'POST',
      headers:{'content-type':'application/json'},
      body: JSON.stringify({slave_addr: parseInt(sl,16), addr: parseInt(addr,16), data: parseInt(data,16)})});
    document.getElementById(`i2c_${core}_out`).textContent = 'wrote';
  } catch(e){ document.getElementById(`i2c_${core}_out`).textContent = 'ERR: '+e.message; }
}
async function i2cInfo(core) {
  try {
    const r = await api(`/api/i2c_apb/${core}/info`);
    document.getElementById(`i2c_${core}_out`).textContent = `id=${r.fpga_id} ver=${r.fpga_version}`;
  } catch(e){ document.getElementById(`i2c_${core}_out`).textContent = 'ERR: '+e.message; }
}

// ===========================================================================
// VIO auto-poll
// ===========================================================================
function setupPolling() {
  const cb = document.getElementById('autoPoll');
  cb.addEventListener('change', () => {
    if (cb.checked) state.pollTimer = setInterval(vioRead, 500);
    else { clearInterval(state.pollTimer); state.pollTimer=null; }
  });
}

// ===========================================================================
// Init
// ===========================================================================
async function init() {
  setupCanvas(); setupPolling(); setupContinuous(); setupVcdDrop();
  window.addEventListener('resize', drawWave);
  document.getElementById('signals').addEventListener('scroll', drawWave);
  // Right-click anywhere in the signals panel: open a context menu
  // appropriate to whatever the cursor is over.  Targets handled:
  //   - LA signal row  → hide / copy / insert divider / etc.
  //   - bus row        → collapse / disable / remove decoder
  //   - user divider   → remove divider
  //   - empty area     → show-all / collapse-all / expand-all
  document.getElementById('signals').addEventListener('contextmenu', (e) => {
    const busRow = e.target.closest('.signal-row.bus-row');
    const sigRow = !busRow && e.target.closest('.signal-row.la-row');
    const divRow = !busRow && !sigRow && e.target.closest('.signal-divider.user');
    e.preventDefault();
    if (busRow) {
      const name = busRow.dataset.name;
      const idx  = state.decoders.findIndex(d => d.name === name);
      const dec  = state.decoders[idx];
      const collapsed = state.decoderCollapsed.has(name);
      showContextMenu(e, [
        {label: 'Bus: ' + name + (dec ? ' ('+dec.type+')' : '')},
        '-',
        {label: collapsed ? 'Expand members' : 'Collapse members',
         action: () => toggleDecoderCollapsed(name)},
        {label: (dec && dec.enabled !== false) ? 'Disable decoder' : 'Enable decoder',
         action: () => idx >= 0 && toggleDecoder(idx, dec && dec.enabled === false)},
        {label: 'Remove decoder', action: () => idx >= 0 && removeDecoder(idx)},
      ]);
      return;
    }
    if (sigRow) {
      const name = sigRow.dataset.name;
      const probe = state.cores.flatMap(c => c.probes || []).find(p => p.name === name);
      if (!probe) return;
      showContextMenu(e, _signalRowMenuItems(probe, sigRow.dataset.group));
      return;
    }
    if (divRow) {
      // user-divider — find the row that comes after it and remove the
      // matching state.userDividers entry.
      const next = divRow.nextElementSibling;
      const beforeName = next && next.dataset ? next.dataset.name : null;
      showContextMenu(e, [
        {label: 'Divider'}, '-',
        {label: 'Remove this divider', action: () => beforeName && _removeNearestUserDivider(beforeName)},
      ]);
      return;
    }
    // Empty area
    showContextMenu(e, [
      {label: 'Panel actions'}, '-',
      {label: 'Show all hidden signals', action: showAllSignals},
      {label: 'Collapse all decoders',   action: () => {
        for (const d of state.decoders) state.decoderCollapsed.add(d.name);
        renderSignals(); drawWave();
      }},
      {label: 'Expand all decoders',   action: () => {
        state.decoderCollapsed.clear();
        renderSignals(); drawWave();
      }},
      {label: 'Clear user dividers', action: () => {
        state.userDividers.length = 0; renderSignals(); drawWave();
      }},
    ]);
  });
  // Drag-and-drop reorder (un-grouped signals only).
  _dragInit();

  try {
    state.cores = await api('/api/cores');
    document.getElementById('stCores').textContent =
      'cores: ' + state.cores.map(c=>c.name+'('+c.type+')').join(', ');
    gateViewByCores();
    await loadDecoders();
  } catch(e) { document.getElementById('stCores').textContent = 'cores: error'; }
  try {
    const s = await api('/api/status');
    if (s.connected) uiSetConnected(); else uiSetDisconnected();
    if (s.profile) document.getElementById('stProfile').textContent = 'profile: ' + s.profile.split(/[\\/]/).slice(-1)[0];
    if (s.connected) { vioRead(); laStateRefresh(); }
  } catch {}

  await loadProfileList();
  await api_listDevices();
  setSrcBadge('live');
  renderSignals(); renderBottomPanel(); drawWave();
  renderLaSetup();
  startHeartbeat();
  // Self-test hook: `#self-test` runs an automated zoom-sweep against
  // live hardware and dumps results (JSON + PNG of the wave canvas at
  // each zoom level) under <profile-dir>/_pw/ via /api/_dump.
  if (location.hash === '#self-test') {
    try { await runSelfTest(); } catch(e) { console.warn('self-test failed', e); }
  }
}

async function runSelfTest() {
  if (!state.connected) await api_connectAuto();
  const la = state.cores.find(c=>c.type==='la');
  if (!la) throw new Error('no LA core');

  const results = [];
  for (const depth of [32, 256, 1024]) {
    await api('/api/la/'+la.name+'/window', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({trig_pos:1, window_depth:depth, num_window:1, skip_count:1})});
    await api('/api/la/'+la.name+'/capture', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({mode:'BASIC', global_op:'AND', probes:[{name:'tick', op:'one'}]})});
    await api('/api/la/'+la.name+'/trigger', {method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({global_op:'AND', probes:[]})});
    const r = await api('/api/la/'+la.name+'/run_and_read?immediate=1&timeout=8', {method:'POST'});
    state.laData = r; state.offline = false; setSrcBadge('live');
    document.getElementById('waveEmpty').style.display = r.depth ? 'none' : '';
    document.getElementById('stSamples').textContent = r.depth;
    renderSignals();

    // Sample tick data integrity first
    const tickArr = (r.signals||[]).find(s=>s.name==='tick')?.values || [];
    const dataAllOne = tickArr.length > 0 && tickArr.every(v=>v===1);

    // Walk zoom levels — span the user's range from very zoomed-out
    // (fit) up through zoom-in (1, 2, 3, 4, 5, 8, 16, 32 px/sample).
    const cv = document.getElementById('wave-canvas');
    const cw = cv.parentElement.getBoundingClientRect().width;
    const fitZoom = Math.max(0.25, cw / r.depth);
    const zooms = [...new Set([+fitZoom.toFixed(2), 1, 2, 3, 4, 5, 6, 8, 16, 32])].sort((a,b)=>a-b);

    for (const z of zooms) {
      state.zoom = z; state.scrollX = 0;
      drawWave();
      await new Promise(rq=>requestAnimationFrame(rq));
      const inspect = inspectTickRow();
      const tag = `d${depth}_z${String(z).replace('.','p')}`;
      // Save PNG of the wave canvas portion at the tick row
      const png = await captureWaveCanvas();
      await api('/api/_dump', {method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({name: tag, png_b64: png})});
      results.push({depth, zoom: z, fitZoom: +fitZoom.toFixed(2),
                    dataAllOne, ...inspect});
    }
  }
  await api('/api/_dump', {method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({name: 'results', results: results})});
  // Render summary so the headless screenshot can capture it visually too.
  const div = document.createElement('div');
  div.id='selfTestSummary';
  div.style='position:fixed;top:0;left:0;right:0;background:#0d1117;color:#7ee787;padding:8px;font:11px monospace;z-index:9999;white-space:pre;overflow:auto;max-height:200px';
  const bad = results.filter(r => r.transitions > 4);
  div.textContent = `self-test done: ${results.length} runs, ${bad.length} bad (transitions>4)\n`
                  + (bad.length ? bad.map(r=>JSON.stringify(r)).join('\n')
                                : 'ALL CLEAN ✓');
  document.body.appendChild(div);
}

function inspectTickRow() {
  const cv = document.getElementById('wave-canvas');
  const ctx = cv.getContext('2d');
  const sigRoot = document.getElementById('signals');
  const rows = [...sigRoot.querySelectorAll('.signal-row[data-kind="la"]')];
  const tickIdx = rows.findIndex(r => r.textContent.trim().startsWith('tick'));
  if (tickIdx < 0) return {err:'no tick row'};
  const firstLa = rows[0];
  const yOffset = firstLa.getBoundingClientRect().top - sigRoot.getBoundingClientRect().top + sigRoot.scrollTop;
  const yMid = yOffset + tickIdx * ROW_H + (ROW_H/2);
  const dpr = window.devicePixelRatio || 1;
  const wavePanel = document.getElementById('wave');
  const wb = wavePanel.getBoundingClientRect();
  // Sample the visible portion of the tick row
  const sx = 0, ex = Math.floor(wb.width);
  const data = ctx.getImageData(sx*dpr, yMid*dpr, (ex-sx)*dpr, 1).data;
  const samples = [];
  for (let p=0; p<data.length; p+=4) {
    const r=data[p], g=data[p+1], b=data[p+2];
    samples.push((r+g+b) > 90 ? 1 : 0);
  }
  let trans = 0;
  for (let k=1; k<samples.length; k++) if (samples[k]!==samples[k-1]) trans++;
  const ones = samples.reduce((a,b)=>a+b, 0);
  return {pixels: samples.length, ones, fillPct: +(ones/samples.length).toFixed(3), transitions: trans};
}

async function captureWaveCanvas() {
  const cv = document.getElementById('wave-canvas');
  const dpr = window.devicePixelRatio || 1;
  const sigRoot = document.getElementById('signals');
  const rows = [...sigRoot.querySelectorAll('.signal-row[data-kind="la"]')];
  if (rows.length === 0) return '';
  const yOffset = rows[0].getBoundingClientRect().top - sigRoot.getBoundingClientRect().top + sigRoot.scrollTop;
  const cropH = rows.length * ROW_H + 8;
  const off = document.createElement('canvas');
  off.width = cv.width; off.height = Math.ceil(cropH * dpr);
  const oc = off.getContext('2d');
  oc.drawImage(cv, 0, yOffset*dpr, cv.width, cropH*dpr,
                   0,           0, cv.width, cropH*dpr);
  return off.toDataURL('image/png').split(',')[1];
}
init();
