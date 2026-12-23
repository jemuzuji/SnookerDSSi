import { BALL_RADIUS, getTableGeometry } from './constants.js';
import { sound } from './audio.js';

// =========================================================
// Realistic 3D-Spin Snooker Physics Engine (Drop-in Replacement)
// Models:
//  - Sliding vs. Pure Rolling transition (contact-patch slip friction)
//  - True 3D Angular Velocity (wx, wy, wz) for Top, Stun, Screw-back & Side English
//  - Cue-ball deflection (squirt) & subtle masse/swerve curve
//  - Ball-to-ball tangential friction (Collision-Induced & Spin-Induced Throw)
//  - Running Side / Check Side cushion rebound physics
//  - Pocket lip gravity roll-in & jaw knuckle rattle
// =========================================================

const SUBSTEPS = 12;
const GRAVITY = 9.81;

// Cloth & collision physical parameters (tuned for authentic 12ft tournament baize)
const MU_SLIDE = 0.21;          // Sliding friction coefficient (cloth nap)
const MU_ROLL = 0.0155;         // Pure rolling resistance (silky snooker glide)
const MU_SPIN_DECAY = 0.32;     // Vertical axis (side spin wy) decay on cloth
const MU_BALL_BALL = 0.055;     // Ball-to-ball surface friction (throw)
const RESTITUTION_BALL = 0.945; // Phenolic Aramith ball-to-ball restitution
const RESTITUTION_CUSHION = 0.78;
const STOP_SPEED = 0.012;       // m/s snap-to-rest threshold
const STOP_OMEGA = 0.15;        // rad/s snap-to-rest threshold
const MAX_SHOT_SPEED = 5.6;     // m/s at 100% power

export class SnookerPhysics {
  constructor(sizeKey = '12ft') {
    this.setTableSize(sizeKey);
    this.resetShotEvents();
  }

  setTableSize(sizeKey) {
    this.sizeKey = sizeKey;
    this.geom = getTableGeometry(sizeKey);
  }

  resetShotEvents() {
    this.shotEvents = {
      firstHitId: null,
      pottedIds: [],
    };
  }

  _ensureSpinState(b) {
    if (typeof b.wx !== 'number') b.wx = 0; // Roll around X axis (drives Z motion)
    if (typeof b.wy !== 'number') b.wy = 0; // Side spin (English) around vertical Y axis
    if (typeof b.wz !== 'number') b.wz = 0; // Roll around Z axis (drives X motion)
  }

  /**
   * Strikes the cue ball with realistic tip-offset physics:
   *  - angle: radians (0 = straight toward -Z)
   *  - power: 0..1
   *  - spinX: -1 (left side) .. +1 (right side)
   *  - spinY: -1 (deep screw/backspin) .. +1 (high top spin/follow)
   */
  strikeCueBall(balls, angle, power, spinX = 0, spinY = 0) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return;

    this.resetShotEvents();
    this._ensureSpinState(cue);

    const p = Math.max(0.05, Math.min(1, power));
    // Non-linear power curve gives much finer touch on soft safety/positional shots
    const speed = (0.14 + 0.86 * Math.pow(p, 1.35)) * MAX_SHOT_SPEED;

    // Slight squirt (cue-ball deflection) when striking far off-center horizontally
    const squirtRad = -spinX * 0.022 * Math.min(1, p * 1.15);
    const launchAngle = angle + squirtRad;

    const dx = Math.sin(launchAngle);
    const dz = -Math.cos(launchAngle);

    cue.vx = dx * speed;
    cue.vz = dz * speed;

    // Natural pure-rolling omega magnitude would be speed / R.
    // Tip vertical offset (spinY) creates angular velocity:
    //   spinY = +1 -> ~2.1x natural topspin (strong follow)
    //   spinY =  0 -> ~0.35x roll (slight stun-run)
    //   spinY = -1 -> ~-2.3x backspin (crisp screw-back!)
    // Right-hand rule on Y-up XZ plane:
    //   Contact patch velocity u_x = vx - R*wz, u_z = vz + R*wx
    //   So pure rolling satisfies: wx = -vz / R, wz = +vx / R
    const rollRatio = spinY >= 0 ? 0.35 + spinY * 1.85 : 0.35 + spinY * 2.75;
    const targetRollOmega = (speed / BALL_RADIUS) * rollRatio;

