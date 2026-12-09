#!/usr/bin/env python3
"""
Portable AI Stack — Defensive Cybersecurity Guardrails (OWASP LLM + Agentic Top 10)
- Secret & PII redaction filter before LLM/history/log persistence.
- Canonical os.path.realpath() workspace jail + credential path blocklist.
- Destructive shell command sanitizer.
- Server-side Python AST / JSON / JS syntax verification for Maker-Judge.
- Sliding-window per-IP rate limiter & append-only JSONL audit logger.
"""

from __future__ import annotations

import ast
import json
import os
import re
import threading
import time
from collections import defaultdict, deque
from pathlib import Path
from typing import Any, Deque, Dict, List, Tuple

from fastapi import HTTPException

# --- 1. Secret & Credential Redaction Patterns ---
_SECRET_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("PEM_PRIVATE_KEY", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----")),
    ("AWS_ACCESS_KEY", re.compile(r"\bAKIA[0-9A-Z]{16}\b")),
    ("GITHUB_TOKEN", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b")),
    ("HF_TOKEN", re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")),
    ("OPENAI_OR_ANTHROPIC_KEY", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_\-]{20,}\b")),
    ("SLACK_TOKEN", re.compile(r"\bxox[baprs]-[A-Za-z0-9\-]{10,}\b")),
    ("JWT_TOKEN", re.compile(r"\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\b")),
    (
        "INLINE_CREDENTIAL",
        re.compile(r"(?i)\b(password|passwd|secret|api_key|apikey|access_token|auth_token)\s*([:=])\s*['\"]?([^\s'\",;]{6,})['\"]?"),
    ),
]


def redact_secrets(text: str) -> Tuple[str, List[str]]:
    """Redact common secrets/tokens/keys and return (sanitized_text, finding_labels)."""
    if not text:
        return text, []
    findings: List[str] = []
    out = text
    for label, pat in _SECRET_PATTERNS:
        if label == "INLINE_CREDENTIAL":
            def _repl(m: re.Match[str]) -> str:
                findings.append(label)
                return f"{m.group(1)}{m.group(2)} [REDACTED_{label}]"
            out = pat.sub(_repl, out)
        else:
            if pat.search(out):
                findings.append(label)
                out = pat.sub(f"[REDACTED_{label}]", out)
    return out, sorted(set(findings))


# --- 2. Strict Canonical Workspace Jail & Sensitive Path Guard ---
_SENSITIVE_PATH_FRAGMENTS = (
    "/.ssh",
    "/.aws",
    "/.gnupg",
    "/.kube",
    "/etc/shadow",
    "/etc/passwd",
    "/etc/sudoers",
    "id_rsa",
    "id_ed25519",
)


def resolve_jailed_path(root_dir: Path, workspace: str, rel_or_sub: str) -> Path:
    """Enforce canonical os.path.realpath() containment inside the workspace and block credential paths."""
    root_real = os.path.realpath(str(root_dir))
    ws_input = Path(workspace or ".")
    base_candidate = ws_input if ws_input.is_absolute() else (Path(root_real) / ws_input)
    base_real = os.path.realpath(str(base_candidate))

    target_input = Path(rel_or_sub or ".")
    candidate = target_input if target_input.is_absolute() else (Path(base_real) / target_input)
    target_real = os.path.realpath(str(candidate))

    # Canonical containment check
    if target_real != base_real and not target_real.startswith(base_real + os.sep):
        raise HTTPException(
            status_code=403,
            detail=f"Path traversal blocked: '{rel_or_sub}' resolves outside jailed workspace.",
        )

    lowered = target_real.replace("\\", "/").lower()
    if any(frag in lowered for frag in _SENSITIVE_PATH_FRAGMENTS):
        raise HTTPException(
            status_code=403,
            detail=f"Access to sensitive credential/system path blocked: '{target_real}'.",
        )

    return Path(target_real)


# --- 3. Command Sanitizer ---
_DANGEROUS_CMD_PATTERNS: List[Tuple[str, re.Pattern[str]]] = [
    ("root_recursive_delete", re.compile(r"\brm\s+(?:-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(/|/\*|~|/Users|/System|/etc)(?:\s|$|;|&&|\|)")),
    ("disk_format_or_wipe", re.compile(r"\b(mkfs|fdisk|diskutil\s+erase|dd\s+if=)\b")),
    ("pipe_to_shell", re.compile(r"\b(curl|wget)\b[^|]*\|\s*(sh|bash|zsh|python)")),
    ("fork_bomb", re.compile(r":\(\)\s*\{\s*:\|:&\s*\}\s*;:")),
    ("raw_device_write", re.compile(r">\s*/dev/(sd|disk|nvme|hd)")),
    ("global_chmod_777", re.compile(r"\bchmod\s+-R\s+777\s+/(?:\s|$)")),
    ("credential_exfil", re.compile(r"(/\.ssh|/\.aws|/\.gnupg|/etc/shadow|/etc/passwd|id_rsa|id_ed25519)")),
]


def validate_shell_command(command: str) -> None:
    cmd = (command or "").strip()
    if not cmd:
        raise HTTPException(status_code=400, detail="Command cannot be empty.")
    if len(cmd) > 1000:
        raise HTTPException(status_code=400, detail="Command exceeds 1000-char limit.")
    for label, pat in _DANGEROUS_CMD_PATTERNS:
        if pat.search(cmd):
            raise HTTPException(
                status_code=403,
                detail=f"Blocked dangerous shell pattern ({label}) by security guardrail.",
            )


# --- 4. Server-Side Code Syntax Checker (Maker-Judge) ---
def _check_js_braces(code: str) -> Tuple[bool, str]:
    pairs = {"(": ")", "[": "]", "{": "}"}
    closing = {")": "(", "]": "[", "}": "{"}
    stack: List[str] = []
    i = 0
    n = len(code)
    in_str: str | None = None
    in_line_comment = False
    in_block_comment = False

    while i < n:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        if in_line_comment:
            if ch == "\n":
                in_line_comment = False
        elif in_block_comment:
            if ch == "*" and nxt == "/":
                in_block_comment = False
                i += 1
        elif in_str:
            if ch == "\\":
                i += 1
            elif ch == in_str:
                in_str = None
        else:
            if ch == "/" and nxt == "/":
                in_line_comment = True
                i += 1
            elif ch == "/" and nxt == "*":
                in_block_comment = True
                i += 1
            elif ch in ("'", '"', "`"):
                in_str = ch
            elif ch in pairs:
                stack.append(ch)
            elif ch in closing:
                if not stack or stack[-1] != closing[ch]:
                    return False, f"Unmatched '{ch}'"
                stack.pop()
        i += 1

    if in_str:
        return False, f"Unterminated string literal ({in_str})"
    if stack:
        return False, f"Unclosed delimiter '{stack[-1]}'"
    return True, "Balanced JS syntax"


def validate_code_syntax(markdown_text: str) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    pattern = re.compile(r"```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```")
    for idx, m in enumerate(pattern.finditer(markdown_text or ""), start=1):
        lang = (m.group(1) or "").strip().lower()
        code = m.group(2)
        if lang in ("python", "py"):
            try:
                ast.parse(code)
                results.append({"block": idx, "lang": "python", "ok": True, "detail": "Valid Python AST"})
            except SyntaxError as e:
                results.append({"block": idx, "lang": "python", "ok": False, "detail": f"Line {e.lineno}: {e.msg}"})
        elif lang == "json":
            try:
                json.loads(code)
                results.append({"block": idx, "lang": "json", "ok": True, "detail": "Valid JSON"})
            except json.JSONDecodeError as e:
                results.append({"block": idx, "lang": "json", "ok": False, "detail": f"Line {e.lineno}: {e.msg}"})
        elif lang in ("js", "javascript", "ts", "typescript"):
            ok, detail = _check_js_braces(code)
            results.append({"block": idx, "lang": lang, "ok": ok, "detail": detail})
    return results


# --- 5. Rate Limiter & Append-Only Audit Logger ---
class RateLimiter:
    def __init__(self, max_requests: int = 120, window_sec: int = 60) -> None:
        self.max_requests = max_requests
        self.window_sec = window_sec
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def allow(self, client_ip: str) -> bool:
        now = time.time()
        cutoff = now - self.window_sec
        with self._lock:
            q = self._hits[client_ip]
            while q and q[0] < cutoff:
                q.popleft()
            if len(q) >= self.max_requests:
                return False
            q.append(now)
            return True


class AuditLogger:
    def __init__(self, log_path: Path) -> None:
        self.log_path = log_path
        self.log_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def log(self, event: str, client_ip: str = "127.0.0.1", status: str = "ok", details: Any = None) -> None:
        safe_details = details
        if isinstance(details, str):
            safe_details, _ = redact_secrets(details)
        elif isinstance(details, dict):
            cleaned: Dict[str, Any] = {}
            for k, v in details.items():
                if isinstance(v, str):
                    cleaned[k] = redact_secrets(v)[0][:500]
                else:
                    cleaned[k] = v
            safe_details = cleaned

        entry = {
            "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "event": event,
            "client_ip": client_ip,
            "status": status,
            "details": safe_details,
        }
        line = json.dumps(entry, ensure_ascii=False) + "\n"
        with self._lock:
            with open(self.log_path, "a", encoding="utf-8") as f:
                f.write(line)

    def tail(self, limit: int = 80) -> List[Dict[str, Any]]:
        if not self.log_path.exists():
            return []
        lines = self.log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        out: List[Dict[str, Any]] = []
        for ln in lines[-limit:]:
            try:
                out.append(json.loads(ln))
            except Exception:
                continue
        out.reverse()
        return out
