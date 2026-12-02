"""
Spectral Glimpse: main.py
VERSION: 2026-12-02.a
-------
Entrypoint for the Spectral Glimpse pipeline.
Runs the full pipeline:
  1. Authenticate with NASA Earthdata
  2. Search for VIIRS tiles (NOAA-20 VJ109H1) and skip dates already processed,
     then download only the new ones
  3. Extract bands and compute indices
  4. Write per-tile COGs
  5. Mosaic and clip to California
  6. Upload final COGs to Cloudflare R2
  7. Write one manifest entry per unique acquisition date
  8. Delete COGs for dates that fall out of the rolling 2-year window
  9. Render colored map overlays (PNG, Web Mercator) for the newest date

Designed to run as a Cloud Run job on a schedule (every 8 days).
Credentials are passed as environment variables, never hardcoded.

Environment variables required:
    EARTHDATA_USERNAME    NASA Earthdata username
    EARTHDATA_PASSWORD    NASA Earthdata password
    R2_ACCOUNT_ID         Cloudflare account ID
    R2_ACCESS_KEY_ID      R2 access key
    R2_SECRET_ACCESS_KEY  R2 secret key
    R2_BUCKET_NAME        R2 bucket name

Optional:
    DAYS_BACK             How many days back to search (default 40).
                          Set higher for a one-time backfill run.
"""

import os
import boto3
import json
from pathlib import Path
from datetime import date, timedelta
from pipeline.fetch import authenticate, search_tiles, download_tiles, granule_date_key
from pipeline.cog import extract_bands, write_cog
from pipeline.indices import compute_indices, INDEX_META
from pipeline.overlay import render_overlay
from pipeline.mosaic import fetch_california_boundary, mosaic_and_clip, INDEX_NAMES


# ── PATHS ────────────────────────────────────────────────────────────────────
DATA_DIR    = Path("/tmp/data/raw")
TILE_DIR    = Path("/tmp/data/tiles")
OUTPUT_DIR  = Path("/tmp/data/mosaic")
OVERLAY_DIR = Path("/tmp/data/overlay")

# Bump this to force every overlay to re-render on the next run
# (for example after changing a palette or the overlay resolution).
OVERLAY_VERSION = 1
MANIFEST_MAX    = 92   # rolling 2-year window of 8-day composites

for d in [DATA_DIR, TILE_DIR, OUTPUT_DIR, OVERLAY_DIR]:
    d.mkdir(parents=True, exist_ok=True)


# ── R2 CLIENT ────────────────────────────────────────────────────────────────
def get_r2_client():
    return boto3.client(
        "s3",
        endpoint_url=f"https://{os.environ['R2_ACCOUNT_ID']}.r2.cloudflarestorage.com",
        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
        region_name="auto"
    )


# ── R2 UPLOAD ────────────────────────────────────────────────────────────────
def upload_to_r2(local_path: Path, r2_key: str):
    s3     = get_r2_client()
    bucket = os.environ["R2_BUCKET_NAME"]
    print(f"  Uploading {local_path.name} to R2...")
    s3.upload_file(
        str(local_path),
        bucket,
        r2_key,
        ExtraArgs={"ContentType": "image/tiff"}
    )
    print(f"  Uploaded -> r2://{bucket}/{r2_key}")


# ── DATE EXTRACTION ───────────────────────────────────────────────────────────
def group_files_by_date(hdf_files: list) -> dict:
    """
    Groups HDF5 files by their acquisition date extracted from the filename.
    Format: VJ109H1.AYYYYDDD.hXXvYY... (or VNP09H1 for older Suomi NPP files)
    Returns a dict like: { "20260501": [Path, Path, ...], "20260423": [...] }
    Prints a warning and skips any file whose date cannot be parsed.
    """
    groups = {}
    for f in hdf_files:
        try:
            key = granule_date_key(f.name)
            if key not in groups:
                groups[key] = []
            groups[key].append(f)
        except Exception as e:
            print(f"  ⚠️  Could not parse date from {f.name}: {e}, skipping")
    return groups


# ── MANIFEST READ ────────────────────────────────────────────────────────────
def read_manifest() -> list:
    s3     = get_r2_client()
    bucket = os.environ["R2_BUCKET_NAME"]
    try:
        resp = s3.get_object(Bucket=bucket, Key="manifest.json")
        return json.loads(resp["Body"].read().decode("utf-8"))
    except Exception:
        return []