    cue.wx = -dz * targetRollOmega;
    cue.wz = dx * targetRollOmega;

    // Side English (wy): positive = right side (counter-clockwise from top)
    cue.wy = spinX * (speed / BALL_RADIUS) * 1.55;

    // Keep legacy fields synced for compatibility
    cue.spinX = spinX;
    cue.spinZ = spinY;

    sound.playCueStrike(p);
  }

  /**
   * Advances snooker physics by dt seconds with 12 substeps.
   * Returns true while any ball is still moving or spinning meaningfully.
   */
  step(balls, dt) {
    const clampedDt = Math.min(dt, 0.05);
    const subDt = clampedDt / SUBSTEPS;
    const { halfL, halfW, pockets } = this.geom;
    const minX = -halfW + BALL_RADIUS;
    const maxX = halfW - BALL_RADIUS;
    const minZ = -halfL + BALL_RADIUS;
    const maxZ = halfL - BALL_RADIUS;

    for (const b of balls) this._ensureSpinState(b);

    for (let s = 0; s < SUBSTEPS; s++) {
      // 1. Cloth Friction (Sliding -> Pure Rolling) + Swerve + Integration
      for (const b of balls) {
        if (b.potted) continue;

        // Contact patch slip velocity at the bottom of the ball
        const ux = b.vx - BALL_RADIUS * b.wz;
        const uz = b.vz + BALL_RADIUS * b.wx;
        const slipSpeed = Math.hypot(ux, uz);
        const speed = Math.hypot(b.vx, b.vz);

        if (slipSpeed > 0.025) {
          // SLIDING PHASE: kinetic friction opposes slip vector & torques spin toward pure roll
          const nx = ux / slipSpeed;
          const nz = uz / slipSpeed;
          const aSlide = MU_SLIDE * GRAVITY;
          const dv = aSlide * subDt;

          // Linear acceleration from sliding friction
          b.vx -= nx * dv;
          b.vz -= nz * dv;

          // Torque on a solid sphere: alpha = (5 / (2*R)) * a_slide
          const dOmega = (2.5 * dv) / BALL_RADIUS;
          b.wz += nx * dOmega;
          b.wx -= nz * dOmega;

          // Subtle curve/swerve when side spin (wy) is combined with sliding
          if (Math.abs(b.wy) > 1.0 && speed > 0.15) {
            const swerve = b.wy * 0.0022 * subDt;
            const perpX = -b.vz / speed;
            const perpZ = b.vx / speed;
            b.vx += perpX * swerve;
            b.vz += perpZ * swerve;
          }
        } else if (speed > STOP_SPEED) {
          // PURE ROLLING PHASE: lock spin to velocity and apply smooth cloth rolling resistance
          const aRoll = (MU_ROLL * GRAVITY + speed * 0.035) * subDt;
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
          // Nearly stopped linearly; check if strong residual spin still pulls the ball
          if (Math.abs(b.wx) < STOP_OMEGA && Math.abs(b.wz) < STOP_OMEGA) {
            b.vx = 0;
            b.vz = 0;
            b.wx = 0;
            b.wz = 0;
          }
        }

        // Decay side spin (wy) gently on cloth
        if (Math.abs(b.wy) > 0.05) {
          const decay = Math.max(0, 1 - MU_SPIN_DECAY * subDt * 3.5);
          b.wy *= decay;
        } else {
          b.wy = 0;
        }

        // Integrate position
        b.x += b.vx * subDt;
        b.z += b.vz * subDt;
      }

      // 2. Pocket Lip Gravity & Capture
      for (const b of balls) {
        if (b.potted) continue;
        for (const p of pockets) {
          const dx = p.x - b.x;
          const dz = p.z - b.z;
          const dist = Math.hypot(dx, dz);

          // Slate bevel gravity pull near the pocket lip
          if (dist < p.r * 1.38 && dist > 1e-4) {
            const pullFactor = 1 - dist / (p.r * 1.38);
            const pullAccel = 4.2 * pullFactor * subDt;
            b.vx += (dx / dist) * pullAccel;
            b.vz += (dz / dist) * pullAccel;
          }

          if (dist < p.r * 0.94) {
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

      // 3. Cushion Collisions (with Running Side / Check Side & Top-Spin Cushion Grip)
      for (const b of balls) {
        if (b.potted) continue;
        const nearPocket = pockets.some(
          (p) => Math.hypot(b.x - p.x, b.z - p.z) < p.r * 1.42
        );
        if (nearPocket) continue;

        let impactSpeed = 0;

        if (b.x < minX) {
          b.x = minX;
          impactSpeed = Math.abs(b.vx);
          // Running/Check side changes tangential Z velocity along left cushion
          b.vz += b.wy * BALL_RADIUS * 0.34;
          b.vx = Math.abs(b.vx) * RESTITUTION_CUSHION;
          b.wy *= 0.45;
          b.wz = b.vx / BALL_RADIUS * 0.5;
        } else if (b.x > maxX) {
          b.x = maxX;
          impactSpeed = Math.abs(b.vx);
          b.vz -= b.wy * BALL_RADIUS * 0.34;
          b.vx = -Math.abs(b.vx) * RESTITUTION_CUSHION;
          b.wy *= 0.45;
          b.wz = b.vx / BALL_RADIUS * 0.5;
        }

        if (b.z < minZ) {
          b.z = minZ;
          impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
          b.vx -= b.wy * BALL_RADIUS * 0.34;
          b.vz = Math.abs(b.vz) * RESTITUTION_CUSHION;
          b.wy *= 0.45;
          b.wx = -b.vz / BALL_RADIUS * 0.5;
        } else if (b.z > maxZ) {
          b.z = maxZ;
          impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
          b.vx += b.wy * BALL_RADIUS * 0.34;
          b.vz = -Math.abs(b.vz) * RESTITUTION_CUSHION;
          b.wy *= 0.45;
          b.wx = -b.vz / BALL_RADIUS * 0.5;
        }

        if (impactSpeed > 0.12) {
          sound.playCushionHit(impactSpeed);
        }
      }

      // 4. Ball-to-Ball Elastic Collisions + Tangential Throw (CIT & SIT)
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
            // Tangent unit vector perpendicular to normal
            const tx = -nz;
            const tz = nx;

            // Positional separation
            const overlap = (minDist - dist) * 0.502;
            a.x -= nx * overlap;
            a.z -= nz * overlap;
            b.x += nx * overlap;
            b.z += nz * overlap;

            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const velAlongNormal = rvx * nx + rvz * nz;

            if (velAlongNormal < 0) {
              // Normal elastic impulse
              const jn = -((1 + RESTITUTION_BALL) * velAlongNormal) / 2;
              a.vx -= jn * nx;
              a.vz -= jn * nz;
              b.vx += jn * nx;
              b.vz += jn * nz;

              // Tangential relative surface velocity at contact point (Collision + Spin-Induced Throw)
              const relTanVel =
                (a.vx - b.vx) * tx +
                (a.vz - b.vz) * tz +
                (a.wy + b.wy) * BALL_RADIUS;

              const maxThrow = MU_BALL_BALL * jn;
              const jt = Math.max(-maxThrow, Math.min(maxThrow, relTanVel * 0.28));

              // Apply throw to object ball & equal-opposite reaction to cue ball
              b.vx += jt * tx;
              b.vz += jt * tz;
              a.vx -= jt * tx;
              a.vz -= jt * tz;

              // Transfer slight counter-gearing side spin
              const dWy = (jt / BALL_RADIUS) * 0.45;
              a.wy -= dWy;
              b.wy -= dWy;

              // NOTE: Notice we intentionally preserve a.wx and a.wz across impact!
              // Because sliding friction on the cloth immediately converts that preserved
              // backspin/topspin into natural screw-back or follow-through!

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

  /**
   * Computes aiming raycast from cue ball along `angle` to first target ball or cushion.
   */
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
