import { BALL_RADIUS, getTableGeometry } from './constants.js';
import { sound } from './audio.js';

const SUBSTEPS = 8;
const ROLLING_DECEL = 0.52; // m/s^2 cloth rolling resistance
const STOP_SPEED = 0.018;   // m/s snap-to-zero threshold
const RESTITUTION_BALL = 0.94;
const RESTITUTION_CUSHION = 0.80;
const MAX_SHOT_SPEED = 5.4; // m/s at 100% power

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

  /**
   * Strikes the cue ball with angle (0 = toward -Z), power (0..1), and spin (-1..1).
   * spinX: side English (left/right), spinY: top (+1) / screw-back (-1)
   */
  strikeCueBall(balls, angle, power, spinX = 0, spinY = 0) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return;

    this.resetShotEvents();
    const clampedPower = Math.max(0.06, Math.min(1, power));
    const speed = clampedPower * MAX_SHOT_SPEED;
    const dx = Math.sin(angle);
    const dz = -Math.cos(angle);

    cue.vx = dx * speed;
    cue.vz = dz * speed;
    // Store follow/draw & side spin impulses for first contact & cushion rebound
    cue.spinX = spinX * clampedPower * 1.4;
    cue.spinZ = spinY * clampedPower * 2.2;
    cue.shotDirX = dx;
    cue.shotDirZ = dz;

    sound.playCueStrike(clampedPower);
  }

  /**
   * Advances physics by dt seconds with sub-stepping for tunnel-free accuracy.
   * Returns true if any ball is still moving.
   */
  step(balls, dt) {
    const clampedDt = Math.min(dt, 0.05);
    const subDt = clampedDt / SUBSTEPS;
    const { halfL, halfW, pockets } = this.geom;
    const minX = -halfW + BALL_RADIUS;
    const maxX = halfW - BALL_RADIUS;
    const minZ = -halfL + BALL_RADIUS;
    const maxZ = halfL - BALL_RADIUS;

    let anyMoving = false;

    for (let s = 0; s < SUBSTEPS; s++) {
      // 1. Integrate positions & cloth friction
      for (const b of balls) {
        if (b.potted) continue;
        const speed = Math.hypot(b.vx, b.vz);
        if (speed > 0) {
          b.x += b.vx * subDt;
          b.z += b.vz * subDt;

          // Linear deceleration + gentle quadratic drag at high speeds
          const decel = (ROLLING_DECEL + speed * 0.08) * subDt;
          if (speed <= decel || speed < STOP_SPEED) {
            b.vx = 0;
            b.vz = 0;
            b.spinX = 0;
            b.spinZ = 0;
          } else {
            const scale = (speed - decel) / speed;
            b.vx *= scale;
            b.vz *= scale;
            // Decay cue spin over travel
            b.spinX *= 0.992;
            b.spinZ *= 0.992;
          }
        }
      }

      // 2. Pocket capture check
      for (const b of balls) {
        if (b.potted) continue;
        for (const p of pockets) {
          const dx = b.x - p.x;
          const dz = b.z - p.z;
          const dist = Math.hypot(dx, dz);
          if (dist < p.r) {
            b.potted = true;
            b.vx = 0;
            b.vz = 0;
            b.spinX = 0;
            b.spinZ = 0;
            this.shotEvents.pottedIds.push(b.id);
            sound.playPocketDrop();
            break;
          }
        }
      }

      // 3. Cushion collisions (skip near pocket mouths)
      for (const b of balls) {
        if (b.potted) continue;
        const nearPocket = pockets.some(
          (p) => Math.hypot(b.x - p.x, b.z - p.z) < p.r * 1.45
        );
        if (nearPocket) continue;

        let hitCushion = false;
        let impactSpeed = 0;

        if (b.x < minX) {
          b.x = minX;
          impactSpeed = Math.abs(b.vx);
          b.vx = Math.abs(b.vx) * RESTITUTION_CUSHION;
          if (b.id === 'cue' && Math.abs(b.spinX) > 0.05) {
            b.vz += b.spinX * 0.35;
            b.spinX *= 0.3;
          }
          hitCushion = true;
        } else if (b.x > maxX) {
          b.x = maxX;
          impactSpeed = Math.abs(b.vx);
          b.vx = -Math.abs(b.vx) * RESTITUTION_CUSHION;
          if (b.id === 'cue' && Math.abs(b.spinX) > 0.05) {
            b.vz -= b.spinX * 0.35;
            b.spinX *= 0.3;
          }
          hitCushion = true;
        }

        if (b.z < minZ) {
          b.z = minZ;
          impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
          b.vz = Math.abs(b.vz) * RESTITUTION_CUSHION;
          if (b.id === 'cue' && Math.abs(b.spinX) > 0.05) {
            b.vx -= b.spinX * 0.35;
            b.spinX *= 0.3;
          }
          hitCushion = true;
        } else if (b.z > maxZ) {
          b.z = maxZ;
          impactSpeed = Math.max(impactSpeed, Math.abs(b.vz));
          b.vz = -Math.abs(b.vz) * RESTITUTION_CUSHION;
          if (b.id === 'cue' && Math.abs(b.spinX) > 0.05) {
            b.vx += b.spinX * 0.35;
            b.spinX *= 0.3;
          }
          hitCushion = true;
        }

        if (hitCushion && impactSpeed > 0.12) {
          sound.playCushionHit(impactSpeed);
        }
      }

      // 4. Ball-to-ball elastic collisions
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

            // Positional separation
            const overlap = (minDist - dist) * 0.502;
            a.x -= nx * overlap;
            a.z -= nz * overlap;
            b.x += nx * overlap;
            b.z += nz * overlap;

            // Relative velocity along normal
            const rvx = b.vx - a.vx;
            const rvz = b.vz - a.vz;
            const velAlongNormal = rvx * nx + rvz * nz;

            if (velAlongNormal < 0) {
              const impulse = -((1 + RESTITUTION_BALL) * velAlongNormal) / 2;
              a.vx -= impulse * nx;
              a.vz -= impulse * nz;
              b.vx += impulse * nx;
              b.vz += impulse * nz;

              // Record first cue ball contact
              if (!this.shotEvents.firstHitId) {
                if (a.id === 'cue') this.shotEvents.firstHitId = b.id;
                else if (b.id === 'cue') this.shotEvents.firstHitId = a.id;
              }

              // Apply follow / screw-back spin on cue ball after first impact
              const cue = a.id === 'cue' ? a : b.id === 'cue' ? b : null;
              if (cue && Math.abs(cue.spinZ) > 0.04) {
                cue.vx += (cue.shotDirX || 0) * cue.spinZ * 0.55;
                cue.vz += (cue.shotDirZ || 0) * cue.spinZ * 0.55;
                cue.spinZ *= 0.15;
              }

              sound.playBallHit(Math.abs(velAlongNormal));
            }
          }
        }
      }
    }

    for (const b of balls) {
      if (!b.potted && (Math.abs(b.vx) > 0 || Math.abs(b.vz) > 0)) {
        anyMoving = true;
        break;
      }
    }
    return anyMoving;
  }

  /**
   * Computes aiming raycast from cue ball along `angle` to first target ball or cushion.
   * Returns { hitPoint, ghostBall, targetBall, objectDir, reboundDir } for the 3D aiming guide.
   */
  computeAimGuide(balls, angle) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return null;

    const dx = Math.sin(angle);
    const dz = -Math.cos(angle);
    const { halfL, halfW } = this.geom;

    // Cushion intersection distance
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

    // Sphere-cast against all other active balls (radius = 2 * BALL_RADIUS)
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
      const objectDir = { x: ox / oLen, z: oz / oLen };
      return {
        start: { x: cue.x, z: cue.z },
        ghost: { x: ghostX, z: ghostZ },
        targetBall: hitBall,
        objectDir,
        reboundDir: null,
      };
    }

    // Cushion rebound preview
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
