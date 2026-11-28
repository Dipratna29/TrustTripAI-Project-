"""
Admin dashboard analytics computed from live records (no sample data).

For a period of N days (7-365) it returns KPIs with the change versus the previous N days,
daily time series, distributions (orders, complaints, SOS, payments, bookings), top items
and guides, crowd occupancy, SOS response times and the data for the safety map
(SOS points, complaint points, caution/danger zones, verified facilities, crowd zones).

Days are bucketed in the operator's timezone (ANALYTICS_TZ_OFFSET_MINUTES, default IST +330).
"""

import logging
import os
import statistics
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Any, Dict, Iterable, List, Optional

from database import get_supabase
from services.crowd_service import get_locations_with_counts
from services.dashboard_service import booking_bucket, complaint_bucket, order_bucket
from services.safety_zones_service import admin_zones, all_report_zones

logger = logging.getLogger(__name__)

MAX_ROWS = 10000
ALLOWED_DAYS = (7, 14, 30, 90, 180, 365)


def _tz() -> timezone:
    try:
        minutes = int(os.environ.get("ANALYTICS_TZ_OFFSET_MINUTES", "330"))
    except ValueError:
        minutes = 330
    return timezone(timedelta(minutes=minutes))


def _ts(value) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _num(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def _trend(current: float, previous: float) -> Optional[float]:
    """Percent change; None when there is no previous value to compare with."""
    if not previous:
        return None
    return round((current - previous) / previous * 100, 1)


def _in(rows: Iterable[Dict[str, Any]], start: datetime, end: datetime, key: str = "created_at"):
    for r in rows:
        t = _ts(r.get(key))
        if t and start <= t < end:
            yield r


def _fetch(sb, table: str, cols: str, since: Optional[datetime] = None, order_key: str = "created_at"):
    q = sb.table(table).select(cols)
    if since is not None:
        q = q.gte(order_key, since.isoformat())
    return q.order(order_key, desc=True).limit(MAX_ROWS).execute().data or []


def _series(days: int, start_local: date, buckets: Dict[str, Dict[date, float]]) -> List[Dict[str, Any]]:
    out = []
    for i in range(days):
        d = start_local + timedelta(days=i)
        row: Dict[str, Any] = {"date": d.isoformat(), "label": d.strftime("%d %b")}
        for name, values in buckets.items():
            row[name] = round(values.get(d, 0), 2)
        out.append(row)
    return out


def _paid(order: Dict[str, Any]) -> bool:
    """Revenue counts confirmed/completed orders that were not cancelled (COD or paid online)."""
    return order_bucket(order.get("status")) in ("confirmed", "completed")


def build_analytics(days: int = 30, supabase=None, now: Optional[datetime] = None) -> Dict[str, Any]:
    days = days if days in ALLOWED_DAYS else 30
    sb = supabase or get_supabase()
    tz = _tz()
    now = now or datetime.now(timezone.utc)
    today_local = now.astimezone(tz).date()
    start_local = today_local - timedelta(days=days - 1)
    start = datetime.combine(start_local, datetime.min.time(), tz)
    prev_start = start - timedelta(days=days)
    end = now + timedelta(seconds=1)

    users = _fetch(sb, "users", "user_id, created_at, status, phone_verified, locked_until, last_login_at")
    orders = _fetch(sb, "equipment_orders", "id, user_id, equipment_id, quantity, total_price, status, payment_method, created_at", prev_start)
    sos = _fetch(sb, "sos_incidents", "id, status, emergency_type, latitude, longitude, location_name, username, created_at, acknowledged_at, resolved_at", prev_start)
    complaints = _fetch(sb, "complaints", "id, category, status, latitude, longitude, created_at, updated_at", prev_start)
    bookings = _fetch(sb, "guide_bookings", "id, guide_id, status, booking_date, created_at", prev_start)
    try:
        sessions = (sb.table("user_sessions").select("user_id, last_used_at, expires_at").is_("revoked_at", "null")
                    .gte("expires_at", now.isoformat()).limit(MAX_ROWS).execute().data or [])
    except Exception:
        sessions = []

    cur = lambda rows: list(_in(rows, start, end))
    prev = lambda rows: list(_in(rows, prev_start, start))
    c_users, p_users = cur(users), prev(users)
    c_orders, p_orders = cur(orders), prev(orders)
    c_sos, p_sos = cur(sos), prev(sos)
    c_comp, p_comp = cur(complaints), prev(complaints)
    c_book, p_book = cur(bookings), prev(bookings)

    revenue = sum(_num(o.get("total_price")) for o in c_orders if _paid(o))
    prev_revenue = sum(_num(o.get("total_price")) for o in p_orders if _paid(o))

    # SOS response: minutes until an admin acknowledged (or resolved, when never acknowledged)
    responses = []
    for s in c_sos:
        created = _ts(s.get("created_at"))
        handled = _ts(s.get("acknowledged_at")) or _ts(s.get("resolved_at"))
        if created and handled and handled >= created:
            responses.append((handled - created).total_seconds() / 60)

    resolved_comp = sum(1 for c in c_comp if complaint_bucket(c.get("status")) in ("resolved", "rejected"))

    # Daily series (local dates)
    def daily(rows, value=lambda r: 1):
        out: Dict[date, float] = defaultdict(float)
        for r in rows:
            t = _ts(r.get("created_at"))
            if t:
                out[t.astimezone(tz).date()] += value(r)
        return out

    series = _series(days, start_local, {
        "registrations": daily(c_users),
        "orders": daily(c_orders),
        "revenue": daily([o for o in c_orders if _paid(o)], lambda o: _num(o.get("total_price"))),
        "sos": daily(c_sos),
        "complaints": daily(c_comp),
        "bookings": daily(c_book),
    })

    # Names for top lists
    item_ids = {o.get("equipment_id") for o in c_orders if o.get("equipment_id") is not None}
    names: Dict[Any, str] = {}
    if item_ids:
        for table in ("inventory_items", "safety_equipment"):
            try:
                for r in sb.table(table).select("id, name").in_("id", sorted(item_ids)).execute().data or []:
                    names.setdefault(r["id"], r.get("name"))
            except Exception:
                pass
    guide_ids = {b.get("guide_id") for b in c_book if b.get("guide_id") is not None}
    guide_names: Dict[Any, str] = {}
    if guide_ids:
        try:
            guide_names = {r["g_id"]: r.get("name") for r in sb.table("guide").select("g_id, name").in_("g_id", sorted(guide_ids)).execute().data or []}
        except Exception:
            pass

    item_stats: Dict[Any, Dict[str, float]] = defaultdict(lambda: {"quantity": 0, "revenue": 0, "orders": 0})
    for o in c_orders:
        s = item_stats[o.get("equipment_id")]
        s["orders"] += 1
        s["quantity"] += int(o.get("quantity") or 0)
        if _paid(o):
            s["revenue"] += _num(o.get("total_price"))
    top_items = sorted(
        ({"name": names.get(k) or f"Item #{k}", **{kk: round(vv, 2) for kk, vv in v.items()}} for k, v in item_stats.items()),
        key=lambda x: (-x["revenue"], -x["quantity"]))[:8]

    guide_counts = Counter(b.get("guide_id") for b in c_book if booking_bucket(b.get("status"), b.get("booking_date")) != "cancelled")
    top_guides = [{"name": guide_names.get(g) or f"Guide #{g}", "bookings": n} for g, n in guide_counts.most_common(6)]

    def dist(rows, fn):
        return [{"name": k, "value": v} for k, v in Counter(fn(r) for r in rows).most_common()]

    hour_counts = Counter()
    for s in c_sos:
        t = _ts(s.get("created_at"))
        if t:
            hour_counts[t.astimezone(tz).hour] += 1

    # Crowd zones
    try:
        crowd = get_locations_with_counts() or []
    except Exception:
        crowd = []
    crowd_rows = [{
        "id": z.get("location_id"),
        "name": z.get("location_name"),
        "latitude": z.get("latitude"),
        "longitude": z.get("longitude"),
        "radius_m": z.get("radius_meters"),
        "occupancy": round(_num(z.get("occupancy_percentage"))),
        "count": z.get("crowd_count") or 0,
        "capacity": z.get("capacity"),
        "status": str(z.get("crowd_status") or "LOW").upper(),
    } for z in crowd]

    try:
        facilities = (sb.table("facilities").select("id, name, category, latitude, longitude, is_verified, status")
                      .limit(2000).execute().data or [])
    except Exception:
        facilities = []
    try:
        zones = all_report_zones(sb, now)
    except Exception:
        logger.warning("Safety zones unavailable for analytics")
        zones = []
    marked = admin_zones(sb, now)

    active_session_users = len({s.get("user_id") for s in sessions})
    active_users_period = sum(1 for u in users if (_ts(u.get("last_login_at")) or datetime.min.replace(tzinfo=timezone.utc)) >= start)
    pending_sos = sum(1 for s in sos if str(s.get("status") or "").upper() in ("ACTIVE", "ACKNOWLEDGED"))

    return {
        "period": {"days": days, "start": start_local.isoformat(), "end": today_local.isoformat(), "timezone_offset_minutes": int(tz.utcoffset(None).total_seconds() // 60)},
        "kpis": {
            "users_total": len(users),
            "new_users": len(c_users), "new_users_trend": _trend(len(c_users), len(p_users)),
            "active_users": active_users_period,
            "signed_in_now": active_session_users,
            "verified_phones": sum(1 for u in users if u.get("phone_verified")),
            "locked_accounts": sum(1 for u in users if (_ts(u.get("locked_until")) or now) > now),
            "suspended_users": sum(1 for u in users if str(u.get("status") or "ACTIVE").upper() != "ACTIVE"),
            "orders": len(c_orders), "orders_trend": _trend(len(c_orders), len(p_orders)),
            "revenue": round(revenue, 2), "revenue_trend": _trend(revenue, prev_revenue),
            "avg_order_value": round(revenue / max(1, sum(1 for o in c_orders if _paid(o))), 2) if c_orders else 0,
            "sos": len(c_sos), "sos_trend": _trend(len(c_sos), len(p_sos)),
            "sos_open": pending_sos,
            "sos_median_response_min": round(statistics.median(responses), 1) if responses else None,
            "complaints": len(c_comp), "complaints_trend": _trend(len(c_comp), len(p_comp)),
            "complaint_resolution_rate": round(resolved_comp / len(c_comp) * 100, 1) if c_comp else None,
            "bookings": len(c_book), "bookings_trend": _trend(len(c_book), len(p_book)),
            "danger_zones": sum(1 for z in zones + marked if z["level"] == "danger"),
            "caution_zones": sum(1 for z in zones + marked if z["level"] == "caution"),
        },
        "series": series,
        "distributions": {
            "orders_by_status": dist(c_orders, lambda o: order_bucket(o.get("status"))),
            "payment_methods": dist(c_orders, lambda o: "Online (Razorpay)" if str(o.get("payment_method") or "").lower() in ("razorpay", "online", "upi", "card") else "Cash on Delivery" if "cod" in str(o.get("payment_method") or o.get("status") or "").lower() else (o.get("payment_method") or "Not recorded")),
            "complaints_by_category": dist(c_comp, lambda c: c.get("category") or "General"),
            "complaints_by_status": dist(c_comp, lambda c: complaint_bucket(c.get("status"))),
            "sos_by_status": dist(c_sos, lambda s: str(s.get("status") or "ACTIVE").upper()),
            "sos_by_type": dist(c_sos, lambda s: s.get("emergency_type") or "General SOS"),
            "sos_by_hour": [{"hour": h, "label": f"{h:02d}:00", "value": hour_counts.get(h, 0)} for h in range(24)],
            "bookings_by_status": dist(c_book, lambda b: booking_bucket(b.get("status"), b.get("booking_date"))),
        },
        "top_items": top_items,
        "top_guides": top_guides,
        "crowd": sorted(crowd_rows, key=lambda z: -z["occupancy"]),
        "map": {
            "sos": [{"id": s["id"], "latitude": s["latitude"], "longitude": s["longitude"], "status": str(s.get("status") or "").upper(),
                     "type": s.get("emergency_type"), "username": s.get("username"), "created_at": s.get("created_at"),
                     "location_name": s.get("location_name")}
                    for s in c_sos if s.get("latitude") is not None and s.get("longitude") is not None],
            "complaints": [{"id": c["id"], "latitude": c["latitude"], "longitude": c["longitude"], "category": c.get("category"),
                            "status": c.get("status"), "created_at": c.get("created_at")}
                           for c in c_comp if c.get("latitude") is not None and c.get("longitude") is not None],
            "zones": zones,
            "admin_zones": [{"id": z["id"], "title": z.get("title"), "level": z["level"], "latitude": z["latitude"],
                             "longitude": z["longitude"], "radius_m": z.get("radius_m") or 300, "reason": z.get("reason")}
                            for z in marked],
            "facilities": [f for f in facilities if f.get("latitude") is not None and f.get("longitude") is not None],
            "crowd": [z for z in crowd_rows if z["latitude"] is not None],
        },
        "generated_at": now.isoformat(),
    }
