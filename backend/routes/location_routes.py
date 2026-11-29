import logging

from flask import Blueprint, g, jsonify, request

from services import geo_service, location_preference_service as prefs
from services.auth_tokens import require_user
from services.rate_limit import RateLimiter

location_bp = Blueprint("location", __name__, url_prefix="/location")
logger = logging.getLogger(__name__)

# Per signed-in user (per worker): suggestions while typing are debounced by the app
SEARCH_LIMITER = RateLimiter(max_calls=60, window_seconds=60)
REVERSE_LIMITER = RateLimiter(max_calls=30, window_seconds=60)


def _float_arg(name):
    value = request.args.get(name)
    if value in (None, ""):
        return None
    try:
        return float(value)
    except ValueError:
        return "invalid"


def _geo_error(err: geo_service.GeoError):
    return jsonify({"success": False, "message": str(err)}), err.status


@location_bp.route("/search", methods=["GET"])
@require_user
def search():
    if not SEARCH_LIMITER.allow(f"u:{g.user_id}"):
        return jsonify({"success": False, "message": "Too many searches. Please wait a moment."}), 429
    lat, lon = _float_arg("lat"), _float_arg("lon")
    if "invalid" in (lat, lon):
        lat = lon = None
    try:
        result = geo_service.search_places(request.args.get("q", ""), lat, lon, request.args.get("limit", 8, type=int))
    except geo_service.GeoError as err:
        return _geo_error(err)
    return jsonify({"success": True, **result})


@location_bp.route("/reverse", methods=["GET"])
@require_user
def reverse():
    if not REVERSE_LIMITER.allow(f"u:{g.user_id}"):
        return jsonify({"success": False, "message": "Too many requests. Please wait a moment."}), 429
    lat, lon = _float_arg("lat"), _float_arg("lon")
    if lat is None or lon is None or "invalid" in (lat, lon):
        return jsonify({"success": False, "message": "lat and lon are required numbers."}), 400
    try:
        place = geo_service.reverse_geocode(lat, lon)
    except geo_service.GeoError as err:
        return _geo_error(err)
    return jsonify({"success": True, "place": place})


@location_bp.route("/preference", methods=["GET"])
@require_user
def get_preference():
    try:
        pref = prefs.get_preference(g.user_id)
    except Exception:
        logger.exception("Location preference read failed")
        return jsonify({"success": False, "message": "Saved location is unavailable right now."}), 503
    return jsonify({"success": True, "location": pref})


@location_bp.route("/preference", methods=["PUT"])
@require_user
def put_preference():
    try:
        body = request.get_json(silent=True) or {}
        saved = prefs.save_preference(g.user_id, body)
    except prefs.LocationPreferenceError as err:
        return jsonify({"success": False, "message": str(err), "errors": err.errors}), err.status
    except Exception:
        logger.exception("Location preference save failed")
        return jsonify({"success": False, "message": "Could not save your location. Please try again."}), 503
    if saved.get("source") == "gps":
        # A real GPS fix is also a crowd check-in (feeds Crowd Zones and the admin User Map)
        try:
            from services.crowd_service import record_user_location
            record_user_location(g.user_id, float(body["latitude"]), float(body["longitude"]))
        except Exception:
            logger.warning("Crowd check-in from location save failed", exc_info=True)
    return jsonify({"success": True, "location": saved})


@location_bp.route("/preference", methods=["DELETE"])
@require_user
def delete_preference():
    try:
        prefs.delete_preference(g.user_id)
    except Exception:
        logger.exception("Location preference delete failed")
        return jsonify({"success": False, "message": "Could not clear your saved location."}), 503
    return jsonify({"success": True})


# ---------------------------------------------------------------------------
# Nearby police stations / hospitals from OpenStreetMap (Overpass)
# ---------------------------------------------------------------------------

from services import nearby_places_service as nearby  # noqa: E402

NEARBY_LIMITER = RateLimiter(max_calls=20, window_seconds=60)


@location_bp.route("/nearby", methods=["GET"])
@require_user
def nearby_places():
    if not NEARBY_LIMITER.allow(f"u:{g.user_id}"):
        return jsonify({"success": False, "message": "Too many requests. Please wait a moment."}), 429
    kinds = [k.strip().lower() for k in (request.args.get("types") or "police,hospital").split(",") if k.strip()]
    try:
        result = nearby.nearby_places(request.args.get("lat"), request.args.get("lon"), kinds,
                                      request.args.get("radius_km"))
    except nearby.NearbyError as err:
        return jsonify({"success": False, "message": str(err)}), err.status
    return jsonify({"success": True, **result})


# ---------------------------------------------------------------------------
# Caution / danger zones for the Safety Map (aggregated reports + crowd zones)
# ---------------------------------------------------------------------------

from services import safety_zones_service as zones_svc  # noqa: E402

ZONES_LIMITER = RateLimiter(max_calls=30, window_seconds=60)


@location_bp.route("/safety-zones", methods=["GET"])
@require_user
def safety_zones():
    if not ZONES_LIMITER.allow(f"u:{g.user_id}"):
        return jsonify({"success": False, "message": "Too many requests. Please wait a moment."}), 429
    try:
        result = zones_svc.safety_zones(request.args.get("lat"), request.args.get("lon"), request.args.get("radius_km"))
    except zones_svc.SafetyZoneError as err:
        return jsonify({"success": False, "message": str(err)}), err.status
    except Exception:
        logger.exception("Safety zones failed")
        return jsonify({"success": False, "message": "Safety zones are unavailable right now."}), 503
    return jsonify({"success": True, **result})
