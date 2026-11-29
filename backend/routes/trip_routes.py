"""
"Your Trip" (signed-in travelers; every trip belongs to its owner):

  POST   /trips/plan     plan and save a trip
                         {destination, origin? (empty = current location), days, start_date?, interests[],
                          travel_mode?, budget?, notes?, location?: {latitude, longitude}, origin_label?}
  GET    /trips          my trips (summaries)
  GET    /trips/<id>     one trip with route, places and day-by-day plan
  PATCH  /trips/<id>     {title?, status?: PLANNED | ONGOING | COMPLETED}
  DELETE /trips/<id>
"""

import logging

from flask import Blueprint, g, jsonify, request

from services import trip_planner_service as trips
from services.auth_tokens import require_user
from services.rate_limit import RateLimiter

trip_bp = Blueprint("trips", __name__, url_prefix="/trips")
logger = logging.getLogger(__name__)

PLAN_LIMITER = RateLimiter(max_calls=10, window_seconds=3600)  # AI + map lookups per plan


def _location(data):
    loc = data.get("location")
    if isinstance(loc, dict):
        try:
            lat, lon = float(loc.get("latitude")), float(loc.get("longitude"))
            if -90 <= lat <= 90 and -180 <= lon <= 180 and not (lat == 0 and lon == 0):
                return {"latitude": lat, "longitude": lon}
        except (TypeError, ValueError):
            pass
    return None


def _error(err: trips.TripError):
    return jsonify({"success": False, "message": str(err), "errors": err.errors}), err.status


@trip_bp.route("/plan", methods=["POST"])
@require_user
def plan():
    if not PLAN_LIMITER.allow(f"user:{g.user_id}"):
        return jsonify({"success": False, "message": "You've planned a lot of trips this hour. Please try again later."}), 429
    data = request.get_json(silent=True) or {}
    try:
        trip = trips.plan_trip(g.user_id, data, _location(data))
    except trips.TripError as err:
        return _error(err)
    except Exception:
        logger.exception("Trip planning failed")
        return jsonify({"success": False, "message": "Couldn't plan the trip right now. Please try again."}), 503
    return jsonify({"success": True, "trip": trip}), 201


@trip_bp.route("", methods=["GET"])
@require_user
def list_mine():
    try:
        return jsonify({"success": True, "trips": trips.list_trips(g.user_id)})
    except Exception:
        logger.exception("Trip list failed")
        return jsonify({"success": False, "message": "Couldn't load your trips."}), 503


@trip_bp.route("/<int:trip_id>", methods=["GET"])
@require_user
def get_one(trip_id):
    trip = trips.get_trip(g.user_id, trip_id)
    if not trip:
        return jsonify({"success": False, "message": "Trip not found."}), 404
    return jsonify({"success": True, "trip": trip})


@trip_bp.route("/<int:trip_id>", methods=["PATCH"])
@require_user
def update(trip_id):
    try:
        trip = trips.update_trip(g.user_id, trip_id, request.get_json(silent=True) or {})
    except trips.TripError as err:
        return _error(err)
    if not trip:
        return jsonify({"success": False, "message": "Trip not found."}), 404
    return jsonify({"success": True, "trip": trip})


@trip_bp.route("/<int:trip_id>", methods=["DELETE"])
@require_user
def delete(trip_id):
    if not trips.delete_trip(g.user_id, trip_id):
        return jsonify({"success": False, "message": "Trip not found."}), 404
    return jsonify({"success": True})
