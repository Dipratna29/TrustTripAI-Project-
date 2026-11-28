"""
Admin-uploaded images (guide photos, inventory item images) in the public Supabase Storage
bucket "media". Files are validated and re-encoded exactly like profile photos
(services.profile_service.process_photo: JPG/PNG/WebP <= 5 MB, decoded with Pillow, resized,
metadata such as GPS removed). Only the public URL and object path are stored in the database.
"""

import logging
import uuid
from typing import Optional, Tuple

from database import get_supabase
from services.profile_service import ProfilePhotoError, process_photo

logger = logging.getLogger(__name__)

MEDIA_BUCKET = "media"


def _ensure_bucket(sb) -> None:
    try:
        sb.storage.get_bucket(MEDIA_BUCKET)
    except Exception:
        try:
            sb.storage.create_bucket(MEDIA_BUCKET, options={"public": True, "file_size_limit": 5 * 1024 * 1024,
                                                             "allowed_mime_types": ["image/jpeg"]})
        except Exception as exc:
            logger.info("Media bucket create notice: %s", exc)


def store_image(raw: bytes, folder: str, owner_id, supabase=None) -> Tuple[str, str]:
    """Validate, normalize and upload. Returns (public_url, object_path). Raises ProfilePhotoError."""
    jpeg = process_photo(raw)
    sb = supabase or get_supabase()
    path = f"{folder}/{owner_id}/{uuid.uuid4().hex}.jpg"
    _ensure_bucket(sb)
    try:
        sb.storage.from_(MEDIA_BUCKET).upload(path, jpeg, {"content-type": "image/jpeg", "upsert": "false"})
        url = sb.storage.from_(MEDIA_BUCKET).get_public_url(path)
    except Exception:
        logger.exception("Media upload failed (%s)", path)
        raise ProfilePhotoError("Could not store the image. Please try again.", 502)
    return (url.rstrip("?") if isinstance(url, str) else url), path


def delete_image(path: Optional[str], supabase=None) -> None:
    """Delete an object we uploaded earlier (external URLs have no path and are left alone)."""
    if not path:
        return
    try:
        (supabase or get_supabase()).storage.from_(MEDIA_BUCKET).remove([path])
    except Exception:
        logger.warning("Could not delete media object %s", path)
