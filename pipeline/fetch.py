"""
fetch.py
--------
Handles NASA Earthdata authentication and VIIRS tile search/download.

Satellite history:
    Through Nov 1, 2026: Suomi NPP (VNP09H1). NASA stopped delivering
    Suomi NPP data on Nov 2, 2026.
    From Nov 2026 on:    NOAA-20 (VJ109H1). Same VIIRS instrument design,
    same 500m 8-day composite, same band names and file structure.
"""

import os
import earthaccess
from pathlib import Path
from datetime import date, datetime, timedelta


# California bounding box (lon_min, lat_min, lon_max, lat_max)
CALIFORNIA_BBOX = (-124.48, 32.53, -114.13, 42.01)

# NOAA-20 VIIRS 8-day surface reflectance, 500m
PRODUCT_SHORT_NAME = "VJ109H1"
PRODUCT_VERSION    = "002"


def authenticate():
    """
    Authenticates with NASA Earthdata using environment variables.
    Expects EARTHDATA_USERNAME and EARTHDATA_PASSWORD to be set.
    """
    earthaccess.login(strategy="environment")


def granule_date_key(name: str) -> str:
    """
    Turns a VIIRS file or granule name into a YYYYMMDD date key.
    Example: VJ109H1.A2026313.h08v05.002... -> "20261109"
    """
    part = name.split(".")[1]   # e.g. A2026313
    year = int(part[1:5])
    jday = int(part[5:8])
    d    = date(year, 1, 1) + timedelta(days=jday - 1)
    return d.strftime("%Y%m%d")


def search_tiles(days_back: int = 40) -> list:
    """
    Searches for VJ109H1 tiles covering California within the last N days.

    Why 40 days: NASA publishes each 8-day composite about two weeks after
    its start date. A short window can miss a composite completely if it
    gets published between two pipeline runs. 40 days leaves plenty of
    overlap, and main.py skips any date that is already processed.
    """
    end_date   = datetime.utcnow()
    start_date = end_date - timedelta(days=days_back)

    date_range = (
        start_date.strftime("%Y-%m-%d"),
        end_date.strftime("%Y-%m-%d")
    )

    print(f"Searching {PRODUCT_SHORT_NAME} v{PRODUCT_VERSION}: {date_range[0]} to {date_range[1]}")

    granules = earthaccess.search_data(
        short_name=PRODUCT_SHORT_NAME,
        version=PRODUCT_VERSION,
        bounding_box=CALIFORNIA_BBOX,
        temporal=date_range,
        count=200
    )

    print(f"Found {len(granules)} granule(s)")
    return granules


def download_tiles(granules: list, data_dir: Path) -> list:
    """
    Downloads HDF5 tiles to data_dir.
    Returns list of local file paths.
    """
    data_dir.mkdir(parents=True, exist_ok=True)
    print(f"Downloading {len(granules)} tile(s) to {data_dir}...")
    local_paths = earthaccess.download(granules, local_path=str(data_dir))
    print(f"Downloaded {len(local_paths)} file(s)")
    return [Path(p) for p in local_paths]
