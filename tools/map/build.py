# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "scipy", "pyproj", "pillow"]
# ///
"""Turns the raw data into the game's map: public/map/bigsur/{map.json,road.bin,far.bin,tiles/}.

  uv run tools/map/build.py [--check DIR]    --check also writes pictures of the road over the aerials

Game axes: x = east, y = up, z = south, in meters from ORIGIN. Heights are above sea level datum.
"""
import json, shutil, sys
from pathlib import Path
import numpy as np
from pyproj import Transformer
from scipy import ndimage
from scipy.interpolate import PchipInterpolator, make_smoothing_spline
from scipy.spatial import cKDTree

ROOT = Path(__file__).resolve().parents[2]
RAW, OUT = ROOT / "assets-src" / "raw", ROOT / "public" / "map" / "bigsur"
W, S, E, N = 596800, 4020500, 601400, 4027500  # must match BOUNDS in fetch.py
TILE, NX, NZ = 256, 17, 27
COL0, ROW0 = 240, 44  # crop of the 1 m grid that becomes the map
ORIGIN = (W + 1700, N - 3500)
NEAR_STEP, FAR_STEP = 2, 8
DETAIL_RADIUS = 520  # tiles this close to the road get 2 m detail
SEA = 1.0

ROUTE = [552156208, 121666418, 121666414, 120270844, 120270833, 120271130, 120271129]  # OSM ways, south to north
Z_SOUTH, Z_NORTH = 6500, 560  # where to start and stop, in rows from the north edge
# Real dimensions, for the placeholder models. arch = length of the main span.
BRIDGES = {
    121666418: dict(name="Little Sur River Bridge", kind="girder", arch=0),
    120270844: dict(name="Bixby Creek Bridge", kind="arch", arch=98),
    120271130: dict(name="Rocky Creek Bridge", kind="arch", arch=73),
}
HALF, HALF_BRIDGE = 4.3, 3.75  # paved half width; the real bridges are narrower than the road


def smooth(a, sigma):
    return ndimage.gaussian_filter1d(a, sigma, mode="nearest")


def sample(dem, x, y):
    """Heights at map columns x and rows y (1 m cells, value at the cell center)."""
    return ndimage.map_coordinates(dem, [y - 0.5, x - 0.5], order=1, mode="nearest")


def resample(p, step=1.0):
    d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    s = np.arange(0, d[-1], step)
    return np.c_[np.interp(s, d, p[:, 0]), np.interp(s, d, p[:, 1])], d


def frame(p):
    t = np.gradient(p, axis=0)
    t /= np.linalg.norm(t, axis=1)[:, None]
    return t, np.c_[-t[:, 1], t[:, 0]]  # direction of travel, and its right (rows grow southward)


def load_route():
    ways = {e["id"]: e for e in json.loads((RAW / "osm.json").read_text())["elements"]}
    to_utm = Transformer.from_crs(4326, 26910, always_xy=True)
    pts, spans = [], []
    for wid in ROUTE:
        g = ways[wid]["geometry"]
        x, y = to_utm.transform([q["lon"] for q in g], [q["lat"] for q in g])
        p = np.c_[np.array(x) - W, N - np.array(y)]
        if wid in BRIDGES: spans.append((wid, p[0], p[-1]))
        pts.append(p if not pts else p[1:])
    p = np.concatenate(pts)
    p, _ = resample(p)
    # Clip to the map; the route is monotonic enough in northing to use the last/first crossing.
    start = np.where(p[:, 1] > Z_SOUTH)[0].max() + 1
    stop = np.where((p[:, 1] < Z_NORTH) & (np.arange(len(p)) > start))[0].min()
    return p[start:stop], spans


def smooth_line(p, lam):
    """Turns straight map segments into a flowing curve."""
    q = p[::10]
    s = np.arange(len(q)) * 10.0
    t = np.arange(0, s[-1], 1.0)
    out = np.c_[[make_smoothing_spline(s, q[:, i], lam=lam)(t) for i in (0, 1)]].T
    return resample(out)[0]


