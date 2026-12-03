"""Watch a remote app's output through paired cores and inspect its local receipt."""
import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import sqlite3
import subprocess
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import expect


class ComfyHealth(BaseHTTPRequestHandler):
    def do_GET(self):
        payload = json.dumps({"status": "ready", "queue": 0, "vram": "12 GiB"}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, *args):
        pass


def peer_rpc(peer, method, params):
    # Independent operator connection on the peer registers its allowed directory.
    command = """import { connectRpc } from './packages/protocol/src/client.ts'
      const client = await connectRpc(process.env.W3_PEER_URL)
      try { console.log(JSON.stringify(await client.call(process.argv[1], JSON.parse(process.argv[2])))) }
      finally { client.close() }"""
    import os
    run = subprocess.run(["node", "--import", "tsx", "--input-type=module", "-e", command, method, json.dumps(params)],
                         env={**os.environ, "W3_PEER_URL": peer["wsUrl"]}, cwd=peer["repoRoot"],
                         text=True, capture_output=True, check=True)
    return json.loads(run.stdout)


def drive(page, info, evidence, rpc):
    scripts = Path(__file__).resolve().parent
    directory = evidence / "tooling-peer"
    script = ["node", str(scripts / "sandbox.mjs")]
    subprocess.run([*script, "start", "--out", str(directory), "--fake-agents"], check=True, capture_output=True)
    peer = json.loads((directory / "sandbox.json").read_text())
    http = ThreadingHTTPServer(("127.0.0.1", 0), ComfyHealth)
    thread = Thread(target=http.serve_forever, daemon=True)
    thread.start()
    try:
        assert peer["daemonBackend"] == "rust"
        doctor = subprocess.run([*script, "doctor", "--sandbox", str(directory / "sandbox.json")],
                                capture_output=True, text=True, check=True)
        (directory / "doctor.json").write_text(doctor.stdout)
        assert json.loads(doctor.stdout)["healthy"]
        origin = urlsplit(peer["url"])
        node = "w3-media"
        title = "手机夜景怎么少一点噪点"
        space = next(s for s in rpc("workbenchesV2.list", {}) if s["id"] == "default")
        scope = {"spaceId": space["id"]}
        rpc("nodes.save", {"id": node, "label": "ubuntu-build · 剪辑", "supportsAgentHost": True,
                           "transport": {"kind": "core", "url": origin.scheme + "://" + origin.netloc,
                                         "sshTarget": {"host": "ubuntu-build", "user": "studio"}},
                           "token": peer["token"], "allowedSpaces": [space["id"]]})
        out = Path(peer["scratchDir"]) / "media"
        out.mkdir()
        resource = peer_rpc(peer, "resources.save", {"spaceId": "default", "nodeId": "local", "kind": "directory",
                            "label": "ComfyUI outputs", "uriOrPath": str(out), "defaultAccess": "read_only"})
        base = f"http://127.0.0.1:{http.server_port}"
        app = rpc("externalApps.save", {**scope, "id": "comfyui", "name": "ComfyUI", "kind": "comfyui", "nodeId": node,
                  "healthUrl": base + "/system_stats", "launchUrl": base + "/", "resourceHints": "RTX 2000 Ada",
                  "watchDirectory": {"resourceId": resource["id"], "relativePath": "."}})
        assert "studio@ubuntu-build" in app["sshForwardHint"]
        rpc("mcpServers.save", {"name": "studio-media", "previousName": None, "enabled": True, "agents": ["claude"],
                                "transport": {"type": "http", "url": base + "/mcp", "headers": []}})
        rpc("toolkits.save", {**scope, "id": "studio-edit", "name": "自媒体剪辑包",
                             "mcpServers": ["studio-media"], "externalAppIds": ["comfyui"]})
        matter = rpc("matters.save", {**scope, "title": title, "kind": "topic", "stage": space["stages"][0]["key"],
                     "body": "先对比同一张夜景的降噪前后，再把选中的封面带回剪辑台。"})
        page.get_by_test_id("nav-matters").click()
        page.get_by_test_id("workbench-select-" + matter["id"]).click()
        page.get_by_test_id("open-matter-workspace").click()
        canvas = page.get_by_test_id("workspace-canvas")
        expect(canvas).to_be_visible()
        if canvas.get_attribute("data-mode") == "tiled":
            page.get_by_test_id("workspace-mode-toggle").click()
        page.get_by_test_id("workspace-inspector-tools").click()
        pill = page.get_by_test_id("toolkit-pill-studio-edit")
        expect(pill).to_have_attribute("aria-pressed", "false")
        pill.click()
        expect(pill).to_have_attribute("aria-pressed", "true")
        card = page.get_by_test_id("external-app-comfyui")
        expect(card).to_contain_text("12 GiB")
        expect(card.locator("a")).to_have_attribute("href", base + "/")
        expect(card.locator("a")).to_have_attribute("target", "_blank")
        card.locator("summary").click()
        expect(card).to_contain_text(app["sshForwardHint"])
        expect(card.locator("iframe")).to_have_count(0)
        file = out / "output_001.png"
        shutil.copyfile(Path(info["repoRoot"]) / "docs/assets/dependency.png", file)
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        output = page.get_by_test_id("watched-output")
        expect(output).to_contain_text("output_001.png", timeout=30000)
        expect(output).to_contain_text("v1")
        expect(output).to_contain_text(digest[:8])
        first_message = page.get_by_role("textbox", name="第一条消息")
        first_message.fill("请记录本次审片所用的素材版本，确认剪辑时引用同一份输出。")
        first_message.press("Enter")
        expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
        chat_id = page.locator('[data-tab-kind="conversation"][data-active="true"]').get_attribute("data-tab-id")
        expect(pill).to_have_attribute("aria-pressed", "true")
        with sqlite3.connect(f"file:{info['home']}/conclave.db?mode=ro", uri=True) as db:
            selected = db.execute("SELECT selection FROM conversation_tool_selection WHERE conversation_id=?", (chat_id,)).fetchone()
            assert json.loads(selected[0])["mcpServers"] == ["studio-media"]
        pill.click()
        expect(card).to_have_count(0)
        pill.click()
        expect(pill).to_have_attribute("aria-pressed", "true")
        shutil.copyfile(Path(info["repoRoot"]) / "docs/assets/handoff.png", file)
        second_digest = hashlib.sha256(file.read_bytes()).hexdigest()
        expect(output).to_have_count(2, timeout=30000)
        expect(output.first).to_contain_text("v2")
        page.reload(wait_until="networkidle")
        expect(pill).to_have_attribute("aria-pressed", "true")
        expect(output).to_have_count(2)
        expect(card).to_contain_text("服务在线")
        card.locator("summary").click()
        page.screenshot(path=evidence / "screenshots/comfyui-watchback.png", animations="disabled")
        rows = rpc("artifacts.list", {**scope, "matterId": matter["id"]})
        assert [(a["kind"], a["revision"], a["digest"], a["nodeId"]) for a in rows] == [
            ("media", 1, digest, node), ("media", 2, second_digest, node)]
        assert rows[0]["metadata"]["resourceId"] == resource["id"]
        with sqlite3.connect(f"file:{info['home']}/conclave.db?mode=ro", uri=True) as db:
            saved = db.execute("SELECT id,digest FROM artifacts WHERE matter_id=? ORDER BY revision", (matter["id"],)).fetchall()
            assert saved == [(rows[0]["id"], digest), (rows[1]["id"], second_digest)]
        return {"matterId": matter["id"], "artifactId": rows[1]["id"], "sha256": second_digest, "versions": 2, "resourceId": resource["id"],
                "nodeId": node, "sshHint": app["sshForwardHint"], "peerBackend": peer["daemonBackend"]}
    finally:
        http.shutdown()
        http.server_close()
        thread.join()
        subprocess.run([*script, "stop", "--sandbox", str(directory / "sandbox.json")], check=True, capture_output=True)
