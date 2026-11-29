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
    this.clipPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 10000);
    this.clippingEnabled = false;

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
      this.grid = new THREE.GridHelper(this.maxDim * 2.5, 24, 0x30363d, 0x161b22);
      this.grid.position.y = gridY;
      this.scene.add(this.grid);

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
      if (this.pointerMode === 'orbit' || !this.mesh) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      const distMoved = Math.hypot(e.clientX - this.pointerDownPos.x, e.clientY - this.pointerDownPos.y);
      if (distMoved > 15) return; // Ignore orbit drags

      const rect = dom.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      this.raycaster.setFromCamera(ndc, this.camera);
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
}

