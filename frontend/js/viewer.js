/**
 * 3D CAD Studio — Three.js WebGL CAD Viewer Module
 * Handles 3D rendering, OrbitControls, materials, lighting, CAD edges, and snapshots.
 */

export class CADViewer {
  constructor(containerId) {
    this.container = document.getElementById(containerId);
    if (!this.container) {
      throw new Error(`Container #${containerId} not found`);
    }

    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.controls = null;

    this.mesh = null;
    this.edgeLines = null;
    this.bboxHelper = null;
    this.grid = null;

    this.maxDim = 100;
    this.materials = {};
    this.currentMaterialKey = 'cad_blue';
    this.theme = 'dark';

    // Interactive 3D picking, measurement & section clipping
    this.stlCenterOffset = new THREE.Vector3(0, 0, 0);
    this.pointerMode = 'orbit'; // 'orbit' | 'pick' | 'measure'
    this.raycaster = new THREE.Raycaster();
    this.pointerDownPos = { x: 0, y: 0 };
    this.pickMarker = null;
    this.measureGroup = new THREE.Group();
    this.measurePoints = [];
    this.onPickCallback = null;
    this.onMeasureCallback = null;
    this.onMeasureStepCallback = null;
    this.onMissCallback = null;
    this.onSketchDrawCallback = null;
    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 10000);
    this.clippingEnabled = false;

    // CATIA Reference Planes, Axis Triad & 3D Sketcher
    this.cadRoot = new THREE.Group();
    this.cadRoot.rotation.x = -Math.PI / 2;
    this.planesGroup = new THREE.Group();
    this.sketchGroup = new THREE.Group();
    this.refPlanesVisible = true;
    this.sketchCfg = {
      active: false,
      plane: 'XY',
      offset: 0,
      shape: 'rect',
      u: 0,
      v: 0,
      width: 40,
      height: 30,
      diameter: 30,
      angle: 0,
      points: [],
      snap: 1,
      constraints: {},
    };
    this._sketchClicks = [];

