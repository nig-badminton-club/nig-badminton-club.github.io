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
FORM = "https://docs.google.com/forms/d/e/fixture/viewform"
SHEET_PATH = "spreadsheets" + "/d/"  # Exercise the pattern scan in the temporary site.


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

    def test_optional_schedule_fields_accept_free_text_only(self):
        details = {"time": "TBD", "location": "Gym / 体育館", "reservationTime": "",
                   "reservationStatus": "Awaiting lottery", "publicNote": "Bring shoes / 靴を持参"}
        session = {**SESSION, "sessionId": "private-id", **details}
        data = {**DATA, "sessions": [SESSION, session]}
        self.assertEqual(validator.validate_public_data(data), [])
        for field in details:
            for value in (True, 0, 123, None):
                with self.subTest(field=field, value=value):
                    invalid = {**data, "sessions": [SESSION, {**session, field: value}]}
                    self.assertEqual(validator.validate_public_data(invalid),
                                     [f"sessions[1].{field} must be a string"])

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

    def test_public_form_links_and_prefilled_answers_are_supported(self):
        for index, url in enumerate([
            "", "http://example.test:8080/signup", "https://example.test/form?edit=1",
            "https://sign-up.example.test/", "https://例え.test/form",
            FORM, FORM + "?usp=pp_url&entry.1=one%26edit2%3Dtwo%23action%3DconfirmKeyPickup",
            "https://docs.google.com/forms/u/1/d/e/public_fixture/viewform?usp=sf_link",
            "https://forms.gle/fixture", "https://goo.gl/forms/fixture?usp=sharing",
        ]):
            with self.subTest(case=index):
                data = {**DATA, "membership": {"formUrl": url}, "sessions": [{**SESSION, "formUrl": url}]}
                self.assertEqual(validator.validate_public_data(data), [])

    def test_google_respondent_paths(self):
        for host in ("docs", "forms"):
            base = f"https://{host}.google.com"
            for index, (path, expected) in enumerate([
                ("/forms/d/legacy-fixture/viewform/", True),
                ("/a/example.test/forms/d/fixture/viewform", True),
                ("/forms/a/example.test/d/e/fixture/viewform", True),
                ("/u/0/forms/a/example.test/D/E/fixture/ViewForm", True),
                ("/a/example.test/forms/u/1/D/fixture/VIEWFORM", True),
                ("/d/e/fixture/viewform", host == "forms"),
                ("/u/0/d/fixture/viewform", host == "forms"),
                ("/u/0/u/1/forms/d/fixture/viewform", False),
                ("/forms/a/example.test/u/1/d/fixture/viewform", False),
                ("/forms/u/name/d/fixture/viewform", False),
                ("/forms/d/fixture/edit", False),
            ]):
                with self.subTest(host=host, case=index):
                    self.assertEqual(validator.valid_form_url(base + path), expected)

    def test_both_form_fields_reject_nonpublic_links(self):
        session = {**SESSION, "responseStatus": "open"}
        for index, url in enumerate([
            None, False, 1, [], {}, "see " + FORM, FORM + "\nmore", "https://example.test/form pasted",
            "/signup", "//example.test/form", "javascript:alert(1)", "ftp://example.test/form",
            "https://", "https://[example", "https://example.test:bad/form", "https://reader@example.test/form",
            "https://localhost/form", "https://bad_name.test/", "https://bad..test/",
            "https://-bad.test/", "https://bad-.test/", "https://[v1.example.test]/",
            "https://DOCS.Google.com/forms/d/fixture/edit", FORM + "/edit",
            "https://docs.google。com/forms/d/fixture/edit",
            f"https://docs.google.com/{SHEET_PATH}fixture/edit",
            "https://drive.google.com/open?id=fixture", "https://script.google.com/macros/s/fixture/exec",
            "https://forms.gle/", "https://goo.gl/fixture",
            FORM + "?edit2=sample", FORM + "#%65dit2=sample", FORM + "#section?ed%69t2=sample",
            "https://forms.gle/fixture?usp=sharing&ed%69t2=",
            "https://example.test/form?%61ction=confirmKeyPickup",
            "https://goo.gl/forms/fixture#action=confirm%4BeyPickup",
        ]):
            with self.subTest(case=index):
                data = {**DATA, "membership": {"formUrl": url}, "sessions": [{**session, "formUrl": url}]}
                message = "\n".join(validator.validate_public_data(data))
                self.assertIn("membership.formUrl", message)
                self.assertIn("sessions[0].formUrl", message)
                self.assertNotRegex(message, r"fixture|sample|https?:|edit2|confirmKeyPickup")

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

    def test_entrypoint_rejects_private_links_even_when_hidden(self):
        editor = "https://docs.google.com/forms/d/fixture/edit"
        confirmation = "https://example.test/#action=confirmKeyPickup"
        cancelled = {**SESSION, "sessionId": "fixture", "status": "cancelled", "responseStatus": "cancelled",
                     "attendingCount": None, "absentCount": None, "unansweredCount": None, "guestCount": None}
        with self.fixture_site() as root:
            path = root / "docs/data/public.json"
            respondent = "https://forms.google.com/a/example.test/d/fixture/viewform"
            path.write_text(json.dumps({**DATA, "membership": {"formUrl": respondent}, "sessions": [cancelled]}))
            self.check_site(root, 0)
            for field, patch in [
                ("membership.formUrl", {"membership": {"formUrl": editor}}),
                ("membership.formUrl", {"membership": {"formUrl": f"https://docs.google.com/{SHEET_PATH}fixture"}}),
                ("sessions[0].formUrl", {"sessions": [{**SESSION, "formUrl": FORM + "?%65dit2=sample"}]}),
                ("sessions[1].formUrl", {"sessions": [SESSION, {**cancelled, "formUrl": confirmation}]}),
            ]:
                with self.subTest(field=field):
                    path.write_text(json.dumps({**DATA, **patch}))
                    output = self.check_site(root, 1)
                    self.assertIn(field, output)
                    self.assertNotRegex(output, r"fixture|sample|https?:|2026-10-16|edit2|confirmKeyPickup|spreadsheets")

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

            path.write_text(with_note("1e400"), encoding="utf-8")
            self.assertEqual(self.check_site(root, 1).strip(), "sessions[0].publicNote must be a string")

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
            for excluded in ["node_modules", ".git", "build"]:
                target = root / "nested" / excluded / "deeper" / "private.txt"
                target.parent.mkdir(parents=True)
                target.write_text(SHEET_PATH)
            self.check_site(root, 0)
            target = root / "nested" / "source" / ".private.txt"
            target.parent.mkdir()
            target.write_text(SHEET_PATH)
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
