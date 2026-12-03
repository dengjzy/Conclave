"""Drive Wave W3 through Chromium and the authenticated Core protocol in a private sandbox."""
import argparse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
from urllib.request import Request, urlopen
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import sys
import time
import uuid
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

sys.dont_write_bytecode = True
SCRIPTS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("saved_workbench", SCRIPTS / "saved-workbench-web.py")
legacy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(legacy)


def monitor(page, errors):
    page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
    page.on("pageerror", lambda err: errors["page"].append(str(err)))
    page.on("requestfailed", lambda req: errors["requests"].append([urlsplit(req.url).path, req.failure]))
    page.on("response", lambda res: errors["http"].append([urlsplit(res.url).path, res.status]) if res.status >= 400 else None)

    def websocket(ws):
        methods = {}

        def frame(payload, sent):
            if not isinstance(payload, str):
                return
            body = json.loads(payload)
            if "id" in body and sent:
                methods[body["id"]] = body.get("method")
            if not sent and "error" in body:
                errors["rpc"].append({"method": methods.get(body.get("id")), "error": body["error"]})
        ws.on("framesent", lambda payload: frame(payload, True))
        ws.on("framereceived", lambda payload: frame(payload, False))

    page.on("websocket", websocket)


def assembly(page, info, evidence, rpc):
    space = legacy.create_space(page, info, "剪辑工作室", "content-studio")
    scope = {"spaceId": space}
    class Health(BaseHTTPRequestHandler):
        def do_GET(self):
            data = b'{"queue":0,"status":"ready"}'
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass

    service = ThreadingHTTPServer(("127.0.0.1", 0), Health)
    thread = Thread(target=service.serve_forever, daemon=True)
    thread.start()
    try:
        url = f"http://127.0.0.1:{service.server_port}"
        rpc("mcpServers.save", {"name": "studio-catalog", "previousName": None, "enabled": True, "agents": ["claude"],
                               "transport": {"type": "http", "url": url + "/mcp", "headers": []}})
        rpc("externalApps.save", {**scope, "id": "cover", "name": "ComfyUI", "kind": "comfyui",
                                  "healthUrl": url + "/health", "launchUrl": url, "resourceHints": "封面与分镜"})
        rpc("externalApps.save", {**scope, "id": "cut", "name": "MotionHarness", "kind": "motionharness",
                                  "launchUrl": "motionharness://studio/night-edit", "resourceHints": "夜景剪辑工程"})
        rpc("toolkits.save", {**scope, "id": "night-edit", "name": "自媒体封面与剪辑", "externalAppIds": ["cover", "cut"],
                              "mcpServers": ["studio-catalog"], "spaceDefault": True})
        page.get_by_test_id("open-assembly").click()
        settings = page.get_by_test_id("global-settings")
        expect(settings.get_by_role("heading", name="设置", exact=True)).to_be_visible()
        expect(settings.get_by_role("navigation", name="设置选项", exact=True)).to_be_visible()
        for category in ["in", "context", "out", "runtime", "tools"]:
            page.get_by_test_id("assembly-" + category).click()
            expect(page.locator(".settings-inner")).to_have_attribute("data-section", category)
            if category == "context":
                expect(settings.get_by_role("heading", name="已保存视图与启动预设", exact=True)).to_be_visible()
        expect(page.get_by_test_id("external-app-cover")).to_contain_text("服务在线")
        expect(page.get_by_test_id("toolkit-assembly")).to_contain_text("studio-catalog")
        page.screenshot(path=evidence / "screenshots/assembly-hub.png", animations="disabled")
    finally:
        service.shutdown()
        service.server_close()
        thread.join()
    source = rpc("intake.save", {**scope, "kind": "webhook", "name": "新片审阅", "url": None, "enabled": True, "intervalMinutes": 15})
    key = rpc("intake.webhookKey", {**scope, "id": source["id"]})["key"]
    payload = json.dumps({"eventId": "clip-42", "title": "审阅夜景成片"}).encode()
    hook = f"http://127.0.0.1:{info['port']}/api/intake/{source['id']}"
    def deliver():
        req = Request(hook, data=payload, headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
        with urlopen(req, timeout=5) as response:
            return json.load(response)
    first, second = deliver(), deliver()
    assert first["outcome"] == "accepted" and second["outcome"] == "duplicate" and first["matterId"] == second["matterId"]
    base_url = info["url"].split("#")[0]
    page.goto(base_url + "#assembly/tools")
    expect(page.locator(".settings-inner")).to_have_attribute("data-section", "tools")
    page.goto(base_url + "#settings/model-providers")
    expect(page.locator(".settings-inner")).to_have_attribute("data-section", "model-providers")
    page.reload(wait_until="networkidle")
    expect(page.locator(".settings-inner")).to_have_attribute("data-section", "model-providers")
    page.get_by_test_id("assembly-runtime").click()
    root = Path(info["scratchDir"]) / "claude-config/projects/retention"
    root.mkdir(parents=True, exist_ok=True)
    fixture = root / (str(uuid.uuid4()) + ".jsonl")
    fixture.write_text(json.dumps({"type": "user", "cwd": "/conclave-fixture/archived",
                                   "message": {"content": "Completed review"}}) + "\n")
    size = fixture.stat().st_size
    stamp = time.time() - 120 * 86400
    os.utime(fixture, (stamp, stamp))
    panel = page.get_by_test_id("session-retention")
    panel.get_by_role("button", name="预览清理").click()
    expect(panel).to_contain_text("可清理 1 个文件")
    panel.get_by_role("button", name="确认删除这些日志").click()
    expect(panel).to_contain_text("已删除 1 个文件")
    assert not fixture.exists() and Path(info["sampleRepo"]).is_dir()
    preview = rpc("sessionImports.prunePreview", {"retentionDays": 90})
    assert preview["count"] == preview["bytes"] == 0, preview
    page.get_by_test_id("nav-matters").click()
    matter_id = first["matterId"]
    page.get_by_test_id("workbench-select-" + matter_id).click()
    page.get_by_test_id("workbench-attach-media").click()
    page.get_by_test_id("workbench-media-file").set_input_files(Path(info["repoRoot"]) / "docs/assets/conclave-macbook-render.png")
    page.get_by_test_id("workbench-media-save").click()
    expect(page.get_by_test_id("workbench-media-save")).to_have_count(0)
    page.get_by_test_id("open-matter-workspace").click()
    canvas = page.get_by_test_id("workspace-canvas")
    if canvas.get_attribute("data-mode") == "tiled":
        page.get_by_test_id("workspace-mode-toggle").click()
    if not page.get_by_test_id("workspace-inspector-media").is_visible():
        page.get_by_test_id("workspace-toggle-inspector").click()
    page.get_by_test_id("workspace-inspector-media").click()
    story = page.get_by_test_id("workspace-storyboard")
    story.get_by_role("button", name="编辑分镜").click()
    story.get_by_label("时间（秒）").fill("12")
    story.get_by_label("镜头内容").fill("夜景降噪对照")
    story.get_by_role("button", name="保存").click()
    expect(story.locator("ol button").filter(has_text="夜景降噪对照")).to_contain_text("00:12")
    page.reload(wait_until="networkidle")
    expect(story).to_contain_text("夜景降噪对照")
    assert rpc("matters.get", {"id": matter_id})["media"][0]["cues"] == [{"seconds": 12, "title": "夜景降噪对照"}]
    return {"spaceId": space, "matterId": matter_id, "cueSeconds": 12, "reclaimedBytes": size,
            "deepLink": "model-providers", "webhook": [first["outcome"], second["outcome"]]}


def restart(info, descriptor):
    os.kill(info["corePid"], signal.SIGTERM)
    for _ in range(100):
        with socket.socket() as sock:
            if sock.connect_ex(("127.0.0.1", info["port"])) != 0:
                break
        time.sleep(.1)
    legacy.sandbox("resume-core", "--sandbox", descriptor)
    legacy.sandbox("doctor", "--sandbox", descriptor)


def verify_reopened(page, info, results):
    def read(method, params):
        return legacy.rpc(page, info, method, params)

    if workspace := results.get("workspace"):
        scope = {k: workspace[k] for k in ("spaceId", "tabId")}
        assert read("workspace.paneState", scope)["state"]["tree"] == workspace["tree"]["state"]["tree"]
        assert read("workspace.roomMessages", scope)[-1]["status"] == "deferred"
    if tooling := results.get("tooling"):
        asset = read("artifacts.get", {"id": tooling["artifactId"]})
        assert (asset["digest"], asset["revision"]) == (tooling["sha256"], tooling["versions"])
    if delivery := results.get("delivery"):
        records = read("deliveries.list", {"spaceId": delivery["spaceId"], "matterId": delivery["matterId"]})
        assert len(records) == delivery["records"]
        assert any(r["idempotencyKey"] == delivery["idempotencyKey"] and r["status"] == "verified" for r in records)
        assert any(r.get("receipt", {}).get("url") == delivery["manualReceipt"] for r in records)
    if studio := results.get("assembly"):
        matter = read("matters.get", {"id": studio["matterId"]})
        assert matter["media"][0]["cues"][0]["seconds"] == studio["cueSeconds"]
        assert any(s["cursor"] == "clip-42" for s in read("intake.list", {"spaceId": studio["spaceId"]}))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--journey", choices=["workspace", "tooling", "delivery", "assembly"])
    args = parser.parse_args()
    evidence = args.out.resolve()
    (evidence / "screenshots").mkdir(parents=True, exist_ok=True)
    errors = dict(console=[], page=[], requests=[], http=[], rpc=[])
    results = {}
    legacy.sandbox("start", "--out", evidence, "--fake-agents", "--fake-pi")
    descriptor = evidence / "sandbox.json"
    try:
        info = json.loads(descriptor.read_text())
        if os.environ.get("CONCLAVE_REQUIRE_RUST") == "1":
            assert info["daemonBackend"] == "rust" and info["nativeIo"], info["daemonBackend"]
        (evidence / "doctor.json").write_text(legacy.sandbox("doctor", "--sandbox", descriptor))
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            for name in ([args.journey] if args.journey else ["workspace", "tooling", "delivery", "assembly"]):
                drive = assembly if name == "assembly" else __import__("w3_" + name).drive
                context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN", timezone_id="UTC")
                page = context.new_page()
                page.set_default_timeout(15000)
                monitor(page, errors)
                try:
                    page.goto(info["url"], wait_until="networkidle")
                    expect(page.get_by_test_id("overview")).to_be_visible()
                    results[name] = drive(page, info, evidence, lambda method, params: legacy.rpc(page, info, method, params))
                    assert not any(errors.values()), errors
                except BaseException:
                    page.screenshot(path=evidence / ("failure-" + name + ".png"))
                    (evidence / "failure.txt").write_text(page.locator("body").inner_text())
                    raise
                finally:
                    context.close()
            restart(info, descriptor)
            page = browser.new_page()
            monitor(page, errors)
            page.goto(info["url"], wait_until="networkidle")
            verify_reopened(page, info, results)
            assert not any(errors.values()), errors
            browser.close()
    finally:
        (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        legacy.sandbox("stop", "--sandbox", descriptor)
    snapshot = json.loads((evidence / "db-and-git-snapshot.json").read_text())
    assert snapshot["database"]["version"] == 77 and snapshot["daemonSessions"]["ok"]
    if not args.journey:
        tables = snapshot["database"]["tables"]
        for table in ["workspace_panes", "workspace_room_messages", "toolkit_mounts", "external_app_outputs", "delivery_records"]:
            assert tables[table]["count"] > 0, table
        for image in ["pane-tiled", "post-test-commit", "comfyui-watchback", "delivery-center", "assembly-hub", "mobile-w3"]:
            assert (evidence / "screenshots" / (image + ".png")).stat().st_size > 5000, image
    (evidence / "result.json").write_text(json.dumps({"ok": True, "schema": 77, "restart": True, "journeys": results}, ensure_ascii=False, indent=2))
    print(f"Wave W3 passed · {', '.join(results)} · Chromium, RPC, SQLite, Core restart · {evidence}")


if __name__ == "__main__":
    main()
