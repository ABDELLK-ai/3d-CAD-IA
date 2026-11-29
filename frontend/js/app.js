/**
 * 3D CAD Studio — Main Application Controller
 * Handles user interactions, API requests, code editor syncing, and metrology updates.
 */

import { CADViewer } from './viewer.js?v=10';

let viewer = null;
let presetsData = {};
let currentCode = '';

// DOM Elements
const elApiKey = document.getElementById('apiKeyInput');
const elApiKeyBadge = document.getElementById('apiKeyBadge');
const elModelSelect = document.getElementById('modelSelect');
const elPresetSelect = document.getElementById('presetSelect');
const elBtnLoadPreset = document.getElementById('btnLoadPreset');
const elPromptInput = document.getElementById('promptInput');
const elBtnGenerate = document.getElementById('btnGenerate');
const elBtnRecalculate = document.getElementById('btnRecalculate');
const elCodeEditor = document.getElementById('codeEditor');
const elEditorFeedback = document.getElementById('editorFeedback');

const elOverlay = document.getElementById('viewerOverlay');
const elOverlayStatus = document.getElementById('overlayStatus');

// HUD & Metrology elements
const elHudDim = document.getElementById('hudDim');
const elHudVol = document.getElementById('hudVol');
const elHudTri = document.getElementById('hudTri');

const elPropDim = document.getElementById('propDim');
const elPropVol = document.getElementById('propVol');
const elPropArea = document.getElementById('propArea');
const elPropCenter = document.getElementById('propCenter');
const elMassSteel = document.getElementById('massSteel');
const elMassAlu = document.getElementById('massAlu');
const elMassPla = document.getElementById('massPla');
const elMassTitanium = document.getElementById('massTitanium');

const elBtnDownloadStep = document.getElementById('btnDownloadStep');
const elBtnDownloadStl = document.getElementById('btnDownloadStl');

// Web Harness & Theme/Pipeline elements
const elBtnThemeToggle = document.getElementById('btnThemeToggle');
const elApiSummaryTag = document.getElementById('apiSummaryTag');
const elHarnessProvider = document.getElementById('harnessProvider');
const elHarnessModelSelect = document.getElementById('harnessModelSelect');
const elBtnHarnessAuto = document.getElementById('btnHarnessAuto');
const elBtnHarnessOpen = document.getElementById('btnHarnessOpen');
const elHarnessResponseInput = document.getElementById('harnessResponseInput');
const elBtnHarnessImport = document.getElementById('btnHarnessImport');
const elHarnessStatus = document.getElementById('harnessStatus');

// Live Pipeline Tracker elements
const elPipelineMessage = document.getElementById('pipelineMessage');
const elPipelineMeta = document.getElementById('pipelineMeta');
const elBtnTogglePipelineDetails = document.getElementById('btnTogglePipelineDetails');
const elPipelineDetails = document.getElementById('pipelineDetails');
const elPipelinePromptPreview = document.getElementById('pipelinePromptPreview');
const elPipelineLog = document.getElementById('pipelineLog');
let pipelinePollTimer = null;
let lastPipelineKey = '';

// CATIA / SolidWorks CAD Tools elements
const elCadToolParams = document.getElementById('cadToolParams');
const elBtnCadApply = document.getElementById('btnCadApply');
const elBtnCadUndo = document.getElementById('btnCadUndo');
const elCadToolFeedback = document.getElementById('cadToolFeedback');
const elFeatureTree = document.getElementById('featureTree');
const elChkUsePickPoint = document.getElementById('chkUsePickPoint');
const elPickPointReadout = document.getElementById('pickPointReadout');
const elBtnActivatePickFromTools = document.getElementById('btnActivatePickFromTools');
const elBtnClearPick = document.getElementById('btnClearPick');
const elHudMeasure = document.getElementById('hudMeasure');

let activeCadOp = 'fillet';
let pickedPoint3D = null;
const cadUndoStack = [];

// ── Initialization ──────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  // 1. Initialize Three.js CAD Viewer, Sidebar Toggle & Theme
  viewer = new CADViewer('viewport-container');
  setupSidebarToggle();
  setupThemeToggle();
  setupPipelineTracker();

  // 2. Load API key from localStorage if present
  const savedKey = localStorage.getItem('gemini_api_key') || '';
  if (savedKey) {
    elApiKey.value = savedKey;
  }
  updateApiKeyStatus();

  elApiKey.addEventListener('input', () => {
    const val = elApiKey.value.trim();
    if (val) {
      localStorage.setItem('gemini_api_key', val);
    } else {
      localStorage.removeItem('gemini_api_key');
    }
    updateApiKeyStatus();
  });

  elApiKey.addEventListener('change', refreshAvailableModels);

  // 3. Setup tabs
  setupTabs();

  // 4. Setup toolbar events
  setupToolbar();

  // 5. Fetch presets from backend & load default, plus discover live models
  await Promise.all([loadPresets(), refreshAvailableModels()]);

  // 6. Connect action buttons
  elBtnGenerate.addEventListener('click', onGenerateClicked);
  elBtnRecalculate.addEventListener('click', onRecalculateClicked);
  setupWebHarness();
  setupCadTools();
  setupCatiaSketcher();
  elBtnLoadPreset.addEventListener('click', () => {
    const key = elPresetSelect.value;
    if (presetsData[key]) {
      elPromptInput.value = presetsData[key].description;
      onGeneratePreset(key);
    }
  });

  // Load first preset as default demo
  const firstPreset = Object.keys(presetsData)[0];
  if (firstPreset) {
    elPresetSelect.value = firstPreset;
    elPromptInput.value = presetsData[firstPreset].description;
    onGeneratePreset(firstPreset);
  }
});

function updateApiKeyStatus() {
  const key = elApiKey.value.trim();
  if (key && !key.startsWith('your_')) {
    elApiKeyBadge.className = 'badge badge-green';
    elApiKeyBadge.textContent = '🟢 IA Gemini Active';
    if (elApiSummaryTag) elApiSummaryTag.textContent = 'Clé active';
  } else {
    elApiKeyBadge.className = 'badge badge-purple';
    elApiKeyBadge.textContent = '⚡ Mode Démo';
    if (elApiSummaryTag) elApiSummaryTag.textContent = 'Mode Démo';
  }
}

// ── Theme Switcher (Dark Mode / White Mode) ─────────────────────────────────
function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', t);
  localStorage.setItem('cad_theme', t);
  if (elBtnThemeToggle) {
    elBtnThemeToggle.innerHTML = t === 'light' ? '🌙 Mode Sombre' : '☀️ Mode Clair';
  }
  if (viewer && typeof viewer.setTheme === 'function') {
    viewer.setTheme(t);
  }
}

function setupThemeToggle() {
  const savedTheme = localStorage.getItem('cad_theme') || 'dark';
  applyTheme(savedTheme);
  if (elBtnThemeToggle) {
    elBtnThemeToggle.addEventListener('click', () => {
      const cur = document.documentElement.getAttribute('data-theme') || 'dark';
      applyTheme(cur === 'light' ? 'dark' : 'light');
    });
  }
}

