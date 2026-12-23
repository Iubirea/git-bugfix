"""Skill importer (directory / .zip / single .md) with zip-slip & size guards (Section 12.8)."""

from __future__ import annotations

import io
import zipfile
from pathlib import Path

from harness.skills.loader import sanitize_skill_entry_name

MAX_IMPORT_BYTES = 10 * 1024 * 1024
MAX_IMPORT_FILES = 200
TEXT_EXTENSIONS = frozenset({".md", ".txt", ".yaml", ".yml", ".json", ".py", ".ts", ".cs", ".xml", ".sh", ".ps1"})


class SkillImportError(ValueError):
    pass


def import_skill_bytes(
    filename: str,
    data: bytes,
    target_root: Path,
    *,
    overwrite: bool = True,
) -> Path:
    """Import a .md or .zip skill package safely into target_root."""
    if len(data) == 0:
        raise SkillImportError("Empty skill upload.")
    if len(data) > MAX_IMPORT_BYTES:
        raise SkillImportError(f"Skill upload exceeds 10 MB limit ({len(data)} bytes).")

    target_root.mkdir(parents=True, exist_ok=True)
    root_real = target_root.resolve()
    lower = filename.lower()

    if lower.endswith(".md"):
        name = sanitize_skill_entry_name(Path(filename).stem)
        dest = (root_real / f"{name}.md").resolve()
        if not dest.is_relative_to(root_real):
            raise SkillImportError("Invalid skill filename.")
        if dest.exists() and not overwrite:
            raise SkillImportError(f"Skill already exists: {name}")
        dest.write_bytes(data)
        return dest

    if lower.endswith(".zip"):
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            infos = [i for i in zf.infolist() if not i.is_dir()]
            if len(infos) > MAX_IMPORT_FILES:
                raise SkillImportError(f"Zip contains too many files ({len(infos)} > {MAX_IMPORT_FILES}).")
            total_uncompressed = sum(i.file_size for i in infos)
            if total_uncompressed > MAX_IMPORT_BYTES:
                raise SkillImportError("Zip uncompressed size exceeds 10 MB limit.")

            skill_name = sanitize_skill_entry_name(Path(filename).stem)
            dest_dir = (root_real / skill_name).resolve()
            if not dest_dir.is_relative_to(root_real):
                raise SkillImportError("Invalid zip skill name.")

            for info in infos:
                member_path = Path(info.filename)
                if member_path.is_absolute() or ".." in member_path.parts:
                    raise SkillImportError(f"Zip-slip path traversal detected: {info.filename}")
                if member_path.suffix.lower() and member_path.suffix.lower() not in TEXT_EXTENSIONS:
                    raise SkillImportError(f"Unsupported non-text file in skill zip: {info.filename}")

            dest_dir.mkdir(parents=True, exist_ok=True)
            for info in infos:
                out_path = (dest_dir / info.filename).resolve()
                if not out_path.is_relative_to(dest_dir):
                    raise SkillImportError(f"Zip-slip escape detected: {info.filename}")
                out_path.parent.mkdir(parents=True, exist_ok=True)
                out_path.write_bytes(zf.read(info))
            return dest_dir

    raise SkillImportError("Only .md and .zip skill uploads are supported.")
