"""
Traveler profile: read, validated update, and profile photo management.

Photos: JPEG / PNG / WebP up to 5 MB. The bytes are checked by signature and decoded with
Pillow (not trusted from the client's MIME type), auto-rotated, resized to at most
1024x1024 and re-encoded as JPEG without metadata (removes EXIF GPS location). The file is
stored in the Supabase Storage bucket `avatars`; the database keeps only its public URL and
object path. Replacing or removing a photo deletes the previous object.
"""

import base64
import binascii
import io
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from PIL import Image, ImageOps, UnidentifiedImageError

from database import get_supabase
from services import auth_service, validators
from services.auth_service import AuthError, public_user

logger = logging.getLogger(__name__)

AVATAR_BUCKET = "avatars"
MAX_PHOTO_BYTES = 5 * 1024 * 1024
MAX_PIXELS = 40_000_000          # decompression-bomb guard (e.g. 8000 x 5000)
OUTPUT_SIZE = 1024
ALLOWED_FORMATS = {"JPEG", "PNG", "WEBP"}

Image.MAX_IMAGE_PIXELS = MAX_PIXELS


class ProfilePhotoError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _get_user(sb, username: str) -> Optional[Dict[str, Any]]:
    res = sb.table("users").select("*").eq("username", username).limit(1).execute()
    return (res.data or [None])[0]


def get_profile_data(username: str, supabase=None) -> Optional[Dict[str, Any]]:
    """Public profile of a user (allow-listed fields only)."""
    sb = supabase or get_supabase()
    user = _get_user(sb, username)
    return public_user(user) if user else None


def update_profile(username: str, data: Dict[str, Any], supabase=None) -> Dict[str, Any]:
    """
    Validate and save profile changes. Username cannot change (complaints, bookings and orders
    reference it). Changing the email or mobile number requires `current_password`; a new mobile
    number becomes unverified.
    """
    data = data or {}
    sb = supabase or get_supabase()
    user = _get_user(sb, username)
    if not user:
        raise AuthError("Profile not found.", 404)

    if "username" in data and str(data.get("username") or "").strip() not in ("", username):
        raise AuthError("Your username can't be changed.", 400, {"username": "Your username can't be changed."}, "validation_failed")

    errors: Dict[str, str] = {}
    payload: Dict[str, Any] = {}

    if "name" in data or "full_name" in data:
        name, err = validators.validate_full_name(data.get("name", data.get("full_name")))
        if err:
            errors["name"] = err
        elif name != user.get("name"):
            payload["name"] = name

    if "nationality" in data or "country" in data:
        country, err = validators.validate_country(data.get("nationality", data.get("country")))
        if err:
            errors["nationality"] = err
        elif country != (user.get("nationality") or ""):
            payload["nationality"] = country
            payload["country"] = country

    if "address" in data:
        address, err = validators.validate_optional_text(data.get("address"), "Address", 300)
        if err:
            errors["address"] = err
        elif address != (user.get("address") or ""):
            payload["address"] = address

    if "emergency_contact" in data:
        contact, err = validators.validate_emergency_contact(data.get("emergency_contact"))
        if err:
            errors["emergency_contact"] = err
        elif contact != (user.get("emergency_contact") or ""):
            payload["emergency_contact"] = contact

    sensitive = False
    if "email" in data:
        email, err = validators.validate_email(data.get("email"), required=bool(user.get("email")))
        if err:
            errors["email"] = err
        elif email and email != (user.get("email") or ""):
            payload["email"] = email
            sensitive = True

    phone_fields = ("phone_number", "mob", "phone", "country_code")
    if any(k in data for k in phone_fields):
        raw = data.get("phone_number", data.get("mob", data.get("phone")))
        if raw is not None and str(raw).strip() not in ("", "N/A"):
            phone, err = validators.validate_phone(data.get("country_code") or user.get("country_code"), raw, required=True)
            if err:
                errors["phone"] = err
            elif phone["e164"] != (user.get("full_phone_number") or user.get("mob")):
                payload.update({
                    "mob": phone["e164"],
                    "full_phone_number": phone["e164"],
                    "phone_number": phone["phone_number"],
                    "country_code": phone["country_code"],
                    "phone_verified": False,
                    "phone_verified_at": None,
                })
                sensitive = True

    if errors:
        raise AuthError(next(iter(errors.values())), 400, errors, "validation_failed")
    if not payload:
        return public_user(user)

    if sensitive:
        auth_service.verify_current_password(user, data.get("current_password"))
        conflicts: Dict[str, str] = {}
        if payload.get("email") and auth_service._email_taken(sb, payload["email"], user["user_id"]):
            conflicts["email"] = "Another account already uses this email."
        if payload.get("full_phone_number") and auth_service._phone_taken(
                sb, payload["full_phone_number"], payload["phone_number"], user["user_id"]):
            conflicts["phone"] = "Another account already uses this mobile number."
        if conflicts:
            raise AuthError(next(iter(conflicts.values())), 409, conflicts, "already_exists")

    payload["updated_at"] = _now()
    try:
        sb.table("users").update(payload).eq("user_id", user["user_id"]).execute()
    except Exception as exc:
        field = auth_service._is_unique_violation(exc)
        if field:
            msg = "Another account already uses this " + ("email." if field == "email" else "mobile number.")
            raise AuthError(msg, 409, {field if field != "username" else "email": msg}, "already_exists")
        raise
    return public_user({**user, **payload})