function setupSidebarToggle() {
  const btn = document.getElementById('btnToggleSidebar');
  const btnRailExpand = document.getElementById('btnRailExpand');
  const container = document.querySelector('.app-container');
  if (!btn || !container) return;

  const applySidebarState = (collapsed) => {
    container.classList.toggle('sidebar-collapsed', collapsed);
    btn.textContent = collapsed ? '▶ Panneau' : '◀ Panneau';
    localStorage.setItem('cad_sidebar_collapsed', collapsed ? '1' : '0');
    setTimeout(() => viewer && viewer.onResize && viewer.onResize(), 240);
  };

  applySidebarState(localStorage.getItem('cad_sidebar_collapsed') === '1');
  btn.addEventListener('click', () => {
    applySidebarState(!container.classList.contains('sidebar-collapsed'));
  });

  if (btnRailExpand) {
    btnRailExpand.addEventListener('click', () => applySidebarState(false));
  }

  document.querySelectorAll('.rail-btn[data-open-section]').forEach((railBtn) => {
    railBtn.addEventListener('click', () => {
      applySidebarState(false);
      const secId = railBtn.dataset.openSection;
      const target = document.getElementById(secId);
      if (target) {
        target.open = true;
        target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  });
}

// ── Live Prompt-to-3D Evolution Pipeline Tracker ────────────────────────────
function setupPipelineTracker() {
  if (elBtnTogglePipelineDetails && elPipelineDetails) {
    elBtnTogglePipelineDetails.addEventListener('click', () => {
      const open = elPipelineDetails.classList.toggle('open');
      elBtnTogglePipelineDetails.classList.toggle('active', open);
    });
  }
  if (elPromptInput && elPipelinePromptPreview) {
    elPromptInput.addEventListener('input', () => {
      const val = elPromptInput.value.trim();
      elPipelinePromptPreview.textContent = val || '—';
    });
  }
}

function appendPipelineLog(text) {
  if (!elPipelineLog || !text) return;
  const now = new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const li = document.createElement('li');
  li.textContent = `[${now}] ${text}`;
  elPipelineLog.appendChild(li);
  elPipelineLog.scrollTop = elPipelineLog.scrollHeight;
}

function resetPipelineLog(promptText) {
  if (elPipelineLog) elPipelineLog.innerHTML = '';
  lastPipelineKey = '';
  if (elPipelinePromptPreview) {
    elPipelinePromptPreview.textContent = (promptText || elPromptInput.value || '').trim() || '—';
  }
}

function renderPipelineState(state) {
  const stage = Number(state.stage || 0);
  const status = state.status || 'idle';
  const title = state.title || '';
  const detail = state.detail || '';
  const codeLines = state.code_lines || 0;
  const model = state.model || '';

  document.querySelectorAll('.pipeline-step[data-stage]').forEach((el) => {
    const s = Number(el.dataset.stage);
    el.classList.remove('active', 'done', 'error');
    if (status === 'error' && s === stage) {
      el.classList.add('error');
    } else if (status === 'done' && s <= stage) {
      el.classList.add('done');
    } else if (s < stage) {
      el.classList.add('done');
    } else if (s === stage && stage > 0) {
      el.classList.add('active');
    }
  });

  if (elPipelineMessage) {
    const icon = status === 'error' ? '❌' : status === 'done' ? '✅' : stage > 0 ? '⏳' : '💡';
    elPipelineMessage.textContent = detail ? `${icon} ${title} — ${detail}` : `${icon} ${title}`;
  }
  if (elPipelineMeta) {
    const parts = [];
    if (model) parts.push(model);
    if (codeLines > 0) parts.push(`${codeLines} lignes Python`);
    elPipelineMeta.textContent = parts.join(' · ');
  }
  if (state.prompt_preview && elPipelinePromptPreview) {
    elPipelinePromptPreview.textContent = state.prompt_preview;
  }

  const logKey = `${stage}|${status}|${title}|${detail}`;
  if (title && logKey !== lastPipelineKey) {
    lastPipelineKey = logKey;
    appendPipelineLog(`${title}${detail ? ' — ' + detail : ''}`);
  }
}

function startPipelinePolling() {
  stopPipelinePolling();
  pipelinePollTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/pipeline/status');
      if (res.ok) {
        const st = await res.json();
        renderPipelineState(st);
      }
    } catch {
      // Ignore transient polling errors
    }
  }, 650);
}

function stopPipelinePolling() {
  if (pipelinePollTimer) {
    clearInterval(pipelinePollTimer);
    pipelinePollTimer = null;
  }
}

async function refreshAvailableModels() {
  try {
    const key = elApiKey.value.trim();
    const url = key ? `/api/models?api_key=${encodeURIComponent(key)}` : '/api/models';
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    const discovered = Array.isArray(data.discovered) ? data.discovered : [];
    if (!discovered.length) return;

    const existing = new Set(Array.from(elModelSelect.options).map((o) => o.value));
    let dynamicGroup = elModelSelect.querySelector('optgroup[data-dynamic="true"]');
    if (dynamicGroup) dynamicGroup.remove();

    const extras = discovered.filter((m) => !existing.has(m));
    if (extras.length) {
      dynamicGroup = document.createElement('optgroup');
      dynamicGroup.label = 'Autres modèles détectés (API)';
      dynamicGroup.dataset.dynamic = 'true';
      for (const modelId of extras) {
        const opt = document.createElement('option');
        opt.value = modelId;
        opt.textContent = modelId;
        dynamicGroup.appendChild(opt);
      }
      elModelSelect.appendChild(dynamicGroup);
    }
  } catch {
    // Ignore discovery failures; static curated list remains available
  }
}

// ── Tabs Switching ──────────────────────────────────────────────────────────
function setupTabs() {
  const tabBtns = document.querySelectorAll('.tab-btn');
  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      tabBtns.forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-pane').forEach((p) => p.classList.remove('active'));

      btn.classList.add('active');
      const targetPane = document.getElementById(btn.dataset.target);
      if (targetPane) targetPane.classList.add('active');
    });
  });
}

