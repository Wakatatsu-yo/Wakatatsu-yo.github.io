"""Keep public MP4 attachments in sync with the explicitly selected films."""
import concurrent.futures as cf
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone

REPO = 'Wakatatsu-yo/Wakatatsu-yo.github.io'
BASE = f'repos/{REPO}/releases/'
TAG = 'annual-films-1080p'
PUBLIC = 499875345
DRAFT = 499840082
INDEX = 'screening-fullhd-v1.json'
INDEX_SHA = '39f747fcd55407cfe1f593291c935996a42c7623d524e4def10402ba9ccd034f'
PREMIERE = datetime.fromisoformat('2027-01-01T00:00:00+08:00')
# Only files that match these exact sizes and hashes are managed.
ORIGINALS = {
    2021: (389081256, 'fbce7794051c21c6614c8108e2d4055b73fa600988563449636534e00f8f7ee7'),
    2022: (332071720, 'ae69c8aa7ecf7c344989c0d17ee3b929023e3ed2cbf61d3023d0f298da69b4b0'),
    2023: (356361942, 'a61cfdef1e9511082b682e06802bc022a6b5d07eed105e098e0a5d8d0bfd2cc6'),
    2024: (827477730, 'dce971f2ccfed7d65b38f5ef8d7a944cb7a8b0fab3a0051b5abc2cf794fa23f7'),
    2025: (897466038, 'aa9cfa15fe11beeaf0d395e1ee08777726391d1f38f112f4294dc0633d363ed1'),
    2026: (708397961, 'c8c339c30b29c7570f17e0d29794c21b4b2ea7b6e91e078f332a971d6a0d234b'),
}


def api(path):
    return json.loads(subprocess.check_output(['gh', 'api', path]))


def verify_head():
    if os.environ['GITHUB_SHA'] != api('repos/' + REPO + '/git/ref/heads/main')['object']['sha']:
        raise RuntimeError('Refusing to update film visibility from an outdated deployment')


def release_files(rid, tag, draft):
    release = api(BASE + str(rid))
    if (release['id'], release['tag_name'], release['draft']) != (rid, tag, draft):
        raise RuntimeError('Unexpected release')
    return {a['name']: a for a in release['assets']}


def verify(asset, size, sha):
    if (asset['state'] != 'uploaded' or asset['size'] != size or
            asset.get('digest') != 'sha256:' + sha):
        raise RuntimeError('Unrecognized or incomplete asset: ' + asset['name'])


def retrieve(asset, folder):
    dest = folder / asset['name']
    for n in range(4):
        with dest.open('wb') as out:
            job = subprocess.run(['gh', 'api', '-H', 'Accept: application/octet-stream',
                                  BASE + 'assets/' + str(asset['id'])], stdout=out)
        if (not job.returncode and dest.stat().st_size == asset['size'] and
                'sha256:' + hashlib.sha256(dest.read_bytes()).hexdigest() == asset['digest']):
            return dest
        time.sleep(2 ** n)
    raise RuntimeError('Download failed for ' + asset['name'])


def archive(folder):
    parts = release_files(DRAFT, 'screening-room-fhd-v1', True)
    verify(parts[INDEX], 21017, INDEX_SHA)
    index = json.loads(retrieve(parts[INDEX], folder).read_bytes())
    records = {row['year']: row for row in index['films']}
    for year, (size, sha) in ORIGINALS.items():
        rec = records[year]
        if rec['size'] != size or (year != 2026 and (rec['sha'] != sha or 'lock' in rec)):
            raise RuntimeError('Original and archive do not match')
        for p in rec['parts']:
            verify(parts[p['name']], p['size'], p['sha'])
    return records, parts


