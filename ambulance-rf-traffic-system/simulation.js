/**
 * ════════════════════════════════════════════════════════════
 *   AMBULANCE RF TRAFFIC PRIORITY SYSTEM — SIMULATION ENGINE v3
 *   Position-Based RF Detection · Game Loop · Auto Restore
 * ════════════════════════════════════════════════════════════
 *
 *  Intersection layout (470×470 px):
 *    Road arms : 180 px long, 110 px wide
 *    Junction  : 110×110 px  (left:180, top:180)
 *    Center    : (235, 235)
 *
 *  Ambulance paths (center of road arm):
 *    NORTH → travels south:  x=235, y: –30 → 500
 *    SOUTH → travels north:  x=235, y: 500 → –30
 *    EAST  → travels west:   y=235, x: 500 → –30
 *    WEST  → travels east:   y=235, x: –30 → 500
 *
 *  RF zones (triggered by position):
 *    ENTER (signal change): 20 px into road from road-start edge
 *    EXIT  (restore):       20 px before ambulance leaves opposite road-end
 *
 *  Signal change sequence (staggered, no abrupt stops):
 *    t=0s → RF detected → Currently-green →YELLOW
 *    t=2s → Stagger: other non-amb lanes → RED
 *    t=3s → Currently-green →RED   (yellow phase ends)
 *    t=3.5s → Ambulance lane →GREEN (all-red clearance done)
 *    (ambulance reaches junction at ~4s @ 40 px/s)
 *
 *  Restore (automatic):
 *    When ambulance crosses RF EXIT position → normal cycle resumes
 */

'use strict';

/* ── CONSTANTS ── */
const DIRS = ['north', 'south', 'east', 'west'];
const W = 470;        // wrapper size px
const ROAD_L = 180;        // road arm length
const JCT = 110;        // junction size
const JCT_START = 180;        // junction starts at 180
const JCT_END = 290;        // junction ends at 290
const AMB_SPEED = 40;         // px / second
const TICK_MS = 40;         // game loop interval ms (~25 fps)
const AMB_HALF = 18;         // half-size of ambulance emoji (px) for centering

// RF detection threshold distances (in wrapper coords)
const RF_ENTER_MARGIN = 20;     // px from road entry edge — triggers signal change
const RF_EXIT_MARGIN = 20;     // px from road exit edge — triggers restore

// Position thresholds derived from layout
const RF = {
  north: { enter: RF_ENTER_MARGIN, exit: W - RF_EXIT_MARGIN },  // y >=20, y>=450
  south: { enter: W - RF_ENTER_MARGIN, exit: RF_EXIT_MARGIN },  // y<=450, y<=20
  east: { enter: W - RF_ENTER_MARGIN, exit: RF_EXIT_MARGIN },  // x<=450, x<=20
  west: { enter: RF_ENTER_MARGIN, exit: W - RF_EXIT_MARGIN },  // x>=20,  x>=450
};

// Direction configs
const DIR_CFG = {
  north: { startX: 235, startY: -30, vx: 0, vy: 1, face: 'south', label: 'S', endThresh: W + 40 },
  south: { startX: 235, startY: W + 30, vx: 0, vy: -1, face: 'north', label: 'N', endThresh: -40 },
  east: { startX: W + 30, startY: 235, vx: -1, vy: 0, face: 'west', label: 'W', endThresh: -40 },
  west: { startX: -30, startY: 235, vx: 1, vy: 0, face: 'east', label: 'E', endThresh: W + 40 },
};

const RF_TAGS = { north: 'AMB-RF-001', south: 'AMB-RF-002', east: 'AMB-RF-003', west: 'AMB-RF-004' };

// Signal change timings (ms)
const YELLOW_DURATION = 3000;
const STAGGER_DELAY = 2000;
const RED_PAUSE = 500;

/* ── STATE ── */
let fsm = {
  state: 'NORMAL',
  currentGreen: 'west',
  cycleIdx: 3,               // DIRS index of currentGreen
  cycleTimer: null,
  signalTimers: [],
  spawnTimer: null,
};