// ── Toolbar Controls ────────────────────────────────────────────────────────
function setupToolbar() {
  // Camera Views
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      viewer.setView(btn.dataset.view);
    });
  });

  // Materials
  const elMatSelect = document.getElementById('matSelect');
  elMatSelect.addEventListener('change', (e) => {
    viewer.setMaterial(e.target.value);
  });

  // Toggles
  const btnEdges = document.getElementById('btnEdges');
  btnEdges.addEventListener('click', () => {
    const active = viewer.toggleEdges();
    btnEdges.classList.toggle('active', active);
  });

  const btnBox = document.getElementById('btnBox');
  btnBox.addEventListener('click', () => {
    const active = viewer.toggleBBox();
    btnBox.classList.toggle('active', active);
  });

  const btnGrid = document.getElementById('btnGrid');
  btnGrid.addEventListener('click', () => {
    const active = viewer.toggleGrid();
    btnGrid.classList.toggle('active', active);
  });

  const btnRotate = document.getElementById('btnRotate');
  btnRotate.addEventListener('click', () => {
    const active = viewer.toggleAutoRotate();
    btnRotate.classList.toggle('active', active);
  });

  const btnRefPlanes = document.getElementById('btnRefPlanes');
  if (btnRefPlanes) {
    btnRefPlanes.addEventListener('click', () => {
      const active = viewer.toggleRefPlanes();
      btnRefPlanes.classList.toggle('active', active);
    });
  }

  const btnCatiaTree = document.getElementById('btnCatiaTree');
  const elCatiaTree = document.getElementById('catiaSpecTree');
  if (btnCatiaTree && elCatiaTree) {
    btnCatiaTree.addEventListener('click', () => {
      const hidden = elCatiaTree.classList.toggle('hidden');
      btnCatiaTree.classList.toggle('active', !hidden);
    });
  }

  // 3D Pick Point, Sketch, Measure & Section Clipping
  const btnSketchMode = document.getElementById('btnSketchMode');
  const btnPick = document.getElementById('btnPickPoint');
  const btnMeasure = document.getElementById('btnMeasure');
  const btnClearMarkers = document.getElementById('btnClearMarkers');
  const btnClip = document.getElementById('btnClip');
  const clipSlider = document.getElementById('clipSlider');

  const syncPointerButtons = (mode) => {
    viewer.setPointerMode(mode);
    if (btnPick) btnPick.classList.toggle('active', mode === 'pick');
    if (btnMeasure) btnMeasure.classList.toggle('active', mode === 'measure');
    if (btnSketchMode) btnSketchMode.classList.toggle('active', mode === 'sketch');
    const btnSkDraw3d = document.getElementById('btnSkDraw3d');
    if (btnSkDraw3d) btnSkDraw3d.classList.toggle('active', mode === 'sketch');
  };

  if (btnSketchMode) {
    btnSketchMode.addEventListener('click', () => {
      const next = viewer.pointerMode === 'sketch' ? 'orbit' : 'sketch';
      syncPointerButtons(next);
      viewer.setSketchConfig({ active: next === 'sketch' });
      const skTab = document.querySelector('.tab-btn[data-target="pane-sketch"]');
      if (next === 'sketch' && skTab) skTab.click();
      if (elHudMeasure) {
        if (next === 'sketch') {
          elHudMeasure.style.display = 'inline-flex';
          elHudMeasure.innerHTML = '✏️ <b>Mode Esquisse CATIA :</b> cliquez sur le plan actif pour tracer…';
        } else {
          elHudMeasure.style.display = 'none';
        }
      }
    });
  }

  if (btnClearMarkers) {
    btnClearMarkers.addEventListener('click', clearPickAndMeasure);
  }

  if (btnPick) {
    btnPick.addEventListener('click', () => {
      const next = viewer.pointerMode === 'pick' ? 'orbit' : 'pick';
      syncPointerButtons(next);
      if (elHudMeasure) {
        if (next === 'pick') {
          elHudMeasure.style.display = 'inline-flex';
          elHudMeasure.innerHTML = '🎯 <b>Mode Ciblage :</b> cliquez directement sur la pièce 3D…';
        } else {
          elHudMeasure.style.display = 'none';
        }
      }
    });
  }

  if (btnMeasure) {
    btnMeasure.addEventListener('click', () => {
      const next = viewer.pointerMode === 'measure' ? 'orbit' : 'measure';
      syncPointerButtons(next);
      if (elHudMeasure) {
        if (next === 'measure') {
          elHudMeasure.style.display = 'inline-flex';
          elHudMeasure.innerHTML = '📏 <b>Mode Mesure :</b> cliquez le 1er point sur la pièce…';
        } else {
          elHudMeasure.style.display = 'none';
        }
      }
    });
  }

  if (btnClip && clipSlider) {
    btnClip.addEventListener('click', () => {
      const next = !viewer.clippingEnabled;
      btnClip.classList.toggle('active', next);
      clipSlider.style.display = next ? 'inline-block' : 'none';
      viewer.setClipping(next, parseFloat(clipSlider.value));
    });
    clipSlider.addEventListener('input', () => {
      if (viewer.clippingEnabled) {
        viewer.setClipping(true, parseFloat(clipSlider.value));
      }
    });
  }

  viewer.onPickCallback = (pt) => {
    pickedPoint3D = pt;
    if (elChkUsePickPoint) elChkUsePickPoint.checked = true;
    if (elPickPointReadout) {
      elPickPointReadout.textContent = `X=${pt.x}  Y=${pt.y}  Z=${pt.z} mm (Face ${pt.face})`;
    }
    if (elHudMeasure) {
      elHudMeasure.style.display = 'inline-flex';
      elHudMeasure.innerHTML = `🎯 Cible: <b>(${pt.x}, ${pt.y}, ${pt.z})</b> · Face ${pt.face}`;
    }
    // Keep user on Sketch tab if they clicked a face while sketching, else switch to CAD Tools
    const skPane = document.getElementById('pane-sketch');
    if (skPane && skPane.classList.contains('active')) {
      activeSketchPlane = 'FACE';
      document.querySelectorAll('[data-sk-plane]').forEach((b) => b.classList.toggle('active', b.dataset.skPlane === 'FACE'));
      viewer.setSketchConfig(readSketchUiState(true));
    } else {
      const cadTabBtn = document.querySelector('.tab-btn[data-target="pane-cad-tools"]');
      if (cadTabBtn) cadTabBtn.click();
    }

    // Auto-select 'nearest' edge selector if user is on fillet/chamfer
    const edgeSel = elCadToolParams.querySelector('[data-param="edges"]');
    if (edgeSel) edgeSel.value = 'nearest';
  };

  viewer.onMeasureStepCallback = (pt) => {
    if (elHudMeasure) {
      elHudMeasure.style.display = 'inline-flex';
      elHudMeasure.innerHTML = `📏 Point 1: <b>(${pt.x}, ${pt.y}, ${pt.z})</b> — cliquez le 2ème point…`;
    }
  };

  viewer.onMeasureCallback = (m) => {
    if (elHudMeasure) {
      elHudMeasure.style.display = 'inline-flex';
      elHudMeasure.innerHTML = `📏 Dist: <b>${m.distance} mm</b> (ΔX:${m.dx} ΔY:${m.dy} ΔZ:${m.dz})`;
    }
  };

  viewer.onMissCallback = (mode) => {
    if (elHudMeasure) {
      elHudMeasure.style.display = 'inline-flex';
      elHudMeasure.innerHTML = mode === 'pick'
        ? '⚠️ Cliquez directement sur la surface 3D de la pièce (pas dans le vide).'
        : '⚠️ Cliquez directement sur la pièce 3D pour placer les points de mesure.';
    }
  };

  // Snapshot
  document.getElementById('btnSnapshot').addEventListener('click', () => {
    viewer.takeSnapshot('3d_cad_model.png');
  });
}

// ── Presets Loading ─────────────────────────────────────────────────────────
async function loadPresets() {
  try {
    const res = await fetch('/api/presets');
    if (res.ok) {
      presetsData = await res.json();
      elPresetSelect.innerHTML = '';
      Object.keys(presetsData).forEach((key) => {
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = `⚡ ${key}`;
        elPresetSelect.appendChild(opt);
      });
    }
  } catch (err) {
    console.error('Failed to load presets:', err);
  }
}

// ── Generation Handlers ─────────────────────────────────────────────────────
async function onGeneratePreset(presetKey) {
  resetPipelineLog(presetsData[presetKey]?.description || presetKey);
  renderPipelineState({ stage: 1, status: 'running', title: `Exemple "${presetKey}"`, detail: 'Chargement du script paramétrique…' });
  showOverlay(`Génération du modèle "${presetKey}"...`);
  startPipelinePolling();
  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preset_name: presetKey,
      }),
    });
    const data = await res.json();
    handleGenerationResponse(data);
  } catch (err) {
    renderPipelineState({ stage: 4, status: 'error', title: 'Erreur de génération', detail: err.message });
    showFeedback(`Erreur: ${err.message}`, 'error');
  } finally {
    stopPipelinePolling();
    hideOverlay();
  }
}

async function onGenerateClicked() {
  const prompt = elPromptInput.value.trim();
  if (!prompt) {
    alert('Veuillez décrire la pièce mécanique à modéliser.');
    return;
  }

  resetPipelineLog(prompt);
  renderPipelineState({ stage: 1, status: 'running', title: 'Prompt prêt', detail: 'Envoi vers le moteur IA…', prompt_preview: prompt });
  showOverlay('Génération CAO paramétrique en cours...');
  elBtnGenerate.disabled = true;
  startPipelinePolling();

  try {
    const res = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: prompt,
        api_key: elApiKey.value.trim(),
        model: elModelSelect.value,
      }),
    });

    const data = await res.json();
    handleGenerationResponse(data);
  } catch (err) {
    renderPipelineState({ stage: 2, status: 'error', title: 'Erreur de connexion', detail: err.message });
    showFeedback(`Erreur de connexion: ${err.message}`, 'error');
  } finally {
    stopPipelinePolling();
    hideOverlay();
    elBtnGenerate.disabled = false;
  }
}

async function onRecalculateClicked() {
  const code = elCodeEditor.value.trim();
  if (!code) return;

  showOverlay('Recalcul de la géométrie 3D...');
  elBtnRecalculate.disabled = true;

  try {
    const res = await fetch('/api/recalculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: code }),
    });

    const data = await res.json();
    handleGenerationResponse(data);
    showFeedback('✓ Géométrie 3D recalculée avec succès !', 'success');
  } catch (err) {
    showFeedback(`Erreur d'exécution: ${err.message}`, 'error');
  } finally {
    hideOverlay();
    elBtnRecalculate.disabled = false;
  }
}

