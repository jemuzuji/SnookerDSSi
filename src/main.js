import { TABLE_SIZES, TABLE_THEMES, createInitialBalls } from './constants.js';
import { SnookerPhysics } from './physics.js';
import { SnookerRules } from './rules.js';
import { computeBotShot } from './bot.js';
import { SnookerScene } from './scene.js';
import { NetworkManager } from './network.js';
import { sound } from './audio.js';
import {
  getSavedServerUrl,
  saveServerUrl,
  captureCameraFrame,
  checkServerHealth,
  registerHostVisualAnchor,
  localizeGuestVisualAnchor,
} from './arAnchorClient.js';

// =========================================================
// Application State
// =========================================================
const state = {
  screen: 'setup', // 'setup' | 'calibration' | 'game'
  mode: 'bot',     // 'bot' | 'online' | 'pass'
  botDiff: 'medium',
  redCount: 15,
  aimGuide: true,
  themeKey: 'mahogany',
  sizeKey: '12ft',

  // Gameplay controls
  isAiming: false,
  aimAngle: 0,
  fineAimBase: 0,
  aimLocked: false,
  power: 0.55,
  spinX: 0,
  spinY: 0,

  // Shared 2-Device AR Anchor & Visual Server state
  compassHeading: null,
  hostAnchorLocked: false,
  guestAnchorSynced: false,
  arServerUrl: getSavedServerUrl(),
  cloudAnchorRegistered: false,
  lastAimBroadcast: 0,

  // Runtime
  balls: [],
  isMoving: false,
  botThinking: false,
  localPlayerIndex: 0,
};

const canvas = document.getElementById('game-canvas');
const videoEl = document.getElementById('ar-camera-video');
const scene3D = new SnookerScene(canvas, videoEl);
const physics = new SnookerPhysics(state.sizeKey);
let rules = new SnookerRules({ mode: state.mode, redCount: state.redCount, sizeKey: state.sizeKey });
const net = new NetworkManager();

const $ = (id) => document.getElementById(id);

