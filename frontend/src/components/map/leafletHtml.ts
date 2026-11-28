/**
 * Self-contained Leaflet page used by LeafletMap (WebView on Android/iOS, iframe on web).
 * Free, key-less Esri tiles (satellite imagery + street map) - no Google Maps API key or billing needed.
 */

export type MapMarker = {
  id: string | number;
  latitude: number;
  longitude: number;
  title: string;
  subtitle?: string;
  color?: string;
  /** Optional radius (meters) drawn as a translucent zone around the marker */
  radius?: number;
  /** Fill opacity of the zone circle (default 0.12) */
  zoneOpacity?: number;
  /** Dot size in px (default 9, selected 12) */
  size?: number;
};

export type MapPayload = {
  center: { latitude: number; longitude: number };
  zoom?: number;
  markers: MapMarker[];
  user?: { latitude: number; longitude: number; accuracy?: number | null } | null;
  selectedId?: string | number | null;
  fitToMarkers?: boolean;
  /** Initial base map; the user can switch with the Satellite / Map control. Default satellite. */
  baseLayer?: "satellite" | "streets";
  /** Push the zoom / layer controls down (px) when the screen overlays a header on the map */
  controlsTop?: number;
};

export function buildLeafletHtml(initial: MapPayload) {
  const json = JSON.stringify(initial).replace(/</g, "\\u003c");
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map { height: 100%; width: 100%; margin: 0; padding: 0; background: #E2E8F0; }
  .leaflet-control-attribution { font-size: 9px; }
  .tt-user { width: 16px; height: 16px; border-radius: 50%; background: #3B82F6; border: 3px solid #fff; box-shadow: 0 0 0 2px rgba(59,130,246,.35); }
  #err { display:none; position:absolute; inset:0; align-items:center; justify-content:center; font: 14px sans-serif; color:#475569; text-align:center; padding:24px; }
</style>
</head>
<body>
<div id="map"></div>
<div id="err">Map could not load. Check your internet connection.</div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
(function () {
  function post(msg) {
    var data = JSON.stringify(msg);
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(data);
    else if (window.parent) window.parent.postMessage(data, "*");
  }
  if (typeof L === "undefined") {
    document.getElementById("err").style.display = "flex";
    post({ type: "error", message: "leaflet-load-failed" });
    return;
  }
  var state = ${json};
  var map = L.map("map", { zoomControl: true, attributionControl: true })
    .setView([state.center.latitude, state.center.longitude], state.zoom || 14);
  // Esri World Imagery (satellite) with place-name and road labels, plus Esri World Street Map.
  // Both are key-less (CARTO now requires an API key and returned "API KEY REQUIRED" tiles).
  var ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services/";
  var esriAttr = "Tiles &copy; Esri, Maxar, Earthstar Geographics, GIS User Community";
  var satellite = L.layerGroup([
    L.tileLayer(ESRI + "World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, attribution: esriAttr }),
    L.tileLayer(ESRI + "Reference/World_Transportation/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18, opacity: 0.8 }),
    L.tileLayer(ESRI + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", { maxZoom: 19, maxNativeZoom: 18 })
  ]);
  var streets = L.tileLayer(ESRI + "World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19, maxNativeZoom: 18, attribution: "Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors"
  });
  (state.baseLayer === "streets" ? streets : satellite).addTo(map);
  L.control.layers({ "Satellite": satellite, "Map": streets }, null, { position: "topright", collapsed: false }).addTo(map);
  if (state.controlsTop) {
    Array.prototype.forEach.call(document.querySelectorAll(".leaflet-top"), function (el) { el.style.top = state.controlsTop + "px"; });
  }
  var tileErrors = 0;
  map.on("tileerror", function () {
    tileErrors += 1;
    if (tileErrors === 8) post({ type: "error", message: "tiles-failed" });
  });

  var layer = L.layerGroup().addTo(map);
  var userLayer = L.layerGroup().addTo(map);

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]; }); }

  function render(next, recenter) {
    layer.clearLayers();
    userLayer.clearLayers();
    var bounds = [];
    (next.markers || []).forEach(function (m) {
      if (typeof m.latitude !== "number" || typeof m.longitude !== "number") return;
      var color = m.color || "#00C292";
      var selected = next.selectedId != null && String(next.selectedId) === String(m.id);
      if (m.radius) {
        var zone = L.circle([m.latitude, m.longitude], { radius: m.radius, color: color, weight: 2, fillColor: color, fillOpacity: m.zoneOpacity != null ? m.zoneOpacity : 0.12 }).addTo(layer);
        zone.bindPopup("<b>" + esc(m.title) + "</b>" + (m.subtitle ? "<br/>" + esc(m.subtitle) : ""));
        zone.on("click", function () { post({ type: "markerPress", id: m.id }); });
      }
      var marker = L.circleMarker([m.latitude, m.longitude], {
        radius: selected ? (m.size || 9) + 3 : (m.size || 9), color: "#ffffff", weight: 2, fillColor: color, fillOpacity: 1
      }).addTo(layer);
      marker.bindPopup("<b>" + esc(m.title) + "</b>" + (m.subtitle ? "<br/>" + esc(m.subtitle) : ""));
      marker.on("click", function () { post({ type: "markerPress", id: m.id }); });
      if (selected) marker.openPopup();
      bounds.push([m.latitude, m.longitude]);
    });
    if (next.user && typeof next.user.latitude === "number") {
      var u = [next.user.latitude, next.user.longitude];
      if (next.user.accuracy && next.user.accuracy < 2000) {
        L.circle(u, { radius: next.user.accuracy, color: "#3B82F6", weight: 1, fillOpacity: 0.1 }).addTo(userLayer);
      }
      L.marker(u, { icon: L.divIcon({ className: "", html: '<div class="tt-user"></div>', iconSize: [22, 22], iconAnchor: [11, 11] }) })
        .bindPopup("You are here").addTo(userLayer);
      bounds.push(u);
    }
    if (recenter) {
      if (next.fitToMarkers && bounds.length > 1) map.fitBounds(bounds, { padding: [40, 40], maxZoom: 15 });
      else map.setView([next.center.latitude, next.center.longitude], next.zoom || map.getZoom());
    }
  }

  window.__ttUpdate = function (next, recenter) { state = next; render(next, recenter); };
  window.addEventListener("message", function (e) {
    try {
      var msg = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      if (msg && msg.type === "update") window.__ttUpdate(msg.payload, msg.recenter);
    } catch (err) {}
  });
  document.addEventListener("message", function (e) {
    try { var msg = JSON.parse(e.data); if (msg && msg.type === "update") window.__ttUpdate(msg.payload, msg.recenter); } catch (err) {}
  });

  render(state, true);
  post({ type: "ready" });
})();
</script>
</body>
</html>`;
}