function handleGenerationResponse(data) {
  if (!data.success) {
    const errMsg = data.error || data.detail || 'Erreur inconnue';
    renderPipelineState({ stage: 4, status: 'error', title: 'Échec de génération', detail: errMsg });
    showFeedback(`Échec: ${errMsg}`, 'error');
    return;
  }

  // 1. Update Code Editor & Feature Tree
  currentCode = data.code || '';
  elCodeEditor.value = currentCode;
  updateFeatureTree(currentCode);

  // 2. Load 3D model into Three.js
  let triCount = 0;
  if (data.stl_base64) {
    const stats = viewer.loadSTL(data.stl_base64);
    if (stats && elHudTri) {
      triCount = stats.triangles || 0;
      elHudTri.innerHTML = `TRI: <b>${stats.triangles.toLocaleString()}</b>`;
    }
  }

  // 3. Update Metrology Properties
  const props = data.properties || {};
  updateMetrology(props);

  // 4. Mark Pipeline Step 5 Done
  const linesCount = currentCode.split('\n').filter((l) => l.trim()).length;
  renderPipelineState({
    stage: 5,
    status: 'done',
    title: 'Pièce 3D générée et prête',
    detail: `${(props.bbox_x || 0).toFixed(1)}×${(props.bbox_y || 0).toFixed(1)}×${(props.bbox_z || 0).toFixed(1)} mm · ${props.faces_count || 0} faces · ${triCount.toLocaleString()} triangles`,
    code_lines: linesCount,
  });

  // 4. Update Download Links
  if (data.step_download_url) {
    elBtnDownloadStep.href = data.step_download_url;
    elBtnDownloadStep.style.display = 'flex';
  }
  if (data.stl_download_url) {
    elBtnDownloadStl.href = data.stl_download_url;
    elBtnDownloadStl.style.display = 'flex';
  }

  showFeedback('✓ Modèle 3D compilé avec succès (B-Rep exact).', 'success');
}

function updateMetrology(props) {
  const dx = (props.bbox_x || 0).toFixed(1);
  const dy = (props.bbox_y || 0).toFixed(1);
  const dz = (props.bbox_z || 0).toFixed(1);
  const dimStr = `${dx} × ${dy} × ${dz} mm`;

  const volCm3 = (props.volume_cm3 || 0).toFixed(2);
  const areaCm2 = (props.area_cm2 || 0).toFixed(2);

  // HUD
  if (elHudDim) elHudDim.innerHTML = `DIM: <b>${dimStr}</b>`;
  if (elHudVol) elHudVol.innerHTML = `VOL: <b>${volCm3} cm³</b>`;

  // Metrology Cards
  if (elPropDim) elPropDim.textContent = dimStr;
  if (elPropVol) elPropVol.textContent = `${volCm3} cm³`;
  if (elPropArea) elPropArea.textContent = `${areaCm2} cm²`;

  if (elPropCenter && props.center) {
    const [cx, cy, cz] = props.center;
    elPropCenter.textContent = `(${cx.toFixed(1)}, ${cy.toFixed(1)}, ${cz.toFixed(1)})`;
  }

  // Masses
  if (elMassSteel) elMassSteel.textContent = `${(props.mass_steel_g || 0).toFixed(1)} g`;
  if (elMassAlu) elMassAlu.textContent = `${(props.mass_alu_g || 0).toFixed(1)} g`;
  if (elMassPla) elMassPla.textContent = `${(props.mass_pla_g || 0).toFixed(1)} g`;
  if (elMassTitanium) elMassTitanium.textContent = `${(props.mass_titanium_g || 0).toFixed(1)} g`;

  // B-Rep Solid Editability Status
  const elBrepStatus = document.getElementById('brepStatusBadge');
  if (elBrepStatus) {
    const solids = props.solids_count || 0;
    const faces = props.faces_count || 0;
    if (props.is_valid_solid && solids >= 1) {
      elBrepStatus.style.color = '#3fb950';
      elBrepStatus.textContent = `✅ Solide B-Rep fermé (${solids} solide · ${faces} faces) — Éditable CATIA / SolidWorks`;
    } else if (faces > 0) {
      elBrepStatus.style.color = '#f0883e';
      elBrepStatus.textContent = `⚠️ Géométrie surfacique/ouverte (${faces} faces)`;
    } else {
      elBrepStatus.style.color = '#8b949e';
      elBrepStatus.textContent = '⏳ En attente de compilation B-Rep…';
    }
  }
}

function showOverlay(message) {
  elOverlayStatus.textContent = message;
  elOverlay.classList.add('active');
}

function hideOverlay() {
  elOverlay.classList.remove('active');
}

function showFeedback(msg, type = 'success') {
  elEditorFeedback.textContent = msg;
  elEditorFeedback.className = `editor-feedback ${type}`;
}

// ── Web Harness (ChatGPT / Gemini Web / Claude) ─────────────────────────────
const HARNESS_MODELS = {
  chatgpt: [
    ['auto', 'Auto (Dernier modèle ChatGPT)'],
    ['gpt-5', 'GPT-5'],
    ['gpt-4o', 'GPT-4o'],
    ['o3', 'o3 (Raisonnement)'],
    ['o4-mini', 'o4-mini (Rapide)'],
  ],
  gemini: [
    ['auto', 'Auto (Dernier modèle Gemini Web)'],
    ['gemini-pro', 'Gemini Pro / Thinking'],
    ['gemini-flash', 'Gemini Flash (Rapide)'],
  ],
  claude: [
    ['auto', 'Auto (Dernier modèle Claude)'],
    ['claude-sonnet', 'Claude Sonnet'],
    ['claude-opus', 'Claude Opus'],
  ],
};

function updateHarnessModels() {
  if (!elHarnessModelSelect || !elHarnessProvider) return;
  const prov = elHarnessProvider.value;
  const opts = HARNESS_MODELS[prov] || [['auto', 'Auto (Dernier modèle)']];
  elHarnessModelSelect.innerHTML = '';
  for (const [val, label] of opts) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    elHarnessModelSelect.appendChild(opt);
  }
}

function setupWebHarness() {
  updateHarnessModels();
  if (elHarnessProvider) {
    elHarnessProvider.addEventListener('change', updateHarnessModels);
  }
  if (elBtnHarnessAuto) elBtnHarnessAuto.addEventListener('click', onHarnessAutoClicked);
  if (elBtnHarnessOpen) elBtnHarnessOpen.addEventListener('click', onHarnessOpenClicked);
  if (elBtnHarnessImport) elBtnHarnessImport.addEventListener('click', onHarnessImportClicked);
}

async function onHarnessAutoClicked() {
  const description = (elPromptInput.value || '').trim();
  if (!description) {
    elHarnessStatus.textContent = '⚠️ Veuillez saisir la description de la pièce ci-dessus.';
    elHarnessStatus.style.color = '#f0883e';
    return;
  }
  const provider = elHarnessProvider.value;
  const model = elHarnessModelSelect ? elHarnessModelSelect.value : 'auto';
  resetPipelineLog(description);
  renderPipelineState({
    stage: 1,
    status: 'running',
    title: `Web Harness (${provider})`,
    detail: 'Préparation du prompt et lancement du navigateur…',
    prompt_preview: description,
    model: `${provider} (${model})`,
  });
  showOverlay(`Web Harness Autonome (${provider} / ${model}) : suivez l'avancement ci-dessus…`);
  elBtnHarnessAuto.disabled = true;
  elHarnessStatus.textContent = `🤖 Navigateur ouvert sur ${provider} (${model})...`;
  elHarnessStatus.style.color = '#58a6ff';
  startPipelinePolling();

  try {
    const res = await fetch('/api/harness/auto', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description, provider, model, timeout_sec: 120 }),
    });
    const data = await res.json();
    if (data.success) {
      cadUndoStack.length = 0;
      elBtnCadUndo.disabled = true;
      elHarnessStatus.textContent = `✅ Code récupéré depuis ${provider} (${model}) et simulé en 3D !`;
      elHarnessStatus.style.color = '#3fb950';
    } else {
      const errMsg = data.error || data.detail || `Échec HTTP ${res.status}`;
      elHarnessStatus.textContent = `❌ ${errMsg}`;
      elHarnessStatus.style.color = '#f85149';
    }
    handleGenerationResponse(data);
  } catch (err) {
    renderPipelineState({ stage: 2, status: 'error', title: 'Erreur réseau Web Harness', detail: err.message });
    elHarnessStatus.textContent = `❌ Erreur réseau: ${err.message}`;
    elHarnessStatus.style.color = '#f85149';
  } finally {
    stopPipelinePolling();
    hideOverlay();
    elBtnHarnessAuto.disabled = false;
  }
}

