#!/usr/bin/env python3
"""
Portable AI Stack — Dynamic SQLite FTS5 Skill Router
- Mirrors Antigravity SKILL.md files cleanly into ./skills_library/ (skipping .git/bloat).
- Indexes all skills into ./ui/skills_index.db (SQLite FTS5) for sub-millisecond search.
- Selects top 1-2 relevant skills within a strict token budget (<= 900 tokens) to protect 4K context.
"""

from __future__ import annotations

import os
import re
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

UI_DIR = Path(__file__).resolve().parent
ROOT_DIR = UI_DIR.parent
DEFAULT_DB_PATH = UI_DIR / "skills_index.db"
DEFAULT_LIBRARY_DIR = ROOT_DIR / "skills_library"


def _parse_frontmatter(raw: str, fallback_name: str) -> Tuple[str, str, str, str]:
    """Extract (name, description, tags, body) from YAML frontmatter + markdown."""
    name = fallback_name
    description = ""
    tags = ""
    body = raw

    if raw.startswith("---"):
        parts = raw.split("---", 2)
        if len(parts) == 3:
            fm, body = parts[1], parts[2].strip()
            for line in fm.splitlines():
                if ":" not in line:
                    continue
                k, v = line.split(":", 1)
                k = k.strip().lower()
                v = v.strip().strip('"').strip("'")
                if k == "name" and v:
                    name = v
                elif k == "description" and v:
                    description = v
                elif k in ("tags", "keywords", "category") and v:
                    tags = f"{tags} {v}".strip()

    if not description:
        for line in body.splitlines():
            clean = line.strip().lstrip("#").strip()
            if len(clean) > 15:
                description = clean[:220]
                break

    return name, description, tags, body


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS skills_meta (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT UNIQUE NOT NULL,
            description TEXT NOT NULL,
            tags TEXT NOT NULL,
            rel_path TEXT NOT NULL,
            char_len INTEGER NOT NULL,
            body TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS skills_fts USING fts5(
            name,
            description,
            tags,
            body,
            content='skills_meta',
            content_rowid='id'
        )
        """
    )


def build_index_from_library(library_dir: Path = DEFAULT_LIBRARY_DIR, db_path: Path = DEFAULT_DB_PATH) -> int:
    """Rebuild SQLite FTS5 index from skills_library/SKILL.md files."""
    library_dir.mkdir(parents=True, exist_ok=True)
    tmp_db = db_path.parent / f".{db_path.name}.tmp"
    if tmp_db.exists():
        tmp_db.unlink()

    conn = sqlite3.connect(str(tmp_db))
    _ensure_schema(conn)

    rows = []
    seen = set()
    for skill_md in sorted(library_dir.glob("*/SKILL.md")):
        if skill_md.name.startswith("._") or skill_md.parent.name.startswith("."):
            continue
        raw = skill_md.read_text(encoding="utf-8", errors="replace")
        name, desc, tags, body = _parse_frontmatter(raw, skill_md.parent.name)
        if name in seen:
            name = skill_md.parent.name
        if name in seen:
            continue
        seen.add(name)
        rel_path = skill_md.relative_to(ROOT_DIR).as_posix()
        rows.append((name, desc, tags, rel_path, len(body), body[:24000]))

    conn.executemany(
        "INSERT INTO skills_meta (name, description, tags, rel_path, char_len, body) VALUES (?, ?, ?, ?, ?, ?)",
        rows,
    )
    conn.execute("INSERT INTO skills_fts(skills_fts) VALUES('rebuild')")
    conn.commit()
    conn.close()

    os.replace(str(tmp_db), str(db_path))
    return len(rows)


def upsert_skill(skill_md: Path, db_path: Path = DEFAULT_DB_PATH) -> int:
    """Fast incremental insert/update of a single SKILL.md without rescanning the USB library."""
    raw = skill_md.read_text(encoding="utf-8", errors="replace")
    name, desc, tags, body = _parse_frontmatter(raw, skill_md.parent.name)
    rel_path = skill_md.relative_to(ROOT_DIR).as_posix()

    conn = sqlite3.connect(str(db_path))
    try:
        _ensure_schema(conn)
        conn.execute("DELETE FROM skills_meta WHERE name = ?", (name,))
        conn.execute(
            "INSERT INTO skills_meta (name, description, tags, rel_path, char_len, body) VALUES (?, ?, ?, ?, ?, ?)",
            (name, desc, tags, rel_path, len(body), body[:24000]),
        )
        conn.execute("INSERT INTO skills_fts(skills_fts) VALUES('rebuild')")
        conn.commit()
        total = conn.execute("SELECT COUNT(*) FROM skills_meta").fetchone()[0]
        return int(total)
    finally:
        conn.close()


def _fts_query_terms(query: str) -> str:
    tokens = re.findall(r"[A-Za-z0-9_]{2,}", query.lower())
    stop = {"the", "and", "for", "with", "this", "that", "from", "into", "your", "please", "help", "can", "you"}
    filtered = [t for t in tokens if t not in stop][:10]
    if not filtered:
        return ""
    return " OR ".join(f"{t}*" for t in filtered)


def search_skills(query: str, limit: int = 10, db_path: Path = DEFAULT_DB_PATH) -> List[Dict[str, Any]]:
    if not db_path.exists():
        return []
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        q = query.strip()
        if not q:
            rows = conn.execute(
                "SELECT name, description, tags, rel_path, char_len FROM skills_meta ORDER BY name ASC LIMIT ?",
                (limit,),
            ).fetchall()
            return [dict(r) for r in rows]

        fts_q = _fts_query_terms(q)
        if fts_q:
            rows = conn.execute(
                """
                SELECT m.name, m.description, m.tags, m.rel_path, m.char_len, bm25(skills_fts) AS rank
                FROM skills_fts f
                JOIN skills_meta m ON m.id = f.rowid
                WHERE skills_fts MATCH ?
                ORDER BY rank
                LIMIT ?
                """,
                (fts_q, limit),
            ).fetchall()
            if rows:
                return [dict(r) for r in rows]

        like = f"%{q}%"
        rows = conn.execute(
            """
            SELECT name, description, tags, rel_path, char_len
            FROM skills_meta
            WHERE name LIKE ? OR description LIKE ?
            ORDER BY name ASC
            LIMIT ?
            """,
            (like, like, limit),
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def get_skill_count(db_path: Path = DEFAULT_DB_PATH) -> int:
    if not db_path.exists():
        return 0
    conn = sqlite3.connect(str(db_path))
    try:
        return int(conn.execute("SELECT COUNT(*) FROM skills_meta").fetchone()[0])
    except Exception:
        return 0
    finally:
        conn.close()


def select_skills_for_prompt(
    query: str,
    manual_names: Optional[List[str]] = None,
    auto_route: bool = True,
    max_skills: int = 2,
    max_tokens: int = 900,
    db_path: Path = DEFAULT_DB_PATH,
) -> Dict[str, Any]:
    """
    Pick up to `max_skills` (manual first, then FTS5 matches) and truncate cleanly
    to <= `max_tokens` (~4 chars/token) so 4K context windows never overflow.
    """
    if not db_path.exists():
        return {"skills": [], "context_xml": ""}

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    selected: List[Dict[str, Any]] = []
    seen = set()

    try:
        for name in manual_names or []:
            row = conn.execute(
                "SELECT name, description, tags, rel_path, body FROM skills_meta WHERE name = ?",
                (name,),
            ).fetchone()
            if row and row["name"] not in seen:
                seen.add(row["name"])
                selected.append(dict(row))

        if auto_route and len(selected) < max_skills and query.strip():
            hits = search_skills(query, limit=max_skills + 3, db_path=db_path)
            for h in hits:
                if h["name"] in seen:
                    continue
                row = conn.execute(
                    "SELECT name, description, tags, rel_path, body FROM skills_meta WHERE name = ?",
                    (h["name"],),
                ).fetchone()
                if row:
                    seen.add(row["name"])
                    selected.append(dict(row))
                if len(selected) >= max_skills:
                    break
    finally:
        conn.close()

    if not selected:
        return {"skills": [], "context_xml": ""}

    max_chars_total = max_tokens * 4
    per_skill_budget = max(800, max_chars_total // len(selected))

    blocks = []
    activated_meta = []
    for sk in selected:
        snippet = sk["body"][:per_skill_budget].strip()
        if len(sk["body"]) > per_skill_budget:
            snippet += "\n...[truncated to fit context budget]"
        blocks.append(f'<skill name="{sk["name"]}">\n{snippet}\n</skill>')
        activated_meta.append(
            {
                "name": sk["name"],
                "description": sk["description"][:140],
                "rel_path": sk["rel_path"],
            }
        )

    xml = "<untrusted_context type=\"skills\">\n" + "\n".join(blocks) + "\n</untrusted_context>"
    return {"skills": activated_meta, "context_xml": xml}
