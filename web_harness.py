"""
Autonomous Web Harness for 3D CAD Studio.
Drives a visible (headed) Playwright browser with a persistent user profile
to send the optimized CadQuery prompt to ChatGPT, Google Gemini Web, or Claude,
wait for the response to complete, and automatically extract the generated Python code.

Can be invoked either as a Python module or as an isolated subprocess
(`python web_harness.py`) to stay completely immune to Windows uvicorn/asyncio loop policies.

Note: Never bypasses login or human-verification gates — if authentication is needed,
it pauses and waits for the user to sign in inside the visible browser window.
"""

import json
import os
import sys
import time
import urllib.parse
from typing import Optional, Tuple

# Persistent browser profile so user login sessions are preserved across runs
DEFAULT_PROFILE_DIR = os.path.join(os.path.expanduser("~"), ".3d_cad_studio", "browser_profile")

HARNESS_MODEL_OPTIONS = {
    "chatgpt": [
        ("auto", "Auto (Dernier modèle ChatGPT)"),
        ("gpt-5", "GPT-5"),
        ("gpt-4o", "GPT-4o"),
        ("o3", "o3 (Raisonnement)"),
        ("o4-mini", "o4-mini (Rapide)"),
    ],
    "gemini": [
        ("auto", "Auto (Dernier modèle Gemini Web)"),
        ("gemini-pro", "Gemini Pro / Thinking"),
        ("gemini-flash", "Gemini Flash (Rapide)"),
    ],
    "claude": [
        ("auto", "Auto (Dernier modèle Claude)"),
        ("claude-sonnet", "Claude Sonnet"),
        ("claude-opus", "Claude Opus"),
    ],
}

PROVIDER_CONFIG = {
    "chatgpt": {
        "name": "ChatGPT",
        "url": "https://chatgpt.com/",
        "input_selectors": [
            "div#prompt-textarea[contenteditable='true']",
            "#prompt-textarea",
            "div[contenteditable='true'][role='textbox']",
            "textarea[name='prompt-textarea']",
            "textarea[placeholder*='Message']",
            "textarea[placeholder*='Ask']",
            "form div[contenteditable='true']",
            "main div[contenteditable='true']",
            "form textarea",
        ],
        "send_selectors": [
            "button[data-testid='send-button']",
            "button[aria-label*='Send']",
            "button[aria-label*='Envoyer']",
            "form button[type='submit']",
        ],
        "stop_selectors": [
            "button[data-testid='stop-button']",
            "button[aria-label*='Stop']",
            "button[aria-label*='Arrêter']",
        ],
        "message_selectors": [
            "[data-message-author-role='assistant']",
            "article[data-testid^='conversation-turn-']:has([data-message-author-role='assistant'])",
            "div.agent-turn",
        ],
    },
    "gemini": {
        "name": "Google Gemini Web",
        "url": "https://gemini.google.com/app",
        "input_selectors": [
            "rich-textarea div[contenteditable='true']",
            "div.ql-editor[contenteditable='true']",
            "div[contenteditable='true'][role='textbox']",
            "textarea",
        ],
        "send_selectors": [
            "button.send-button",
            "button[aria-label*='Send']",
            "button[aria-label*='Envoyer']",
            "button[mattooltip*='Send']",
        ],
        "stop_selectors": [
            "button[aria-label*='Stop']",
            "button[aria-label*='Arrêter']",
            "mat-icon[fonticon='stop']",
        ],
        "message_selectors": [
            "model-response",
            ".model-response-text",
            "message-content",
            ".response-content",
        ],
    },
    "claude": {
        "name": "Claude",
        "url": "https://claude.ai/new",
        "input_selectors": [
            "div.ProseMirror[contenteditable='true']",
            "div[contenteditable='true'][role='textbox']",
            "fieldset div[contenteditable='true']",
            "textarea",
        ],
        "send_selectors": [
            "button[aria-label*='Send']",
            "button[aria-label*='Envoyer']",
            "button[type='submit']",
        ],
        "stop_selectors": [
            "button[aria-label*='Stop']",
            "button[aria-label*='Arrêter']",
        ],
        "message_selectors": [
            "[data-testid='assistant-message']",
            "div.font-claude-response",
            "div.font-claude-message",
            "[data-is-streaming]",
        ],
    },
}


def _find_first_visible(page, selectors: list, timeout_ms: int = 400):
    """Return the first visible locator matching any selector in `selectors`, or None."""
    for sel in selectors:
        try:
            loc = page.locator(sel)
            cnt = min(loc.count(), 10)
            for idx in range(cnt):
                candidate = loc.nth(idx)
                try:
                    if candidate.is_visible(timeout=timeout_ms):
                        return candidate
                except Exception:
                    continue
        except Exception:
            continue
    return None


