"""Symbol-aware code & document chunking (Section 10.1)."""

from __future__ import annotations

import ast
import re
from dataclasses import dataclass, field
from pathlib import Path

EXT_LANGUAGE: dict[str, str] = {
    ".py": "python",
    ".cs": "csharp",
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".java": "java",
    ".go": "go",
    ".rs": "rust",
    ".cpp": "cpp",
    ".c": "c",
    ".h": "c",
    ".md": "markdown",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".json": "json",
    ".xml": "xml",
}

SYMBOL_PATTERNS: dict[str, re.Pattern[str]] = {
    "csharp": re.compile(r"^\s*(?:public|private|protected|internal|static|async|virtual|override|\s)*(?:class|interface|struct|record|enum|[\w<>\[\]?]+)\s+([A-Za-z_]\w*)\s*(?:\(|:|<|\{)"),
    "typescript": re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function|class|interface|type|const)\s+([A-Za-z_$]\w*)"),
    "javascript": re.compile(r"^\s*(?:export\s+)?(?:async\s+)?(?:function|class|const)\s+([A-Za-z_$]\w*)"),
    "java": re.compile(r"^\s*(?:public|private|protected|static|final|\s)*(?:class|interface|enum|[\w<>]+)\s+([A-Za-z_]\w*)\s*(?:\(|extends|implements|\{)"),
    "go": re.compile(r"^\s*(?:func\s+(?:\([^)]+\)\s*)?|type\s+)([A-Za-z_]\w*)"),
}


@dataclass(slots=True)
class CodeChunk:
    path: str
    language: str
    symbol: str
    start_line: int
    end_line: int
    content: str
    blob_sha: str = ""
    calls: list[str] = field(default_factory=list)


def detect_language(path: str) -> str:
    return EXT_LANGUAGE.get(Path(path).suffix.lower(), "text")


def _extract_calls(snippet: str) -> list[str]:
    found = re.findall(r"\b([A-Za-z_][A-Za-z0-9_]{2,})\s*\(", snippet)
    keywords = {"if", "for", "while", "switch", "catch", "return", "sizeof", "typeof", "nameof", "def", "class", "function"}
    uniq: list[str] = []
    seen: set[str] = set()
    for name in found:
        if name not in keywords and name not in seen:
            seen.add(name)
            uniq.append(name)
    return uniq[:25]


def _chunk_python(path: str, content: str, blob_sha: str) -> list[CodeChunk]:
    lines = content.splitlines()
    try:
        tree = ast.parse(content)
    except SyntaxError:
        return _chunk_fixed_window(path, "python", content, blob_sha)

    chunks: list[CodeChunk] = []
    for node in ast.walk(tree):
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            start = getattr(node, "lineno", 1)
            end = getattr(node, "end_lineno", start)
            snippet = "\n".join(lines[start - 1 : end])
            if snippet.strip():
                chunks.append(
                    CodeChunk(
                        path=path,
                        language="python",
                        symbol=node.name,
                        start_line=start,
                        end_line=end,
                        content=snippet,
                        blob_sha=blob_sha,
                        calls=_extract_calls(snippet),
                    )
                )
    return chunks or _chunk_fixed_window(path, "python", content, blob_sha)


def _chunk_markdown(path: str, content: str, blob_sha: str) -> list[CodeChunk]:
    lines = content.splitlines()
    chunks: list[CodeChunk] = []
    cur_heading = Path(path).stem
    cur_start = 1
    buf: list[str] = []
    for idx, line in enumerate(lines, start=1):
        if line.startswith("#") and buf:
            chunks.append(
                CodeChunk(
                    path=path,
                    language="markdown",
                    symbol=cur_heading,
                    start_line=cur_start,
                    end_line=idx - 1,
                    content="\n".join(buf),
                    blob_sha=blob_sha,
                )
            )
            cur_heading = line.lstrip("#").strip() or cur_heading
            cur_start = idx
            buf = [line]
        else:
            if line.startswith("#"):
                cur_heading = line.lstrip("#").strip() or cur_heading
            buf.append(line)
    if buf:
        chunks.append(
            CodeChunk(
                path=path,
                language="markdown",
                symbol=cur_heading,
                start_line=cur_start,
                end_line=len(lines),
                content="\n".join(buf),
                blob_sha=blob_sha,
            )
        )
    return chunks


def _chunk_fixed_window(path: str, language: str, content: str, blob_sha: str, window: int = 80, overlap: int = 15) -> list[CodeChunk]:
    lines = content.splitlines()
    if not lines:
        return []
    chunks: list[CodeChunk] = []
    start = 0
    pat = SYMBOL_PATTERNS.get(language)
    while start < len(lines):
        end = min(len(lines), start + window)
        snippet = "\n".join(lines[start:end])
        symbol = Path(path).stem
        if pat:
            for ln in lines[start:end]:
                m = pat.match(ln)
                if m:
                    symbol = m.group(1)
                    break
        chunks.append(
            CodeChunk(
                path=path,
                language=language,
                symbol=symbol,
                start_line=start + 1,
                end_line=end,
                content=snippet,
                blob_sha=blob_sha,
                calls=_extract_calls(snippet),
            )
        )
        if end >= len(lines):
            break
        start = max(start + 1, end - overlap)
    return chunks


def chunk_file(path: str, content: str, blob_sha: str = "") -> list[CodeChunk]:
    lang = detect_language(path)
    if lang == "python":
        return _chunk_python(path, content, blob_sha)
    if lang == "markdown":
        return _chunk_markdown(path, content, blob_sha)
    return _chunk_fixed_window(path, lang, content, blob_sha)
