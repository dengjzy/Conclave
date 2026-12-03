"""Exercise pane persistence, federated room mentions, daemon checks and Git commits."""
from importlib import import_module
import json
import os
from pathlib import Path
import signal
import subprocess
import time

from playwright.sync_api import expect

workbench = import_module("saved-workbench-web")


def until(read, seconds=30):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = read()
        if value:
            return value
        time.sleep(.25)
    raise AssertionError("Timed out waiting for workspace state")


def drive(page, info, evidence, rpc):
    shots = evidence / "screenshots"
    shots.mkdir(exist_ok=True)
    name = "固件验证"
    space = workbench.create_space(page, info, name, "engineering")
    issue = workbench.create_matter(page, info, space, "二次唤醒后读取状态失败", "设备从休眠恢复后，第二次读取状态返回 EAGAIN。复核测试结果并提交修复。")
    repo = Path(info["sampleRepo"])
    assert repo.parent == Path(info["scratchDir"]) and "conclave-sandbox-" in repo.parent.name
    resource = rpc("resources.save", {"kind": "git_repo", "spaceId": space, "label": "固件仓库", "uriOrPath": str(repo), "defaultAccess": "in_place"})
    rpc("matters.save", {**issue, "resourceIds": [resource["id"]], "externalRef": {
        "connectorId": "GitHub", "externalKey": "fw#184", "snapshotMarkdown": issue["body"],
        "url": "https://example.invalid/issues/184", "fetchedAt": int(time.time() * 1000)}})
    secondary = evidence / "workspace-peer"
    workbench.sandbox("start", "--out", secondary, "--fake-agents")
    peer_info = json.loads((secondary / "sandbox.json").read_text())
    try:
        peer_node = "ubuntu-build"
        rpc("nodes.save", {"id": peer_node, "label": peer_node, "transport": {"kind": "core", "url": f"http://127.0.0.1:{peer_info['port']}"},
                           "token": peer_info["token"], "supportsAgentHost": True, "allowedSpaces": [space]})
        assert rpc("nodes.testConnection", {"id": peer_node})["status"] == "online"
        remote = rpc("conversations.create", {"spaceId": space, "nodeId": peer_node, "agent": "claude", "deferStart": True, "projectPaths": [peer_info["sampleRepo"]]})
        page.get_by_test_id(f"workbench-select-{issue['id']}").click()
        page.get_by_test_id("open-matter-workspace").click()
        canvas = page.get_by_test_id("workspace-canvas")
        field = page.get_by_test_id("matter-workspace-ready").get_by_role("textbox", name="第一条消息")
        expect(field).to_be_focused()
        draft = page.locator('[data-tab-kind="draft"][data-active="true"]').get_attribute("data-tab-id")
        scope = {"spaceId": space, "tabId": draft}
        if canvas.get_attribute("data-mode") != "room":
            page.get_by_test_id("workspace-mode-toggle").click()
        expect(canvas).to_have_attribute("data-mode", "room")
        expect(canvas.get_by_test_id("workspace-toggle-inspector")).to_have_accessible_name("详情栏")
        field.fill("请核对二次唤醒的状态锁和测试。")
        field.press("Enter")
        expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
        chat = page.locator('[data-tab-kind="conversation"][data-active="true"]').get_attribute("data-tab-id")
        assert rpc("conversations.get", {"id": chat})["projectPaths"] == [str(repo)]
        page.get_by_test_id("workspace-dock-summon").click()
        pill = page.get_by_test_id("room-peer-" + remote["id"])
        expect(pill).to_contain_text(peer_node)
        pill.click()
        page.get_by_test_id("room-summon-text").fill("请在 Ubuntu 上复核二次唤醒测试。")
        page.get_by_test_id("room-summon-send").click()
        messages = canvas.get_by_test_id("room-message")
        expect(messages.first).to_contain_text("已送达")
        expect(messages.first).to_contain_text("Fake Claude sandbox response.", timeout=45000)
        composer = canvas.locator(".chat-input-card [contenteditable=true]").last
        composer.fill("@claude@ubuntu-build 请报告节点上的验证结论。")
        composer.press("Enter")
        expect(messages).to_have_count(2)
        expect(messages.last).to_contain_text("Fake Claude sandbox response.", timeout=45000)
        os.kill(peer_info["corePid"], signal.SIGTERM)
        until(lambda: next((c.get("nodeOffline") for c in rpc("conversations.list", {"spaceId": space}) if c["id"] == remote["id"]), False))
        page.get_by_test_id("room-members-open").click()
        expect(pill).to_contain_text("离线", timeout=10000)
        pill.click()
        page.get_by_test_id("room-summon-text").fill("节点恢复后请再次确认。")
        page.get_by_test_id("room-summon-send").click()
        expect(messages.last).to_contain_text("已暂存")
        canvas.get_by_role("button", name="多窗格平铺", exact=True).click()
        expect(canvas).to_have_attribute("data-mode", "tiled")
        page.get_by_test_id("workspace-add-pane").click()
        page.get_by_test_id("workspace-pane-kind").select_option("terminal")
        page.get_by_test_id("workspace-pane-add-confirm").click()
        expect(canvas.get_by_test_id("workspace-terminal")).to_be_visible()
        # The terminal belongs to the daemon, including after rearranging panes.
        terminal = next(t for t in rpc("terminals.list", {"spaceId": space}) if not t.get("command"))
        rpc("sessions.write", {"sessionId": terminal["sessionId"], "data": "git status --short --branch\r"})
        expect(canvas.get_by_test_id("workspace-tile")).to_have_count(4)
        terminal_tile = canvas.locator('[data-pane-kind="terminal"]')
        terminal_tile.get_by_role("button", name="窗格操作").click()
        terminal_tile.get_by_role("button", name="聚焦").click()
        expect(canvas.get_by_test_id("workspace-tile")).to_have_count(1)
        terminal_tile.get_by_role("button", name="窗格操作").click()
        terminal_tile.get_by_role("button", name="还原").click()
        expect(canvas.get_by_test_id("workspace-tile")).to_have_count(4)
        saved = rpc("workspace.paneState", scope)
        assert saved["state"]["focused"] is None
        page.reload(wait_until="networkidle")
        expect(canvas).to_have_attribute("data-mode", "tiled")
        expect(canvas.get_by_test_id("workspace-tile")).to_have_count(4)
        expect(messages.last).to_contain_text("已暂存")
        assert rpc("workspace.paneState", scope) == saved
        other = workbench.create_space(page, info, "独立验证空间", "general")
        assert rpc("workspace.paneState", {**scope, "spaceId": other}) is None
        expect(canvas).to_have_count(0)
        workbench.switch_space(page, name)
        expect(canvas).to_have_attribute("data-mode", "tiled")
        expect(canvas.get_by_test_id("workspace-tile")).to_have_count(4)
        check_file = repo / "resume.test.mjs"
        check_file.write_text('import test from "node:test"\nimport assert from "node:assert/strict"\ntest("second wake releases the pending lock", () => assert.equal(new Set().size, 0))\n')
        test_run = rpc("terminals.run", {"conversationId": chat, "command": "node --test resume.test.mjs", "cwd": str(repo)})
        assert test_run["outcome"] == "started", test_run
        review = canvas.locator('[data-pane-kind="review"]').get_by_test_id("post-test-review")
        expect(review).to_be_visible(timeout=20000)
        expect(review).to_contain_text("second wake releases the pending lock")
        expect(review).to_contain_text("resume.test.mjs")
        expect(canvas.locator(".chat-skeleton")).to_have_count(0)
        expect(canvas.locator(".chat-user-text, .chat-entry[data-user]").filter(has_text="请核对二次唤醒").first).to_be_visible()
        rpc("sessions.write", {"sessionId": terminal["sessionId"], "data": "git status --short --branch\r"})
        expect(canvas.get_by_test_id("workspace-terminal").locator(".xterm-rows")).to_contain_text("resume.test.mjs")
        page.screenshot(path=shots / "pane-tiled.png", animations="disabled")
        canvas.get_by_role("button", name="单窗格对话", exact=True).click()
        expect(canvas).to_have_attribute("data-mode", "room")
        expect(canvas.get_by_test_id("workspace-inspector-review")).to_have_attribute("aria-pressed", "true")
        review = canvas.locator(".canvas-inspector").get_by_test_id("post-test-review")
        review.get_by_role("button", name="resume.test.mjs", exact=False).click()
        expect(review.locator(".file-diff")).to_contain_text("new Set()")
        review.locator(".file-diff-header button").click()
        review.get_by_test_id("workspace-commit-preview").click()
        message = "test: cover second wake lock release"
        review.get_by_test_id("workspace-commit-message").fill(message)
        page.screenshot(path=shots / "post-test-commit.png", animations="disabled")
        review.get_by_test_id("workspace-commit-confirm").click()
        sha = until(lambda: (lambda text: text.split()[0] if message in text else None)(
            subprocess.check_output(["git", "-C", str(repo), "log", "-1", "--format=%H %s"], text=True)))
        assert subprocess.check_output(["git", "-C", str(repo), "status", "--porcelain"], text=True) == ""
        page.set_viewport_size({"width": 390, "height": 720})
        expect(canvas).to_be_visible()
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        overlap = page.locator(".topbar").evaluate("""top => {
          const buttons = [...top.querySelectorAll('button')].map(el => [el, el.getBoundingClientRect()])
            .filter(([, r]) => r.width && r.height)
          for (const [i, [left, a]] of buttons.entries()) {
            for (const [right, b] of buttons.slice(i + 1)) {
              if (Math.min(a.right, b.right) > Math.max(a.left, b.left) + 1 &&
                  Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top) + 1)
                return [left.outerHTML.slice(0, 140), right.outerHTML.slice(0, 140)]
            }
          }
          return null
        }""")
        assert not overlap, overlap
        page.get_by_test_id("room-members-open").click()
        expect(pill).to_be_visible()
        page.screenshot(path=shots / "mobile-w3.png", animations="disabled")
        page.get_by_test_id("room-members").get_by_role("button", name="关闭").click()
        page.set_viewport_size({"width": 1440, "height": 900})
        page.get_by_test_id("nav-overview").click()
        return {"spaceId": space, "matterId": issue["id"], "tabId": draft, "tree": saved, "peer": remote["id"], "commit": sha}
    finally:
        workbench.sandbox("stop", "--sandbox", secondary / "sandbox.json")
