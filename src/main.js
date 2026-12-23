import { TABLE_SIZES, TABLE_THEMES, createInitialBalls } from './constants.js';
import { SnookerPhysics } from './physics.js';
import { SnookerRules } from './rules.js';
import { computeBotShot } from './bot.js';
import { SnookerScene } from './scene.js';
import { NetworkManager } from './network.js';
import { sound } from './audio.js';

// =========================================================
// Application State
// =========================================================
const state = {
  screen: 'setup', // 'setup' | 'calibration' | 'game'
  mode: 'bot',     // 'bot' | 'online' | 'pass'
  botDiff: 'medium',
  redCount: 15,
  themeKey: 'mahogany',
  sizeKey: '12ft',

  // Gameplay controls
  aimAngle: 0,
  fineAimBase: 0,
  aimLocked: false,
  power: 0.55,
  spinX: 0,
  spinY: 0,
  gyroEnabled: false,
  gyroBaseAlpha: null,
  gyroBaseBeta: null,

  // Runtime
  balls: [],
  isMoving: false,
  botThinking: false,
  localPlayerIndex: 0, // 0 for host / player1, 1 for guest
};

// Core engines
const canvas = document.getElementById('game-canvas');
const videoEl = document.getElementById('ar-camera-video');
const scene3D = new SnookerScene(canvas, videoEl);
const physics = new SnookerPhysics(state.sizeKey);
let rules = new SnookerRules({ mode: state.mode, redCount: state.redCount, sizeKey: state.sizeKey });
const net = new NetworkManager();

// =========================================================
// Helpers & UI Sync
// =========================================================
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

