import json
import os
import re
import sys
from datetime import date
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlparse, urlsplit


DNS_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
DOMAIN = rf"{DNS_LABEL}(?:\.{DNS_LABEL})+"


class PublicJSONError(ValueError):
    """A parse error safe to report without exposing keys or values."""


def unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise PublicJSONError("duplicate key")
    return obj


def reject_constant(_):
    raise PublicJSONError("invalid number")


def load_public_data(path):
    return json.loads(path.read_bytes().decode("utf-8"),
                      object_pairs_hook=unique_object, parse_constant=reject_constant)


def valid_form_url(value):
    if value == "":
        return True
    if not isinstance(value, str) or re.search(r'[\s\x00-\x1f\x7f<>"\\]', value):
        return False
    try:
        url = urlsplit(value)
        host = (url.hostname or "").encode("idna").decode("ascii").lower().rstrip(".")
        _ = url.port  # Access validates the port number.
    except ValueError:
        return False
    if url.scheme not in ("http", "https") or url.username is not None:
        return False
    # urlsplit strips the brackets from IP literals, including IPvFuture.
    if "[" in url.netloc or len(host) > 253 or not re.fullmatch(DOMAIN, host):
        return False

    # Split before decoding so a prefilled answer cannot introduce parameters.
    for params in (url.query, re.sub(r"[?#]", "&", url.fragment)):
        for name, answer in parse_qsl(params, keep_blank_values=True):
            name = name.lower()
            if name == "edit2" or (name == "action" and answer.lower() == "confirmkeypickup"):
                return False

    if host in ("docs.google.com", "forms.google.com"):
        prefix = rf"(?:/u/\d+|/a/{DOMAIN})?"
        forms = rf"/forms{prefix}"
        if host == "forms.google.com":
            forms = rf"(?:{forms})?"
        respondent = rf"{prefix}{forms}/d/(?:e/)?[\w-]+/viewform/?"
        return re.fullmatch(respondent, url.path, re.ASCII | re.IGNORECASE) is not None
    if host in ("forms.gle", "goo.gl"):
        prefix = "/forms" if host == "goo.gl" else ""
        return re.fullmatch(prefix + r"/[\w-]+/?", url.path, re.ASCII) is not None
    return not ("." + host).endswith((".google.com", ".googleusercontent.com", ".forms.gle", ".goo.gl"))