async function onHarnessOpenClicked() {
  const description = (elPromptInput.value || '').trim();
  const providerKey = elHarnessProvider.value;
  elBtnHarnessOpen.disabled = true;
  try {
    const res = await fetch('/api/harness/prompt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ description }),
    });
    const data = await res.json();
    if (!data.success) throw new Error(data.error || 'Erreur de génération du prompt');

    const promptText = data.prompt;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(promptText);
    }

    const info = (data.providers || {})[providerKey] || { url: 'https://chatgpt.com/', supports_query: false, name: providerKey };
    const targetUrl = info.supports_query
      ? `${info.url}?q=${encodeURIComponent(promptText)}`
      : info.url;

    window.open(targetUrl, '_blank', 'noopener');
    elHarnessStatus.textContent = `✅ Prompt copié dans le presse-papiers ! Collez-le dans ${info.name} (Ctrl+V), puis copiez le code reçu ci-dessus.`;
    elHarnessStatus.style.color = '#3fb950';
  } catch (err) {
    elHarnessStatus.textContent = `❌ ${err.message}`;
    elHarnessStatus.style.color = '#f85149';
  } finally {
    elBtnHarnessOpen.disabled = false;
  }
}

async function onHarnessImportClicked() {
  const rawResponse = elHarnessResponseInput.value.trim();
  if (!rawResponse) {
    elHarnessStatus.textContent = '⚠️ Collez d\'abord la réponse ou le code Python de l\'IA.';
    elHarnessStatus.style.color = '#f0883e';
    return;
  }

  showOverlay('Extraction & compilation CadQuery (Web Harness)...');
  elBtnHarnessImport.disabled = true;
  try {
    const res = await fetch('/api/harness/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw_response: rawResponse }),
    });
    const data = await res.json();
    if (data.success) {
      cadUndoStack.length = 0;
      elBtnCadUndo.disabled = true;
      elHarnessStatus.textContent = '✅ Pièce générée depuis Web Harness !';
      elHarnessStatus.style.color = '#3fb950';
    } else {
      elHarnessStatus.textContent = `❌ ${data.error || 'Erreur de compilation'}`;
      elHarnessStatus.style.color = '#f85149';
    }
    handleGenerationResponse(data);
  } catch (err) {
    elHarnessStatus.textContent = `❌ Erreur réseau: ${err.message}`;
    elHarnessStatus.style.color = '#f85149';
  } finally {
    hideOverlay();
    elBtnHarnessImport.disabled = false;
  }
}

// ── CATIA / SolidWorks CAD Modification Tools ───────────────────────────────
const FACE_OPTIONS = [
  ['>Z', 'Dessus (>Z)'],
  ['<Z', 'Dessous (<Z)'],
  ['>X', 'Droite (>X)'],
  ['<X', 'Gauche (<X)'],
  ['>Y', 'Arrière (>Y)'],
  ['<Y', 'Avant (<Y)'],
  ['nearest', '🎯 Face cliquée en 3D'],
];

const EDGE_OPTIONS = [
  ['>Z', 'Face supérieure (>Z)'],
  ['<Z', 'Face inférieure (<Z)'],
  ['|Z', 'Verticales (|Z)'],
  ['nearest', '🎯 Arête la plus proche du clic 3D'],
  ['all', 'Toutes les arêtes'],
];

const CAD_OP_FIELDS = {
  fillet: [
    { id: 'radius', label: 'Rayon (mm)', type: 'number', value: '1.5', step: '0.5', min: '0.1' },
    { id: 'edges', label: 'Arêtes', type: 'select', options: EDGE_OPTIONS },
  ],
  chamfer: [
    { id: 'distance', label: 'Distance (mm)', type: 'number', value: '1.0', step: '0.5', min: '0.1' },
    { id: 'edges', label: 'Arêtes', type: 'select', options: EDGE_OPTIONS },
  ],
  shell: [
    { id: 'thickness', label: 'Épaisseur paroi (mm)', type: 'number', value: '2.0', step: '0.5', min: '0.2' },
    { id: 'face', label: 'Face ouverte', type: 'select', options: [...FACE_OPTIONS, ['none', 'Aucune (fermée)']] },
  ],
  hole: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'diameter', label: 'Diamètre Ø (mm)', type: 'number', value: '8', step: '1', min: '0.5' },
    { id: 'depth', label: 'Profondeur (0=traversant)', type: 'number', value: '0', step: '1', min: '0' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  cbore: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'diameter', label: 'Ø Passage (mm)', type: 'number', value: '6', step: '0.5', min: '0.5' },
    { id: 'cbore_diameter', label: 'Ø Lamage (mm)', type: 'number', value: '12', step: '0.5', min: '1' },
    { id: 'cbore_depth', label: 'Prof. Lamage (mm)', type: 'number', value: '4', step: '0.5', min: '0.2' },
    { id: 'depth', label: 'Prof. Totale (0=traversant)', type: 'number', value: '0', step: '1', min: '0' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  csk: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'diameter', label: 'Ø Passage (mm)', type: 'number', value: '6', step: '0.5', min: '0.5' },
    { id: 'csk_diameter', label: 'Ø Fraisage (mm)', type: 'number', value: '12', step: '0.5', min: '1' },
    { id: 'csk_angle', label: 'Angle (°)', type: 'number', value: '90', step: '5', min: '15' },
    { id: 'depth', label: 'Prof. Totale (0=traversant)', type: 'number', value: '0', step: '1', min: '0' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  pad: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'shape', label: 'Profil', type: 'select', options: [['circle', 'Cylindrique (Ø)'], ['rect', 'Rectangulaire']] },
    { id: 'width', label: 'Largeur / Ø (mm)', type: 'number', value: '20', step: '1', min: '0.5' },
    { id: 'length', label: 'Longueur (si rect)', type: 'number', value: '20', step: '1', min: '0.5' },
    { id: 'height', label: 'Hauteur (mm)', type: 'number', value: '10', step: '1', min: '0.5' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  pocket: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'shape', label: 'Profil', type: 'select', options: [['rect', 'Rectangulaire'], ['circle', 'Circulaire (Ø)']] },
    { id: 'width', label: 'Largeur / Ø (mm)', type: 'number', value: '20', step: '1', min: '0.5' },
    { id: 'length', label: 'Longueur (si rect)', type: 'number', value: '20', step: '1', min: '0.5' },
    { id: 'depth', label: 'Profondeur (0=traversant)', type: 'number', value: '5', step: '1', min: '0' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  slot: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'length', label: 'Longueur (mm)', type: 'number', value: '30', step: '1', min: '1' },
    { id: 'width', label: 'Largeur (mm)', type: 'number', value: '8', step: '1', min: '0.5' },
    { id: 'angle', label: 'Angle (°)', type: 'number', value: '0', step: '15' },
    { id: 'depth', label: 'Profondeur (0=traversant)', type: 'number', value: '5', step: '1', min: '0' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  text: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'text', label: 'Texte à graver', type: 'text', value: 'CAD-01' },
    { id: 'fontsize', label: 'Taille (mm)', type: 'number', value: '6', step: '0.5', min: '1' },
    { id: 'depth', label: 'Profondeur (<0 creux, >0 relief)', type: 'number', value: '-0.8', step: '0.2' },
    { id: 'x', label: 'Position X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Position Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  circular_pattern: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'count', label: 'Nb de trous', type: 'number', value: '6', step: '1', min: '2' },
    { id: 'bolt_radius', label: 'Rayon d\'implantation (mm)', type: 'number', value: '20', step: '1', min: '1' },
    { id: 'diameter', label: 'Diamètre Ø (mm)', type: 'number', value: '5', step: '0.5', min: '0.5' },
    { id: 'depth', label: 'Profondeur (0=traversant)', type: 'number', value: '0', step: '1', min: '0' },
    { id: 'x', label: 'Centre X (mm)', type: 'number', value: '0', step: '1' },
    { id: 'y', label: 'Centre Y (mm)', type: 'number', value: '0', step: '1' },
  ],
  linear_pattern: [
    { id: 'face', label: 'Face', type: 'select', options: FACE_OPTIONS },
    { id: 'count_x', label: 'Nb en X', type: 'number', value: '3', step: '1', min: '1' },
    { id: 'count_y', label: 'Nb en Y', type: 'number', value: '2', step: '1', min: '1' },
    { id: 'spacing_x', label: 'Pas X (mm)', type: 'number', value: '15', step: '1', min: '1' },
    { id: 'spacing_y', label: 'Pas Y (mm)', type: 'number', value: '15', step: '1', min: '1' },
    { id: 'diameter', label: 'Diamètre Ø (mm)', type: 'number', value: '5', step: '0.5', min: '0.5' },
    { id: 'depth', label: 'Profondeur (0=traversant)', type: 'number', value: '0', step: '1', min: '0' },
  ],
  mirror: [
    { id: 'plane', label: 'Plan de symétrie', type: 'select', options: [['YZ', 'Plan YZ (X → -X)'], ['XZ', 'Plan XZ (Y → -Y)'], ['XY', 'Plan XY (Z → -Z)']] },
    { id: 'union', label: 'Conserver l\'original', type: 'select', options: [['true', 'Oui (Union)'], ['false', 'Non (Miroir seul)']] },
  ],
  section_cut: [
    { id: 'axis', label: 'Axe de coupe', type: 'select', options: [['Y', 'Axe Y'], ['X', 'Axe X'], ['Z', 'Axe Z']] },
    { id: 'offset', label: 'Position plan (mm)', type: 'number', value: '0', step: '1' },
    { id: 'keep', label: 'Côté conservé', type: 'select', options: [['negative', 'Côté négatif (< offset)'], ['positive', 'Côté positif (> offset)']] },
  ],
  scale: [
    { id: 'factor', label: 'Facteur d\'échelle', type: 'number', value: '1.2', step: '0.1', min: '0.1' },
  ],
};

