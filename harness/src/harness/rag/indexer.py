"""Incremental Git blob_sha code indexer backed by SQLite FTS5 + lightweight embeddings (Section 10.2)."""

from __future__ import annotations

import hashlib
import json
import math
import re
import sqlite3
from pathlib import Path
from typing import Any

from harness.rag.chunking import CodeChunk, chunk_file
from harness.workspace.git_ops import is_excluded_build_file, run_git_sync

TOKEN_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|[\u4e00-\u9fff]+")
VECTOR_DIM = 128


def compute_sparse_vector(text: str) -> list[float]:
    """Deterministic hashed-bag-of-tokens unit vector for fast offline dense-style cosine scoring."""
    vec = [0.0] * VECTOR_DIM
    tokens = TOKEN_RE.findall(text.lower())
    if not tokens:
        return vec
    for tok in tokens:
        digest = hashlib.md5(tok.encode("utf-8")).digest()
        idx = int.from_bytes(digest[:2], "little") % VECTOR_DIM
        sign = 1.0 if (digest[2] & 1) == 0 else -1.0
        vec[idx] += sign
    norm = math.sqrt(sum(v * v for v in vec)) or 1.0
    return [v / norm for v in vec]


def cosine_similarity(a: list[float], b: list[float]) -> float:
    return sum(x * y for x, y in zip(a, b))


