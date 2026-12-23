import * as THREE from 'three';
import { BALL_RADIUS, TABLE_SIZES, TABLE_THEMES, getTableGeometry } from './constants.js';

export class SnookerScene {
  constructor(canvas, videoEl) {
    this.canvas = canvas;
    this.videoEl = videoEl;

    this.sizeKey = '12ft';
    this.themeKey = 'mahogany';
    this.cameraMode = 'cue'; // 'world-lock' | 'cue' | 'top' | 'orbit' | 'calibration'
    this.arActive = false;
    this.worldLocked = false;
    this.webXRSession = null;
    this.mediaStream = null;

    // Shared AR World Anchor (identical physical position & heading on both phones)
    this.sharedAnchor = {
      headingDeg: 0,    // Magnetic compass heading (0-360) of table -Z axis
      distance: 2.3,    // Standing distance from table center (meters)
      rotY: 0,          // Table rotation (radians)
      locked: false,
    };

    // Live phone orientation + physical walking position (Sensor-Fusion 6DoF on iPhone & Android)
    this.deviceOrient = {
      headingDeg: null,
      beta: 65,
      gamma: 0,
      smoothHeading: null,
      smoothPitch: 0.48,
      hasData: false,
    };
    this.playerWalkPos = {
      x: 0,
      y: 1.52, // Standing eye height (meters); lowers when tilting/crouching
      z: 2.3,  // Starts behind Baulk end
    };

    // Calibration / AR table offset (in meters, 1:1 real scale)
    this.tablePose = {
      x: 0,
      y: 0,
      z: 0,
      rotY: 0,
      scale: 1.0,
    };

    // Orbit/Walk-around spherical camera state
    this.orbitYaw = 0;
    this.orbitPitch = 0.42;
    this.orbitDist = 2.6;
    this.gyroOffsetYaw = 0;
    this.gyroOffsetPitch = 0;

    // Cue animation state
    this.cueStrikeAnim = 0;

    this._initRenderer();
    this._initLighting();
    this._initGroups();
    this.rebuildTable(this.sizeKey, this.themeKey);
    this._initAimGuide();
    this._initCueStick();
  }

  _initRenderer() {
    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      52,
      window.innerWidth / window.innerHeight,
      0.05,
      50
    );

    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.xr.enabled = true;

