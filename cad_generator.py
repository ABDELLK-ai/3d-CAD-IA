"""
CAD Generator — Converts natural language descriptions into CadQuery code
using the Google Gemini REST API directly, then generates STEP/STL files.

Uses the REST API directly (no SDK version dependency).
"""
import socket
import re
import os
import json
import ast
import textwrap
import urllib.request
import urllib.error

# Ensure font directories for OpenCASCADE Font_FontMgr in headless Linux containers
if "CSF_FontDirectories" not in os.environ:
    for _fdir in ["/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype", "/usr/share/fonts"]:
        if os.path.isdir(_fdir):
            os.environ["CSF_FontDirectories"] = _fdir
            break

import cadquery as cq


# ─── System prompt for Gemini ────────────────────────────────────────────────
SYSTEM_PROMPT = (
    "IMPORTANT: OUTPUT PURE PYTHON SOURCE CODE TEXT ONLY inside ```python ... ```.\n"
    "DO NOT generate images, renders, binary files, or downloadable attachments, and DO NOT invoke file/image tools. "
    "This is strictly a Python coding task — our external script will execute the Python text code you write.\n\n"
    "You are an expert mechanical CAD engineer who translates natural-language part descriptions "
    "into clean, robust, runnable CadQuery Python code.\n\n"
    "STRICT RULES:\n"
    "1. Enclose your Python code in a single ```python ... ``` markdown code block.\n"
    "2. Do NOT output internal thinking, conversational text, or reasoning outside or inside the code block.\n"
    "3. Output EXACTLY ONE single, finished, working Python script. Do NOT output multiple attempts, scratch work, or alternative drafts.\n"
    "4. The final result MUST be stored in a variable named exactly: `result`\n"
    "5. Use only the `cadquery` library (pre-imported as `cq`).\n"
    "6. Keep geometry realistic, manifold, and parametric.\n"
    "7. Do NOT call show_object(), exporters.export(), or any display function.\n"
    "8. All top-level code (imports, variable assignments, result =) MUST have ZERO indentation (start at column 0).\n"
    "9. Every non-code line inside the block MUST begin with a '#' comment. NEVER write un-commented English headings like 'Base parameters' or '1. Base plate'.\n\n"
    "AUTONOMOUS PROMPT EXPANSION & ENGINEERING SPECIFICATION (CRITICAL FOR SHORT / HIGH-LEVEL REQUESTS):\n"
    "  • Users often provide brief or high-level requests without dimensions or details (e.g., 'génère moi un prototype de fusée', 'drone frame', 'gearbox housing', 'robotic gripper').\n"
    "  • BEFORE writing geometry, YOU MUST expand the user's request into a complete, detailed mechanical CAD specification (an adapted engineering prompt) and write a concise summary of those inferred specs as `# [SPEC] ...` comments at the top of the Python script.\n"
    "  • Fill in ALL missing engineering details automatically:\n"
    "    1. Sub-part decomposition: split prototypes into realistic named sub-components assigned to clear variables (e.g. for a rocket: `nose_cone`, `payload_bay`, `fuselage`, `fins`, `engine_nozzle`, `mounting_collar`) before combining into `result`.\n"
    "    2. Parametric dimensions & constraints (mm): define all key dimensions, wall thicknesses, clearances, bolt-circle radii, angles, and fillet/chamfer sizes as top-level Python variables so the part is 100% parametric and proportional.\n"
    "    3. Assembly & manifold alignment: enforce concentricity, coaxial alignment, and solid overlap/face-mounting between sub-parts so `.union()` produces ONE clean, watertight manifold solid (`MANIFOLD_SOLID_BREP`) ready for CATIA / SolidWorks.\n"
    "    4. Functional mechanical details: add realistic features (flanges, mounting holes, exhaust bores, ribs, chamfers, grooves, aerodynamic tapers) while obeying the CadQuery stability rules below.\n\n"
    "CRITICAL CADQUERY API RULES (AVOID THESE COMMON BUGS):\n"
    "  • NEVER CALL .arc()! CadQuery Workplane has NO .arc() method. To round arm tops or bracket ends, use 3D fillets: .edges('>Z and |Y').fillet(radius) or .edges('|Y').fillet(radius), or combine with cylinders.\n"
    "  • NEVER PASS centerPoint to .workplane()! .workplane() takes NO centerPoint argument. To shift sketch origin, use .center(x, y) after .workplane().\n"
    "  • Text engraving: use .faces('>Z').workplane().center(x, y).text('TEXT', fontsize=4.0, distance=-0.6). Note that fontsize is all lowercase, and distance is negative for engraving cut depth. Do NOT use fontSize or depth.\n"
    "  • .box() on a fresh Workplane does NOT take combine=True (e.g. use cq.Workplane('XY').box(L, W, H)). combine=True is only valid when adding to an existing solid.\n"
    "  • CRITICAL FILLET/CHAMFER RULE (PREVENTS 'BRep_API: command not done'):\n"
    "    NEVER CALL .edges('|Z').chamfer() or .edges('|Z').fillet() on complex profiles (gears, teeth, sprockets, splines, or multi-vertex polygons)!\n"
    "    Calling .edges('|Z') on a gear selects all 80+ vertical tooth flank corners simultaneously, which immediately crashes OpenCASCADE with 'BRep_API: command not done'.\n"
    "    When generating gears, sprockets, or complex profiles, DO NOT add decorative chamfers or fillets to the teeth. Keep tooth geometries clean.\n"
    "  • GEARS & TEETH PATTERN: Compute tooth vertices in polar coordinates around the center in a loop, close the profile with cq.Workplane('XY').polyline(pts).close(), extrude once with .extrude(thickness), and add the bore with .faces('>Z').workplane().hole(bore_dia). Do NOT chamfer tooth edges.\n\n"
    "AVAILABLE CadQuery PATTERNS:\n"
    "  box                       -> cq.Workplane('XY').box(L, W, H)\n"
    "  cylinder                  -> cq.Workplane('XY').cylinder(height, radius)\n"
    "  sphere                    -> cq.Workplane('XY').sphere(radius)\n"
    "  through hole              -> .faces('>Z').workplane().hole(diameter)\n"
    "  counterbore (lamage)      -> .faces('>Z').workplane().cboreHole(holeDiameter, cboreDiameter, cboreDepth)\n"
    "  countersink (fraisure)    -> .faces('>Z').workplane().cskHole(holeDiameter, cskDiameter, cskAngle)\n"
    "  shell (hollow)            -> .shell(-thickness)\n"
    "  chamfer                   -> .edges('|Z').chamfer(size) or .edges('>Z').chamfer(size)\n"
    "  fillet                    -> .edges('|Z').fillet(size) or .edges('>Z').fillet(size)\n"
    "  clevis / bracket in U     ->\n"
    "      base = cq.Workplane('XY').box(L, W, H_base)\n"
    "      arms = base.faces('>Z').workplane().box(L, W, H_arm, centered=(True, True, False), combine=True)\n"
    "      clevis = arms.faces('>Z').workplane().rect(gap_w, W + 2).cutBlind(-H_arm)\n"
    "      clevis = clevis.faces('>Z').edges('|Y').fillet(arm_thickness / 2.0)\n"
    "      clevis = clevis.faces('>X').workplane().center(0, pin_z).hole(pin_dia)\n"
    "  text / engraving          -> .faces('<Y').workplane().center(x, y).text('TEXT', fontsize=4.0, distance=-0.6)\n"
    "  union                     -> result = body1.union(body2)\n"
    "  cut                       -> result = body1.cut(body2)\n\n"
    "EXAMPLE for 'a 100x60x20mm rectangular plate with four 8mm holes at corners':\n"
    "```python\n"
    "import cadquery as cq\n"
    "plate = cq.Workplane('XY').box(100, 60, 20)\n"
    "result = (\n"
    "    plate\n"
    "    .faces('>Z').workplane()\n"
    "    .pushPoints([(-40, -20), (40, -20), (-40, 20), (40, 20)])\n"
    "    .hole(8)\n"
    ")\n"
    "```\n"
)

# ─── Gemini REST API Configuration ──────────────────────────────────────────
# Default candidate models in order of priority (latest frontier & fast code models first)
DEFAULT_PREFERRED_MODELS = [
    "gemini-4-neon",
    "gemini-4-hydrogen",
    "gemini-4-argon",
    "gemini-4-carbon",
    "gemini-3.8-flash",
    "gemini-3.6-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.1-pro-preview",
    "gemini-3-flash-preview",
    "gemini-flash-latest",
    "gemini-pro-latest",
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
]

# Patterns for models that cannot be used for text-to-CAD generation
DISALLOWED_PATTERNS = (
    "-tts",
    "-audio",
    "-image",
    "-video",
    "embedding",
    "imagen",
    "lyria",
    "veo",
    "realtime",
    "robotics",
    "medlm",
    "gemini-decision",
    "deep-research",
)

_LAST_USED_MODEL = None
PIPELINE_STATUS_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "output", ".pipeline_status.json")
_PIPELINE_STATUS = {
    "stage": 0,
    "status": "idle",
    "title": "En attente d'une description",
    "detail": "Saisissez une description ou sélectionnez un exemple pour démarrer.",
    "prompt_preview": "",
    "code_lines": 0,
    "model": "",
    "error": "",
    "updated_at": 0.0,
}


def set_pipeline_status(
    stage: int,
    title: str,
    detail: str = "",
    status: str = "running",
    prompt_preview: str = None,
    code_lines: int = None,
    model: str = None,
    error: str = "",
) -> None:
    """Update live pipeline progress in memory and on disk (for subprocess & API polling)."""
    import time as _time

    _PIPELINE_STATUS["stage"] = stage
    _PIPELINE_STATUS["status"] = status
    _PIPELINE_STATUS["title"] = title
    _PIPELINE_STATUS["detail"] = detail
    _PIPELINE_STATUS["error"] = error
    _PIPELINE_STATUS["updated_at"] = _time.time()
    if prompt_preview is not None:
        _PIPELINE_STATUS["prompt_preview"] = prompt_preview
    if code_lines is not None:
        _PIPELINE_STATUS["code_lines"] = code_lines
    if model is not None:
        _PIPELINE_STATUS["model"] = model
    try:
        os.makedirs(os.path.dirname(PIPELINE_STATUS_FILE), exist_ok=True)
        tmp_path = PIPELINE_STATUS_FILE + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(_PIPELINE_STATUS, f, ensure_ascii=False)
        os.replace(tmp_path, PIPELINE_STATUS_FILE)
    except Exception:
        pass


