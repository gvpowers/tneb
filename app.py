"""
TN EB Calculator — Tamil Nadu Electricity Bill Calculator
=========================================================

A lightweight Flask application with:
  - SQLite database (instance/tn_eb.db)
  - User registration / login / logout (Werkzeug password hashing)
  - Two calculation methods: meter readings or direct consumed units
  - TN EB tariff slab calculation
  - Saved per-user calculation history (with delete / clear)
  - PWA support (manifest + service worker)

Requires: Flask, Flask-SQLAlchemy, Flask-Login, gunicorn
"""

import math
import os
import re
from datetime import datetime, timezone

from flask import (
    Flask,
    flash,
    jsonify,
    redirect,
    render_template,
    request,
    url_for,
)
from flask_login import (
    LoginManager,
    UserMixin,
    current_user,
    login_required,
    login_user,
    logout_user,
)
from flask_sqlalchemy import SQLAlchemy
from werkzeug.security import check_password_hash, generate_password_hash

# ---------------------------------------------------------------------------
# Application configuration
# ---------------------------------------------------------------------------

basedir = os.path.abspath(os.path.dirname(__file__))

app = Flask(__name__)

# Secret key: set SECRET_KEY in the environment for production.
app.config["SECRET_KEY"] = os.environ.get(
    "SECRET_KEY", "dev-only-secret-key-change-me"
)

# SQLite database stored inside the instance/ folder (instance/tn_eb.db).
app.config["SQLALCHEMY_DATABASE_URI"] = "sqlite:///" + os.path.join(
    app.instance_path, "tn_eb.db"
)
app.config["SQLALCHEMY_TRACK_MODIFICATIONS"] = False
app.config["JSON_SORT_KEYS"] = False

db = SQLAlchemy(app)

login_manager = LoginManager(app)
login_manager.login_view = "login"
login_manager.login_message = "Please log in to continue."
login_manager.login_message_category = "error"


@login_manager.unauthorized_handler
def unauthorized():
    """Return JSON for API calls, redirect humans to the login page."""
    if request.accept_mimetypes.best == "application/json":
        return jsonify({"error": "Please log in to continue."}), 401
    flash("Please log in to continue.", "error")
    return redirect(url_for("login", next=request.path))