let toastTimer = null;
function showToast(msg, duration = 2600) {
  const el = $('hud-toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

function setAimingMode(active) {
  state.isAiming = active && isLocalPlayersTurn();
  if (state.isAiming) {
    // Snap cue aim directly from player's physical standing spot (WebXR 6DoF or Gyro)
    if (scene3D.webXRSession || scene3D.deviceOrient.hasGyro) {
      state.aimAngle = scene3D.getStandingAimAngle(state.balls);
      state.fineAimBase = state.aimAngle;
      $('fine-aim-slider').value = 0;
    }
    scene3D.cameraMode = 'aim';
  } else if (state.screen === 'game') {
    scene3D.cameraMode = 'world-lock';
  }
  updateAimUI();
}

function updateAimUI() {
  const myTurn = isLocalPlayersTurn();
  const aiming = state.isAiming && myTurn;
  $('aim-left-controls').classList.toggle('hidden', !aiming);
  $('aim-right-controls').classList.toggle('hidden', !aiming);
  $('walk-bottom-bar').classList.toggle('hidden', aiming);
  $('btn-enter-aim').classList.toggle('hidden', !myTurn || aiming);
  const showWait = !myTurn && !state.isMoving && !rules.frameOver;
  $('turn-wait-pill').classList.toggle('hidden', !showWait || aiming);
  // Hide manual walk reset button when native 6DoF WebXR is tracking automatically
  $('btn-reset-walk').classList.toggle('hidden', Boolean(scene3D.webXRSession));
}

function setScreen(name) {
  state.screen = name;
  ['setup', 'calibration', 'game'].forEach((s) => {
    $(`screen-${s}`).classList.toggle('active', s === name);
  });

  if (name === 'setup') {
    state.isAiming = false;
    scene3D.cameraMode = 'setup';
    scene3D.setCalibrationVisible(false);
  } else if (name === 'calibration') {
    state.isAiming = false;
    scene3D.cameraMode = 'calibration';
    scene3D.setCalibrationVisible(true);
    if (scene3D.webXRSession) scene3D.unlockWebXRTable();
    updateCalibrationAnchorUI();
  } else {
    scene3D.setCalibrationVisible(false);
    setAimingMode(false);
  }
}

function applyTheme(themeKey) {
  state.themeKey = themeKey;
  document.body.className = TABLE_THEMES[themeKey].hudClass;
  scene3D.rebuildTable(state.sizeKey, state.themeKey);
  syncSelectorButtons('#style-selector .style-card', 'theme', themeKey);
  syncSelectorButtons('#cal-style-selector .mini-pill', 'theme', themeKey);
}

function applySize(sizeKey) {
  state.sizeKey = sizeKey;
  const spec = TABLE_SIZES[sizeKey];
  $('setup-size-meta').textContent = `สเกลจริง 1:1 • ยาว ${spec.displayLength} × กว้าง ${spec.displayWidth} (${spec.legs} ขา)`;
  physics.setTableSize(sizeKey);
  scene3D.rebuildTable(sizeKey, state.themeKey);
  if (state.screen !== 'game') {
    state.balls = createInitialBalls(sizeKey, state.redCount);
    scene3D.syncBalls(state.balls);
  }
  syncSelectorButtons('#size-selector .seg-btn', 'size', sizeKey);
  syncSelectorButtons('#cal-size-selector .mini-pill', 'size', sizeKey);
}

function syncSelectorButtons(selector, dataKey, activeVal) {
  document.querySelectorAll(selector).forEach((btn) => {
    btn.classList.toggle('active', String(btn.dataset[dataKey]) === String(activeVal));
  });
}

function isLocalPlayersTurn() {
  if (rules.frameOver || state.isMoving || state.botThinking) return false;
  if (state.mode === 'bot') return rules.currentPlayer === 0;
  if (state.mode === 'online') return rules.currentPlayer === state.localPlayerIndex;
  return true;
}

function updateHUD() {
  const spec = TABLE_SIZES[state.sizeKey];
  $('p0-name').textContent = rules.players[0].name;
  $('p1-name').textContent = rules.players[1].name;
  $('p0-score').textContent = rules.players[0].score;
  $('p1-score').textContent = rules.players[1].score;
  $('p0-box').classList.toggle('active', rules.currentPlayer === 0);
  $('p1-box').classList.toggle('active', rules.currentPlayer === 1);

  $('hud-match-meta').textContent = `${state.redCount}-RED • ${spec.shortLabel}${state.aimGuide ? '' : ' • ปิดเส้น'}`;
  $('hud-break').textContent = rules.currentBreak;
  $('hud-target-text').textContent = `เป้าหมาย: ${rules.getTargetLabel()}`;
  $('hud-reds-left').textContent = `แดงเหลือ ${rules.getRemainingReds(state.balls)}`;

  $('btn-strike').disabled = !isLocalPlayersTurn();
  updateAimUI();

  if (net.roomCode && state.mode === 'online') {
    const syncTag = state.hostAnchorLocked && state.guestAnchorSynced ? ' 🔒2/2' : '';
    $('hud-room-badge').textContent = `${net.roomCode}${syncTag}`;
    $('hud-room-badge').classList.remove('hidden');
  } else {
    $('hud-room-badge').classList.add('hidden');
  }
}

function updateCalibrationAnchorUI() {
  const syncBtn = $('btn-sync-anchor');
  const cloudBtn = $('btn-cloud-anchor');
  const reticle = $('ar-reticle');
  const reticleLabel = $('reticle-label');
  const instruction = $('cal-instruction');

  const hasServer = Boolean(state.arServerUrl);
  if (cloudBtn) {
    cloudBtn.classList.toggle('hidden', state.mode !== 'online' || !hasServer);
    if (state.mode === 'online' && hasServer) {
      if (net.role === 'host') {
        cloudBtn.textContent = state.cloudAnchorRegistered ? '✅ บันทึกภาพ AR Server แล้ว' : '☁️ บันทึกภาพห้อง AR Server';
        cloudBtn.classList.toggle('synced', state.cloudAnchorRegistered);
      } else {
        cloudBtn.textContent = state.guestAnchorSynced
          ? '✅ ซิงก์ AR Server แล้ว'
          : state.cloudAnchorRegistered
          ? '☁️ ซิงก์ภาพห้อง AR Server'
          : '⏳ รอ Host บันทึกภาพ AR Server';
        cloudBtn.classList.toggle('synced', state.guestAnchorSynced);
      }
    }
  }

  if (state.mode === 'online') {
    syncBtn.classList.remove('hidden');
    if (net.role === 'host') {
      if (state.hostAnchorLocked && state.guestAnchorSynced) {
        syncBtn.textContent = '🔒 ล็อกตรงกัน 2/2';
        syncBtn.classList.add('synced');
        reticle.classList.add('synced');
        reticleLabel.textContent = '🔒 ตำแหน่งโต๊ะตรงกันทั้ง 2 เครื่องแล้ว';
        instruction.textContent = 'โต๊ะล็อกตำแหน่งเดียวกันทั้ง 2 เครื่องแล้ว! กด "ล็อกโต๊ะ & เริ่มเล่น" ได้เลย';
        $('cal-player-status').textContent = '🔒 ล็อกตำแหน่งตรงกัน 2/2';
      } else if (state.hostAnchorLocked) {
        syncBtn.textContent = '📍 ล็อกใหม่ (Host)';
        syncBtn.classList.add('synced');
        reticle.classList.add('synced');
        reticleLabel.textContent = `ล็อกทิศ ${Math.round(scene3D.sharedAnchor.headingDeg)}° แล้ว — รอเพื่อนซิงก์`;
        instruction.textContent = 'ให้เพื่อนยืนหันเข้าหาจุดกลางโต๊ะเดียวกัน แล้วกด "📍 ซิงก์ตำแหน่งตรงกับ Host"';
      } else {
        syncBtn.textContent = '📍 ล็อกจุดกลางโต๊ะ (Host)';
        syncBtn.classList.remove('synced');
        reticle.classList.remove('synced');
        reticleLabel.textContent = 'เล็ง + ไปที่จุดกลางโต๊ะบนพื้นจริง';
        instruction.textContent = 'วางของหรือเลือกจุดกลางโต๊ะบนพื้น เล็งเป้า + ให้ตรงแล้วกด "📍 ล็อกจุดกลางโต๊ะ (Host)"';
      }
    } else {
      // Guest
      if (state.guestAnchorSynced) {
        syncBtn.textContent = '🔒 ซิงก์ตรงกับ Host แล้ว';
        syncBtn.classList.add('synced');
        reticle.classList.add('synced');
        reticleLabel.textContent = '🔒 ตำแหน่งโต๊ะตรงกับ Host แล้ว';
        instruction.textContent = 'ซิงก์ตำแหน่งเรียบร้อย! โต๊ะถูกล็อกตรงกับเครื่อง Host แล้ว รอเริ่มเกมได้เลย';
        $('cal-player-status').textContent = '🔒 ล็อกตำแหน่งตรงกัน 2/2';
      } else if (state.hostAnchorLocked) {
        syncBtn.textContent = '📍 ซิงก์ตำแหน่งตรงกับ Host';
        syncBtn.classList.remove('synced');
        reticle.classList.remove('synced');
        reticleLabel.textContent = 'เล็ง + ไปที่จุดเดียวกับ Host แล้วกดซิงก์';
        instruction.textContent = 'Host ล็อกจุดกลางโต๊ะแล้ว! หันกล้องไปที่จุดเดียวกันบนพื้นแล้วกด "📍 ซิงก์ตำแหน่งตรงกับ Host"';
      } else {
        syncBtn.textContent = '⏳ รอ Host ล็อกจุดกลางโต๊ะ';
        syncBtn.classList.remove('synced');
        reticle.classList.remove('synced');
        reticleLabel.textContent = 'รอเครื่อง Host กดล็อกจุดกลางโต๊ะ...';
        instruction.textContent = 'รอเครื่อง Host เล็งจุดกลางโต๊ะและกดล็อกตำแหน่งก่อน จากนั้นค่อยกดซิงก์บนเครื่องนี้';
      }
    }
  } else {
    syncBtn.classList.add('hidden');
    reticle.classList.toggle('synced', scene3D.sharedAnchor.locked);
    reticleLabel.textContent = 'จุดกลางโต๊ะ (1:1 Real Scale)';
    instruction.textContent = 'เล็งเป้า + ไปที่พื้นห้อง ปรับขนาด 8 / 10 / 12 ฟุต แล้วกด "🔒 ล็อกโต๊ะ & เริ่มเล่น"';
  }
}

function showFrameOverModal() {
  const modal = $('modal-frame-over');
  $('winner-title').textContent = rules.lastMessage;
  $('sum-p0-name').textContent = rules.players[0].name;
  $('sum-p0-score').textContent = rules.players[0].score;
  $('sum-p0-hb').textContent = `High Break: ${rules.players[0].highBreak}`;
  $('sum-p1-name').textContent = rules.players[1].name;
  $('sum-p1-score').textContent = rules.players[1].score;
  $('sum-p1-hb').textContent = `High Break: ${rules.players[1].highBreak}`;
  modal.classList.remove('hidden');
}

// =========================================================
// Match Lifecycle & Shot Execution
// =========================================================
function initNewFrame() {
  const p2Name =
    state.mode === 'bot'
      ? `Bot (${state.botDiff.toUpperCase()})`
      : state.mode === 'online'
      ? 'Player 2 (AR)'
      : 'Player 2';

  rules = new SnookerRules({
    mode: state.mode,
    redCount: state.redCount,
    sizeKey: state.sizeKey,
    playerNames: ['Player 1', p2Name],
  });

  state.balls = createInitialBalls(state.sizeKey, state.redCount);
  state.isMoving = false;
  state.botThinking = false;
  state.aimAngle = 0;
  state.fineAimBase = 0;
  state.aimLocked = false;
  $('btn-aim-lock').classList.remove('locked');
  $('btn-aim-lock').textContent = '🔓';
  $('fine-aim-slider').value = 0;
  setSpinValues(0, 0);

  physics.setTableSize(state.sizeKey);
  scene3D.syncBalls(state.balls);
  $('modal-frame-over').classList.add('hidden');
  updateHUD();
  showToast(rules.lastMessage);
}

function broadcastAimThrottled() {
  if (state.mode !== 'online' || !net.connected || !isLocalPlayersTurn()) return;
  const now = performance.now();
  if (now - state.lastAimBroadcast > 80) {
    state.lastAimBroadcast = now;
    net.send('AIM_UPDATE', { angle: state.aimAngle, power: state.power });
  }
}

function executeShot(angle, power, spinX, spinY, fromRemote = false) {
  if (state.isMoving) return;

  if (state.mode === 'online' && !fromRemote && net.connected) {
    net.send('SHOT', { angle, power, spinX, spinY });
  }

  scene3D.cueStrikeAnim = 1;
  setTimeout(() => {
    scene3D.cueStrikeAnim = 0;
    physics.strikeCueBall(state.balls, angle, power, spinX, spinY);
    state.isMoving = true;
    shotElapsed = 0;
    // Return immediately to walk-around AR view after striking
    setAimingMode(false);
    updateHUD();
  }, 110);
}

function onBallsStopped() {
  state.isMoving = false;

  if (state.mode === 'online' && net.role === 'guest') {
    updateHUD();
    return;
  }

  const outcome = rules.evaluateShot(physics.shotEvents, state.balls);
  scene3D.syncBalls(state.balls);
  updateHUD();
  showToast(outcome.message, 3000);

  if (state.mode === 'online' && net.role === 'host' && net.connected) {
    net.send('SYNC_STATE', {
      balls: state.balls.map((b) => ({ id: b.id, x: b.x, z: b.z, potted: b.potted })),
      rules: rules.exportState(),
    });
  }

  if (rules.frameOver) {
    setTimeout(() => showFrameOverModal(), 650);
    return;
  }

  if (state.mode === 'bot' && rules.currentPlayer === 1) {
    runBotTurn();
  }
}

function runBotTurn() {
  state.botThinking = true;
  updateHUD();
  showToast('บอทกำลังเล็ง...', 1400);

  setTimeout(() => {
    if (state.screen !== 'game' || rules.frameOver) {
      state.botThinking = false;
      return;
    }
    const shot = computeBotShot(state.balls, rules, state.sizeKey, state.botDiff);
    state.aimAngle = shot.angle;
    state.botThinking = false;
    executeShot(shot.angle, shot.power, shot.spinX, shot.spinY, false);
  }, 1100);
}

// =========================================================
// AR Camera, Compass, Step Detection & Gyroscope (iOS + Android)
// =========================================================
async function ensureOrientationPermission() {
  let ok = true;
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    try {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') ok = false;
    } catch {
      ok = false;
    }
  }
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function') {
    try {
      await DeviceMotionEvent.requestPermission();
    } catch {
      // Optional for step detection; compass still works
    }
  }
  return ok;
}