def get_pipeline_status() -> dict:
    """Return latest pipeline status, preferring disk snapshot if newer (from subprocess)."""
    try:
        if os.path.exists(PIPELINE_STATUS_FILE):
            with open(PIPELINE_STATUS_FILE, "r", encoding="utf-8") as f:
                disk = json.load(f)
            if disk.get("updated_at", 0) >= _PIPELINE_STATUS.get("updated_at", 0):
                return disk
    except Exception:
        pass
    return dict(_PIPELINE_STATUS)

# ─── Built-in Preset Examples (Offline Demo Mode) ────────────────────────────
PRESET_EXAMPLES = {
    "Plaque percée": {
        "description": (
            "Une plaque rectangulaire en acier de 120mm x 80mm x 15mm "
            "avec 4 trous de 10mm de diamètre aux coins, à 10mm des bords."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Plaque rectangulaire 120x80x15mm\n"
            "plate = cq.Workplane('XY').box(120, 80, 15)\n\n"
            "# 4 trous Ø10mm aux coins, à 10mm des bords (entraxe 100x60mm)\n"
            "result = (\n"
            "    plate.faces('>Z')\n"
            "    .workplane()\n"
            "    .pushPoints([(-50, -30), (50, -30), (-50, 30), (50, 30)])\n"
            "    .hole(10)\n"
            ")\n"
        ),
    },
    "Boulon hexagonal": {
        "description": (
            "Un boulon M16 avec une tête hexagonale de 24mm de plat, hauteur de tête 10mm, "
            "et un filetage cylindrique de 16mm de diamètre et 60mm de longueur."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Tête hexagonale 24mm sur plat (diamètre circonscrit ~27.71mm), hauteur 10mm\n"
            "head = cq.Workplane('XY').polygon(nSides=6, diameter=27.71).extrude(10)\n\n"
            "# Corps de vis cylindrique M16 (diamètre 16mm, longueur 60mm)\n"
            "shank = head.faces('>Z').workplane().circle(8).extrude(60)\n\n"
            "# Chanfrein d'extrémité 1.5mm\n"
            "result = shank.faces('>Z').chamfer(1.5)\n"
        ),
    },
    "Équerre de support": {
        "description": (
            "Une équerre en L en aluminium: deux faces perpendiculaires de 80mm x 60mm "
            "avec une épaisseur de 8mm, arrondie sur les bords intérieurs à rayon 5mm."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Profil en L 80x60mm, épaisseur 8mm, largeur 50mm\n"
            "pts = [(0, 0), (80, 0), (80, 8), (8, 8), (8, 60), (0, 60)]\n"
            "bracket = cq.Workplane('XY').polyline(pts).close().extrude(50)\n\n"
            "# Congé intérieur de 5mm sur l'arête intérieure\n"
            "result = bracket.edges(cq.NearestToPointSelector((8, 8, 25))).fillet(5)\n"
        ),
    },
    "Boîtier creux": {
        "description": (
            "Un boîtier rectangulaire creux de 100x70x50mm, épaisseur de paroi 4mm, "
            "ouvert en haut. Avec un congé de 3mm sur toutes les arêtes extérieures."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Boîtier extérieur 100x70x50mm avec congés verticaux de 3mm\n"
            "box = cq.Workplane('XY').box(100, 70, 50).edges('|Z').fillet(3)\n\n"
            "# Coque ouverte en haut (épaisseur paroi 4mm)\n"
            "result = box.faces('>Z').shell(-4)\n"
        ),
    },
    "Cylindre fileté": {
        "description": (
            "Un cylindre de 50mm de diamètre et 80mm de hauteur avec un trou central "
            "de 20mm de diamètre et un chanfrein de 2mm sur les deux faces supérieures."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Cylindre Ø50x80mm avec alésage central traversant Ø20mm\n"
            "cyl = cq.Workplane('XY').cylinder(80, 25)\n"
            "bore = cyl.faces('>Z').workplane().hole(20)\n\n"
            "# Chanfrein 2mm sur la face supérieure\n"
            "result = bore.faces('>Z').chamfer(2)\n"
        ),
    },
    "Bride circulaire": {
        "description": (
            "Une bride circulaire de tuyauterie: disque de 120mm de diamètre, 15mm d'épaisseur, "
            "alésage central de 50mm, et 4 trous de fixation de 12mm répartis sur un cercle de 90mm."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Bride circulaire Ø120mm, épaisseur 15mm, alésage central Ø50mm\n"
            "flange = (\n"
            "    cq.Workplane('XY')\n"
            "    .circle(60)\n"
            "    .extrude(15)\n"
            "    .faces('>Z')\n"
            "    .workplane()\n"
            "    .hole(50)\n"
            "    .faces('>Z')\n"
            "    .workplane()\n"
            "    .polygon(nSides=4, diameter=90)\n"
            "    .vertices()\n"
            "    .hole(12)\n"
            ")\n"
            "result = flange\n"
        ),
    },
    "Arbre épaulé claveté": {
        "description": (
            "Un arbre mécanique étagé: premier cylindre Ø40mm x 50mm de long, second cylindre "
            "Ø25mm x 60mm de long, avec chanfreins de 1.5mm aux extrémités."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Premier étage de l'arbre: Ø40mm x 50mm\n"
            "base = cq.Workplane('XY').cylinder(50, 20)\n\n"
            "# Second étage: Ø25mm x 60mm centré sur la face supérieure\n"
            "step = base.faces('>Z').workplane().circle(12.5).extrude(60)\n\n"
            "# Chanfreins d'extrémité 1.5mm\n"
            "result = step.faces('>Z').chamfer(1.5).faces('<Z').chamfer(1.5)\n"
        ),
    },
    "Cylindre avec lamage": {
        "description": (
            "Un cylindre de 60mm de diamètre et 45mm de hauteur, traversé par un trou central "
            "de 24mm de diamètre, avec un lamage supérieur de 36mm de diamètre sur 12mm de profondeur "
            "et un chanfrein de 2mm sur la face supérieure."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# Cylindre Ø60x45mm (rayon 30mm) avec chanfrein 2mm supérieur\n"
            "cyl = cq.Workplane('XY').cylinder(45, 30).edges('>Z').chamfer(2)\n\n"
            "# Alésage central Ø24mm traversant et lamage Ø36mm x 12mm de profondeur\n"
            "result = cyl.faces('>Z').workplane().cboreHole(24, 36, 12)\n"
        ),
    },
    "Chape d'articulation en U": {
        "description": (
            "Une chape d'articulation en U : embase rectangulaire de 90mm x 60mm x 15mm avec 4 trous "
            "de fixation Ø9mm (à 10mm des bords, entraxe 70x40mm). Deux bras verticaux s'élèvent de 70mm au-dessus de l'embase, "
            "séparés par un dégagement central de 36mm de large. Sommet des deux bras arrondi et alésage coaxial traversant Ø25mm "
            "au centre de l'arrondi. Gravure 'ILIASS EL AHMAR Futur Leader' sur la face avant."
        ),
        "code": (
            "import cadquery as cq\n\n"
            "# 1. Embase rectangulaire 90x60x15mm avec 4 trous Ø9mm (entraxe 70x40mm)\n"
            "base = (\n"
            "    cq.Workplane('XY')\n"
            "    .box(90, 60, 15)\n"
            "    .faces('>Z')\n"
            "    .workplane()\n"
            "    .pushPoints([(-35, -20), (35, -20), (-35, 20), (35, 20)])\n"
            "    .hole(9)\n"
            ")\n\n"
            "# 2. Bloc des deux bras verticaux s'élevant de 70mm au-dessus de l'embase\n"
            "arms = base.faces('>Z').workplane().box(90, 60, 70, centered=(True, True, False), combine=True)\n\n"
            "# 3. Dégagement central de 36mm de large traversant la profondeur (60mm)\n"
            "clevis = arms.faces('>Z').workplane().rect(36, 62).cutBlind(-70)\n\n"
            "# 4. Sommet des bras arrondi en plein demi-cercle (rayon 13.4mm)\n"
            "clevis = clevis.faces('>Z').edges('|Y').fillet(13.4)\n\n"
            "# 5. Alésage coaxial traversant Ø25mm au centre de l'arrondi\n"
            "clevis = clevis.faces('>X').workplane().center(0, 70 - 13.5).hole(25)\n\n"
            "# 6. Gravure texte personnalisée sur la face avant de l'embase\n"
            "result = clevis.faces('<Y').workplane().center(0, -35).text('ILIASS EL AHMAR Futur Leader', 4.0, -0.6)\n"
        ),
    },
    "Engrenage droit": {
        "description": (
            "Un engrenage droit standard à 20 dents: module 2 (diamètre primitif 40mm, "
            "diamètre extérieur 44mm), épaisseur 10mm avec alésage central de 10mm."
        ),
        "code": (
            "import cadquery as cq\n"
            "import math\n\n"
            "# Paramètres de l'engrenage droit\n"
            "num_teeth = 20\n"
            "module = 2.0\n"
            "pitch_diameter = num_teeth * module  # 40mm\n"
            "addendum = module\n"
            "dedendum = 1.25 * module\n"
            "outer_diameter = pitch_diameter + 2 * addendum  # 44mm\n"
            "root_diameter = pitch_diameter - 2 * dedendum   # 35mm\n"
            "thickness = 10.0\n"
            "bore_diameter = 10.0\n"
            "pitch_angle = 360.0 / num_teeth\n\n"
            "# Profil 2D polygonal pour toutes les dents\n"
            "def polar(deg, r):\n"
            "    rad = math.radians(deg)\n"
            "    return (r * math.cos(rad), r * math.sin(rad))\n\n"
            "pts = []\n"
            "for i in range(num_teeth):\n"
            "    a_center = i * pitch_angle\n"
            "    a_root1 = a_center - pitch_angle * 0.45\n"
            "    a_root2 = a_center + pitch_angle * 0.45\n"
            "    a_tip1 = a_center - pitch_angle * 0.2\n"
            "    a_tip2 = a_center + pitch_angle * 0.2\n"
            "    pts.append(polar(a_root1, root_diameter / 2.0))\n"
            "    pts.append(polar(a_tip1, outer_diameter / 2.0))\n"
            "    pts.append(polar(a_tip2, outer_diameter / 2.0))\n"
            "    pts.append(polar(a_root2, root_diameter / 2.0))\n\n"
            "gear_sketch = cq.Workplane('XY').polyline(pts).close()\n"
            "gear_solid = gear_sketch.extrude(thickness)\n"
            "result = gear_solid.faces('>Z').workplane().hole(bore_diameter)\n"
        ),
    },
}