def validate_public_data(data):
    errors = []
    if not isinstance(data, dict):
        return ["Public data must be an object"]
    for key in ["clubName", "sessions", "policy", "venue"]:
        if key not in data:
            errors.append(f"docs/data/public.json is missing key: {key}")
    sections = {
        "membership": {"requestUrl", "formUrl"},
        "calendar": {"name", "url", "access"},
        "venue": {"name", "mapUrl", "mapEmbedUrl"},
        "memberStats": {"status", "groupEmail", "internalDomain", "updatedAt", "lastSuccessAt",
                        "totalCount", "nigCount", "externalCount"},
        "policy": {"eligible", "requirements", "fees", "rackets", "guests"},
    }
    text_fields = {"clubName", "groupEmail", "groupUrl", "timezone", "generatedAt"}
    if set(data) - text_fields - sections.keys() - {"sessions", "noPracticeWeeks"}:
        errors.append("Public data contains unapproved top-level fields")
    if any(not isinstance(data[key], str) for key in text_fields & data.keys()):
        errors.append("Public text fields must contain strings")
    for section, fields in sections.items():
        if section not in data:
            continue
        values = data[section]
        if not isinstance(values, dict) or set(values) - fields:
            errors.append(f"{section} must contain only approved public fields")
            continue
        for key, value in values.items():
            if section == "policy" and key in {"eligible", "requirements"}:
                valid = isinstance(value, list) and all(isinstance(item, str) for item in value)
            elif section == "memberStats" and key.endswith("Count"):
                valid = value is None or (type(value) is int and value >= 0)
            elif section == "membership" and key == "formUrl":
                valid = valid_form_url(value)
            else:
                valid = isinstance(value, str)
            if not valid:
                errors.append(f"Invalid public value for {section}.{key}")
    sessions = data.get("sessions")
    if not isinstance(sessions, list):
        return errors + ["sessions must be an array"]
    public_fields = {
        "sessionId", "date", "time", "location", "status", "reservationStatus",
        "reservationTime", "responseStatus", "attendingCount", "absentCount",
        "unansweredCount", "guestCount", "roleStatus", "keyPickupStatus",
        "publicNote", "formUrl",
    }
    pickup_statuses = ("confirmed", "pending", "awaiting-assignment", "unassigned", "not-required")
    seen = set()
    for index, session in enumerate(sessions):
        path = f"sessions[{index}]"
        if not isinstance(session, dict):
            errors.append(f"{path} must be an object")
            continue
        session_id = session.get("sessionId")
        if not isinstance(session_id, str) or not session_id or session_id in seen:
            errors.append(f"{path}.sessionId must be a nonempty unique string")
        else:
            seen.add(session_id)
        if set(session) - public_fields:
            errors.append(f"{path} contains unapproved public fields")
        if "formUrl" in session and not valid_form_url(session["formUrl"]):
            errors.append(f"Invalid public value for {path}.formUrl")
        if any(isinstance(value, (list, dict)) for value in session.values()):
            errors.append(f"{path} fields must contain scalar values")
            continue
        for key in ("time", "location", "reservationTime", "reservationStatus", "publicNote"):
            if key in session and not isinstance(session[key], str):
                errors.append(f"{path}.{key} must be a string")
        value = session.get("date")
        try:
            if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
                raise ValueError()
            date.fromisoformat(value)
        except ValueError:
            errors.append(f"{path} has an invalid practice date")
        status = session.get("status")
        response_status = session.get("responseStatus")
        if status not in {"scheduled", "tentative", "cancelled"}:
            errors.append(f"{path} has invalid status")
        if response_status not in {"open", "changes-open", "closed", "upcoming", "cancelled", "unavailable", "manual"}:
            errors.append(f"{path} has invalid responseStatus")
        if response_status == "manual" and session.get("formUrl") != "":
            errors.append(f"{path}.formUrl must be empty for manual sessions")
        if (status == "cancelled") != (response_status == "cancelled"):
            errors.append(f"{path} has inconsistent cancellation status")
        if session.get("roleStatus") not in {"pending", "assigned", "unassigned"}:
            errors.append(f"{path} has invalid roleStatus")
        if session.get("keyPickupStatus") not in (None, "", *pickup_statuses):
            errors.append(f"{path}.keyPickupStatus must be one of {', '.join(pickup_statuses)}, empty or null")
        for key in ["attendingCount", "absentCount", "unansweredCount", "guestCount"]:
            if key not in session:
                errors.append(f"{path} is missing key: {key}")
                continue
            count = session[key]
            if response_status in {"upcoming", "cancelled", "manual"}:
                if count is not None:
                    errors.append(f"{path}.{key} must be null for {response_status} sessions")
            elif count is not None and (type(count) is not int or count < 0):
                errors.append(f"{path} has invalid {key}")
    weeks = data.get("noPracticeWeeks", [])
    if not isinstance(weeks, list):
        return errors + ["noPracticeWeeks must be an array"]
    seen_weeks = set()
    for week in weeks:
        if not isinstance(week, dict) or set(week) != {"weekStart", "weekEnd", "reason"}:
            errors.append("No-practice weeks must contain only weekStart, weekEnd and reason")
            continue
        try:
            start, end = week["weekStart"], week["weekEnd"]
            if any(not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value) for value in [start, end]):
                raise ValueError()
            monday = date.fromisoformat(start)
            if monday.weekday() != 0 or (date.fromisoformat(end) - monday).days != 6 or start in seen_weeks:
                raise ValueError()
            seen_weeks.add(start)
            if week["reason"] != "no-reservation":
                raise ValueError()
            if any(isinstance(session, dict) and isinstance(session.get("date"), str) and start <= session["date"] <= end for session in sessions):
                errors.append("A no-practice week conflicts with an actual session")
        except ValueError:
            errors.append("Invalid or duplicate no-practice week")
    return errors