function setupCadTools() {
  const opBtns = document.querySelectorAll('.cad-op-btn[data-op]');
  opBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      opBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      activeCadOp = btn.dataset.op;
      renderCadParams(activeCadOp);
    });
  });
  renderCadParams(activeCadOp);
  elBtnCadApply.addEventListener('click', onCadApplyClicked);
  elBtnCadUndo.addEventListener('click', onCadUndoClicked);

  if (elBtnActivatePickFromTools) {
    elBtnActivatePickFromTools.addEventListener('click', () => {
      viewer.setPointerMode('pick');
      const btnPick = document.getElementById('btnPickPoint');
      const btnMeasure = document.getElementById('btnMeasure');
      if (btnPick) btnPick.classList.add('active');
      if (btnMeasure) btnMeasure.classList.remove('active');
      if (elHudMeasure) {
        elHudMeasure.style.display = 'inline-flex';
        elHudMeasure.innerHTML = '🎯 <b>Cliquez sur la pièce 3D pour choisir la position…</b>';
      }
    });
  }

  if (elBtnClearPick) {
    elBtnClearPick.addEventListener('click', clearPickAndMeasure);
  }
}

function clearPickAndMeasure() {
  pickedPoint3D = null;
  if (elChkUsePickPoint) elChkUsePickPoint.checked = false;
  if (elPickPointReadout) elPickPointReadout.textContent = 'Aucun point sélectionné';
  if (viewer) {
    viewer.clearMarkers();
    viewer.setPointerMode('orbit');
  }
  const btnPick = document.getElementById('btnPickPoint');
  const btnMeasure = document.getElementById('btnMeasure');
  const btnSketchMode = document.getElementById('btnSketchMode');
  if (btnPick) btnPick.classList.remove('active');
  if (btnMeasure) btnMeasure.classList.remove('active');
  if (btnSketchMode) btnSketchMode.classList.remove('active');
  if (elHudMeasure) elHudMeasure.style.display = 'none';
}

// ── CATIA Sketcher & Plane Constraints ──────────────────────────────────────
let activeSketchPlane = 'XY';
let activeSketchShape = 'rect';

function readSketchUiState(active = true) {
  const num = (id, def) => {
    const el = document.getElementById(id);
    const v = el ? parseFloat(el.value) : def;
    return Number.isFinite(v) ? v : def;
  };
  const chk = (id) => Boolean(document.getElementById(id)?.checked);
  const val = (id, def) => document.getElementById(id)?.value || def;

  return {
    active,
    plane: activeSketchPlane,
    offset: num('skOffset', 0),
    snap: num('skSnap', 5),
    shape: activeSketchShape,
    u: num('skU', 0),
    v: num('skV', 0),
    width: num('skWidth', 40),
    height: num('skHeight', 30),
    diameter: num('skDiameter', 30),
    angle: num('skAngle', 0),
    points: viewer?.sketchCfg?.points || [],
    mode: val('skMode', 'pad'),
    direction: val('skDirection', 'positive'),
    depth: num('skDepth', 15),
    point: pickedPoint3D ? [pickedPoint3D.x, pickedPoint3D.y, pickedPoint3D.z] : null,
    constraints: {
      concentric_origin: chk('skConcOrigin'),
      lock_u0: chk('skLockU0'),
      lock_v0: chk('skLockV0'),
    },
  };
}

function syncSketchShapeFields() {
  const fW = document.getElementById('skFieldWidth');
  const fH = document.getElementById('skFieldHeight');
  const fD = document.getElementById('skFieldDia');
  const isCircle = activeSketchShape === 'circle';
  const isPoly = activeSketchShape === 'polygon';
  if (fW) fW.style.display = (isCircle || isPoly) ? 'none' : 'flex';
  if (fH) fH.style.display = (isCircle || isPoly) ? 'none' : 'flex';
  if (fD) fD.style.display = isCircle ? 'flex' : 'none';
}