def find_matching_preset(description: str):
    """Find a matching preset example by description or title, if any."""
    if not description:
        return None, None
    desc_clean = description.strip().lower()

    # Priority direct keywords for specialized mechanical parts
    if "chape" in desc_clean or "clevis" in desc_clean or ("bras" in desc_clean and "36mm" in desc_clean):
        return "Chape d'articulation en U", PRESET_EXAMPLES["Chape d'articulation en U"]["code"]
    if "engrenage" in desc_clean or "gear" in desc_clean or "pignon" in desc_clean or "dent" in desc_clean:
        return "Engrenage droit", PRESET_EXAMPLES["Engrenage droit"]["code"]

    # 1. Exact match with description or title
    for name, item in PRESET_EXAMPLES.items():
        if desc_clean == item["description"].strip().lower() or desc_clean == name.lower():
            return name, item["code"]
    # 2. Prefix match
    for name, item in PRESET_EXAMPLES.items():
        if desc_clean.startswith(name.lower()):
            return name, item["code"]
    # 3. Significant unique keywords (excluding common prepositions/articles)
    stopwords = {"de", "la", "le", "en", "un", "une", "des", "du", "et", "au", "aux", "pour", "avec", "par"}
    for name, item in PRESET_EXAMPLES.items():
        sig_words = [w for w in name.lower().split() if w not in stopwords and len(w) > 3]
        if any(w in desc_clean for w in sig_words):
            return name, item["code"]
    return None, None


def get_last_used_model() -> str:
    """Return the name of the model that successfully generated the last code."""
    return _LAST_USED_MODEL or "Inconnu"


def is_text_generation_model(name: str) -> bool:
    """Check if model name is suitable for text/code generation (not TTS, audio, embedding)."""
    name_lower = name.lower()
    return not any(pat in name_lower for pat in DISALLOWED_PATTERNS)