def _any_visible(page, selectors: list) -> bool:
    return _find_first_visible(page, selectors, timeout_ms=300) is not None


def _get_input_text(locator, tag: str) -> str:
    try:
        if tag in ("textarea", "input"):
            return (locator.input_value() or "").strip()
        return (locator.inner_text() or "").strip()
    except Exception:
        return ""


def _fill_chat_input(page, locator, text: str) -> None:
    """
    Insert multi-line prompt text reliably into <textarea> or rich editors
    (ProseMirror on ChatGPT/Claude, Quill/rich-textarea on Gemini).
    """
    locator.scroll_into_view_if_needed()
    locator.click(force=True)
    time.sleep(0.15)
    tag = locator.evaluate("el => el.tagName.toLowerCase()")

    if tag in ("textarea", "input"):
        locator.fill(text)
        if _get_input_text(locator, tag):
            return

    # Method 1: Real Clipboard Paste (Control+V) — best for ProseMirror & Quill
    try:
        copied = page.evaluate(
            """async (val) => {
                try {
                    await navigator.clipboard.writeText(val);
                    return true;
                } catch (e) {
                    return false;
                }
            }""",
            text,
        )
        if copied:
            locator.click(force=True)
            page.keyboard.press("Control+a")
            page.keyboard.press("Control+v")
            time.sleep(0.3)
            if len(_get_input_text(locator, tag)) > 10:
                return
    except Exception:
        pass

    # Method 2: Playwright CDP Input.insertText
    try:
        locator.click(force=True)
        page.keyboard.press("Control+a")
        page.keyboard.press("Backspace")
        page.keyboard.insert_text(text)
        time.sleep(0.3)
        if len(_get_input_text(locator, tag)) > 10:
            return
    except Exception:
        pass

    # Method 3: Synthetic DataTransfer paste event
    try:
        locator.evaluate(
            """(el, val) => {
                el.focus();
                const dt = new DataTransfer();
                dt.setData('text/plain', val);
                const evt = new ClipboardEvent('paste', {
                    clipboardData: dt,
                    bubbles: true,
                    cancelable: true
                });
                el.dispatchEvent(evt);
                if (!el.innerText || el.innerText.trim().length < 5) {
                    el.textContent = val;
                    el.dispatchEvent(new Event('input', { bubbles: true }));
                }
            }""",
            text,
        )
        time.sleep(0.3)
    except Exception:
        pass

    if not _get_input_text(locator, tag):
        raise RuntimeError(
            "Impossible d'insérer le prompt dans la zone de saisie du chat IA. "
            "Vérifiez qu'aucune fenêtre/bannière ne bloque la saisie dans le navigateur."
        )


def _clean_extracted_code(code_txt: str) -> str:
    """Strip common UI header lines ('python', 'Copy code', 'Copier le code') from copied blocks."""
    lines = (code_txt or "").splitlines()
    ui_noise = {"python", "py", "copy", "copy code", "copier", "copier le code"}
    while lines and lines[0].strip().lower() in ui_noise:
        lines.pop(0)
    return "\n".join(lines).strip()


def _extract_latest_assistant_text(page, cfg: dict) -> str:
    """Read the latest assistant response text, prioritizing clean code blocks from DOM or Copy button."""
    for sel in cfg["message_selectors"]:
        try:
            locs = page.locator(sel)
            cnt = locs.count()
            if cnt <= 0:
                continue
            last_msg = locs.nth(cnt - 1)

            # 1. Clean JS extraction from <code>, CodeMirror .cm-content, or <pre> without toolbar buttons
            code_txt = ""
            try:
                code_txt = last_msg.evaluate(
                    """(msgEl) => {
                        const codeEls = msgEl.querySelectorAll('pre code, .cm-content, code-block code');
                        if (codeEls.length > 0) {
                            const target = codeEls[codeEls.length - 1];
                            return target.innerText || target.textContent || '';
                        }
                        const pres = msgEl.querySelectorAll('pre');
                        if (pres.length > 0) {
                            const clone = pres[pres.length - 1].cloneNode(true);
                            clone.querySelectorAll('button, [role="button"]').forEach(b => b.remove());
                            return clone.innerText || clone.textContent || '';
                        }
                        return '';
                    }"""
                )
            except Exception:
                code_txt = ""

            code_txt = _clean_extracted_code(code_txt)
            if code_txt and ("cq." in code_txt or "cadquery" in code_txt or "result" in code_txt):
                return f"```python\n{code_txt}\n```"

            # 2. Fallback: click the code block's Copy button if present and read clipboard
            try:
                copy_btn = last_msg.locator(
                    "pre button:has-text('Copy'), pre button:has-text('Copier'), "
                    "button[aria-label*='Copy code'], button[aria-label*='Copier']"
                ).last
                if copy_btn.count() > 0 and copy_btn.is_visible(timeout=200):
                    copy_btn.click(force=True)
                    clip_txt = page.evaluate("async () => { try { return await navigator.clipboard.readText(); } catch (e) { return ''; } }")
                    clip_txt = _clean_extracted_code(clip_txt)
                    if clip_txt and ("cq." in clip_txt or "cadquery" in clip_txt or "result" in clip_txt):
                        return f"```python\n{clip_txt}\n```"
            except Exception:
                pass

            # 3. Last-resort full message text (if code block is still streaming or inline)
            if code_txt:
                return f"```python\n{code_txt}\n```"
            txt = (last_msg.inner_text() or "").strip()
            if txt:
                return txt
        except Exception:
            continue

    # 4. Global fallback: check visible <pre><code> anywhere in <main> excluding user messages
    try:
        global_code = page.evaluate(
            """() => {
                const els = Array.from(document.querySelectorAll('main pre code, main .cm-content, main code-block code'))
                    .filter(el => !el.closest('[data-message-author-role="user"]'));
                if (els.length > 0) {
                    const last = els[els.length - 1];
                    return last.innerText || last.textContent || '';
                }
                return '';
            }"""
        )
        global_code = _clean_extracted_code(global_code)
        if global_code and ("cq." in global_code or "cadquery" in global_code):
            return f"```python\n{global_code}\n```"
    except Exception:
        pass

    return ""