function setScreen(name) {
  state.screen = name;
  ['setup', 'calibration', 'game'].forEach((s) => {
    $(`screen-${s}`).classList.toggle('active', s === name);
  });

  if (name === 'setup') {
    scene3D.cameraMode = 'orbit';
    scene3D.setCalibrationVisible(false);
  } else if (name === 'calibration') {
    scene3D.cameraMode = 'calibration';
    scene3D.setCalibrationVisible(true);
  } else {
    scene3D.cameraMode = 'cue';
    scene3D.setCalibrationVisible(false);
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
  return true; // pass & play
}

function updateHUD() {
  const spec = TABLE_SIZES[state.sizeKey];
  $('p0-name').textContent = rules.players[0].name;
  $('p1-name').textContent = rules.players[1].name;
  $('p0-score').textContent = rules.players[0].score;
  $('p1-score').textContent = rules.players[1].score;
  $('p0-box').classList.toggle('active', rules.currentPlayer === 0);
  $('p1-box').classList.toggle('active', rules.currentPlayer === 1);

  $('hud-match-meta').textContent = `${state.redCount}-RED • ${spec.shortLabel}`;
  $('hud-break').textContent = rules.currentBreak;
  $('hud-target-text').textContent = `เป้าหมาย: ${rules.getTargetLabel()}`;
  $('hud-reds-left').textContent = `แดงเหลือ ${rules.getRemainingReds(state.balls)}`;

  const canShoot = isLocalPlayersTurn();
  $('btn-strike').disabled = !canShoot;

  if (net.roomCode && state.mode === 'online') {
    $('hud-room-badge').textContent = net.roomCode;
    $('hud-room-badge').classList.remove('hidden');
  } else {
    $('hud-room-badge').classList.add('hidden');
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
  $('fine-aim-slider').value = 0;

  physics.setTableSize(state.sizeKey);
  scene3D.syncBalls(state.balls);
  $('modal-frame-over').classList.add('hidden');
  updateHUD();
  showToast(rules.lastMessage);
}

function executeShot(angle, power, spinX, spinY, fromRemote = false) {
  if (state.isMoving) return;

  // Broadcast to opponent in 2-Device Online AR mode
  if (state.mode === 'online' && !fromRemote && net.connected) {
    net.send('SHOT', { angle, power, spinX, spinY });
  }

  scene3D.cueStrikeAnim = 1;
  setTimeout(() => {
    scene3D.cueStrikeAnim = 0;
    physics.strikeCueBall(state.balls, angle, power, spinX, spinY);
    state.isMoving = true;
    updateHUD();
  }, 110);
}

function onBallsStopped() {
  state.isMoving = false;

  // In online mode, Host is authoritative for rules & ball sync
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

  // Trigger Bot turn if VS Bot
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
// AR Camera, WebXR & Gyroscope
// =========================================================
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

async function toggleGyroscope() {
  if (state.gyroEnabled) {
    state.gyroEnabled = false;
    scene3D.gyroOffsetYaw = 0;
    scene3D.gyroOffsetPitch = 0;
    $('btn-hud-gyro').classList.remove('active-on');
    showToast('ปิดการเล็งด้วย Gyroscope');
    return;
  }

  // iOS 13+ requires explicit user-gesture permission
  if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
    try {
      const res = await DeviceOrientationEvent.requestPermission();
      if (res !== 'granted') {
        showToast('ไม่ได้รับอนุญาตให้ใช้เซ็นเซอร์ Gyroscope');
        return;
      }
    } catch {
      showToast('Gyroscope ใช้งานได้เฉพาะบน HTTPS');
      return;
    }
  }

  state.gyroEnabled = true;
  state.gyroBaseAlpha = null;
  state.gyroBaseBeta = null;
  $('btn-hud-gyro').classList.add('active-on');
  showToast('เปิด Gyroscope แล้ว — ขยับมือถือช่วยเล็งได้เลย');
}

window.addEventListener('deviceorientation', (e) => {
  if (!state.gyroEnabled || e.alpha == null || e.beta == null) return;
  if (state.gyroBaseAlpha === null) {
    state.gyroBaseAlpha = e.alpha;
    state.gyroBaseBeta = e.beta;
    return;
  }

  let dAlpha = e.alpha - state.gyroBaseAlpha;
  if (dAlpha > 180) dAlpha -= 360;
  if (dAlpha < -180) dAlpha += 360;
  const dBeta = e.beta - state.gyroBaseBeta;

  if (state.screen === 'game' && isLocalPlayersTurn() && !state.aimLocked) {
    // Gentle gyro fine-aim assist
    state.aimAngle -= (dAlpha * Math.PI) / 180 * 0.08;
    state.gyroBaseAlpha = e.alpha;
  }
  scene3D.gyroOffsetPitch = Math.max(-0.25, Math.min(0.25, (dBeta * Math.PI) / 180 * 0.35));
});

// =========================================================
// Network (2 Devices AR via PeerJS)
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
    });
  } else {
    state.localPlayerIndex = 1;
  }
});

net.on('ROOM_CONFIG', (cfg) => {
  state.mode = 'online';
  state.redCount = cfg.redCount;
  applySize(cfg.sizeKey);
  applyTheme(cfg.themeKey);
  showToast(`ซิงก์โต๊ะ ${TABLE_SIZES[cfg.sizeKey].label} (${cfg.redCount} แดง) จาก Host แล้ว`);
});

net.on('START_MATCH', () => {
  initNewFrame();
  setScreen('game');
});

net.on('SHOT', ({ angle, power, spinX, spinY }) => {
  state.aimAngle = angle;
  executeShot(angle, power, spinX, spinY, true);
});

