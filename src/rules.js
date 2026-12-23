import { BALL_RADIUS, COLOR_BALLS, getTableGeometry } from './constants.js';

const COLOR_SEQUENCE = COLOR_BALLS.map((c) => c.id); // yellow -> green -> brown -> blue -> pink -> black

const COLOR_THAI_NAMES = {
  yellow: 'เหลือง',
  green: 'เขียว',
  brown: 'น้ำตาล',
  blue: 'น้ำเงิน',
  pink: 'ชมพู',
  black: 'ดำ',
};

export class SnookerRules {
  constructor({ mode = 'bot', redCount = 15, sizeKey = '12ft', playerNames = ['Player 1', 'Bot'] } = {}) {
    this.mode = mode;
    this.redCount = redCount;
    this.sizeKey = sizeKey;
    this.players = [
      { name: playerNames[0] || 'Player 1', score: 0, highBreak: 0 },
      { name: playerNames[1] || (mode === 'bot' ? 'Bot' : 'Player 2'), score: 0, highBreak: 0 },
    ];
    this.currentPlayer = 0; // 0 or 1
    this.currentBreak = 0;
    this.targetPhase = 'red'; // 'red' | 'color' | 'clearance'
    this.clearanceIndex = 0; // 0=yellow, 1=green, 2=brown, 3=blue, 4=pink, 5=black
    this.frameNumber = 1;
    this.frameOver = false;
    this.winner = null;
    this.ballInHand = false;
    this.lastMessage = 'เริ่มเฟรม! แทงลูกแดงก่อน';
  }

  getRemainingReds(balls) {
    return balls.filter((b) => b.type === 'red' && !b.potted).length;
  }

  /**
   * Returns valid target ball IDs for the current phase.
   * includePottedIds is passed during post-shot evaluation so balls potted
   * during THIS shot are still recognized as valid targets that were on the table.
   */
  getRequiredTargetIds(balls, includePottedIds = []) {
    const wasOnTable = (b) => !b.potted || includePottedIds.includes(b.id);

    if (this.targetPhase === 'red') {
      return balls.filter((b) => b.type === 'red' && wasOnTable(b)).map((b) => b.id);
    }
    if (this.targetPhase === 'color') {
      return balls.filter((b) => b.type === 'color' && wasOnTable(b)).map((b) => b.id);
    }
    // clearance: strictly Yellow -> Green -> Brown -> Blue -> Pink -> Black
    const nextColorId = COLOR_SEQUENCE[this.clearanceIndex];
    return nextColorId ? [nextColorId] : [];
  }

  getTargetLabel() {
    if (this.frameOver) return 'จบเฟรม';
    if (this.targetPhase === 'red') return 'ลูกแดง (1 แต้ม)';
    if (this.targetPhase === 'color') return 'ลูกสีใดก็ได้ (2–7 แต้ม)';
    const id = COLOR_SEQUENCE[this.clearanceIndex];
    const info = COLOR_BALLS.find((c) => c.id === id);
    const thName = COLOR_THAI_NAMES[id] || info?.name || '';
    return info ? `เก็บสี: ${thName} (${info.points} แต้ม)` : 'จบเฟรม';
  }

  /**
   * Finds a free spot on the table to respot a color ball.
   */
  respotColorBall(ball, balls) {
    const geom = getTableGeometry(this.sizeKey);
    const candidates = [
      ball.spot,
      geom.spots.black,
      geom.spots.pink,
      geom.spots.blue,
      geom.spots.brown,
      geom.spots.green,
      geom.spots.yellow,
    ];

    const isFree = (x, z) => {
      for (const other of balls) {
        if (other.id === ball.id || other.potted) continue;
        const dx = other.x - x;
        const dz = other.z - z;
        if (dx * dx + dz * dz < (BALL_RADIUS * 2.15) ** 2) return false;
      }
      return true;
    };

    const placeAt = (x, z) => {
      ball.x = x;
      ball.z = z;
      ball.vx = 0;
      ball.vz = 0;
      ball.wx = 0;
      ball.wy = 0;
      ball.wz = 0;
      ball.potted = false;
    };

    for (const pt of candidates) {
      if (pt && isFree(pt.x, pt.z)) {
        placeAt(pt.x, pt.z);
        return;
      }
    }

    // Fallback: nudge along center line toward baulk
    let z = ball.spot.z;
    for (let i = 0; i < 40; i++) {
      z += BALL_RADIUS * 1.2;
      if (z > geom.halfL - BALL_RADIUS * 2) z = -geom.halfL + BALL_RADIUS * 3;
      if (isFree(0, z)) {
        placeAt(0, z);
        return;
      }
    }
  }