function setupCatiaSketcher() {
  const planeBtns = document.querySelectorAll('[data-sk-plane]');
  const treePlaneBtns = document.querySelectorAll('.plane-tree-btn[data-plane]');
  const shapeBtns = document.querySelectorAll('[data-sk-shape]');

  const selectPlane = (pl, openSketchTab = false) => {
    activeSketchPlane = pl;
    planeBtns.forEach((b) => b.classList.toggle('active', b.dataset.skPlane === pl));
    treePlaneBtns.forEach((b) => b.classList.toggle('active', b.dataset.plane === pl));
    if (openSketchTab) {
      const skTab = document.querySelector('.tab-btn[data-target="pane-sketch"]');
      if (skTab) skTab.click();
    }
    viewer.setSketchConfig(readSketchUiState(true));
    renderCatiaSpecTree(currentCode);
  };

  planeBtns.forEach((btn) => btn.addEventListener('click', () => selectPlane(btn.dataset.skPlane, false)));
  treePlaneBtns.forEach((btn) => btn.addEventListener('click', () => selectPlane(btn.dataset.plane, true)));

  shapeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSketchShape = btn.dataset.skShape;
      shapeBtns.forEach((b) => b.classList.toggle('active', b.dataset.skShape === activeSketchShape));
      syncSketchShapeFields();
      viewer.resetSketchDrawing();
      viewer.setSketchConfig(readSketchUiState(true));
    });
  });

  ['skOffset', 'skSnap', 'skU', 'skV', 'skWidth', 'skHeight', 'skDiameter', 'skAngle', 'skConcOrigin', 'skLockU0', 'skLockV0'].forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => viewer.setSketchConfig(readSketchUiState(true)));
      el.addEventListener('change', () => viewer.setSketchConfig(readSketchUiState(true)));
    }
  });

  const btnNormal = document.getElementById('btnSkNormalView');
  if (btnNormal) {
    btnNormal.addEventListener('click', () => {
      const off = parseFloat(document.getElementById('skOffset')?.value || '0') || 0;
      viewer.setNormalView(activeSketchPlane, off);
      viewer.setSketchConfig(readSketchUiState(true));
    });
  }

  const btnDraw3d = document.getElementById('btnSkDraw3d');
  if (btnDraw3d) {
    btnDraw3d.addEventListener('click', () => {
      const next = viewer.pointerMode === 'sketch' ? 'orbit' : 'sketch';
      viewer.setPointerMode(next);
      btnDraw3d.classList.toggle('active', next === 'sketch');
      const btnSkTop = document.getElementById('btnSketchMode');
      if (btnSkTop) btnSkTop.classList.toggle('active', next === 'sketch');
      viewer.setSketchConfig(readSketchUiState(true));
      if (elHudMeasure) {
        if (next === 'sketch') {
          elHudMeasure.style.display = 'inline-flex';
          elHudMeasure.innerHTML = `✏️ <b>Tracé sur ${activeSketchPlane} :</b> cliquez sur le plan dans la vue 3D…`;
        } else {
          elHudMeasure.style.display = 'none';
        }
      }
    });
  }

  const btnReset = document.getElementById('btnSkReset');
  if (btnReset) {
    btnReset.addEventListener('click', () => {
      viewer.resetSketchDrawing();
      const hint = document.getElementById('skDrawHint');
      if (hint) hint.textContent = 'Tracé réinitialisé. Cliquez sur le plan 3D ou saisissez les cotes.';
    });
  }

  viewer.onSketchDrawCallback = (cfg) => {
    const setVal = (id, v) => {
      const el = document.getElementById(id);
      if (el && v !== undefined) el.value = v;
    };
    setVal('skU', cfg.u);
    setVal('skV', cfg.v);
    setVal('skWidth', cfg.width);
    setVal('skHeight', cfg.height);
    setVal('skDiameter', cfg.diameter);
    setVal('skAngle', cfg.angle);
    const hint = document.getElementById('skDrawHint');
    if (hint) {
      if (cfg.shape === 'polygon') {
        hint.textContent = `Contour libre : ${(cfg.points || []).length} point(s) tracé(s) sur ${cfg.plane}.`;
      } else if (cfg.pendingClicks === 1) {
        hint.textContent = `1er point fixé en (${cfg.u}, ${cfg.v}) — cliquez le 2ème point sur le plan ${cfg.plane}.`;
      } else {
        hint.textContent = `Esquisse tracée sur ${cfg.plane} en (${cfg.u}, ${cfg.v}). Ajustez la profondeur puis validez !`;
      }
    }
  };

  const btnSkApply = document.getElementById('btnSkApply');
  if (btnSkApply) {
    btnSkApply.addEventListener('click', async () => {
      const sk = readSketchUiState(true);
      const code = (elCodeEditor.value || currentCode || '').trim();
      const fb = document.getElementById('skFeedback');

      showOverlay(`Application de l'esquisse CATIA (${sk.plane})...`);
      btnSkApply.disabled = true;
      try {
        const res = await fetch('/api/sketch/apply', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, sketch: sk }),
        });
        const data = await res.json();
        if (data.success) {
          if (code) {
            cadUndoStack.push(code);
            elBtnCadUndo.disabled = false;
          }
          if (fb) {
            fb.textContent = `✅ Esquisse (${sk.mode}) sur ${sk.plane} générée en 3D !`;
            fb.style.color = '#3fb950';
          }
          viewer.setSketchConfig({ active: false });
          viewer.setPointerMode('orbit');
          document.getElementById('btnSkDraw3d')?.classList.remove('active');
          document.getElementById('btnSketchMode')?.classList.remove('active');
          handleGenerationResponse(data);
        } else {
          if (fb) {
            fb.textContent = `❌ ${data.error || data.detail || 'Erreur esquisse'}`;
            fb.style.color = '#f85149';
          }
        }
      } catch (err) {
        if (fb) {
          fb.textContent = `❌ Erreur: ${err.message}`;
          fb.style.color = '#f85149';
        }
      } finally {
        hideOverlay();
        btnSkApply.disabled = false;
      }
    });
  }

  // Show sketch preview automatically whenever user opens Sketch tab
  const skTabBtn = document.querySelector('.tab-btn[data-target="pane-sketch"]');
  if (skTabBtn) {
    skTabBtn.addEventListener('click', () => viewer.setSketchConfig(readSketchUiState(true)));
  }
  syncSketchShapeFields();
}

function renderCadParams(op) {
  const fields = CAD_OP_FIELDS[op] || [];
  elCadToolParams.innerHTML = '';
  for (const f of fields) {
    const wrap = document.createElement('div');
    wrap.className = 'cad-param-field';
    const lbl = document.createElement('label');
    lbl.textContent = f.label;
    wrap.appendChild(lbl);

    if (f.type === 'select') {
      const sel = document.createElement('select');
      sel.className = 'select-ctrl';
      sel.dataset.param = f.id;
      for (const [val, text] of f.options) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = text;
        sel.appendChild(opt);
      }
      wrap.appendChild(sel);
    } else {
      const inp = document.createElement('input');
      inp.type = f.type || 'number';
      inp.className = 'input-text';
      inp.dataset.param = f.id;
      inp.value = f.value;
      if (f.step) inp.step = f.step;
      if (f.min !== undefined) inp.min = f.min;
      wrap.appendChild(inp);
    }
    elCadToolParams.appendChild(wrap);
  }
}

async function onCadApplyClicked() {
  const code = (elCodeEditor.value || currentCode).trim();
  if (!code) {
    elCadToolFeedback.textContent = '⚠️ Chargez ou générez d\'abord une pièce 3D.';
    return;
  }

  const params = {};
  elCadToolParams.querySelectorAll('[data-param]').forEach((el) => {
    if (el.type === 'number') {
      params[el.dataset.param] = parseFloat(el.value);
    } else if (el.value === 'true' || el.value === 'false') {
      params[el.dataset.param] = el.value === 'true';
    } else {
      params[el.dataset.param] = el.value;
    }
  });

  if (elChkUsePickPoint && elChkUsePickPoint.checked && pickedPoint3D) {
    params.point = [pickedPoint3D.x, pickedPoint3D.y, pickedPoint3D.z];
    if (params.edges && (activeCadOp === 'fillet' || activeCadOp === 'chamfer')) {
      params.edges = 'nearest';
    }
    if (activeCadOp === 'shell' && params.face !== 'none') {
      params.face = 'nearest';
    }
  }

  showOverlay(`Application de l'opération CAO (${activeCadOp})...`);
  elBtnCadApply.disabled = true;
  try {
    const res = await fetch('/api/modify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, operation: activeCadOp, params }),
    });
    const data = await res.json();
    if (data.success) {
      cadUndoStack.push(code);
      elBtnCadUndo.disabled = false;
      elCadToolFeedback.textContent = `✅ Opération '${activeCadOp}' appliquée !`;
      elCadToolFeedback.style.color = '#3fb950';
      handleGenerationResponse(data);
    } else {
      elCadToolFeedback.textContent = `❌ ${data.error || 'Opération impossible sur cette géométrie'}`;
      elCadToolFeedback.style.color = '#f85149';
    }
  } catch (err) {
    elCadToolFeedback.textContent = `❌ Erreur: ${err.message}`;
    elCadToolFeedback.style.color = '#f85149';
  } finally {
    hideOverlay();
    elBtnCadApply.disabled = false;
  }
}

async function onCadUndoClicked() {
  if (!cadUndoStack.length) return;
  const previousCode = cadUndoStack.pop();
  elBtnCadUndo.disabled = cadUndoStack.length === 0;
  elCodeEditor.value = previousCode;
  await onRecalculateClicked();
  elCadToolFeedback.textContent = '↩️ Dernière opération annulée.';
  elCadToolFeedback.style.color = '#f0883e';
}

// ── CATIA V5 Specification Tree (Overlay on 3D Viewport) ────────────────────
const catiaExpandedNodes = new Set(['root', 'partbody', 'constraints']);
let catiaSelectedNodeId = 'root';

