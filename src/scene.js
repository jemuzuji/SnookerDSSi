import * as THREE from 'three';
import { BALL_RADIUS, TABLE_SIZES, TABLE_THEMES, getTableGeometry } from './constants.js';

export class SnookerScene {
  constructor(canvas, videoEl) {
    this.canvas = canvas;
    this.videoEl = videoEl;

    this.sizeKey = '12ft';
    this.themeKey = 'mahogany';
    this.cameraMode = 'world-lock'; // 'setup' | 'calibration' | 'world-lock'
    this.arActive = false;
    this.worldLocked = false;
    this.webXRSession = null;
    this.xrHitTestSource = null;
    this.xrHitTestRequested = false;
    this.xrPlaced = false;
    this.xrHasHit = false;
    this.xrLastHitPos = new THREE.Vector3(0, 0, -2.3);
    this._onXRHitChange = null;
    this.mediaStream = null;

    // Shared AR World Anchor (identical physical position & heading on both phones)
    this.sharedAnchor = {
      headingDeg: 0,    // Magnetic compass heading (0-360) of table -Z axis
      distance: 2.3,    // Standing distance from table center (meters)
      rotY: 0,          // Table rotation (radians)
      locked: false,
    };

    // Live 60fps Gyroscope + Compass orientation (Zero-Lag Quaternion World-Lock)
    this.deviceOrient = {
      alpha: 0,
      beta: 75,
      gamma: 0,
      screenAngle: 0,
      headingDeg: null,
      hasGyro: false,
      yawOffsetRad: 0,
    };
    this.playerWalkPos = {
      x: 0,
      y: 1.52,
      z: 2.3,
    };
    this._camPosSmooth = new THREE.Vector3(0, 1.52, 2.3);

    // Reusable math objects for zero-GC 60fps quaternion tracking
    this._zee = new THREE.Vector3(0, 0, 1);
    this._upY = new THREE.Vector3(0, 1, 0);
    this._fwd = new THREE.Vector3();
    this._euler = new THREE.Euler();
    this._q0 = new THREE.Quaternion();
    this._q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X
    this._qDevice = new THREE.Quaternion();
    this._qYawOffset = new THREE.Quaternion();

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
      this._computeOptimalFov(),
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
    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        this.onResize();
        this.refreshCameraOrientation();
      }, 220);
    });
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

    // WebXR Real-World Floor Hit-Test Reticle
    this.xrReticle = new THREE.Group();
    const retRing = new THREE.Mesh(
      new THREE.RingGeometry(0.14, 0.20, 36),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide })
    );
    retRing.rotation.x = -Math.PI / 2;
    const retDot = new THREE.Mesh(
      new THREE.CircleGeometry(0.035, 20),
      new THREE.MeshBasicMaterial({ color: 0x22c55e, side: THREE.DoubleSide })
    );
    retDot.rotation.x = -Math.PI / 2;
    retDot.position.y = 0.002;
    this.xrReticle.add(retRing, retDot);
    this.xrReticle.visible = false;
    this.scene.add(this.xrReticle);

    this.ballMeshes = new Map();
  }

  _computeOptimalFov() {
    const aspect = window.innerWidth / Math.max(1, window.innerHeight);
    if (aspect < 1) return 54;        // Portrait phone / iPad
    if (aspect < 1.55) return 52;     // iPad / 4:3 Tablet Landscape (wider natural view)
    return 46;                        // Wide 16:9+ Landscape phone / desktop
  }

  onResize() {
    this.camera.fov = this._computeOptimalFov();
    this.camera.aspect = window.innerWidth / Math.max(1, window.innerHeight);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.deviceOrient.screenAngle = window.screen?.orientation?.angle ?? window.orientation ?? 0;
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
   * Updates live 60fps gyroscope & compass orientation for Zero-Lag World-Locked AR.
   */
  setDeviceOrientation(alpha, beta, gamma, headingDeg, screenAngle = 0) {
    if (alpha !== null && beta !== null && gamma !== null) {
      this.deviceOrient.alpha = alpha;
      this.deviceOrient.beta = beta;
      this.deviceOrient.gamma = gamma;
      this.deviceOrient.screenAngle = screenAngle || 0;
      this.deviceOrient.hasGyro = true;
    }
    if (headingDeg !== null && !Number.isNaN(headingDeg)) {
      this.deviceOrient.headingDeg = headingDeg;
    }
    if (this.pendingYawCalibration && this.deviceOrient.hasGyro) {
      this.pendingYawCalibration = false;
      this._calibrateYawOffset();
      this.resetWalkPosition();
    }
  }

  _calibrateYawOffset() {
    if (!this.deviceOrient.hasGyro) return;
    this.deviceOrient.yawOffsetRad = 0;
    const rawFwd = this._getHorizontalForwardXZ();
    const rawYaw = Math.atan2(-rawFwd.x, -rawFwd.z);

    let desiredYaw = 0;
    if (this.deviceOrient.headingDeg !== null && typeof this.sharedAnchor.headingDeg === 'number') {
      const deltaDeg = ((this.deviceOrient.headingDeg - this.sharedAnchor.headingDeg + 540) % 360) - 180;
      desiredYaw = -THREE.MathUtils.degToRad(deltaDeg);
    }
    this.deviceOrient.yawOffsetRad = desiredYaw - rawYaw;
  }

  /**
   * Computes the exact 3D camera quaternion from raw device gyroscope (YXZ Euler + screen orientation)
   * with zero lag in both Portrait and Landscape modes.
   */
  _computeDeviceQuaternion(targetQuat) {
    const alpha = THREE.MathUtils.degToRad(this.deviceOrient.alpha || 0);
    const beta = THREE.MathUtils.degToRad(this.deviceOrient.beta || 0);
    const gamma = THREE.MathUtils.degToRad(this.deviceOrient.gamma || 0);
    const orient = THREE.MathUtils.degToRad(this.deviceOrient.screenAngle || 0);

    this._euler.set(beta, alpha, -gamma, 'YXZ');
    this._qDevice.setFromEuler(this._euler);
    this._qDevice.multiply(this._q1);
    this._qDevice.multiply(this._q0.setFromAxisAngle(this._zee, -orient));

    this._qYawOffset.setFromAxisAngle(this._upY, this.deviceOrient.yawOffsetRad);
    targetQuat.copy(this._qYawOffset).multiply(this._qDevice);
  }

  /**
   * Returns the player's current horizontal forward unit vector (x, z) in table world space.
   */
  _getHorizontalForwardXZ() {
    if (!this.deviceOrient.hasGyro) return { x: 0, z: -1 };
    const q = new THREE.Quaternion();
    this._computeDeviceQuaternion(q);
    this._fwd.set(0, 0, -1).applyQuaternion(q);
    const len = Math.hypot(this._fwd.x, this._fwd.z) || 1;
    return { x: this._fwd.x / len, z: this._fwd.z / len };
  }

  /**
   * Locks the 3D table in real-world space so it NEVER follows the phone.
   * Aligns both Host and Guest to the exact same compass heading when in 2-device mode.
   */
  applySharedAnchor(anchor) {
    this.sharedAnchor = { ...this.sharedAnchor, ...anchor, locked: true };
    this.worldLocked = true;
    this.tablePose.rotY = this.sharedAnchor.rotY || 0;
    this.tablePose.x = 0;
    this.tablePose.y = 0;
    this.tablePose.z = 0;
    this.applyTablePose();

    if (this.deviceOrient.hasGyro) {
      this.pendingYawCalibration = false;
      this._calibrateYawOffset();
      this.resetWalkPosition();
    } else {
      // Wait for first iOS Safari deviceorientation event after permission grant
      this.pendingYawCalibration = true;
    }
  }

  /**
   * Snaps the player's physical walk position to the side of the table they are currently facing.
   * Used for instant 1-tap eyeball recalibration without floor markers.
   */
  resetWalkPosition() {
    const dist = this.sharedAnchor.distance || 2.3;
    const fwd = this._getHorizontalForwardXZ();
    this.playerWalkPos.x = -fwd.x * dist;
    this.playerWalkPos.y = 1.52;
    this.playerWalkPos.z = -fwd.z * dist;
    this._camPosSmooth.set(this.playerWalkPos.x, this.playerWalkPos.y, this.playerWalkPos.z);
  }

  /**
   * Advances player's 3D room position by one physical step along their real looking direction.
   * Keeps player outside the solid table footprint and within reasonable room bounds.
   */
  recordPhysicalStep(stepMeters = 0.55) {
    if (!this.sharedAnchor.locked) return;
    const fwd = this._getHorizontalForwardXZ();

    const nextX = this.playerWalkPos.x + fwd.x * stepMeters;
    const nextZ = this.playerWalkPos.z + fwd.z * stepMeters;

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
   * In WebXR, uses the exact 6DoF ARCore/ARKit camera world position transformed into table space!
   */
  getStandingAimAngle(balls) {
    const cue = balls.find((b) => b.id === 'cue');
    if (!cue || cue.potted) return 0;
    if (this.webXRSession) {
      const xrCam = this.renderer.xr.getCamera();
      const camPos = new THREE.Vector3();
      xrCam.getWorldPosition(camPos);
      this.tableRoot.worldToLocal(camPos);
      return Math.atan2(cue.x - camPos.x, -(cue.z - camPos.z));
    }
    const dx = cue.x - this.playerWalkPos.x;
    const dz = cue.z - this.playerWalkPos.z;
    return Math.atan2(dx, -dz);
  }

  async startCameraPassthrough() {
    if (this.mediaStream) return true;
    const isLandscape = window.innerWidth >= window.innerHeight;
    const targetAspect = window.innerWidth / Math.max(1, window.innerHeight);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: isLandscape ? 1280 : 720 },
          height: { ideal: isLandscape ? 720 : 1280 },
          aspectRatio: { ideal: targetAspect },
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

  /**
   * Ensures iPad/tablet rear camera switches cleanly between Portrait and Landscape
   * instead of staying stuck in portrait dimensions after rotating the device.
   */
  async refreshCameraOrientation() {
    if (!this.arActive || !this.mediaStream || this.webXRSession) return;
    const screenLandscape = window.innerWidth > window.innerHeight;
    const vw = this.videoEl.videoWidth || 0;
    const vh = this.videoEl.videoHeight || 0;
    if (vw > 0 && vh > 0) {
      const videoLandscape = vw > vh;
      if (videoLandscape === screenLandscape) return;
    }
    this.stopCameraPassthrough();
    await this.startCameraPassthrough();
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

  async startWebXR(domOverlayRoot, onHitStatusChange = null) {
    if (!navigator.xr) return false;
    try {
      const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test'],
        optionalFeatures: ['dom-overlay', 'local-floor', 'anchors'],
        domOverlay: domOverlayRoot ? { root: domOverlayRoot } : undefined,
      });
      this.stopCameraPassthrough();
      this.webXRSession = session;
      this.xrHitTestSource = null;
      this.xrHitTestRequested = false;
      this.xrPlaced = false;
      this.xrHasHit = false;
      this._onXRHitChange = onHitStatusChange;

      this.studioFloor.visible = false;
      this.renderer.setClearColor(0x000000, 0);

      try {
        this.renderer.xr.setReferenceSpaceType('local-floor');
        await this.renderer.xr.setSession(session);
      } catch {
        this.renderer.xr.setReferenceSpaceType('local');
        await this.renderer.xr.setSession(session);
      }

      this.tablePose.x = 0;
      this.tablePose.y = 0;
      this.tablePose.z = -(this.sharedAnchor.distance || 2.3);
      this.applyTablePose();
      this.setCalibrationVisible(true);

      session.addEventListener('end', () => {
        this.webXRSession = null;
        this.xrHitTestSource = null;
        this.xrHitTestRequested = false;
        this.xrPlaced = false;
        this.xrHasHit = false;
        this.xrReticle.visible = false;
        this.tablePose.x = 0;
        this.tablePose.y = 0;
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
   * Runs every XR frame to perform real-world floor hit-testing before the table is locked.
   */
  updateWebXR(frame) {
    if (!this.webXRSession || !frame) return;

    const session = this.renderer.xr.getSession();
    if (!session) return;

    if (!this.xrHitTestRequested) {
      this.xrHitTestRequested = true;
      session.requestReferenceSpace('viewer').then((viewerSpace) => {
        session.requestHitTestSource({ space: viewerSpace }).then((source) => {
          this.xrHitTestSource = source;
        }).catch(() => {});
      }).catch(() => {});
    }

    if (!this.xrPlaced && this.xrHitTestSource) {
      const refSpace = this.renderer.xr.getReferenceSpace();
      if (!refSpace) return;
      const results = frame.getHitTestResults(this.xrHitTestSource);
      if (results.length > 0) {
        const pose = results[0].getPose(refSpace);
        if (pose) {
          const p = pose.transform.position;
          this.xrLastHitPos.set(p.x, p.y, p.z);
          this.xrReticle.visible = true;
          this.xrReticle.position.set(p.x, p.y + 0.005, p.z);

          // Snap 1:1 table preview directly onto the real scanned floor plane
          this.tablePose.x = p.x;
          this.tablePose.y = p.y;
          this.tablePose.z = p.z;
          this.applyTablePose();

          if (!this.xrHasHit) {
            this.xrHasHit = true;
            if (this._onXRHitChange) this._onXRHitChange(true);
          }
        }
      }
    }
  }

  /**
   * Permanently anchors the 1:1 snooker table at the scanned floor coordinates in WebXR 6DoF space.
   */
  lockWebXRTable() {
    if (!this.webXRSession) return;
    this.xrPlaced = true;
    this.xrReticle.visible = false;
    this.sharedAnchor.locked = true;
    this.worldLocked = true;
    this.setCalibrationVisible(false);

    if (!this.xrHasHit) {
      const xrCam = this.renderer.xr.getCamera();
      const pos = new THREE.Vector3();
      const dir = new THREE.Vector3(0, 0, -1);
      xrCam.getWorldPosition(pos);
      dir.applyQuaternion(xrCam.quaternion);
      dir.y = 0;
      if (dir.lengthSq() < 0.001) dir.set(0, 0, -1);
      dir.normalize();
      const dist = this.sharedAnchor.distance || 2.3;
      this.tablePose.x = pos.x + dir.x * dist;
      this.tablePose.y = 0;
      this.tablePose.z = pos.z + dir.z * dist;
      this.applyTablePose();
    }
  }

  /**
   * Returns current camera world pose (position + quaternion + vertical FOV)
   * for sending to the AR Visual Anchor Server.
   */
  getCameraWorldPose() {
    const cam = this.webXRSession ? this.renderer.xr.getCamera() : this.camera;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    cam.getWorldPosition(pos);
    cam.getWorldQuaternion(quat);
    return {
      x: pos.x,
      y: pos.y,
      z: pos.z,
      qx: quat.x,
      qy: quat.y,
      qz: quat.z,
      qw: quat.w,
      fov_deg: this.camera.fov || 54,
    };
  }

  /**
   * Applies the 6DoF relative pose computed by the AR Visual Anchor Server
   * so Guest's table sits at the exact same physical room spot & heading as Host.
   */
  applyVisualAnchorResult(result) {
    if (!result || !result.matched) return;
    const hostAnchor = result.host_anchor || {};
    const deltaYaw = Number(result.delta_yaw_rad) || 0;
    const relT = Array.isArray(result.relative_translation) ? result.relative_translation : [0, 0, 0];
    const baseDist = Number(hostAnchor.distance) || this.sharedAnchor.distance || 2.3;

    this.sharedAnchor = {
      ...this.sharedAnchor,
      ...hostAnchor,
      distance: baseDist,
      locked: true,
    };
    this.worldLocked = true;

    if (this.webXRSession) {
      const xrCam = this.renderer.xr.getCamera();
      const camPos = new THREE.Vector3();
      const fwd = new THREE.Vector3(0, 0, -1);
      xrCam.getWorldPosition(camPos);
      fwd.applyQuaternion(xrCam.quaternion);
      fwd.y = 0;
      if (fwd.lengthSq() < 0.001) fwd.set(0, 0, -1);
      fwd.normalize();

      const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
      const tx = Number(relT[0]) || 0;
      const tz = Number(relT[2]) || 0;

      this.tablePose.x = camPos.x + fwd.x * (baseDist - tz) - right.x * tx;
      this.tablePose.y = this.xrHasHit ? this.xrLastHitPos.y : 0;
      this.tablePose.z = camPos.z + fwd.z * (baseDist - tz) - right.z * tx;
      this.tablePose.rotY = (Number(hostAnchor.rotY) || 0) - deltaYaw;
      this.xrPlaced = true;
      this.xrReticle.visible = false;
      this.setCalibrationVisible(false);
      this.applyTablePose();
      return;
    }

    // Camera Passthrough + 60fps Gyroscope World-Lock alignment
    this.tablePose.x = 0;
    this.tablePose.y = 0;
    this.tablePose.z = 0;
    this.tablePose.rotY = Number(hostAnchor.rotY) || 0;
    this.applyTablePose();

    if (this.deviceOrient.hasGyro) {
      this.deviceOrient.yawOffsetRad = 0;
      const rawFwd = this._getHorizontalForwardXZ();
      const rawYaw = Math.atan2(-rawFwd.x, -rawFwd.z);
      this.deviceOrient.yawOffsetRad = -deltaYaw - rawYaw;

      const fwd = this._getHorizontalForwardXZ();
      const rightX = -fwd.z;
      const rightZ = fwd.x;
      const tx = Number(relT[0]) || 0;
      const tz = Number(relT[2]) || 0;

      this.playerWalkPos.x = -fwd.x * (baseDist - tz) + rightX * tx;
      this.playerWalkPos.y = 1.52;
      this.playerWalkPos.z = -fwd.z * (baseDist - tz) + rightZ * tx;
      this._camPosSmooth.set(this.playerWalkPos.x, this.playerWalkPos.y, this.playerWalkPos.z);
    }
  }

  /**
   * Allows re-scanning the floor to move the WebXR table to a new location.
   */
  unlockWebXRTable() {
    if (!this.webXRSession) return;
    this.xrPlaced = false;
    this.setCalibrationVisible(true);
  }

  /**
   * Updates camera:
   * - 'world-lock' (In-Game): Zero-Lag 60fps Quaternion World-Lock — table stays glued in real space!
   * - 'calibration': Locked immediately once anchor is set, or previews table in front of phone.
   * - 'setup': Gentle 3D preview turntable.
   */
  updateCamera(balls, aimAngle, dt = 0.016) {
    if (this.webXRSession) return;

    const spec = TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft'];
    const H = spec.height;

    if (this.cameraMode === 'aim') {
      // Focused Aiming Mode behind cue ball (only active when player taps '🎯 เล็งแทง' on their turn)
      const cue = balls.find((b) => b.id === 'cue');
      const cx = cue && !cue.potted ? cue.x : 0;
      const cz = cue && !cue.potted ? cue.z : spec.playLength * 0.3;
      const dx = Math.sin(aimAngle);
      const dz = -Math.cos(aimAngle);
      const backDist = 1.08;
      const eyeHeight = H + 0.44;
      const targetPos = new THREE.Vector3(cx - dx * backDist, eyeHeight, cz - dz * backDist);
      const lookTarget = new THREE.Vector3(cx + dx * 1.15, H + 0.02, cz + dz * 1.15);
      targetPos.applyMatrix4(this.tableRoot.matrixWorld);
      lookTarget.applyMatrix4(this.tableRoot.matrixWorld);
      this.camera.position.lerp(targetPos, Math.min(1, dt * 10));
      this.camera.lookAt(lookTarget);
      return;
    }

    if (this.cameraMode === 'world-lock' || (this.cameraMode === 'calibration' && this.sharedAnchor.locked)) {
      if (this.deviceOrient.hasGyro) {
        // ZERO-LAG direct gyroscope quaternion: turning/tilting phone leaves the 3D table dead-still in real space!
        this._computeDeviceQuaternion(this.camera.quaternion);

        // Smoothly interpolate only the player's walked (x, z) position
        const stepLerp = Math.min(1, dt * 7);
        this._camPosSmooth.x += (this.playerWalkPos.x - this._camPosSmooth.x) * stepLerp;
        this._camPosSmooth.y += (this.playerWalkPos.y - this._camPosSmooth.y) * stepLerp;
        this._camPosSmooth.z += (this.playerWalkPos.z - this._camPosSmooth.z) * stepLerp;
        this.camera.position.copy(this._camPosSmooth);
      } else {
        // Desktop browser fallback (no phone gyroscope sensor)
        const d = this.sharedAnchor.distance || 2.3;
        this.camera.position.set(0, H + 0.72, d);
        this.camera.lookAt(0, H, 0);
      }
      return;
    }

    if (this.cameraMode === 'calibration') {
      const dist = this.sharedAnchor.distance || spec.outerLength * 1.05;
      this.camera.position.set(0, H + 0.85, dist);
      this.camera.lookAt(0, H * 0.78, 0);
      return;
    }

    // Setup screen live 3D table preview
    const yaw = this.orbitYaw;
    const pitch = Math.max(0.18, Math.min(1.25, this.orbitPitch));
    const d = this.orbitDist;
    this.camera.position.set(
      Math.sin(yaw) * Math.cos(pitch) * d,
      H + Math.sin(pitch) * d,
      Math.cos(yaw) * Math.cos(pitch) * d
    );
    this.camera.lookAt(0, H, 0);
  }

  render() {
    this.renderer.render(this.scene, this.camera);
  }
}
