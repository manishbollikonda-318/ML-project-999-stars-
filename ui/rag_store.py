#!/usr/bin/env python3
"""
Portable AI Stack — Zero-Dependency SQLite FTS5 Document & Code RAG Store
- Automatically chunks large uploaded documents/code (> 3,500 chars) into overlapping ~1,200-char chunks.
- Retrieves top-K relevant excerpts via BM25 so large files never overflow the 4K context window.
"""

from __future__ import annotations

import re
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any, Dict, List

UI_DIR = Path(__file__).resolve().parent
RAG_DB_PATH = UI_DIR / "rag_index.db"


def _init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS rag_chunks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            doc_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            chunk_idx INTEGER NOT NULL,
            created_at REAL NOT NULL,
            content TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE VIRTUAL TABLE IF NOT EXISTS rag_fts USING fts5(
            filename,
            content,
            content='rag_chunks',
            content_rowid='id'
        )
        """
    )


def chunk_text(text: str, chunk_size: int = 1200, overlap: int = 180) -> List[str]:
    clean = text.strip()
    if len(clean) <= chunk_size:
        return [clean] if clean else []
    chunks: List[str] = []
    start = 0
    while start < len(clean):
        end = min(len(clean), start + chunk_size)
        chunks.append(clean[start:end])
        if end >= len(clean):
            break
        start = max(0, end - overlap)
    return chunks


def index_document(filename: str, text: str, db_path: Path = RAG_DB_PATH) -> Dict[str, Any]:
    doc_id = str(uuid.uuid4())[:10]
    chunks = chunk_text(text)
    now = time.time()

    conn = sqlite3.connect(str(db_path))
    try:
        _init_db(conn)
        # Keep only the latest 30 indexed docs to keep the USB DB compact
        conn.execute(
            """
            DELETE FROM rag_chunks WHERE doc_id IN (
                SELECT doc_id FROM rag_chunks
                GROUP BY doc_id
                ORDER BY MAX(created_at) DESC
                LIMIT -1 OFFSET 29
            )
            """
        )
        rows = [(doc_id, filename, idx, now, c) for idx, c in enumerate(chunks)]
        conn.executemany(
            "INSERT INTO rag_chunks (doc_id, filename, chunk_idx, created_at, content) VALUES (?, ?, ?, ?, ?)",
            rows,
        )
        conn.execute("INSERT INTO rag_fts(rag_fts) VALUES('rebuild')")
        conn.commit()
    finally:
        conn.close()

    return {"doc_id": doc_id, "filename": filename, "chunks": len(chunks), "chars": len(text)}


def retrieve_chunks(
    query: str,
    doc_ids: List[str],
    top_k: int = 4,
    max_chars: int = 4200,
    db_path: Path = RAG_DB_PATH,
) -> List[Dict[str, Any]]:
    if not doc_ids or not db_path.exists():
        return []

    tokens = re.findall(r"[A-Za-z0-9_]{2,}", query.lower())[:10]
    fts_q = " OR ".join(f"{t}*" for t in tokens) if tokens else ""

    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    try:
        placeholders = ",".join("?" for _ in doc_ids)
        rows = []
        if fts_q:
            rows = conn.execute(
                f"""
                SELECT c.doc_id, c.filename, c.chunk_idx, c.content, bm25(rag_fts) AS rank
                FROM rag_fts f
                JOIN rag_chunks c ON c.id = f.rowid
                WHERE rag_fts MATCH ? AND c.doc_id IN ({placeholders})
                ORDER BY rank
                LIMIT ?
                """,
                [fts_q, *doc_ids, top_k],
            ).fetchall()

        if not rows:
            rows = conn.execute(
                f"""
                SELECT doc_id, filename, chunk_idx, content
                FROM rag_chunks
                WHERE doc_id IN ({placeholders})
                ORDER BY chunk_idx ASC
                LIMIT ?
                """,
                [*doc_ids, top_k],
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
    finally:
        conn.close()