function parseCadBodiesFromCode(code) {
  const bodies = [];
  const seen = new Set();
  const lines = (code || '').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    const m = line.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*(.+)$/);
    if (!m) continue;
    const varName = m[1];
    const rhs = m[2];
    if (varName.startsWith('_') || varName === 'result') continue;
    if (/cq\.|Workplane|\.faces\(|\.edges\(|\.union\(|\.cut\(|\.extrude\(/.test(rhs) && !seen.has(varName)) {
      seen.add(varName);
      bodies.push(varName);
    }
  }
  return bodies;
}

function renderCatiaSpecTree(code) {
  const container = document.getElementById('catiaSpecTree');
  if (!container) return;

  const lines = (code || '').split('\n');
  const caoOps = [];
  lines.forEach((l, idx) => {
    if (l.trim().startsWith('# [CAO]')) {
      caoOps.push({ label: l.trim().replace('# [CAO]', '').trim(), lineIndex: idx });
    }
  });
  const bodies = parseCadBodiesFromCode(code);

  const treeData = {
    id: 'root',
    icon: '📦',
    label: 'Pièce_CAO_01 (Part1)',
    children: [
      {
        id: 'planes',
        icon: '📐',
        label: 'Plans de référence',
        children: [
          { id: 'plane_xy', icon: '🟦', label: 'xy plane', action: () => selectPlaneFromTree('XY') },
          { id: 'plane_yz', icon: '🟩', label: 'yz plane', action: () => selectPlaneFromTree('YZ') },
          { id: 'plane_zx', icon: '🟥', label: 'zx plane', action: () => selectPlaneFromTree('XZ') },
        ],
      },
      {
        id: 'partbody',
        icon: '⚙️',
        label: 'Corps principal (PartBody)',
        children: [
          {
            id: 'base_geom',
            icon: '🧊',
            label: 'Solide de base.1',
            action: () => document.querySelector('.tab-btn[data-target="pane-cad-tools"]')?.click(),
          },
          ...caoOps.map((op, i) => ({
            id: `op_${i}`,
            icon: '🔧',
            label: op.label,
            deletableLine: op.lineIndex,
            action: () => document.querySelector('.tab-btn[data-target="pane-cad-tools"]')?.click(),
          })),
        ],
      },
      ...(bodies.length
        ? [{
            id: 'bodies',
            icon: '🧩',
            label: `Composants (${bodies.length})`,
            children: bodies.map((b, i) => ({
              id: `body_${i}`,
              icon: '📄',
              label: `${b}.1`,
              action: () => document.querySelector('.tab-btn[data-target="pane-editor"]')?.click(),
            })),
          }]
        : []),
      {
        id: 'constraints',
        icon: '🔗',
        label: 'Constraints',
        children: [
          {
            id: 'c_plane',
            icon: '📏',
            label: `Plan actif: ${activeSketchPlane}`,
            action: () => document.querySelector('.tab-btn[data-target="pane-sketch"]')?.click(),
          },
          ...(pickedPoint3D
            ? [{
                id: 'c_pick',
                icon: '🎯',
                label: `Point (${pickedPoint3D.x}, ${pickedPoint3D.y}, ${pickedPoint3D.z})`,
                action: () => document.querySelector('.tab-btn[data-target="pane-cad-tools"]')?.click(),
              }]
            : []),
          {
            id: 'c_edit',
            icon: '✏️',
            label: 'Éditer contraintes…',
            action: () => document.querySelector('.tab-btn[data-target="pane-sketch"]')?.click(),
          },
        ],
      },
      {
        id: 'apps',
        icon: '📁',
        label: 'Applications',
        children: [
          { id: 'app_step', icon: '💾', label: 'Export STEP AP214', action: () => document.getElementById('btnDownloadStep')?.click() },
          { id: 'app_catia', icon: '⚙️', label: 'Macro CATIA (.catvbs)', action: () => document.getElementById('btnDownloadCatiaMacro')?.click() },
          { id: 'app_sw', icon: '🧩', label: 'Macro SolidWorks (.bas)', action: () => document.getElementById('btnDownloadSwMacro')?.click() },
        ],
      },
    ],
  };

  function buildNode(node) {
    const li = document.createElement('li');
    li.className = 'catia-tree-item';

    const row = document.createElement('div');
    row.className = 'catia-node-row' + (catiaSelectedNodeId === node.id ? ' selected' : '');

    const hasChildren = Array.isArray(node.children) && node.children.length > 0;
    const isExpanded = catiaExpandedNodes.has(node.id);

    if (hasChildren) {
      const box = document.createElement('span');
      box.className = 'catia-toggle-box';
      box.textContent = isExpanded ? '−' : '+';
      box.addEventListener('click', (e) => {
        e.stopPropagation();
        if (catiaExpandedNodes.has(node.id)) {
          catiaExpandedNodes.delete(node.id);
        } else {
          catiaExpandedNodes.add(node.id);
        }
        renderCatiaSpecTree(currentCode);
      });
      row.appendChild(box);
    }

    const ico = document.createElement('span');
    ico.className = 'catia-node-icon';
    ico.textContent = node.icon;
    row.appendChild(ico);

    const lbl = document.createElement('span');
    lbl.className = 'catia-node-label';
    lbl.textContent = node.label;
    row.appendChild(lbl);

    if (node.deletableLine !== undefined) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'catia-node-del';
      del.title = 'Supprimer cette opération de l\'arbre';
      del.textContent = '✖';
      del.addEventListener('click', async (e) => {
        e.stopPropagation();
        await removeCaoBlockAtLine(node.deletableLine);
      });
      row.appendChild(del);
    }

    row.addEventListener('click', () => {
      catiaSelectedNodeId = node.id;
      if (node.action) node.action();
      renderCatiaSpecTree(currentCode);
    });

    li.appendChild(row);

    if (hasChildren && isExpanded) {
      const ul = document.createElement('ul');
      ul.className = 'catia-tree-children';
      for (const ch of node.children) {
        ul.appendChild(buildNode(ch));
      }
      li.appendChild(ul);
    }
    return li;
  }

  container.innerHTML = '';
  const rootUl = document.createElement('ul');
  rootUl.className = 'catia-tree-root';
  rootUl.appendChild(buildNode(treeData));
  container.appendChild(rootUl);
}

function selectPlaneFromTree(pl) {
  activeSketchPlane = pl;
  document.querySelectorAll('[data-sk-plane]').forEach((b) => b.classList.toggle('active', b.dataset.skPlane === pl));
  document.querySelectorAll('.plane-tree-btn[data-plane]').forEach((b) => b.classList.toggle('active', b.dataset.plane === pl));
  document.querySelector('.tab-btn[data-target="pane-sketch"]')?.click();
  viewer.setSketchConfig(readSketchUiState(true));
}

async function removeCaoBlockAtLine(commentLineIdx) {
  const lines = (elCodeEditor.value || currentCode || '').split('\n');
  if (commentLineIdx < 0 || commentLineIdx >= lines.length) return;
  let endIdx = commentLineIdx + 1;
  while (endIdx < lines.length && lines[endIdx].trim() !== '' && !lines[endIdx].trim().startsWith('# [CAO]')) {
    endIdx++;
  }
  cadUndoStack.push(lines.join('\n'));
  elBtnCadUndo.disabled = false;
  lines.splice(commentLineIdx, endIdx - commentLineIdx);
  elCodeEditor.value = lines.join('\n').trim() + '\n';
  await onRecalculateClicked();
}

function updateFeatureTree(code) {
  renderCatiaSpecTree(code);
  if (!elFeatureTree) return;
  const lines = (code || '').split('\n');
  const ops = lines
    .map((l) => l.trim())
    .filter((l) => l.startsWith('# [CAO]'))
    .map((l) => l.replace('# [CAO]', '').trim());

  elFeatureTree.innerHTML = '<li class="feature-item">📦 Corps principal (Pièce de base)</li>';
  ops.forEach((opLabel, idx) => {
    const li = document.createElement('li');
    li.className = 'feature-item';
    li.textContent = `${idx + 1}. ${opLabel}`;
    elFeatureTree.appendChild(li);
  });
}

