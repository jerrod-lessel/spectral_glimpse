"""
overlay.py
----------
Turns an index COG into a colored PNG the website can lay over the map.

Why Web Mercator: web maps (Leaflet, MapLibre) stretch an image evenly in
Web Mercator, not in latitude/longitude. A PNG left in EPSG:4326 lands
tens of kilometers off in the middle of California. Reprojecting to
EPSG:3857 first makes the overlay line up with the basemap everywhere.

Output is an 8-bit palette PNG (255 colors + 1 transparent slot), which
keeps each statewide image small. Pixels with no data are transparent.
"""

import numpy as np
import rasterio
from pathlib import Path
from PIL import Image
from rasterio.transform import array_bounds
from rasterio.warp import (
    calculate_default_transform, reproject, transform_bounds, Resampling
)

WEB_MERCATOR = "EPSG:3857"
# Pixel size in Web Mercator meters. Mercator meters are stretched by
# 1/cos(latitude), so 600 here is about 450 to 500 m on the ground in
# California, close to the VIIRS 500 m source.
OVERLAY_RES_M = 600
TRANSPARENT = 255


def _palette_lut(palette_hex: list) -> np.ndarray:
    """Spreads a short list of hex colors into 255 evenly blended colors."""
    stops = np.array(
        [[int(h[i:i + 2], 16) for i in (0, 2, 4)] for h in palette_hex],
        dtype=float,
    )
    positions = np.linspace(0, 1, len(stops))
    t = np.linspace(0, 1, 255)
    lut = np.stack([np.interp(t, positions, stops[:, c]) for c in range(3)], axis=1)
    return np.round(lut).astype(np.uint8)


def render_overlay(cog_path: Path, out_png: Path, meta: dict) -> list:
    """
    Reprojects one index COG to Web Mercator, colors it with the index's
    palette and stretch (meta: vis_min, vis_max, palette), and saves a PNG.

    Returns the overlay's corners as [[south, west], [north, east]] in
    degrees, which is the bounds format Leaflet's imageOverlay expects.
    """
    with rasterio.open(cog_path) as src:
        transform, width, height = calculate_default_transform(
            src.crs, WEB_MERCATOR, src.width, src.height, *src.bounds,
            resolution=OVERLAY_RES_M,
        )
        data = np.full((height, width), np.nan, dtype=np.float32)
        reproject(
            source=rasterio.band(src, 1),
            destination=data,
            src_transform=src.transform,
            src_crs=src.crs,
            src_nodata=src.nodata if src.nodata is not None else np.nan,
            dst_transform=transform,
            dst_crs=WEB_MERCATOR,
            dst_nodata=np.nan,
            resampling=Resampling.bilinear,
        )

    vmin, vmax = meta["vis_min"], meta["vis_max"]
    scaled = np.clip((data - vmin) / (vmax - vmin), 0, 1)
    idx = np.where(np.isfinite(data), np.round(scaled * 254), TRANSPARENT).astype(np.uint8)

    lut = _palette_lut(meta["palette"])
    palette = np.zeros((256, 3), dtype=np.uint8)
    palette[:255] = lut

    img = Image.fromarray(idx, mode="P")
    img.putpalette(palette.flatten().tolist())
    img.info["transparency"] = TRANSPARENT
    img.save(out_png, optimize=True, transparency=TRANSPARENT)

    left, bottom, right, top = array_bounds(height, width, transform)
    west, south, east, north = transform_bounds(WEB_MERCATOR, "EPSG:4326", left, bottom, right, top)
    return [[round(south, 6), round(west, 6)], [round(north, 6), round(east, 6)]]
