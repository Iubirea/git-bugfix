"""Token-budgeted context assembly with safe <retrieved_context> wrapping (Section 10.4)."""

from __future__ import annotations

from harness.llm.budget import estimate_tokens
from harness.prompts.registry import sanitize_block
from harness.rag.retriever import RetrievedChunk


def build_retrieved_context(chunks: list[RetrievedChunk], *, max_tokens: int = 12_000) -> str:
    """Greedily pack deduplicated chunks under the token budget, wrapped in <retrieved_context> blocks."""
    blocks: list[str] = []
    used = 0
    seen_spans: set[tuple[str, int, int]] = set()
    for ch in chunks:
        span = (ch.path, ch.start_line, ch.end_line)
        if span in seen_spans:
            continue
        seen_spans.add(span)
        block = sanitize_block(
            "retrieved_context",
            ch.content,
            source=ch.path,
            symbol=ch.symbol,
            lines=f"{ch.start_line}-{ch.end_line}",
        )
        toks = estimate_tokens(block)
        if used + toks > max_tokens and blocks:
            break
        blocks.append(block)
        used += toks
    return "\n\n".join(blocks)