def get_processed_dates() -> set:
    """
    Returns the set of YYYYMMDD dates already in the manifest,
    so the pipeline can skip downloading tiles it has already processed.
    """
    return {e["date"] for e in read_manifest()}


# ── MANIFEST UPDATE ───────────────────────────────────────────────────────────
def update_manifest(composite_date: str, date_label: str, index_names: list):
    s3     = get_r2_client()
    bucket = os.environ["R2_BUCKET_NAME"]

    try:
        resp     = s3.get_object(Bucket=bucket, Key="manifest.json")
        manifest = json.loads(resp["Body"].read().decode("utf-8"))
    except Exception:
        manifest = []

    # Don't add a duplicate entry if this date already exists
    existing_dates = [e["date"] for e in manifest]
    if composite_date in existing_dates:
        print(f"  ℹ️  {composite_date} already in manifest, skipping duplicate")
        return

    entry = {
        "date":       composite_date,
        "date_label": date_label,
        "indices": {
            name: f"cogs/{name}_california_{composite_date}_cog.tif"
            for name in index_names
        }
    }

    manifest.append(entry)
    manifest.sort(key=lambda e: e["date"])  # keep chronological order
    dropped  = manifest[:-MANIFEST_MAX]     # dates leaving the 2-year window
    manifest = manifest[-MANIFEST_MAX:]

    s3.put_object(
        Bucket=bucket,
        Key="manifest.json",
        Body=json.dumps(manifest, indent=2).encode("utf-8"),
        ContentType="application/json"
    )
    print(f"  Manifest updated: {composite_date} added")

    # Delete the COGs of dates that just left the window, so R2 storage
    # stays flat instead of growing forever. Only touches files under cogs/.
    for old in dropped:
        for key in old.get("indices", {}).values():
            if key.startswith("cogs/"):
                s3.delete_object(Bucket=bucket, Key=key)
                print(f"  Deleted old COG {key}")


# ── MAP OVERLAYS ──────────────────────────────────────────────────────────────
def ensure_overlays():
    """
    Makes sure overlays/latest.json and one colored PNG per index exist for
    the newest date in the manifest. The PNGs are overwritten every time,
    so R2 always holds exactly one image per index.
    Skips the work when the overlays already match the newest date.
    """
    s3       = get_r2_client()
    bucket   = os.environ["R2_BUCKET_NAME"]
    manifest = read_manifest()
    if not manifest:
        print("  No manifest yet, skipping overlays")
        return
    latest = manifest[-1]

    try:
        resp    = s3.get_object(Bucket=bucket, Key="overlays/latest.json")
        current = json.loads(resp["Body"].read().decode("utf-8"))
    except Exception:
        current = {}
    if current.get("date") == latest["date"] and current.get("version") == OVERLAY_VERSION:
        print(f"  Overlays already up to date for {latest['date']}")
        return

    print(f"  Rendering overlays for {latest['date']}...")
    info = {
        "version":    OVERLAY_VERSION,
        "date":       latest["date"],
        "date_label": latest.get("date_label", latest["date"]),
        "bounds":     None,
        "indices":    {},
    }
    for name, meta in INDEX_META.items():
        cog_key = latest.get("indices", {}).get(name)
        if not cog_key:
            print(f"    [{name.upper()}] no COG for this date, skipping")
            continue
        local_cog = OVERLAY_DIR / f"{name}.tif"
        local_png = OVERLAY_DIR / f"{name}_latest.png"
        s3.download_file(bucket, cog_key, str(local_cog))
        bounds = render_overlay(local_cog, local_png, meta)
        png_key = f"overlays/{name}_latest.png"
        s3.upload_file(
            str(local_png), bucket, png_key,
            ExtraArgs={"ContentType": "image/png", "CacheControl": "public, max-age=3600"}
        )
        size_kb = local_png.stat().st_size / 1024
        print(f"    [{name.upper()}] {png_key} ({size_kb:.0f} KB)")
        info["bounds"] = bounds
        info["indices"][name] = {
            "key":     png_key,
            "label":   meta["label"],
            "vis_min": meta["vis_min"],
            "vis_max": meta["vis_max"],
            "palette": meta["palette"],
        }

    s3.put_object(
        Bucket=bucket,
        Key="overlays/latest.json",
        Body=json.dumps(info, indent=2).encode("utf-8"),
        ContentType="application/json",
        CacheControl="no-cache",
    )
    print("  overlays/latest.json updated")