class CodeIndex:
    """SQLite-backed incremental index with FTS5 sparse search, symbol table, and vector scoring."""

    def __init__(self, db_path: Path | str) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path))
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS indexed_files (
                    project_id TEXT NOT NULL,
                    path TEXT NOT NULL,
                    blob_sha TEXT NOT NULL,
                    PRIMARY KEY (project_id, path)
                );
                CREATE TABLE IF NOT EXISTS code_chunks (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    project_id TEXT NOT NULL,
                    path TEXT NOT NULL,
                    language TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    start_line INTEGER NOT NULL,
                    end_line INTEGER NOT NULL,
                    blob_sha TEXT NOT NULL,
                    content TEXT NOT NULL,
                    calls_json TEXT NOT NULL,
                    vector_json TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_chunks_proj_path ON code_chunks(project_id, path);
                CREATE INDEX IF NOT EXISTS idx_chunks_proj_sym ON code_chunks(project_id, symbol);
                CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
                    project_id UNINDEXED,
                    chunk_id UNINDEXED,
                    path,
                    symbol,
                    content
                );
                """
            )

    def index_repository(self, project_id: str, repo_root: Path) -> dict[str, int]:
        """Incrementally index git-tracked files using `git ls-files -s` blob_sha fingerprints."""
        res = run_git_sync(["ls-files", "-s"], repo_root)
        current_blobs: dict[str, str] = {}
        for line in res.stdout.splitlines():
            parts = line.split("\t", 1)
            if len(parts) != 2:
                continue
            meta, rel_path = parts[0].split(), parts[1].strip()
            if len(meta) < 2 or is_excluded_build_file(rel_path):
                continue
            current_blobs[rel_path] = meta[1]

        indexed = 0
        skipped = 0
        removed = 0

        with self._connect() as conn:
            existing_rows = conn.execute(
                "SELECT path, blob_sha FROM indexed_files WHERE project_id = ?",
                (project_id,),
            ).fetchall()
            existing_blobs = {r["path"]: r["blob_sha"] for r in existing_rows}

            # Remove deleted files
            for old_path in set(existing_blobs) - set(current_blobs):
                self._delete_file(conn, project_id, old_path)
                removed += 1

            # Index new or changed files
            for rel_path, blob_sha in current_blobs.items():
                if existing_blobs.get(rel_path) == blob_sha:
                    skipped += 1
                    continue
                fpath = repo_root / rel_path
                if not fpath.is_file() or fpath.stat().st_size > 512 * 1024:
                    continue
                try:
                    content = fpath.read_text(encoding="utf-8", errors="replace")
                except OSError:
                    continue
                self._delete_file(conn, project_id, rel_path)
                chunks = chunk_file(rel_path, content, blob_sha=blob_sha)
                for ch in chunks:
                    vec = compute_sparse_vector(f"{ch.path} {ch.symbol} {ch.content}")
                    cur = conn.execute(
                        """
                        INSERT INTO code_chunks
                        (project_id, path, language, symbol, start_line, end_line, blob_sha, content, calls_json, vector_json)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            project_id,
                            ch.path,
                            ch.language,
                            ch.symbol,
                            ch.start_line,
                            ch.end_line,
                            ch.blob_sha,
                            ch.content,
                            json.dumps(ch.calls),
                            json.dumps(vec),
                        ),
                    )
                    conn.execute(
                        "INSERT INTO chunks_fts (project_id, chunk_id, path, symbol, content) VALUES (?, ?, ?, ?, ?)",
                        (project_id, cur.lastrowid, ch.path, ch.symbol, ch.content),
                    )
                conn.execute(
                    "INSERT OR REPLACE INTO indexed_files (project_id, path, blob_sha) VALUES (?, ?, ?)",
                    (project_id, rel_path, blob_sha),
                )
                indexed += 1

        return {"indexed": indexed, "skipped": skipped, "removed": removed}

    def _delete_file(self, conn: sqlite3.Connection, project_id: str, rel_path: str) -> None:
        chunk_ids = [
            r["id"]
            for r in conn.execute(
                "SELECT id FROM code_chunks WHERE project_id = ? AND path = ?",
                (project_id, rel_path),
            ).fetchall()
        ]
        for cid in chunk_ids:
            conn.execute("DELETE FROM chunks_fts WHERE chunk_id = ?", (cid,))
        conn.execute("DELETE FROM code_chunks WHERE project_id = ? AND path = ?", (project_id, rel_path))
        conn.execute("DELETE FROM indexed_files WHERE project_id = ? AND path = ?", (project_id, rel_path))

    def search_fts(self, project_id: str, query: str, top_k: int = 50) -> list[dict[str, Any]]:
        tokens = [t for t in TOKEN_RE.findall(query) if len(t) >= 2]
        if not tokens:
            return []
        fts_query = " OR ".join(f'"{t}"' for t in tokens[:12])
        with self._connect() as conn:
            try:
                rows = conn.execute(
                    """
                    SELECT c.*
                    FROM chunks_fts f
                    JOIN code_chunks c ON c.id = f.chunk_id
                    WHERE f.project_id = ? AND chunks_fts MATCH ?
                    ORDER BY bm25(chunks_fts)
                    LIMIT ?
                    """,
                    (project_id, fts_query, top_k),
                ).fetchall()
            except sqlite3.OperationalError:
                rows = []
        return [dict(r) for r in rows]

    def search_dense(self, project_id: str, query: str, top_k: int = 50) -> list[dict[str, Any]]:
        q_vec = compute_sparse_vector(query)
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM code_chunks WHERE project_id = ?",
                (project_id,),
            ).fetchall()
        scored: list[tuple[float, dict[str, Any]]] = []
        for r in rows:
            vec = json.loads(r["vector_json"])
            score = cosine_similarity(q_vec, vec)
            if score > 0:
                scored.append((score, dict(r)))
        scored.sort(key=lambda x: -x[0])
        return [item for _, item in scored[:top_k]]

    def lookup_symbols(self, project_id: str, identifiers: list[str], limit: int = 30) -> list[dict[str, Any]]:
        if not identifiers:
            return []
        out: list[dict[str, Any]] = []
        seen: set[int] = set()
        with self._connect() as conn:
            for ident in identifiers[:15]:
                rows = conn.execute(
                    """
                    SELECT * FROM code_chunks
                    WHERE project_id = ? AND (LOWER(symbol) LIKE ? OR LOWER(path) LIKE ?)
                    LIMIT ?
                    """,
                    (project_id, f"%{ident.lower()}%", f"%{ident.lower()}%", limit),
                ).fetchall()
                for r in rows:
                    if r["id"] not in seen:
                        seen.add(r["id"])
                        out.append(dict(r))
        return out[:limit]

    def call_graph_neighbors(self, project_id: str, symbol: str, limit: int = 15) -> dict[str, list[dict[str, Any]]]:
        callers: list[dict[str, Any]] = []
        callees: list[dict[str, Any]] = []
        with self._connect() as conn:
            defs = conn.execute(
                "SELECT * FROM code_chunks WHERE project_id = ? AND symbol = ? LIMIT 5",
                (project_id, symbol),
            ).fetchall()
            callee_names: set[str] = set()
            for d in defs:
                for name in json.loads(d["calls_json"]):
                    callee_names.add(name)
            if callee_names:
                for cname in list(callee_names)[:10]:
                    rows = conn.execute(
                        "SELECT path, symbol, start_line, end_line FROM code_chunks WHERE project_id = ? AND symbol = ? LIMIT 3",
                        (project_id, cname),
                    ).fetchall()
                    callees.extend(dict(r) for r in rows)
            caller_rows = conn.execute(
                "SELECT path, symbol, start_line, end_line FROM code_chunks WHERE project_id = ? AND calls_json LIKE ? LIMIT ?",
                (project_id, f'%"{symbol}"%', limit),
            ).fetchall()
            callers.extend(dict(r) for r in caller_rows)
        return {"callers": callers[:limit], "callees": callees[:limit]}