// Markerless Physical Walk-Around Step Detector + iPad Landscape Gravity Detector
let lastStepTime = 0;
let prevAccelMag = 9.81;
let gravityX = 0;

function getTrueScreenAngle() {
  // On iOS/iPadOS Safari, window.orientation gives the exact signed IMU angle (0, 90, -90, 180)
  let angle = 0;
  if (typeof window.orientation === 'number') {
    angle = window.orientation;
  } else if (typeof window.screen?.orientation?.angle === 'number') {
    angle = window.screen.orientation.angle;
  }
  // Normalize 270 -> -90 for consistent quaternion rotation
  if (angle === 270) angle = -90;

  // iPadOS Safari fallback: if viewport is landscape but OS reports 0, infer +/-90 from gravity
  if (window.innerWidth > window.innerHeight && angle === 0) {
    angle = gravityX > 0 ? -90 : 90;
  }
  return angle;
}

function handleDeviceMotionEvent(e) {
  // Track gravity vector for iPad Landscape orientation fallback.
  // Disabled false accelerometer step-teleporting so the table stays dead-locked in space.
  if (e.accelerationIncludingGravity && typeof e.accelerationIncludingGravity.x === 'number') {
    gravityX = gravityX * 0.7 + e.accelerationIncludingGravity.x * 0.3;
  }
}

window.addEventListener('devicemotion', handleDeviceMotionEvent, true);

let hasAbsoluteOrientation = false;

function handleDeviceOrientationEvent(e, isAbsolute = false) {
  // Prevent Android Chrome from mixing relative deviceorientation & absolute events
  if (isAbsolute && typeof e.alpha === 'number') {
    hasAbsoluteOrientation = true;
  } else if (!isAbsolute && hasAbsoluteOrientation) {
    return;
  }

  if (e.alpha == null || e.beta == null || e.gamma == null) return;

  // iOS Safari provides true Magnetic North in webkitCompassHeading (0 = North, 90 = East)
  let heading = null;
  if (typeof e.webkitCompassHeading === 'number' && !Number.isNaN(e.webkitCompassHeading)) {
    heading = e.webkitCompassHeading;
  } else if (isAbsolute || e.absolute) {
    heading = (360 - e.alpha) % 360;
  }

  if (heading !== null) {
    state.compassHeading = heading;
    const badge = $('cal-compass-badge');
    if (badge) badge.textContent = `🧭 ${Math.round(heading)}°`;
  }

  const screenAngle = getTrueScreenAngle();
  scene3D.setDeviceOrientation(e.alpha, e.beta, e.gamma, heading, screenAngle);
}

window.addEventListener('deviceorientationabsolute', (e) => handleDeviceOrientationEvent(e, true), true);
window.addEventListener('deviceorientation', (e) => handleDeviceOrientationEvent(e, false), true);

async function toggleARCamera() {
  if (scene3D.arActive) {
    scene3D.stopCameraPassthrough();
    updateARButtons(false);
    showToast('ปิดกล้อง AR (โหมดสตูดิโอ 3D)');
  } else {
    const ok = await scene3D.startCameraPassthrough();
    updateARButtons(ok);
    if (ok) {
      showToast('เปิดกล้อง AR แล้ว — วางโต๊ะ 1:1 บนพื้นจริงได้เลย');
    } else {
      showToast('ไม่สามารถเปิดกล้องได้ (ต้องเปิดผ่าน HTTPS หรืออนุญาตสิทธิ์กล้อง)', 3500);
    }
  }
}

function updateARButtons(active) {
  $('btn-setup-cam').textContent = active ? '📷 ปิดกล้อง AR' : '📷 เปิดกล้อง AR';
  $('btn-cal-cam').classList.toggle('active-on', active);
  $('btn-hud-ar').classList.toggle('active-on', active);
}

// =========================================================
// Shared Anchor Lock & Sync (2 Devices Identical Position)
// =========================================================
async function lockAnchorAsHost() {
  await ensureOrientationPermission();
  const headingDeg = state.compassHeading ?? 0;
  const distance = parseFloat($('cal-dist-slider').value) || 2.3;

  const anchor = {
    headingDeg,
    rotY: scene3D.tablePose.rotY,
    distance,
    sizeKey: state.sizeKey,
    themeKey: state.themeKey,
    redCount: state.redCount,
  };

  scene3D.applySharedAnchor(anchor);
  state.hostAnchorLocked = true;
  state.guestAnchorSynced = false;

  if (state.mode === 'online' && net.connected) {
    net.send('ANCHOR_LOCK', anchor);
  }
  updateCalibrationAnchorUI();
  showToast(`🔒 ล็อกตำแหน่งโต๊ะที่ทิศ ${Math.round(headingDeg)}° แล้ว`, 2800);
}

async function syncAnchorAsGuest() {
  if (!state.hostAnchorLocked) {
    showToast('รอเครื่อง Host กดล็อกจุดกลางโต๊ะก่อนครับ');
    return;
  }
  await ensureOrientationPermission();
  // Keep Host's exact headingDeg, rotY, and distance so BOTH tables sit at the identical real-world orientation & spot
  scene3D.applySharedAnchor(
    {
      ...scene3D.sharedAnchor,
      distance: parseFloat($('cal-dist-slider').value) || scene3D.sharedAnchor.distance,
    },
    true
  );
  state.guestAnchorSynced = true;

  if (net.connected) {
    net.send('ANCHOR_SYNCED', { guestHeading: state.compassHeading ?? 0 });
  }
  updateCalibrationAnchorUI();
  showToast('🔒 ซิงก์ตำแหน่งโต๊ะตรงกับ Host แล้ว!', 2800);
}

