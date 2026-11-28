import logging

from flask import Blueprint, g, jsonify, request

from services.auth_service import AuthError
from services.auth_tokens import forbidden_response, owns_username, require_user
from services.profile_service import (
    ProfilePhotoError,
    decode_base64_image,
    get_profile_data,
    update_profile,
    update_profile_photo,
)

profile_bp = Blueprint("profile", __name__)
logger = logging.getLogger(__name__)


def _auth_error(err: AuthError):
    body = {"success": False, "error": err.code or "error", "message": str(err)}
    if err.errors:
        body["errors"] = err.errors
    return jsonify(body), err.status


def _get(username):
    user = get_profile_data(username)
    if not user:
        return jsonify({"success": False, "message": "Profile not found"}), 404
    # Top-level fields kept for app 1.1.0, which reads the profile object directly
    return jsonify({**user, "success": True, "user": user})


def _update(username):
    try:
        updated = update_profile(username, request.get_json(silent=True) or {})
    except AuthError as err:
        return _auth_error(err)
    except Exception:
        logger.exception("Profile update failed")
        return jsonify({"success": False, "message": "Could not save your profile. Please try again."}), 500
    return jsonify({"success": True, "message": "Profile updated.", "user": updated})


def _photo(username):
    if request.method == "DELETE":
        try:
            updated = update_profile_photo(username, None)
        except ProfilePhotoError as err:
            return jsonify({"success": False, "message": str(err)}), err.status
        return jsonify({"success": True, "message": "Profile photo removed.", "user": updated, "profile_photo_url": None})

    try:
        upload = request.files.get("photo")
        if upload is not None:
            raw = upload.read()
        else:
            data = request.get_json(silent=True) or {}
            if not data.get("image_base64"):
                return jsonify({"success": False, "message": "No image was received."}), 400
            raw = decode_base64_image(data["image_base64"])
        updated = update_profile_photo(username, raw)
    except ProfilePhotoError as err:
        return jsonify({"success": False, "message": str(err)}), err.status
    return jsonify({
        "success": True,
        "message": "Profile photo updated.",
        "profile_photo_url": updated.get("profile_photo_url"),
        "user": updated,
    })


@profile_bp.route("/profile/me", methods=["GET"])
@require_user
def get_my_profile():
    return _get(g.username)


@profile_bp.route("/profile/me", methods=["PUT", "PATCH"])
@require_user
def update_my_profile():
    return _update(g.username)


@profile_bp.route("/profile/me/photo", methods=["POST", "DELETE"])
@require_user
def my_profile_photo():
    return _photo(g.username)


# Username-addressed routes (app 1.1.0). Only the signed-in user's own profile is allowed.

@profile_bp.route("/profile/<username>", methods=["GET"])
@require_user
def get_profile(username):
    if not owns_username(username):
        return forbidden_response()
    return _get(username)


@profile_bp.route("/profile/<username>", methods=["PUT", "PATCH"])
@require_user
def update_user_profile(username):
    if not owns_username(username):
        return forbidden_response()
    return _update(username)


@profile_bp.route("/profile/<username>/photo", methods=["POST", "DELETE"])
@require_user
def profile_photo(username):
    if not owns_username(username):
        return forbidden_response()
    return _photo(username)
