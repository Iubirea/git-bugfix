"""Defect table (CSV / XLSX) & attachment importer (replaces xlsx.js / folder.js)."""

from __future__ import annotations

import csv
import io
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import openpyxl

DEFAULT_COLUMN_ALIASES: dict[str, tuple[str, ...]] = {
    "external_id": (
        "bug序号",
        "缺陷编号",
        "缺陷序号",
        "bug编号",
        "问题编号",
        "工单号",
        "编号",
        "序号",
        "bug_id",
        "bugid",
        "issueid",
        "id",
        "单号",
        "key",
    ),
    "title": (
        "缺陷概述",
        "缺陷标题",
        "bug概述",
        "问题概述",
        "标题",
        "问题标题",
        "概述",
        "摘要",
        "主题",
        "缺陷名称",
        "title",
        "summary",
        "subject",
    ),
    "analysis": (
        "详细描述",
        "缺陷描述",
        "问题描述",
        "缺陷分析",
        "原因分析",
        "故障描述",
        "问题详情",
        "详情",
        "复现步骤",
        "分析",
        "描述",
        "detail",
        "analysis",
        "description",
        "repro",
    ),
    "tags": ("问题标签", "标签", "模块", "分类", "tags", "label", "module", "category"),
    "note": ("注释汇总", "注释信息", "注释", "备注", "补充", "处理说明", "说明", "note", "comment", "remark"),
    "url": ("缺陷链接", "缺陷地址", "链接", "地址", "url", "link"),
    "attachment_dir": ("附件目录", "附件路径", "附件文件夹", "附件根目录", "attachmentdir", "attachmentfolder"),
    "attachment_list": ("附件清单", "附件列表", "附件名称", "附件文件", "附件名", "attachmentlist", "attachmentfiles"),
    "preview": ("首图预览", "预览图", "缩略图", "首图", "preview", "thumbnail"),
}


@dataclass(slots=True)
class ImportedDefectRow:
    external_id: str
    title: str
    analysis: str = ""
    tags: str = ""
    note: str = ""
    url: str = ""
    order_no: int = 0
    attachment_paths: list[Path] = field(default_factory=list)


def _normalize_header(text: str) -> str:
    return "".join(text.strip().lower().split())


def _cell_text(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, bool):
        return str(val)
    if isinstance(val, float) and val.is_integer():
        return str(int(val))
    return str(val).strip()


def _match_column(headers: list[str], aliases: tuple[str, ...], excluded: set[int] | None = None) -> int | None:
    skip = excluded or set()
    normalized = [_normalize_header(h) for h in headers]
    for alias in aliases:
        a = _normalize_header(alias)
        for idx, col in enumerate(normalized):
            if idx in skip or not col:
                continue
            if col == a:
                return idx
    for alias in aliases:
        a = _normalize_header(alias)
        if len(a) < 2:
            continue
        for idx, col in enumerate(normalized):
            if idx in skip or not col:
                continue
            if a in col:
                return idx
    return None


def _build_index_map(headers: list[str]) -> dict[str, int | None]:
    idx_map: dict[str, int | None] = {}
    used: set[int] = set()
    for field_name, aliases in DEFAULT_COLUMN_ALIASES.items():
        matched = _match_column(headers, aliases, used)
        idx_map[field_name] = matched
        if matched is not None:
            used.add(matched)
    return idx_map


def _find_header_row(rows: list[list[Any]]) -> int:
    limit = min(len(rows), 10)
    for idx in range(limit):
        headers = [_cell_text(c) for c in rows[idx]]
        idx_map = _build_index_map(headers)
        if idx_map.get("title") is not None or idx_map.get("external_id") is not None or idx_map.get("analysis") is not None:
            return idx
    return 0


def _compose_analysis(detail: str, attachment_dir: str, attachment_list: str, preview: str) -> str:
    lines: list[str] = []
    if detail:
        lines.append(detail)
    if attachment_dir:
        lines.append(f"附件目录：{attachment_dir}")
    if attachment_list:
        names = [line.strip() for line in attachment_list.splitlines() if line.strip()]
        if names:
            lines.append(f"附件清单：{'、'.join(names)}")
    if preview:
        lines.append(f"首图预览：{preview}")
    return "\n".join(lines)


def _rows_to_defects(headers: list[str], raw_rows: list[list[Any]]) -> list[ImportedDefectRow]:
    idx_map = _build_index_map(headers)
    defects: list[ImportedDefectRow] = []
    for order, row in enumerate(raw_rows, start=1):
        def _cell(field_name: str) -> str:
            idx = idx_map.get(field_name)
            if idx is None or idx >= len(row) or row[idx] is None:
                return ""
            return _cell_text(row[idx])

        title = _cell("title")
        ext_id = _cell("external_id")
        analysis = _compose_analysis(
            _cell("analysis"),
            _cell("attachment_dir"),
            _cell("attachment_list"),
            _cell("preview"),
        )
        if not title and not ext_id and not analysis:
            continue
        if not title:
            title = analysis[:80] or ext_id
        defects.append(
            ImportedDefectRow(
                external_id=ext_id or f"DEF-{order:04d}",
                title=title,
                analysis=analysis,
                tags=_cell("tags"),
                note=_cell("note"),
                url=_cell("url"),
                order_no=order,
            )
        )
    return defects


def _decode_csv_bytes(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030", errors="replace")


def parse_csv_bytes(data: bytes) -> list[ImportedDefectRow]:
    text = _decode_csv_bytes(data)
    reader = csv.reader(io.StringIO(text))
    rows = list(reader)
    if not rows:
        return []
    header_idx = _find_header_row(rows)
    headers = [_cell_text(c) for c in rows[header_idx]]
    return _rows_to_defects(headers, rows[header_idx + 1 :])


def parse_xlsx_bytes(data: bytes) -> list[ImportedDefectRow]:
    wb = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    try:
        sheets = []
        if wb.active is not None:
            sheets.append(wb.active)
        for ws in wb.worksheets:
            if ws not in sheets:
                sheets.append(ws)
        for ws in sheets:
            rows = [list(r) for r in ws.iter_rows(values_only=True)]
            if not rows:
                continue
            header_idx = _find_header_row(rows)
            headers = [_cell_text(c) for c in rows[header_idx]]
            parsed = _rows_to_defects(headers, rows[header_idx + 1 :])
            if parsed:
                return parsed
        return []
    finally:
        wb.close()


def parse_defect_file(filename: str, data: bytes) -> list[ImportedDefectRow]:
    lower = filename.lower()
    if lower.endswith(".xlsx") or lower.endswith(".xlsm"):
        return parse_xlsx_bytes(data)
    return parse_csv_bytes(data)