let ambulance = null;            // active ambulance object or null
let loopId = null;            // game loop setInterval id
let lastTick = 0;

let spawnInterval = 15;          // seconds between auto-spawns

/* ── BOOT ── */
window.addEventListener('DOMContentLoaded', () => {
  initSignals();
  startNormalCycle();
  scheduleSpawn();
  log('System initialised. Normal cycle running.', 'info');
  log('RF receivers armed — awaiting ambulance proximity.', 'success');
  setReceiverIdle();
});

/* ════════════════════
   SIGNAL HELPERS
════════════════════ */
function setSignal(dir, color) {
  ['red', 'yellow', 'green'].forEach(c => {
    const el = document.getElementById(`${dir}-${c}`);
    el.className = 'light' + (c === color ? ` active-${c}` : '');
  });
  updatePill(dir, color.toUpperCase());
}

function initSignals() {
  DIRS.forEach(d => setSignal(d, d === 'west' ? 'green' : 'red'));
}

function updatePill(dir, label) {
  const p = document.getElementById(`state-${dir}`);
  p.textContent = label; p.className = `state-pill ${label}`;
}

/* ════════════════════
   NORMAL CYCLE
════════════════════ */
const CYCLE_DUR = 30000; // ms per direction

function startNormalCycle() {
  setFSMNode('normal'); setMC('NORMAL', fsm.currentGreen.toUpperCase(), '—', 'IDLE', false, '—');
  setBadge('normal');
  clearSignalTimers();
  if (fsm.cycleTimer) clearInterval(fsm.cycleTimer);

  fsm.cycleTimer = setInterval(() => {
    if (fsm.state !== 'NORMAL') return;
    fsm.cycleIdx = (fsm.cycleIdx + 1) % DIRS.length;
    normalTransition(DIRS[fsm.cycleIdx]);
  }, CYCLE_DUR);
}

function normalTransition(next) {
  const prev = fsm.currentGreen;
  setSignal(prev, 'yellow');
  const t1 = setTimeout(() => {
    if (fsm.state !== 'NORMAL') return;
    setSignal(prev, 'red');
    const t2 = setTimeout(() => {
      if (fsm.state !== 'NORMAL') return;
      setSignal(next, 'green');
      fsm.currentGreen = next;
      document.getElementById('mc-green').textContent = next.toUpperCase();
      log(`Normal cycle: ${next.toUpperCase()} → GREEN`, 'info');
    }, 1200);
    fsm.signalTimers.push(t2);
  }, 3500);
  fsm.signalTimers.push(t1);
}

/* ════════════════════
   AUTO SPAWN
════════════════════ */
function scheduleSpawn() {
  clearTimeout(fsm.spawnTimer);
  fsm.spawnTimer = setTimeout(() => {
    if (!ambulance) {
      const dir = DIRS[Math.floor(Math.random() * DIRS.length)];
      spawnAmbulance(dir);
    } else {
      scheduleSpawn(); // busy, retry after interval
    }
  }, spawnInterval * 1000);
}

function updateInterval(val) {
  spawnInterval = +val;
  document.getElementById('speedVal').textContent = `${val}s`;
  if (!ambulance) { clearTimeout(fsm.spawnTimer); scheduleSpawn(); }
  log(`Spawn interval → ${val}s`, 'info');
}

/* ════════════════════
   AMBULANCE SPAWN + GAME LOOP
════════════════════ */
function spawnAmbulance(dir) {
  const cfg = DIR_CFG[dir];
  const el = document.getElementById('ambVehicle');

  ambulance = {
    dir, x: cfg.startX, y: cfg.startY,
    rfTriggered: false, rfCleared: false, state: 'approaching', el
  };

  // position & show
  el.style.left = (cfg.startX - AMB_HALF) + 'px';
  el.style.top = (cfg.startY - AMB_HALF) + 'px';
  el.className = `amb-vehicle face-${cfg.face}`;

  flashReceiver(dir);
  log(`🚨 Ambulance approaching from ${dir.toUpperCase()} — RF receivers monitoring`, 'warn');

  lastTick = Date.now();
  loopId = setInterval(gameLoop, TICK_MS);
}

