"""Verify selective delivery, persisted receipts and inbound polling against loopback."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import sqlite3
import threading
from pathlib import Path
from urllib.request import Request, urlopen

from playwright.sync_api import expect


def drive(page, info, evidence, rpc):
    space = page.evaluate("JSON.parse(localStorage.getItem('conclave.preferences') || '{}').activeSpaceId || 'default'")
    scope = {"spaceId": space}
    title = "固件回归 · 第二次唤醒"
    receipts = []
    feed = []

    class Target(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def respond(self, data):
            body = json.dumps(data, ensure_ascii=False).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self):
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            receipts.append((dict(self.headers), payload))
            self.respond({"externalId": "comment-219", "receiptUrl": "https://example.invalid/fw/184#comment-219"})

        def do_GET(self):
            self.respond(feed)

    server = ThreadingHTTPServer(("127.0.0.1", 0), Target)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    origin = f"http://127.0.0.1:{server.server_port}"
    try:
        matter = rpc("matters.save", {**scope, "title": title, "stage": "review", "body": "第二次唤醒状态复测通过。",
            "media": [{"id": "SerialLog", "name": "串口截图", "kind": "image", "url": "https://example.invalid/uart.png"}],
            "publications": [{"id": "bili", "channel": "Bilibili", "account": "固件实验室", "assetVersion": "v3", "status": "review"}]})
        target = rpc("deliveries.saveTarget", {**scope, "name": "fw #184 · Issue", "kind": "issue_tracker_comment",
            "account": "回归机器人", "route": {"mode": "webhook", "url": origin + "/comments"}})
        review = rpc("deliveries.saveTarget", {**scope, "name": "fw · PR 评审", "kind": "pr_review",
            "account": "回归机器人", "route": {"mode": "manual"}})
        source = {**scope, "matterId": matter["id"]}
        third = rpc("deliveries.draft", {**source, "targetId": review["id"], "body": "核对测试和改动范围。", "materialIds": ["summary"]})
        rpc("deliveries.preview", {**scope, "id": third["id"], "idempotencyKey": third["idempotencyKey"]})
        page.get_by_test_id("nav-delivery").click()
        center = page.get_by_test_id("delivery-center")
        center.get_by_test_id("delivery-new").click()
        center.locator(".ledger-matter select").select_option(matter["id"])
        editor = center.get_by_test_id("delivery-editor")
        editor.get_by_label("写回目标").select_option(target["id"])
        editor.get_by_label("正文").fill("已验证第二次唤醒，18 项用例全部通过。")
        editor.get_by_role("checkbox", name=title).check()
        expect(editor.get_by_role("checkbox", name="串口截图")).not_to_be_checked()
        editor.get_by_test_id("delivery-preview").click()
        detail = center.get_by_test_id("delivery-detail")
        expect(detail).to_contain_text("待确认")
        expect(detail).not_to_contain_text("串口截图")
        assert not receipts
        first_preview = next(r for r in rpc("deliveries.list", source) if r["target"]["id"] == target["id"])
        detail.get_by_role("button", name="修改草稿").click()
        editor.get_by_label("正文").fill("已验证第二次唤醒，18 项用例全部通过。可合入修复。")
        editor.get_by_test_id("delivery-preview").click()
        expect(detail).to_contain_text("可合入修复。")
        revised = next(r for r in rpc("deliveries.list", source) if r["target"]["id"] == target["id"])
        assert revised["id"] == first_preview["id"] and revised["idempotencyKey"] != first_preview["idempotencyKey"]
        assert not receipts
        detail.get_by_test_id("delivery-confirm").click()
        expect(detail).to_contain_text("comment-219")
        rows = rpc("deliveries.list", source)
        sent = next(r for r in rows if r["target"]["id"] == target["id"])
        assert sent["status"] == "verified"
        assert rpc("deliveries.confirm", {**scope, "id": sent["id"], "idempotencyKey": sent["idempotencyKey"]}) == sent
        same_draft = rpc("deliveries.draft", {**source, "targetId": target["id"], "body": sent["body"], "materialIds": ["summary"]})
        assert same_draft["id"] == sent["id"] and len(receipts) == 1
        headers = {k.lower(): v for k, v in receipts[0][0].items()}
        payload = receipts[0][1]
        assert headers["idempotency-key"] == payload["idempotencyKey"] == sent["idempotencyKey"]
        assert headers["x-conclave-correlation-id"] == payload["metadata"]["correlationId"] == sent["correlationId"]
        assert [m["id"] for m in payload["materials"]] == ["summary"] and payload["body"] == sent["body"]

        receiver = rpc("intake.save", {**scope, "name": "交付回声", "kind": "webhook", "url": None,
            "intervalMinutes": 60, "enabled": True})
        key = rpc("intake.webhookKey", {**scope, "id": receiver["id"]})["key"]
        hook = f"http://127.0.0.1:{info['port']}/api/intake/{receiver['id']}"
        before = [m["id"] for m in rpc("matters.list", scope)]
        for marked_body, marked_headers in [
            (payload, {}),
            ({k: v for k, v in payload.items() if k != "metadata"}, {"X-Conclave-Correlation-Id": sent["correlationId"]})
        ]:
            bounced = Request(hook, data=json.dumps(marked_body).encode(), headers={
                "Content-Type": "application/json", "Authorization": "Bearer " + key, **marked_headers})
            with urlopen(bounced, timeout=5) as response:
                assert response.status == 200 and json.load(response) == {"outcome": "ignored_echo"}
        assert [m["id"] for m in rpc("matters.list", scope)] == before

        feed.extend([{"id": 219, "title": "回写回声", "metadata": payload["metadata"]}, {"id": 220, "title": "独立入站问题"}])
        poller = rpc("intake.save", {**scope, "name": "固件回归轮询", "kind": "github", "url": origin + "/feed",
            "intervalMinutes": 1440, "enabled": False})
        for _ in range(2):
            checked = rpc("intake.check", {**scope, "id": poller["id"]})
            assert checked["error"] is None and checked["cursor"], checked
        titles = [m["title"] for m in rpc("matters.list", scope)]
        assert "回写回声" not in titles and titles.count("独立入站问题") == 1

        center.get_by_test_id("delivery-new").click()
        center.locator(".ledger-matter select").select_option(matter["id"])
        editor = center.get_by_test_id("delivery-editor")
        editor.get_by_label("写回目标").select_option(label="手工发布")
        editor.get_by_label("渠道计划").select_option("bili")
        editor.get_by_label("正文").fill("固件复测演示 · 成片 v3")
        editor.get_by_test_id("delivery-preview").click()
        detail.get_by_label("回填发布链接").fill("https://www.bilibili.com/video/BV1W3test")
        detail.get_by_role("button", name="保存回执").click()
        expect(detail.get_by_role("link", name="https://www.bilibili.com/video/BV1W3test", exact=False)).to_be_visible()
        page.reload(wait_until="domcontentloaded")
        expect(center.get_by_test_id("delivery-row-" + sent["id"])).to_be_visible()
        publication = rpc("matters.get", {"id": matter["id"]})["publications"][0]
        assert publication["status"] == "published" and publication["externalUrl"].endswith("BV1W3test")
        center.get_by_test_id("delivery-row-" + sent["id"]).click()
        detail.locator("summary").filter(has_text="请求标识").click()
        page.screenshot(path=evidence / "screenshots" / "delivery-center.png", animations="disabled")
        with sqlite3.connect(f"file:{Path(info['home']) / 'conclave.db'}?mode=ro", uri=True) as db:
            stored = db.execute("SELECT count(*),count(DISTINCT idempotency_key) FROM delivery_records WHERE matter_id=?", (matter["id"],)).fetchone()
            assert stored == (3, 3), stored
            inbound = db.execute("SELECT event_id FROM delivery_inbound_events WHERE source_id=?", (poller["id"],)).fetchall()
            assert inbound == [("220",)], inbound
        return {"spaceId": space, "matterId": matter["id"], "records": stored[0], "httpWrites": len(receipts), "selected": ["summary"], "ignoredEcho": "219",
                "ignoredRawWebhooks": 2, "acceptedInbound": inbound[0][0], "manualReceipt": publication["externalUrl"], "idempotencyKey": sent["idempotencyKey"]}
    finally:
        server.shutdown()
        server.server_close()
        worker.join(timeout=5)
