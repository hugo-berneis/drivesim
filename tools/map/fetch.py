# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "rasterio", "pyproj"]
# ///
"""Downloads source data for the Big Sur map into assets-src/raw (kept out of git).

  uv run tools/map/fetch.py

Sources: OpenStreetMap (ODbL, credit required), USGS 3DEP 1 m terrain and USGS aerial imagery
(US public domain; the pictures are only used to check the road, not shipped). Finished files are kept, so running it again only fetches what is missing.
"""
import json, os, sys, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np
import rasterio
from rasterio.windows import from_bounds

RAW = Path(__file__).resolve().parents[2] / "assets-src" / "raw"
UA = {"User-Agent": "map-tool/1.0"}
UTM = "EPSG:26910"  # meters; the terrain files' own grid
# Little Sur River Bridge to Rocky Creek Bridge, plus margin.
SOUTH, WEST, NORTH, EAST = 36.325, -121.93, 36.395, -121.87
BASE = "https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/1m/Projects/CA_AZ_FEMA_R9_Lidar_2017_D18/TIFF/"
DEMS = [BASE + f"USGS_1M_10_x{x}y403_CA_AZ_FEMA_R9_Lidar_2017_D18.tif" for x in (59, 60)]
# Working area in UTM: sea on the west, enough hills on the east to fill the view.
BOUNDS = (596800, 4020500, 601400, 4027500)  # west, south, east, north


def get(url, data=None):
    with urllib.request.urlopen(urllib.request.Request(url, data, UA), timeout=45) as r:
        return r.read()


def osm():
    out = RAW / "osm.json"
    if out.exists(): return "osm: cached"
    box = f"({SOUTH},{WEST},{NORTH},{EAST})"
    q = f'[out:json][timeout:50];(way[highway~"^(primary|trunk|secondary)$"]{box};way["natural"="coastline"]{box};);out tags geom;'
    body = get("https://overpass-api.de/api/interpreter", urllib.parse.urlencode({"data": q}).encode())
    json.loads(body)
    out.write_bytes(body)
    return "osm: fetched"


def dem():
    out = RAW / "dem.npy"
    if out.exists(): return "dem: cached"
    w, s, e, n = BOUNDS
    grid = np.full((n - s, e - w), np.nan, np.float32)

    def part(url):
        # Reads only the blocks we need from each file.
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR", GDAL_HTTP_MULTIPLEX="YES", GDAL_NUM_THREADS="4"):
            with rasterio.open(url) as d:
                win = from_bounds(w, s, e, n, d.transform).round_offsets().round_lengths()
                a = d.read(1, window=win, boundless=True, fill_value=d.nodata).astype(np.float32)
                a[a == d.nodata] = np.nan
                a[a < -100] = np.nan
                return a
    with ThreadPoolExecutor(2) as pool:
        for a in pool.map(part, DEMS):
            a = a[: grid.shape[0], : grid.shape[1]]
            hole = np.isnan(grid)
            grid[hole] = a[hole]
    np.save(out, grid)
    return f"dem: fetched {grid.shape}, {np.isnan(grid).mean():.1%} empty, {np.nanmin(grid):.1f}..{np.nanmax(grid):.1f} m"


def aerial():
    """Fetched as small tiles, because the service times out on one large picture."""
    folder = RAW / "aerial"
    folder.mkdir(exist_ok=True)
    w, s, e, n = BOUNDS
    size = 1000  # meters per tile, at 1 m per pixel
    jobs = [(x, y) for y in range(s, n, size) for x in range(w, w + 4000, size)]  # the road is in the western 4 km

    def tile(xy):
        x, y = xy
        out = folder / f"{x}_{y}.jpg"
        if out.exists(): return 0
        q = urllib.parse.urlencode({"bbox": f"{x},{y},{x+size},{y+size}", "bboxSR": 26910, "imageSR": 26910, "size": f"{size},{size}", "format": "jpg", "f": "image"})
        body = get("https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/export?" + q)
        if body[:2] != b"\xff\xd8": raise RuntimeError(f"not a picture: {body[:200]!r}")
        out.write_bytes(body)
        return 1
    with ThreadPoolExecutor(4) as pool:
        return f"aerial: {sum(pool.map(tile, jobs))} of {len(jobs)} tiles fetched"


if __name__ == "__main__":
    RAW.mkdir(parents=True, exist_ok=True)
    failed = False
    with ThreadPoolExecutor(3) as pool:
        for name, job in [(f.__name__, pool.submit(f)) for f in (osm, dem, aerial)]:
            try: print(job.result())
            except Exception as err: failed = True; print(f"{name}: FAILED {type(err).__name__}: {err}")
    sys.exit(failed)