// =========================================================
// Network Events (PeerJS WebRTC)
// =========================================================
function openQRModal() {
  if (!net.roomCode) return;
  const url = `${window.location.origin}${window.location.pathname}?join=${net.roomCode}`;
  $('qr-code-text').textContent = net.roomCode;
  const box = $('qr-container');
  box.innerHTML = '';
  if (window.QRCode) {
    new window.QRCode(box, { text: url, width: 190, height: 190 });
  }
  $('modal-qr').classList.remove('hidden');
}

function copyInviteLink() {
  if (!net.roomCode) return;
  const url = `${window.location.origin}${window.location.pathname}?join=${net.roomCode}`;
  navigator.clipboard?.writeText(url).then(
    () => showToast(`คัดลอกลิงก์ห้อง ${net.roomCode} แล้ว!`),
    () => showToast(`รหัสห้อง: ${net.roomCode}`)
  );
}

net.on('connected', ({ role, roomCode }) => {
  $('cal-player-status').textContent = 'เชื่อมต่อ 2/2 เครื่องแล้ว';
  showToast(`เชื่อมต่อห้อง ${roomCode} สำเร็จ!`);

  if (role === 'host') {
    state.localPlayerIndex = 0;
    net.send('ROOM_CONFIG', {
      sizeKey: state.sizeKey,
      themeKey: state.themeKey,
      redCount: state.redCount,
      aimGuide: state.aimGuide,
      arServerUrl: state.arServerUrl,
      cloudAnchorRegistered: state.cloudAnchorRegistered,
    });
    if (state.hostAnchorLocked) {
      net.send('ANCHOR_LOCK', {
        ...scene3D.sharedAnchor,
        sizeKey: state.sizeKey,
        themeKey: state.themeKey,
        redCount: state.redCount,
        aimGuide: state.aimGuide,
      });
    }
  } else {
    state.localPlayerIndex = 1;
  }
  updateCalibrationAnchorUI();
});

net.on('ROOM_CONFIG', (cfg) => {
  state.mode = 'online';
  state.redCount = cfg.redCount;
  if (typeof cfg.aimGuide === 'boolean') {
    state.aimGuide = cfg.aimGuide;
    syncSelectorButtons('#aimguide-selector .seg-btn', 'guide', state.aimGuide ? 'on' : 'off');
  }
  if (cfg.arServerUrl) {
    state.arServerUrl = saveServerUrl(cfg.arServerUrl);
    const inp = $('input-ar-server');
    if (inp) inp.value = state.arServerUrl;
  }
  if (cfg.cloudAnchorRegistered) {
    state.cloudAnchorRegistered = true;
  }
  applySize(cfg.sizeKey);
  applyTheme(cfg.themeKey);
  updateCalibrationAnchorUI();
  const guideTxt = state.aimGuide ? 'เปิดเส้นเล็ง' : 'ปิดเส้นเล็ง';
  showToast(`ซิงก์โต๊ะ ${TABLE_SIZES[cfg.sizeKey].label} (${cfg.redCount} แดง • ${guideTxt}) จาก Host แล้ว`);
});

net.on('CLOUD_ANCHOR_READY', ({ arServerUrl, keypoints }) => {
  if (arServerUrl) state.arServerUrl = saveServerUrl(arServerUrl);
  state.cloudAnchorRegistered = true;
  state.hostAnchorLocked = true;
  updateCalibrationAnchorUI();
  showToast(`☁️ Host บันทึกภาพห้องแล้ว (${keypoints} จุด) — กด "☁️ ซิงก์ภาพห้อง AR Server" ได้เลย!`, 3800);
});

net.on('ANCHOR_LOCK', (anchor) => {
  state.redCount = anchor.redCount || state.redCount;
  if (typeof anchor.aimGuide === 'boolean') {
    state.aimGuide = anchor.aimGuide;
    syncSelectorButtons('#aimguide-selector .seg-btn', 'guide', state.aimGuide ? 'on' : 'off');
  }
  if (anchor.sizeKey) applySize(anchor.sizeKey);
  if (anchor.themeKey) applyTheme(anchor.themeKey);
  $('cal-dist-slider').value = anchor.distance || 2.3;
  $('cal-dist-val').textContent = `${(anchor.distance || 2.3).toFixed(1)}ม.`;

  scene3D.applySharedAnchor(anchor);
  state.hostAnchorLocked = true;
  state.guestAnchorSynced = false;
  updateCalibrationAnchorUI();
  showToast('Host ล็อกตำแหน่งโต๊ะแล้ว! เล็งจุดเดียวกันแล้วกดซิงก์ได้เลย', 3500);
});

net.on('ANCHOR_SYNCED', () => {
  state.guestAnchorSynced = true;
  updateCalibrationAnchorUI();
  updateHUD();
  showToast('🔒 เพื่อนซิงก์ตำแหน่งโต๊ะตรงกัน 2/2 แล้ว!', 3200);
});

net.on('START_MATCH', (anchor) => {
  if (anchor) {
    if (anchor.redCount) state.redCount = anchor.redCount;
    if (typeof anchor.aimGuide === 'boolean') {
      state.aimGuide = anchor.aimGuide;
      syncSelectorButtons('#aimguide-selector .seg-btn', 'guide', state.aimGuide ? 'on' : 'off');
    }
    if (anchor.sizeKey && anchor.sizeKey !== state.sizeKey) applySize(anchor.sizeKey);
    if (anchor.themeKey && anchor.themeKey !== state.themeKey) applyTheme(anchor.themeKey);
    if (!state.guestAnchorSynced) {
      scene3D.applySharedAnchor(anchor);
      state.hostAnchorLocked = true;
      state.guestAnchorSynced = true;
    }
  }
  initNewFrame();
  setScreen('game');
});

net.on('AIM_UPDATE', ({ angle, power }) => {
  if (!isLocalPlayersTurn() && !state.isMoving) {
    state.aimAngle = angle;
    state.power = power;
  }
});

net.on('SHOT', ({ angle, power, spinX, spinY }) => {
  state.aimAngle = angle;
  executeShot(angle, power, spinX, spinY, true);
});

net.on('SYNC_STATE', ({ balls, rules: rulesState }) => {
  state.isMoving = false;
  state.botThinking = false;
  shotElapsed = 0;
  for (const bData of balls) {
    const localBall = state.balls.find((b) => b.id === bData.id);
    if (localBall) {
      localBall.x = bData.x;
      localBall.z = bData.z;
      localBall.vx = 0;
      localBall.vz = 0;
      localBall.wx = 0;
      localBall.wy = 0;
      localBall.wz = 0;
      localBall.potted = bData.potted;
    }
  }
  rules.importState(rulesState);
  scene3D.syncBalls(state.balls);
  setAimingMode(false);
  updateHUD();
  showToast(rules.lastMessage, 2800);
  if (rules.frameOver) {
    setTimeout(() => showFrameOverModal(), 650);
  }
});

net.on('REMATCH', () => {
  initNewFrame();
});

net.on('disconnected', () => {
  $('cal-player-status').textContent = 'อีกเครื่องหลุดการเชื่อมต่อ';
  showToast('อีกเครื่องหลุดการเชื่อมต่อ', 3500);
});