def restore(year, target, rec, parts, site):
    # Work entirely outside the Pages artifact.
    folder = target.parent
    with cf.ThreadPoolExecutor(max_workers=4) as pool:
        paths = list(pool.map(lambda p: retrieve(parts[p['name']], folder), rec['parts']))
    staging = target if year != 2026 else folder / 'premiere.bin'
    digest = hashlib.sha256()
    with staging.open('xb') as dest:
        for path in paths:
            data = path.read_bytes()
            digest.update(data)
            dest.write(data)
            path.unlink()
    if digest.hexdigest() != rec['sha']:
        raise RuntimeError('Archive reassembly failed')
    if year == 2026:
        # Publishing requires both the release date and the real time beacon.
        subprocess.run(['node', str(Path(__file__).with_name('premiere.mjs')),
                        str(site / 'films/unseal.js'), str(staging), str(target)],
                       input=json.dumps(rec['lock']).encode(), check=True,
                       env={'PATH': os.environ['PATH']}, timeout=180)
    size, sha = ORIGINALS[year]
    with target.open('rb') as source:
        digest = hashlib.sha256()
        while block := source.read(1048576):
            digest.update(block)
    if target.stat().st_size != size or digest.hexdigest() != sha:
        raise RuntimeError('Corrupt original')
    verify_head()
    subprocess.run(['gh', 'release', 'upload', TAG, str(target), '--repo', REPO], check=True)
    verify(release_files(PUBLIC, TAG, False)[target.name], size, sha)
    print('Verified original', year)


def changes(assets, shown, now):
    add, remove = [], []
    for year, expected in ORIGINALS.items():
        name = f'{year}-1080p.mp4'
        present = name in assets
        if present:
            verify(assets[name], *expected)
            if year == 2026 and now < PREMIERE:
                raise RuntimeError('Unexpected early premiere file')
            if year not in shown:
                remove.append(year)
        elif year in shown and (year != 2026 or now >= PREMIERE):
            add.append(year)
    return add, remove


def sync(site, selection):
    if os.environ['GITHUB_REPOSITORY'].lower() != REPO.lower() or os.environ['GITHUB_REF'] != 'refs/heads/main':
        raise RuntimeError('Unexpected repository or branch')
    program = site / 'films/program.json'
    films = json.loads(program.read_bytes()) if program.is_file() else []
    shown = json.loads(selection.read_bytes())
    if (not isinstance(shown, list) or shown != sorted(set(shown)) or
            any(type(y) is not int or y not in ORIGINALS for y in shown) or
            shown != [f['year'] for f in films] or bool(shown) != program.is_file()):
        raise RuntimeError('Explicit selection does not match site')
    for film in films:
        y = film['year']
        if y == 2026:
            if 'full' in film or datetime.fromisoformat(film['lock']['date']) != PREMIERE:
                raise RuntimeError('Incorrect premiere configuration')
        elif film.get('full') != f'https://github.com/{REPO}/releases/download/{TAG}/{y}-1080p.mp4':
            raise RuntimeError('Unexpected playback source')
    now = datetime.now(timezone.utc)
    assets = release_files(PUBLIC, TAG, False)
    add, remove = changes(assets, shown, now)
    if add or remove:
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            records, parts = archive(folder)
            for year in remove:
                # An explicit Studio hide removes only the matching playback copy.
                verify_head()
                aid = assets[f'{year}-1080p.mp4']['id']
                subprocess.run(['gh', 'api', '-X', 'DELETE', BASE + 'assets/' + str(aid)], check=True)
                print('Removed playback copy', year)
            for year in add:
                restore(year, folder / f'{year}-1080p.mp4', records[year], parts, site)
        if changes(release_files(PUBLIC, TAG, False), shown, now) != ([], []):
            raise RuntimeError('Release and site are out of sync')
    if 2026 in shown and now >= PREMIERE:
        # Keep the build-time HTML locked. The player checks this after unsealing.
        premiere = next(f for f in films if f['year'] == 2026)
        premiere['full'] = f'https://github.com/{REPO}/releases/download/{TAG}/2026-1080p.mp4'
        program.write_text(json.dumps(films, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
    print('Playback copies verified for the current programme')


if __name__ == '__main__':
    sync(Path(sys.argv[1]), Path(__file__).with_name('screenings.json'))