def _launch_persistent_browser(playwright_obj, profile_dir: str):
    """Launch a headed persistent browser, preferring installed Chrome/Edge before bundled Chromium."""
    last_err = None
    for channel in ("chrome", "msedge", None):
        kwargs = {
            "user_data_dir": profile_dir,
            "headless": False,
            "viewport": {"width": 1280, "height": 860},
            "args": ["--disable-blink-features=AutomationControlled"],
        }
        if channel:
            kwargs["channel"] = channel
        try:
            return playwright_obj.chromium.launch_persistent_context(**kwargs)
        except Exception as exc:
            last_err = exc
            continue
    raise RuntimeError(
        "Impossible de lancer le navigateur local (Chrome/Edge/Chromium introuvable ou environnement sans affichage). "
        f"Détail : {last_err}"
    )


def _build_target_url(provider: str, cfg: dict, model: Optional[str]) -> str:
    url = cfg["url"]
    m = (model or "").strip()
    if provider == "chatgpt" and m and m.lower() != "auto":
        return f"{url}?model={urllib.parse.quote(m)}"
    return url


def _emit_status(
    status_file: Optional[str],
    stage: int,
    title: str,
    detail: str = "",
    status: str = "running",
    code_lines: Optional[int] = None,
    error: str = "",
) -> None:
    """Write live progress snapshot to `status_file` so the UI pipeline tracker updates in real time."""
    if not status_file:
        return
    try:
        existing = {}
        if os.path.exists(status_file):
            with open(status_file, "r", encoding="utf-8") as f:
                existing = json.load(f)
        existing.update({
            "stage": stage,
            "status": status,
            "title": title,
            "detail": detail,
            "error": error,
            "updated_at": time.time(),
        })
        if code_lines is not None:
            existing["code_lines"] = code_lines
        tmp_path = status_file + ".tmp"
        with open(tmp_path, "w", encoding="utf-8") as f:
            json.dump(existing, f, ensure_ascii=False)
        os.replace(tmp_path, status_file)
    except Exception:
        pass