// =========================================================
// Pointer / Touch Controls
// =========================================================
let draggingCanvas = false;
let lastPtrX = 0;
let lastPtrY = 0;

canvas.addEventListener('pointerdown', (e) => {
  sound.unlock();
  draggingCanvas = true;
  lastPtrX = e.clientX;
  lastPtrY = e.clientY;
});

window.addEventListener('pointermove', (e) => {
  if (!draggingCanvas) return;
  const dx = e.clientX - lastPtrX;
  const dy = e.clientY - lastPtrY;
  lastPtrX = e.clientX;
  lastPtrY = e.clientY;

  if (state.screen === 'setup') {
    scene3D.orbitYaw -= dx * 0.0065;
    scene3D.orbitPitch = Math.max(0.18, Math.min(1.25, scene3D.orbitPitch + dy * 0.0045));
  } else if (state.screen === 'game' && state.isAiming && isLocalPlayersTurn() && !state.aimLocked) {
    // Normalize aim drag sensitivity by screen width so iPad Landscape feels as smooth as phones
    const aimStep = (dx / Math.max(380, window.innerWidth)) * 2.1;
    state.aimAngle += aimStep;
    state.fineAimBase = state.aimAngle;
    $('fine-aim-slider').value = 0;
    broadcastAimThrottled();
  }
});

window.addEventListener('pointerup', () => {
  draggingCanvas = false;
});

// Power Track vertical drag
const powerTrack = $('power-track');
let draggingPower = false;

function updatePowerFromClientY(clientY) {
  const rect = powerTrack.getBoundingClientRect();
  const ratio = 1 - Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  state.power = Math.max(0.08, ratio);
  const pct = Math.round(state.power * 100);
  $('power-pct').textContent = `${pct}%`;
  $('power-fill').style.height = `${pct}%`;
  $('power-thumb').style.bottom = `${pct}%`;
  broadcastAimThrottled();
}

powerTrack.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  draggingPower = true;
  powerTrack.setPointerCapture(e.pointerId);
  updatePowerFromClientY(e.clientY);
});
powerTrack.addEventListener('pointermove', (e) => {
  if (!draggingPower) return;
  updatePowerFromClientY(e.clientY);
});
powerTrack.addEventListener('pointerup', () => { draggingPower = false; });

// Spin Ball Selector (Tap to expand into high-precision 220px cue ball!)
const spinBall = $('spin-ball');
const spinDot = $('spin-dot');
const spinBallLarge = $('spin-ball-large');
const spinDotLarge = $('spin-dot-large');
const spinReadout = $('spin-readout');
const modalSpin = $('modal-spin');
let draggingSpinLarge = false;

function formatSpinReadout(sx, sy) {
  const parts = [];
  const pctY = Math.round(Math.abs(sy) * 100);
  const pctX = Math.round(Math.abs(sx) * 100);
  if (pctY >= 10) {
    parts.push(sy > 0 ? `ฟอลโลว์ตามลูก ${pctY}%` : `สกรูถอยหลัง ${pctY}%`);
  }
  if (pctX >= 10) {
    parts.push(sx > 0 ? `ไซด์ขวา ${pctX}%` : `ไซด์ซ้าย ${pctX}%`);
  }
  return parts.length ? parts.join(' • ') : 'แทงกลางลูก (Stun)';
}

function setSpinValues(dx, dy) {
  const dist = Math.hypot(dx, dy);
  if (dist > 1) { dx /= dist; dy /= dist; }
  state.spinX = dx;
  state.spinY = -dy;
  const leftPct = `${50 + dx * 39}%`;
  const topPct = `${50 + dy * 39}%`;
  spinDot.style.left = leftPct;
  spinDot.style.top = topPct;
  spinDotLarge.style.left = leftPct;
  spinDotLarge.style.top = topPct;
  spinReadout.textContent = formatSpinReadout(state.spinX, state.spinY);
}

function updateSpinFromElement(el, clientX, clientY) {
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const r = rect.width * 0.39;
  setSpinValues((clientX - cx) / r, (clientY - cy) / r);
}

// Tapping the small HUD spin ball expands the large high-precision cue ball modal
$('spin-widget-trigger').addEventListener('click', (e) => {
  if (e.target.id === 'btn-spin-reset') return;
  e.stopPropagation();
  modalSpin.classList.remove('hidden');
});

spinBallLarge.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  draggingSpinLarge = true;
  spinBallLarge.setPointerCapture(e.pointerId);
  updateSpinFromElement(spinBallLarge, e.clientX, e.clientY);
});
spinBallLarge.addEventListener('pointermove', (e) => {
  if (!draggingSpinLarge) return;
  updateSpinFromElement(spinBallLarge, e.clientX, e.clientY);
});
spinBallLarge.addEventListener('pointerup', () => { draggingSpinLarge = false; });

$('btn-spin-reset').addEventListener('click', (e) => {
  e.stopPropagation();
  setSpinValues(0, 0);
});
$('btn-spin-modal-reset').addEventListener('click', () => setSpinValues(0, 0));
$('btn-spin-modal-done').addEventListener('click', () => modalSpin.classList.add('hidden'));
modalSpin.addEventListener('click', (e) => {
  if (e.target === modalSpin) modalSpin.classList.add('hidden');
});

$('fine-aim-slider').addEventListener('input', (e) => {
  if (!isLocalPlayersTurn()) return;
  const deg = parseFloat(e.target.value);
  state.aimAngle = state.fineAimBase + (deg * Math.PI) / 180;
  broadcastAimThrottled();
});

$('btn-aim-lock').addEventListener('click', () => {
  state.aimLocked = !state.aimLocked;
  $('btn-aim-lock').classList.toggle('locked', state.aimLocked);
  $('btn-aim-lock').textContent = state.aimLocked ? '🔒' : '🔓';
});

// =========================================================
// UI Button Bindings
// =========================================================
document.querySelectorAll('#mode-selector .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.mode = btn.dataset.mode;
    syncSelectorButtons('#mode-selector .seg-btn', 'mode', state.mode);
    $('bot-options').classList.toggle('hidden', state.mode !== 'bot');
    $('online-options').classList.toggle('hidden', state.mode !== 'online');
    $('btn-create-start').textContent =
      state.mode === 'online' ? '▶ สร้างห้อง 2 เครื่อง & วางโต๊ะ AR' : '▶ ตั้งวางโต๊ะ AR & เริ่มเกม';
  });
});

document.querySelectorAll('#bot-diff-selector .mini-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.botDiff = btn.dataset.diff;
    syncSelectorButtons('#bot-diff-selector .mini-pill', 'diff', state.botDiff);
  });
});

document.querySelectorAll('#red-selector .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.redCount = parseInt(btn.dataset.reds, 10);
    syncSelectorButtons('#red-selector .seg-btn', 'reds', state.redCount);
    state.balls = createInitialBalls(state.sizeKey, state.redCount);
    scene3D.syncBalls(state.balls);
  });
});

document.querySelectorAll('#aimguide-selector .seg-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.aimGuide = btn.dataset.guide === 'on';
    syncSelectorButtons('#aimguide-selector .seg-btn', 'guide', btn.dataset.guide);
    if (state.mode === 'online' && net.role === 'host' && net.connected) {
      net.send('ROOM_CONFIG', {
        sizeKey: state.sizeKey,
        themeKey: state.themeKey,
        redCount: state.redCount,
        aimGuide: state.aimGuide,
      });
    }
  });
});