def get_available_models(api_key: str) -> list:
    """
    Query Gemini ListModels to find which text models support generateContent for this key.
    Excludes specialized models (TTS, image, embedding) that have limit: 0 on free tier.
    """
    if not api_key:
        return []

    for api_version in ("v1beta", "v1"):
        url = f"https://generativelanguage.googleapis.com/{api_version}/models?key={api_key}"
        try:
            req = urllib.request.Request(
                url,
                headers={"Content-Type": "application/json"},
                method="GET",
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                found = []
                for item in data.get("models", []):
                    methods = item.get("supportedGenerationMethods", [])
                    if "generateContent" in methods:
                        m_name = item.get("name", "")
                        if m_name.startswith("models/"):
                            m_name = m_name[len("models/"):]
                        if is_text_generation_model(m_name):
                            found.append(m_name)
                if found:
                    return found
        except Exception:
            continue
    return []


def sanitize_cadquery_code(code: str) -> str:
    """
    Sanitize generated CadQuery code to fix common LLM hallucinations before execution:
    - Replace .arc(p1, p2) with .threePointArc(p1, p2) (Workplane has no .arc method).
    - Fix .workplane(centerPoint=(x, y, z)) or centerPoint=(x, y) -> .workplane().center(x, y).
    - Fix .text() parameters: fontSize -> fontsize, depth=X -> distance=-X.
    - Fix .box(..., combine=True) when on a fresh cq.Workplane('XY') with no previous solid.
    - Auto-comment lines that are plain markdown headings, numbered steps ('1. Base plate'),
      or un-commented English text titles ('Base parameters') inside the code block.
    """
    if not code:
        return ""

    # 1. Hallucinated .arc( -> .threePointArc(
    code = re.sub(r"\.arc\(", ".threePointArc(", code)

    # 2. Hallucinated centerPoint in workplane(...)
    code = re.sub(
        r"\.workplane\(\s*centerPoint=\(([^),]+),\s*([^),]+)(?:,\s*[^)]+)?\)\s*\)",
        r".workplane().center(\1, \2)",
        code,
    )
    code = re.sub(
        r"\.workplane\(\s*centerPoint=\(([^)]+)\)\s*\)",
        r".workplane().center(\1)",
        code,
    )

    # 3. Parameter names for .text()
    code = re.sub(r"fontSize\s*=", "fontsize=", code)
    code = re.sub(r"depth\s*=\s*([0-9.]+)", r"distance=-\1", code)

    # 4. combine=True on fresh workplane
    code = re.sub(
        r"cq\.Workplane\(\s*['\"]([A-Z]+)['\"]\s*\)\.box\(([^)]+),\s*combine=True\)",
        r"cq.Workplane('\1').box(\2)",
        code,
    )

    # 5. Comment out stray un-commented English prose lines / headings
    prose_starters = (
        "step ", "step:", "note:", "explanation:", "description:",
        "let's ", "we ", "the ", "this ", "therefore", "furthermore",
        "width ", "height ", "depth ", "radius ", "diameter ",
        "left ", "right ", "top ", "bottom ", "front ", "back ",
        "add ", "cut ", "round ", "combine ", "intersect ", "remove ",
        "simpler ", "even simpler", "wait,", "often ", "shape:", "dimensions:"
    )

    lines = code.splitlines()
    fixed_lines = []
    for line in lines:
        s = line.strip()
        if not s or s.startswith("#"):
            fixed_lines.append(line)
            continue

        s_lower = s.lower()

        # If it starts with standard Python syntax keywords, keep it
        if s.startswith(("import ", "from ", "def ", "class ", "return ", "result =", "result=")):
            fixed_lines.append(line)
            continue

        # If it's a chained method call or continuation line, keep it
        if s.startswith((".", ")", "]", "}", "+", "-", "*", "/", "%", ",")):
            fixed_lines.append(line)
            continue

        # If it's a variable assignment like x = 10, keep it
        if re.match(r"^[a-zA-Z_][a-zA-Z0-9_]*\s*=[^=]", s):
            fixed_lines.append(line)
            continue

        # Numbered headings like '1. Base plate'
        if re.match(r"^\d+\.\s+[A-Za-z]", s):
            fixed_lines.append("# " + line)
            continue

        # Markdown bullet or header like '- Left arm' or '### Base'
        if s.startswith(("- ", "* ", "### ", "## ", "# ")):
            if not s.startswith("#"):
                fixed_lines.append("# " + line)
                continue

        # Prose sentence starters
        if any(s_lower.startswith(p) for p in prose_starters):
            if re.match(r"^[A-Z][a-z]+.*", s) and not any(op in s for op in ("=", "(", "cq.")):
                fixed_lines.append("# " + line)
                continue
            if s_lower.startswith(("let's ", "the ", "this ", "wait,", "even simpler", "simpler", "we ")):
                fixed_lines.append("# " + line)
                continue

        # Words without any Python operators (e.g. 'Base parameters', 'Arm parameters')
        if not any(c in s for c in "()[]={}:;,.+\"'") and len(s.split()) >= 2:
            fixed_lines.append("# " + line)
            continue

        fixed_lines.append(line)

    return "\n".join(fixed_lines)


def fix_code_indentation(code: str) -> str:
    """
    Ensure python code has valid top-level indentation.
    Handles:
    - Entire block indented by K spaces (textwrap.dedent).
    - Line 1 unindented while lines 2+ were block-indented (unexpected indent).
    - Mixed tabs/spaces.
    """
    if not code:
        return ""

    code = code.replace("\t", "    ")

    # 1. Standard dedent on full code
    candidate = textwrap.dedent(code).strip()
    try:
        ast.parse(candidate)
        return candidate
    except (IndentationError, SyntaxError):
        pass

    # 2. Case where line 1 has 0 indent but lines 2+ are block-indented
    lines = candidate.splitlines()
    if len(lines) > 1:
        rest_dedented = textwrap.dedent("\n".join(lines[1:]))
        attempt = lines[0].strip() + "\n" + rest_dedented
        try:
            ast.parse(attempt)
            return attempt
        except (IndentationError, SyntaxError):
            pass

    # 3. Line-by-line alignment: detect common indentation on subsequent lines
    if len(lines) > 1:
        indent_len = 0
        for l in lines[1:]:
            s = l.strip()
            if s and not s.startswith("#"):
                m = re.match(r"^(\s+)", l)
                if m:
                    indent_len = len(m.group(1))
                break
        if indent_len > 0:
            realigned = [lines[0].strip()]
            for l in lines[1:]:
                if len(l) >= indent_len and l[:indent_len].isspace():
                    realigned.append(l[indent_len:])
                else:
                    realigned.append(l.strip())
            attempt2 = "\n".join(realigned)
            try:
                ast.parse(attempt2)
                return attempt2
            except (IndentationError, SyntaxError):
                pass

    return candidate


def extract_code(raw_text: str) -> str:
    """Extract clean Python code from Gemini response, stripping markdown fences, commentary and fixing indentation."""
    if not raw_text:
        return ""

    # 1. Search for fenced python block
    m = re.search(r"```(?:python)?\s*\n([\s\S]*?)```", raw_text)
    if m:
        content = m.group(1)
    else:
        m2 = re.search(r"```([\s\S]*?)```", raw_text)
        if m2:
            content = m2.group(1)
        else:
            # Fallback: strip any ```
            content = re.sub(r"```(?:python)?", "", raw_text)
            content = content.replace("```", "")

    # 2. Filter out non-code commentary lines before code starts
    lines = content.splitlines()
    cleaned = []
    started = False
    for line in lines:
        stripped = line.strip()
        if not started:
            if stripped.startswith(("import ", "from ", "cq", "#")) or re.match(r"^[a-zA-Z_][a-zA-Z0-9_]*\s*=", stripped):
                started = True
                cleaned.append(line)
        else:
            cleaned.append(line)

    raw_code = "\n".join(cleaned) if cleaned else (content if ("cq." in content or "cadquery" in content or "result =" in content) else "")
    sanitized = sanitize_cadquery_code(raw_code)
    return fix_code_indentation(sanitized)


def description_to_cadquery_code(
    description: str,
    api_key: str,
    model_name: str = None,
) -> str:
    """
    Call the Gemini REST API to convert a text description into CadQuery code.
    Tries standard text models, discovers available models via ListModels (excluding TTS/audio),
    and falls back through compatible candidates if 404 or 429 (limit 0) occurs.
    """
    global _LAST_USED_MODEL

    # Build candidates list
    candidates = []
    if model_name and model_name.strip() and model_name.lower() != "auto":
        candidates.append(model_name.strip())

    # Dynamically discover text models supported by this user's API key
    discovered = get_available_models(api_key)

    # Prioritize preferred models if found or as defaults
    for pref in DEFAULT_PREFERRED_MODELS:
        if (not discovered or pref in discovered) and pref not in candidates:
            candidates.append(pref)

    # Add any other discovered text models
    for disc in discovered:
        if disc not in candidates:
            candidates.append(disc)

    if not candidates:
        candidates = list(DEFAULT_PREFERRED_MODELS)

    payload = {
        "system_instruction": {
            "parts": [{"text": SYSTEM_PROMPT}]
        },
        "contents": [
            {
                "role": "user",
                "parts": [
                    {
                        "text": (
                            "First, expand the user's request into a complete mechanical CAD specification "
                            "(filling in all missing dimensions in mm, sub-parts, functional constraints, "
                            "and assembly alignments), document that adapted spec as `# [SPEC]` comments at the top "
                            "of your script, and generate clean runnable CadQuery Python code.\n"
                            "Store the final manifold solid in a variable named `result`.\n\n"
                            f"User Request:\n{description}"
                        )
                    }
                ],
            }
        ],
        "generationConfig": {
            "temperature": 0.1,
            "maxOutputTokens": 16384,
        },
    }

    api_key = (api_key or "").strip()
    data = json.dumps(payload).encode("utf-8")
    errors_encountered = []

    for candidate in candidates:
        for api_version in ("v1beta", "v1"):
            url = (
                f"https://generativelanguage.googleapis.com/{api_version}/models/"
                f"{candidate}:generateContent?key={api_key}"
            )
            req = urllib.request.Request(
                url,
                data=data,
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                with urllib.request.urlopen(req, timeout=35) as resp:
                    result = json.loads(resp.read().decode("utf-8"))

                candidates_data = result.get("candidates", [])
                if not candidates_data:
                    errors_encountered.append(f"{candidate} ({api_version}): Aucun candidat dans la réponse")
                    continue

                content = candidates_data[0].get("content", {})
                parts = content.get("parts", [])
                if not parts:
                    errors_encountered.append(f"{candidate} ({api_version}): Aucun contenu dans la réponse")
                    continue

                # Filter out thought parts (used in Gemini 2.0 / 2.5 / 3 / 4 thinking models)
                answer_parts = [p.get("text", "") for p in parts if not p.get("thought", False) and "text" in p]
                if answer_parts:
                    raw_text = "\n".join(answer_parts)
                else:
                    raw_text = parts[-1].get("text", "")

                code = extract_code(raw_text)
                if not code or ("cq." not in code and "cadquery" not in code and "result" not in code):
                    errors_encountered.append(f"{candidate} ({api_version}): Réponse sans code CadQuery valide")
                    continue

                _LAST_USED_MODEL = f"{candidate} ({api_version})"
                return code

            except urllib.error.HTTPError as e:
                body = e.read().decode("utf-8", errors="replace")
                # 404: model not supported on this endpoint/version, try next
                if e.code == 404:
                    errors_encountered.append(f"{candidate} ({api_version}): 404 Not Found")
                    continue
                # 429: quota or free tier limit:0 for this model, try next candidate!
                if e.code == 429:
                    errors_encountered.append(f"{candidate} ({api_version}): 429 Quota/Tier restriction")
                    continue
                # 400: invalid key
                if e.code == 400 and ("API_KEY_INVALID" in body or "API key not valid" in body):
                    raise RuntimeError("Clé API Gemini invalide. Veuillez vérifier votre clé.") from e

                errors_encountered.append(f"{candidate} ({api_version}): HTTP {e.code}")
                continue

            except (socket.timeout, TimeoutError):
                errors_encountered.append(f"{candidate} ({api_version}): Délai dépassé (>35s)")
                continue

            except urllib.error.URLError as e:
                err_msg = str(getattr(e, "reason", e))
                errors_encountered.append(f"{candidate} ({api_version}): Erreur réseau ({err_msg})")
                continue

            except Exception as e:
                errors_encountered.append(f"{candidate} ({api_version}): Erreur ({e})")
                continue

    # If all candidates failed, check if 429 was the only reason
    quota_errors = [err for err in errors_encountered if "429" in err]
    if quota_errors and len(quota_errors) == len(errors_encountered):
        raise RuntimeError(
            "Quota API Gemini dépassé (HTTP 429) sur tous les modèles testés. "
            "Le palier gratuit limite le nombre de requêtes par minute/jour. "
            "Veuillez patienter quelques instants ou vérifier votre quota sur https://ai.dev/rate-limit"
        )

    avail_info = f"Modèles disponibles détectés : {', '.join(discovered[:6])}" if discovered else "Aucun modèle standard détecté."
    raise RuntimeError(
        f"Impossible d'appeler l'API Gemini avec les modèles testés.\n"
        f"Tentatives : {', '.join(errors_encountered[:4])}\n{avail_info}"
    )


def get_part_properties(result) -> dict:
    """
    Extract exact geometrical and physical properties from a CadQuery result.
    Computes bounding box, volume, area, center of mass, and estimated masses.
    """
    try:
        if isinstance(result, cq.Assembly):
            shape = result.toCompound()
        elif hasattr(result, "val"):
            shape = result.val()
        else:
            shape = result

        bb = shape.BoundingBox()
        volume_mm3 = float(shape.Volume())
        volume_cm3 = volume_mm3 / 1000.0
        area_mm2 = float(shape.Area())
        area_cm2 = area_mm2 / 100.0
        center = shape.Center().toTuple()

        # Densities in g/cm3
        mass_steel_g = volume_cm3 * 7.85
        mass_alu_g = volume_cm3 * 2.70
        mass_pla_g = volume_cm3 * 1.25
        mass_titanium_g = volume_cm3 * 4.51

        solids_count = len(shape.Solids()) if hasattr(shape, "Solids") else 0
        faces_count = len(shape.Faces()) if hasattr(shape, "Faces") else 0
        edges_count = len(shape.Edges()) if hasattr(shape, "Edges") else 0
        is_valid_solid = bool(solids_count >= 1 and shape.isValid()) if hasattr(shape, "isValid") else solids_count >= 1

        return {
            "bbox_x": round(bb.xlen, 2),
            "bbox_y": round(bb.ylen, 2),
            "bbox_z": round(bb.zlen, 2),
            "volume_mm3": round(volume_mm3, 1),
            "volume_cm3": round(volume_cm3, 2),
            "area_mm2": round(area_mm2, 1),
            "area_cm2": round(area_cm2, 2),
            "center": (round(center[0], 2), round(center[1], 2), round(center[2], 2)),
            "mass_steel_g": round(mass_steel_g, 1),
            "mass_alu_g": round(mass_alu_g, 1),
            "mass_pla_g": round(mass_pla_g, 1),
            "mass_titanium_g": round(mass_titanium_g, 1),
            "solids_count": solids_count,
            "faces_count": faces_count,
            "edges_count": edges_count,
            "is_valid_solid": is_valid_solid,
        }
    except Exception as exc:
        return {
            "bbox_x": 0.0,
            "bbox_y": 0.0,
            "bbox_z": 0.0,
            "volume_mm3": 0.0,
            "volume_cm3": 0.0,
            "area_mm2": 0.0,
            "area_cm2": 0.0,
            "center": (0.0, 0.0, 0.0),
            "mass_steel_g": 0.0,
            "mass_alu_g": 0.0,
            "mass_pla_g": 0.0,
            "mass_titanium_g": 0.0,
            "solids_count": 0,
            "faces_count": 0,
            "edges_count": 0,
            "is_valid_solid": False,
            "error": str(exc),
        }


def strip_failing_chamfer_fillet(code: str) -> str:
    """
    Remove risky or failing .chamfer() and .fillet() operations from CadQuery code.
    Fixes OpenCASCADE StdFail_NotDone / BRep_API: command not done on gears, sprockets, etc.
    """
    c = re.sub(
        r'^\s*(?:result\s*=\s*)?result\s*\.(?:edges\([^\)]*\)\s*\.\s*)?(?:chamfer|fillet)\([^\)]*\)\s*$',
        '',
        code,
        flags=re.MULTILINE,
    )
    c = re.sub(r'\.(?:edges\([^\)]*\)\s*\.\s*)?(?:chamfer|fillet)\([^\)]*\)', '', c)
    return c


def execute_cadquery_code(code: str):
    """
    Safely execute generated CadQuery code in an isolated namespace.
    Ensures syntax sanitization and indentation normalization before execution.
    Returns the `result` object.
    Raises RuntimeError on failure.
    """
    code = sanitize_cadquery_code(code)
    code = fix_code_indentation(code)
    namespace: dict = {"cq": cq, "math": __import__("math")}
    try:
        exec(code, namespace)  # noqa: S102
    except Exception as exc:
        raise RuntimeError(
            f"CadQuery code execution failed:\n{exc}\n\nGenerated Code:\n{code}"
        ) from exc

    if "result" not in namespace:
        raise RuntimeError(
            f"Generated code did not define a `result` variable.\n\nCode:\n{code}"
        )
    return namespace["result"]


def _prepare_clean_brep_shape(result):
    """
    Unify coplanar/cylindrical faces and collinear edges (`clean()`) and heal invalid topology
    so CATIA V5/V6 and SolidWorks FeatureWorks import a clean, editable MANIFOLD_SOLID_BREP.
    """
    target = result
    if hasattr(target, "clean"):
        try:
            target = target.clean()
        except Exception:
            pass

    if isinstance(target, cq.Assembly):
        shape = target.toCompound()
    elif hasattr(target, "val"):
        shape = target.val()
    else:
        shape = target

    try:
        if hasattr(shape, "isValid") and not shape.isValid():
            from OCP.ShapeFix import ShapeFix_Shape
            fixer = ShapeFix_Shape(shape.wrapped)
            fixer.Perform()
            shape = cq.Shape.cast(fixer.Shape())
    except Exception:
        pass
    return target, shape


def export_step(result, output_path: str) -> None:
    """
    Export a CadQuery result to a clean STEP AP214 file in millimeters (`AP214IS`, `MM`)
    with unified faces/edges so it is directly editable in CATIA & SolidWorks.
    """
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    if isinstance(result, cq.Assembly):
        result.save(output_path)
        return

    target, shape = _prepare_clean_brep_shape(result)
    try:
        from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
        from OCP.Interface import Interface_Static

        Interface_Static.SetCVal_s("write.step.schema", "AP214IS")
        Interface_Static.SetCVal_s("write.step.unit", "MM")
        writer = STEPControl_Writer()
        writer.Transfer(shape.wrapped, STEPControl_AsIs)
        status = writer.Write(output_path)
        if status == 1:
            return
    except Exception:
        pass
    cq.exporters.export(target, output_path)


def export_iges(result, output_path: str) -> None:
    """Export a CadQuery result to an IGES (.igs) B-Rep file for CATIA V5 / SolidWorks."""
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    _, shape = _prepare_clean_brep_shape(result)
    from OCP.IGESControl import IGESControl_Writer, IGESControl_Controller

    IGESControl_Controller.Init_s()
    writer = IGESControl_Writer("MM", 1)
    writer.AddShape(shape.wrapped)
    writer.ComputeModel()
    if not writer.Write(output_path):
        raise RuntimeError("Échec de l'export IGES (.igs).")


def export_dxf_section(result, output_path: str) -> bool:
    """
    Export a 2D mid-plane cross-section DXF (.dxf) importable as an editable Sketch
    in CATIA Sketcher or SolidWorks Sketch. Returns True on success.
    """
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    if isinstance(result, cq.Assembly) or not hasattr(result, "section"):
        return False
    try:
        _, shape = _prepare_clean_brep_shape(result)
        bb = shape.BoundingBox()
        z_mid = (bb.zmin + bb.zmax) / 2.0
        wp = cq.Workplane("XY", origin=(0, 0, z_mid)).add(shape)
        sec = wp.section(0.0)
        cq.exporters.export(sec, output_path, exportType="DXF")
        return os.path.exists(output_path)
    except Exception:
        return False


def generate_solidworks_macro(step_filename: str = "piece.step") -> str:
    """
    Generate a SolidWorks VBA macro (.bas) that imports the STEP AP214 solid
    and automatically runs FeatureWorks to build an editable SolidWorks Feature Tree.
    """
    return (
        "' SolidWorks Macro — Import STEP AP214 + Reconnaissance FeatureWorks\n"
        "' Dans SolidWorks : Outils > Macro > Nouvelle / Executer\n"
        "Option Explicit\n\n"
        "Dim swApp As Object\n"
        "Dim swModel As Object\n"
        "Dim swFeatureWorks As Object\n\n"
        "Sub main()\n"
        "    Set swApp = Application.SldWorks\n"
        "    Dim stepPath As String\n"
        f"    stepPath = Environ(\"USERPROFILE\") & \"\\Downloads\\{step_filename}\"\n"
        "    If Dir(stepPath) = \"\" Then\n"
        "        stepPath = InputBox(\"Chemin complet du fichier STEP :\", \"Import SolidWorks\", stepPath)\n"
        "    End If\n"
        "    If stepPath = \"\" Or Dir(stepPath) = \"\" Then Exit Sub\n\n"
        "    Dim errors As Long, warnings As Long\n"
        "    Dim importData As Object\n"
        "    Set importData = swApp.GetImportFileData(stepPath)\n"
        "    Set swModel = swApp.LoadFile4(stepPath, \"r\", importData, errors)\n"
        "    If swModel Is Nothing Then\n"
        "        MsgBox \"Impossible d'ouvrir le fichier STEP : \" & stepPath\n"
        "        Exit Sub\n"
        "    End If\n\n"
        "    ' Lancer FeatureWorks automatiquement pour convertir en fonctions SolidWorks editables\n"
        "    On Error Resume Next\n"
        "    Set swFeatureWorks = swApp.GetAddInObject(\"FeatureWorks.FeatureWorksApp\")\n"
        "    If Not swFeatureWorks Is Nothing Then\n"
        "        swFeatureWorks.RecognizeFeatures 0, 0, True\n"
        "    Else\n"
        "        MsgBox \"Piece STEP ouverte en Corps Solide editable. Activez le complement FeatureWorks pour convertir automatiquement l'arbre de creation.\"\n"
        "    End If\n"
        "End Sub\n"
    )


def generate_catia_macro(step_filename: str = "piece.step") -> str:
    """
    Generate a CATIA V5 VBScript macro (.catvbs) that opens the STEP AP214 file
    as an editable CATPart (PartBody) and activates the Part Design workbench.
    """
    return (
        "' CATIA V5 Macro (.catvbs) — Ouverture STEP en CATPart editable (Part Design)\n"
        "' Dans CATIA V5 : Outils > Macro > Macros... > Executer\n\n"
        "Language=\"VBSCRIPT\"\n\n"
        "Sub CATMain()\n"
        "    Dim fso, stepPath\n"
        "    Set fso = CreateObject(\"Scripting.FileSystemObject\")\n"
        f"    stepPath = CreateObject(\"WScript.Shell\").ExpandEnvironmentStrings(\"%USERPROFILE%\") & \"\\Downloads\\{step_filename}\"\n"
        "    If Not fso.FileExists(stepPath) Then\n"
        "        stepPath = InputBox(\"Chemin complet du fichier STEP :\", \"Import CATIA V5\", stepPath)\n"
        "    End If\n"
        "    If stepPath = \"\" Or Not fso.FileExists(stepPath) Then Exit Sub\n\n"
        "    Dim doc\n"
        "    Set doc = CATIA.Documents.Open(stepPath)\n"
        "    CATIA.StartWorkbench \"PrtCfg\"\n"
        "    MsgBox \"Piece ouverte dans CATIA Part Design. Vous pouvez ajouter des Esquisses, Extrusions, Poches, Conges et Chanfreins directement sur le PartBody !\", 64, \"3D CAD Studio\"\n"
        "End Sub\n"
    )


def export_stl(result, output_path: str) -> None:
    """Export a CadQuery result to an STL file (used for 3D preview)."""
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    if isinstance(result, cq.Assembly):
        cq.exporters.export(result.toCompound(), output_path)
    else:
        cq.exporters.export(result, output_path)


def generate_part_from_code(code: str, step_output_path: str, stl_output_path: str) -> tuple:
    """
    Directly execute CadQuery code, export STEP AP214, IGES, DXF section, and STL files,
    and compute geometric & B-Rep validity properties.
    """
    code_lines = len([l for l in (code or "").splitlines() if l.strip()])
    set_pipeline_status(
        4,
        "Compilation B-Rep OpenCASCADE",
        "Validation topologique, unification des faces et export STEP AP214 / STL…",
        code_lines=code_lines,
    )
    try:
        result = execute_cadquery_code(code)
        working_code = code
    except Exception as exc:
        err_str = str(exc).lower()
        if ("brep_api: command not done" in err_str or "stdfail_notdone" in err_str) and (
            "chamfer" in code or "fillet" in code
        ):
            working_code = strip_failing_chamfer_fillet(code)
            result = execute_cadquery_code(working_code)
        else:
            set_pipeline_status(4, "Erreur de compilation B-Rep", str(exc), status="error", error=str(exc))
            raise

    export_step(result, step_output_path)
    export_stl(result, stl_output_path)
    out_dir = os.path.dirname(os.path.abspath(step_output_path))
    try:
        export_iges(result, os.path.join(out_dir, "piece.igs"))
    except Exception:
        pass
    export_dxf_section(result, os.path.join(out_dir, "piece.dxf"))
    props = get_part_properties(result)
    final_lines = len([l for l in (working_code or "").splitlines() if l.strip()])
    set_pipeline_status(
        5,
        "Pièce 3D prête",
        f"{props.get('bbox_x', 0)}×{props.get('bbox_y', 0)}×{props.get('bbox_z', 0)} mm · "
        f"{props.get('faces_count', 0)} faces · {props.get('volume_cm3', 0)} cm³",
        status="done",
        code_lines=final_lines,
        model=_LAST_USED_MODEL or "",
    )
    return working_code, step_output_path, props


def repair_cadquery_code(
    original_code: str,
    error_message: str,
    description: str,
    api_key: str,
    model_name: str = None,
) -> str:
    """
    Ask Gemini to fix failing CadQuery code using the exact execution error traceback
    and CadQuery-specific domain diagnostic hints.
    """
    diagnostic_hints = []
    err_lower = error_message.lower()

    if "has no attribute 'arc'" in err_lower or ("attributeerror" in err_lower and "arc" in err_lower):
        diagnostic_hints.append(
            "• CRITICAL: CadQuery Workplane has NO .arc() method! "
            "To round top edges or ends, use 3D fillets: .edges('>Z and |Y').fillet(radius) or .edges('|Y').fillet(radius), "
            "or .threePointArc(p1, p2), or combine with cylinders."
        )
    if "centerpoint" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: .workplane() takes NO centerPoint argument. "
            "To shift the origin, call .center(x, y) after .workplane()."
        )
    if "fontsize" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: In .text(), the parameter is 'fontsize' (all lowercase), NOT 'fontSize'."
        )
    if "depth" in err_lower and "unexpected keyword" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: In .text(), the parameter is 'distance' (negative for engraving cut depth, e.g. distance=-0.6), NOT 'depth'."
        )
    if "unexpected indent" in err_lower or "indentationerror" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: All top-level code (imports, variable assignments, result =) MUST have ZERO indentation (column 0)."
        )
    if "combine=true" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: .box() on a new Workplane cannot use combine=True because there is no prior solid to combine with."
        )
    if "brep_api: command not done" in err_lower or "stdfail_notdone" in err_lower:
        diagnostic_hints.append(
            "• CRITICAL: 'BRep_API: command not done' is caused by .chamfer() or .fillet() on complex or intersecting edges "
            "(such as .edges('|Z') on gears, teeth, sprockets, splines, or multi-vertex polygons). "
            "REMOVE all .chamfer() and .fillet() calls from the code to let the core solid geometry compile cleanly."
        )

    hints_str = "\n".join(diagnostic_hints)
    if hints_str:
        hints_section = f"\nCADQUERY REPAIR GUIDELINES:\n{hints_str}\n"
    else:
        hints_section = ""

    repair_prompt = (
        f"The following CadQuery code was generated for the part description: '{description}'\n"
        f"However, executing it caused this error:\n"
        f"--- ERROR ---\n{error_message}\n\n"
        f"{hints_section}\n"
        f"--- FAILED CODE ---\n{original_code}\n\n"
        "Please fix the CadQuery code so it executes cleanly and produces the exact requested mechanical part.\n"
        "STRICT RULES:\n"
        "1. Output a single ```python ... ``` block with ONLY clean, runnable Python code.\n"
        "2. Store the final geometry in variable `result`.\n"
        "3. Output ONE single coherent script without scratch attempts."
    )
    return description_to_cadquery_code(repair_prompt, api_key, model_name=model_name)


