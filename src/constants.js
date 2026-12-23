// Real-world 1:1 Snooker Table Specifications (meters)
export const BALL_RADIUS = 0.02625; // Official 52.5 mm diameter

export const TABLE_SIZES = {
  '8ft': {
    id: '8ft',
    label: '8 ft',
    shortLabel: '8 FT',
    desc: '2.44 × 1.22 m',
    displayLength: '2.44 m',
    displayWidth: '1.22 m',
    playLength: 2.34,
    playWidth: 1.17,
    outerLength: 2.44,
    outerWidth: 1.22,
    height: 0.85,
    legs: 6,
    pocketRadius: 0.054,
  },
  '10ft': {
    id: '10ft',
    label: '10 ft',
    shortLabel: '10 FT',
    desc: '3.05 × 1.52 m',
    displayLength: '3.05 m',
    displayWidth: '1.52 m',
    playLength: 2.94,
    playWidth: 1.47,
    outerLength: 3.05,
    outerWidth: 1.52,
    height: 0.85,
    legs: 6,
    pocketRadius: 0.056,
  },
  '12ft': {
    id: '12ft',
    label: '12 ft',
    shortLabel: '12 FT',
    desc: '3.66 × 1.83 m',
    displayLength: '3.66 m',
    displayWidth: '1.83 m',
    playLength: 3.52,
    playWidth: 1.76,
    outerLength: 3.66,
    outerWidth: 1.83,
    height: 0.86,
    legs: 8,
    pocketRadius: 0.058,
  },
};

export const TABLE_THEMES = {
  mahogany: {
    id: 'mahogany',
    name: 'Championship Mahogany',
    shortName: 'Mahogany',
    subtitle: 'Green Baize',
    hudClass: 'theme-mahogany',
    clothColor: 0x167a3e,
    cushionColor: 0x126634,
    woodColor: 0x4a2212,
    woodRoughness: 0.32,
    woodMetalness: 0.12,
    trimColor: 0xc99c4a,
    pocketColor: 0x120b07,
    ledColor: null,
    guideColor: 0xffffff,
    gridColor: 0xe5c07b,
    cueButtColor: 0x3b1b0e,
    cueShaftColor: 0xe8cfa8,
  },
  oak: {
    id: 'oak',
    name: 'Minimal Oak',
    shortName: 'Oak',
    subtitle: 'Glass AR',
    hudClass: 'theme-oak',
    clothColor: 0x1e8b4d,
    cushionColor: 0x18743f,
    woodColor: 0xb68652,
    woodRoughness: 0.42,
    woodMetalness: 0.05,
    trimColor: 0xd9b36c,
    pocketColor: 0x1f1914,
    ledColor: null,
    guideColor: 0x7dd3fc,
    gridColor: 0xffffff,
    cueButtColor: 0x6b4423,
    cueShaftColor: 0xf0dec0,
  },
  neon: {
    id: 'neon',
    name: 'Smart Neon',
    shortName: 'Neon',
    subtitle: 'Carbon Blue',
    hudClass: 'theme-neon',
    clothColor: 0x0f5c78,
    cushionColor: 0x0b4961,
    woodColor: 0x1b1f26,
    woodRoughness: 0.28,
    woodMetalness: 0.55,
    trimColor: 0x22d3ee,
    pocketColor: 0x070a0f,
    ledColor: 0x22d3ee,
    guideColor: 0x38bdf8,
    gridColor: 0x22d3ee,
    cueButtColor: 0x111827,
    cueShaftColor: 0xcbd5e1,
  },
};

export const COLOR_BALLS = [
  { id: 'yellow', name: 'Yellow', points: 2, color: 0xfacc15 },
  { id: 'green', name: 'Green', points: 3, color: 0x16a34a },
  { id: 'brown', name: 'Brown', points: 4, color: 0x854d0e },
  { id: 'blue', name: 'Blue', points: 5, color: 0x2563eb },
  { id: 'pink', name: 'Pink', points: 6, color: 0xf472b6 },
  { id: 'black', name: 'Black', points: 7, color: 0x18181b },
];