document.querySelectorAll('#style-selector .style-card, #cal-style-selector .mini-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyTheme(btn.dataset.theme);
    if (state.mode === 'online' && net.role === 'host' && net.connected) {
      net.send('ROOM_CONFIG', {
        sizeKey: state.sizeKey,
        themeKey: state.themeKey,
        redCount: state.redCount,
        aimGuide: state.aimGuide,
      });
    }
  });
});

document.querySelectorAll('#size-selector .seg-btn, #cal-size-selector .mini-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    if (state.mode === 'online' && net.role === 'guest') {
      showToast('ขนาดโต๊ะถูกควบคุมโดยเครื่อง Host เพื่อให้ตรงกันทั้ง 2 เครื่อง');
      return;
    }
    applySize(btn.dataset.size);
    if (state.mode === 'online' && net.role === 'host' && net.connected) {
      net.send('ROOM_CONFIG', {
        sizeKey: state.sizeKey,
        themeKey: state.themeKey,
        redCount: state.redCount,
        aimGuide: state.aimGuide,
      });
    }
  });
});

$('cal-dist-slider').addEventListener('input', (e) => {
  const val = parseFloat(e.target.value);
  $('cal-dist-val').textContent = `${val.toFixed(1)}ม.`;
  scene3D.sharedAnchor.distance = val;
});

$('btn-setup-cam').addEventListener('click', toggleARCamera);
$('btn-cal-cam').addEventListener('click', toggleARCamera);
$('btn-hud-ar').addEventListener('click', toggleARCamera);

$('btn-sync-anchor').addEventListener('click', () => {
  if (net.role === 'host') {
    lockAnchorAsHost();
  } else {
    syncAnchorAsGuest();
  }
});

$('input-ar-server')?.addEventListener('change', (e) => {
  state.arServerUrl = saveServerUrl(e.target.value);
  e.target.value = state.arServerUrl;
  updateCalibrationAnchorUI();
});

$('btn-test-server')?.addEventListener('click', async () => {
  const raw = $('input-ar-server')?.value || '';
  const url = saveServerUrl(raw);
  state.arServerUrl = url;
  const statusEl = $('ar-server-status');
  if (!url) {
    statusEl.textContent = 'กรุณาวางลิงก์ https://xxxx.trycloudflare.com จากคอมก่อน';
    return;
  }
  statusEl.textContent = '⏳ กำลังทดสอบการเชื่อมต่อ AR Server...';
  try {
    const info = await checkServerHealth(url);
    statusEl.textContent = `✅ เชื่อมต่อสำเร็จ (${info.engine || 'AR Server'})`;
    showToast('☁️ เชื่อมต่อ AR Visual Server สำเร็จ!', 2600);
  } catch (err) {
    statusEl.textContent = `❌ เชื่อมต่อไม่ได้: ${err.message}`;
    showToast('เชื่อมต่อ AR Server ไม่ได้ ตรวจดูว่าคอมเปิด start_windows.bat และ cloudflared อยู่', 3800);
  }
  updateCalibrationAnchorUI();
});