def generate_part(
    description: str,
    api_key: str,
    step_output_path: str,
    stl_output_path: str,
    model_name: str = None,
    force_demo: bool = False,
) -> tuple:
    """
    Full pipeline: description -> Gemini AI -> CadQuery code -> STEP + STL files + properties.
    Falls back to pre-compiled models if force_demo=True or if api_key is missing/placeholder.
    Includes automatic AI self-repair if initial execution produces an error.
    Returns (cadquery_code, step_path, properties_dict).
    """
    global _LAST_USED_MODEL

    # Check for demo mode / preset match
    is_placeholder_key = not api_key or "your_" in api_key.lower() or api_key.strip() == ""
    preset_name, preset_code = find_matching_preset(description)
    set_pipeline_status(
        1,
        "Préparation du prompt CAO",
        "Analyse de la description et chargement des règles CadQuery…",
        status="running",
        prompt_preview=(description or "").strip(),
        code_lines=0,
        model=model_name or "Auto",
    )

    if force_demo or (is_placeholder_key and preset_code):
        if not preset_code:
            preset_name = "Plaque percée"
            preset_code = PRESET_EXAMPLES[preset_name]["code"]
        _LAST_USED_MODEL = f"Mode Démo ({preset_name})"
        set_pipeline_status(3, "Modèle démo sélectionné", f"Chargement du script '{preset_name}'…", model=_LAST_USED_MODEL)
        return generate_part_from_code(preset_code, step_output_path, stl_output_path)

    if is_placeholder_key:
        err = (
            "Aucune clé API Gemini valide n'est configurée dans .env ou dans les Options API. "
            "Utilisez le Web Harness (sans clé API) ou le Mode Démo."
        )
        set_pipeline_status(1, "Clé API manquante", err, status="error", error=err)
        raise RuntimeError(err)

    set_pipeline_status(
        2,
        "Appel au moteur IA Gemini",
        f"Envoi du prompt à {model_name or 'Auto'}…",
        model=model_name or "Auto",
    )
    code = description_to_cadquery_code(description, api_key, model_name=model_name)
    set_pipeline_status(
        3,
        "Code CadQuery généré",
        f"Script Python reçu ({len(code.splitlines())} lignes) — vérification…",
        code_lines=len(code.splitlines()),
        model=_LAST_USED_MODEL or (model_name or "Auto"),
    )
    try:
        return generate_part_from_code(code, step_output_path, stl_output_path)
    except Exception as exc:
        # Attempt AI self-repair
        try:
            repaired_code = repair_cadquery_code(
                original_code=code,
                error_message=str(exc),
                description=description,
                api_key=api_key,
                model_name=model_name,
            )
            res = generate_part_from_code(repaired_code, step_output_path, stl_output_path)
            _LAST_USED_MODEL = f"{_LAST_USED_MODEL} (auto-corrigé)"
            return res
        except Exception as repair_exc:
            raise RuntimeError(
                f"Erreur d'exécution CadQuery : {exc}\n\n"
                f"(Tentative d'auto-correction IA échouée : {repair_exc})"
            ) from exc


