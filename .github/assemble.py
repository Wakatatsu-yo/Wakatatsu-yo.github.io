"""Only use the unpublished film library; never commit media in the Pages repository."""
import concurrent.futures as cf
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time

root = Path(sys.argv[1])
program = root / 'films/program.json'
if not program.exists():
    sys.exit(0)
films = json.loads(program.read_text(encoding='utf8'))
repo = 'Wakatatsu-yo/Wakatatsu-yo.github.io'
assert os.environ['GITHUB_REPOSITORY'].lower() == repo.lower()
base = 'repos/' + repo + '/releases/'
release = json.loads(subprocess.check_output(['gh','api',base+'499494591']))
assert release['draft'] and release['tag_name'] == 'screening-room-assets-v1'
files = {a['name']:a for a in release['assets'] if a['state']=='uploaded'}
dest = root / 'films/media'
dest.mkdir(exist_ok=False)
work = Path(os.environ['RUNNER_TEMP']) / 'film-parts'
work.mkdir(exist_ok=True)
expected = {}
for f in films:
    y = str(f['year'])
    assert y in {str(i) for i in range(2021,2027)}
    assert f['media'] == y + ('.bin' if y=='2026' else '.mp4')
    expected[y+'.jpg'] = f['coverSha']
    expected[f['media']] = f['sha']

def download(name):
    a = files[name]
    part = work / name
    for retry in range(4):
        with part.open('wb') as out:
            p = subprocess.run(['gh','api','-H','Accept: application/octet-stream',base+'assets/'+str(a['id'])],stdout=out)
        if p.returncode == 0 and part.stat().st_size == a['size']:
            return
        time.sleep(2**retry)
    raise RuntimeError(name+' could not be retrieved')

def parts(name):
    if name in files:
        return [name]
    pieces = sorted(n for n in files if n.startswith(name+'.p'))
    assert pieces and pieces == [name+'.p%02d'%i for i in range(len(pieces))],name
    return pieces

plan = {name:parts(name) for name in expected}
with cf.ThreadPoolExecutor(max_workers=5) as pool:
    list(pool.map(download, [p for pieces in plan.values() for p in pieces]))
for name,pieces in plan.items():
    digest = hashlib.sha256()
    with (dest / name).open('wb') as out:
        for p in pieces:
            with (work / p).open('rb') as part:
                while data := part.read(1048576):
                    digest.update(data)
                    out.write(data)
    if digest.hexdigest() != expected[name]:
        raise RuntimeError('Checksum mismatch for '+name)
    print('Verified',name)
if sum(p.stat().st_size for p in root.rglob('*') if p.is_file()) >= 1000000000:
    raise RuntimeError('Site too large to publish')
