import logging
import os

from flask import Flask, jsonify
from flask_cors import CORS
from config import Config

# Import blueprints from the routes package
from routes.auth_routes import auth_bp
from routes.profile_routes import profile_bp
from routes.complaint_routes import complaint_bp
from routes.guide_routes import guide_bp
from routes.equipment_routes import equipment_bp
from routes.translate import translate_bp
from routes.crowd_routes import crowd_bp
from routes.device_routes import device_bp
from routes.payment_routes import payment_bp
from routes.admin_routes import admin_bp
from routes.sos_routes import sos_bp
from routes.offer_routes import offer_bp
from routes.chatbot_routes import chatbot_bp
from routes.ai_routes import ai_bp
from routes.notification_routes import notification_bp
from routes.admin_event_routes import admin_events_bp
from routes.ocr_routes import ocr_bp
from routes.location_routes import location_bp
from routes.dashboard_routes import dashboard_bp
from routes.admin_extra_routes import admin_extra_bp
from routes.admin_safety_routes import admin_safety_bp
from routes.admin_media_routes import admin_media_bp
from routes.admin_presence_routes import admin_presence_bp
from routes.trip_routes import trip_bp

from database.supabase_client import check_supabase_connection

# Initialize Flask app
logging.basicConfig(level=getattr(logging, Config.LOG_LEVEL, logging.INFO), format="%(asctime)s %(levelname)s %(name)s %(message)s")
if Config.ENVIRONMENT in {"production", "staging"}:
    Config.validate()
app = Flask(__name__)
# Reject request bodies over 7 MB: a 5 MB profile photo plus multipart/base64 overhead
app.config["MAX_CONTENT_LENGTH"] = 7 * 1024 * 1024

if Config.TRUST_PROXY:
    # Render/Railway/Fly terminate TLS at a proxy; trust its X-Forwarded-* headers
    from werkzeug.middleware.proxy_fix import ProxyFix
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)

_cors_origins = [o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",") if o.strip()]
# The mobile app is not subject to CORS; restrict browser origins (admin panel) when configured
CORS(app, origins=_cors_origins or "*")

# Register all Blueprints
app.register_blueprint(auth_bp)
app.register_blueprint(profile_bp)
app.register_blueprint(complaint_bp)
app.register_blueprint(guide_bp)
app.register_blueprint(equipment_bp)
app.register_blueprint(translate_bp)
app.register_blueprint(crowd_bp)
app.register_blueprint(device_bp)
app.register_blueprint(payment_bp)
app.register_blueprint(admin_bp)
app.register_blueprint(sos_bp)
app.register_blueprint(offer_bp)
app.register_blueprint(chatbot_bp)
app.register_blueprint(ai_bp)
app.register_blueprint(notification_bp)
app.register_blueprint(admin_events_bp)
app.register_blueprint(ocr_bp)
app.register_blueprint(location_bp)
app.register_blueprint(dashboard_bp)
app.register_blueprint(admin_extra_bp)
app.register_blueprint(admin_safety_bp)
app.register_blueprint(admin_media_bp)
app.register_blueprint(admin_presence_bp)
app.register_blueprint(trip_bp)

@app.route("/", methods=["GET"])
def index():
    """Welcome index route for status checks."""
    return jsonify({
        "status": "online",
        "app": "TrustTrip API",
        "version": "1.0.0"
    })

@app.errorhandler(413)
def payload_too_large(_err):
    return jsonify({"success": False, "message": "Upload is too large. The maximum photo size is 5 MB."}), 413


@app.errorhandler(404)
def not_found(_err):
    return jsonify({"success": False, "message": "Not found"}), 404


@app.errorhandler(500)
def server_error(_err):
    logging.getLogger(__name__).exception("Unhandled server error")
    return jsonify({"success": False, "message": "Internal server error"}), 500


@app.route("/health", methods=["GET"])
def health():
    """Health check verifying API operational status and Supabase connectivity."""
    db_connected = check_supabase_connection()
    return jsonify({
        "status": "ok" if db_connected else "degraded",
        "database": "supabase",
        "connected": db_connected
    }), (200 if db_connected else 503)

if __name__ == "__main__":
    # Start Flask API using configurations loaded from environment
    app.run(host="0.0.0.0", port=Config.PORT, debug=Config.DEBUG)