# ─── Web Harness (ChatGPT / Gemini Web / Claude) ─────────────────────────────
HARNESS_PROVIDERS = {
    "chatgpt": {
        "name": "ChatGPT",
        "url": "https://chatgpt.com/",
        "supports_query": True,
    },
    "gemini": {
        "name": "Google Gemini Web",
        "url": "https://gemini.google.com/app",
        "supports_query": False,
    },
    "claude": {
        "name": "Claude",
        "url": "https://claude.ai/new",
        "supports_query": True,
    },
}


def build_harness_prompt(description: str) -> str:
    """
    Build a complete, self-contained CadQuery Python coding prompt for external AI web chats
    (ChatGPT, Gemini Web, Claude) framed strictly as a text-only Python code request
    so web chats never trigger image/file-generation tools.
    """
    desc = (description or "").strip() or "Une plaque rectangulaire 100x60x15mm avec 4 trous de 8mm aux coins."
    return (
        "CODING TASK — TEXT-ONLY PYTHON SCRIPT (NO IMAGES, NO FILES, NO TOOLS):\n"
        "Please write ONLY Python source code in your text reply using the `cadquery` library. "
        "Do NOT attempt to create or export any image, 3D file, or downloadable attachment — "
        "I only need the Python script text inside a ```python ... ``` block.\n\n"
        f"{SYSTEM_PROMPT}\n\n"
        "TASK:\n"
        "1. If the user's request is brief or high-level (e.g. 'prototype de fusée', 'drone', 'engrenage'), "
        "first deduce a complete adapted CAD specification (dimensions in mm, sub-parts, mechanical constraints, "
        "functional details) and write it as `# [SPEC]` comments at the top of your Python script.\n"
        "2. Write ONE complete, runnable `cadquery` Python script inside ```python ... ``` (no file export calls).\n"
        "3. Store the final solid in a variable named `result`.\n\n"
        f"Part to model in Python (`cadquery`) — User Request:\n{desc}\n\n"
        "Remember: reply ONLY with the ```python ... ``` text code block."
    )


def import_harness_response(
    raw_response: str,
    step_output_path: str,
    stl_output_path: str,
) -> tuple:
    """
    Extract, sanitize, and compile CadQuery Python code pasted from an external AI web chat.
    Returns (code, step_output_path, properties_dict).
    """
    global _LAST_USED_MODEL
    text = (raw_response or "").strip()
    if not text:
        raise ValueError("La réponse collée est vide. Collez le code Python ou la réponse complète de l'IA.")

    code = extract_code(text)
    if not code:
        code = text

    _LAST_USED_MODEL = "Web Harness (ChatGPT / Gemini / Claude)"
    return generate_part_from_code(code, step_output_path, stl_output_path)