net.on('SYNC_STATE', ({ balls, rules: rulesState }) => {
  for (const bData of balls) {
    const localBall = state.balls.find((b) => b.id === bData.id);
    if (localBall) {
      localBall.x = bData.x;
      localBall.z = bData.z;
      localBall.vx = 0;
      localBall.vz = 0;
      localBall.potted = bData.potted;
    }
  }
  rules.importState(rulesState);
  scene3D.syncBalls(state.balls);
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
// Pointer / Touch Controls on 3D Canvas, Power Bar & Spin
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

  if (state.screen === 'setup' || state.screen === 'calibration' || scene3D.cameraMode === 'orbit') {
    scene3D.orbitYaw -= dx * 0.0065;
    scene3D.orbitPitch = Math.max(0.18, Math.min(1.25, scene3D.orbitPitch + dy * 0.0045));
  } else if (state.screen === 'game' && isLocalPlayersTurn() && !state.aimLocked) {
    state.aimAngle += dx * 0.0045;
    state.fineAimBase = state.aimAngle;
    $('fine-aim-slider').value = 0;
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
powerTrack.addEventListener('pointerup', () => {
  draggingPower = false;
});

// Spin Ball Selector
const spinBall = $('spin-ball');
const spinDot = $('spin-dot');
let draggingSpin = false;

function updateSpinFromPointer(clientX, clientY) {
  const rect = spinBall.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const r = rect.width / 2 - 8;
  let dx = (clientX - cx) / r;
  let dy = (clientY - cy) / r;
  const dist = Math.hypot(dx, dy);
  if (dist > 1) {
    dx /= dist;
    dy /= dist;
  }
  state.spinX = dx;
  state.spinY = -dy; // Up = Top Spin (+1), Down = Back Spin (-1)
  spinDot.style.left = `${50 + dx * 38}%`;
  spinDot.style.top = `${50 + dy * 38}%`;
}

spinBall.addEventListener('pointerdown', (e) => {
  e.stopPropagation();
  draggingSpin = true;
  spinBall.setPointerCapture(e.pointerId);
  updateSpinFromPointer(e.clientX, e.clientY);
});
spinBall.addEventListener('pointermove', (e) => {
  if (!draggingSpin) return;
  updateSpinFromPointer(e.clientX, e.clientY);
});
spinBall.addEventListener('pointerup', () => {
  draggingSpin = false;
});

$('btn-spin-reset').addEventListener('click', () => {
  state.spinX = 0;
  state.spinY = 0;
  spinDot.style.left = '50%';
  spinDot.style.top = '50%';
});

// Fine Aim Slider & Aim Lock
$('fine-aim-slider').addEventListener('input', (e) => {
  if (!isLocalPlayersTurn()) return;
  const deg = parseFloat(e.target.value);
  state.aimAngle = state.fineAimBase + (deg * Math.PI) / 180;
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

document.querySelectorAll('#style-selector .style-card, #cal-style-selector .mini-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    applyTheme(btn.dataset.theme);
    if (state.mode === 'online' && net.role === 'host' && net.connected) {
      net.send('ROOM_CONFIG', { sizeKey: state.sizeKey, themeKey: state.themeKey, redCount: state.redCount });
    }
  });
});

document.querySelectorAll('#size-selector .seg-btn, #cal-size-selector .mini-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    applySize(btn.dataset.size);
    if (state.mode === 'online' && net.role === 'host' && net.connected) {
      net.send('ROOM_CONFIG', { sizeKey: state.sizeKey, themeKey: state.themeKey, redCount: state.redCount });
    }
  });
});

$('btn-setup-cam').addEventListener('click', toggleARCamera);
$('btn-cal-cam').addEventListener('click', toggleARCamera);
$('btn-hud-ar').addEventListener('click', toggleARCamera);
$('btn-hud-gyro').addEventListener('click', toggleGyroscope);

// Create Room / Go to AR Calibration
$('btn-create-start').addEventListener('click', async () => {
  sound.unlock();
  setScreen('calibration');

  // Auto-check WebXR availability
  const xrOk = await scene3D.isWebXRSupported();
  $('btn-cal-webxr').classList.toggle('hidden', !xrOk);

  // Try starting rear camera passthrough automatically if not already active
  if (!scene3D.arActive) {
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
      openQRModal();
    } catch (err) {
      $('cal-player-status').textContent = 'สร้างห้องไม่สำเร็จ';
      showToast(err.message, 3500);
    }
  } else {
    net.disconnect();
    $('cal-room-pill').classList.add('hidden');
    $('cal-player-status').textContent = `พร้อมวางโต๊ะ ${TABLE_SIZES[state.sizeKey].label}`;
  }
});