# ── PROCESS ONE DATE ──────────────────────────────────────────────────────────
def process_date(composite_date: str, hdf_files_for_date: list, ca_geom):
    """
    Runs steps 4-7 for a single acquisition date:
    processes tiles, mosaics, uploads COGs, updates manifest.
    """
    d          = date(int(composite_date[:4]), int(composite_date[4:6]), int(composite_date[6:8]))
    date_label = d.strftime("%b %d %Y")

    print(f"\n  --- Processing date: {composite_date} ({len(hdf_files_for_date)} tiles) ---")

    # Per-tile COGs into a temp subfolder for this date
    tile_subdir = TILE_DIR / composite_date
    tile_subdir.mkdir(parents=True, exist_ok=True)

    for hdf_path in hdf_files_for_date:
        print(f"\n    {hdf_path.name}")
        bands   = extract_bands(hdf_path)
        indices = compute_indices(bands)
        for index_name, array in indices.items():
            write_cog(
                array=array,
                bbox_m=bands["bbox"],
                index_name=index_name,
                tile_name=bands["source"],
                output_dir=tile_subdir
            )
            print(f"      wrote {index_name.upper()} COG")

    # Mosaic and clip
    out_subdir = OUTPUT_DIR / composite_date
    out_subdir.mkdir(parents=True, exist_ok=True)
    final_cogs = mosaic_and_clip(tile_subdir, out_subdir, ca_geom, INDEX_NAMES)

    # Rename with date and upload
    print(f"\n    Uploading COGs for {composite_date}...")
    for index_name, cog_path in final_cogs.items():
        dated_name = out_subdir / f"{index_name}_california_{composite_date}_cog.tif"
        cog_path.rename(dated_name)
        r2_key = f"cogs/{index_name}_california_{composite_date}_cog.tif"
        upload_to_r2(dated_name, r2_key)

    # Update manifest
    update_manifest(composite_date, date_label, list(final_cogs.keys()))


# ── MAIN ─────────────────────────────────────────────────────────────────────
def run():
    print("=" * 55)
    print("  Spectral Glimpse -- VIIRS Pipeline")
    print("=" * 55 + "\n")

    process_new_data()

    print("\nStep 8: Map overlays...")
    ensure_overlays()

    print("\n" + "=" * 55)
    print("  Pipeline complete!")
    print("=" * 55)


def process_new_data():
    print("Step 1: Authenticating...")
    authenticate()
    print("  Authenticated\n")

    print("Step 2: Searching for tiles...")
    days_back = int(os.environ.get("DAYS_BACK", "40"))
    granules  = search_tiles(days_back=days_back)
    if not granules:
        print("  No granules found.")
        return

    # Skip any date that is already in the manifest
    processed = get_processed_dates()
    new_granules = []
    for g in granules:
        try:
            key = granule_date_key(g["umm"]["GranuleUR"])
        except Exception:
            new_granules.append(g)   # can't tell, so process it to be safe
            continue
        if key not in processed:
            new_granules.append(g)

    skipped = len(granules) - len(new_granules)
    print(f"  {skipped} tile(s) skipped (date already processed), {len(new_granules)} new")
    if not new_granules:
        print("  Nothing new to process.")
        return
    granules = new_granules

    print("\nStep 3: Downloading tiles...")
    hdf_files = download_tiles(granules, DATA_DIR)

    # Group downloaded files by acquisition date
    date_groups = group_files_by_date(hdf_files)
    print(f"\n  Found {len(date_groups)} unique acquisition date(s): {sorted(date_groups.keys())}")

    print("\nStep 4: Fetching California boundary...")
    ca_geom = fetch_california_boundary()
    print("  Got California boundary")

    print("\nSteps 5-7: Processing each acquisition date...")
    for composite_date in sorted(date_groups.keys()):
        process_date(composite_date, date_groups[composite_date], ca_geom)


if __name__ == "__main__":
    run()