    this.init();
  }

  init() {
    const W = this.container.clientWidth || 800;
    const H = this.container.clientHeight || 550;

    // 1. Scene
    this.scene = new THREE.Scene();

    // 2. Camera
    this.camera = new THREE.PerspectiveCamera(40, W / H, 0.1, 10000);
    this.camera.position.set(120, 100, 140);

    // 3. Renderer
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.setSize(W, H);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.localClippingEnabled = true;
    this.container.appendChild(this.renderer.domElement);

    this.scene.add(this.measureGroup);
    this.cadRoot.add(this.planesGroup);
    this.cadRoot.add(this.sketchGroup);
    this.scene.add(this.cadRoot);
    this._rebuildRefPlanes();
    this._bindPointerEvents();

    // 4. Controls
    this.controls = new THREE.OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.06;
    this.controls.screenSpacePanning = true;

    // 5. Lighting
    const ambientLight = new THREE.HemisphereLight(0xffffff, 0x1a2333, 0.65);
    this.scene.add(ambientLight);

    this.mainLight = new THREE.DirectionalLight(0xffffff, 0.95);
    this.mainLight.position.set(180, 260, 200);
    this.mainLight.castShadow = true;
    this.scene.add(this.mainLight);

    const fillLight = new THREE.DirectionalLight(0x79c0ff, 0.45);
    fillLight.position.set(-180, -60, -180);
    this.scene.add(fillLight);

    const rimLight = new THREE.DirectionalLight(0xffffff, 0.35);
    rimLight.position.set(0, 200, -220);
    this.scene.add(rimLight);

    // 6. Materials
    this.materials = {
      cad_blue: new THREE.MeshStandardMaterial({
        color: 0x388bfd,
        metalness: 0.25,
        roughness: 0.28,
        side: THREE.DoubleSide,
      }),
      steel: new THREE.MeshStandardMaterial({
        color: 0xd0d7de,
        metalness: 0.85,
        roughness: 0.18,
        side: THREE.DoubleSide,
      }),
      brass: new THREE.MeshStandardMaterial({
        color: 0xe3b341,
        metalness: 0.72,
        roughness: 0.32,
        side: THREE.DoubleSide,
      }),
      dark: new THREE.MeshStandardMaterial({
        color: 0x21262d,
        metalness: 0.35,
        roughness: 0.45,
        side: THREE.DoubleSide,
      }),
      orange: new THREE.MeshStandardMaterial({
        color: 0xf0883e,
        metalness: 0.2,
        roughness: 0.35,
        side: THREE.DoubleSide,
      }),
    };

    // 7. Initial empty grid
    this.grid = new THREE.GridHelper(200, 20, 0x30363d, 0x161b22);
    this.grid.position.y = -10;
    this.scene.add(this.grid);

    // 8. Resize observer
    if (window.ResizeObserver) {
      new ResizeObserver(() => this.onResize()).observe(this.container);
    } else {
      window.addEventListener('resize', () => this.onResize());
    }

    // 9. Animation loop
    this.animate = this.animate.bind(this);
    requestAnimationFrame(this.animate);
  }

  animate() {
    requestAnimationFrame(this.animate);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  onResize() {
    const W = this.container.clientWidth;
    const H = this.container.clientHeight;
    if (!W || !H) return;
    this.camera.aspect = W / H;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(W, H);
  }

  /**
   * Load STL geometry from base64 string or ArrayBuffer
   */
  loadSTL(stlData) {
    try {
      let buffer;
      if (typeof stlData === 'string') {
        const binary = atob(stlData);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        buffer = bytes.buffer;
      } else {
        buffer = stlData;
      }

      const loader = new THREE.STLLoader();
      const geometry = loader.parse(buffer);
      geometry.computeVertexNormals();
      geometry.computeBoundingBox();
      geometry.boundingBox.getCenter(this.stlCenterOffset);
      geometry.center();

      // Bounding calculation (after center)
      geometry.computeBoundingBox();
      const bbox = geometry.boundingBox;
      const dx = bbox.max.x - bbox.min.x;
      const dy = bbox.max.y - bbox.min.y;
      const dz = bbox.max.z - bbox.min.z;
      this.maxDim = Math.max(dx, dy, dz, 10);

      // Clean old mesh
      if (this.mesh) {
        this.scene.remove(this.mesh);
        if (this.mesh.geometry) this.mesh.geometry.dispose();
      }
      if (this.bboxHelper) {
        this.scene.remove(this.bboxHelper);
      }
      if (this.grid) {
        this.scene.remove(this.grid);
      }

      // Create new mesh
      const mat = this.materials[this.currentMaterialKey] || this.materials.cad_blue;
      this.mesh = new THREE.Mesh(geometry, mat);
      this.mesh.castShadow = true;
      this.mesh.receiveShadow = true;

      // CadQuery Z-up coordinate system: rotate -90° around X so CAD Z becomes Three.js Y
      this.mesh.rotation.x = -Math.PI / 2;
      this.scene.add(this.mesh);

      // Mechanical feature edges
      const edgeGeo = new THREE.EdgesGeometry(geometry, 28);
      const edgeMat = new THREE.LineBasicMaterial({ color: 0x091427, linewidth: 1.2 });
      this.edgeLines = new THREE.LineSegments(edgeGeo, edgeMat);
      this.mesh.add(this.edgeLines);

      // Bounding box helper
      this.bboxHelper = new THREE.BoxHelper(this.mesh, 0x58a6ff);
      this.bboxHelper.visible = false;
      this.scene.add(this.bboxHelper);

      // Ground grid positioned underneath
      const gridY = -dz / 2 - (this.maxDim * 0.005);
      const gridColors = this.theme === 'light' ? [0x94a3b8, 0xcbd5e1] : [0x30363d, 0x161b22];
      this.grid = new THREE.GridHelper(this.maxDim * 2.5, 24, gridColors[0], gridColors[1]);
      this.grid.position.y = gridY;
      this.scene.add(this.grid);

      // Align cadRoot to true CadQuery (0,0,0) origin & rebuild reference planes
      this.cadRoot.position.copy(
        this.stlCenterOffset.clone().negate().applyEuler(new THREE.Euler(-Math.PI / 2, 0, 0))
      );
      this._rebuildRefPlanes();
      this._renderSketchPreview();

      // Clear previous pick/measure markers
      this.clearMarkers();

      // Position camera
      this.setView('iso');

      // Return stats
      const triCount = geometry.attributes.position.count / 3;
      return {
        triangles: Math.round(triCount),
        bbox: { dx, dy, dz },
      };
    } catch (err) {
      console.error('CADViewer.loadSTL error:', err);
      throw err;
    }
  }

  setView(viewName) {
    this.controls.autoRotate = false;
    const d = this.maxDim * 2.0;

    switch (viewName) {
      case 'top':
        this.camera.position.set(0, d * 1.6, 0.001);
        break;
      case 'front':
        this.camera.position.set(0, 0, d * 1.6);
        break;
      case 'right':
        this.camera.position.set(d * 1.6, 0, 0);
        break;
      case 'iso':
      case 'reset':
      default:
        this.camera.position.set(d * 0.85, d * 0.75, d * 0.95);
        break;
    }

    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  setMaterial(key) {
    if (this.materials[key] && this.mesh) {
      this.currentMaterialKey = key;
      this.mesh.material = this.materials[key];
    }
  }

  setTheme(theme) {
    this.theme = theme === 'light' ? 'light' : 'dark';
    if (this.grid) {
      const wasVisible = this.grid.visible;
      const posY = this.grid.position.y;
      this.scene.remove(this.grid);
      const colors = this.theme === 'light' ? [0x94a3b8, 0xcbd5e1] : [0x30363d, 0x161b22];
      this.grid = new THREE.GridHelper(this.maxDim * 2.5, 24, colors[0], colors[1]);
      this.grid.position.y = posY;
      this.grid.visible = wasVisible;
      this.scene.add(this.grid);
    }
  }

  toggleEdges(forceState) {
    if (!this.edgeLines) return false;
    this.edgeLines.visible = forceState !== undefined ? forceState : !this.edgeLines.visible;
    return this.edgeLines.visible;
  }

  toggleBBox(forceState) {
    if (!this.bboxHelper) return false;
    this.bboxHelper.visible = forceState !== undefined ? forceState : !this.bboxHelper.visible;
    return this.bboxHelper.visible;
  }

  toggleGrid(forceState) {
    if (!this.grid) return false;
    this.grid.visible = forceState !== undefined ? forceState : !this.grid.visible;
    return this.grid.visible;
  }

  toggleAutoRotate() {
    this.controls.autoRotate = !this.controls.autoRotate;
    this.controls.autoRotateSpeed = 2.0;
    return this.controls.autoRotate;
  }

  takeSnapshot(filename = 'cad_render.png') {
    this.renderer.render(this.scene, this.camera);
    const dataURL = this.renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a');
    a.href = dataURL;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  }

  // ── Interactive 3D Pick, Measure & Section Clipping ───────────────────────
  setPointerMode(mode) {
    this.pointerMode = mode || 'orbit';
    this.renderer.domElement.style.cursor = this.pointerMode === 'orbit' ? 'grab' : 'crosshair';
    if (this.pointerMode === 'measure') {
      this.measurePoints = [];
      this._clearGroup(this.measureGroup);
    }
  }

  setClipping(enabled, ratio = 0.5) {
    this.clippingEnabled = Boolean(enabled);
    if (this.clippingEnabled) {
      const halfY = (this.mesh && this.mesh.geometry && this.mesh.geometry.boundingBox)
        ? (this.mesh.geometry.boundingBox.max.z - this.mesh.geometry.boundingBox.min.z) / 2
        : this.maxDim / 2;
      const cutY = -halfY + ratio * (halfY * 2 + 1);
      this.clipPlane.constant = cutY;
      Object.values(this.materials).forEach((m) => {
        m.clippingPlanes = [this.clipPlane];
      });
    } else {
      Object.values(this.materials).forEach((m) => {
        m.clippingPlanes = [];
      });
    }
  }

  clearMarkers() {
    if (this.pickMarker) {
      this.scene.remove(this.pickMarker);
      this.pickMarker = null;
    }
    this.measurePoints = [];
    this._clearGroup(this.measureGroup);
  }

  _clearGroup(grp) {
    while (grp.children.length > 0) {
      const child = grp.children[0];
      grp.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    }
  }

  _bindPointerEvents() {
    const dom = this.renderer.domElement;
    dom.addEventListener('pointerdown', (e) => {
      this.pointerDownPos = { x: e.clientX, y: e.clientY };
    });
    dom.addEventListener('pointerup', (e) => {
      if (this.pointerMode === 'orbit') return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const distMoved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (distMoved > 15) return; // Ignore orbit drags

      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);

      // Sketch mode: intersect active CATIA plane (XY / YZ / XZ + offset)
      if (this.pointerMode === 'sketch') {
        this._handleSketchClick();
        return;
      }

      if (!this.mesh) return;
      const hits = this.raycaster.intersectObject(this.mesh, false);
      if (!hits.length) {
        if (this.onMissCallback) this.onMissCallback(this.pointerMode);
        return;
      }

      const hit = hits[0];
      const worldPt = hit.point.clone();
      const localPt = this.mesh.worldToLocal(worldPt.clone());
      const cadPt = localPt.add(this.stlCenterOffset);

      if (this.pointerMode === 'pick') {
        const n = hit.face ? hit.face.normal : new THREE.Vector3(0, 0, 1);
        let face = '>Z';
        if (Math.abs(n.z) >= Math.abs(n.x) && Math.abs(n.z) >= Math.abs(n.y)) {
          face = n.z >= 0 ? '>Z' : '<Z';
        } else if (Math.abs(n.x) >= Math.abs(n.y)) {
          face = n.x >= 0 ? '>X' : '<X';
        } else {
          face = n.y >= 0 ? '>Y' : '<Y';
        }

        if (this.pickMarker) this.scene.remove(this.pickMarker);
        const r = Math.max(this.maxDim * 0.024, 1.4);
        const sphere = new THREE.Mesh(
          new THREE.SphereGeometry(r, 16, 16),
          new THREE.MeshBasicMaterial({ color: 0x00e5ff, depthTest: false })
        );
        sphere.renderOrder = 999;
        sphere.position.copy(worldPt);
        this.pickMarker = sphere;
        this.scene.add(this.pickMarker);

        if (this.onPickCallback) {
          this.onPickCallback({
            x: Number(cadPt.x.toFixed(2)),
            y: Number(cadPt.y.toFixed(2)),
            z: Number(cadPt.z.toFixed(2)),
            face,
          });
        }
      } else if (this.pointerMode === 'measure') {
        if (this.measurePoints.length >= 2) {
          this.measurePoints = [];
          this._clearGroup(this.measureGroup);
        }
        const r = Math.max(this.maxDim * 0.02, 1.2);
        const dot = new THREE.Mesh(
          new THREE.SphereGeometry(r, 14, 14),
          new THREE.MeshBasicMaterial({ color: 0xf0883e, depthTest: false })
        );
        dot.renderOrder = 999;
        dot.position.copy(worldPt);
        this.measureGroup.add(dot);
        this.measurePoints.push({ world: worldPt, cad: cadPt });

        if (this.measurePoints.length === 1 && this.onMeasureStepCallback) {
          this.onMeasureStepCallback({
            x: Number(cadPt.x.toFixed(2)),
            y: Number(cadPt.y.toFixed(2)),
            z: Number(cadPt.z.toFixed(2)),
          });
        } else if (this.measurePoints.length === 2) {
          const [a, b] = this.measurePoints;
          const lineGeo = new THREE.BufferGeometry().setFromPoints([a.world, b.world]);
          const lineMat = new THREE.LineBasicMaterial({ color: 0xf0883e, depthTest: false });
          const line = new THREE.Line(lineGeo, lineMat);
          line.renderOrder = 999;
          this.measureGroup.add(line);

          const dx = Math.abs(b.cad.x - a.cad.x);
          const dy = Math.abs(b.cad.y - a.cad.y);
          const dz = Math.abs(b.cad.z - a.cad.z);
          const distance = a.cad.distanceTo(b.cad);
          if (this.onMeasureCallback) {
            this.onMeasureCallback({
              p1: a.cad,
              p2: b.cad,
              dx: Number(dx.toFixed(2)),
              dy: Number(dy.toFixed(2)),
              dz: Number(dz.toFixed(2)),
              distance: Number(distance.toFixed(2)),
            });
          }
        }
      }
    });
  }

  // ── CATIA Reference Planes (XY / YZ / XZ), XYZ Triad & 3D Sketcher ────────
  toggleRefPlanes(forceState) {
    this.refPlanesVisible = forceState !== undefined ? Boolean(forceState) : !this.refPlanesVisible;
    this.planesGroup.visible = this.refPlanesVisible;
    return this.refPlanesVisible;
  }

  setNormalView(plane = 'XY', offset = 0) {
    this.controls.autoRotate = false;
    const d = this.maxDim * 2.1;
    const p = (plane || 'XY').toUpperCase();
    // Remember Three.js Y = CadQuery Z, Three.js Z = -CadQuery Y
    if (p === 'YZ') {
      this.camera.position.set(d * 1.45, 0, 0);
    } else if (p === 'XZ' || p === 'ZX') {
      this.camera.position.set(0, 0, -d * 1.45);
    } else {
      this.camera.position.set(0, d * 1.45, 0.001);
    }
    this.controls.target.set(0, 0, 0);
    this.controls.update();
  }

  setSketchConfig(cfg) {
    this.sketchCfg = { ...this.sketchCfg, ...(cfg || {}) };
    if (!this.sketchCfg.active) {
      this._sketchClicks = [];
    }
    this._rebuildRefPlanes();
    this._renderSketchPreview();
  }

  resetSketchDrawing() {
    this._sketchClicks = [];
    if (this.sketchCfg.shape === 'polygon') {
      this.sketchCfg.points = [];
    }
    this._renderSketchPreview();
  }

  _rebuildRefPlanes() {
    this._clearGroup(this.planesGroup);
    const size = Math.max(this.maxDim * 1.35, 80);

    // 1. RGB XYZ Axis Triad at CadQuery origin (X=Red, Y=Green, Z=Blue)
    const triad = new THREE.AxesHelper(size * 0.55);
    this.planesGroup.add(triad);

    // 2. Three CATIA Reference Planes (XY=Blue, YZ=Green, XZ=Red)
    const activePlane = this.sketchCfg.active ? (this.sketchCfg.plane || 'XY').toUpperCase() : null;
    const activeOffset = Number(this.sketchCfg.offset || 0);

    const defs = [
      { id: 'XY', color: 0x388bfd, rot: [0, 0, 0], pos: [0, 0, activePlane === 'XY' ? activeOffset : 0] },
      { id: 'YZ', color: 0x3fb950, rot: [0, Math.PI / 2, 0], pos: [activePlane === 'YZ' ? activeOffset : 0, 0, 0] },
      { id: 'XZ', color: 0xf85149, rot: [Math.PI / 2, 0, 0], pos: [0, activePlane === 'XZ' || activePlane === 'ZX' ? activeOffset : 0, 0] },
    ];

    for (const d of defs) {
      const isAct = activePlane === d.id || (activePlane === 'ZX' && d.id === 'XZ');
      const planeGeo = new THREE.PlaneGeometry(size, size);
      const planeMat = new THREE.MeshBasicMaterial({
        color: isAct ? 0x00e5ff : d.color,
        transparent: true,
        opacity: isAct ? 0.14 : 0.045,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(planeGeo, planeMat);
      mesh.rotation.set(d.rot[0], d.rot[1], d.rot[2]);
      mesh.position.set(d.pos[0], d.pos[1], d.pos[2]);

      const edges = new THREE.EdgesGeometry(planeGeo);
      const lineMat = new THREE.LineBasicMaterial({
        color: isAct ? 0x00e5ff : d.color,
        transparent: true,
        opacity: isAct ? 0.95 : 0.45,
      });
      mesh.add(new THREE.LineSegments(edges, lineMat));
      this.planesGroup.add(mesh);
    }

    this.planesGroup.visible = this.refPlanesVisible || Boolean(this.sketchCfg.active);
  }

  _snapVal(val) {
    const step = Number(this.sketchCfg.snap || 0);
    if (!step || step <= 0) return Number(val.toFixed(2));
    return Number((Math.round(val / step) * step).toFixed(2));
  }

  _uvToCad(u, v) {
    const p = (this.sketchCfg.plane || 'XY').toUpperCase();
    const off = Number(this.sketchCfg.offset || 0);
    if (p === 'YZ') return new THREE.Vector3(off, u, v);
    if (p === 'XZ' || p === 'ZX') return new THREE.Vector3(u, off, v);
    return new THREE.Vector3(u, v, off);
  }

  _cadToUv(cadPt) {
    const p = (this.sketchCfg.plane || 'XY').toUpperCase();
    if (p === 'YZ') return [cadPt.y, cadPt.z];
    if (p === 'XZ' || p === 'ZX') return [cadPt.x, cadPt.z];
    return [cadPt.x, cadPt.y];
  }

  _handleSketchClick() {
    const p = (this.sketchCfg.plane || 'XY').toUpperCase();
    const off = Number(this.sketchCfg.offset || 0);

    // Build mathematical plane in cadRoot local space, then transform to world space
    let localNormal = new THREE.Vector3(0, 0, 1);
    let localAnchor = new THREE.Vector3(0, 0, off);
    if (p === 'YZ') {
      localNormal = new THREE.Vector3(1, 0, 0);
      localAnchor = new THREE.Vector3(off, 0, 0);
    } else if (p === 'XZ' || p === 'ZX') {
      localNormal = new THREE.Vector3(0, 1, 0);
      localAnchor = new THREE.Vector3(0, off, 0);
    }

    this.cadRoot.updateMatrixWorld(true);
    const worldAnchor = localAnchor.clone().applyMatrix4(this.cadRoot.matrixWorld);
    const worldNormal = localNormal.clone().transformDirection(this.cadRoot.matrixWorld).normalize();
    const mathPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(worldNormal, worldAnchor);

    const hitWorld = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(mathPlane, hitWorld)) return;
    const hitCad = this.cadRoot.worldToLocal(hitWorld.clone());
    let [u, v] = this._cadToUv(hitCad);
    u = this._snapVal(u);
    v = this._snapVal(v);

    const shape = this.sketchCfg.shape || 'rect';
    if (shape === 'polygon') {
      const pts = Array.isArray(this.sketchCfg.points) ? [...this.sketchCfg.points] : [];
      pts.push([u, v]);
      this.sketchCfg.points = pts;
      this.sketchCfg.u = 0;
      this.sketchCfg.v = 0;
    } else {
      this._sketchClicks.push([u, v]);
      if (this._sketchClicks.length === 1) {
        this.sketchCfg.u = u;
        this.sketchCfg.v = v;
      } else {
        const [u1, v1] = this._sketchClicks[0];
        const [u2, v2] = this._sketchClicks[1];
        this._sketchClicks = [];
        if (shape === 'rect') {
          this.sketchCfg.u = Number(((u1 + u2) / 2).toFixed(2));
          this.sketchCfg.v = Number(((v1 + v2) / 2).toFixed(2));
          this.sketchCfg.width = Math.max(1, Number(Math.abs(u2 - u1).toFixed(2)));
          this.sketchCfg.height = Math.max(1, Number(Math.abs(v2 - v1).toFixed(2)));
        } else if (shape === 'circle') {
          const r = Math.max(1, Math.hypot(u2 - u1, v2 - v1));
          this.sketchCfg.u = u1;
          this.sketchCfg.v = v1;
          this.sketchCfg.diameter = Number((r * 2).toFixed(2));
        } else if (shape === 'slot') {
          this.sketchCfg.u = Number(((u1 + u2) / 2).toFixed(2));
          this.sketchCfg.v = Number(((v1 + v2) / 2).toFixed(2));
          this.sketchCfg.width = Math.max(4, Number(Math.hypot(u2 - u1, v2 - v1).toFixed(2)));
          this.sketchCfg.angle = Number(((Math.atan2(v2 - v1, u2 - u1) * 180) / Math.PI).toFixed(1));
        }
      }
    }

    this._renderSketchPreview();
    if (this.onSketchDrawCallback) {
      this.onSketchDrawCallback({ ...this.sketchCfg, pendingClicks: this._sketchClicks.length });
    }
  }

  _renderSketchPreview() {
    this._clearGroup(this.sketchGroup);
    if (!this.sketchCfg.active) return;

    const c = this.sketchCfg.constraints || {};
    let u = Number(this.sketchCfg.u || 0);
    let v = Number(this.sketchCfg.v || 0);
    if (c.concentric_origin) {
      u = 0;
      v = 0;
    } else {
      if (c.lock_u0) u = 0;
      if (c.lock_v0) v = 0;
    }

    const angleRad = ((Number(this.sketchCfg.angle || 0)) * Math.PI) / 180;
    const rot = (du, dv) => [
      u + du * Math.cos(angleRad) - dv * Math.sin(angleRad),
      v + du * Math.sin(angleRad) + dv * Math.cos(angleRad),
    ];

    const shape = this.sketchCfg.shape || 'rect';
    let uvPts = [];

    if (shape === 'circle') {
      const r = Math.max(0.5, Number(this.sketchCfg.diameter || 30) / 2);
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        uvPts.push([u + r * Math.cos(a), v + r * Math.sin(a)]);
      }
    } else if (shape === 'polygon') {
      const pts = Array.isArray(this.sketchCfg.points) ? this.sketchCfg.points : [];
      if (pts.length >= 1) {
        uvPts = pts.map(([pu, pv]) => rot(pu - u, pv - v));
        if (pts.length >= 3) uvPts.push(uvPts[0]);
      }
    } else {
      const hw = Math.max(0.5, Number(this.sketchCfg.width || 40) / 2);
      const hh = Math.max(0.5, Number(this.sketchCfg.height || 30) / 2);
      uvPts = [rot(-hw, -hh), rot(hw, -hh), rot(hw, hh), rot(-hw, hh), rot(-hw, -hh)];
    }

    if (uvPts.length >= 2) {
      const pts3 = uvPts.map(([pu, pv]) => this._uvToCad(pu, pv));
      const lineGeo = new THREE.BufferGeometry().setFromPoints(pts3);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x00ff88, depthTest: false });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 1000;
      this.sketchGroup.add(line);
    }

    // Center marker / pending click markers
    const rDot = Math.max(this.maxDim * 0.015, 0.9);
    const centerDot = new THREE.Mesh(
      new THREE.SphereGeometry(rDot, 12, 12),
      new THREE.MeshBasicMaterial({ color: 0xffd700, depthTest: false })
    );
    centerDot.renderOrder = 1001;
    centerDot.position.copy(this._uvToCad(u, v));
    this.sketchGroup.add(centerDot);

    for (const [cu, cv] of this._sketchClicks) {
      const ptDot = new THREE.Mesh(
        new THREE.SphereGeometry(rDot, 12, 12),
        new THREE.MeshBasicMaterial({ color: 0x00e5ff, depthTest: false })
      );
      ptDot.renderOrder = 1001;
      ptDot.position.copy(this._uvToCad(cu, cv));
      this.sketchGroup.add(ptDot);
    }
  }
}