// Join Existing Room
async function handleJoinRoom(code) {
  if (!code) return;
  sound.unlock();
  state.mode = 'online';
  setScreen('calibration');
  $('cal-room-pill').classList.remove('hidden');
  $('cal-room-code').textContent = code.toUpperCase();
  $('cal-player-status').textContent = 'กำลังเชื่อมต่อห้อง...';

  if (!scene3D.arActive) {
    const camOk = await scene3D.startCameraPassthrough();
    updateARButtons(camOk);
  }

  try {
    const joinedCode = await net.joinRoom(code);
    $('cal-room-code').textContent = joinedCode;
    $('cal-player-status').textContent = 'เชื่อมต่อ 2/2 เครื่องแล้ว';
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
  scene3D.tablePose.rotY += Math.PI / 2;
  scene3D.applyTablePose();
});

$('btn-cal-webxr').addEventListener('click', async () => {
  const ok = await scene3D.startWebXR($('ui-root'));
  if (!ok) showToast('อุปกรณ์นี้ไม่รองรับ WebXR (ใช้โหมดกล้อง AR ปกติแทนได้)');
});

$('btn-copy-link').addEventListener('click', copyInviteLink);
$('btn-qr-copy').addEventListener('click', copyInviteLink);
$('btn-show-qr').addEventListener('click', openQRModal);
$('btn-qr-close').addEventListener('click', () => $('modal-qr').classList.add('hidden'));

$('btn-lock-play').addEventListener('click', () => {
  if (state.mode === 'online' && net.role === 'host' && net.connected) {
    net.send('START_MATCH', {});
  }
  initNewFrame();
  setScreen('game');
});

// In-Game HUD buttons
$('btn-strike').addEventListener('click', () => {
  if (!isLocalPlayersTurn()) return;
  executeShot(state.aimAngle, state.power, state.spinX, state.spinY, false);
});

$('btn-hud-menu').addEventListener('click', () => {
  setScreen('setup');
});

$('btn-hud-cal').addEventListener('click', () => {
  setScreen('calibration');
});

const CAM_VIEWS = [
  { key: 'cue', label: '👁 มุมแทง' },
  { key: 'top', label: '👁 มุมสูง' },
  { key: 'orbit', label: '👁 เดินรอบโต๊ะ' },
];
let camViewIdx = 0;

$('btn-hud-camview').addEventListener('click', () => {
  camViewIdx = (camViewIdx + 1) % CAM_VIEWS.length;
  scene3D.cameraMode = CAM_VIEWS[camViewIdx].key;
  $('btn-hud-camview').textContent = CAM_VIEWS[camViewIdx].label;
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
// Main Render & Physics Loop
// =========================================================
let lastTime = performance.now();

scene3D.renderer.setAnimationLoop(() => {
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastTime) / 1000);
  lastTime = now;

  // Gentle showcase rotation on Setup screen
  if (state.screen === 'setup' && !draggingCanvas) {
    scene3D.orbitYaw += dt * 0.14;
  }

  if (state.isMoving) {
    const stillMoving = physics.step(state.balls, dt);
    scene3D.syncBalls(state.balls, dt);
    if (!stillMoving) {
      onBallsStopped();
    }
  }

  const showAim = state.screen === 'game' && !state.isMoving && !rules.frameOver && isLocalPlayersTurn();
  const guideData = showAim ? physics.computeAimGuide(state.balls, state.aimAngle) : null;
  scene3D.updateAimAndCue(state.balls, state.aimAngle, state.power, guideData, showAim);

  scene3D.updateCamera(state.balls, state.aimAngle, dt);
  scene3D.render();
});

// =========================================================
// Boot
// =========================================================
applyTheme(state.themeKey);
applySize(state.sizeKey);
state.balls = createInitialBalls(state.sizeKey, state.redCount);
scene3D.syncBalls(state.balls);
setScreen('setup');

// Auto-join if opened via invite link (?join=SNK-XXXX)
const urlJoin = new URLSearchParams(window.location.search).get('join');
if (urlJoin) {
  $('input-join-code').value = urlJoin;
  setTimeout(() => handleJoinRoom(urlJoin), 500);
}
