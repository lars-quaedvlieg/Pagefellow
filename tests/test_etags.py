"""An answer the browser has already isn't sent again (`pagefellow.etags`)."""

from people import ADA, OWNER, visitor


def test_the_same_answer_is_sent_once(hub):
    _, local = hub
    first = local.get("/api/tree")
    assert first.status_code == 200 and first.headers["cache-control"] == "private, no-cache"
    has = {"If-None-Match": first.headers["etag"]}
    again = local.get("/api/tree", headers=has)
    assert (again.status_code, again.content, again.headers["etag"]) == (304, b"", first.headers["etag"])
    assert "content-length" not in again.headers

    local.post("/api/pages", json={"path": "notes/new", "content": "# New\n"})
    changed = local.get("/api/tree", headers=has)
    assert changed.status_code == 200 and changed.json() != first.json()
    assert changed.headers["etag"] != first.headers["etag"]
    assert len(changed.content) == int(changed.headers["content-length"])


def test_through_cloudflare_too_where_the_hash_may_come_back_among_others(hub):
    app, _ = hub
    person = visitor(app, OWNER)
    etag = person.get("/api/sources").headers["etag"]
    assert person.get("/api/sources", headers={"If-None-Match": f'"other", {etag}'}).status_code == 304


def test_only_json_has_one(hub):
    _, local = hub
    for path in ("/api/pages/nowhere", "/api/docs", "/"):  # not found, a page of HTML, the app
        answer = local.get(path)
        assert answer.content and not answer.headers.get("etag", "").startswith('W/"')


def test_guests_answers_have_none_as_their_browsers_keep_nothing(hub):
    app, local = hub
    local.put("/api/shares?kind=folder&path=notes", json={"people": [ADA]})
    tree = visitor(app, ADA).get("/api/tree")
    assert tree.status_code == 200 and "etag" not in tree.headers
