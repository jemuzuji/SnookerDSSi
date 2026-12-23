import { BALL_RADIUS, getTableGeometry } from './constants.js';
import { sound } from './audio.js';

// =========================================================
// Realistic 3D-Spin Snooker Physics Engine (Zero-Clip Edition)
// - Exact alignment with inner cushion faces (-halfW..+halfW, -halfL..+halfL)
// - 12 rounded Pocket Jaw / Knuckle colliders (no balls clipping into rails!)
// - Sliding vs. Pure Rolling transition with true 3D angular velocity (wx, wy, wz)
// - Side English (Squirt, Swerve, Ball Throw, Running/Check Side)
// - Pocket lip gravity roll-in + strict hard bounds safety clamp
// =========================================================

const SUBSTEPS = 12;
const GRAVITY = 9.81;

// Tournament Strachan worsted baize & Aramith phenolic ball tuning
const MU_SLIDE = 0.19;
const MU_ROLL = 0.0115;
const MU_SPIN_DECAY = 0.42;
const MU_BALL_BALL = 0.055;
const RESTITUTION_BALL = 0.96;
const RESTITUTION_CUSHION = 0.83;
const STOP_SPEED = 0.01;
const STOP_OMEGA = 0.35;
const MAX_SHOT_SPEED = 5.8;

export class SnookerPhysics {
  constructor(sizeKey = '12ft') {
    this.setTableSize(sizeKey);
    this.resetShotEvents();
  }

  setTableSize(sizeKey) {
    this.sizeKey = sizeKey;
    this.geom = getTableGeometry(sizeKey);
    this.jawBumpers = this._buildPocketJawBumpers();
  }