def run_browser_harness(
    provider: str,
    prompt_text: str,
    model: Optional[str] = None,
    timeout_sec: int = 120,
    login_wait_sec: int = 90,
    profile_dir: str = DEFAULT_PROFILE_DIR,
    status_file: Optional[str] = None,
) -> Tuple[str, str]:
    """
    Launch a visible persistent browser session to submit `prompt_text` to `provider`
    ('chatgpt' | 'gemini' | 'claude'), wait for completion, and return (raw_text, provider_name).
    """
    try:
        from playwright.sync_api import sync_playwright
    except ImportError as exc:
        raise RuntimeError(
            "Playwright n'est pas installé dans cet environnement. "
            "Utilisez le mode copier-coller manuel ou installez Playwright localement."
        ) from exc

    key = (provider or "chatgpt").strip().lower()
    if key not in PROVIDER_CONFIG:
        raise ValueError(f"Fournisseur Web Harness inconnu : {provider}")
    cfg = PROVIDER_CONFIG[key]

    os.makedirs(profile_dir, exist_ok=True)
    target_url = _build_target_url(key, cfg, model)
    _emit_status(status_file, 2, f"Ouverture de {cfg['name']}", f"Navigation vers {target_url}…")

    with sync_playwright() as p:
        context = _launch_persistent_browser(p, profile_dir)
        try:
            try:
                context.grant_permissions(["clipboard-read", "clipboard-write"])
            except Exception:
                pass
            page = context.pages[0] if context.pages else context.new_page()
            page.goto(target_url, wait_until="domcontentloaded", timeout=30000)
            _emit_status(status_file, 2, f"En attente de {cfg['name']}", "Vérification de la zone de saisie (connectez-vous si demandé)…")

            # Wait for chat composer (avoid matching login/auth pages)
            input_loc = None
            login_deadline = time.time() + login_wait_sec
            while time.time() < login_deadline:
                if page.is_closed():
                    raise RuntimeError("La fenêtre du navigateur a été fermée.")
                cur_url = (page.url or "").lower()
                is_auth_page = any(tok in cur_url for tok in ("accounts.google.com", "auth.openai.com", "/login", "/auth"))
                if not is_auth_page:
                    input_loc = _find_first_visible(page, cfg["input_selectors"], timeout_ms=400)
                    if input_loc is not None:
                        break
                time.sleep(1.2)

            if input_loc is None:
                raise RuntimeError(
                    f"La zone de saisie de {cfg['name']} n'est pas apparue dans les {login_wait_sec}s. "
                    f"Connectez-vous à votre compte dans la fenêtre du navigateur ouverte, puis relancez."
                )

            initial_msg_count = 0
            for sel in cfg["message_selectors"]:
                try:
                    c = page.locator(sel).count()
                    if c > initial_msg_count:
                        initial_msg_count = c
                except Exception:
                    pass

            _fill_chat_input(page, input_loc, prompt_text)
            _emit_status(status_file, 2, f"Prompt envoyé à {cfg['name']}", "Génération du code Python par l'IA en cours…")
            time.sleep(0.6)

            send_btn = _find_first_visible(page, cfg["send_selectors"], timeout_ms=2000)
            if send_btn is not None:
                try:
                    if send_btn.is_enabled():
                        send_btn.click()
                    else:
                        input_loc.press("Enter")
                except Exception:
                    input_loc.press("Enter")
            else:
                input_loc.press("Enter")

            deadline = time.time() + timeout_sec
            last_text = ""
            stable_ticks = 0
            saw_new_response = False

            while time.time() < deadline:
                time.sleep(1.2)
                is_generating = _any_visible(page, cfg["stop_selectors"])

                cur_count = 0
                for sel in cfg["message_selectors"]:
                    try:
                        c = page.locator(sel).count()
                        if c > cur_count:
                            cur_count = c
                    except Exception:
                        pass

                cur_text = _extract_latest_assistant_text(page, cfg)
                if cur_count > initial_msg_count or (cur_text and cur_text != last_text):
                    saw_new_response = True

                if saw_new_response and cur_text:
                    if cur_text == last_text and not is_generating:
                        stable_ticks += 1
                    else:
                        stable_ticks = 0
                    last_text = cur_text
                    lines_n = len(cur_text.splitlines())
                    _emit_status(
                        status_file,
                        3,
                        f"Réception du code ({cfg['name']})",
                        f"{lines_n} lignes reçues — {'finalisation…' if not is_generating else 'streaming en cours…'}",
                        code_lines=lines_n,
                    )

                    if stable_ticks >= 2 and ("result" in cur_text or "cadquery" in cur_text or "cq." in cur_text):
                        return cur_text, cfg["name"]

            if last_text:
                return last_text, cfg["name"]

            raise RuntimeError(
                f"Délai dépassé ({timeout_sec}s) en attendant la réponse de {cfg['name']}."
            )
        finally:
            context.close()


if __name__ == "__main__":
    # Subprocess JSON entrypoint (avoids Windows uvicorn SelectorEventLoop conflicts)
    try:
        payload = json.loads(sys.stdin.read() or "{}")
        raw_text, prov_name = run_browser_harness(
            provider=payload.get("provider", "chatgpt"),
            prompt_text=payload.get("prompt_text", ""),
            model=payload.get("model"),
            timeout_sec=int(payload.get("timeout_sec", 120)),
            login_wait_sec=int(payload.get("login_wait_sec", 90)),
            status_file=payload.get("status_file"),
        )
        print(json.dumps({"success": True, "raw_text": raw_text, "provider_name": prov_name}, ensure_ascii=False))
    except KeyboardInterrupt:
        print(json.dumps({"success": False, "error": "Web Harness interrompu ou navigateur fermé."}, ensure_ascii=False))
        sys.exit(1)
    except Exception as exc:
        err_msg = str(exc).strip() or repr(exc)
        print(json.dumps({"success": False, "error": err_msg}, ensure_ascii=False))
        sys.exit(1)