function gameLoop() {
  if (!ambulance) { clearInterval(loopId); return; }

  const now = Date.now();
  const dt = Math.min((now - lastTick) / 1000, 0.1); // cap dt to avoid jumps
  lastTick = now;

  const cfg = DIR_CFG[ambulance.dir];
  const step = AMB_SPEED * dt;
  ambulance.x += cfg.vx * step;
  ambulance.y += cfg.vy * step;

  // Update DOM
  ambulance.el.style.left = (ambulance.x - AMB_HALF) + 'px';
  ambulance.el.style.top = (ambulance.y - AMB_HALF) + 'px';

  // Update position readout
  document.getElementById('mc-pos').textContent =
    `(${Math.round(ambulance.x)},${Math.round(ambulance.y)})`;

  // RF ENTER check (triggers signal priority)
  if (!ambulance.rfTriggered && inRFEnter(ambulance)) {
    ambulance.rfTriggered = true;
    ambulance.state = 'priority';
    onRFEnter(ambulance.dir);
  }

  // RF EXIT check (triggers restore, happens AFTER ambulance leaves junction area)
  if (ambulance.rfTriggered && !ambulance.rfCleared && inRFExit(ambulance)) {
    ambulance.rfCleared = true;
    ambulance.state = 'exiting';
    onRFExit();
  }

  // Remove ambulance when fully off-screen
  if (isOffScreen(ambulance)) {
    destroyAmbulance();
  }
}

function inRFEnter(amb) {
  const r = RF[amb.dir];
  if (amb.dir === 'north') return amb.y >= r.enter;
  if (amb.dir === 'south') return amb.y <= r.enter;
  if (amb.dir === 'east') return amb.x <= r.enter;
  if (amb.dir === 'west') return amb.x >= r.enter;
}

function inRFExit(amb) {
  const r = RF[amb.dir];
  if (amb.dir === 'north') return amb.y >= r.exit;
  if (amb.dir === 'south') return amb.y <= r.exit;
  if (amb.dir === 'east') return amb.x <= r.exit;
  if (amb.dir === 'west') return amb.x >= r.exit;
}

function isOffScreen(amb) {
  const cfg = DIR_CFG[amb.dir];
  if (cfg.vx > 0) return amb.x > cfg.endThresh;
  if (cfg.vx < 0) return amb.x < cfg.endThresh;
  if (cfg.vy > 0) return amb.y > cfg.endThresh;
  if (cfg.vy < 0) return amb.y < cfg.endThresh;
}

function destroyAmbulance() {
  clearInterval(loopId); loopId = null;
  if (ambulance) { ambulance.el.className = 'amb-vehicle hidden'; ambulance = null; }
  document.getElementById('mc-pos').textContent = '—';
  hideRFRing();
  if (fsm.state !== 'NORMAL') restoreNormal();
}