  /**
   * Builds 12 rounded cushion knuckle bumpers flanking the 6 pocket mouths
   * so balls rattle/rebound off jaws realistically instead of clipping into wood rails.
   */
  _buildPocketJawBumpers() {
    const { halfL, halfW, spec } = this.geom;
    // Rounded snooker jaw knuckles sitting tight at the pocket entrance
    const jawR = 0.021;
    const mouth = spec.pocketRadius * 1.02;
    const bumpers = [];

    // 4 Corner pockets (2 rounded knuckles each)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        bumpers.push({ x: sx * (halfW - mouth), z: sz * (halfL + jawR * 0.32), r: jawR });
        bumpers.push({ x: sx * (halfW + jawR * 0.32), z: sz * (halfL - mouth), r: jawR });
      }
    }

    // 2 Middle pockets (tighter knuckles — require clean cut angle like real snooker)
    const midMouth = spec.pocketRadius * 0.96;
    for (const sx of [-1, 1]) {
      bumpers.push({ x: sx * (halfW + jawR * 0.28), z: -midMouth, r: jawR });
      bumpers.push({ x: sx * (halfW + jawR * 0.28), z: midMouth, r: jawR });
    }

    return bumpers;
  }

  resetShotEvents() {
    this.shotEvents = {
      firstHitId: null,
      pottedIds: [],
    };
  }

  _ensureSpinState(b) {
    if (typeof b.wx !== 'number') b.wx = 0;
    if (typeof b.wy !== 'number') b.wy = 0;
    if (typeof b.wz !== 'number') b.wz = 0;
  }

  strikeCueBall(balls, angle, power, spinX = 0, spinY = 0) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return;

    this.resetShotEvents();
    this._ensureSpinState(cue);

    const p = Math.max(0.05, Math.min(1, power));
    const speed = (0.14 + 0.86 * Math.pow(p, 1.35)) * MAX_SHOT_SPEED;

    const squirtRad = -spinX * 0.022 * Math.min(1, p * 1.15);
    const launchAngle = angle + squirtRad;

    const dx = Math.sin(launchAngle);
    const dz = -Math.cos(launchAngle);

    cue.vx = dx * speed;
    cue.vz = dz * speed;

    const rollRatio = spinY >= 0 ? 0.35 + spinY * 1.85 : 0.35 + spinY * 2.75;
    const targetRollOmega = (speed / BALL_RADIUS) * rollRatio;

    cue.wx = -dz * targetRollOmega;
    cue.wz = dx * targetRollOmega;
    cue.wy = spinX * (speed / BALL_RADIUS) * 1.55;

    cue.spinX = spinX;
    cue.spinZ = spinY;

    sound.playCueStrike(p);
  }

  _isInPocketMouthX(z) {
    const { halfL, spec } = this.geom;
    const cornerMouth = spec.pocketRadius * 1.02;
    const midMouth = spec.pocketRadius * 0.96;
    return Math.abs(z) > halfL - cornerMouth || Math.abs(z) < midMouth;
  }

  _isInPocketMouthZ(x) {
    const { halfW, spec } = this.geom;
    const cornerMouth = spec.pocketRadius * 1.02;
    return Math.abs(x) > halfW - cornerMouth;
  }

  step(balls, dt) {
    const clampedDt = Math.min(dt, 0.05);
    const subDt = clampedDt / SUBSTEPS;
    const { halfL, halfW, pockets, spec } = this.geom;
    const minX = -halfW + BALL_RADIUS;
    const maxX = halfW - BALL_RADIUS;
    const minZ = -halfL + BALL_RADIUS;
    const maxZ = halfL - BALL_RADIUS;
    // Absolute outer safety limit inside pocket throat
    const hardMaxX = halfW + spec.pocketRadius * 0.55;
    const hardMaxZ = halfL + spec.pocketRadius * 0.55;

    for (const b of balls) this._ensureSpinState(b);

    for (let s = 0; s < SUBSTEPS; s++) {
      // 1. Cloth Friction (Sliding -> Pure Rolling) + Swerve + Integration
      for (const b of balls) {
        if (b.potted) continue;

        const ux = b.vx - BALL_RADIUS * b.wz;
        const uz = b.vz + BALL_RADIUS * b.wx;
        const slipSpeed = Math.hypot(ux, uz);
        const speed = Math.hypot(b.vx, b.vz);

        if (slipSpeed > 0.035) {
          const nx = ux / slipSpeed;
          const nz = uz / slipSpeed;
          // Cap dv so sliding friction never overshoots and oscillates around zero slip
          const maxDv = slipSpeed / 3.5;
          const dv = Math.min(MU_SLIDE * GRAVITY * subDt, maxDv);

          b.vx -= nx * dv;
          b.vz -= nz * dv;

          const dOmega = (2.5 * dv) / BALL_RADIUS;
          b.wz += nx * dOmega;
          b.wx -= nz * dOmega;

          if (Math.abs(b.wy) > 1.0 && speed > 0.15) {
            const swerve = b.wy * 0.0022 * subDt;
            b.vx += (-b.vz / speed) * swerve;
            b.vz += (b.vx / speed) * swerve;
          }
        } else if (speed > STOP_SPEED) {
          const aRoll = (MU_ROLL * GRAVITY + speed * 0.018) * subDt;
          if (speed <= aRoll) {
            b.vx = 0;
            b.vz = 0;
            b.wx = 0;
            b.wz = 0;
          } else {
            const scale = (speed - aRoll) / speed;
            b.vx *= scale;
            b.vz *= scale;
            b.wx = -b.vz / BALL_RADIUS;
            b.wz = b.vx / BALL_RADIUS;
          }
        } else {
          // Dead-zone fix: when both slip and linear speed are below stop threshold, cleanly halt!
          b.vx = 0;
          b.vz = 0;
          b.wx = 0;
          b.wz = 0;
        }

        if (Math.abs(b.wy) > 0.08) {
          b.wy *= Math.max(0, 1 - MU_SPIN_DECAY * subDt * 4.5);
        } else {
          b.wy = 0;
        }

        b.x += b.vx * subDt;
        b.z += b.vz * subDt;
      }

      // 2. Realistic Snooker Pocket Drop-off (no artificial magnetic suction!)
      for (const b of balls) {
        if (b.potted) continue;
        for (const p of pockets) {
          const dx = p.x - b.x;
          const dz = p.z - b.z;
          const dist = Math.hypot(dx, dz);
          const bSpeed = Math.hypot(b.vx, b.vz);

          // Subtle gravity roll-in ONLY when ball center genuinely overhangs the slate fall-off
          if (dist < p.r * 0.92 && dist > 1e-4) {
            const pullFactor = 1 - dist / (p.r * 0.92);
            const pullAccel = 2.4 * pullFactor * subDt;
            b.vx += (dx / dist) * pullAccel;
            b.vz += (dz / dist) * pullAccel;
          }

          // Fast shots require a cleaner center line; slow shots can creep over the fall-off lip
          const dropRadius = bSpeed > 2.2 ? p.r * 0.72 : p.r * 0.78;
          if (dist < dropRadius) {
            b.potted = true;
            b.vx = 0;
            b.vz = 0;
            b.wx = 0;
            b.wy = 0;
            b.wz = 0;
            this.shotEvents.pottedIds.push(b.id);
            sound.playPocketDrop();
            break;
          }
        }
      }

      // 3. Pocket Jaw / Knuckle Bumpers (prevents balls entering wooden rails)
      for (const b of balls) {
        if (b.potted) continue;
        for (const jaw of this.jawBumpers) {
          const dx = b.x - jaw.x;
          const dz = b.z - jaw.z;
          const minD = BALL_RADIUS + jaw.r;
          const distSq = dx * dx + dz * dz;
          if (distSq > 0 && distSq < minD * minD) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const nz = dz / dist;
            b.x = jaw.x + nx * minD;
            b.z = jaw.z + nz * minD;

            const vn = b.vx * nx + b.vz * nz;
            if (vn < 0) {
              b.vx -= (1 + RESTITUTION_CUSHION) * vn * nx;
              b.vz -= (1 + RESTITUTION_CUSHION) * vn * nz;
              if (Math.abs(vn) > 0.12) sound.playCushionHit(Math.abs(vn));
            }
          }
        }
      }

      // 4. Straight Cushion Collisions (only open at exact pocket throats)
      for (const b of balls) {
        if (b.potted) continue;
        let impactSpeed = 0;

        if (!this._isInPocketMouthX(b.z)) {
          if (b.x < minX) {
            b.x = minX;
            impactSpeed = Math.abs(b.vx);
            b.vz += b.wy * BALL_RADIUS * 0.34;
            b.vx = Math.abs(b.vx) * RESTITUTION_CUSHION;
            b.wy *= 0.45;
            b.wz = (b.vx / BALL_RADIUS) * 0.5;
          } else if (b.x > maxX) {
            b.x = maxX;
            impactSpeed = Math.abs(b.vx);
            b.vz -= b.wy * BALL_RADIUS * 0.34;
            b.vx = -Math.abs(b.vx) * RESTITUTION_CUSHION;
            b.wy *= 0.45;
            b.wz = (b.vx / BALL_RADIUS) * 0.5;
          }
        }

        if (!this._isInPocketMouthZ(b.x)) {
          if (b.z < minZ) {
            b.z = minZ;
            impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
            b.vx -= b.wy * BALL_RADIUS * 0.34;
            b.vz = Math.abs(b.vz) * RESTITUTION_CUSHION;
            b.wy *= 0.45;
            b.wx = (-b.vz / BALL_RADIUS) * 0.5;
          } else if (b.z > maxZ) {
            b.z = maxZ;
            impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
            b.vx += b.wy * BALL_RADIUS * 0.34;
            b.vz = -Math.abs(b.vz) * RESTITUTION_CUSHION;
            b.wy *= 0.45;
            b.wx = (-b.vz / BALL_RADIUS) * 0.5;
          }
        }

        // Strict safety clamp: drop only if ball penetrated deep into the pocket well
        if (Math.abs(b.x) > hardMaxX || Math.abs(b.z) > hardMaxZ) {
          const nearestPocket = pockets.reduce((best, p) => {
            const d = Math.hypot(b.x - p.x, b.z - p.z);
            return !best || d < best.d ? { p, d } : best;
          }, null);
          if (nearestPocket && nearestPocket.d < spec.pocketRadius * 1.15) {
            b.potted = true;
            b.vx = 0;
            b.vz = 0;
            b.wx = 0;
            b.wy = 0;
            b.wz = 0;
            this.shotEvents.pottedIds.push(b.id);
            sound.playPocketDrop();
            continue;
          } else {
            b.x = Math.max(minX, Math.min(maxX, b.x));
            b.z = Math.max(minZ, Math.min(maxZ, b.z));
          }
        }

        if (impactSpeed > 0.12) {
          sound.playCushionHit(impactSpeed);
        }
      }

      // 5. Ball-to-Ball Elastic Collisions + Tangential Throw (CIT & SIT)
      const minDist = BALL_RADIUS * 2;
      const minDistSq = minDist * minDist;

      for (let i = 0; i < balls.length; i++) {
        const a = balls[i];
        if (a.potted) continue;
        for (let j = i + 1; j < balls.length; j++) {
          const b = balls[j];
          if (b.potted) continue;

          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const distSq = dx * dx + dz * dz;

          if (distSq > 0 && distSq < minDistSq) {
            const dist = Math.sqrt(distSq);
            const nx = dx / dist;
            const nz = dz / dist;
            const tx = -nz;
            const tz = nx;

            const overlap = (minDist - dist) * 0.502;
            a.x -= nx * overlap;
            a.z -= nz * overlap;
            b.x += nx * overlap;
            b.z += nz * overlap;

            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const velAlongNormal = rvx * nx + rvz * nz;

            if (velAlongNormal < 0) {
              const jn = -((1 + RESTITUTION_BALL) * velAlongNormal) / 2;
              a.vx -= jn * nx;
              a.vz -= jn * nz;
              b.vx += jn * nx;
              b.vz += jn * nz;

              const relTanVel =
                (a.vx - b.vx) * tx +
                (a.vz - b.vz) * tz +
                (a.wy + b.wy) * BALL_RADIUS;

              const maxThrow = MU_BALL_BALL * jn;
              const jt = Math.max(-maxThrow, Math.min(maxThrow, relTanVel * 0.28));

              b.vx += jt * tx;
              b.vz += jt * tz;
              a.vx -= jt * tx;
              a.vz -= jt * tz;

              const dWy = (jt / BALL_RADIUS) * 0.45;
              a.wy -= dWy;
              b.wy -= dWy;

              if (!this.shotEvents.firstHitId) {
                if (a.id === 'cue') this.shotEvents.firstHitId = b.id;
                else if (b.id === 'cue') this.shotEvents.firstHitId = a.id;
              }

              sound.playBallHit(Math.abs(velAlongNormal));
            }
          }
        }
      }
    }

    for (const b of balls) {
      if (b.potted) continue;
      if (
        Math.hypot(b.vx, b.vz) > STOP_SPEED ||
        Math.hypot(b.wx, b.wz) > STOP_OMEGA
      ) {
        return true;
      }
    }
    return false;
  }

  computeAimGuide(balls, angle) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return null;

    const dx = Math.sin(angle);
    const dz = -Math.cos(angle);
    const { halfL, halfW } = this.geom;

    let minT = Infinity;
    let cushionNormal = null;

    if (dx > 1e-6) {
      const t = (halfW - BALL_RADIUS - cue.x) / dx;
      if (t > 0 && t < minT) { minT = t; cushionNormal = { x: -1, z: 0 }; }
    } else if (dx < -1e-6) {
      const t = (-halfW + BALL_RADIUS - cue.x) / dx;
      if (t > 0 && t < minT) { minT = t; cushionNormal = { x: 1, z: 0 }; }
    }
    if (dz > 1e-6) {
      const t = (halfL - BALL_RADIUS - cue.z) / dz;
      if (t > 0 && t < minT) { minT = t; cushionNormal = { x: 0, z: -1 }; }
    } else if (dz < -1e-6) {
      const t = (-halfL + BALL_RADIUS - cue.z) / dz;
      if (t > 0 && t < minT) { minT = t; cushionNormal = { x: 0, z: 1 }; }
    }

    const hitR = BALL_RADIUS * 2;
    let hitBall = null;
    for (const b of balls) {
      if (b.id === 'cue' || b.potted) continue;
      const ocX = b.x - cue.x;
      const ocZ = b.z - cue.z;
      const proj = ocX * dx + ocZ * dz;
      if (proj <= 0) continue;
      const perpSq = ocX * ocX + ocZ * ocZ - proj * proj;
      if (perpSq < hitR * hitR) {
        const t = proj - Math.sqrt(hitR * hitR - perpSq);
        if (t > 0 && t < minT) {
          minT = t;
          hitBall = b;
          cushionNormal = null;
        }
      }
    }

    const ghostX = cue.x + dx * minT;
    const ghostZ = cue.z + dz * minT;

    if (hitBall) {
      const ox = hitBall.x - ghostX;
      const oz = hitBall.z - ghostZ;
      const oLen = Math.hypot(ox, oz) || 1;
      return {
        start: { x: cue.x, z: cue.z },
        ghost: { x: ghostX, z: ghostZ },
        targetBall: hitBall,
        objectDir: { x: ox / oLen, z: oz / oLen },
        reboundDir: null,
      };
    }

    let reboundDir = null;
    if (cushionNormal) {
      const dot = dx * cushionNormal.x + dz * cushionNormal.z;
      reboundDir = {
        x: dx - 2 * dot * cushionNormal.x,
        z: dz - 2 * dot * cushionNormal.z,
      };
    }

    return {
      start: { x: cue.x, z: cue.z },
      ghost: { x: ghostX, z: ghostZ },
      targetBall: null,
      objectDir: null,
      reboundDir,
    };
  }
}
