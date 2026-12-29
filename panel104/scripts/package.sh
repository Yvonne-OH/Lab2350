#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
python3 - <<'PY'
import zipfile,pathlib,hashlib
root=pathlib.Path('.')
files=[f for f in sorted(root.rglob('*')) if f.is_file() and 'build' not in f.parts and f.name not in ('SHA256SUMS','.DS_Store') and f.suffix not in ('.map','.elf','.pyc') and str(f)!='firmware/native/build.log']
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
pathlib.Path('SHA256SUMS').write_text(''.join(f'{sha(f)}  {f}\n' for f in files))
with zipfile.ZipFile('../Lab2350-panel104-HOLD.zip','w',zipfile.ZIP_DEFLATED) as z:
    for f in files+[pathlib.Path('SHA256SUMS')]:z.write(f,'panel104/'+str(f))
print(len(files),'files checked')
PY
shasum -a 256 ../Lab2350-panel104-HOLD.zip