/* ════════════════════
   RF ENTER → SIGNAL PRIORITY
════════════════════ */
function onRFEnter(dir) {
  const tagId = RF_TAGS[dir];
  fsm.state = 'RF_DETECT';

  showRFRing();
  setRFTag(dir, tagId);
  flashReceiver(dir, true);
  document.getElementById('mc-rf').textContent = tagId;
  document.getElementById('mc-rf').className = 'mc-val rf-active';
  document.getElementById('mc-amb').textContent = dir.toUpperCase();
  setBadge('yellow-phase');
  setFSMNode('yellow');
  document.getElementById('restoreBtn').disabled = false;

  log(`📡 RF tag DETECTED: ${tagId} — Ambulance from ${dir.toUpperCase()}`, 'danger');
  log(`   Active green: ${fsm.currentGreen.toUpperCase()} → initiating priority sequence`, 'warn');

  const curGreen = fsm.currentGreen;
  clearSignalTimers();
  if (fsm.cycleTimer) { clearInterval(fsm.cycleTimer); fsm.cycleTimer = null; }

  // t=0: currently-green → YELLOW
  setSignal(curGreen, 'yellow');
  log(`⚠ ${curGreen.toUpperCase()} → YELLOW (${YELLOW_DURATION / 1000}s safety)`, 'warn');
  showCountdown(YELLOW_DURATION / 1000, 'yellow', `Yellow — ${curGreen.toUpperCase()}`);

  // t=STAGGER: all non-green, non-ambulance → RED (staggered, avoids abrupt stop)
  DIRS.forEach(d => {
    if (d !== curGreen && d !== dir) {
      const t = setTimeout(() => {
        if (['RF_DETECT', 'YELLOW', 'RED_ALL', 'PRIORITY'].includes(fsm.state)) {
          setSignal(d, 'red');
          log(`${d.toUpperCase()} → RED (staggered clearance)`, 'info');
        }
      }, STAGGER_DELAY);
      fsm.signalTimers.push(t);
    }
  });

  // t=YELLOW_DURATION: currently-green → RED
  const t1 = setTimeout(() => {
    fsm.state = 'RED_ALL';
    setSignal(curGreen, 'red');
    log(`🔴 ${curGreen.toUpperCase()} → RED — junction clearing`, 'info');
    hideCountdown();
    setFSMNode('priority');
    setBadge('priority');
    document.getElementById('mc-state').textContent = 'RED_ALL';

    // t=YELLOW+RED_PAUSE: ambulance lane → GREEN
    const t2 = setTimeout(() => {
      fsm.state = 'PRIORITY';
      fsm.currentGreen = dir;
      setSignal(dir, 'green');
      DIRS.forEach(d => { if (d !== dir) setSignal(d, 'red'); });
      document.getElementById('mc-green').textContent = dir.toUpperCase();
      document.getElementById('mc-state').textContent = 'PRIORITY';
      log(`🚑 PRIORITY GREEN → ${dir.toUpperCase()} | All others RED`, 'success');
      log(`   Holding until ambulance exits RF range…`, 'info');
    }, RED_PAUSE);
    fsm.signalTimers.push(t2);
  }, YELLOW_DURATION);
  fsm.signalTimers.push(t1);
}

/* ════════════════════
   RF EXIT → RESTORE
════════════════════ */
function onRFExit() {
  log(`📡 RF signal LOST: ambulance out of range — restoring normal signals`, 'restore');
  hideRFRing();
  restoreNormal();
}

/* ════════════════════
   FORCE RESTORE (manual)
════════════════════ */
function forceRestore() {
  if (ambulance) { ambulance.rfCleared = true; }
  log('⚡ Manual restore triggered', 'restore');
  hideRFRing();
  restoreNormal();
}

/* ════════════════════
   RESTORE NORMAL
════════════════════ */
function restoreNormal() {
  clearSignalTimers();
  hideCountdown();

  fsm.state = 'RESTORE';
  setFSMNode('restore');
  setBadge('normal');
  setReceiverIdle();
  clearRFTags();

  document.getElementById('mc-rf').textContent = 'IDLE';
  document.getElementById('mc-rf').className = 'mc-val rf-idle';
  document.getElementById('mc-amb').textContent = '—';
  document.getElementById('mc-state').textContent = 'RESTORE';
  document.getElementById('restoreBtn').disabled = true;

  log('🔄 Restoring normal traffic operation…', 'restore');

  DIRS.forEach(d => setSignal(d, 'red'));
  fsm.currentGreen = 'west'; fsm.cycleIdx = 3;

  setTimeout(() => {
    setSignal('west', 'green');
    log('✅ Normal cycle restored. WEST → GREEN', 'success');
    fsm.state = 'NORMAL';
    startNormalCycle();
    scheduleSpawn();
  }, 1500);
}

/* ════════════════════
   COUNTDOWN
════════════════════ */
function showCountdown(seconds, phase, label) {
  const box = document.getElementById('countdownBox');
  const tmr = document.getElementById('countdownTimer');
  box.classList.add('active');
  document.getElementById('countdownLabel').textContent = label;
  tmr.className = 'countdown-timer' + (phase === 'green' ? ' green-phase' : '');
  let rem = seconds; tmr.textContent = rem;
  const iv = setInterval(() => {
    rem = Math.max(0, rem - 1); tmr.textContent = rem;
    if (rem <= 0) clearInterval(iv);
  }, 1000);
}
function hideCountdown() { document.getElementById('countdownBox').classList.remove('active'); }

