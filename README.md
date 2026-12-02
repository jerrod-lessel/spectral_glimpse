# Spectral Glimpse
### *Because sometimes you don't need the whole spectrum, just a peek.*

A lightweight remote sensing platform that delivers on-demand spectral
index values for any point in California. Click anywhere on the map,
get instant insights about vegetation health, moisture
conditions, snow cover, and bare soil exposure, powered by NASA VIIRS
satellite data updated every 8 days.

---

## What It Does

Spectral Glimpse pulls NASA VIIRS 8-day surface reflectance
composites, computes five spectral indices across California, and serves
them as Cloud-Optimized GeoTIFFs. A point-click interface lets users
sample any location and get plain-English interpretations of what the
satellite is seeing.

| Index | What it measures |
|---|---|
| NDVI  | Vegetation greenness |
| EVI2  | Enhanced vegetation, less atmosphere sensitivity than NDVI |
| NDMI  | Vegetation moisture content |
| NDSI  | Snow and ice, useful for Sierra Nevada snowpack |
| BSI   | Bare soil exposure, elevated after fire or disturbance |

---

## Architecture
NASA Earthdata (VIIRS VJ109H1, NOAA-20)
↓
Cloud Run Pipeline Job (runs every 8 days)

Downloads HDF5 tiles for California
Computes 5 spectral indices
Mosaics + clips to state boundary
Writes Cloud-Optimized GeoTIFFs
↓
Cloudflare R2 (COG storage, near-zero egress cost)
↓
Cloud Run API (/sample?lat=&lon=)
HTTP range requests, reads single pixels from COGs
Returns index values + plain-English interpretations
↓
Cloudflare Pages (frontend)
Leaflet map
Click → API call → sidebar with values + insights
---

## Tech Stack

- **Data:** NASA VIIRS VJ109H1 v002 (NOAA-20) via earthaccess; VNP09H1 (Suomi NPP) before Nov 2026
- **Processing:** Python, rasterio, rio-cogeo, numpy, geopandas
- **Storage:** Cloudflare R2 (Cloud-Optimized GeoTIFF)
- **API:** Flask + gunicorn on Cloud Run
- **Frontend:** Leaflet, vanilla JS
- **Hosting:** Cloudflare Pages
- **Automation:** Cloud Run Jobs + Cloud Scheduler

---

## Project Structure
spectral-glimpse/
pipeline/
fetch.py      # NASA Earthdata auth + tile search/download
indices.py    # Spectral index computation + vis metadata
cog.py        # Band extraction + COG writing
mosaic.py     # Tile merging + California clip
api/
sample.py     # Point sampling API (Flask)
frontend/
index.html    # Map UI
map.js        # Leaflet + sidebar logic
style.css     # Styles
Dockerfile        # Pipeline + API container
requirements.txt  # Python dependencies
main.py           # Pipeline entrypoint
---

## Environment Variables

Never hardcoded. Set these in Cloud Run and Cloudflare:

| Variable | Used by | Description |
|---|---|---|
| `EARTHDATA_USERNAME` | Pipeline | NASA Earthdata username |
| `EARTHDATA_PASSWORD` | Pipeline | NASA Earthdata password |
| `R2_ACCOUNT_ID` | Pipeline + API | Cloudflare account ID |
| `R2_ACCESS_KEY_ID` | Pipeline + API | R2 access key |
| `R2_SECRET_ACCESS_KEY` | Pipeline + API | R2 secret key |
| `R2_BUCKET_NAME` | Pipeline + API | R2 bucket name |
| `R2_PUBLIC_URL` | API | Public base URL for R2 |

---

## Data Notes

- **Product:** VIIRS 8-day best-pixel surface reflectance composite, 500m resolution
- **Satellite handoff:** Suomi NPP (VNP09H1) through the Nov 1, 2026 composite.
  NASA stopped delivering Suomi NPP data on Nov 2, 2026, so the pipeline now
  pulls the same product from NOAA-20 (VJ109H1). Same instrument design, same
  bands, same file format. Expect small sensor-to-sensor differences across the handoff.
- **Update cadence:** Every 8 days, automated via Cloud Scheduler. NASA publishes
  each composite roughly two weeks after its start date, so the newest data is
  usually 2 to 3 weeks old.
- **Coverage:** California statewide
- **Archive:** Rolling 2-year window (92 composites)
- **Why no NBR:** NBR needs a SWIR2 band (~2.2 um). VIIRS 500m bands stop at
  SWIR1 (I3, 1.61 um), so a VIIRS "NBR" is the same math as NDMI. It was removed
  in Dec 2026 instead of showing one number under two names.

---

## Part of LGeo

Spectral Glimpse is part of the
[Lessel Geospatial](https://www.lesselgeospatial.com/) project portfolio.
