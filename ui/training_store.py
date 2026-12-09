#!/usr/bin/env python3
"""
Portable AI Stack — Offline Self-Updating Training Store
- Permanent SQLite FTS5 knowledge base (./ui/training_kb.db) for trained docs/code/skills.
- Persistent LoRA-ready JSONL dataset (./ui/training_dataset.jsonl) for rules & Q&A pairs.
"""

from __future__ import annotations

import json
import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List

UI_DIR = Path(__file__).resolve().parent
TRAINING_DB_PATH = UI_DIR / "training_kb.db"
TRAINING_DATASET_PATH = UI_DIR / "training_dataset.jsonl"


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS kb_docs (
            doc_id TEXT PRIMARY KEY,
            filename TEXT NOT NULL,
            kind TEXT NOT NULL,
            chars INTEGER NOT NULL,
            chunks INTEGER NOT NULL,
            custom_skill TEXT DEFAULT '',
            created_at REAL NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS kb_chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            chunk_idx INTEGER NOT NULL,
            content TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(
            filename,
            content,
            content='kb_chunks',
            content_rowid='id'
        )
        """
    )


def _chunk_text(text: str, chunk_size: int = 1100, overlap: int = 160) -> List[str]:
    clean = text.strip()
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]
    chunks: List[str] = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        chunks.append(clean[start:end])
        if end >= len(clean):
            break
        start = max(0, end - overlap)
    return chunks


def index_training_doc(
    filename: str,
    kind: str,
    text: str,
    custom_skill: str = "",
    db_path: Path = TRAINING_DB_PATH,
) -> Dict[str, Any]:
    doc_id = str(uuid.uuid4())[:10]
    chunks = _chunk_text(text)
    now = time.time()

    conn = sqlite3.connect(str(db_path))
    try:
        _init_db(conn)
        conn.execute(
            "INSERT INTO kb_docs (doc_id, filename, kind, chars, chunks, custom_skill, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (doc_id, filename, kind, len(text), len(chunks), custom_skill, now),
        )
        rows = [(doc_id, filename, idx, c) for idx, c in enumerate(chunks)]
        if rows:
            conn.executemany(
                "INSERT INTO kb_chunks (doc_id, filename, chunk_idx, content) VALUES (?, ?, ?, ?)",
                rows,
            )
        conn.execute("INSERT INTO kb_fts(kb_fts) VALUES('rebuild')")
        conn.commit()
    finally:
        conn.close()

    return {
        "doc_id": doc_id,
        "filename": filename,
        "kind": kind,
        "chars": len(text),
        "chunks": len(chunks),
        "custom_skill": custom_skill,
    }


def list_training_docs(db_path: Path = TRAINING_DB_PATH) -> List[Dict[str, Any]]:
    if not db_path.exists():
        return []
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        _init_db(conn)
        rows = conn.execute(
            "SELECT doc_id, filename, kind, chars, chunks, custom_skill, created_at FROM kb_docs ORDER BY created_at DESC"
        ).fetchall()
        return [dict(r) for r in rows]
    finally:
        conn.close()


def delete_training_doc(doc_id: str, db_path: Path = TRAINING_DB_PATH) -> Dict[str, Any]:
    if not db_path.exists():
        return {"deleted": False, "custom_skill": ""}
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        _init_db(conn)
        row = conn.execute("SELECT custom_skill FROM kb_docs WHERE doc_id = ?", (doc_id,)).fetchone()
        skill_name = row["custom_skill"] if row else ""
        conn.execute("DELETE FROM kb_chunks WHERE doc_id = ?", (doc_id,))
        cur = conn.execute("DELETE FROM kb_docs WHERE doc_id = ?", (doc_id,))
        conn.execute("INSERT INTO kb_fts(kb_fts) VALUES('rebuild')")
        conn.commit()
        return {"deleted": cur.rowcount > 0, "custom_skill": skill_name}
    finally:
        conn.close()


def retrieve_training_chunks(
    query: str,
    top_k: int = 3,
    max_chars: int = 2400,
    db_path: Path = TRAINING_DB_PATH,
) -> List[Dict[str, Any]]:
    if not query.strip() or not db_path.exists():
        return []
    tokens = re.findall(r"[A-Za-z0-9_]{2,}", query.lower())[:10]
    if not tokens:
        return []
    fts_q = " OR ".join(f"{t}*" for t in tokens)

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        _init_db(conn)
        rows = conn.execute(
            """
            SELECT c.doc_id, c.filename, c.chunk_idx, c.content, bm25(kb_fts) AS rank
            FROM kb_fts f
            JOIN kb_chunks c ON c.id = f.rowid
            WHERE kb_fts MATCH ?
            ORDER BY rank
            LIMIT ?
            """,
            (fts_q, top_k),
        ).fetchall()
        results: List[Dict[str, Any]] = []
        used = 0
        for r in rows:
            snippet = r["content"]
            if used + len(snippet) > max_chars:
                remain = max_chars - used
                if remain < 120:
                    break
                snippet = snippet[:remain] + "..."
            used += len(snippet)
            results.append(
                {
                    "doc_id": r["doc_id"],
                    "filename": r["filename"],
                    "chunk_idx": r["chunk_idx"],
                    "content": snippet,
                }
            )
        return results
    except Exception:
        return []
    finally:
        conn.close()


def list_dataset_entries(path: Path = TRAINING_DATASET_PATH) -> List[Dict[str, Any]]:
    if not path.exists():
        return []
    entries: List[Dict[str, Any]] = []
    for idx, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines()):
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
            obj["idx"] = idx
            entries.append(obj)
        except Exception:
            continue
    return entries


def _write_dataset(entries: List[Dict[str, Any]], path: Path = TRAINING_DATASET_PATH) -> None:
    lines = []
    for item in entries:
        clean = {k: v for k, v in item.items() if k != "idx"}
        lines.append(json.dumps(clean, ensure_ascii=False))
    path.write_text("\n".join(lines) + ("\n" if lines else ""), encoding="utf-8")


def append_dataset_entry(
    instruction: str,
    output: str,
    kind: str = "qa",
    source: str = "manual",
    path: Path = TRAINING_DATASET_PATH,
) -> Dict[str, Any]:
    entries = list_dataset_entries(path)
    record = {
        "kind": kind,
        "source": source,
        "instruction": instruction.strip(),
        "output": output.strip(),
        "messages": [
            {"role": "user", "content": instruction.strip()},
            {"role": "assistant", "content": output.strip()},
        ],
        "ts": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    entries.append(record)
    _write_dataset(entries, path)
    record["idx"] = len(entries) - 1
    return record


def update_dataset_entry(idx: int, instruction: str, output: str, path: Path = TRAINING_DATASET_PATH) -> bool:
    entries = list_dataset_entries(path)
    if idx < 0 or idx >= len(entries):
        return False
    entries[idx]["instruction"] = instruction.strip()
    entries[idx]["output"] = output.strip()
    entries[idx]["messages"] = [
        {"role": "user", "content": instruction.strip()},
        {"role": "assistant", "content": output.strip()},
    ]
    _write_dataset(entries, path)
    return True


def delete_dataset_entry(idx: int, path: Path = TRAINING_DATASET_PATH) -> bool:
    entries = list_dataset_entries(path)
    if idx < 0 or idx >= len(entries):
        return False
    entries.pop(idx)
    _write_dataset(entries, path)
    return True
