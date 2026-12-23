"""Unit tests for defect spreadsheet (CSV/XLSX) importer."""

from __future__ import annotations

import io

import openpyxl

from harness.ingest.importer import parse_defect_file


def _workbook_bytes(sheets: list[tuple[str, list[list[object]]]], active_index: int = 0) -> bytes:
    wb = openpyxl.Workbook()
    first_title, first_rows = sheets[0]
    ws = wb.active
    assert ws is not None
    ws.title = first_title
    for row in first_rows:
        ws.append(row)
    for title, rows in sheets[1:]:
        extra = wb.create_sheet(title=title)
        for row in rows:
            extra.append(row)
    wb.active = active_index
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def test_parse_xlsx_with_bug_seq_and_overview_headers() -> None:
    data = _workbook_bytes(
        [
            (
                "缺陷列表",
                [
                    [
                        "Bug序号",
                        "所属项目",
                        "测试计划",
                        "缺陷概述",
                        "详细描述",
                        "严重程度",
                        "缺陷状态",
                        "问题标签",
                        "附件清单",
                        "附件目录",
                        "注释汇总",
                    ],
                    [
                        "523",
                        "湖南版（2025）",
                        "plan-1",
                        "湖南10>24清单计价投标报表节点：单位工程汇总表需要没有按照递增顺序展示",
                        "",
                        "一般",
                        "打开",
                        "报表",
                        "",
                        "",
                        "待核实",
                    ],
                ],
            ),
            ("统计汇总", [["统计维度", "分类项", "缺陷数"], ["严重程度", "一般", 1]]),
        ],
        active_index=1,  # Even if saved with summary sheet active, should fall back to defect sheet
    )

    rows = parse_defect_file("缺陷列表.xlsx", data)
    assert len(rows) == 1
    assert rows[0].external_id == "523"
    assert rows[0].title == "湖南10>24清单计价投标报表节点：单位工程汇总表需要没有按照递增顺序展示"
    assert rows[0].analysis == ""
    assert rows[0].tags == "报表"
    assert rows[0].note == "待核实"


def test_parse_csv_gb18030_and_numeric_xlsx_id() -> None:
    csv_bytes = "序号,缺陷概述,详细描述\n101,总价计算错误,为空时应返回0\n".encode("gb18030")
    csv_rows = parse_defect_file("defects.csv", csv_bytes)
    assert len(csv_rows) == 1
    assert csv_rows[0].external_id == "101"
    assert csv_rows[0].title == "总价计算错误"
    assert csv_rows[0].analysis == "为空时应返回0"

    xlsx_bytes = _workbook_bytes([("Sheet1", [["Bug序号", "缺陷概述"], [523.0, "排序异常"]])])
    xlsx_rows = parse_defect_file("bugs.xlsx", xlsx_bytes)
    assert len(xlsx_rows) == 1
    assert xlsx_rows[0].external_id == "523"
