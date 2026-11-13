"""HTTP-level checks on the seeded dev app: auth, authorization, response shapes."""
import pytest

from mp.app import create_app


@pytest.fixture(scope="module")
def client(tmp_path_factory):
    app = create_app(str(tmp_path_factory.mktemp("api") / "dev.sqlite3"), do_seed=True, ticker_seconds=0)
    return app.test_client()


def login(c, u, p):
    r = c.post("/api/auth/login", json={"username": u, "password": p})
    assert r.status_code == 200, r.json
    return {"Authorization": "Bearer " + r.json["token"]}


def test_requires_auth(client):
    for path in ("/api/portfolio", "/api/portfolio/lots", "/api/alerts", "/api/notifications", "/api/competitions"):
        r = client.get(path)
        assert r.status_code == 401 and r.json["error"]["code"] == "AUTH_REQUIRED"
    assert client.get("/api/companies").status_code == 200


def test_seeded_demo_lots_and_trade_roundtrip(client):
    h = login(client, "demo", "demo12345")
    lots = client.get("/api/portfolio/lots", headers=h).json
    tcs = [l for l in lots["lots"] if l["ticker"] == "TCS"]
    assert sorted(l["purchase_price"] for l in tcs) == [3450, 3500, 3600]
    infy = sorted((l for l in lots["lots"] if l["ticker"] == "INFY"), key=lambda l: l["purchase_timestamp"])
    assert [l["lot_status"] for l in infy] == ["CLOSED", "PARTIALLY_SOLD"]
    detail = client.get(f"/api/portfolio/lots/{infy[0]['lot_id']}", headers=h).json
    assert len(detail["sale_allocations"]) == 1
    before = client.get("/api/portfolio", headers=h).json
    r = client.post("/api/portfolio/trades", json={"company_id": tcs[0]["company_id"], "side": "BUY", "quantity": 1}, headers=h)
    assert r.status_code == 201, r.json
    after = client.get("/api/portfolio", headers=h).json
    assert round(before["cash_balance"] - after["cash_balance"], 2) == r.json["total_amount"]


def test_users_cannot_see_each_others_data(client):
    demo, asha = login(client, "demo", "demo12345"), login(client, "asha", "player12345")
    lot_id = client.get("/api/portfolio/lots", headers=demo).json["lots"][0]["lot_id"]
    assert client.get(f"/api/portfolio/lots/{lot_id}", headers=asha).status_code == 404
    aid = client.get("/api/alerts", headers=demo).json["alerts"][0]["alert_id"]
    assert client.patch(f"/api/alerts/{aid}", json={"target_value": 1}, headers=asha).status_code == 404
    assert client.delete(f"/api/alerts/{aid}", headers=asha).status_code == 404
    assert client.get("/api/notifications", headers=asha).json["unread_count"] == 0
    assert client.get("/api/notifications", headers=demo).json["unread_count"] >= 1


def test_competition_access_and_creation_permissions(client):
    demo, asha, admin = login(client, "demo", "demo12345"), login(client, "asha", "player12345"), login(client, "admin", "admin12345")
    comps = client.get("/api/competitions", headers=asha).json
    assert comps["can_create"] is False
    names = {c["competition_name"]: c for c in comps["competitions"]}
    assert "Finance Club Private League" not in names  # asha is not a member
    priv = next(c for c in client.get("/api/competitions", headers=demo).json["competitions"] if c["competition_type"] == "PRIVATE")
    assert client.get(f"/api/competitions/{priv['competition_id']}", headers=asha).status_code == 404
    assert client.get(f"/api/competitions/{priv['competition_id']}/portfolio", headers=asha).status_code == 404
    bull = names["Campus Bull Run"]
    assert client.get(f"/api/competitions/{bull['competition_id']}/portfolio", headers=demo).status_code == 403
    assert client.post("/api/competitions", json={"competition_name": "Nope"}, headers=asha).status_code == 403
    r = client.post("/api/competitions", headers=admin, json={
        "competition_name": "API Cup", "starting_balance": 25000, "start_date": "2099-01-01T04:00:00Z",
        "end_date": "2099-01-08T10:00:00Z", "competition_type": "PRIVATE"})
    assert r.status_code == 201 and len(r.json["invitation_code"]) == 8
    j = client.post("/api/competitions/join-by-code", json={"invitation_code": r.json["invitation_code"]}, headers=asha)
    assert j.status_code == 201 and j.json["is_joined"]
    lb = client.get(f"/api/competitions/{bull['competition_id']}/leaderboard", headers=demo).json
    assert [r["rank"] for r in lb["rows"]][:1] == [1] and all("return_pct" in r for r in lb["rows"])


def test_errors_are_json(client):
    h = login(client, "demo", "demo12345")
    r = client.post("/api/portfolio/trades", json={"company_id": 1, "side": "SELL", "quantity": 99999}, headers=h)
    assert r.status_code == 400 and r.json["error"]["code"] == "INSUFFICIENT_SHARES"
