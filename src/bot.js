import { BALL_RADIUS, getTableGeometry } from './constants.js';

const DIFFICULTY_PARAMS = {
  easy: { angleJitter: 0.055, powerJitter: 0.14, maxCutCos: 0.45 },
  medium: { angleJitter: 0.024, powerJitter: 0.08, maxCutCos: 0.3 },
  pro: { angleJitter: 0.008, powerJitter: 0.04, maxCutCos: 0.18 },
};

function isPathClear(ax, az, bx, bz, balls, ignoreIds) {
  const dx = bx - ax;
  const dz = bz - az;
  const len = Math.hypot(dx, dz);
  if (len < 1e-4) return true;
  const ux = dx / len;
  const uz = dz / len;
  const clearance = BALL_RADIUS * 2.08;

  for (const ball of balls) {
    if (ball.potted || ignoreIds.has(ball.id)) continue;
    const vx = ball.x - ax;
    const vz = ball.z - az;
    const proj = vx * ux + vz * uz;
    if (proj <= 0 || proj >= len) continue;
    const perp = Math.abs(vx * uz - vz * ux);
    if (perp < clearance) return false;
  }
  return true;
}

/**
 * Computes an AI shot: { angle, power, spinX, spinY, intent }
 */
export function computeBotShot(balls, rules, sizeKey = '12ft', difficulty = 'medium') {
  const cue = balls.find((b) => b.id === 'cue');
  if (!cue || cue.potted) {
    return { angle: 0, power: 0.4, spinX: 0, spinY: 0, intent: 'fallback' };
  }

  const geom = getTableGeometry(sizeKey);
  const params = DIFFICULTY_PARAMS[difficulty] || DIFFICULTY_PARAMS.medium;
  const requiredIds = new Set(rules.getRequiredTargetIds(balls));
  const targets = balls.filter((b) => !b.potted && requiredIds.has(b.id));

  let bestShot = null;
  let bestScore = -Infinity;

  for (const target of targets) {
    for (const pocket of geom.pockets) {
      // Vector from target to pocket
      const tpx = pocket.x - target.x;
      const tpz = pocket.z - target.z;
      const distTP = Math.hypot(tpx, tpz);
      if (distTP < 0.05) continue;
      const ux = tpx / distTP;
      const uz = tpz / distTP;

      // Ghost ball position directly behind target along pocket line
      const ghostX = target.x - ux * (BALL_RADIUS * 2);
      const ghostZ = target.z - uz * (BALL_RADIUS * 2);

      // Vector from cue to ghost
      const cgx = ghostX - cue.x;
      const cgz = ghostZ - cue.z;
      const distCG = Math.hypot(cgx, cgz);
      if (distCG < 0.04) continue;
      const cux = cgx / distCG;
      const cuz = cgz / distCG;

      // Cut angle cosine (1.0 = straight in, 0 = 90 deg impossible)
      const cutCos = cux * ux + cuz * uz;
      if (cutCos < params.maxCutCos) continue;

      const ignore = new Set(['cue', target.id]);
      const cueClear = isPathClear(cue.x, cue.z, ghostX, ghostZ, balls, ignore);
      const targetClear = isPathClear(target.x, target.z, pocket.x, pocket.z, balls, ignore);
      if (!cueClear || !targetClear) continue;

      // Score candidate shot
      const totalDist = distCG + distTP;
      const score = cutCos * 120 - totalDist * 22 + target.points * 4;
      if (score > bestScore) {
        bestScore = score;
        const baseAngle = Math.atan2(cux, -cuz);
        const basePower = Math.min(0.88, Math.max(0.28, 0.24 + totalDist * 0.16 + (1 - cutCos) * 0.2));
        bestShot = {
          angle: baseAngle + (Math.random() - 0.5) * 2 * params.angleJitter,
          power: Math.min(0.95, Math.max(0.2, basePower + (Math.random() - 0.5) * 2 * params.powerJitter)),
          spinX: 0,
          spinY: cutCos > 0.8 ? 0.25 : 0,
          intent: `pot_${target.id}`,
        };
      }
    }
  }

  if (bestShot) return bestShot;

  // Safety shot: hit the closest legal target gently toward the baulk cushion
  let closest = targets[0];
  let minDist = Infinity;
  for (const t of targets) {
    const d = Math.hypot(t.x - cue.x, t.z - cue.z);
    if (d < minDist) {
      minDist = d;
      closest = t;
    }
  }

  if (closest) {
    const dx = closest.x - cue.x;
    const dz = closest.z - cue.z;
    const angle = Math.atan2(dx, -dz) + (Math.random() - 0.5) * 0.04;
    return {
      angle,
      power: Math.min(0.65, Math.max(0.25, 0.22 + minDist * 0.15)),
      spinX: 0,
      spinY: -0.2,
      intent: 'safety',
    };
  }

  return { angle: 0, power: 0.45, spinX: 0, spinY: 0, intent: 'break' };
}