$('btn-cloud-anchor')?.addEventListener('click', async () => {
  // MUST request iOS/iPadOS Motion permission FIRST inside synchronous user tap gesture!
  await ensureOrientationPermission();
  if (!state.arServerUrl) {
    showToast('ยังไม่ได้ใส่ลิงก์ AR Server ในหน้าตั้งค่า');
    return;
  }
  if (!scene3D.arActive) {
    const ok = await scene3D.startCameraPassthrough();
    updateARButtons(ok);
    if (!ok) {
      showToast('ต้องเปิดกล้อง AR ก่อนเพื่อถ่ายภาพห้องส่งให้ AR Server', 3200);
      return;
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  const frameB64 = captureCameraFrame(videoEl, 640);
  if (!frameB64) {
    showToast('ยังไม่สามารถจับภาพจากกล้องได้ ลองรอ 1 วินาทีแล้วกดใหม่');
    return;
  }

  const btn = $('btn-cloud-anchor');
  btn.disabled = true;
  const camPose = scene3D.getCameraWorldPose();

  try {
    if (net.role === 'host') {
      btn.textContent = '⏳ กำลังส่งภาพห้อง...';
      const distance = parseFloat($('cal-dist-slider').value) || 2.3;
      const anchor = {
        headingDeg: state.compassHeading ?? 0,
        rotY: scene3D.tablePose.rotY,
        distance,
        sizeKey: state.sizeKey,
        themeKey: state.themeKey,
        redCount: state.redCount,
      };
      const res = await registerHostVisualAnchor(state.arServerUrl, {
        room_code: net.roomCode || 'SOLO',
        image_b64: frameB64,
        fov_deg: camPose.fov_deg,
        table_pose: anchor,
        camera_pose: camPose,
      });
      if (!res.ok) {
        showToast(res.message || 'บันทึกภาพห้องไม่สำเร็จ', 3800);
      } else {
        scene3D.applySharedAnchor(anchor);
        state.hostAnchorLocked = true;
        state.cloudAnchorRegistered = true;
        if (net.connected) {
          net.send('ANCHOR_LOCK', anchor);
          net.send('CLOUD_ANCHOR_READY', {
            arServerUrl: state.arServerUrl,
            keypoints: res.keypoints_count,
          });
        }
        showToast(`☁️ บันทึกภาพห้องสำเร็จ (${res.keypoints_count} จุด, ${res.elapsed_ms}ms) — ให้เพื่อนกดซิงก์ได้เลย!`, 3600);
      }
    } else {
      btn.textContent = '⏳ กำลังจับคู่ภาพห้อง...';
      const res = await localizeGuestVisualAnchor(state.arServerUrl, {
        room_code: net.roomCode,
        image_b64: frameB64,
        fov_deg: camPose.fov_deg,
        camera_pose: camPose,
      });
      if (!res.ok || !res.matched) {
        showToast(res.message || 'จับคู่ภาพห้องยังไม่สำเร็จ ลองส่องมุมเดียวกับหัวห้องแล้วกดใหม่', 4000);
      } else {
        scene3D.applyVisualAnchorResult(res);
        state.hostAnchorLocked = true;
        state.guestAnchorSynced = true;
        if (net.connected) {
          net.send('ANCHOR_SYNCED', { via: 'visual-server', inliers: res.inliers });
        }
        showToast(`🔒 ซิงก์ภาพห้องสำเร็จ! (${res.inliers} จุดตรงกัน, แม่นยำ ${Math.round(res.confidence * 100)}%)`, 3800);
      }
    }
  } catch (err) {
    showToast(`AR Server Error: ${err.message}`, 3800);
  } finally {
    btn.disabled = false;
    updateCalibrationAnchorUI();
  }
});

$('btn-create-start').addEventListener('click', async () => {
  sound.unlock();
  await ensureOrientationPermission();
  state.hostAnchorLocked = false;
  state.guestAnchorSynced = false;
  scene3D.sharedAnchor.locked = false;
  setScreen('calibration');

  const xrOk = await scene3D.isWebXRSupported();
  $('btn-cal-webxr').classList.toggle('hidden', !xrOk);
  if (xrOk) {
    $('cal-instruction').textContent = 'กดปุ่ม "🥽 สแกนพื้น WebXR" ด้านบนขวา แล้วส่องพื้นห้องเพื่อให้โต๊ะปักติดพื้นจริง 100%';
  } else {
    $('cal-instruction').textContent = 'เบราว์เซอร์นี้ไม่รองรับ WebXR สแกนพื้นจริง (บน iPhone เปิดผ่านแอป WebXR Viewer หรือ Android Chrome เพื่อล็อกโต๊ะนิ่ง 100%)';
  }

  if (!scene3D.arActive && !scene3D.webXRSession) {
    const camOk = await scene3D.startCameraPassthrough();
    updateARButtons(camOk);
  }

  if (state.mode === 'online') {
    $('cal-room-pill').classList.remove('hidden');
    $('cal-player-status').textContent = 'กำลังสร้างห้อง...';
    try {
      const code = await net.createRoom();
      state.localPlayerIndex = 0;
      $('cal-room-code').textContent = code;
      $('cal-player-status').textContent = 'รอเพื่อนเข้าห้อง (1/2)';
      updateCalibrationAnchorUI();
      openQRModal();
    } catch (err) {
      $('cal-player-status').textContent = 'สร้างห้องไม่สำเร็จ';
      showToast(err.message, 3500);
    }
  } else {
    net.disconnect();
    $('cal-room-pill').classList.add('hidden');
    $('cal-player-status').textContent = `พร้อมวางโต๊ะ ${TABLE_SIZES[state.sizeKey].label}`;
    updateCalibrationAnchorUI();
  }
});

async function handleJoinRoom(code) {
  if (!code) return;
  sound.unlock();
  await ensureOrientationPermission();
  state.mode = 'online';
  state.localPlayerIndex = 1;
  state.hostAnchorLocked = false;
  state.guestAnchorSynced = false;
  scene3D.sharedAnchor.locked = false;
  setScreen('calibration');
  $('cal-room-pill').classList.remove('hidden');
  $('cal-room-code').textContent = code.toUpperCase();
  $('cal-player-status').textContent = 'กำลังเชื่อมต่อห้อง...';

  const xrOk = await scene3D.isWebXRSupported();
  $('btn-cal-webxr').classList.toggle('hidden', !xrOk);

  if (!scene3D.arActive && !scene3D.webXRSession) {
    const camOk = await scene3D.startCameraPassthrough();
    updateARButtons(camOk);
  }

  try {
    const joinedCode = await net.joinRoom(code);
    $('cal-room-code').textContent = joinedCode;
    $('cal-player-status').textContent = 'เชื่อมต่อ 2/2 เครื่องแล้ว';
    updateCalibrationAnchorUI();
  } catch (err) {
    $('cal-player-status').textContent = 'เข้าห้องไม่สำเร็จ';
    showToast(err.message, 4000);
  }
}

$('btn-join-room').addEventListener('click', () => {
  handleJoinRoom($('input-join-code').value);
});

$('btn-cal-back').addEventListener('click', () => {
  net.disconnect();
  setScreen('setup');
});

$('btn-rotate-90').addEventListener('click', () => {
  if (state.mode === 'online' && net.role === 'guest') {
    showToast('การหมุนโต๊ะถูกควบคุมโดยเครื่อง Host เพื่อให้ทิศตรงกันทั้ง 2 เครื่อง');
    return;
  }
  scene3D.tablePose.rotY += Math.PI / 2;
  scene3D.sharedAnchor.rotY = scene3D.tablePose.rotY;
  scene3D.applyTablePose();
  if (state.mode === 'online' && net.role === 'host' && net.connected && state.hostAnchorLocked) {
    net.send('ANCHOR_LOCK', {
      ...scene3D.sharedAnchor,
      sizeKey: state.sizeKey,
      themeKey: state.themeKey,
      redCount: state.redCount,
    });
  }
});

$('btn-cal-webxr').addEventListener('click', async () => {
  $('cal-player-status').textContent = 'กำลังเปิด WebXR สแกนพื้น...';
  const ok = await scene3D.startWebXR($('ui-root'), (hasHit) => {
    if (hasHit) {
      $('cal-player-status').textContent = '✅ เจอพื้นแล้ว! กดล็อกโต๊ะได้เลย';
      $('cal-instruction').textContent = 'โต๊ะวางบนพื้นจริงแล้ว! เล็งตำแหน่งที่ต้องการแล้วกด "🔒 ล็อกโต๊ะ & เริ่มเล่น"';
    }
  });
  if (ok) {
    $('cal-player-status').textContent = 'ส่องกล้องลงพื้นห้องช้าๆ...';
    $('cal-instruction').textContent = 'ส่องกล้องไปที่พื้นห้องช้าๆ จนวงกลมสีฟ้าและโต๊ะปรากฏบนพื้น แล้วกด "🔒 ล็อกโต๊ะ & เริ่มเล่น"';
    $('ar-reticle').classList.add('hidden');
    showToast('เปิด WebXR สแกนพื้นแล้ว — ส่องกล้องไปที่พื้นห้องได้เลย!', 3200);
  } else {
    $('cal-player-status').textContent = 'WebXR ไม่รองรับบนเบราว์เซอร์นี้';
    showToast('เปิด WebXR ไม่ได้ (ใช้ Android Chrome หรือแอป WebXR Viewer บน iPhone)', 3800);
  }
});

$('btn-copy-link').addEventListener('click', copyInviteLink);
$('btn-qr-copy').addEventListener('click', copyInviteLink);
$('btn-show-qr').addEventListener('click', openQRModal);
$('btn-qr-close').addEventListener('click', () => $('modal-qr').classList.add('hidden'));

$('btn-lock-play').addEventListener('click', async () => {
  const permOk = await ensureOrientationPermission();
  const distance = parseFloat($('cal-dist-slider').value) || 2.3;

  if (scene3D.webXRSession) {
    scene3D.lockWebXRTable();
    if (state.mode === 'online' && net.role === 'host') {
      state.hostAnchorLocked = true;
    }
  } else if (!scene3D.sharedAnchor.locked) {
    const headingDeg = state.compassHeading ?? 0;
    scene3D.applySharedAnchor(
      {
        headingDeg,
        rotY: scene3D.tablePose.rotY,
        distance,
      },
      false
    );
    if (state.mode === 'online' && net.role === 'host') {
      state.hostAnchorLocked = true;
    }
  }

  // Auto-register visual anchor on connected AR Server (works in Solo, Bot, Pass & 2-Device!)
  if (state.arServerUrl && scene3D.arActive && !scene3D.webXRSession && !state.cloudAnchorRegistered) {
    const isGuest = state.mode === 'online' && net.role === 'guest';
    if (!isGuest) {
      const frameB64 = captureCameraFrame(videoEl, 640);
      if (frameB64) {
        const camPose = scene3D.getCameraWorldPose();
        const roomKey = (state.mode === 'online' && net.roomCode) ? net.roomCode : 'SOLO';
        registerHostVisualAnchor(state.arServerUrl, {
          room_code: roomKey,
          image_b64: frameB64,
          fov_deg: camPose.fov_deg,
          table_pose: {
            ...scene3D.sharedAnchor,
            distance,
            sizeKey: state.sizeKey,
            themeKey: state.themeKey,
            redCount: state.redCount,
          },
          camera_pose: camPose,
        }).then((res) => {
          if (res && res.ok) {
            state.cloudAnchorRegistered = true;
            showToast(`☁️ ล็อกภาพห้อง AR Server อัตโนมัติแล้ว (${res.keypoints_count} จุด)`, 2400);
          }
        }).catch(() => {});
      }
    }
  }

  if (state.mode === 'online' && net.role === 'host' && net.connected) {
    net.send('START_MATCH', {
      ...scene3D.sharedAnchor,
      sizeKey: state.sizeKey,
      themeKey: state.themeKey,
      redCount: state.redCount,
      aimGuide: state.aimGuide,
    });
  }
  initNewFrame();
  setScreen('game');
  if (!permOk) {
    showToast('⚠️ กรุณาอนุญาตสิทธิ์ Motion & Orientation ใน Safari เพื่อให้โต๊ะล็อกนิ่งกับพื้น', 4000);
  }
});

$('btn-strike').addEventListener('click', () => {
  if (!isLocalPlayersTurn()) return;
  executeShot(state.aimAngle, state.power, state.spinX, state.spinY, false);
});

$('btn-hud-menu').addEventListener('click', () => setScreen('setup'));
$('btn-hud-cal').addEventListener('click', () => setScreen('calibration'));

$('btn-enter-aim').addEventListener('click', () => {
  if (!isLocalPlayersTurn()) return;
  setAimingMode(true);
});

$('btn-exit-aim').addEventListener('click', () => {
  setAimingMode(false);
});

$('btn-reset-walk').addEventListener('click', async () => {
  await ensureOrientationPermission();
  if (state.arServerUrl && state.cloudAnchorRegistered && scene3D.arActive && !scene3D.webXRSession) {
    const frameB64 = captureCameraFrame(videoEl, 520);
    if (frameB64) {
      try {
        const camPose = scene3D.getCameraWorldPose();
        const roomKey = (state.mode === 'online' && net.roomCode) ? net.roomCode : 'SOLO';
        const res = await localizeGuestVisualAnchor(state.arServerUrl, {
          room_code: roomKey,
          image_b64: frameB64,
          fov_deg: camPose.fov_deg,
          camera_pose: camPose,
        });
        if (res && res.ok && res.matched) {
          scene3D.applyVisualAnchorResult(res, false);
          showToast(`🔒 รีล็อกตำแหน่งจาก AR Server แล้ว (${res.inliers} จุด)`, 2200);
          return;
        }
      } catch {
        // Fall back to gyro snap below
      }
    }
  }
  scene3D.resetWalkPosition();
  if (!scene3D.deviceOrient.hasGyro) {
    showToast('⚠️ ยังไม่ได้รับค่าเซนเซอร์ไจโร — เปิดผ่าน HTTPS และอนุญาต Motion ใน Safari', 3600);
  } else {
    showToast('🔄 รีเซ็ตจุดยืนให้ตรงกับโต๊ะด้านหน้าแล้ว');
  }
});

let isMuted = false;
$('btn-hud-mute').addEventListener('click', () => {
  isMuted = !isMuted;
  sound.setMuted(isMuted);
  $('btn-hud-mute').textContent = isMuted ? '🔇' : '🔊';
});

$('btn-rematch').addEventListener('click', () => {
  if (state.mode === 'online' && net.connected) {
    net.send('REMATCH', {});
  }
  initNewFrame();
});

$('btn-back-lobby').addEventListener('click', () => {
  $('modal-frame-over').classList.add('hidden');
  setScreen('setup');
});

// =========================================================
// Continuous Live Visual Relocalization (Windows AR Server)
// =========================================================
let visualTrackInFlight = false;
let lastVisualTrackTime = 0;

function runLiveVisualTrackingTick(now) {
  if (visualTrackInFlight || now - lastVisualTrackTime < 750) return;
  if (state.screen !== 'game' || scene3D.cameraMode !== 'world-lock') return;
  if (!scene3D.arActive || scene3D.webXRSession) return;
  if (!state.arServerUrl || !state.cloudAnchorRegistered) return;
  if (!scene3D.deviceOrient.hasGyro) return;

  const frameB64 = captureCameraFrame(videoEl, 480);
  if (!frameB64) return;

  visualTrackInFlight = true;
  lastVisualTrackTime = now;
  const camPose = scene3D.getCameraWorldPose();
  const roomKey = (state.mode === 'online' && net.roomCode) ? net.roomCode : 'SOLO';

  localizeGuestVisualAnchor(state.arServerUrl, {
    room_code: roomKey,
    image_b64: frameB64,
    fov_deg: camPose.fov_deg,
    camera_pose: camPose,
  })
    .then((res) => {
      if (res && res.ok && res.matched && res.inliers >= 16 && res.confidence >= 0.35) {
        scene3D.applyVisualAnchorResult(res, true);
      }
    })
    .catch(() => {})
    .finally(() => {
      visualTrackInFlight = false;
    });
}

// =========================================================
// Main Render & Physics Loop
// =========================================================
let lastTime = performance.now();
let shotElapsed = 0;

scene3D.renderer.setAnimationLoop((timestamp, frame) => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  runLiveVisualTrackingTick(now);

  if (frame) {
    scene3D.updateWebXR(frame);
  }

  if (state.screen === 'setup' && !draggingCanvas) {
    scene3D.orbitYaw += dt * 0.14;
  }

  if (state.isMoving) {
    shotElapsed += dt;
    const stillMoving = shotElapsed < 22 && physics.step(state.balls, dt);
    if (!stillMoving) {
      for (const b of state.balls) { b.vx = 0; b.vz = 0; b.wx = 0; b.wy = 0; b.wz = 0; }
      scene3D.syncBalls(state.balls, dt);
      onBallsStopped();
    } else {
      scene3D.syncBalls(state.balls, dt);
    }
  } else if (scene3D.droppingBalls.size > 0) {
    // Continue gravity pocket-drop animation even after remaining balls halt
    scene3D.syncBalls(state.balls, dt);
  }

  // Show cue stick during aiming mode or opponent's turn in 2-Device AR
  const showCue =
    state.screen === 'game' &&
    !state.isMoving &&
    !rules.frameOver &&
    (state.isAiming || (state.mode === 'online' && !isLocalPlayersTurn()));
  const guideData = showCue && state.aimGuide ? physics.computeAimGuide(state.balls, state.aimAngle) : null;
  scene3D.updateAimAndCue(state.balls, state.aimAngle, state.power, guideData, showCue, state.spinX, state.spinY);

  scene3D.updateCamera(state.balls, state.aimAngle, dt);
  scene3D.render();
});

// =========================================================
// Lock Mobile Viewport (Prevent iOS/Android Double-Tap & Pinch Zoom)
// =========================================================
['gesturestart', 'gesturechange', 'gestureend'].forEach((evt) => {
  document.addEventListener(evt, (e) => e.preventDefault(), { passive: false });
});
document.addEventListener(
  'touchmove',
  (e) => {
    if (e.touches && e.touches.length > 1) e.preventDefault();
  },
  { passive: false }
);
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false });

// Prevent iOS/iPadOS long-press text selection ("Copy / Translate / Share...") during aiming
const isEditableEl = (el) => el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
document.addEventListener('selectstart', (e) => {
  if (!isEditableEl(e.target)) e.preventDefault();
});
document.addEventListener('contextmenu', (e) => {
  if (!isEditableEl(e.target)) e.preventDefault();
});
canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });

// =========================================================
// Boot
// =========================================================
applyTheme(state.themeKey);
applySize(state.sizeKey);
state.balls = createInitialBalls(state.sizeKey, state.redCount);
scene3D.syncBalls(state.balls);
if (state.arServerUrl && $('input-ar-server')) {
  $('input-ar-server').value = state.arServerUrl;
}
setScreen('setup');

const urlJoin = new URLSearchParams(window.location.search).get('join');
if (urlJoin) {
  $('input-join-code').value = urlJoin;
  setTimeout(() => handleJoinRoom(urlJoin), 500);
}