def main():
    root = Path("docs")
    public_path = root / "data" / "public.json"
    failures = []

    package = json.loads(Path("package.json").read_text())
    lock = json.loads(Path("package-lock.json").read_text())
    if not (Path("VERSION").read_text().strip() == package["version"] == lock["version"] == lock["packages"][""]["version"]):
        failures.append("VERSION, package.json and package-lock.json must use the same version")

    required = [
        root / ".nojekyll",
        root / "favicon.svg",
        root / "index.html",
        root / "about.html",
        root / "attendance.html",
        root / "workflow.html",
        root / "role-assignment.html",
        root / "admin.html",
        root / "join.html",
        root / "privacy.html",
        public_path,
        root / "data" / "config.js",
        root / "assets" / "admin.js",
        root / "assets" / "practice-scene.jpg",
    ]
    for path in required:
        if not path.exists():
            failures.append(f"Missing required file: {path}")

    try:
        public_data = load_public_data(public_path)
    except PublicJSONError as error:
        failures.append(f"{public_path} is invalid: {error}")
    except json.JSONDecodeError as error:
        failures.append(f"{public_path} is invalid at line {error.lineno}, column {error.colno}")
    except (OSError, ValueError, RecursionError):
        failures.append(f"{public_path} is invalid or unreadable")
    else:
        failures.extend(validate_public_data(public_data))

    config_js = (root / "data" / "config.js").read_text()
    if "NIG_BADMINTON_PUBLIC_JSONP_URL" not in config_js:
        failures.append("docs/data/config.js must define NIG_BADMINTON_PUBLIC_JSONP_URL")

    forbidden_patterns = [
        r"spreadsheets/d/",
        r"script\.google\.com/home/projects",
        r"refresh_token",
        r"access_token",
        r"client_secret",
        r"confirmation_token",
        r"nig\.badminton-club\+managers",
    ]
    for directory, directories, files in os.walk("."):
        # Prune before descent; filtering rglob results still visits every dependency.
        directories[:] = [name for name in directories if name not in {".git", "node_modules", "build"}]
        for name in files:
            path = Path(directory) / name
            if not path.is_file() or str(path) == "scripts/validate_site.py":
                continue
            text = path.read_text(errors="ignore")
            for pattern in forbidden_patterns:
                if re.search(pattern, text, re.IGNORECASE):
                    # A literal pattern can reveal a key from the payload.
                    detail = "" if path == public_path else f" {pattern!r}"
                    failures.append(f"Forbidden public pattern{detail} found in {path}")

    class LinkParser(HTMLParser):
        def __init__(self):
            super().__init__()
            self.refs = []
            self.ids = set()

        def handle_starttag(self, tag, attrs):
            attrs = dict(attrs)
            if attrs.get("id"):
                self.ids.add(attrs["id"])
            for attr in ["href", "src"]:
                value = attrs.get(attr)
                if value:
                    self.refs.append(value)

    pages = {}
    for html_path in root.glob("*.html"):
        parser = LinkParser()
        parser.feed(html_path.read_text())
        pages[html_path.resolve()] = parser

    for html_path, parser in pages.items():
        for ref in parser.refs:
            parsed = urlparse(ref)
            if parsed.scheme or parsed.netloc:
                continue
            local = unquote(parsed.path)
            target = ((root / local.lstrip("/")) if local.startswith("/") else (html_path.parent / local)).resolve() if local else html_path
            try:
                target.relative_to(root.resolve())
            except ValueError:
                failures.append(f"{html_path}: link escapes repository: {ref}")
                continue
            if not target.exists():
                failures.append(f"{html_path}: missing local link target: {ref}")
            if parsed.fragment and target in pages and unquote(parsed.fragment) not in pages[target].ids:
                failures.append(f"{html_path}: missing local anchor: {ref}")

    if failures:
        print("\n".join(failures))
        sys.exit(1)
    print("Static site validation passed.")


if __name__ == "__main__":
    main()