export const RED_BALL_COLOR = 0xdc2626;
export const CUE_BALL_COLOR = 0xf8fafc;

/**
 * Computes canonical spots and pocket positions for a given table size.
 * Coordinate system:
 *  - X: width (-halfW to +halfW)
 *  - Z: length (-halfL is Black/Pyramid end, +halfL is Baulk/D-zone end)
 */
export function getTableGeometry(sizeKey = '12ft') {
  const spec = TABLE_SIZES[sizeKey] || TABLE_SIZES['12ft'];
  const halfL = spec.playLength / 2;
  const halfW = spec.playWidth / 2;
  const baulkZ = halfL * 0.59; // Official ~20.6% from baulk cushion
  const dRadius = spec.playWidth * 0.165;

  const pockets = [
    { id: 'tl', x: -halfW, z: -halfL, r: spec.pocketRadius },
    { id: 'tr', x: halfW, z: -halfL, r: spec.pocketRadius },
    { id: 'ml', x: -halfW - 0.008, z: 0, r: spec.pocketRadius * 0.96 },
    { id: 'mr', x: halfW + 0.008, z: 0, r: spec.pocketRadius * 0.96 },
    { id: 'bl', x: -halfW, z: halfL, r: spec.pocketRadius },
    { id: 'br', x: halfW, z: halfL, r: spec.pocketRadius },
  ];

  const spots = {
    yellow: { x: dRadius, z: baulkZ },
    green: { x: -dRadius, z: baulkZ },
    brown: { x: 0, z: baulkZ },
    blue: { x: 0, z: 0 },
    pink: { x: 0, z: -halfL * 0.5 },
    black: { x: 0, z: -halfL * 0.815 },
    cueDefault: { x: dRadius * 0.42, z: baulkZ + dRadius * 0.45 },
  };

  return { spec, halfL, halfW, baulkZ, dRadius, pockets, spots };
}

/**
 * Generates initial snooker ball layout for 6, 10, or 15 reds.
 */
export function createInitialBalls(sizeKey = '12ft', redCount = 15) {
  const { spots } = getTableGeometry(sizeKey);
  const balls = [];

  // Cue ball
  balls.push({
    id: 'cue',
    type: 'cue',
    points: 0,
    color: CUE_BALL_COLOR,
    x: spots.cueDefault.x,
    z: spots.cueDefault.z,
    vx: 0,
    vz: 0,
    spinX: 0,
    spinZ: 0,
    potted: false,
  });

  // Color balls
  for (const c of COLOR_BALLS) {
    balls.push({
      id: c.id,
      type: 'color',
      points: c.points,
      color: c.color,
      x: spots[c.id].x,
      z: spots[c.id].z,
      vx: 0,
      vz: 0,
      spinX: 0,
      spinZ: 0,
      potted: false,
      spot: { ...spots[c.id] },
    });
  }

  // Red triangle behind Pink toward -Z
  const rows = redCount === 6 ? 3 : redCount === 10 ? 4 : 5;
  const spacing = BALL_RADIUS * 2.04;
  const rowDz = Math.sqrt(3) * BALL_RADIUS * 1.03;
  const apexZ = spots.pink.z - BALL_RADIUS * 2.35;

  let redIdx = 1;
  for (let row = 0; row < rows; row++) {
    const countInRow = row + 1;
    const z = apexZ - row * rowDz;
    const startX = -((countInRow - 1) * spacing) / 2;
    for (let col = 0; col < countInRow; col++) {
      if (redIdx > redCount) break;
      balls.push({
        id: `red_${redIdx}`,
        type: 'red',
        points: 1,
        color: RED_BALL_COLOR,
        x: startX + col * spacing,
        z,
        vx: 0,
        vz: 0,
        spinX: 0,
        spinZ: 0,
        potted: false,
      });
      redIdx++;
    }
  }

  return balls;
}
