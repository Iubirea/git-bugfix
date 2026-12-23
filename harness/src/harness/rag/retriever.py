"""Hybrid RAG retriever with Reciprocal Rank Fusion (RRF), lexical rerank, and call-graph expansion (Section 10.3)."""

from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field
from typing import Any

from harness.rag.indexer import CodeIndex

IDENT_RE = re.compile(r"\b[A-Za-z_][A-Za-z0-9_]{2,}\b")


@dataclass(slots=True)
class RetrievedChunk:
    id: int
    path: str
    language: str
    symbol: str
    start_line: int
    end_line: int
    content: str
    score: float = 0.0
    reason: str = ""


def reciprocal_rank_fusion(ranked_lists: list[list[dict[str, Any]]], k: int = 60) -> list[tuple[float, dict[str, Any]]]:
    scores: dict[int, float] = {}
    items: dict[int, dict[str, Any]] = {}
    for rlist in ranked_lists:
        for rank, item in enumerate(rlist, start=1):
            cid = int(item["id"])
            scores[cid] = scores.get(cid, 0.0) + 1.0 / (k + rank)
            items.setdefault(cid, item)
    ordered = sorted(scores.items(), key=lambda x: -x[1])
    return [(score, items[cid]) for cid, score in ordered]


def extract_identifiers(text: str) -> list[str]:
    found = IDENT_RE.findall(text)
    uniq: list[str] = []
    seen: set[str] = set()
    for ident in found:
        if ident not in seen:
            seen.add(ident)
            uniq.append(ident)
    return uniq[:20]


class HybridRetriever:
    def __init__(self, index: CodeIndex) -> None:
        self.index = index

    async def retrieve(
        self,
        project_id: str,
        query: str,
        *,
        mentioned_files: list[str] | None = None,
        top_k: int = 15,
    ) -> list[RetrievedChunk]:
        identifiers = extract_identifiers(query)
        if mentioned_files:
            identifiers = list(mentioned_files) + identifiers

        dense, sparse, exact = await asyncio.gather(
            asyncio.to_thread(self.index.search_dense, project_id, query, 50),
            asyncio.to_thread(self.index.search_fts, project_id, query, 50),
            asyncio.to_thread(self.index.lookup_symbols, project_id, identifiers, 30),
        )
        fused = reciprocal_rank_fusion([dense, sparse, exact], k=60)

        mentioned_set = {m.strip("/") for m in (mentioned_files or [])}
        results: list[RetrievedChunk] = []
        for score, item in fused[: top_k * 2]:
            boost = 0.25 if any(item["path"] == m or item["path"].startswith(m + "/") for m in mentioned_set) else 0.0
            results.append(
                RetrievedChunk(
                    id=int(item["id"]),
                    path=str(item["path"]),
                    language=str(item["language"]),
                    symbol=str(item["symbol"]),
                    start_line=int(item["start_line"]),
                    end_line=int(item["end_line"]),
                    content=str(item["content"]),
                    score=score + boost,
                    reason="mentioned+hybrid" if boost > 0 else "hybrid_rrf",
                )
            )
        results.sort(key=lambda r: -r.score)
        return results[:top_k]
