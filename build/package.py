from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
import json,hashlib,shutil
base=Path('desktop')
dist=Path('dist')
version=json.loads((base/'plugins/git-bugfix/.codex-plugin/plugin.json').read_text(encoding='utf8'))['version']
for folder,suffix in [(base,'Windows'),(base/'plugins/git-bugfix','Plugin')]:
 out=dist/f'Git-Bugfix-{version}-{suffix}.zip'
 with ZipFile(out,'w',ZIP_DEFLATED,compresslevel=9) as z:
  for f in sorted(folder.rglob('*')):
   if f.is_file() and "log" not in f.relative_to(folder).parts and f.suffix.lower()!=".log":z.write(f,f.relative_to(folder).as_posix())
 with ZipFile(out) as z:
  assert z.testzip()==None
  if suffix=='Windows':
   assert '.agents/plugins/marketplace.json' in z.namelist()
   z.extractall(f'build/最终 导入包-{version}')
  else:
   assert json.loads(z.read('plugin.json'))['name']=='git-bugfix'
   assert 'skills/bugfix/SKILL.md' in z.namelist()
   assert '.codex-plugin/plugin.json' in z.namelist()
  print(out,len(z.namelist()),out.stat().st_size,hashlib.sha256(out.read_bytes()).hexdigest())
shutil.copyfile(base/'00-新手图文教程.html',dist/'Git-Bugfix-新手图文教程.html')