def run_autonomous_web_harness(
    description: str,
    provider: str,
    step_output_path: str,
    stl_output_path: str,
    model: str = None,
    timeout_sec: int = 120,
) -> tuple:
    """
    Autonomous Web Harness pipeline:
    1. Build the CadQuery prompt from `description`.
    2. Run `web_harness.py` in a clean Python subprocess (avoids Windows uvicorn/asyncio loop conflicts)
       to submit the prompt to ChatGPT / Gemini Web / Claude and wait for the code response.
    3. Extract, sanitize, compile, and export STEP/STL + metrology.
    Returns (code, step_output_path, properties_dict).
    """
    global _LAST_USED_MODEL
    import subprocess
    import sys

    prompt_text = build_harness_prompt(description)
    set_pipeline_status(
        1,
        "Prompt Web Harness préparé",
        f"Instructions CAO + description prêtes pour {provider} ({model or 'auto'}).",
        status="running",
        prompt_preview=prompt_text,
        code_lines=0,
        model=f"{provider} ({model or 'auto'})",
    )
    harness_script = os.path.join(os.path.dirname(os.path.abspath(__file__)), "web_harness.py")
    payload = json.dumps(
        {
            "provider": provider,
            "prompt_text": prompt_text,
            "model": model,
            "timeout_sec": timeout_sec,
            "login_wait_sec": 90,
            "status_file": PIPELINE_STATUS_FILE,
        },
        ensure_ascii=False,
    )

    try:
        proc = subprocess.run(
            [sys.executable, harness_script],
            input=payload,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout_sec + 110,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Le Web Harness autonome a dépassé le délai maximum ({timeout_sec}s).") from exc

    stdout_lines = [ln.strip() for ln in (proc.stdout or "").splitlines() if ln.strip()]
    res_data = None
    for ln in reversed(stdout_lines):
        if ln.startswith("{") and ln.endswith("}"):
            try:
                res_data = json.loads(ln)
                break
            except Exception:
                continue

    if not res_data or not res_data.get("success"):
        err_msg = (res_data or {}).get("error") or (proc.stderr or "").strip() or f"Code retour {proc.returncode}"
        set_pipeline_status(2, "Échec Web Harness", err_msg, status="error", error=err_msg)
        raise RuntimeError(err_msg)

    raw_response = res_data.get("raw_text", "")
    provider_name = res_data.get("provider_name", provider)
    code = extract_code(raw_response) or raw_response.strip()
    _LAST_USED_MODEL = f"Web Harness Auto ({provider_name})"
    return generate_part_from_code(code, step_output_path, stl_output_path)


# ─── CATIA / SolidWorks-style Parametric Part Modifications ──────────────────
_VALID_FACES = {">Z", "<Z", ">X", "<X", ">Y", "<Y"}
_VALID_EDGE_SELECTORS = {"all", "nearest", ">Z", "<Z", "|Z", ">X", "<X", ">Y", "<Y"}


def _safe_float(val, default: float, min_val: float = None) -> float:
    try:
        num = float(val)
    except (TypeError, ValueError):
        num = default
    if min_val is not None and num < min_val:
        raise ValueError(f"La valeur doit être >= {min_val} (reçu : {num}).")
    return num


def _safe_int(val, default: int, min_val: int = 1, max_val: int = 64) -> int:
    try:
        num = int(val)
    except (TypeError, ValueError):
        num = default
    if num < min_val or num > max_val:
        raise ValueError(f"La valeur entière doit être entre {min_val} et {max_val} (reçu : {num}).")
    return num


def _parse_pick_point(params: dict):
    """Extract optional 3D pick point (px, py, pz) if `use_point` is active or `point` is passed."""
    pt = params.get("point")
    if isinstance(pt, (list, tuple)) and len(pt) == 3:
        return (round(float(pt[0]), 3), round(float(pt[1]), 3), round(float(pt[2]), 3))
    if params.get("use_point"):
        return (
            round(_safe_float(params.get("pick_x", 0.0), 0.0), 3),
            round(_safe_float(params.get("pick_y", 0.0), 0.0), 3),
            round(_safe_float(params.get("pick_z", 0.0), 0.0), 3),
        )
    return None


def _build_workplane_prefix(params: dict) -> tuple:
    """
    Build the CadQuery workplane preamble and location label for face-based features.
    Supports both 3D clicked point targeting (`NearestToPointSelector` + `toLocalCoords`)
    and traditional face + (x, y) offset targeting.
    """
    pt = _parse_pick_point(params)
    face = params.get("face", ">Z")
    if pt is not None or face == "nearest":
        if pt is None:
            pt = (0.0, 0.0, 0.0)
        px, py, pz = pt
        setup = (
            f"_wp = result.faces(cq.NearestToPointSelector(({px}, {py}, {pz}))).workplane()\n"
            f"_loc = _wp.plane.toLocalCoords(cq.Vector({px}, {py}, {pz}))\n"
            f"_wp = _wp.center(_loc.x, _loc.y)\n"
        )
        loc_desc = f"au point 3D ({px}, {py}, {pz})"
        return setup, "_wp", loc_desc

    if face not in _VALID_FACES:
        face = ">Z"
    cx = _safe_float(params.get("x", 0.0), 0.0)
    cy = _safe_float(params.get("y", 0.0), 0.0)
    setup = ""
    expr = f"result.faces('{face}').workplane().center({cx}, {cy})"
    loc_desc = f"sur '{face}' en ({cx}, {cy})"
    return setup, expr, loc_desc


def apply_cad_modification(code: str, operation: str, params: dict) -> str:
    """
    Append a CATIA / SolidWorks-style parametric feature operation to existing CadQuery code.
    Supports 3D pick-point targeting and operations:
    fillet, chamfer, shell, hole, cbore, csk, pad, pocket, slot, text,
    circular_pattern, linear_pattern, mirror, section_cut, scale.
    """
    base = (code or "").strip()
    if not base:
        raise ValueError("Aucun code CadQuery actif à modifier.")

    op = (operation or "").strip().lower()
    p = params or {}
    pt = _parse_pick_point(p)

    if op == "fillet":
        radius = _safe_float(p.get("radius", 1.5), 1.5, 0.05)
        edges = p.get("edges", ">Z")
        if edges == "nearest" or (pt is not None and edges == "nearest"):
            px, py, pz = pt or (0.0, 0.0, 0.0)
            snippet = (
                f"\n# [CAO] Congé (Fillet) R={radius}mm sur arête proche de ({px}, {py}, {pz})\n"
                f"result = result.edges(cq.NearestToPointSelector(({px}, {py}, {pz}))).fillet({radius})\n"
            )
        else:
            if edges not in _VALID_EDGE_SELECTORS:
                edges = ">Z"
            sel = ".edges()" if edges == "all" else f".edges('{edges}')"
            snippet = f"\n# [CAO] Congé (Fillet) R={radius}mm sur arêtes ({edges})\nresult = result{sel}.fillet({radius})\n"

    elif op == "chamfer":
        dist = _safe_float(p.get("distance", 1.0), 1.0, 0.05)
        edges = p.get("edges", ">Z")
        if edges == "nearest" or (pt is not None and edges == "nearest"):
            px, py, pz = pt or (0.0, 0.0, 0.0)
            snippet = (
                f"\n# [CAO] Chanfrein (Chamfer) {dist}mm sur arête proche de ({px}, {py}, {pz})\n"
                f"result = result.edges(cq.NearestToPointSelector(({px}, {py}, {pz}))).chamfer({dist})\n"
            )
        else:
            if edges not in _VALID_EDGE_SELECTORS:
                edges = ">Z"
            sel = ".edges()" if edges == "all" else f".edges('{edges}')"
            snippet = f"\n# [CAO] Chanfrein (Chamfer) {dist}mm sur arêtes ({edges})\nresult = result{sel}.chamfer({dist})\n"

    elif op == "shell":
        thickness = _safe_float(p.get("thickness", 2.0), 2.0, 0.1)
        face = p.get("face", ">Z")
        if face == "none":
            snippet = f"\n# [CAO] Coque (Shell) fermée épaisseur {thickness}mm\nresult = result.shell(-{thickness})\n"
        elif face == "nearest" or (pt is not None and face == "nearest"):
            px, py, pz = pt or (0.0, 0.0, 0.0)
            snippet = (
                f"\n# [CAO] Coque (Shell) face proche de ({px}, {py}, {pz}) épaisseur {thickness}mm\n"
                f"result = result.faces(cq.NearestToPointSelector(({px}, {py}, {pz}))).shell(-{thickness})\n"
            )
        else:
            if face not in _VALID_FACES:
                face = ">Z"
            snippet = f"\n# [CAO] Coque (Shell) face '{face}' épaisseur {thickness}mm\nresult = result.faces('{face}').shell(-{thickness})\n"

    elif op == "hole":
        diameter = _safe_float(p.get("diameter", 8.0), 8.0, 0.2)
        depth = _safe_float(p.get("depth", 0.0), 0.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        if depth > 0:
            snippet = (
                f"\n# [CAO] Perçage borgne Ø{diameter}mm prof. {depth}mm {loc_desc}\n"
                f"{setup}result = {wp_expr}.hole({diameter}, {depth})\n"
            )
        else:
            snippet = (
                f"\n# [CAO] Perçage traversant Ø{diameter}mm {loc_desc}\n"
                f"{setup}result = {wp_expr}.hole({diameter})\n"
            )

    elif op == "cbore":
        diameter = _safe_float(p.get("diameter", 6.0), 6.0, 0.2)
        cbore_dia = _safe_float(p.get("cbore_diameter", 12.0), 12.0, diameter + 0.2)
        cbore_depth = _safe_float(p.get("cbore_depth", 4.0), 4.0, 0.1)
        depth = _safe_float(p.get("depth", 0.0), 0.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        depth_arg = f", depth={depth}" if depth > 0 else ""
        snippet = (
            f"\n# [CAO] Lamage (Counterbore) Ø{diameter}/Ø{cbore_dia}mm prof. {cbore_depth}mm {loc_desc}\n"
            f"{setup}result = {wp_expr}.cboreHole({diameter}, {cbore_dia}, {cbore_depth}{depth_arg})\n"
        )

    elif op == "csk":
        diameter = _safe_float(p.get("diameter", 6.0), 6.0, 0.2)
        csk_dia = _safe_float(p.get("csk_diameter", 12.0), 12.0, diameter + 0.2)
        csk_angle = _safe_float(p.get("csk_angle", 90.0), 90.0, 10.0)
        depth = _safe_float(p.get("depth", 0.0), 0.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        depth_arg = f", depth={depth}" if depth > 0 else ""
        snippet = (
            f"\n# [CAO] Fraisage (Countersink) Ø{diameter}/Ø{csk_dia}mm {csk_angle}° {loc_desc}\n"
            f"{setup}result = {wp_expr}.cskHole({diameter}, {csk_dia}, {csk_angle}{depth_arg})\n"
        )

    elif op == "pad":
        shape = p.get("shape", "circle")
        height = _safe_float(p.get("height", 10.0), 10.0, 0.1)
        w = _safe_float(p.get("width", 20.0), 20.0, 0.2)
        l = _safe_float(p.get("length", 20.0), 20.0, 0.2)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        sketch = f".rect({w}, {l})" if shape == "rect" else f".circle({w / 2.0})"
        snippet = (
            f"\n# [CAO] Bossage / Extrusion ({shape}) H={height}mm {loc_desc}\n"
            f"{setup}result = {wp_expr}{sketch}.extrude({height})\n"
        )

    elif op == "pocket":
        shape = p.get("shape", "rect")
        depth = _safe_float(p.get("depth", 5.0), 5.0, 0.0)
        w = _safe_float(p.get("width", 20.0), 20.0, 0.2)
        l = _safe_float(p.get("length", 20.0), 20.0, 0.2)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        sketch = f".rect({w}, {l})" if shape == "rect" else f".circle({w / 2.0})"
        cut_op = f".cutBlind(-{depth})" if depth > 0 else ".cutThruAll()"
        snippet = (
            f"\n# [CAO] Poche / Enlèvement ({shape}) {loc_desc}\n"
            f"{setup}result = {wp_expr}{sketch}{cut_op}\n"
        )

    elif op == "slot":
        length = _safe_float(p.get("length", 30.0), 30.0, 1.0)
        width = _safe_float(p.get("width", 8.0), 8.0, 0.5)
        angle = _safe_float(p.get("angle", 0.0), 0.0)
        depth = _safe_float(p.get("depth", 5.0), 5.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        cut_op = f".cutBlind(-{depth})" if depth > 0 else ".cutThruAll()"
        snippet = (
            f"\n# [CAO] Rainure oblongue {length}x{width}mm ({angle}°) {loc_desc}\n"
            f"{setup}result = {wp_expr}.slot2D({length}, {width}, {angle}){cut_op}\n"
        )

    elif op == "text":
        txt = str(p.get("text", "CAD")).strip() or "CAD"
        fontsize = _safe_float(p.get("fontsize", 6.0), 6.0, 1.0)
        depth = _safe_float(p.get("depth", -0.8), -0.8)
        if abs(depth) < 0.05:
            depth = -0.8
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        mode_lbl = "Gravure" if depth < 0 else "Relief"
        snippet = (
            f"\n# [CAO] {mode_lbl} texte {txt!r} {loc_desc}\n"
            f"{setup}result = {wp_expr}.text({txt!r}, fontsize={fontsize}, distance={depth})\n"
        )

    elif op == "circular_pattern":
        count = _safe_int(p.get("count", 6), 6, 2, 48)
        bolt_radius = _safe_float(p.get("bolt_radius", 20.0), 20.0, 1.0)
        diameter = _safe_float(p.get("diameter", 5.0), 5.0, 0.2)
        depth = _safe_float(p.get("depth", 0.0), 0.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        hole_call = f".hole({diameter}, {depth})" if depth > 0 else f".hole({diameter})"
        snippet = (
            f"\n# [CAO] Répétition circulaire {count}×Ø{diameter}mm R={bolt_radius}mm {loc_desc}\n"
            f"{setup}result = {wp_expr}.polarArray({bolt_radius}, 0, 360, {count}){hole_call}\n"
        )

    elif op == "linear_pattern":
        count_x = _safe_int(p.get("count_x", 3), 3, 1, 24)
        count_y = _safe_int(p.get("count_y", 2), 2, 1, 24)
        spacing_x = _safe_float(p.get("spacing_x", 15.0), 15.0, 0.5)
        spacing_y = _safe_float(p.get("spacing_y", 15.0), 15.0, 0.5)
        diameter = _safe_float(p.get("diameter", 5.0), 5.0, 0.2)
        depth = _safe_float(p.get("depth", 0.0), 0.0, 0.0)
        setup, wp_expr, loc_desc = _build_workplane_prefix(p)
        hole_call = f".hole({diameter}, {depth})" if depth > 0 else f".hole({diameter})"
        snippet = (
            f"\n# [CAO] Répétition linéaire {count_x}×{count_y} (Ø{diameter}mm) {loc_desc}\n"
            f"{setup}result = {wp_expr}.rarray({spacing_x}, {spacing_y}, {count_x}, {count_y}){hole_call}\n"
        )

    elif op == "mirror":
        plane = str(p.get("plane", "YZ")).upper()
        if plane not in {"XY", "XZ", "YZ"}:
            plane = "YZ"
        union_flag = bool(p.get("union", True))
        snippet = (
            f"\n# [CAO] Symétrie Miroir plan {plane} (union={union_flag})\n"
            f"result = result.mirror(mirrorPlane='{plane}', union={union_flag})\n"
        )

    elif op == "section_cut":
        axis = str(p.get("axis", "Y")).upper()
        if axis not in {"X", "Y", "Z"}:
            axis = "Y"
        offset = _safe_float(p.get("offset", 0.0), 0.0)
        keep = str(p.get("keep", "negative")).lower()
        sign = 1.0 if keep == "negative" else -1.0
        box_size = 5000.0
        cx = offset + sign * (box_size / 2.0) if axis == "X" else 0.0
        cy = offset + sign * (box_size / 2.0) if axis == "Y" else 0.0
        cz = offset + sign * (box_size / 2.0) if axis == "Z" else 0.0
        snippet = (
            f"\n# [CAO] Coupe / Tranche selon {axis}={offset}mm\n"
            f"_cutter = cq.Workplane('XY').box({box_size}, {box_size}, {box_size}).translate(({cx}, {cy}, {cz}))\n"
            f"result = result.cut(_cutter)\n"
        )

    elif op == "scale":
        factor = _safe_float(p.get("factor", 1.2), 1.2, 0.05)
        snippet = (
            f"\n# [CAO] Mise à l'échelle uniforme x{factor}\n"
            f"result = cq.Workplane('XY').add(result.val().scale({factor}))\n"
        )

    else:
        raise ValueError(f"Opération CAO inconnue : {operation}")

    return base + "\n" + snippet.lstrip("\n")


def apply_catia_sketch(code: str, sketch: dict) -> str:
    """
    Build a CATIA-style constrained 2D sketch on a reference plane (XY, YZ, XZ/ZX, or clicked face)
    with optional plane offset, dimensional/geometric constraints, and extrude/cut (Pad / Pocket / New).
    """
    s = sketch or {}
    mode = str(s.get("mode", "pad")).lower()  # 'new' | 'pad' | 'pocket'
    if mode not in {"new", "pad", "pocket"}:
        mode = "pad"

    base = (code or "").strip()
    if mode != "new" and not base:
        raise ValueError("Aucun solide de base actif pour Extrusion/Poche (utilisez 'Nouvelle pièce').")

    plane = str(s.get("plane", "XY")).upper()
    if plane == "ZX":
        plane = "XZ"
    if plane not in {"XY", "YZ", "XZ", "FACE"}:
        plane = "XY"

    offset = _safe_float(s.get("offset", 0.0), 0.0)
    shape = str(s.get("shape", "rect")).lower()  # 'rect' | 'circle' | 'slot' | 'polygon'
    depth = _safe_float(s.get("depth", 15.0), 15.0, 0.2)
    direction = str(s.get("direction", "positive")).lower()  # 'positive' | 'negative' | 'symmetric'
    angle = _safe_float(s.get("angle", 0.0), 0.0)

    constraints = s.get("constraints") or {}
    u = _safe_float(s.get("u", 0.0), 0.0)
    v = _safe_float(s.get("v", 0.0), 0.0)
    if constraints.get("concentric_origin"):
        u, v = 0.0, 0.0
    else:
        if constraints.get("lock_u0"):
            u = 0.0
        if constraints.get("lock_v0"):
            v = 0.0

    # Support plane setup
    pt = s.get("point")
    if plane == "FACE" and isinstance(pt, (list, tuple)) and len(pt) == 3:
        px, py, pz = round(float(pt[0]), 3), round(float(pt[1]), 3), round(float(pt[2]), 3)
        plane_setup = (
            f"_sk_base = result.faces(cq.NearestToPointSelector(({px}, {py}, {pz}))).workplane(offset={offset})\n"
            f"_sk_wp = cq.Workplane(_sk_base.plane)\n"
        )
        plane_label = f"Face({px}, {py}, {pz}) + {offset}mm"
    else:
        if plane == "FACE":
            plane = "XY"
        origin_map = {
            "XY": f"(0, 0, {offset})",
            "YZ": f"({offset}, 0, 0)",
            "XZ": f"(0, {offset}, 0)",
        }
        plane_setup = f"_sk_wp = cq.Workplane('{plane}', origin={origin_map[plane]})\n"
        plane_label = f"Plan {plane}" + (f" (décalage {offset}mm)" if offset != 0 else "")

    # Sketch profile construction
    rot_clause = f".transformed(rotate=(0, 0, {angle}))" if abs(angle) > 1e-4 else ""
    if shape == "circle":
        diameter = _safe_float(s.get("diameter", 30.0), 30.0, 0.4)
        profile_code = f"_sk_wp.center({u}, {v}).circle({diameter / 2.0})"
        shape_desc = f"Cercle Ø{diameter}mm"
    elif shape == "slot":
        w = _safe_float(s.get("width", 40.0), 40.0, 0.5)
        h = _safe_float(s.get("height", 12.0), 12.0, 0.5)
        profile_code = f"_sk_wp.center({u}, {v}).slot2D({w}, {h}, {angle})"
        shape_desc = f"Rainure {w}×{h}mm"
    elif shape == "polygon":
        raw_pts = s.get("points") or []
        if len(raw_pts) < 3:
            raise ValueError("Un contour fermé nécessite au moins 3 points dans l'esquisse.")
        pts = [(round(float(p[0]), 3), round(float(p[1]), 3)) for p in raw_pts]
        profile_code = f"_sk_wp.center({u}, {v}){rot_clause}.polyline({pts!r}).close()"
        shape_desc = f"Contour ({len(pts)} pts)"
    else:
        w = _safe_float(s.get("width", 40.0), 40.0, 0.2)
        h = _safe_float(s.get("height", 30.0), 30.0, 0.2)
        profile_code = f"_sk_wp.center({u}, {v}){rot_clause}.rect({w}, {h})"
        shape_desc = f"Rectangle {w}×{h}mm"

    if direction == "symmetric":
        extrude_call = f".extrude({depth / 2.0}, both=True)"
        dir_lbl = "symétrique"
    elif direction == "negative":
        extrude_call = f".extrude(-{depth})"
        dir_lbl = "inversée"
    else:
        extrude_call = f".extrude({depth})"
        dir_lbl = "normale"

    c_tags = []
    if constraints.get("concentric_origin"):
        c_tags.append("Coïncidence(0,0)")
    if constraints.get("lock_u0"):
        c_tags.append("U=0")
    if constraints.get("lock_v0"):
        c_tags.append("V=0")
    if abs(angle) > 1e-4:
        c_tags.append(f"Angle={angle}°")
    c_str = f" [{', '.join(c_tags)}]" if c_tags else ""

    op_name = {"new": "Base Esquisse", "pad": "Extrusion (Pad)", "pocket": "Poche (Pocket)"}[mode]
    header = f"# [CAO] {op_name} — {shape_desc} sur {plane_label} ({dir_lbl} {depth}mm){c_str}\n"

    if mode == "new":
        body = (
            "import cadquery as cq\n\n"
            + header
            + plane_setup
            + f"result = {profile_code}{extrude_call}\n"
        )
        return body

    combine_line = "result = result.union(_sk_solid)\n" if mode == "pad" else "result = result.cut(_sk_solid)\n"
    snippet = (
        header
        + plane_setup
        + f"_sk_solid = {profile_code}{extrude_call}\n"
        + combine_line
    )
    return base + "\n\n" + snippet




