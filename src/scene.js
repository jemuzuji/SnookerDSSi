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
      resolvedScreenAngle: null,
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
    this._tmpRight = new THREE.Vector3();
    this._tmpUp = new THREE.Vector3();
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

    // Cached procedural textures per theme + pocket drop animations
    this._textureCache = new Map();
    this.droppingBalls = new Map();
    this._prevPotted = new Map();

    this._initRenderer();
    this._initStudioEnvironment();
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
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.xr.enabled = true;

    window.addEventListener('resize', () => this.onResize());
    window.addEventListener('orientationchange', () => {
      setTimeout(() => {
        this.onResize();
        this.refreshCameraOrientation();
      }, 220);
    });
  }

  /**
   * Generates a lightweight procedural snooker-hall studio environment map
   * so brass pocket plates, lacquered rails, and glossy balls show realistic reflections.
   */
  _initStudioEnvironment() {
    try {
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const envScene = new THREE.Scene();
      envScene.background = new THREE.Color(0x0b1019);

      const canopyMat = new THREE.MeshBasicMaterial({ color: 0xfff8e7 });
      const canopy1 = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 5.2), canopyMat);
      canopy1.position.set(0, 4.2, 0);
      canopy1.rotation.x = Math.PI / 2;
      envScene.add(canopy1);

      const accentMat = new THREE.MeshBasicMaterial({ color: 0x3b82f6 });
      const side1 = new THREE.Mesh(new THREE.PlaneGeometry(6, 2), accentMat);
      side1.position.set(5, 1.5, 0);
      side1.rotation.y = -Math.PI / 2;
      envScene.add(side1);

      const warmMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b });
      const side2 = new THREE.Mesh(new THREE.PlaneGeometry(6, 2), warmMat);
      side2.position.set(-5, 1.2, 0);
      side2.rotation.y = Math.PI / 2;
      envScene.add(side2);

      const envRT = pmrem.fromScene(envScene, 0.04);
      this.scene.environment = envRT.texture;
      if ('environmentIntensity' in this.scene) {
        this.scene.environmentIntensity = 0.58;
      }
      pmrem.dispose();
    } catch (err) {
      console.warn('PMREM studio env skipped:', err);
    }
  }

  _initLighting() {
    this.hemiLight = new THREE.HemisphereLight(0xfdfbf7, 0x162032, 0.72);
    this.scene.add(this.hemiLight);

    this.spotLight1 = new THREE.SpotLight(0xfffbeb, 4.2, 13, Math.PI / 2.35, 0.42, 1.15);
    this.spotLight1.position.set(0, 3.15, -0.55);
    this.spotLight1.castShadow = true;
    this.spotLight1.shadow.mapSize.set(2048, 2048);
    this.spotLight1.shadow.bias = -0.00035;
    this.spotLight1.shadow.normalBias = 0.012;
    this.scene.add(this.spotLight1);

    this.spotLight2 = new THREE.PointLight(0xfff6dc, 1.85, 9.5, 1.3);
    this.spotLight2.position.set(0, 2.65, 0.85);
    this.scene.add(this.spotLight2);

    this.rimLight = new THREE.DirectionalLight(0xbfdbfe, 0.48);
    this.rimLight.position.set(2.8, 2.4, 2.2);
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
    this.deviceOrient.resolvedScreenAngle = null;
  }

  /**
   * Procedural realistic Strachan wool baize, wood grain / carbon-fiber, and woven pocket net textures.
   */
  _getThemeAssets(themeKey, theme) {
    if (this._textureCache.has(themeKey)) {
      return this._textureCache.get(themeKey);
    }

    // 1. Directional woven wool baize texture + micro-bump
    const cCanvas = document.createElement('canvas');
    cCanvas.width = 256;
    cCanvas.height = 256;
    const cCtx = cCanvas.getContext('2d');
    const baseCol = new THREE.Color(theme.clothColor);
    const r0 = Math.round(baseCol.r * 255);
    const g0 = Math.round(baseCol.g * 255);
    const b0 = Math.round(baseCol.b * 255);

    cCtx.fillStyle = `rgb(${r0},${g0},${b0})`;
    cCtx.fillRect(0, 0, 256, 256);

    const imgData = cCtx.getImageData(0, 0, 256, 256);
    const d = imgData.data;
    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = 256;
    bumpCanvas.height = 256;
    const bCtx = bumpCanvas.getContext('2d');
    const bData = bCtx.createImageData(256, 256);
    const bd = bData.data;

    let seed = 1337;
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return (seed - 1) / 2147483646;
    };

    for (let y = 0; y < 256; y++) {
      const napStreak = Math.sin(y * 0.45) * 2.5;
      for (let x = 0; x < 256; x++) {
        const idx = (y * 256 + x) * 4;
        const weave = (x + y) % 2 === 0 ? 1.8 : -1.8;
        const grain = (rand() - 0.5) * 14 + weave + napStreak;
        d[idx] = Math.max(0, Math.min(255, r0 + grain * 0.65));
        d[idx + 1] = Math.max(0, Math.min(255, g0 + grain));
        d[idx + 2] = Math.max(0, Math.min(255, b0 + grain * 0.65));
        d[idx + 3] = 255;

        const bv = Math.max(0, Math.min(255, 128 + grain * 3.8));
        bd[idx] = bd[idx + 1] = bd[idx + 2] = bv;
        bd[idx + 3] = 255;
      }
    }
    cCtx.putImageData(imgData, 0, 0);
    bCtx.putImageData(bData, 0, 0);

    const clothMap = new THREE.CanvasTexture(cCanvas);
    clothMap.wrapS = clothMap.wrapT = THREE.RepeatWrapping;
    clothMap.repeat.set(2.4, 2.4);
    clothMap.colorSpace = THREE.SRGBColorSpace;

    const clothBump = new THREE.CanvasTexture(bumpCanvas);
    clothBump.wrapS = clothBump.wrapT = THREE.RepeatWrapping;
    clothBump.repeat.set(2.4, 2.4);

    // 2. Wood grain (mahogany/oak) or Carbon-fiber weave (neon)
    const wCanvas = document.createElement('canvas');
    wCanvas.width = 256;
    wCanvas.height = 256;
    const wCtx = wCanvas.getContext('2d');
    const wCol = new THREE.Color(theme.woodColor);
    const wr = Math.round(wCol.r * 255);
    const wg = Math.round(wCol.g * 255);
    const wb = Math.round(wCol.b * 255);

    if (themeKey === 'neon') {
      wCtx.fillStyle = `rgb(${wr},${wg},${wb})`;
      wCtx.fillRect(0, 0, 256, 256);
      for (let y = 0; y < 256; y += 8) {
        for (let x = 0; x < 256; x += 8) {
          const shift = ((y / 8) % 2) * 4;
          wCtx.fillStyle = 'rgba(255,255,255,0.09)';
          wCtx.fillRect((x + shift) % 256, y, 4, 4);
          wCtx.fillStyle = 'rgba(0,0,0,0.28)';
          wCtx.fillRect((x + shift + 4) % 256, y + 4, 4, 4);
        }
      }
    } else {
      wCtx.fillStyle = `rgb(${wr},${wg},${wb})`;
      wCtx.fillRect(0, 0, 256, 256);
      for (let i = 0; i < 160; i++) {
        const y = rand() * 256;
        const alpha = 0.05 + rand() * 0.14;
        const dark = rand() > 0.35;
        wCtx.strokeStyle = dark
          ? `rgba(18, 6, 2, ${alpha})`
          : `rgba(255, 215, 165, ${alpha * 0.55})`;
        wCtx.lineWidth = 0.8 + rand() * 2.2;
        wCtx.beginPath();
        wCtx.moveTo(0, y);
        const wave = (rand() - 0.5) * 10;
        wCtx.bezierCurveTo(85, y + wave, 170, y - wave, 256, y + (rand() - 0.5) * 4);
        wCtx.stroke();
      }
    }

    const woodMap = new THREE.CanvasTexture(wCanvas);
    woodMap.wrapS = woodMap.wrapT = THREE.RepeatWrapping;
    woodMap.repeat.set(2, 2);
    woodMap.colorSpace = THREE.SRGBColorSpace;

    // 3. Woven cotton/nylon hanging pocket net texture (alpha-cutout diamond mesh)
    const nCanvas = document.createElement('canvas');
    nCanvas.width = 128;
    nCanvas.height = 128;
    const nCtx = nCanvas.getContext('2d');
    nCtx.clearRect(0, 0, 128, 128);
    nCtx.strokeStyle = themeKey === 'neon' ? '#38bdf8' : '#e5d7b8';
    nCtx.lineWidth = 4.2;
    const step = 21.333;
    for (let i = -128; i <= 256; i += step) {
      nCtx.beginPath();
      nCtx.moveTo(i, 0);
      nCtx.lineTo(i + 128, 128);
      nCtx.stroke();
      nCtx.beginPath();
      nCtx.moveTo(i, 0);
      nCtx.lineTo(i - 128, 128);
      nCtx.stroke();
    }
    const netMap = new THREE.CanvasTexture(nCanvas);
    netMap.wrapS = netMap.wrapT = THREE.RepeatWrapping;
    netMap.repeat.set(3, 2);
    netMap.colorSpace = THREE.SRGBColorSpace;

    const assets = { clothMap, clothBump, woodMap, netMap };
    this._textureCache.set(themeKey, assets);
    return assets;
  }

  /**
   * Builds a sculpted, chamfered bar with beveled edges for rails, cushions, and aprons.
   */
  _createBeveledRail(w, h, l, mat, bevel = 0.006) {
    const bw = Math.max(0.01, w - bevel * 2);
    const bl = Math.max(0.01, l - bevel * 2);
    const shape = new THREE.Shape();
    shape.moveTo(-bw / 2, -bl / 2);
    shape.lineTo(bw / 2, -bl / 2);
    shape.lineTo(bw / 2, bl / 2);
    shape.lineTo(-bw / 2, bl / 2);
    shape.closePath();

    const geo = new THREE.ExtrudeGeometry(shape, {
      depth: Math.max(0.005, h - bevel * 2),
      bevelEnabled: true,
      bevelThickness: bevel,
      bevelSize: bevel,
      bevelSegments: 2,
    });
    geo.rotateX(-Math.PI / 2);
    geo.translate(0, -(h - bevel * 2) / 2, 0);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Recursively disposes GPU geometries and materials before rebuilding the table
   * to prevent Safari iOS/iPadOS WebGL memory leaks when switching sizes/themes.
   */
  _disposeGroup(group) {
    const disposedGeos = new Set();
    const disposedMats = new Set();
    group.traverse((obj) => {
      if (obj.geometry && !disposedGeos.has(obj.geometry)) {
        disposedGeos.add(obj.geometry);
        obj.geometry.dispose();
      }
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposedMats.has(m)) {
            disposedMats.add(m);
            m.dispose();
          }
        }
      }
    });
    while (group.children.length) {
      group.remove(group.children[0]);
    }
  }

  rebuildTable(sizeKey, themeKey) {
    this.sizeKey = sizeKey;
    this.themeKey = themeKey;

    const geom = getTableGeometry(sizeKey);
    const spec = geom.spec;
    const theme = TABLE_THEMES[themeKey] || TABLE_THEMES.mahogany;
    const assets = this._getThemeAssets(themeKey, theme);

    this._disposeGroup(this.tableMeshGroup);
    this._disposeGroup(this.arGridGroup);

    const H = spec.height;
    const playL = spec.playLength;
    const playW = spec.playWidth;
    const halfW = playW / 2;
    const halfL = playL / 2;
    const cThick = 0.036;
    const railThick = 0.092;
    const railHeight = 0.052;
    const apronHeight = 0.165;
    const outerW = playW + (cThick + railThick) * 2;
    const outerL = playL + (cThick + railThick) * 2;

    // Materials
    const clothMat = new THREE.MeshStandardMaterial({
      map: assets.clothMap,
      bumpMap: assets.clothBump,
      bumpScale: 0.0035,
      roughness: 0.88,
      metalness: 0.02,
    });
    const cushionMat = new THREE.MeshStandardMaterial({
      color: theme.cushionColor,
      map: assets.clothMap,
      bumpMap: assets.clothBump,
      bumpScale: 0.003,
      roughness: 0.82,
      metalness: 0.02,
    });
    const clothLipMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(theme.clothColor).multiplyScalar(0.68),
      roughness: 0.92,
    });
    const woodMat = new THREE.MeshPhysicalMaterial({
      map: assets.woodMap,
      roughness: theme.woodRoughness,
      metalness: theme.woodMetalness,
      clearcoat: themeKey === 'neon' ? 0.35 : 0.62,
      clearcoatRoughness: themeKey === 'oak' ? 0.32 : 0.18,
    });
    const darkApronMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(theme.woodColor).multiplyScalar(0.72),
      map: assets.woodMap,
      roughness: Math.min(1, theme.woodRoughness + 0.14),
      metalness: theme.woodMetalness,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: theme.trimColor,
      roughness: 0.22,
      metalness: 0.9,
    });
    const leatherMat = new THREE.MeshStandardMaterial({
      color: themeKey === 'neon' ? 0x111827 : 0x22130d,
      roughness: 0.52,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    const pocketWellMat = new THREE.MeshStandardMaterial({
      color: 0x090605,
      roughness: 0.92,
      side: THREE.BackSide,
    });
    const pocketBottomMat = new THREE.MeshBasicMaterial({ color: 0x020202 });
    const pocketNetMat = new THREE.MeshStandardMaterial({
      map: assets.netMap,
      transparent: true,
      alphaTest: 0.18,
      side: THREE.DoubleSide,
      roughness: 0.85,
    });

    // =========================================================
    // 1. REAL SLATE PLAYING BED WITH 6 PUNCHED POCKET HOLES
    // =========================================================
    const slabHalfW = halfW + cThick + railThick * 0.65;
    const slabHalfL = halfL + cThick + railThick * 0.65;
    const clothShape = new THREE.Shape();
    clothShape.moveTo(-slabHalfW, -slabHalfL);
    clothShape.lineTo(slabHalfW, -slabHalfL);
    clothShape.lineTo(slabHalfW, slabHalfL);
    clothShape.lineTo(-slabHalfW, slabHalfL);
    clothShape.closePath();

    // Punch 6 genuine circular holes right through the slate/cloth bed
    for (const p of geom.pockets) {
      const hole = new THREE.Path();
      hole.absarc(p.x, -p.z, p.r * 1.03, 0, Math.PI * 2, true);
      clothShape.holes.push(hole);
    }

    const slateDepth = 0.044;
    const clothGeo = new THREE.ExtrudeGeometry(clothShape, {
      depth: slateDepth,
      bevelEnabled: false,
      curveSegments: 28,
    });
    clothGeo.rotateX(-Math.PI / 2);
    const clothMesh = new THREE.Mesh(clothGeo, clothMat);
    clothMesh.position.set(0, H - slateDepth, 0);
    clothMesh.receiveShadow = true;
    this.tableMeshGroup.add(clothMesh);

    // Subtle dark AO shadow strips along inner cushion edges for depth
    const aoMat = new THREE.MeshBasicMaterial({
      color: 0x000000,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
    });
    const addShadowStrip = (w, l, x, z) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, l), aoMat);
      m.rotation.x = -Math.PI / 2;
      m.position.set(x, H + 0.0008, z);
      this.tableMeshGroup.add(m);
    };

    // =========================================================
    // 2. BAULK LINE, D SEMI-CIRCLE & OFFICIAL SPOTS
    // =========================================================
    const lineMat = new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.56 });
    const lineY = H + 0.0014;

    this.tableMeshGroup.add(
      new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(-halfW, lineY, geom.baulkZ),
          new THREE.Vector3(halfW, lineY, geom.baulkZ),
        ]),
        lineMat
      )
    );

    const dPts = [];
    for (let i = 0; i <= 40; i++) {
      const a = (i / 40) * Math.PI;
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

    const spotGeo = new THREE.CircleGeometry(0.011, 18);
    const spotMat = new THREE.MeshBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.62 });
    for (const key of ['blue', 'pink', 'black', 'brown']) {
      const s = geom.spots[key];
      const dot = new THREE.Mesh(spotGeo, spotMat);
      dot.rotation.x = -Math.PI / 2;
      dot.position.set(s.x, lineY, s.z);
      this.tableMeshGroup.add(dot);
    }

    // =========================================================
    // 3. SCULPTED CUSHIONS, ROUNDED POCKET JAWS & SPLIT WOODEN RAILS
    // =========================================================
    const cornerMouth = spec.pocketRadius * 1.04;
    const midMouth = spec.pocketRadius * 0.98;
    const endCushionW = playW - cornerMouth * 2;
    const sideCushionL = (halfL - cornerMouth) - midMouth;
    const sideCushionCenterZ = (midMouth + (halfL - cornerMouth)) / 2;
    const cHeight = 0.038;
    const cY = H + cHeight / 2;

    const addCushion = (w, l, x, z) => {
      const m = this._createBeveledRail(w, cHeight, l, cushionMat, 0.005);
      m.position.set(x, cY, z);
      this.tableMeshGroup.add(m);
    };

    // 2 End cushions (exact inner face = ±halfL)
    addCushion(endCushionW, cThick, 0, -halfL - cThick / 2);
    addCushion(endCushionW, cThick, 0, halfL + cThick / 2);
    addShadowStrip(endCushionW, 0.022, 0, -halfL + 0.011);
    addShadowStrip(endCushionW, 0.022, 0, halfL - 0.011);

    // 4 Side cushions (exact inner face = ±halfW)
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addCushion(cThick, sideCushionL, sx * (halfW + cThick / 2), sz * sideCushionCenterZ);
        addShadowStrip(0.022, sideCushionL, sx * (halfW - 0.011), sz * sideCushionCenterZ);
      }
    }

    // 12 Rounded Cushion Jaw / Knuckle Endcaps (curving smoothly into pocket throats)
    const jawGeo = new THREE.CylinderGeometry(cThick * 0.5, cThick * 0.52, cHeight, 16);
    const addJawCap = (x, z) => {
      const cap = new THREE.Mesh(jawGeo, cushionMat);
      cap.position.set(x, cY, z);
      cap.castShadow = true;
      cap.receiveShadow = true;
      this.tableMeshGroup.add(cap);
    };
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addJawCap(sx * (halfW - cornerMouth), sz * (halfL + cThick * 0.5));
        addJawCap(sx * (halfW + cThick * 0.5), sz * (halfL - cornerMouth));
      }
      addJawCap(sx * (halfW + cThick * 0.5), -midMouth);
      addJawCap(sx * (halfW + cThick * 0.5), midMouth);
    }

    // 6 Split Beveled Wooden Rails (stopping cleanly at the brass pocket plates — never crossing holes!)
    const railY = H + railHeight / 2 - 0.008;
    const endRailW = playW - spec.pocketRadius * 1.45;
    const sideRailStart = spec.pocketRadius * 0.92;
    const sideRailEnd = halfL - spec.pocketRadius * 0.72;
    const sideRailL = sideRailEnd - sideRailStart;
    const sideRailCenterZ = (sideRailStart + sideRailEnd) / 2;

    const addWoodRail = (w, l, x, z) => {
      const m = this._createBeveledRail(w, railHeight, l, woodMat, 0.007);
      m.position.set(x, railY, z);
      this.tableMeshGroup.add(m);
    };

    // 2 End wooden rails
    addWoodRail(endRailW, railThick, 0, -halfL - cThick - railThick / 2);
    addWoodRail(endRailW, railThick, 0, halfL + cThick + railThick / 2);

    // 4 Side wooden rails
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        addWoodRail(railThick, sideRailL, sx * (halfW + cThick + railThick / 2), sz * sideRailCenterZ);
      }
    }

    // Inlaid Brass / Pearl Sight Markers on top of wooden rails
    const sightGeo = new THREE.CylinderGeometry(0.0065, 0.0065, 0.002, 12);
    const sightY = H + railHeight - 0.0075;
    for (const sz of [-1, 1]) {
      for (const frac of [-0.25, 0, 0.25]) {
        const dot = new THREE.Mesh(sightGeo, brassMat);
        dot.position.set(frac * playW, sightY, sz * (halfL + cThick + railThick * 0.5));
        this.tableMeshGroup.add(dot);
      }
    }
    for (const sx of [-1, 1]) {
      for (const frac of [-0.375, -0.25, -0.125, 0.125, 0.25, 0.375]) {
        const dot = new THREE.Mesh(sightGeo, brassMat);
        dot.position.set(sx * (halfW + cThick + railThick * 0.5), sightY, frac * playL);
        this.tableMeshGroup.add(dot);
      }
    }

    // Brass Tournament Nameplate on Baulk End Rail
    const plaque = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.024, 0.006), brassMat);
    plaque.position.set(0, railY, halfL + cThick + railThick + 0.001);
    this.tableMeshGroup.add(plaque);

    // =========================================================
    // 4. DEEP 3D RECESSED POCKETS + BRASS PLATES + HANGING NETS
    // =========================================================
    const netProfile = [
      new THREE.Vector2(0.008, -0.145),
      new THREE.Vector2(0.036, -0.135),
      new THREE.Vector2(0.044, -0.095),
      new THREE.Vector2(0.049, -0.045),
      new THREE.Vector2(0.053, 0.0),
    ];
    const baseNetGeo = new THREE.LatheGeometry(netProfile, 20);

    for (const p of geom.pockets) {
      const r = p.r * 1.03;
      const isMiddle = p.id === 'ml' || p.id === 'mr';
      const outX = p.x < 0 ? -1 : 1;
      const outZ = isMiddle ? 0 : (p.z < 0 ? -1 : 1);
      const outAngle = Math.atan2(outX, outZ);

      const pGroup = new THREE.Group();
      pGroup.position.set(p.x, H, p.z);
      pGroup.rotation.y = outAngle;
      this.tableMeshGroup.add(pGroup);

      // 4a. Deep recessed inner dark pocket sleeve (extends 15cm DOWN into the table!)
      const wellDepth = 0.15;
      const wellMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(r, r * 0.9, wellDepth, 28, 1, true),
        pocketWellMat
      );
      wellMesh.position.y = -wellDepth / 2;
      pGroup.add(wellMesh);

      // 4b. Pitch-black recessed pocket floor
      const bottomDisc = new THREE.Mesh(
        new THREE.CircleGeometry(r * 0.92, 24),
        pocketBottomMat
      );
      bottomDisc.rotation.x = -Math.PI / 2;
      bottomDisc.position.y = -wellDepth + 0.003;
      pGroup.add(bottomDisc);

      // 4c. Subtle beveled cloth lip around the hole drop-off
      const clothLip = new THREE.Mesh(
        new THREE.TorusGeometry(r + 0.002, 0.0045, 8, 28),
        clothLipMat
      );
      clothLip.rotation.x = Math.PI / 2;
      clothLip.position.y = -0.002;
      pGroup.add(clothLip);

      // 4d. Outer Curved Leather Hood + Brass Pocket Plate (wraps ONLY the rail side!)
      const arcSpan = isMiddle ? Math.PI * 1.06 : Math.PI * 1.24;
      const hoodR = r + 0.012;

      // Dark leather inner wall rising from cloth to top of rail
      const leatherHood = new THREE.Mesh(
        new THREE.CylinderGeometry(hoodR, hoodR, 0.052, 24, 1, true, -arcSpan / 2, arcSpan),
        leatherMat
      );
      leatherHood.position.y = 0.022;
      pGroup.add(leatherHood);

      // Top polished brass pocket plate covering the outer corner/side rail junction
      const plateGeo = new THREE.RingGeometry(hoodR, hoodR + 0.056, 24, 1, 0, arcSpan);
      plateGeo.rotateX(-Math.PI / 2);
      plateGeo.rotateY(-(arcSpan / 2 + Math.PI / 2));
      const plateMesh = new THREE.Mesh(plateGeo, brassMat);
      plateMesh.position.y = railHeight - 0.0065;
      pGroup.add(plateMesh);

      // Polished Brass Curved Pocket Lip (flush with top of wooden rail)
      const lipGeo = new THREE.TorusGeometry(hoodR + 0.006, 0.012, 12, 26, arcSpan);
      lipGeo.rotateX(Math.PI / 2);
      lipGeo.rotateY(arcSpan / 2 - Math.PI / 2);
      const brassPlate = new THREE.Mesh(lipGeo, brassMat);
      brassPlate.position.y = railHeight - 0.008;
      pGroup.add(brassPlate);

      // Outer curved leather/wood backing wall wrapping the exterior of the pocket plate
      const outerSkirt = new THREE.Mesh(
        new THREE.CylinderGeometry(hoodR + 0.056, hoodR + 0.056, railHeight + 0.012, 24, 1, true, -arcSpan / 2, arcSpan),
        leatherMat
      );
      outerSkirt.position.y = railHeight / 2 - 0.012;
      pGroup.add(outerSkirt);

      // 4e. Hanging Woven Cotton Net + Leather Bottom Cup underneath table
      const netScale = r / 0.055;
      const netMesh = new THREE.Mesh(baseNetGeo, pocketNetMat);
      netMesh.scale.set(netScale, 1.0, netScale);
      netMesh.position.y = -0.14;
      pGroup.add(netMesh);

      const leatherCup = new THREE.Mesh(
        new THREE.SphereGeometry(r * 0.68, 16, 10, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45),
        leatherMat
      );
      leatherCup.position.y = -0.255;
      pGroup.add(leatherCup);

      const netBrassRing = new THREE.Mesh(
        new THREE.TorusGeometry(r * 0.96, 0.0045, 8, 22),
        brassMat
      );
      netBrassRing.rotation.x = Math.PI / 2;
      netBrassRing.position.y = -0.142;
      pGroup.add(netBrassRing);
    }

    // =========================================================
    // 5. RECESSED MULTI-TIER APRON & LED STRIP
    // =========================================================
    // Recessed strictly inside the 6 pocket wells so pockets & nets hang completely clear!
    const apronW = playW - 0.14;
    const apronL = playL - 0.14;
    const apronMesh = this._createBeveledRail(apronW, apronHeight, apronL, woodMat, 0.008);
    apronMesh.position.set(0, H - slateDepth - apronHeight / 2 + 0.004, 0);
    this.tableMeshGroup.add(apronMesh);

    const trimBand = new THREE.Mesh(
      new THREE.BoxGeometry(apronW + 0.014, 0.016, apronL + 0.014),
      darkApronMat
    );
    trimBand.position.set(0, H - slateDepth - apronHeight + 0.012, 0);
    this.tableMeshGroup.add(trimBand);

    const brassBand = new THREE.Mesh(
      new THREE.BoxGeometry(apronW + 0.018, 0.007, apronL + 0.018),
      brassMat
    );
    brassBand.position.set(0, H - slateDepth - apronHeight + 0.028, 0);
    this.tableMeshGroup.add(brassBand);

    if (theme.ledColor) {
      const ledMat = new THREE.MeshBasicMaterial({ color: theme.ledColor });
      const ledY = H - slateDepth - 0.004;
      const addLed = (w, h, l, x, z) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, l), ledMat);
        m.position.set(x, ledY, z);
        this.tableMeshGroup.add(m);
      };
      addLed(apronW + 0.025, 0.011, 0.011, 0, -apronL / 2 - 0.006);
      addLed(apronW + 0.025, 0.011, 0.011, 0, apronL / 2 + 0.006);
      addLed(0.011, 0.011, apronL + 0.025, -apronW / 2 - 0.006, 0);
      addLed(0.011, 0.011, apronL + 0.025, apronW / 2 + 0.006, 0);
    }

    // =========================================================
    // 6. TURNED TOURNAMENT LEGS (6 legs 8/10ft, 8 legs 12ft)
    // =========================================================
    const legHeight = H - slateDepth - apronHeight + 0.015;
    const legProfile = [
      new THREE.Vector2(0.001, 0.0),
      new THREE.Vector2(0.048, 0.0),
      new THREE.Vector2(0.052, 0.025),
      new THREE.Vector2(0.042, 0.042),
      new THREE.Vector2(0.046, 0.09),
      new THREE.Vector2(0.038, legHeight * 0.24),
      new THREE.Vector2(0.056, legHeight * 0.56),
      new THREE.Vector2(0.064, legHeight * 0.78),
      new THREE.Vector2(0.052, legHeight * 0.84),
      new THREE.Vector2(0.068, legHeight * 0.89),
      new THREE.Vector2(0.064, legHeight),
      new THREE.Vector2(0.001, legHeight),
    ];
    const turnedLegGeo = new THREE.LatheGeometry(legProfile, 20);
    const brassFootGeo = new THREE.CylinderGeometry(0.046, 0.054, 0.036, 20);
    const legX = apronW / 2 - 0.085;
    const legZPositions =
      spec.legs === 8
        ? [-apronL / 2 + 0.14, -apronL / 6, apronL / 6, apronL / 2 - 0.14]
        : [-apronL / 2 + 0.14, 0, apronL / 2 - 0.14];

    for (const lz of legZPositions) {
      for (const lx of [-legX, legX]) {
        const leg = new THREE.Mesh(turnedLegGeo, woodMat);
        leg.position.set(lx, 0, lz);
        leg.castShadow = true;
        leg.receiveShadow = true;
        this.tableMeshGroup.add(leg);

        const foot = new THREE.Mesh(brassFootGeo, brassMat);
        foot.position.set(lx, 0.018, lz);
        this.tableMeshGroup.add(foot);
      }
    }

    // =========================================================
    // 7. AR FLOOR CALIBRATION GRID & CENTER ANCHOR MARKER
    // =========================================================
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
    const geom = getTableGeometry(this.sizeKey);
    const H = geom.spec.height;
    const ballY = H + BALL_RADIUS;

    const activeIds = new Set(balls.map((b) => b.id));
    for (const [id, mesh] of this.ballMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.ballsGroup.remove(mesh);
        this.ballMeshes.delete(id);
        this.droppingBalls.delete(id);
        this._prevPotted.delete(id);
      }
    }

    for (const b of balls) {
      let mesh = this.ballMeshes.get(b.id);
      if (!mesh) {
        const geo = new THREE.SphereGeometry(BALL_RADIUS, 28, 28);
        const mat = new THREE.MeshPhysicalMaterial({
          color: b.color,
          roughness: 0.09,
          metalness: 0.04,
          clearcoat: 1.0,
          clearcoatRoughness: 0.05,
        });
        mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        this.ballsGroup.add(mesh);
        this.ballMeshes.set(b.id, mesh);
      }

      const wasPotted = this._prevPotted.get(b.id) || false;
      if (b.potted && !wasPotted) {
        // Trigger realistic gravity drop into the nearest recessed pocket well
        let nearest = geom.pockets[0];
        let bestD = Infinity;
        for (const p of geom.pockets) {
          const d = Math.hypot(b.x - p.x, b.z - p.z);
          if (d < bestD) {
            bestD = d;
            nearest = p;
          }
        }
        this.droppingBalls.set(b.id, {
          x: b.x,
          y: ballY,
          z: b.z,
          px: nearest.x,
          pz: nearest.z,
          vy: -0.15,
          elapsed: 0,
        });
      } else if (!b.potted) {
        this.droppingBalls.delete(b.id);
      }
      this._prevPotted.set(b.id, Boolean(b.potted));

      if (b.potted) {
        const drop = this.droppingBalls.get(b.id);
        if (drop) {
          drop.elapsed += dt;
          const pull = Math.min(1, dt * 14);
          drop.x += (drop.px - drop.x) * pull;
          drop.z += (drop.pz - drop.z) * pull;
          drop.vy -= 9.81 * dt;
          drop.y += drop.vy * dt;
          mesh.visible = true;
          mesh.position.set(drop.x, drop.y, drop.z);
          if (drop.y < H - 0.13 || drop.elapsed > 0.32) {
            this.droppingBalls.delete(b.id);
            mesh.visible = false;
          }
        } else {
          mesh.visible = false;
        }
      } else {
        mesh.visible = true;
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
    if (this._pendingVisualResult && this.deviceOrient.hasGyro) {
      const pending = this._pendingVisualResult;
      this._pendingVisualResult = null;
      this.pendingYawCalibration = false;
      this.applyVisualAnchorResult(pending, false);
    } else if (this.pendingYawCalibration && this.deviceOrient.hasGyro) {
      this.pendingYawCalibration = false;
      this._calibrateYawOffset(Boolean(this._pendingUseCompassDelta));
      this.resetWalkPosition();
    }
  }

  _calibrateYawOffset(useCompassDelta = false) {
    if (!this.deviceOrient.hasGyro) return;
    this.deviceOrient.yawOffsetRad = 0;
    const rawFwd = this._getHorizontalForwardXZ();
    const rawYaw = Math.atan2(-rawFwd.x, -rawFwd.z);

    let desiredYaw = 0;
    if (useCompassDelta && this.deviceOrient.headingDeg !== null && typeof this.sharedAnchor.headingDeg === 'number') {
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

    this._euler.set(beta, alpha, -gamma, 'YXZ');
    this._qDevice.setFromEuler(this._euler);
    this._qDevice.multiply(this._q1);

    // Self-calibrating World-UP (+Y) screen orientation resolver:
    // Automatically locks the exact 0°/90°/-90°/180° screen roll so the 3D table horizon
    // is ALWAYS flat and level on every iPadOS / iOS / Android model, regardless of
    // whether Safari reports portrait-native or landscape-native IMU angles.
    this._tmpRight.set(1, 0, 0).applyQuaternion(this._qDevice);
    this._tmpUp.set(0, 1, 0).applyQuaternion(this._qDevice);
    const ry = this._tmpRight.y;
    const uy = this._tmpUp.y;

    if (Math.hypot(ry, uy) > 0.35) {
      let bestAngle = 0;
      let bestUp = uy;
      if (ry > bestUp) { bestUp = ry; bestAngle = 90; }
      if (-ry > bestUp) { bestUp = -ry; bestAngle = -90; }
      if (-uy > bestUp) { bestUp = -uy; bestAngle = 180; }

      if (this.deviceOrient.resolvedScreenAngle === null) {
        this.deviceOrient.resolvedScreenAngle = bestAngle;
      } else if (bestAngle !== this.deviceOrient.resolvedScreenAngle) {
        const curRad = THREE.MathUtils.degToRad(this.deviceOrient.resolvedScreenAngle);
        const curUp = Math.sin(curRad) * ry + Math.cos(curRad) * uy;
        if (bestUp > 0.55 && bestUp > curUp + 0.25) {
          this.deviceOrient.resolvedScreenAngle = bestAngle;
        }
      }
    }

    const finalAngle = this.deviceOrient.resolvedScreenAngle !== null
      ? this.deviceOrient.resolvedScreenAngle
      : (this.deviceOrient.screenAngle || 0);
    const orient = THREE.MathUtils.degToRad(finalAngle);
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
  applySharedAnchor(anchor, useCompassDelta = false) {
    this.sharedAnchor = { ...this.sharedAnchor, ...anchor, locked: true };
    this.worldLocked = true;
    this._pendingUseCompassDelta = useCompassDelta;
    this.tablePose.rotY = this.sharedAnchor.rotY || 0;
    this.tablePose.x = 0;
    this.tablePose.y = 0;
    this.tablePose.z = 0;
    this.applyTablePose();

    if (this.deviceOrient.hasGyro) {
      this.pendingYawCalibration = false;
      this._calibrateYawOffset(useCompassDelta);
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
  applyVisualAnchorResult(result, smooth = false) {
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

    const tx = Number(relT[0]) || 0;
    const tz = Number(relT[2]) || 0;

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

    if (!this.deviceOrient.hasGyro) {
      // Defer visual lock until first iOS Safari gyro packet arrives
      this._pendingVisualResult = result;
      return;
    }

    const prevYawOffset = this.deviceOrient.yawOffsetRad;
    this.deviceOrient.yawOffsetRad = 0;
    const rawFwd = this._getHorizontalForwardXZ();
    const rawYaw = Math.atan2(-rawFwd.x, -rawFwd.z);
    const targetYawOffset = deltaYaw - rawYaw;

    // Camera position in Host/Table world frame (Host anchored at x=0, z=+baseDist looking -Z)
    let targetX = Math.max(-4.5, Math.min(4.5, tx));
    let targetZ = Math.max(-4.5, Math.min(4.5, baseDist - tz));

    // Keep camera outside solid table footprint
    const spec = TABLE_SIZES[this.sizeKey] || TABLE_SIZES['12ft'];
    const minHalfX = spec.outerWidth / 2 + 0.32;
    const minHalfZ = spec.outerLength / 2 + 0.32;
    if (Math.abs(targetX) < minHalfX && Math.abs(targetZ) < minHalfZ) {
      const pushX = minHalfX - Math.abs(targetX);
      const pushZ = minHalfZ - Math.abs(targetZ);
      if (pushX < pushZ) targetX = Math.sign(targetX || 1) * minHalfX;
      else targetZ = Math.sign(targetZ || 1) * minHalfZ;
    }

    if (smooth) {
      // Smooth shortest-angle drift correction & gentle position update (zero jitter!)
      let dYaw = ((targetYawOffset - prevYawOffset + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      this.deviceOrient.yawOffsetRad = prevYawOffset + dYaw * 0.35;
      this.playerWalkPos.x += (targetX - this.playerWalkPos.x) * 0.35;
      this.playerWalkPos.z += (targetZ - this.playerWalkPos.z) * 0.35;
    } else {
      this.deviceOrient.yawOffsetRad = targetYawOffset;
      this.playerWalkPos.x = targetX;
      this.playerWalkPos.y = 1.52;
      this.playerWalkPos.z = targetZ;
      this._camPosSmooth.set(targetX, 1.52, targetZ);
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