  placeCueBallInD(balls) {
    const geom = getTableGeometry(this.sizeKey);
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue) return;

    const offsets = [
      { x: geom.dRadius * 0.4, z: geom.baulkZ + geom.dRadius * 0.45 },
      { x: -geom.dRadius * 0.4, z: geom.baulkZ + geom.dRadius * 0.45 },
      { x: 0, z: geom.baulkZ + geom.dRadius * 0.6 },
      { x: geom.dRadius * 0.65, z: geom.baulkZ + geom.dRadius * 0.25 },
      { x: -geom.dRadius * 0.65, z: geom.baulkZ + geom.dRadius * 0.25 },
    ];

    const placeCue = (x, z) => {
      cue.x = x;
      cue.z = z;
      cue.vx = 0;
      cue.vz = 0;
      cue.wx = 0;
      cue.wy = 0;
      cue.wz = 0;
      cue.potted = false;
    };

    for (const pt of offsets) {
      const blocked = balls.some(
        (b) => !b.potted && b.id !== 'cue' && Math.hypot(b.x - pt.x, b.z - pt.z) < BALL_RADIUS * 2.2
      );
      if (!blocked) {
        placeCue(pt.x, pt.z);
        return;
      }
    }

    placeCue(0, geom.baulkZ + geom.dRadius * 0.3);
  }

  /**
   * Evaluates the outcome of a completed shot according to official Snooker rules:
   * 1. Must hit & pot a Red first (1 pt) -> unlocks Color shot (any color 2-7 pts).
   * 2. After potting a Color, respot that Color and return to Red (or Clearance if no reds remain).
   * 3. Once all Reds are gone (and the free color after last red is finished), clear Colors strictly in order:
   *    Yellow (2) -> Green (3) -> Brown (4) -> Blue (5) -> Pink (6) -> Black (7).
   */
  evaluateShot(shotEvents, balls) {
    const { firstHitId, pottedIds } = shotEvents;
    // CRITICAL: include balls potted during this shot when determining valid targets at shot start!
    const requiredIds = this.getRequiredTargetIds(balls, pottedIds);
    const pottedBalls = pottedIds.map((id) => balls.find((b) => b.id === id)).filter(Boolean);
    const cuePotted = pottedIds.includes('cue');
    const redsLeft = this.getRemainingReds(balls);

    let foul = false;
    let foulReason = '';
    let foulPoints = 4;

    // Official WPBSA Snooker minimum foul value includes the ball-on in clearance (e.g., Blue=5, Pink=6, Black=7)
    const clearanceBallOnPts =
      this.targetPhase === 'clearance'
        ? COLOR_BALLS[this.clearanceIndex]?.points || 4
        : 4;
    const hitBallObj = firstHitId ? balls.find((b) => b.id === firstHitId) : null;

    if (cuePotted) {
      foul = true;
      foulReason = 'ขาวเปลี่ยน! (In-off)';
      foulPoints = Math.max(foulPoints, clearanceBallOnPts, hitBallObj ? hitBallObj.points : 4);
    }

    if (!firstHitId) {
      foul = true;
      foulPoints = Math.max(foulPoints, clearanceBallOnPts);
      foulReason = foulReason || 'แทงไม่โดนลูกเป้าหมาย';
    } else if (!requiredIds.includes(firstHitId)) {
      const hitName = hitBallObj?.type === 'red' ? 'ลูกแดง' : (COLOR_THAI_NAMES[hitBallObj?.id] || hitBallObj?.id || '');
      foul = true;
      foulPoints = Math.max(foulPoints, clearanceBallOnPts, hitBallObj ? hitBallObj.points : 4);
      foulReason = foulReason || `แทงโดนลูกผิดเป้าหมาย (${hitName})`;
    }

    // Check illegally potted balls
    const nonCuePotted = pottedBalls.filter((b) => b.id !== 'cue');
    if (nonCuePotted.length > 0 && foul) {
      foulPoints = Math.max(foulPoints, ...nonCuePotted.map((b) => b.points));
    }
    if (this.targetPhase === 'red') {
      const wrongPotted = nonCuePotted.filter((b) => b.type !== 'red');
      if (wrongPotted.length > 0) {
        foul = true;
        foulPoints = Math.max(foulPoints, ...wrongPotted.map((b) => b.points));
        foulReason = foulReason || 'แทงลูกสีลงในรอบลูกแดง';
      }
    } else if (this.targetPhase === 'color') {
      // Must pot only the nominated color ball (the color hit first)
      const wrongPotted = nonCuePotted.filter((b) => b.type !== 'color' || b.id !== firstHitId);
      if (wrongPotted.length > 0 || nonCuePotted.length > 1) {
        foul = true;
        foulPoints = Math.max(foulPoints, ...nonCuePotted.map((b) => b.points));
        foulReason = foulReason || 'ลงลูกผิดกติกาในรอบลูกสี';
      }
    } else if (this.targetPhase === 'clearance') {
      const reqId = COLOR_SEQUENCE[this.clearanceIndex];
      const wrongPotted = nonCuePotted.filter((b) => b.id !== reqId);
      if (wrongPotted.length > 0) {
        foul = true;
        foulPoints = Math.max(foulPoints, clearanceBallOnPts, ...wrongPotted.map((b) => b.points));
        foulReason = foulReason || `ลงลูกสีผิดลำดับ (ต้องเก็บลูก${COLOR_THAI_NAMES[reqId] || reqId})`;
      }
    }

    // Respot any potted color balls if foul OR if not in clearance phase
    // (Colors potted during red/color phases ALWAYS respot, including the color after the last red!)
    for (const b of nonCuePotted) {
      if (b.type === 'color') {
        const shouldRespot = foul || this.targetPhase !== 'clearance';
        if (shouldRespot) {
          this.respotColorBall(b, balls);
        }
      }
    }

    if (cuePotted) {
      this.placeCueBallInD(balls);
      this.ballInHand = true;
    } else {
      this.ballInHand = false;
    }

    if (foul) {
      const opponent = 1 - this.currentPlayer;
      this.players[opponent].score += foulPoints;
      this.currentBreak = 0;
      this.currentPlayer = opponent;
      this.syncPhaseAfterTurnEnd(balls);
      this.lastMessage = `ฟาวล์! ${foulReason} (+${foulPoints} แต้มให้ ${this.players[opponent].name})`;
      return { foul: true, scored: 0, turnChanged: true, message: this.lastMessage };
    }

    // Legal shot — check if any valid ball was potted
    if (nonCuePotted.length > 0) {
      const pts = nonCuePotted.reduce((sum, b) => sum + b.points, 0);
      this.players[this.currentPlayer].score += pts;
      this.currentBreak += pts;
      if (this.currentBreak > this.players[this.currentPlayer].highBreak) {
        this.players[this.currentPlayer].highBreak = this.currentBreak;
      }

      if (this.targetPhase === 'red') {
        this.targetPhase = 'color';
        this.lastMessage = `ลงแดง +${pts}! เบรค ${this.currentBreak} — เลือกแทงลูกสีได้เลย`;
      } else if (this.targetPhase === 'color') {
        const colorName = COLOR_THAI_NAMES[nonCuePotted[0]?.id] || 'สี';
        if (this.getRemainingReds(balls) > 0) {
          this.targetPhase = 'red';
          this.lastMessage = `ลง${colorName} +${pts}! เบรค ${this.currentBreak} — แทงลูกแดงต่อ`;
        } else {
          this.targetPhase = 'clearance';
          this.clearanceIndex = 0;
          this.lastMessage = `ลง${colorName} +${pts}! หมดแดงแล้ว — เริ่มเก็บสีจากลูกเหลือง`;
        }
      } else if (this.targetPhase === 'clearance') {
        const colorName = COLOR_THAI_NAMES[nonCuePotted[0]?.id] || 'สี';
        this.clearanceIndex++;
        if (this.clearanceIndex >= COLOR_SEQUENCE.length) {
          this.finishFrame();
          return { foul: false, scored: pts, turnChanged: false, frameOver: true, message: this.lastMessage };
        }
        const nextId = COLOR_SEQUENCE[this.clearanceIndex];
        this.lastMessage = `เก็บ${colorName} +${pts}! เบรค ${this.currentBreak} — ต่อไปลูก${COLOR_THAI_NAMES[nextId]}`;
      }

      return { foul: false, scored: pts, turnChanged: false, message: this.lastMessage };
    }

    // No ball potted, legal safety/miss -> switch turn
    this.currentBreak = 0;
    this.currentPlayer = 1 - this.currentPlayer;
    this.syncPhaseAfterTurnEnd(balls);
    this.lastMessage = `สลับตาเป็นของ ${this.players[this.currentPlayer].name} (${this.getTargetLabel()})`;
    return { foul: false, scored: 0, turnChanged: true, message: this.lastMessage };
  }

  syncPhaseAfterTurnEnd(balls) {
    const redsLeft = this.getRemainingReds(balls);
    if (redsLeft > 0) {
      this.targetPhase = 'red';
    } else {
      this.targetPhase = 'clearance';
      // Advance clearanceIndex to first unpotted color in official order: Yellow -> Green -> Brown -> Blue -> Pink -> Black
      let idx = 0;
      while (idx < COLOR_SEQUENCE.length) {
        const b = balls.find((ball) => ball.id === COLOR_SEQUENCE[idx]);
        if (b && !b.potted) break;
        idx++;
      }
      this.clearanceIndex = idx;
      if (this.clearanceIndex >= COLOR_SEQUENCE.length) {
        this.finishFrame();
      }
    }
  }

  finishFrame() {
    this.frameOver = true;
    const p0 = this.players[0].score;
    const p1 = this.players[1].score;
    if (p0 > p1) {
      this.winner = 0;
      this.lastMessage = `${this.players[0].name} ชนะเฟรม (${p0} - ${p1})`;
    } else if (p1 > p0) {
      this.winner = 1;
      this.lastMessage = `${this.players[1].name} ชนะเฟรม (${p1} - ${p0})`;
    } else {
      this.winner = -1;
      this.lastMessage = `เสมอ (${p0} - ${p1})`;
    }
  }

  exportState() {
    return {
      players: this.players.map((p) => ({ ...p })),
      currentPlayer: this.currentPlayer,
      currentBreak: this.currentBreak,
      targetPhase: this.targetPhase,
      clearanceIndex: this.clearanceIndex,
      frameNumber: this.frameNumber,
      frameOver: this.frameOver,
      winner: this.winner,
      ballInHand: this.ballInHand,
      lastMessage: this.lastMessage,
    };
  }

  importState(s) {
    if (!s) return;
    this.players = s.players.map((p) => ({ ...p }));
    this.currentPlayer = s.currentPlayer;
    this.currentBreak = s.currentBreak;
    this.targetPhase = s.targetPhase;
    this.clearanceIndex = s.clearanceIndex;
    this.frameNumber = s.frameNumber;
    this.frameOver = s.frameOver;
    this.winner = s.winner;
    this.ballInHand = s.ballInHand;
    this.lastMessage = s.lastMessage;
  }
}
