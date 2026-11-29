"""
3D CAD Studio — FastAPI Server
Serves the modern JavaScript/Three.js frontend and exposes REST APIs for:
  • Prompt-to-CAD generation via Google Gemini
  • Direct CadQuery geometry evaluation & repair
  • B-Rep physical metrology computation
  • STEP / STL file downloads
"""

import os
import base64
from typing import Optional

# Ensure font directories for OpenCASCADE Font_FontMgr in headless Linux containers
if "CSF_FontDirectories" not in os.environ:
    for _fdir in ["/usr/share/fonts/truetype/dejavu", "/usr/share/fonts/truetype", "/usr/share/fonts"]:
        if os.path.isdir(_fdir):
            os.environ["CSF_FontDirectories"] = _fdir
            break
from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from dotenv import load_dotenv

from cad_generator import (
    generate_part,
    generate_part_from_code,
    get_available_models,
    get_pipeline_status,
    build_harness_prompt,
    import_harness_response,
    run_autonomous_web_harness,
    apply_cad_modification,
    apply_catia_sketch,
    generate_solidworks_macro,
    generate_catia_macro,
    HARNESS_PROVIDERS,
    DEFAULT_PREFERRED_MODELS,
    PRESET_EXAMPLES,
)

load_dotenv()

# Setup paths
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
OUTPUT_DIR = os.path.join(BASE_DIR, "output")
FRONTEND_DIR = os.path.join(BASE_DIR, "frontend")
os.makedirs(OUTPUT_DIR, exist_ok=True)

DEFAULT_STEP_PATH = os.path.join(OUTPUT_DIR, "piece.step")
DEFAULT_STL_PATH = os.path.join(OUTPUT_DIR, "piece.stl")
DEFAULT_IGES_PATH = os.path.join(OUTPUT_DIR, "piece.igs")
DEFAULT_DXF_PATH = os.path.join(OUTPUT_DIR, "piece.dxf")

app = FastAPI(
    title="3D CAD Studio API",
    description="CAD generation and physical analysis service powered by CadQuery & Gemini",
    version="2.0.0",
)

# Enable CORS
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def disable_static_cache(request: Request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path == "/" or path.endswith((".js", ".css", ".html")):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response


# ── Pydantic Request Models ─────────────────────────────────────────────────
class GenerateRequest(BaseModel):
    prompt: Optional[str] = None
    api_key: Optional[str] = None
    model: Optional[str] = None
    preset_name: Optional[str] = None


class RecalculateRequest(BaseModel):
    code: str


class HarnessPromptRequest(BaseModel):
    description: str


class HarnessImportRequest(BaseModel):
    raw_response: str


class HarnessAutoRequest(BaseModel):
    description: str
    provider: str = "chatgpt"
    model: Optional[str] = None
    timeout_sec: int = 120


class ModifyRequest(BaseModel):
    code: str
    operation: str
    params: dict = {}


class SketchApplyRequest(BaseModel):
    code: Optional[str] = ""
    sketch: dict = {}


# ── Helper functions ────────────────────────────────────────────────────────
def read_stl_as_base64(path: str) -> str:
    if os.path.exists(path):
        with open(path, "rb") as f:
            return base64.b64encode(f.read()).decode("utf-8")
    return ""


# ── API Endpoints ───────────────────────────────────────────────────────────
@app.get("/api/health")
def health_check():
    return {"status": "ok", "app": "3D CAD Studio"}


@app.get("/api/pipeline/status")
def api_pipeline_status():
    """Return live 5-stage prompt-to-3D generation pipeline status."""
    return get_pipeline_status()


@app.get("/api/presets")
def get_presets():
    """Returns available mechanical preset examples."""
    return PRESET_EXAMPLES


@app.get("/api/models")
def get_models(api_key: Optional[str] = None):
    """Returns available Gemini text/code models for the provided or configured API key."""
    key = (api_key or "").strip() or os.getenv("GEMINI_API_KEY", "")
    discovered = get_available_models(key) if key else []
    return {
        "discovered": discovered,
        "preferred": DEFAULT_PREFERRED_MODELS,
    }


@app.post("/api/generate")
def api_generate(req: GenerateRequest):
    """
    Generate a CAD model from a natural-language description or a preset name.
    """
    try:
        # If preset requested, directly compile from preset code
        if req.preset_name and req.preset_name in PRESET_EXAMPLES:
            preset_code = PRESET_EXAMPLES[req.preset_name]["code"]
            code, step_path, props = generate_part_from_code(
                code=preset_code,
                step_output_path=DEFAULT_STEP_PATH,
                stl_output_path=DEFAULT_STL_PATH,
            )
        else:
            api_key = req.api_key.strip() if req.api_key else ""
            if not api_key:
                api_key = os.getenv("GEMINI_API_KEY", "")

            code, step_path, props = generate_part(
                description=req.prompt or "",
                api_key=api_key,
                step_output_path=DEFAULT_STEP_PATH,
                stl_output_path=DEFAULT_STL_PATH,
                model_name=req.model,
                force_demo=False,
            )

        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)

        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": str(exc)},
        )


@app.post("/api/harness/prompt")
def api_harness_prompt(req: HarnessPromptRequest):
    """Build an optimized CadQuery prompt for external AI web chats (ChatGPT, Gemini, Claude)."""
    return {
        "success": True,
        "prompt": build_harness_prompt(req.description),
        "providers": HARNESS_PROVIDERS,
    }


