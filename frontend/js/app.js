/**
 * 3D CAD Studio — Main Application Controller
 * Handles user interactions, API requests, code editor syncing, and metrology updates.
 */

import { CADViewer } from './viewer.js?v=5';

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

// Web Harness elements
const elHarnessDesc = document.getElementById('harnessDescInput');
const elHarnessProvider = document.getElementById('harnessProvider');
const elHarnessModelSelect = document.getElementById('harnessModelSelect');
const elBtnHarnessAuto = document.getElementById('btnHarnessAuto');
const elBtnHarnessOpen = document.getElementById('btnHarnessOpen');
const elHarnessResponseInput = document.getElementById('harnessResponseInput');
const elBtnHarnessImport = document.getElementById('btnHarnessImport');
const elHarnessStatus = document.getElementById('harnessStatus');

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
  // 1. Initialize Three.js CAD Viewer
  viewer = new CADViewer('viewport-container');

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
  } else {
    elApiKeyBadge.className = 'badge badge-purple';
    elApiKeyBadge.textContent = '⚡ Mode Démo';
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

  // 3D Pick Point, Measure & Section Clipping
  const btnPick = document.getElementById('btnPickPoint');
  const btnMeasure = document.getElementById('btnMeasure');
  const btnClearMarkers = document.getElementById('btnClearMarkers');
  const btnClip = document.getElementById('btnClip');
  const clipSlider = document.getElementById('clipSlider');

  const syncPointerButtons = (mode) => {
    viewer.setPointerMode(mode);
    if (btnPick) btnPick.classList.toggle('active', mode === 'pick');
    if (btnMeasure) btnMeasure.classList.toggle('active', mode === 'measure');
  };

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
    // Switch to CAD Tools tab so user sees the captured point & can apply an operation directly
    const cadTabBtn = document.querySelector('.tab-btn[data-target="pane-cad-tools"]');
    if (cadTabBtn) cadTabBtn.click();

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
  showOverlay(`Génération du modèle "${presetKey}"...`);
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
    showFeedback(`Erreur: ${err.message}`, 'error');
  } finally {
    hideOverlay();
  }
}

async function onGenerateClicked() {
  const prompt = elPromptInput.value.trim();
  if (!prompt) {
    alert('Veuillez décrire la pièce mécanique à modéliser.');
    return;
  }

  showOverlay('Génération CAO paramétrique en cours...');
  elBtnGenerate.disabled = true;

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
    showFeedback(`Erreur de connexion: ${err.message}`, 'error');
  } finally {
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
    showFeedback(`Échec: ${data.error || 'Erreur inconnue'}`, 'error');
    return;
  }

  // 1. Update Code Editor & Feature Tree
  currentCode = data.code || '';
  elCodeEditor.value = currentCode;
  updateFeatureTree(currentCode);

  // 2. Load 3D model into Three.js
  if (data.stl_base64) {
    const stats = viewer.loadSTL(data.stl_base64);
    if (stats && elHudTri) {
      elHudTri.innerHTML = `TRI: <b>${stats.triangles.toLocaleString()}</b>`;
    }
  }

  // 3. Update Metrology Properties
  const props = data.properties || {};
  updateMetrology(props);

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
  // Keep description fields synchronized in both directions
  if (elPromptInput && elHarnessDesc) {
    elHarnessDesc.value = elPromptInput.value;
    elPromptInput.addEventListener('input', () => {
      elHarnessDesc.value = elPromptInput.value;
    });
    elHarnessDesc.addEventListener('input', () => {
      elPromptInput.value = elHarnessDesc.value;
    });
  }
  if (elBtnHarnessAuto) elBtnHarnessAuto.addEventListener('click', onHarnessAutoClicked);
  if (elBtnHarnessOpen) elBtnHarnessOpen.addEventListener('click', onHarnessOpenClicked);
  if (elBtnHarnessImport) elBtnHarnessImport.addEventListener('click', onHarnessImportClicked);
}

async function onHarnessAutoClicked() {
  const description = ((elHarnessDesc && elHarnessDesc.value) || elPromptInput.value || '').trim();
  if (!description) {
    elHarnessStatus.textContent = '⚠️ Veuillez saisir la description de la pièce ci-dessus.';
    elHarnessStatus.style.color = '#f0883e';
    return;
  }
  const provider = elHarnessProvider.value;
  const model = elHarnessModelSelect ? elHarnessModelSelect.value : 'auto';
  showOverlay(`Web Harness Autonome (${provider} / ${model}) : envoi du prompt et attente du code...`);
  elBtnHarnessAuto.disabled = true;
  elHarnessStatus.textContent = `🤖 Navigateur ouvert sur ${provider} (${model})... Connectez-vous si demandé, le code sera récupéré automatiquement.`;
  elHarnessStatus.style.color = '#79c0ff';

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
    elHarnessStatus.textContent = `❌ Erreur réseau: ${err.message}`;
    elHarnessStatus.style.color = '#f85149';
  } finally {
    hideOverlay();
    elBtnHarnessAuto.disabled = false;
  }
}

async function onHarnessOpenClicked() {
  const description = ((elHarnessDesc && elHarnessDesc.value) || elPromptInput.value || '').trim();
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
  if (btnPick) btnPick.classList.remove('active');
  if (btnMeasure) btnMeasure.classList.remove('active');
  if (elHudMeasure) elHudMeasure.style.display = 'none';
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

function updateFeatureTree(code) {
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