def utcnow():
    """Naive UTC timestamp for database defaults."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


# ---------------------------------------------------------------------------
# Database models
# ---------------------------------------------------------------------------


class User(UserMixin, db.Model):
    id = db.Column(db.Integer, primary_key=True)
    username = db.Column(db.String(64), unique=True, nullable=False, index=True)
    password_hash = db.Column(db.String(255), nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow, nullable=False)

    calculations = db.relationship(
        "Calculation",
        backref="user",
        lazy=True,
        cascade="all, delete-orphan",
    )

    def set_password(self, password):
        self.password_hash = generate_password_hash(password)

    def check_password(self, password):
        return check_password_hash(self.password_hash, password)


class Calculation(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(
        db.Integer, db.ForeignKey("user.id"), nullable=False, index=True
    )
    method = db.Column(db.String(8), nullable=False)  # "meter" or "units"
    previous_reading = db.Column(db.Float, nullable=True)  # NULL for direct units
    current_reading = db.Column(db.Float, nullable=True)   # NULL for direct units
    units_consumed = db.Column(db.Float, nullable=False)
    tariff_category = db.Column(db.String(40), nullable=False)
    energy_charge = db.Column(db.Float, nullable=False)
    created_at = db.Column(db.DateTime, default=utcnow, nullable=False)


@login_manager.user_loader
def load_user(user_id):
    return db.session.get(User, int(user_id))


# ---------------------------------------------------------------------------
# TN EB tariff calculation (TNPDCL / LT-I-A "LA1A" telescopic slabs)
# ---------------------------------------------------------------------------

# To update slab rates or subsidy rules later, edit the values below —
# they are the single source of truth for the whole bill computation.

TARIFF = {
    # Tariff code printed on the bill.
    "code": "LA1A",
    # Telescopic CC (consumption) charges:
    #   (units_in_band, rate_per_unit)  — consumption is always charged
    #   slab by slab, never all units at the highest rate.
    "slabs": [
        (100, 0.00),   #  1-100   units: free
        (300, 4.70),   # 101-400  units
        (100, 6.30),   # 401-500  units
        (100, 8.40),   # 501-600  units
        (200, 9.45),   # 601-800  units
        (200, 10.50),  # 801-1000 units
        (None, 11.55),  # 1001+    units: no upper limit
    ],
    # Government CC subsidy per unit consumed.
    # NOTE: this is a per-unit amount, NOT a percentage and NOT a flat
    # amount — so a 600-unit bill gets 600 x 0.25 = Rs 150, a 500-unit
    # bill gets 500 x 0.25 = Rs 125, etc.
    "cc_subsidy_per_unit": 0.25,
    # Additional "new subsidy" scheme: the first N units are subsidised.
    "cc_new_subsidy": {
        "units": 100,
        "rate_per_unit": 4.95,  # 100 x 4.95 = Rs 495
    },
}


def calculate_bill(units):
    """Compute the full TNPDCL bill breakdown for the given consumed units.

    The result keeps every subsidy as a separate component:

        CC Charges            = telescopic slab sum
        Total Current Charges = CC Charges + CC Subsidy + CC New Subsidy
        CC Subsidy            = units x cc_subsidy_per_unit
        Net Current Charges   = Total Current Charges - CC Subsidy
        CC New Subsidy        = first N units x new-subsidy rate
        Net Amount            = Net Current Charges - CC New Subsidy

    Returns a dict with the breakdown plus a per-slab row list.
    """
    config = TARIFF["slabs"]
    remaining = units
    cc_charge = 0.0
    slab_rows = []
    band_start = 1

    for limit, rate in config:
        if remaining <= 0:
            break
        count = remaining if limit is None else min(remaining, limit)
        open_ended = limit is None
        amount = round(count * rate, 2)
        slab_rows.append(
            {
                "from": band_start,
                "to": None if open_ended else band_start + count - 1,
                "units": count,
                "rate": rate,
                "amount": amount,
            }
        )
        cc_charge += amount
        remaining -= count
        band_start += count

    cc_charge = round(cc_charge, 2) if units > 0 else 0.0

    cc_subsidy = round(units * TARIFF["cc_subsidy_per_unit"], 2)
    new_subsidy_units = min(units, TARIFF["cc_new_subsidy"]["units"])
    cc_new_subsidy = round(
        new_subsidy_units * TARIFF["cc_new_subsidy"]["rate_per_unit"], 2
    )

    total_current_charges = round(
        cc_charge + cc_subsidy + cc_new_subsidy, 2
    )
    net_current_charges = round(total_current_charges - cc_subsidy, 2)
    net_amount = round(net_current_charges - cc_new_subsidy, 2)

    return {
        "units": units,
        "tariff": TARIFF["code"],
        "slabs": slab_rows,
        "cc_charge": cc_charge,
        "cc_subsidy": cc_subsidy,
        "new_subsidy_units": new_subsidy_units,
        "cc_new_subsidy": cc_new_subsidy,
        "total_current_charges": total_current_charges,
        "net_current_charges": net_current_charges,
        "net_amount": net_amount,
    }


# ---------------------------------------------------------------------------
# Formatting helpers
# ---------------------------------------------------------------------------


def format_currency(amount):
    """Format a number as an Indian Rupee string, e.g. 544.73 -> '₹544.73'."""
    return f"\u20b9{amount:,.2f}"


def format_reading(value):
    """Trim trailing zeros from a meter reading for display."""
    if value is None:
        return "—"
    return f"{value:.2f}".rstrip("0").rstrip(".")


# ---------------------------------------------------------------------------
# Authentication routes
# ---------------------------------------------------------------------------

USERNAME_RE = re.compile(r"^[A-Za-z0-9_]{3,32}$")


def safe_next(target):
    """Return target only if it is a safe, same-site relative path.

    Blocks external redirects (https://..., //host, /\\host, etc.).
    """
    if not target or not isinstance(target, str):
        return None
    if not target.startswith("/"):
        return None
    if target.startswith("//") or target.startswith("/\\"):
        return None
    if "://" in target:
        return None
    return target


@app.route("/")
def index():
    """Public landing page: the calculator itself (no login required)."""
    return render_template("index.html")


@app.route("/calculator")
def calculator():
    """Alias of the public calculator page."""
    return render_template("index.html")


@app.route("/login", methods=["GET", "POST"])
def login():
    if current_user.is_authenticated:
        return redirect(url_for("calculator"))

    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")

        user = User.query.filter_by(username=username).first()
        if user is None or not user.check_password(password):
            flash("Invalid username or password.", "error")
            nxt = request.args.get("next")
            return redirect(
                url_for("login", next=nxt) if nxt else url_for("login")
            )

        login_user(user)

        # Only follow a safe relative "next" parameter, never an external URL.
        nxt = safe_next(request.args.get("next"))
        if not nxt:
            nxt = url_for("calculator")
        return redirect(nxt)

    return render_template(
        "login.html", next=safe_next(request.args.get("next")) or ""
    )


@app.route("/register", methods=["GET", "POST"])
def register():
    if current_user.is_authenticated:
        return redirect(url_for("calculator"))

    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        confirm = request.form.get("confirm", "")

        errors = []

        if not username:
            errors.append("Username is required.")
        elif not USERNAME_RE.match(username):
            errors.append(
                "Username must be 3-32 characters using letters, "
                "numbers, or underscores."
            )

        if not password:
            errors.append("Password is required.")
        elif len(password) < 6:
            errors.append("Password must be at least 6 characters.")

        if not confirm:
            errors.append("Please confirm your password.")
        elif password != confirm:
            errors.append("Passwords do not match.")

        if User.query.filter_by(username=username).first():
            errors.append("That username is already taken.")

        if errors:
            for error in errors:
                flash(error, "error")
            return render_template("register.html", username=username)

        user = User(username=username)
        user.set_password(password)
        db.session.add(user)

        try:
            db.session.commit()
        except Exception:
            db.session.rollback()
            flash("Could not create the account. Please try again.", "error")
            return render_template("register.html", username=username)

        login_user(user)
        flash("Account created successfully.", "success")
        return redirect(url_for("calculator"))

    return render_template("register.html")


@app.route("/logout", methods=["POST"])
@login_required
def logout():
    logout_user()
    return redirect(url_for("login"))


# ---------------------------------------------------------------------------
# Calculator routes
# ---------------------------------------------------------------------------


def parse_calculation_input(data):
    """
    Validate a calculation request (shared by /calculate and /save).

    Meter method payload:
        {"method": "meter", "previous": "30450.2", "current": "30766.1"}

    Direct units payload:
        {"method": "units", "units": "315.9"}

    Returns (result_dict, None) on success, or (None, error_message).
    """
    if data is None or not isinstance(data, dict):
        return None, "Invalid request."

    method = data.get("method")
    if method not in ("meter", "units"):
        return None, "Unknown calculation method."

    previous = current = None

    if method == "meter":
        prev_raw = data.get("previous")
        curr_raw = data.get("current")

        if prev_raw in (None, "") or curr_raw in (None, ""):
            return None, "Both previous and current readings are required."

        try:
            previous = float(prev_raw)
            current = float(curr_raw)
        except (TypeError, ValueError):
            return None, "Please enter valid numeric meter readings."

        if not (math.isfinite(previous) and math.isfinite(current)):
            return None, "Please enter valid numeric meter readings."

        if previous < 0 or current < 0:
            return None, "Meter readings cannot be negative."

        if current < previous:
            return None, "Current reading cannot be lower than previous reading."

        units = round(current - previous, 2)

    else:  # method == "units"
        units_raw = data.get("units")

        if units_raw in (None, ""):
            return None, "Please enter the consumed units."

        try:
            units = float(units_raw)
        except (TypeError, ValueError):
            return None, "Please enter a valid numeric value for consumed units."

        if not math.isfinite(units):
            return None, "Please enter a valid numeric value for consumed units."

        if units < 0:
            return None, "Consumed units cannot be negative."

    # Round once, consistently, so the billed amount always matches the
    # value shown to the user (e.g. 315.905 -> 315.91 is billed, not 315.905).
    units = round(units, 2)

    if units > 1_000_000:
        return None, "The value is unreasonably large. Please check your input."

    result = calculate_bill(units)
    result["method"] = method
    result["previous"] = previous
    result["current"] = current
    return result, None


def format_number(value):
    """Display a number the way the TNPDCL bill does: 600 -> '600.0'."""
    if value is None:
        return "—"
    if float(value).is_integer():
        return f"{int(value)}.0"
    return ("%.2f" % value).rstrip("0").rstrip(".")


def format_boundary(value):
    """Display a slab boundary: 100 -> '100', 315.9 -> '315.9', None -> '∞'."""
    if value is None:
        return "\u221e"
    if float(value).is_integer():
        return str(int(value))
    return ("%.2f" % value).rstrip("0").rstrip(".")


def serialize_result(result):
    """Format a computed result dict ready for JSON."""
    return {
        "tariff": result["tariff"],
        "units": format_number(result["units"]),
        "cc_charge": format_currency(result["cc_charge"]),
        "cc_subsidy": format_currency(result["cc_subsidy"]),
        "new_subsidy_units": result["new_subsidy_units"],
        "cc_new_subsidy": format_currency(result["cc_new_subsidy"]),
        "total_current_charges": format_currency(
            result["total_current_charges"]
        ),
        "net_current_charges": format_currency(result["net_current_charges"]),
        "net_amount": format_currency(result["net_amount"]),
        "slabs": [
            {
                "from": format_boundary(s["from"]),
                "to": format_boundary(s["to"]),
                "units": f"{s['units']:.2f}",
                "rate": format_currency(s["rate"]),
                "amount": format_currency(s["amount"]),
            }
            for s in result["slabs"]
        ],
    }


@app.route("/calculate", methods=["POST"])
def calculate():
    """
    PUBLIC endpoint used by the calculator page.

    Computes the bill in Python. Does NOT save anything to the
    database — anonymous usage stays anonymous. Saving happens
    explicitly through /save (login required).
    """
    data = request.get_json(silent=True)
    result, error = parse_calculation_input(data)
    if error:
        return jsonify({"error": error}), 400
    return jsonify(serialize_result(result))


@app.route("/save", methods=["POST"])
@login_required
def save_calculation():
    """
    Explicitly save a calculation to the signed-in user's history.

    The payload is re-validated and re-computed server-side so a
    client can never store fabricated results.
    """
    data = request.get_json(silent=True)
    result, error = parse_calculation_input(data)
    if error:
        return jsonify({"error": error}), 400

    record = Calculation(
        user_id=current_user.id,
        method=result["method"],
        previous_reading=result["previous"],
        current_reading=result["current"],
        units_consumed=result["units"],
        tariff_category=result["tariff"],
        # The payable sum, i.e. Net Amount after all subsidies.
        energy_charge=result["net_amount"],
    )
    db.session.add(record)

    try:
        db.session.commit()
    except Exception:
        db.session.rollback()
        return jsonify(
            {"error": "Could not save the calculation. Please try again."}
        ), 500

    return jsonify({"saved": True, "id": record.id})


# ---------------------------------------------------------------------------
# History routes
# ---------------------------------------------------------------------------


@app.route("/history")
@login_required
def history():
    records = (
        db.session.query(Calculation)
        .filter(Calculation.user_id == current_user.id)
        .order_by(Calculation.created_at.desc(), Calculation.id.desc())
        .all()
    )

    items = [
        {
            "id": c.id,
            "method": c.method,
            "method_label": "Meter Readings" if c.method == "meter" else "Direct Units",
            "tariff": c.tariff_category,
            "previous": format_reading(c.previous_reading),
            "current": format_reading(c.current_reading),
            "units": f"{c.units_consumed:.2f}",
            "charge": format_currency(c.energy_charge),
            "date": c.created_at.strftime("%d %b %Y"),
            "time": c.created_at.strftime("%H:%M"),
        }
        for c in records
    ]

    return render_template("history.html", records=items)


@app.route("/history/delete/<int:record_id>", methods=["POST"])
@login_required
def delete_record(record_id):
    # Fetch + verify ownership before deleting.
    record = db.session.get(Calculation, record_id)
    if record is None or record.user_id != current_user.id:
        flash("Record not found.", "error")
        return redirect(url_for("history"))

    db.session.delete(record)
    db.session.commit()
    flash("Calculation deleted.", "success")
    return redirect(url_for("history"))


@app.route("/history/clear", methods=["POST"])
@login_required
def clear_history():
    db.session.query(Calculation).filter(
        Calculation.user_id == current_user.id
    ).delete()
    db.session.commit()
    flash("History cleared.", "success")
    return redirect(url_for("history"))


@app.route("/my-calculations")
def my_calculations():
    """
    Client-side history view. Works for anonymous users — records are
    stored in the browser (localStorage) by app.js. Logged-in users use
    the server-backed /history page instead.
    """
    return render_template("local_history.html")


# ---------------------------------------------------------------------------
# Error handling
# ---------------------------------------------------------------------------


@app.errorhandler(404)
def not_found(_error):
    return (
        render_template(
            "error.html",
            code=404,
            message="The page you are looking for does not exist.",
        ),
        404,
    )


@app.errorhandler(500)
def internal_error(_error):
    db.session.rollback()
    return (
        render_template(
            "error.html",
            code=500,
            message="Something went wrong on our side. Please try again.",
        ),
        500,
    )


# ---------------------------------------------------------------------------
# Database initialization + entry point
# ---------------------------------------------------------------------------

os.makedirs(app.instance_path, exist_ok=True)

with app.app_context():
    db.create_all()


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=False)