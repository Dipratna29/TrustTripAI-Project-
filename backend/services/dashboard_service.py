"""
Per-user Home and Dashboard aggregation. Every query is filtered by the signed-in user's
id/username (taken from the session, never from the request), so one traveler can never
see another's orders, complaints, bookings, notifications or SOS details.

Status values stored by the app/admin panel are free text (e.g. "Confirmed (COD)",
"In_Progress"); they are normalized into a small set of buckets for counting.
"""

import logging
from datetime import date, datetime, timezone
from typing import Any, Dict, List, Optional

from database import get_supabase

logger = logging.getLogger(__name__)

MAX_ROWS = 500

ORDER_BUCKETS = ("pending", "confirmed", "completed", "cancelled")
COMPLAINT_BUCKETS = ("open", "in_progress", "resolved", "rejected")
BOOKING_BUCKETS = ("pending", "confirmed", "upcoming", "completed", "cancelled")

SAFETY_NOTIFICATION_TYPES = ["emergency", "sos", "emergency_alert", "sos_update", "sos_dispatched",
                             "safety", "safety_alert", "crowd_alert", "hazard"]


def _norm(status) -> str:
    return str(status or "").strip().lower().replace("-", " ").replace("_", " ")


def order_bucket(status) -> str:
    s = _norm(status)
    if any(w in s for w in ("cancel", "refund", "fail", "reject")):
        return "cancelled"
    if any(w in s for w in ("deliver", "complete")):
        return "completed"
    if any(w in s for w in ("confirm", "process", "ship", "dispatch", "paid")):
        return "confirmed"
    return "pending"


def complaint_bucket(status) -> str:
    s = _norm(status)
    if "progress" in s or "assign" in s or "investigat" in s or "review" in s:
        return "in_progress"
    if "resolv" in s or s == "closed" or "complete" in s:
        return "resolved"
    if "reject" in s or "invalid" in s or "dismiss" in s:
        return "rejected"
    return "open"


def _parse_date(value) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.fromisoformat(str(value).replace("Z", "+00:00")).date()
    except ValueError:
        try:
            return date.fromisoformat(str(value)[:10])
        except ValueError:
            return None


def booking_bucket(status, booking_date, today: Optional[date] = None) -> str:
    s = _norm(status)
    today = today or datetime.now(timezone.utc).date()
    if "cancel" in s or "reject" in s:
        return "cancelled"
    if "complete" in s:
        return "completed"
    if "pending" in s or "request" in s:
        return "pending"
    d = _parse_date(booking_date)
    if d and d < today:
        return "completed"  # a confirmed booking whose day has passed
    return "upcoming"


def _counts(items: List[Dict[str, Any]], buckets) -> Dict[str, int]:
    out = {b: 0 for b in buckets}
    out["total"] = len(items)
    for it in items:
        out[it["bucket"]] = out.get(it["bucket"], 0) + 1
    return out


def _name_map(sb, table: str, key: str, ids) -> Dict[Any, str]:
    ids = sorted({i for i in ids if i is not None})
    if not ids:
        return {}
    try:
        rows = sb.table(table).select(f"{key}, name").in_(key, ids).execute().data or []
        return {r[key]: r.get("name") for r in rows}
    except Exception:
        logger.warning("Name lookup in %s failed", table)
        return {}


# ---------------------------------------------------------------------------

def get_orders(sb, user_id: int) -> List[Dict[str, Any]]:
    rows = (sb.table("equipment_orders")
            .select("id, equipment_id, quantity, total_price, status, payment_method, payment_status, created_at, updated_at")
            .eq("user_id", int(user_id)).order("created_at", desc=True).limit(MAX_ROWS).execute().data or [])
    names = _name_map(sb, "inventory_items", "id", [r.get("equipment_id") for r in rows])
    missing = [r.get("equipment_id") for r in rows if r.get("equipment_id") not in names]
    names.update(_name_map(sb, "safety_equipment", "id", missing))
    return [{
        "id": r["id"],
        "reference": f"ORD-{r['id']}",
        "item_name": names.get(r.get("equipment_id")) or f"Item #{r.get('equipment_id')}",
        "quantity": r.get("quantity"),
        "total_price": r.get("total_price"),
        "status": r.get("status") or "Pending",
        "bucket": order_bucket(r.get("status")),
        "payment_method": r.get("payment_method"),
        "payment_status": r.get("payment_status"),
        "created_at": r.get("created_at"),
        "updated_at": r.get("updated_at"),
    } for r in rows]


def get_complaints(sb, username: str) -> List[Dict[str, Any]]:
    rows = (sb.table("complaints")
            .select("id, category, status, priority, admin_response, created_at, updated_at")
            .eq("username", username).order("created_at", desc=True).limit(MAX_ROWS).execute().data or [])
    return [{
        "id": r["id"],
        "reference": f"CMP-{r['id']}",
        "category": r.get("category") or "General",
        "status": r.get("status") or "Pending",
        "bucket": complaint_bucket(r.get("status")),
        "priority": r.get("priority"),
        "has_response": bool(r.get("admin_response")),
        "created_at": r.get("created_at"),
        "updated_at": r.get("updated_at"),
    } for r in rows]