    window.addEventListener('resize', () => this.onResize());
  }

  _initLighting() {
    this.hemiLight = new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.85);
    this.scene.add(this.hemiLight);

    this.spotLight1 = new THREE.SpotLight(0xfffbeb, 3.2, 12, Math.PI / 2.6, 0.45, 1.2);
    this.spotLight1.position.set(0, 3.1, -0.7);
    this.spotLight1.castShadow = true;
    this.spotLight1.shadow.mapSize.set(1024, 1024);
    this.spotLight1.shadow.bias = -0.0005;
    this.scene.add(this.spotLight1);

    this.spotLight2 = new THREE.PointLight(0xfffbeb, 1.4, 9);
    this.spotLight2.position.set(0, 2.7, 0.9);
    this.scene.add(this.spotLight2);

    this.rimLight = new THREE.DirectionalLight(0x93c5fd, 0.55);
    this.rimLight.position.set(2.5, 2.2, 2.2);
    this.scene.add(this.rimLight);
  }

  _initGroups() {
    const studioGeo = new THREE.PlaneGeometry(24, 24);
    const studioMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.88,
      metalness: 0.05,
    });
    this.studioFloor = new THREE.Mesh(studioGeo, studioMat);
    this.studioFloor.rotation.x = -Math.PI / 2;
    this.studioFloor.receiveShadow = true;
    this.scene.add(this.studioFloor);

    this.tableRoot = new THREE.Group();
    this.scene.add(this.tableRoot);

    this.tableMeshGroup = new THREE.Group();
    this.ballsGroup = new THREE.Group();
    this.arGridGroup = new THREE.Group();
    this.guideGroup = new THREE.Group();
    this.cueGroup = new THREE.Group();

    this.tableRoot.add(this.tableMeshGroup);
    this.tableRoot.add(this.ballsGroup);
    this.tableRoot.add(this.arGridGroup);
    this.tableRoot.add(this.guideGroup);
    this.tableRoot.add(this.cueGroup);

    this.ballMeshes = new Map();
  }

  onResize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  rebuildTable(sizeKey, themeKey) {
    this.sizeKey = sizeKey;
    this.themeKey = themeKey;

    const geom = getTableGeometry(sizeKey);
    const spec = geom.spec;
    const theme = TABLE_THEMES[themeKey] || TABLE_THEMES.mahogany;

    while (this.tableMeshGroup.children.length) {
      this.tableMeshGroup.remove(this.tableMeshGroup.children[0]);
    }
    while (this.arGridGroup.children.length) {
      this.arGridGroup.remove(this.arGridGroup.children[0]);
    }

    const H = spec.height;
    const playL = spec.playLength;
    const playW = spec.playWidth;
    const railThick = 0.095;
    const railHeight = 0.048;
    const apronHeight = 0.17;
    const outerW = playW + railThick * 2;
    const outerL = playL + railThick * 2;

    // 1. Slate playing cloth
    const clothGeo = new THREE.BoxGeometry(playW + 0.04, 0.04, playL + 0.04);
    const clothMat = new THREE.MeshStandardMaterial({
      color: theme.clothColor,
      roughness: 0.85,
      metalness: 0.02,
    });
    const clothMesh = new THREE.Mesh(clothGeo, clothMat);
    clothMesh.position.set(0, H - 0.02, 0);
    clothMesh.receiveShadow = true;
    this.tableMeshGroup.add(clothMesh);

    // 2. Drawn Baulk line, D semi-circle, and spots
    const lineMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.52 });
    const lineY = H + 0.0012;

    const baulkPts = [
      new THREE.Vector3(-playW / 2, lineY, geom.baulkZ),
      new THREE.Vector3(playW / 2, lineY, geom.baulkZ),
    ];
    this.tableMeshGroup.add(
      new THREE.Line(new THREE.BufferGeometry().setFromPoints(baulkPts), lineMat)
    );

    const dPts = [];
    for (let i = 0; i <= 36; i++) {
      const a = (i / 36) * Math.PI;
      dPts.push(
        new THREE.Vector3(
          Math.cos(a) * geom.dRadius,
          lineY,
          geom.baulkZ + Math.sin(a) * geom.dRadius
        )
      );
    }
    this.tableMeshGroup.add(
      new THREE.Line(new THREE.BufferGeometry().setFromPoints(dPts), lineMat)
    );

    const spotGeo = new THREE.CircleGeometry(0.011, 16);
    const spotMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55 });
    for (const key of ['blue', 'pink', 'black', 'brown']) {
      const s = geom.spots[key];
      const dot = new THREE.Mesh(spotGeo, spotMat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(s.x, lineY, s.z);
      this.tableMeshGroup.add(dot);
    }

    // 3. Outer wooden/carbon rails & inner green cushions
    const woodMat = new THREE.MeshStandardMaterial({
      color: theme.woodColor,
      roughness: theme.woodRoughness,
      metalness: theme.woodMetalness,
    });
    const cushionMat = new THREE.MeshStandardMaterial({
      color: theme.cushionColor,
      roughness: 0.78,
    });

    const addRail = (w, h, l, x, y, z, mat) => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.tableMeshGroup.add(mesh);
    };

    // Place green cushions strictly OUTSIDE playW/playL so inner cushion face = exact physics wall!
    const cThick = 0.032;
    const cY = H + 0.018;
    const railY = H + railHeight / 2 - 0.008;
    const pocketGap = spec.pocketRadius * 2.25;
    const halfSegL = (playL - pocketGap * 1.6) / 2;
    const endSegW = playW - pocketGap * 1.15;
    const fullOuterW = outerW + cThick * 2;
    const fullOuterL = outerL + cThick * 2;

    // Outer wooden/carbon rails pushed outside cushions
    addRail(fullOuterW, railHeight, railThick, 0, railY, -playL / 2 - cThick - railThick / 2, woodMat);
    addRail(fullOuterW, railHeight, railThick, 0, railY, playL / 2 + cThick + railThick / 2, woodMat);
    addRail(railThick, railHeight, fullOuterL, -playW / 2 - cThick - railThick / 2, railY, 0, woodMat);
    addRail(railThick, railHeight, fullOuterL, playW / 2 + cThick + railThick / 2, railY, 0, woodMat);

    // Inner green cushions flush with exact physics boundary (-playW/2..+playW/2, -playL/2..+playL/2)
    addRail(endSegW, 0.036, cThick, 0, cY, -playL / 2 - cThick / 2, cushionMat);
    addRail(endSegW, 0.036, cThick, 0, cY, playL / 2 + cThick / 2, cushionMat);
    addRail(cThick, 0.036, halfSegL, -playW / 2 - cThick / 2, cY, -playL / 4, cushionMat);
    addRail(cThick, 0.036, halfSegL, -playW / 2 - cThick / 2, cY, playL / 4, cushionMat);
    addRail(cThick, 0.036, halfSegL, playW / 2 + cThick / 2, cY, -playL / 4, cushionMat);
    addRail(cThick, 0.036, halfSegL, playW / 2 + cThick / 2, cY, playL / 4, cushionMat);

    addRail(outerW - 0.06, apronHeight, outerL - 0.06, 0, H - apronHeight / 2 - 0.02, 0, woodMat);

    if (theme.ledColor) {
      const ledMat = new THREE.MeshBasicMaterial({ color: theme.ledColor });
      const ledY = H - 0.02;
      addRail(outerW + 0.008, 0.012, 0.012, 0, ledY, -outerL / 2, ledMat);
      addRail(outerW + 0.008, 0.012, 0.012, 0, ledY, outerL / 2, ledMat);
      addRail(0.012, 0.012, outerL + 0.008, -outerW / 2, ledY, 0, ledMat);
      addRail(0.012, 0.012, outerL + 0.008, outerW / 2, ledY, 0, ledMat);
    }

    // 4. Pockets
    const pocketMat = new THREE.MeshBasicMaterial({ color: theme.pocketColor });
    const trimMat = new THREE.MeshStandardMaterial({
      color: theme.trimColor,
      roughness: 0.25,
      metalness: 0.85,
    });
    for (const p of geom.pockets) {
      const hole = new THREE.Mesh(new THREE.CylinderGeometry(p.r, p.r * 0.9, 0.05, 24), pocketMat);
      hole.position.set(p.x, H - 0.01, p.z);
      this.tableMeshGroup.add(hole);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(p.r + 0.012, 0.012, 10, 24),
        trimMat
      );
      ring.rotation.x = Math.PI / 2;
      ring.position.set(p.x, H + 0.028, p.z);
      this.tableMeshGroup.add(ring);
    }

    // 5. Legs (6 legs for 8ft/10ft, 8 legs for 12ft)
    const legHeight = H - apronHeight;
    const legGeo = new THREE.CylinderGeometry(0.052, 0.042, legHeight, 16);
    const footGeo = new THREE.CylinderGeometry(0.048, 0.054, 0.035, 16);
    const legX = outerW / 2 - 0.14;
    const legZPositions =
      spec.legs === 8
        ? [-outerL / 2 + 0.18, -outerL / 6, outerL / 6, outerL / 2 - 0.18]
        : [-outerL / 2 + 0.18, 0, outerL / 2 - 0.18];

    for (const lz of legZPositions) {
      for (const lx of [-legX, legX]) {
        const leg = new THREE.Mesh(legGeo, woodMat);
        leg.position.set(lx, legHeight / 2, lz);
        leg.castShadow = true;
        this.tableMeshGroup.add(leg);

        const foot = new THREE.Mesh(footGeo, trimMat);
        foot.position.set(lx, 0.018, lz);
        this.tableMeshGroup.add(foot);
      }
    }

    // 6. AR Floor Calibration Grid & Center Anchor Marker
    const gridW = outerW + 0.45;
    const gridL = outerL + 0.45;
    const gridMat = new THREE.LineBasicMaterial({
      color: theme.gridColor,
      transparent: true,
      opacity: 0.65,
    });
    const borderPts = [
      new THREE.Vector3(-gridW / 2, 0.005, -gridL / 2),
      new THREE.Vector3(gridW / 2, 0.005, -gridL / 2),
      new THREE.Vector3(gridW / 2, 0.005, gridL / 2),
      new THREE.Vector3(-gridW / 2, 0.005, gridL / 2),
      new THREE.Vector3(-gridW / 2, 0.005, -gridL / 2),
    ];
    this.arGridGroup.add(
      new THREE.Line(new THREE.BufferGeometry().setFromPoints(borderPts), gridMat)
    );

    // Glowing floor center anchor ring directly under the blue spot
    const anchorRing = new THREE.Mesh(
      new THREE.RingGeometry(0.14, 0.18, 32),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.85 })
    );
    anchorRing.rotation.x = -Math.PI / 2;
    anchorRing.position.set(0, 0.008, 0);
    this.arGridGroup.add(anchorRing);

    const subMat = new THREE.LineBasicMaterial({
      color: theme.gridColor,
      transparent: true,
      opacity: 0.22,
    });
    for (let x = -gridW / 2; x <= gridW / 2 + 0.001; x += 0.35) {
      this.arGridGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(x, 0.004, -gridL / 2),
            new THREE.Vector3(x, 0.004, gridL / 2),
          ]),
          subMat
        )
      );
    }
    for (let z = -gridL / 2; z <= gridL / 2 + 0.001; z += 0.35) {
      this.arGridGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(-gridW / 2, 0.004, z),
            new THREE.Vector3(gridW / 2, 0.004, z),
          ]),
          subMat
        )
      );
    }

    this._updateCueTheme(theme);
    this.applyTablePose();
  }

  _initAimGuide() {
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });
    this.aimMainLine = new THREE.Line(new THREE.BufferGeometry(), lineMat);
    this.guideGroup.add(this.aimMainLine);

    const objMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.85,
    });
    this.aimObjLine = new THREE.Line(new THREE.BufferGeometry(), objMat);
    this.guideGroup.add(this.aimObjLine);

    const ghostGeo = new THREE.RingGeometry(BALL_RADIUS * 0.78, BALL_RADIUS * 1.04, 28);
    const ghostMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.85,
    });
    this.ghostRing = new THREE.Mesh(ghostGeo, ghostMat);
    this.ghostRing.rotation.x = -Math.PI / 2;
    this.guideGroup.add(this.ghostRing);
  }

  _initCueStick() {
    this.cuePivot = new THREE.Group();
    const shaftGeo = new THREE.CylinderGeometry(0.0048, 0.0095, 0.92, 14);
    shaftGeo.rotateX(Math.PI / 2);
    this.cueShaftMat = new THREE.MeshStandardMaterial({ color: 0xe8cfa8, roughness: 0.35 });
    const shaft = new THREE.Mesh(shaftGeo, this.cueShaftMat);
    shaft.position.set(0, 0, 0.52);

    const buttGeo = new THREE.CylinderGeometry(0.0095, 0.0145, 0.54, 14);
    buttGeo.rotateX(Math.PI / 2);
    this.cueButtMat = new THREE.MeshStandardMaterial({ color: 0x3b1b0e, roughness: 0.25 });
    const butt = new THREE.Mesh(buttGeo, this.cueButtMat);
    butt.position.set(0, 0, 1.25);

    const tipGeo = new THREE.CylinderGeometry(0.0046, 0.0048, 0.012, 12);
    tipGeo.rotateX(Math.PI / 2);
    const tip = new THREE.Mesh(tipGeo, new THREE.MeshStandardMaterial({ color: 0x2563eb, roughness: 0.9 }));
    tip.position.set(0, 0, 0.055);

    this.cueStickMesh = new THREE.Group();
    this.cueStickMesh.add(shaft, butt, tip);
    this.cueStickMesh.rotation.x = -0.065;
    this.cuePivot.add(this.cueStickMesh);
    this.cueGroup.add(this.cuePivot);
  }

  _updateCueTheme(theme) {
    if (this.cueButtMat) this.cueButtMat.color.setHex(theme.cueButtColor);
    if (this.cueShaftMat) this.cueShaftMat.color.setHex(theme.cueShaftColor);
    if (this.aimMainLine) this.aimMainLine.material.color.setHex(theme.guideColor);
  }

  syncBalls(balls, dt = 0.016) {
    const H = (TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft']).height;
    const ballY = H + BALL_RADIUS;

    const activeIds = new Set(balls.map((b) => b.id));
    for (const [id, mesh] of this.ballMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.ballsGroup.remove(mesh);
        this.ballMeshes.delete(id);
      }
    }

    for (const b of balls) {
      let mesh = this.ballMeshes.get(b.id);
      if (!mesh) {
        const geo = new THREE.SphereGeometry(BALL_RADIUS, 24, 24);
        const mat = new THREE.MeshPhysicalMaterial({
          color: b.color,
          roughness: 0.12,
          metalness: 0.04,
          clearcoat: 1.0,
          clearcoatRoughness: 0.08,
        });
        mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.ballsGroup.add(mesh);
        this.ballMeshes.set(b.id, mesh);
      }

      mesh.visible = !b.potted;
      if (!b.potted) {
        mesh.position.set(b.x, ballY, b.z);
        // True 3D spin visualization (Top/Back spin wx/wz + Side English wy)
        if (typeof b.wx === 'number' && typeof b.wz === 'number') {
          if (Math.abs(b.wx) > 0.01 || Math.abs(b.wy || 0) > 0.01 || Math.abs(b.wz) > 0.01) {
            mesh.rotation.x += b.wx * dt;
            mesh.rotation.y += (b.wy || 0) * dt;
            mesh.rotation.z += b.wz * dt;
          }
        } else if (Math.abs(b.vx) > 0.001 || Math.abs(b.vz) > 0.001) {
          mesh.rotation.x += (b.vz * dt) / BALL_RADIUS;
          mesh.rotation.z -= (b.vx * dt) / BALL_RADIUS;
        }
      }
    }
  }

  updateAimAndCue(balls, aimAngle, power, guideData, visible = true, spinX = 0, spinY = 0) {
    const cue = balls.find((b) => b.id === 'cue');
    const show = visible && cue && !cue.potted;
    this.cueGroup.visible = show;
    this.guideGroup.visible = show && Boolean(guideData);

    if (!show) return;

    const H = (TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft']).height;
    const ballY = H + BALL_RADIUS;

    this.cuePivot.position.set(cue.x, ballY, cue.z);
    this.cuePivot.rotation.y = -aimAngle;

    // Visually shift cue tip to the exact selected impact point (Top/Bottom/Side spin)
    const tipOffsetX = spinX * BALL_RADIUS * 0.65;
    const tipOffsetY = spinY * BALL_RADIUS * 0.65;
    const pullback = 0.015 + power * 0.28 - this.cueStrikeAnim * 0.22;
    this.cueStickMesh.position.set(tipOffsetX, tipOffsetY, Math.max(-0.02, pullback));

    if (guideData) {
      const y = H + 0.005;
      this.aimMainLine.geometry.setFromPoints([
        new THREE.Vector3(guideData.start.x, y, guideData.start.z),
        new THREE.Vector3(guideData.ghost.x, y, guideData.ghost.z),
      ]);

      this.ghostRing.position.set(guideData.ghost.x, y + 0.001, guideData.ghost.z);
      this.ghostRing.visible = true;

      if (guideData.targetBall && guideData.objectDir) {
        const tb = guideData.targetBall;
        const len = 0.55;
        this.aimObjLine.geometry.setFromPoints([
          new THREE.Vector3(tb.x, y, tb.z),
          new THREE.Vector3(tb.x + guideData.objectDir.x * len, y, tb.z + guideData.objectDir.z * len),
        ]);
        this.aimObjLine.visible = true;
      } else if (guideData.reboundDir) {
        const g = guideData.ghost;
        const len = 0.45;
        this.aimObjLine.geometry.setFromPoints([
          new THREE.Vector3(g.x, y, g.z),
          new THREE.Vector3(g.x + guideData.reboundDir.x * len, y, g.z + guideData.reboundDir.z * len),
        ]);
        this.aimObjLine.visible = true;
      } else {
        this.aimObjLine.visible = false;
      }
    }
  }

  applyTablePose() {
    this.tableRoot.position.set(this.tablePose.x, this.tablePose.y, this.tablePose.z);
    this.tableRoot.rotation.y = this.tablePose.rotY;
    this.tableRoot.scale.setScalar(this.tablePose.scale);
  }

  setCalibrationVisible(show) {
    this.arGridGroup.visible = show || this.themeKey === 'neon';
  }

  /**
   * Updates live compass heading & phone tilt for World-Locked Shared AR.
   */
  setDeviceOrientation(headingDeg, beta, gamma) {
    if (headingDeg !== null && !Number.isNaN(headingDeg)) {
      this.deviceOrient.headingDeg = headingDeg;
      if (this.deviceOrient.smoothHeading === null) {
        this.deviceOrient.smoothHeading = headingDeg;
      } else {
        const diff = ((headingDeg - this.deviceOrient.smoothHeading + 540) % 360) - 180;
        this.deviceOrient.smoothHeading = (this.deviceOrient.smoothHeading + diff * 0.22 + 360) % 360;
      }
      this.deviceOrient.hasData = true;
    }
    if (beta !== null && !Number.isNaN(beta)) {
      this.deviceOrient.beta = beta;
      const clampedBeta = Math.max(15, Math.min(88, beta));
      const targetPitch = ((90 - clampedBeta) / 75) * 0.85 + 0.16;
      this.deviceOrient.smoothPitch += (targetPitch - this.deviceOrient.smoothPitch) * 0.18;
    }
    if (gamma !== null && !Number.isNaN(gamma)) {
      this.deviceOrient.gamma = gamma;
    }
  }

  /**
   * Locks the 3D table to a shared real-world compass heading & distance on BOTH devices.
   */
  applySharedAnchor(anchor) {
    this.sharedAnchor = { ...this.sharedAnchor, ...anchor, locked: true };
    this.worldLocked = true;
    this.tablePose.rotY = this.sharedAnchor.rotY || 0;
    this.tablePose.x = 0;
    this.tablePose.y = 0;
    this.tablePose.z = 0;
    this.applyTablePose();
    this.resetWalkPosition();
  }

  /**
   * Snaps the player's physical walk position to the side of the table they are currently facing.
   * Used for instant 1-tap eyeball recalibration without floor markers.
   */
  resetWalkPosition() {
    const dist = this.sharedAnchor.distance || 2.3;
    let relYawRad = 0;
    if (this.deviceOrient.hasData && this.deviceOrient.smoothHeading !== null) {
      const deltaDeg = ((this.deviceOrient.smoothHeading - this.sharedAnchor.headingDeg + 540) % 360) - 180;
      relYawRad = (deltaDeg * Math.PI) / 180;
    }
    this.playerWalkPos.x = -Math.sin(relYawRad) * dist;
    this.playerWalkPos.y = 1.52;
    this.playerWalkPos.z = Math.cos(relYawRad) * dist;
  }

  /**
   * Advances player's 3D room position by one physical step along their current compass heading.
   * Keeps player outside the solid table footprint and within reasonable room bounds.
   */
  recordPhysicalStep(stepMeters = 0.55) {
    if (!this.sharedAnchor.locked) return;
    let relYawRad = 0;
    if (this.deviceOrient.hasData && this.deviceOrient.smoothHeading !== null) {
      const deltaDeg = ((this.deviceOrient.smoothHeading - this.sharedAnchor.headingDeg + 540) % 360) - 180;
      relYawRad = (deltaDeg * Math.PI) / 180;
    }

    const nextX = this.playerWalkPos.x + Math.sin(relYawRad) * stepMeters;
    const nextZ = this.playerWalkPos.z - Math.cos(relYawRad) * stepMeters;

    const spec = TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft'];
    const minHalfX = spec.outerWidth / 2 + 0.34;
    const minHalfZ = spec.outerLength / 2 + 0.34;

    let clampedX = Math.max(-4.8, Math.min(4.8, nextX));
    let clampedZ = Math.max(-4.8, Math.min(4.8, nextZ));

    // Prevent walking through the middle of the solid table
    if (Math.abs(clampedX) < minHalfX && Math.abs(clampedZ) < minHalfZ) {
      const pushX = minHalfX - Math.abs(clampedX);
      const pushZ = minHalfZ - Math.abs(clampedZ);
      if (pushX < pushZ) {
        clampedX = Math.sign(clampedX || 1) * minHalfX;
      } else {
        clampedZ = Math.sign(clampedZ || 1) * minHalfZ;
      }
    }

    this.playerWalkPos.x = clampedX;
    this.playerWalkPos.z = clampedZ;
  }

  /**
   * Computes cue aim angle pointing from the player's physical standing spot through the cue ball.
   */
  getStandingAimAngle(balls) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return 0;
    const dx = cue.x - this.playerWalkPos.x;
    const dz = cue.z - this.playerWalkPos.z;
    return Math.atan2(dx, -dz);
  }

  async startCameraPassthrough() {
    if (this.mediaStream) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      this.mediaStream = stream;
      this.videoEl.srcObject = stream;
      await this.videoEl.play();
      this.videoEl.classList.add('active');
      this.arActive = true;
      this.studioFloor.visible = false;
      this.renderer.setClearColor(0x000000, 0);
      return true;
    } catch (err) {
      console.warn('Camera passthrough unavailable:', err);
      return false;
    }
  }

  stopCameraPassthrough() {
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((t) => t.stop());
      this.mediaStream = null;
    }
    this.videoEl.srcObject = null;
    this.videoEl.classList.remove('active');
    this.arActive = false;
    this.studioFloor.visible = true;
    this.renderer.setClearColor(0x090d16, 1);
  }

  async isWebXRSupported() {
    if (!navigator.xr) return false;
    try {
      return await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      return false;
    }
  }

  async startWebXR(domOverlayRoot) {
    if (!navigator.xr) return false;
    try {
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['hit-test', 'dom-overlay'],
        domOverlay: domOverlayRoot ? { root: domOverlayRoot } : undefined,
      });
      this.stopCameraPassthrough();
      this.webXRSession = session;
      this.studioFloor.visible = false;
      this.renderer.setClearColor(0x000000, 0);
      this.renderer.xr.setReferenceSpaceType('local-floor');
      await this.renderer.xr.setSession(session);
      this.tablePose.x = 0;
      this.tablePose.y = 0;
      this.tablePose.z = -(this.sharedAnchor.distance || 2.3);
      this.applyTablePose();

      session.addEventListener('end', () => {
        this.webXRSession = null;
        this.tablePose.z = 0;
        this.applyTablePose();
      });
      return true;
    } catch (err) {
      console.warn('WebXR AR start failed:', err);
      return false;
    }
  }

  /**
   * Positions camera for World-Locked Walk-Around AR, Cue View, Top View, Calibration, or Orbit.
   */
  updateCamera(balls, aimAngle, dt = 0.016) {
    if (this.webXRSession) return;

    const spec = TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft'];
    const H = spec.height;
    const cue = balls.find((b) => b.id === 'cue');
    const lerpFactor = Math.min(1, dt * 8);

    const targetPos = new THREE.Vector3();
    const lookTarget = new THREE.Vector3();

    if (this.cameraMode === 'world-lock' && this.sharedAnchor.locked) {
      if (this.deviceOrient.hasData && this.deviceOrient.smoothHeading !== null) {
        // True Markerless 6DoF Sensor-Fusion Walk-Around:
        // Camera sits at player's walked (x, y, z) and looks along their real compass & phone tilt!
        const deltaDeg = ((this.deviceOrient.smoothHeading - this.sharedAnchor.headingDeg + 540) % 360) - 180;
        const relYawRad = (deltaDeg * Math.PI) / 180;

        // Smooth crouch/sighting height when user leans down or tilts phone low
        const clampedBeta = Math.max(20, Math.min(115, this.deviceOrient.beta ?? 72));
        const crouchRatio = Math.max(0, Math.min(1, (clampedBeta - 38) / 42));
        const eyeY = H + 0.30 + crouchRatio * (1.52 - (H + 0.30));

        // Pitch relative to horizon (beta = 90 is level; beta < 90 tilts down toward the table)
        const pitchRad = ((clampedBeta - 90) * Math.PI) / 180;

        targetPos.set(this.playerWalkPos.x, eyeY, this.playerWalkPos.z);

        const lookDist = 2.0;
        const cosP = Math.cos(pitchRad);
        lookTarget.set(
          targetPos.x + Math.sin(relYawRad) * cosP * lookDist,
          targetPos.y + Math.sin(pitchRad) * lookDist,
          targetPos.z - Math.cos(relYawRad) * cosP * lookDist
        );
      } else {
        // Fallback for desktop / devices without compass sensor
        const yaw = this.orbitYaw;
        const pitch = 0.42;
        const d = this.sharedAnchor.distance || 2.3;
        targetPos.set(
          Math.sin(yaw) * Math.cos(pitch) * d,
          H + Math.sin(pitch) * d,
          Math.cos(yaw) * Math.cos(pitch) * d
        );
        lookTarget.set(0, H, 0);
      }
    } else if (this.cameraMode === 'calibration') {
      const dist = this.sharedAnchor.distance || spec.outerLength * 1.05;
      let yaw = this.orbitYaw;
      if (this.sharedAnchor.locked && this.deviceOrient.hasData && this.deviceOrient.smoothHeading !== null) {
        const deltaDeg = ((this.deviceOrient.smoothHeading - this.sharedAnchor.headingDeg + 540) % 360) - 180;
        yaw = (deltaDeg * Math.PI) / 180;
      }
      targetPos.set(
        Math.sin(yaw) * dist,
        H + 1.25,
        Math.cos(yaw) * dist
      );
      lookTarget.set(0, H * 0.78, 0);
    } else if (this.cameraMode === 'top') {
      targetPos.set(0, H + spec.outerLength * 1.25, 0.01);
      lookTarget.set(0, H, 0);
    } else if (this.cameraMode === 'orbit') {
      const yaw = this.orbitYaw + this.gyroOffsetYaw;
      const pitch = Math.max(0.18, Math.min(1.25, this.orbitPitch + this.gyroOffsetPitch));
      const d = this.orbitDist;
      targetPos.set(
        Math.sin(yaw) * Math.cos(pitch) * d,
        H + Math.sin(pitch) * d,
        Math.cos(yaw) * Math.cos(pitch) * d
      );
      lookTarget.set(0, H, 0);
    } else {
      const cx = cue && !cue.potted ? cue.x : 0;
      const cz = cue && !cue.potted ? cue.z : spec.playLength * 0.3;
      const dx = Math.sin(aimAngle);
      const dz = -Math.cos(aimAngle);
      const backDist = 1.18;
      const eyeHeight = H + 0.56 + this.gyroOffsetPitch * 0.45;
      targetPos.set(cx - dx * backDist, eyeHeight, cz - dz * backDist);
      lookTarget.set(cx + dx * 1.15, H + 0.02, cz + dz * 1.15);
    }

    targetPos.applyMatrix4(this.tableRoot.matrixWorld);
    lookTarget.applyMatrix4(this.tableRoot.matrixWorld);

    this.camera.position.lerp(targetPos, lerpFactor);
    this.camera.lookAt(lookTarget);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
