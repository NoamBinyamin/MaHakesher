// ==================== UTM-style Coordinate Parsing ====================
// Sites store a free-text coordinate string, e.g. "31U ES 500000 4500000"
// (Zone + Latitude Band, optional 2-letter grid square, Easting, Northing).
// The map has no basemap imagery, so we never need to project to lat/lon —
// parsed easting/northing are used directly as x/y on the schematic map.

const _UTM_BAND_LETTERS = "CDEFGHJKLMNPQRSTUVWX"; // MGRS bands, excludes I and O

// Returns { zone, band, square, easting, northing, raw } or null if unparseable.
function parseUtmCoordinates(str) {
  if (!str) return null;
  const s = String(str).trim().toUpperCase();
  if (!s) return null;

  const m = s.match(
    /^(\d{1,2})\s*([A-Z])\s*(?:([A-Z]{2})\s+)?(\d{2,7})[,\s]+(\d{2,8})$/,
  );
  if (!m) return null;

  const zone = parseInt(m[1], 10);
  if (zone < 1 || zone > 60) return null;

  const band = m[2];
  if (!_UTM_BAND_LETTERS.includes(band)) return null;

  const square = m[3] || null;
  const easting = parseFloat(m[4]);
  const northing = parseFloat(m[5]);
  if (!isFinite(easting) || !isFinite(northing)) return null;

  return { zone, band, square, easting, northing, raw: str };
}

// Builds the canonical display string from a parsed (or hand-built) coordinate object.
function formatUtmCoordinates({ zone, band, square, easting, northing }) {
  const sq = square ? ` ${square}` : "";
  return `${zone}${band}${sq} ${Math.round(easting)} ${Math.round(northing)}`;
}

// Short key identifying a UTM zone+band — used to detect when sites don't
// share the same zone (mixing raw eastings/northings across zones is meaningless).
function utmZoneKey(coord) {
  return coord ? `${coord.zone}${coord.band}` : null;
}

// ==================== Inverse UTM Projection (WGS84) ====================
// Only used for the default world-map background — the local schematic map
// never needs this, since it plots raw easting/northing directly. Standard
// Snyder/USGS inverse transverse-Mercator formula, the same one every UTM
// library uses. Hemisphere comes from the band letter itself: MGRS bands
// C–M are Southern Hemisphere, N–X are Northern (matches _UTM_BAND_LETTERS).

const _WGS84_A = 6378137.0;
const _WGS84_F = 1 / 298.257223563;
const _UTM_K0 = 0.9996;

function utmToLatLon({ zone, band, easting, northing }) {
  const isSouthern = "CDEFGHJKLM".includes(band);
  const e2 = _WGS84_F * (2 - _WGS84_F);
  const e1sq = e2 / (1 - e2);

  const x = easting - 500000.0;
  const y = isSouthern ? northing - 10000000.0 : northing;

  const M = y / _UTM_K0;
  const mu =
    M /
    (_WGS84_A * (1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 * e2 * e2) / 256));

  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const phi1 =
    mu +
    ((3 * e1) / 2 - (27 * e1 ** 3) / 32) * Math.sin(2 * mu) +
    ((21 * e1 ** 2) / 16 - (55 * e1 ** 4) / 32) * Math.sin(4 * mu) +
    ((151 * e1 ** 3) / 96) * Math.sin(6 * mu) +
    ((1097 * e1 ** 4) / 512) * Math.sin(8 * mu);

  const sinPhi1 = Math.sin(phi1);
  const cosPhi1 = Math.cos(phi1);
  const tanPhi1 = Math.tan(phi1);

  const N1 = _WGS84_A / Math.sqrt(1 - e2 * sinPhi1 * sinPhi1);
  const T1 = tanPhi1 * tanPhi1;
  const C1 = e1sq * cosPhi1 * cosPhi1;
  const R1 =
    (_WGS84_A * (1 - e2)) / Math.pow(1 - e2 * sinPhi1 * sinPhi1, 1.5);
  const D = x / (N1 * _UTM_K0);

  const phi =
    phi1 -
    ((N1 * tanPhi1) / R1) *
      ((D * D) / 2 -
        ((5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * e1sq) * D ** 4) / 24 +
        ((61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * e1sq - 3 * C1 * C1) *
          D ** 6) /
          720);

  const lon0Rad = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const lonRad =
    lon0Rad +
    (D -
      ((1 + 2 * T1 + C1) * D ** 3) / 6 +
      ((5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * e1sq + 24 * T1 * T1) *
        D ** 5) /
        120) /
      cosPhi1;

  return { lat: (phi * 180) / Math.PI, lon: (lonRad * 180) / Math.PI };
}

window.parseUtmCoordinates = parseUtmCoordinates;
window.formatUtmCoordinates = formatUtmCoordinates;
window.utmZoneKey = utmZoneKey;
window.utmToLatLon = utmToLatLon;
