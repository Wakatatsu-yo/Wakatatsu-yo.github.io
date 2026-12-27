"""Only use the unpublished film library; never commit media in the Pages repository."""
import concurrent.futures as cf
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import time


def segment(movie, folder, ffmpeg='ffmpeg'):
    folder.mkdir()
    # Keep the same time base across 30/60 fps switches. Version the media URLs
    # so a cached initialization segment never interprets the new timestamps.
    subprocess.run([ffmpeg, '-nostdin', '-loglevel', 'error', '-i', str(movie.resolve()),
                    '-map', '0:v:0', '-map', '0:a:0', '-c', 'copy', '-map_metadata', '-1',
                    '-f', 'hls', '-hls_segment_type', 'fmp4', '-hls_playlist_type', 'vod',
                    '-hls_segment_options', 'video_track_timescale=60000',
                    '-hls_fmp4_init_filename', 'init60k.mp4',
                    '-hls_time', '4', '-hls_segment_filename', 'part%03d.m4s', 'index.m3u8'],
                   cwd=folder, check=True)


def boundaries(folder):
    times = []
    t = 0
    for line in (folder / 'index.m3u8').read_text().splitlines():
        if line.startswith('#EXTINF:'):
            t += float(line[8:].split(',')[0])
            times.append(t)
    return times


def rendition(folder, size, fps, times):
    lengths = [b - a for a, b in zip([0] + times, times)]
    sizes = [(folder / f'part{i:03}.m4s').stat().st_size for i in range(len(times))]
    peak = max(8 * n / dur for n, dur in zip(sizes, lengths) if dur >= 1)
    average = sum(sizes) * 8 / times[-1]
    init = (folder / 'init60k.mp4').read_bytes()
    start = init.index(b'avcC') + 5
    codec = init[start:start + 3].hex()
    return (f'#EXT-X-STREAM-INF:BANDWIDTH={int(peak + 1)},AVERAGE-BANDWIDTH={int(average)},'
            f'RESOLUTION={size},FRAME-RATE={fps}.000,CODECS="avc1.{codec},mp4a.40.2"\n'
            f'{folder.name}/index.m3u8\n')


def playlists(dest, year, ffmpeg='ffmpeg'):
    folder = dest / year
    folder.mkdir()
    hd, lite = folder / 'hd', folder / 'lite'
    segment(dest / (year + '.mp4'), hd, ffmpeg)
    segment(dest / (year + '-360.mp4'), lite, ffmpeg)
    a, b = boundaries(hd), boundaries(lite)
    if len(a) != len(b) or any(abs(x - y) > .04 for x, y in zip(a, b)):
        raise RuntimeError('Misaligned HLS renditions for ' + year)
    master = ('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n'
              + rendition(lite, '640x360', 30, b)
              + rendition(hd, '1280x720', 60, a))
    (folder / 'master.m3u8').write_text(master, encoding='ascii')
    # Cached pages use the original URL. Keep it usable with the new segment paths.
    (folder / 'index.m3u8').write_text(master, encoding='ascii')


def posters(cover, ffmpeg='ffmpeg'):
    for width, suffix in [(480, '-thumb.jpg'), (1280, '-poster.jpg')]:
        subprocess.run([ffmpeg, '-nostdin', '-loglevel', 'error', '-i', str(cover),
                        '-map_metadata', '-1', '-vf', f'scale={width}:-2:flags=lanczos',
                        '-frames:v', '1', '-q:v', '4', str(cover.with_name(cover.stem + suffix))],
                       check=True)


def main():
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
        if y != '2026':
            expected[y+'-360.mp4'] = f['liteSha']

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
    for film in films:
        year = str(film['year'])
        cover = dest / (year + '.jpg')
        posters(cover)
        cover.with_name(year + '-poster.jpg').replace(cover)
        movie = dest / film['media']
        if year != '2026':
            playlists(dest, year)
            (dest / (year + '-360.mp4')).unlink()
            movie.unlink()
        else:
            with movie.open('rb') as data:
                i = 0
                while block := data.read(1048576 + 28):
                    (dest / ('locked-%03d.bin'%i)).write_bytes(block)
                    i += 1
            movie.unlink()
    if sum(p.stat().st_size for p in root.rglob('*') if p.is_file()) >= 1000000000:
        raise RuntimeError('Site too large to publish')


if __name__ == '__main__':
    main()
