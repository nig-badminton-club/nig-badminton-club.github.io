import copy
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("validate_site", ROOT / "scripts/validate_site.py")
validator = importlib.util.module_from_spec(spec)
spec.loader.exec_module(validator)
SESSION = {"sessionId": "2026-10-16", "date": "2026-10-16", "status": "scheduled",
           "responseStatus": "closed", "roleStatus": "assigned", "attendingCount": 4,
           "guestCount": 0, "absentCount": 0, "unansweredCount": 2}
DATA = {"clubName": "Fixture club", "venue": {}, "policy": {}, "sessions": [SESSION]}


class PublicDataTest(unittest.TestCase):
    def test_published_payload_and_unknown_counts_are_supported(self):
        published = validator.load_public_data(ROOT / "docs/data/public.json")
        self.assertEqual(validator.validate_public_data(published), [])
        data = copy.deepcopy(DATA)
        data["sessions"][0]["attendingCount"] = None
        self.assertEqual(validator.validate_public_data(data), [])

    def test_bad_dates_counts_and_unapproved_fields_are_rejected(self):
        for field, value in [
            ("date", "2026-02-30"), ("date", "2026-2-3"),
            ("attendingCount", -1), ("attendingCount", True),
            ("attendingCount", "3"), ("guestCount", 1.5),
            ("assignedMember", "private person"),
        ]:
            with self.subTest(field=field, value=value):
                data = copy.deepcopy(DATA)
                data["sessions"][0][field] = value
                self.assertTrue(validator.validate_public_data(data))

    def test_unapproved_fields_and_hidden_records_are_rejected_at_each_level(self):
        for patch in [{"privateContacts": []}, {"membership": {"privateContact": "fixture"}},
                      {"venue": {"name": {"privateContact": "fixture"}}}, {"memberStats": {"totalCount": True}},
                      {"policy": {"eligible": [{"privateContact": "fixture"}]}},
                      {"sessions": [{**SESSION, "publicNote": {"privateContact": "fixture"}}]}]:
            with self.subTest(patch=patch):
                self.assertTrue(validator.validate_public_data({**DATA, **patch}))

    def test_key_pickup_status_is_optional_and_aggregate_only(self):
        self.assertEqual(validator.validate_public_data(DATA), [])
        for status in ["confirmed", "pending", "awaiting-assignment", "unassigned", "not-required", "", None]:
            with self.subTest(status=status):
                session = {**SESSION, "keyPickupStatus": status}
                self.assertEqual(validator.validate_public_data({**DATA, "sessions": [session]}), [])

        for status in ["confirmed by fixture@example.invalid", "2026-10-16T14:30:00+09:00",
                       "https://example.invalid/confirm/fixture", "unknown", False, 12345]:
            with self.subTest(status=status):
                session = {**SESSION, "keyPickupStatus": status}
                errors = validator.validate_public_data({**DATA, "sessions": [session]})
                self.assertIn("sessions[0].keyPickupStatus", "\n".join(errors))
                self.assertNotIn(str(status), "\n".join(errors))

    def test_session_errors_locate_the_record_without_printing_its_contents(self):
        session = {**SESSION, "sessionId": "private-id", "keyPickupStatus": "private-detail",
                   "private-assignee": "private-name"}
        errors = validator.validate_public_data({**DATA, "sessions": [SESSION, session]})
        self.assertIn("sessions[1]", "\n".join(errors))
        self.assertNotIn("private-", "\n".join(errors))

    def test_cancelled_counts_are_null_and_statuses_agree(self):
        data = copy.deepcopy(DATA)
        session = data["sessions"][0]
        session.update(status="cancelled", responseStatus="cancelled", attendingCount=None,
                       absentCount=None, unansweredCount=None)
        session["guestCount"] = 0
        self.assertTrue(validator.validate_public_data(data))
        session["guestCount"] = None
        session["responseStatus"] = "closed"
        self.assertTrue(validator.validate_public_data(data))

    def test_manually_coordinated_practice_has_no_form_or_counts(self):
        session = {**SESSION, "responseStatus": "manual", "formUrl": "", "attendingCount": None,
                   "absentCount": None, "unansweredCount": None, "guestCount": None}
        self.assertEqual(validator.validate_public_data({**DATA, "sessions": [session]}), [])
        for patch in [{"formUrl": "https://example.test/form"}, {"attendingCount": 0}]:
            self.assertTrue(validator.validate_public_data({**DATA, "sessions": [{**session, **patch}]}))

    def test_invalid_shapes_and_duplicate_ids_are_rejected(self):
        for data in [None, [], {"sessions": {}}, {**DATA, "sessions": [None]},
                     {**DATA, "sessions": [DATA["sessions"][0]] * 2}]:
            with self.subTest(data_type=type(data).__name__):
                self.assertTrue(validator.validate_public_data(data))

    @contextmanager
    def fixture_site(self):
        with tempfile.TemporaryDirectory(prefix="nig-site-validation-") as directory:
            root = Path(directory)
            docs = root / "docs"
            (docs / "assets").mkdir(parents=True)
            (docs / "data").mkdir()
            for name in [".nojekyll", "favicon.svg", "index.html", "about.html", "attendance.html",
                         "workflow.html", "role-assignment.html", "admin.html", "join.html", "privacy.html"]:
                (docs / name).write_text("")
            for name in ["admin.js", "practice-scene.jpg"]:
                (docs / "assets" / name).write_text("")
            (docs / "data/public.json").write_text(json.dumps(DATA))
            (docs / "data/config.js").write_text('window.NIG_BADMINTON_PUBLIC_JSONP_URL = "";')
            (root / "VERSION").write_text("1.0.0")
            (root / "package.json").write_text('{"version":"1.0.0"}')
            (root / "package-lock.json").write_text('{"version":"1.0.0","packages":{"":{"version":"1.0.0"}}}')
            yield root

    def check_site(self, root, expected):
        result = subprocess.run([sys.executable, str(ROOT / "scripts/validate_site.py")],
                                cwd=root, capture_output=True, text=True)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        self.assertEqual(result.stderr, "")
        return result.stdout

    def test_entrypoint_validates_public_json_before_fields(self):
        session = {**SESSION, "attendingCount": None, "publicNote": "NOTE"}
        raw = json.dumps({**DATA, "sessions": [session]})

        def with_note(value):
            return raw.replace('"NOTE"', value)

        with self.fixture_site() as root:
            path = root / "docs/data/public.json"
            note = json.dumps('練習 "publicNote": NaN, Infinity, -Infinity', ensure_ascii=False)
            path.write_text(with_note(note), encoding="utf-8")
            self.check_site(root, 0)

            cases = [
                ('{"clubName":"private-value",' + raw[1:], "duplicate key"),
                (with_note(r'{"private-key":"private-value"}, "public\u004eote":"ok"'), "duplicate key"),
                (with_note('{"private-key":1,"private-key":2}'), "duplicate key"),
            ]
            cases.extend((with_note(token), "invalid number") for token in ("NaN", "Infinity", "-Infinity"))
            for index, (payload, reason) in enumerate(cases):
                with self.subTest(case=index, reason=reason):
                    path.write_text(payload, encoding="utf-8")
                    output = self.check_site(root, 1)
                    self.assertIn("docs/data/public.json", output)
                    self.assertIn(reason, output)
                    self.assertNotRegex(output, "private-|NaN|Infinity")

    def test_entrypoint_checks_fragments_and_preserves_nested_scan_coverage(self):
        with self.fixture_site() as root:
            docs = root / "docs"
            (docs / "privacy.html").write_text('<h2 id="details">Details</h2>')
            for fragment in ["details", "missing"]:
                (docs / "index.html").write_text(f'<a href="privacy.html#{fragment}">Privacy</a>')
                output = self.check_site(root, 0 if fragment == "details" else 1)
                if fragment == "missing":
                    self.assertIn("missing local anchor", output)
            (docs / "index.html").write_text('<a href="privacy.html#details">Privacy</a>')
            private_pattern = "spreadsheets" + "/d/"
            for excluded in ["node_modules", ".git", "build"]:
                target = root / "nested" / excluded / "deeper" / "private.txt"
                target.parent.mkdir(parents=True)
                target.write_text(private_pattern)
            self.check_site(root, 0)
            target = root / "nested" / "source" / ".private.txt"
            target.parent.mkdir()
            target.write_text(private_pattern)
            self.assertIn("nested/source/.private.txt", self.check_site(root, 1))

    def test_no_practice_weeks_have_valid_nonconflicting_public_ranges(self):
        week = {"weekStart": "2026-10-19", "weekEnd": "2026-10-25", "reason": "no-reservation"}
        data = {**copy.deepcopy(DATA), "sessions": [], "noPracticeWeeks": [week]}
        self.assertEqual(validator.validate_public_data(data), [])
        for invalid in [None, {}, [None], [week, week],
                        [{**week, "weekStart": "2026-10-20"}],
                        [{**week, "weekEnd": "2026-10-26"}],
                        [{**week, "reason": "unknown"}],
                        [{**week, "privateContact": "private@example.invalid"}]]:
            with self.subTest(invalid=invalid):
                self.assertTrue(validator.validate_public_data({**data, "noPracticeWeeks": invalid}))
        conflicting = copy.deepcopy(DATA["sessions"][0])
        conflicting["date"] = "2026-10-23"
        self.assertTrue(validator.validate_public_data({**data, "sessions": [conflicting]}))