# ---------------------------------------------------------------------------
# Photo
# ---------------------------------------------------------------------------

def _sniff_format(raw: bytes) -> Optional[str]:
    if raw[:3] == b"\xff\xd8\xff":
        return "JPEG"
    if raw[:8] == b"\x89PNG\r\n\x1a\n":
        return "PNG"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "WEBP"
    return None


def process_photo(raw: bytes) -> bytes:
    """Validate an uploaded image and return a normalized JPEG. Raises ProfilePhotoError."""
    if not raw:
        raise ProfilePhotoError("No image was received.")
    if len(raw) > MAX_PHOTO_BYTES:
        raise ProfilePhotoError("Image is too large. The maximum size is 5 MB.", 413)
    sniffed = _sniff_format(raw)
    if sniffed not in ALLOWED_FORMATS:
        raise ProfilePhotoError("Only JPG, PNG or WebP images are allowed.", 415)
    try:
        with Image.open(io.BytesIO(raw)) as probe:
            probe.verify()
        img = Image.open(io.BytesIO(raw))
        if img.format not in ALLOWED_FORMATS or img.format != sniffed:
            raise ProfilePhotoError("Only JPG, PNG or WebP images are allowed.", 415)
        if img.width * img.height > MAX_PIXELS or img.width < 32 or img.height < 32:
            raise ProfilePhotoError("Image dimensions are not supported. Use a photo between 32 px and 40 MP.")
        img = ImageOps.exif_transpose(img)
        if img.mode in ("RGBA", "LA", "P"):
            img = img.convert("RGBA")
            background = Image.new("RGB", img.size, (255, 255, 255))
            background.paste(img, mask=img.getchannel("A"))
            img = background
        else:
            img = img.convert("RGB")
        img.thumbnail((OUTPUT_SIZE, OUTPUT_SIZE), Image.LANCZOS)
        out = io.BytesIO()
        img.save(out, format="JPEG", quality=85, optimize=True, progressive=True)  # no EXIF written
        return out.getvalue()
    except ProfilePhotoError:
        raise
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, SyntaxError):
        raise ProfilePhotoError("The file is not a valid image.", 415)


def decode_base64_image(image_base64: str) -> bytes:
    """Legacy JSON upload used by app 1.1.0."""
    data = image_base64 or ""
    if data.strip().startswith("data:") and "," in data:
        data = data.split(",", 1)[1]
    if len(data) > MAX_PHOTO_BYTES * 4 // 3 + 16:
        raise ProfilePhotoError("Image is too large. The maximum size is 5 MB.", 413)
    try:
        return base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        raise ProfilePhotoError("Invalid image data.")


def _ensure_avatar_bucket(sb) -> None:
    try:
        sb.storage.get_bucket(AVATAR_BUCKET)
    except Exception:
        try:
            sb.storage.create_bucket(AVATAR_BUCKET, options={
                "public": True, "file_size_limit": MAX_PHOTO_BYTES, "allowed_mime_types": ["image/jpeg"],
            })
        except Exception as exc:
            logger.info("Avatar bucket create notice: %s", exc)


def _object_path_from_url(url: Optional[str]) -> Optional[str]:
    marker = f"/object/public/{AVATAR_BUCKET}/"
    if url and marker in url:
        return url.split(marker, 1)[1].split("?", 1)[0]
    return None


def _delete_object(sb, path: Optional[str]) -> None:
    if not path:
        return
    try:
        sb.storage.from_(AVATAR_BUCKET).remove([path])
    except Exception:
        logger.warning("Could not delete old avatar object %s", path)


def update_profile_photo(username: str, raw_image: Optional[bytes], supabase=None) -> Dict[str, Any]:
    """Store a new photo (raw bytes) or remove it (None). Returns the public profile."""
    sb = supabase or get_supabase()
    user = _get_user(sb, username)
    if not user:
        raise ProfilePhotoError("Profile not found.", 404)
    old_path = user.get("profile_photo_path") or _object_path_from_url(user.get("profile_photo_url"))

    new_path, new_url = None, None
    if raw_image is not None:
        jpeg = process_photo(raw_image)
        new_path = f"{user['user_id']}/{uuid.uuid4().hex}.jpg"
        _ensure_avatar_bucket(sb)
        try:
            sb.storage.from_(AVATAR_BUCKET).upload(new_path, jpeg, {"content-type": "image/jpeg", "upsert": "false"})
            new_url = sb.storage.from_(AVATAR_BUCKET).get_public_url(new_path)
            if isinstance(new_url, str):
                new_url = new_url.rstrip("?")
        except Exception:
            logger.exception("Avatar upload failed for user %s", user["user_id"])
            raise ProfilePhotoError("Could not store the photo. Please try again.", 502)

    update = {"profile_photo_url": new_url, "profile_photo_path": new_path, "updated_at": _now()}
    try:
        sb.table("users").update(update).eq("user_id", user["user_id"]).execute()
    except Exception:
        logger.exception("profile photo DB update failed for user %s", user["user_id"])
        _delete_object(sb, new_path)  # don't leave an orphaned file
        raise ProfilePhotoError("Could not save the photo. Please try again.", 500)

    if old_path and old_path != new_path:
        _delete_object(sb, old_path)
    return public_user({**user, **update})