def get_bookings(sb, username: str, today: Optional[date] = None) -> List[Dict[str, Any]]:
    rows = (sb.table("guide_bookings")
            .select("id, guide_id, booking_date, status, created_at")
            .eq("username", username).order("created_at", desc=True).limit(MAX_ROWS).execute().data or [])
    names = _name_map(sb, "guide", "g_id", [r.get("guide_id") for r in rows])
    return [{
        "id": r["id"],
        "reference": f"GB-{r['id']}",
        "guide_id": r.get("guide_id"),
        "guide_name": names.get(r.get("guide_id")) or f"Guide #{r.get('guide_id')}",
        "booking_date": r.get("booking_date"),
        "booking_time": None,  # bookings are made per day; no time is recorded
        "status": r.get("status") or "Booked",
        "bucket": booking_bucket(r.get("status"), r.get("booking_date"), today),
        "created_at": r.get("created_at"),
    } for r in rows]


def build_activity(orders, complaints, bookings) -> List[Dict[str, Any]]:
    events: List[Dict[str, Any]] = []
    for o in orders:
        events.append({"type": "order", "ref_id": o["id"], "title": f"Order placed: {o['item_name']}",
                       "detail": f"{o['reference']} · {o['status']}", "status": o["status"], "at": o["created_at"]})
        if o.get("updated_at") and o["updated_at"] != o["created_at"] and o["bucket"] != "pending":
            events.append({"type": "order", "ref_id": o["id"], "title": f"Order {o['status'].lower()}",
                           "detail": f"{o['reference']} · {o['item_name']}", "status": o["status"], "at": o["updated_at"]})
    for c in complaints:
        events.append({"type": "complaint", "ref_id": c["id"], "title": f"Complaint submitted: {c['category']}",
                       "detail": f"{c['reference']} · {c['status']}", "status": c["status"], "at": c["created_at"]})
        if c.get("updated_at") and c["updated_at"] != c["created_at"] and c["bucket"] != "open":
            events.append({"type": "complaint", "ref_id": c["id"], "title": f"Complaint {c['status'].replace('_', ' ').lower()}",
                           "detail": f"{c['reference']} · {c['category']}", "status": c["status"], "at": c["updated_at"]})
    for b in bookings:
        verb = {"cancelled": "Guide booking cancelled", "pending": "Guide booking requested",
                "completed": "Guide booking completed"}.get(b["bucket"], "Guide booked")
        events.append({"type": "booking", "ref_id": b["id"], "title": f"{verb}: {b['guide_name']}",
                       "detail": f"{b['reference']} · {b['booking_date'] or 'date not set'}", "status": b["status"],
                       "at": b["created_at"]})
    events = [e for e in events if e.get("at")]
    events.sort(key=lambda e: str(e["at"]), reverse=True)
    return events


def dashboard_summary(user_id: int, username: str, activity_offset: int = 0, activity_limit: int = 15,
                      supabase=None) -> Dict[str, Any]:
    sb = supabase or get_supabase()
    orders = get_orders(sb, user_id)
    complaints = get_complaints(sb, username)
    bookings = get_bookings(sb, username)
    activity = build_activity(orders, complaints, bookings)
    activity_limit = max(1, min(int(activity_limit), 50))
    activity_offset = max(0, int(activity_offset))
    return {
        "orders": {"counts": _counts(orders, ORDER_BUCKETS), "recent": orders[:5]},
        "complaints": {"counts": _counts(complaints, COMPLAINT_BUCKETS), "recent": complaints[:5]},
        "bookings": {"counts": _counts(bookings, BOOKING_BUCKETS), "recent": bookings[:5]},
        "activity": {
            "items": activity[activity_offset: activity_offset + activity_limit],
            "total": len(activity),
            "offset": activity_offset,
            "has_more": activity_offset + activity_limit < len(activity),
        },
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }


def home_summary(user_id: int, supabase=None) -> Dict[str, Any]:
    """Unread notifications, the active SOS (if one really exists) and recent unread safety alerts."""
    sb = supabase or get_supabase()
    unread = (sb.table("notifications").select("notification_id", count="exact")
              .eq("user_id", int(user_id)).eq("is_read", False).execute())
    sos_rows = (sb.table("sos_incidents")
                .select("id, status, emergency_type, location_name, created_at, acknowledged_at, acknowledged_admin_name")
                .eq("user_id", int(user_id)).order("created_at", desc=True).limit(5).execute().data or [])
    active = next((r for r in sos_rows if str(r.get("status") or "").upper() in ("ACTIVE", "ACKNOWLEDGED")), None)
    alerts = (sb.table("notifications").select("notification_id, notification_type, title, body, created_at")
              .eq("user_id", int(user_id)).eq("is_read", False).in_("notification_type", SAFETY_NOTIFICATION_TYPES)
              .order("created_at", desc=True).limit(3).execute().data or [])
    return {
        "unread_notifications": unread.count or 0,
        "active_sos": active,
        "safety_alerts": alerts,
        "generated_at": datetime.now(timezone.utc).isoformat(),
    }
