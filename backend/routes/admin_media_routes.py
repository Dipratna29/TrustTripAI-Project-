"""
Admin image uploads shown in the traveler app:

  POST   /api/admin/guides/<g_id>/photo        multipart field "photo"   (guides:write)
  DELETE /api/admin/guides/<g_id>/photo
  POST   /api/admin/inventory/<id>/image       multipart field "image"   (inventory:write)
  DELETE /api/admin/inventory/<id>/image

Replacing or removing an image deletes the previously uploaded file. Every change is audited.
"""

import logging

from flask import Blueprint, jsonify, request

from database import get_supabase
from services.admin_service import admin_required, log_audit
from services.media_service import delete_image, store_image
from services.profile_service import ProfilePhotoError

admin_media_bp = Blueprint("admin_media", __name__, url_prefix="/api/admin")
logger = logging.getLogger(__name__)


def _file(field):
    upload = request.files.get(field) or request.files.get("file")
    if upload is None:
        return None
    return upload.read()


def _err(message, status=400):
    return jsonify({"success": False, "message": message}), status


# ---------------------------------------------------------------------------
# Guides
# ---------------------------------------------------------------------------

@admin_media_bp.route("/guides/<int:g_id>/photo", methods=["POST"])
@admin_required(permission="guides:write")
def upload_guide_photo(g_id):
    sb = get_supabase()
    guide = (sb.table("guide").select("g_id, name, photo_path").eq("g_id", g_id).limit(1).execute().data or [None])[0]
    if not guide:
        return _err("Guide not found.", 404)
    raw = _file("photo")
    if not raw:
        return _err("Choose an image to upload.")
    try:
        url, path = store_image(raw, "guides", g_id, sb)
    except ProfilePhotoError as err:
        return _err(str(err), err.status)
    try:
        sb.table("guide").update({"photo_url": url, "photo_path": path}).eq("g_id", g_id).execute()
    except Exception:
        delete_image(path, sb)
        logger.exception("Guide photo save failed")
        return _err("Could not save the photo. Run migration 008 if this persists.", 500)
    delete_image(guide.get("photo_path"), sb)
    log_audit(request.admin_user, "GUIDE_PHOTO_UPDATED", "guide", str(g_id), f"Updated photo of guide {guide.get('name')}")
    return jsonify({"success": True, "photo_url": url})


@admin_media_bp.route("/guides/<int:g_id>/photo", methods=["DELETE"])
@admin_required(permission="guides:write")
def delete_guide_photo(g_id):
    sb = get_supabase()
    guide = (sb.table("guide").select("g_id, name, photo_path").eq("g_id", g_id).limit(1).execute().data or [None])[0]
    if not guide:
        return _err("Guide not found.", 404)
    sb.table("guide").update({"photo_url": None, "photo_path": None}).eq("g_id", g_id).execute()
    delete_image(guide.get("photo_path"), sb)
    log_audit(request.admin_user, "GUIDE_PHOTO_REMOVED", "guide", str(g_id), f"Removed photo of guide {guide.get('name')}")
    return jsonify({"success": True})


# ---------------------------------------------------------------------------
# Inventory items
# ---------------------------------------------------------------------------

@admin_media_bp.route("/inventory/<int:item_id>/image", methods=["POST"])
@admin_required(permission="inventory:write")
def upload_item_image(item_id):
    sb = get_supabase()
    item = (sb.table("inventory_items").select("id, name, image_path").eq("id", item_id).limit(1).execute().data or [None])[0]
    if not item:
        return _err("Item not found.", 404)
    raw = _file("image")
    if not raw:
        return _err("Choose an image to upload.")
    try:
        url, path = store_image(raw, "inventory", item_id, sb)
    except ProfilePhotoError as err:
        return _err(str(err), err.status)
    try:
        sb.table("inventory_items").update({"image_url": url, "image_path": path}).eq("id", item_id).execute()
    except Exception:
        delete_image(path, sb)
        logger.exception("Item image save failed")
        return _err("Could not save the image. Run migration 008 if this persists.", 500)
    delete_image(item.get("image_path"), sb)
    log_audit(request.admin_user, "INVENTORY_IMAGE_UPDATED", "inventory_items", str(item_id), f"Updated image of {item.get('name')}")
    return jsonify({"success": True, "image_url": url})


@admin_media_bp.route("/inventory/<int:item_id>/image", methods=["DELETE"])
@admin_required(permission="inventory:write")
def delete_item_image(item_id):
    sb = get_supabase()
    item = (sb.table("inventory_items").select("id, name, image_path").eq("id", item_id).limit(1).execute().data or [None])[0]
    if not item:
        return _err("Item not found.", 404)
    sb.table("inventory_items").update({"image_url": None, "image_path": None}).eq("id", item_id).execute()
    delete_image(item.get("image_path"), sb)
    log_audit(request.admin_user, "INVENTORY_IMAGE_REMOVED", "inventory_items", str(item_id), f"Removed image of {item.get('name')}")
    return jsonify({"success": True})