/* ════════════════════
   RF RING
════════════════════ */
function showRFRing() { document.getElementById('rfRing').classList.add('active', 'visible'); document.getElementById('rfRing').classList.remove('hidden'); }
function hideRFRing() { const r = document.getElementById('rfRing'); r.classList.remove('active'); r.classList.add('hidden'); }

/* ════════════════════
   RECEIVER CARDS
════════════════════ */
function flashReceiver(dir, keep) {
  DIRS.forEach(d => {
    document.getElementById(`rx-${d}`).classList.remove('rx-active');
    document.getElementById(`rx-pulse-${d}`).classList.remove('rx-lit');
    document.getElementById(`rx-status-${d}`).textContent = 'Monitoring…';
  });
  document.getElementById(`rx-${dir}`).classList.add('rx-active');
  document.getElementById(`rx-pulse-${dir}`).classList.add('rx-lit');
  document.getElementById(`rx-status-${dir}`).textContent = '⚡ SIGNAL DETECTED';
}
function setReceiverIdle() {
  DIRS.forEach(d => {
    document.getElementById(`rx-${d}`).classList.remove('rx-active');
    document.getElementById(`rx-pulse-${d}`).classList.remove('rx-lit');
    document.getElementById(`rx-status-${d}`).textContent = 'Monitoring…';
  });
}

/* ════════════════════
   RF TAGS TABLE
════════════════════ */
function setRFTag(dir, tag) {
  const el = document.getElementById(`tag-${dir}`);
  el.textContent = tag; el.classList.add('detected');
}
function clearRFTags() {
  DIRS.forEach(d => {
    const el = document.getElementById(`tag-${d}`);
    el.textContent = '—'; el.classList.remove('detected');
  });
}

/* ════════════════════
   UI HELPERS
════════════════════ */
function setBadge(mode) {
  const b = document.getElementById('systemStatus');
  b.textContent = mode === 'normal' ? '● NORMAL OPERATION'
    : mode === 'yellow-phase' ? '● YELLOW SAFETY PHASE'
      : '🚑 AMBULANCE PRIORITY ACTIVE';
  b.className = 'status-badge' + (mode === 'priority' ? ' priority' : mode === 'yellow-phase' ? ' yellow-phase' : '');
}

const FSM_IDS = { normal: 'fsm-normal', yellow: 'fsm-yellow', priority: 'fsm-priority', restore: 'fsm-restore' };
function setFSMNode(key) {
  Object.values(FSM_IDS).forEach(id => document.getElementById(id).classList.remove('active'));
  if (FSM_IDS[key]) document.getElementById(FSM_IDS[key]).classList.add('active');
}

function setMC(state, green, amb, rf, rfActive, pos) {
  document.getElementById('mc-state').textContent = state;
  document.getElementById('mc-green').textContent = green;
  document.getElementById('mc-amb').textContent = amb;
  document.getElementById('mc-rf').textContent = rf;
  document.getElementById('mc-rf').className = 'mc-val ' + (rfActive ? 'rf-active' : 'rf-idle');
  document.getElementById('mc-pos').textContent = pos;
}

/* ════════════════════
   LOG
════════════════════ */
function log(msg, type = 'info') {
  const c = document.getElementById('logContainer');
  const n = new Date();
  const t = [n.getHours(), n.getMinutes(), n.getSeconds()].map(v => String(v).padStart(2, '0')).join(':');
  const e = document.createElement('div');
  e.className = 'log-entry';
  e.innerHTML = `<span class="log-time">[${t}]</span><span class="log-msg ${type}">${msg}</span>`;
  c.appendChild(e); c.scrollTop = c.scrollHeight;
}

/* ════════════════════
   TIMER CLEANUP
════════════════════ */
function clearSignalTimers() {
  fsm.signalTimers.forEach(t => clearTimeout(t));
  fsm.signalTimers = [];
}