def center_on_road(dem, p, bridge):
    """Shifts the line sideways onto the flat strip the real road makes in the terrain."""
    _, right = frame(p)
    offs = np.arange(-11, 11.01, 0.5)
    prof = np.stack([sample(dem, p[:, 0] + right[:, 0] * o, p[:, 1] + right[:, 1] * o) for o in offs], 1)
    prof -= prof[:, len(offs) // 2][:, None]
    prof = ndimage.gaussian_filter1d(prof, 5, axis=0)
    shifts = np.arange(-6, 6.01, 0.5)
    cost = []
    for sh in shifts:
        m = np.abs(offs - sh) <= 3.6
        x = offs[m] - sh
        A = np.c_[x, np.ones_like(x)]
        r = prof[:, m] - prof[:, m] @ np.linalg.pinv(A).T @ A.T
        cost.append(np.sqrt((r**2).mean(1)) + 0.004 * abs(sh))
    cost = np.array(cost).T
    cost[bridge] = 0.004 * np.abs(shifts)
    cost = ndimage.gaussian_filter1d(cost, 8, axis=0)
    # Best path along the road that never jumps sideways.
    best, back = cost[0].copy(), np.zeros(cost.shape, int)
    move = 0.25 * np.abs(shifts[:, None] - shifts[None])
    for i in range(1, len(cost)):
        t = best[None] + move
        back[i] = t.argmin(1)
        best = t.min(1) + cost[i]
    k = np.zeros(len(cost), int)
    k[-1] = best.argmin()
    for i in range(len(cost) - 1, 0, -1): k[i - 1] = back[i, k[i]]
    sh = smooth(shifts[k], 12)
    return p + right * sh[:, None], sh


def bridge_ranges(p, spans):
    tree = cKDTree(p)
    return [(wid, *sorted(int(tree.query(q)[1]) for q in (a, b))) for wid, a, b in spans]


def grow_to_gorge(ground, bridges, reach=60, limit=0.10):
    """Moves each bridge end out to where the ground really starts to fall away. The map data is often short."""
    steep = np.abs(np.gradient(smooth(ground, 1.5))) > limit
    out = []
    for wid, a, b in bridges:
        before, after = np.where(steep[a - reach:a])[0], np.where(steep[b:b + reach])[0]
        out.append((wid, a - reach + before.min() - 3 if len(before) else a, b + after.max() + 3 if len(after) else b))
    return out


def build_road(dem):
    p, spans = load_route()
    p = smooth_line(p, 60)
    mask = lambda pad: np.any([(np.arange(len(p)) >= a - pad) & (np.arange(len(p)) <= b + pad) for _, a, b in bridge_ranges(p, spans)], 0)
    p, shift = center_on_road(dem, p, mask(6))
    p = smooth_line(p, 60)
    bridges = bridge_ranges(p, spans)
    _, right = frame(p)
    offs = np.arange(-3, 3.01, 0.5)
    prof = np.stack([sample(dem, p[:, 0] + right[:, 0] * o, p[:, 1] + right[:, 1] * o) for o in offs], 1)
    s = np.arange(len(p))
    raw = np.median(prof, 1)
    bridges = grow_to_gorge(raw, bridges)
    off = np.any([(s >= a - 4) & (s <= b + 4) for _, a, b in bridges], 0)  # terrain says nothing about the deck here
    z = raw.copy()
    bank = ((prof - prof.mean(1)[:, None]) @ offs) / (offs @ offs)
    z[off] = PchipInterpolator(s[~off], smooth(raw, 6)[~off])(s[off])
    bank[off] = np.interp(s[off], s[~off], smooth(bank, 6)[~off])
    z, bank = smooth(z, 9), np.clip(smooth(bank, 14), -0.09, 0.09)
    half = np.full(len(p), HALF)
    for _, a, b in bridges: half[a:b + 1] = HALF_BRIDGE
    half = smooth(half, 6)

    d1 = np.gradient(p, axis=0); d2 = np.gradient(d1, axis=0)
    curv = np.abs(d1[:, 0] * d2[:, 1] - d1[:, 1] * d2[:, 0])
    err = np.abs(z - raw)[~off]
    grade = np.abs(np.gradient(z))
    print(f"road: {len(p)} m, sideways correction median {np.median(np.abs(shift)):.1f} m, max {np.abs(shift).max():.1f} m")
    print(f"  height vs terrain: median {np.median(err)*100:.0f} cm, 99% {np.percentile(err, 99)*100:.0f} cm, max {err.max():.2f} m")
    print(f"  steepest {grade.max():.1%}, tightest corner {1/curv.max():.0f} m, height {z.min():.0f}..{z.max():.0f} m, bank up to {np.abs(bank).max():.1%}")
    print(f"  sharpest crest: {1/np.abs(np.gradient(np.gradient(z))).max():.0f} m vertical radius")
    for wid, a, b in bridges:
        print(f"  {BRIDGES[wid]['name']}: {b-a} m long, up to {(z[a:b]-raw[a:b]).max():.0f} m above ground")
    return p, z, bank, half, bridges


def sink_sea(dem):
    """The survey stores the sea as a flat lid at about 1 m. Slope it down so the water plane covers it."""
    hole = np.isnan(dem)
    dem = np.where(hole, 0, dem)
    flat = ndimage.maximum_filter(dem, 9) - ndimage.minimum_filter(dem, 9) < 0.35
    water = hole | (flat & (dem < 1.8))
    label, n = ndimage.label(water)
    sizes = np.bincount(label.ravel()); sizes[0] = 0
    sea = label == sizes.argmax()  # only the connected ocean, not river pools
    dist = ndimage.distance_transform_edt(sea[::4, ::4]) * 4
    depth = ndimage.zoom(dist, 4, order=1)[: dem.shape[0], : dem.shape[1]]
    return np.where(sea, np.minimum(dem, SEA) - np.minimum(depth * 0.12, 12), dem)


def cut_road(dem, p, z, bank, half, bridges):
    """Shapes the ground so it meets the road edge and never rises through the asphalt."""
    r = 45
    rows, cols = np.mgrid[0:dem.shape[0], 0:dem.shape[1]]
    near = np.zeros(dem.shape, bool)
    near[np.clip(p[:, 1].astype(int), 0, dem.shape[0] - 1), np.clip(p[:, 0].astype(int), 0, dem.shape[1] - 1)] = True
    near = ndimage.distance_transform_edt(~near) < r
    pts = np.c_[cols[near] + 0.5, rows[near] + 0.5]
    d, i = cKDTree(p).query(pts, workers=-1)
    _, right = frame(p)
    side = ((pts - p[i]) * right[i]).sum(1)
    on_bridge = np.zeros(len(p), bool)
    for _, a, b in bridges: on_bridge[a + 3:b - 2] = True
    ground = dem[near]
    edge = half[i] + 2.6
    road = z[i] + bank[i] * np.clip(side, -edge, edge)
    out = np.clip(d - edge, 0, None)
    shaped = np.clip(ground, road - 0.06 - out * 0.9, road - 0.06 + out * 1.6)
    under = np.interp(d - half[i], [0.6, 1.4], [0.35, 0.06])
    shaped = np.where(d < edge, road - under, shaped)
    b = on_bridge[i]
    shaped[b] = np.minimum(ground[b], np.where(d[b] < 9, road[b] - 2.2, np.inf))
    new = dem.copy()
    new[near] = shaped
    moved = np.abs(shaped - ground)[~b & (d < 30)]
    print(f"terrain: median change beside the road {np.median(moved)*100:.0f} cm, 95% {np.percentile(moved, 95):.1f} m")
    return new, near


def pack(a):
    lo, hi = float(a.min()), float(a.max())
    scale = max(hi - lo, 0.01) / 65535
    return np.round((a - lo) / scale).astype("<u2").tobytes(), lo, scale


def export(dem, p, z, bank, half, bridges):
    if OUT.exists(): shutil.rmtree(OUT)  # generated files only
    (OUT / "tiles").mkdir(parents=True)
    gx = lambda c: c - (ORIGIN[0] - W)
    gz = lambda r: r - (N - ORIGIN[1])
    np.c_[gx(p[:, 0]), z, gz(p[:, 1]), bank, half].astype("<f4").tofile(OUT / "road.bin")

    # Height at grid corners (the source is at cell centers), with one extra ring for shading across tile seams.
    def corners(step, r0, c0, nr, nc):
        r = ROW0 + r0 + (np.arange(nr) - 1) * step
        c = COL0 + c0 + (np.arange(nc) - 1) * step
        rr, cc = np.meshgrid(r, c, indexing="ij")
        return rr, cc
    tree = cKDTree(p)
    tiles, total = [], 0
    n = TILE // NEAR_STEP + 3
    for iz in range(NZ):
        for ix in range(NX):
            cx, cr = COL0 + (ix + 0.5) * TILE, ROW0 + (iz + 0.5) * TILE
            if tree.query([cx, cr])[0] > DETAIL_RADIUS: continue
            rr, cc = corners(NEAR_STEP, iz * TILE, ix * TILE, n, n)
            data, lo, scale = pack(sample(dem, cc.ravel(), rr.ravel()))
            (OUT / "tiles" / f"{ix}_{iz}.bin").write_bytes(data)
            tiles.append([ix, iz, round(lo, 3), scale]); total += len(data)

    # Far view: keep the ground low under the road, so the road stays visible from a distance.
    rr, cc = corners(FAR_STEP, 0, 0, NZ * TILE // FAR_STEP + 3, NX * TILE // FAR_STEP + 3)
    far = sample(ndimage.uniform_filter(dem, 5), cc.ravel(), rr.ravel())
    d, i = tree.query(np.c_[cc.ravel(), rr.ravel()], workers=-1)
    m = d < 16
    far[m] = np.minimum(far[m], np.where(d[m] < 12, z[i[m]] - 1.2, far[m]))
    data, flo, fscale = pack(far)
    (OUT / "far.bin").write_bytes(data)
    json.dump({
        "sea": SEA, "tile": TILE, "nx": NX, "nz": NZ, "x0": gx(COL0), "z0": gz(ROW0),
        "near": {"step": NEAR_STEP, "tiles": tiles}, "far": {"step": FAR_STEP, "min": flo, "scale": fscale},
        "road": {"points": len(p), "spacing": 1},
        "bridges": [{**BRIDGES[w], "from": int(a), "to": int(b)} for w, a, b in bridges],
        "credit": "Road data © OpenStreetMap contributors (ODbL). Terrain: USGS 3D Elevation Program.",
    }, open(OUT / "map.json", "w"), separators=(",", ":"))
    print(f"wrote {len(tiles)} detailed tiles ({total/1e6:.1f} MB), far view {len(data)/1e6:.1f} MB")


def check(folder, p, half, bridges):
    from PIL import Image, ImageDraw
    pic = Image.new("RGB", (4000, 7000))
    for f in (RAW / "aerial").glob("*.jpg"):
        x, y = map(int, f.stem.split("_"))
        pic.paste(Image.open(f), (x - W, N - y - 1000))
    draw = ImageDraw.Draw(pic)
    _, right = frame(p)
    for side in (-1, 1):
        draw.line([tuple(q) for q in p + right * half[:, None] * side], fill=(255, 40, 40), width=1)
    # Six places along the route, plus the middle of each bridge.
    stops = [int(i) for i in np.linspace(300, len(p) - 700, 6)] + [int(a + b) // 2 for _, a, b in bridges]
    sheet = Image.new("RGB", (1200, 1200))
    for k, i in enumerate(stops):
        x, y = p[i]
        sheet.paste(pic.crop((int(x) - 100, int(y) - 100, int(x) + 100, int(y) + 100)).resize((396, 396)), (k % 3 * 400, k // 3 * 400))
    sheet.save(Path(folder) / "road-over-aerial.png")


if __name__ == "__main__":
    dem = sink_sea(np.load(RAW / "dem.npy"))
    p, z, bank, half, bridges = build_road(dem)
    if "--check" in sys.argv: check(sys.argv[sys.argv.index("--check") + 1], p, half, bridges)
    dem, _ = cut_road(dem, p, z, bank, half, bridges)
    export(dem, p, z, bank, half, bridges)
