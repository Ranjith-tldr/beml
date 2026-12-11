# StreetQuest: ride every street in BEML Layout

A PWA (no app store needed). Street data comes from OpenStreetMap (Overpass API). The map is Leaflet with OpenStreetMap tiles. All progress stays on your phone (localStorage), and you can export a backup file.

## Deploy (needs HTTPS, or the phone won't share GPS)

Pick one:

- **GitHub Pages:** push this folder to a repo, then Settings → Pages → deploy from branch.
- **S3 + CloudFront:** `aws s3 sync . s3://<bucket>/streetquest/`, then serve it through CloudFront with a certificate.
- **Quick test on your laptop:** `python3 -m http.server 8000` and open `http://localhost:8000` (GPS on localhost works on desktop browsers only).

There's no build step and no API key. The files are static.

## First run

1. Open the URL on your phone. Then use **Add to Home screen** (Android: Chrome menu; iPhone: Safari → Share).
2. Tap **Draw my area**, tap the map to drop corners around BEML Layout, then tap **Load streets**.
   The app asks Overpass for drivable roads inside your shape, splits them at every junction and into blocks of 80 m or less, and keeps the blocks whose middle point is inside your shape.
3. Mount the phone and tap **Start ride**. The screen stays on (Wake Lock). A chime means a new block is done. A triple chime means a whole street is done. A fanfare means a milestone.

## How a block counts as done

- The app places a check point every 10 m along each block.
- A GPS fix covers every check point within the match radius (default 18 m). Fixes with accuracy worse than 25 m are ignored.
- Between two fixes up to 80 m apart, the app fills in the path every 5 m. Bigger jumps (GPS dropouts) are not filled in, so streets you didn't ride don't get painted.
- A block turns green once 80% of its check points are covered. Crossing a street at a junction doesn't complete it, and a parallel street 30 m or more away isn't touched.

You can change the radius and the accuracy filter under ☰ → More.

## Milestones

First Street Unlocked · 10/25/50/75/90% · Main Roads Cleared · Street Collector (5) · Street Hoarder (20) · Dead-End Hunter · Layout Master (100%). The app also tracks your level and a daily ride streak.

## Other features

- 🎯 finds the nearest unridden block and links to Google Maps directions. On iPhone, recording pauses while you're in another app.
- ☰ → More → **Import GPX** adds rides you recorded in another app (Strava, OsmAnd, etc.).
- Export and restore progress backups (JSON).

## Limits

- Browsers only record GPS while the page is open and the screen is on. If you need recording with the screen off, wrap the same code in Capacitor and use a background-geolocation plugin.
- Street coverage is only as complete as OpenStreetMap. If a lane is missing, you can add it on openstreetmap.org and then use "Reload streets". Reloading resets street progress.

## Files

`index.html` (UI and styles) · `app.js` (map, GPS, game) · `engine.js` (street splitting, coverage, milestones; pure JS that you can test with Node) · `sw.js` (offline shell and tile cache) · `manifest.webmanifest` and icons.
