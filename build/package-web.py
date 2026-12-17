"""Build the browser app with only its local runner and vendored browser assets."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
web = root / 'web'
core = root / 'desktop/plugins/git-bugfix'
scripts = core / 'skills/bugfix/scripts'
out = root / 'dist/Git-Bugfix-Web-Windows.zip'
out.parent.mkdir(exist_ok=True)
with ZipFile(out, 'w', ZIP_DEFLATED, compresslevel=9) as archive:
    for file in sorted(web.iterdir()):
        if file.is_file() and file.suffix in {'.cmd', '.mjs', '.js', '.html', '.css', '.txt'}:
            archive.write(file, file.name)
    archive.write(root / 'desktop/示例缺陷.csv', '示例缺陷.csv')
    for file in [core / 'LICENSE', core / 'assets/icon.svg', *sorted(scripts.rglob('*'))]:
        if file.is_file() and 'log' not in file.relative_to(core).parts and file.suffix.lower() != '.log' and file.name != 'index.html':
            archive.write(file, 'runtime/' + file.relative_to(core).as_posix())
with ZipFile(out) as archive:
    assert archive.testzip() is None
    assert {'启动网页版.cmd', 'index.html', 'runtime/skills/bugfix/scripts/bugfix.mjs'} <= set(archive.namelist())
    assert not any(name.endswith(('install.mjs', 'plugin.json', 'SKILL.md')) for name in archive.namelist())
    print(out, len(archive.namelist()), 'files')