@app.post("/api/harness/import")
def api_harness_import(req: HarnessImportRequest):
    """Extract, sanitize, and compile CadQuery code pasted from ChatGPT / Gemini / Claude."""
    try:
        code, step_path, props = import_harness_response(
            raw_response=req.raw_response,
            step_output_path=DEFAULT_STEP_PATH,
            stl_output_path=DEFAULT_STL_PATH,
        )
        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)
        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": str(exc)},
        )


@app.post("/api/harness/auto")
def api_harness_auto(req: HarnessAutoRequest):
    """
    Autonomously open ChatGPT / Gemini Web / Claude in a persistent browser,
    submit the prompt, wait for the Python code, and compile & simulate the 3D part.
    """
    try:
        code, step_path, props = run_autonomous_web_harness(
            description=req.description,
            provider=req.provider,
            step_output_path=DEFAULT_STEP_PATH,
            stl_output_path=DEFAULT_STL_PATH,
            model=req.model,
            timeout_sec=req.timeout_sec,
        )
        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)
        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        err_msg = str(exc).strip() or repr(exc)
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": err_msg},
        )


@app.post("/api/modify")
def api_modify(req: ModifyRequest):
    """Apply a CATIA / SolidWorks-style parametric feature operation and recalculate geometry."""
    try:
        modified_code = apply_cad_modification(
            code=req.code,
            operation=req.operation,
            params=req.params,
        )
        code, step_path, props = generate_part_from_code(
            code=modified_code,
            step_output_path=DEFAULT_STEP_PATH,
            stl_output_path=DEFAULT_STL_PATH,
        )
        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)
        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": str(exc)},
        )


@app.post("/api/recalculate")
def api_recalculate(req: RecalculateRequest):
    """
    Recalculate 3D geometry directly from edited CadQuery Python code.
    """
    try:
        code, step_path, props = generate_part_from_code(
            code=req.code,
            step_output_path=DEFAULT_STEP_PATH,
            stl_output_path=DEFAULT_STL_PATH,
        )

        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)

        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": str(exc)},
        )


@app.post("/api/sketch/apply")
def api_sketch_apply(req: SketchApplyRequest):
    """Apply a CATIA-style constrained 2D sketch on XY/YZ/XZ/Face plane and extrude/cut."""
    try:
        sketch_code = apply_catia_sketch(req.code or "", req.sketch)
        code, step_path, props = generate_part_from_code(
            code=sketch_code,
            step_output_path=DEFAULT_STEP_PATH,
            stl_output_path=DEFAULT_STL_PATH,
        )
        stl_b64 = read_stl_as_base64(DEFAULT_STL_PATH)
        return {
            "success": True,
            "code": code,
            "properties": props,
            "stl_base64": stl_b64,
            "step_download_url": "/api/download/step",
            "stl_download_url": "/api/download/stl",
        }
    except Exception as exc:
        err_msg = str(exc).strip() or repr(exc)
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": err_msg},
        )


@app.get("/api/download/step")
def download_step():
    """Download current CAD geometry as standard STEP AP203/214 file."""
    if not os.path.exists(DEFAULT_STEP_PATH):
        raise HTTPException(status_code=404, detail="No STEP file generated yet.")
    return FileResponse(
        path=DEFAULT_STEP_PATH,
        filename="piece.step",
        media_type="application/octet-stream",
    )


@app.get("/api/download/stl")
def download_stl():
    """Download current 3D geometry as STL mesh for 3D printing."""
    if not os.path.exists(DEFAULT_STL_PATH):
        raise HTTPException(status_code=404, detail="No STL file generated yet.")
    return FileResponse(
        path=DEFAULT_STL_PATH,
        filename="piece.stl",
        media_type="model/stl",
    )


@app.get("/api/download/iges")
def download_iges():
    """Download current CAD geometry as IGES (.igs) B-Rep file for CATIA / SolidWorks."""
    if not os.path.exists(DEFAULT_IGES_PATH):
        raise HTTPException(status_code=404, detail="No IGES file generated yet.")
    return FileResponse(
        path=DEFAULT_IGES_PATH,
        filename="piece.igs",
        media_type="application/octet-stream",
    )


@app.get("/api/download/dxf")
def download_dxf():
    """Download 2D mid-section profile as DXF (.dxf) for CATIA / SolidWorks Sketcher."""
    if not os.path.exists(DEFAULT_DXF_PATH):
        raise HTTPException(status_code=404, detail="No DXF section available for this part.")
    return FileResponse(
        path=DEFAULT_DXF_PATH,
        filename="piece.dxf",
        media_type="application/dxf",
    )


@app.get("/api/download/solidworks-macro")
def download_solidworks_macro():
    """Download SolidWorks VBA macro (.bas) to import STEP and run FeatureWorks."""
    return PlainTextResponse(
        content=generate_solidworks_macro("piece.step"),
        headers={"Content-Disposition": 'attachment; filename="import_solidworks_featureworks.bas"'},
    )


@app.get("/api/download/catia-macro")
def download_catia_macro():
    """Download CATIA V5 VBScript macro (.catvbs) to open STEP in Part Design."""
    return PlainTextResponse(
        content=generate_catia_macro("piece.step"),
        headers={"Content-Disposition": 'attachment; filename="import_catia_partdesign.catvbs"'},
    )


# ── Mount Frontend Static Files at Root ─────────────────────────────────────
if os.path.isdir(FRONTEND_DIR):
    app.mount("/", StaticFiles(directory=FRONTEND_DIR, html=True), name="frontend")


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("PORT", 8501))
    uvicorn.run("server:app", host="0.0.0.0", port=port, reload=True)
