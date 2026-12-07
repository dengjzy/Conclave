"""Exercise remote free conversations in the built workbench."""

import argparse
import json
from pathlib import Path
import struct
import sys
from urllib.parse import urlsplit
import zlib

from playwright.sync_api import expect, sync_playwright

def switch_space(page, name):
    page.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text=name).click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)


def upload_image(page, evidence, number, rgb):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    image = evidence / f"message-{number}.png"
    header = struct.pack(">IIBBBBB", 12, 12, 8, 2, 0, 0, 0)
    pixels = (b"\x00" + bytes(rgb) * 12) * 12
    image.write_bytes(
        b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b"")
    )
    page.locator('.chat-input-card input[type="file"]').set_input_files(image)
    expect(page.locator(".chat-input-card .chat-image-button img")).to_have_js_property("naturalWidth", 12)


def drive(page, cfg, evidence):
    page.get_by_test_id("nav-nodes").click()
    page.locator(f'[data-testid="node-select"][data-node-id="{cfg["scope"]["nodeId"]}"]').click()
    page.get_by_test_id("node-new-conversation").click()
    expect(page.get_by_test_id("draft-node")).to_have_value(cfg["scope"]["nodeId"])
    page.locator(".chat-draft-agent").filter(has_text="Claude").click()

    directory = page.get_by_role("textbox", name="远程工作目录（可选）")
    browse = page.get_by_role("button", name="浏览远端目录", exact=True)
    dialog = page.get_by_role("dialog", name="选择目录 / 打开项目", exact=True)
    select = dialog.get_by_role("button", name="选择当前目录", exact=True)
    expect(directory).to_have_value("")
    browse.click()
    expect(select).to_be_enabled()
    expect(dialog.get_by_role("button", name="系统原生窗口", exact=True)).to_have_count(0)
    expect(dialog).to_contain_text(cfg["scope"]["nodeId"])
    dialog.get_by_role("textbox", name="新建文件夹").fill(cfg["folder"])
    dialog.get_by_role("button", name="新建文件夹", exact=True).click()
    created = dialog.get_by_role("button", name=cfg["folder"], exact=True)
    expect(created).to_be_visible()
    page.screenshot(path=evidence / "remote-folder-created.png")
    created.click()
    expect(dialog.locator('[aria-current="location"]')).to_have_text(cfg["folder"])
    dialog.get_by_role("button", name="家目录", exact=True).click()
    expect(created).to_be_visible()
    created.click()
    select.click()
    expect(directory).to_have_value(cfg["createdPath"])

    directory.fill(cfg["repo"])
    browse.click()
    expect(dialog.locator('[aria-current="location"]')).to_have_text(Path(cfg["repo"]).name)
    select.click()
    expect(directory).to_have_value(cfg["repo"])
    branch = page.locator(".chat-draft-branch")
    expect(branch).to_contain_text("main")
    branch.click()
    page.get_by_role("button", name=cfg["branch"], exact=True).click()
    expect(branch).to_contain_text(cfg["branch"])

    draft = page.get_by_role("textbox", name="第一条消息")
    draft.fill(cfg["prompts"][0])
    draft.press("End")
    draft.press_sequentially(" @remote-draft-marker")
    option = page.get_by_role("option", name=cfg["file"], exact=True)
    expect(option).to_be_visible()
    page.screenshot(path=evidence / "remote-branch-file-mention.png")
    option.click()
    upload_image(page, evidence, 1, (232, 98, 65))
    draft.press("Enter")

    chat = page.locator(".chat-view")
    replies = chat.get_by_text(cfg["reply"], exact=True)
    expect(replies).to_have_count(1, timeout=50_000)
    expect(page.get_by_test_id("conversation-node")).to_contain_text(cfg["scope"]["nodeId"])
    input_box = page.get_by_role("textbox", name="给 Agent 的消息")
    input_box.fill(cfg["prompts"][1])
    upload_image(page, evidence, 2, (60, 88, 221))
    input_box.press("Enter")
    expect(replies).to_have_count(2)

    page.reload(wait_until="networkidle")
    expect(replies).to_have_count(2)
    thumbs = chat.locator(".chat-user .chat-image-button img")
    expect(thumbs).to_have_count(2)
    for index in range(2):
        expect(thumbs.nth(index)).to_have_js_property("naturalWidth", 12)
    page.screenshot(path=evidence / "remote-images-restored.png")
    initial_space = page.get_by_test_id("space-switcher").locator("strong").inner_text().strip()
    switch_space(page, cfg["otherSpace"])
    expect(page.get_by_test_id("work-tab")).to_have_count(0)
    expect(replies).to_have_count(0)
    page.screenshot(path=evidence / "remote-session-isolated.png")
    switch_space(page, initial_space)
    expect(replies).to_have_count(2)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    evidence = parser.parse_args().out
    cfg = json.load(sys.stdin)
    errors = {"console": [], "page": [], "requests": [], "http": [], "websocket": []}
    scoped_methods = {
        "fs.listDirectories", "fs.createDirectory", "projects.branches", "projects.searchFiles",
        "attachments.stat", "attachments.read"
    }
    calls = []

    def sent(payload):
        frame = json.loads(payload)
        if frame.get("method") in scoped_methods:
            calls.append(frame)

    def received(payload):
        if isinstance(payload, bytes):
            payload = payload.decode()
        if cfg["remoteToken"] in payload:
            errors["websocket"].append("Secondary token in primary WebSocket response")

    def websocket(socket):
        if urlsplit(socket.url).port != cfg["primaryPort"]:
            errors["websocket"].append("Browser opened a WebSocket outside the primary Core")
        socket.on("framesent", sent)
        socket.on("framereceived", received)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
        page.set_default_timeout(20_000)
        page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda error: errors["page"].append(str(error)))
        page.on("requestfailed", lambda request: errors["requests"].append([urlsplit(request.url).path, request.failure]))
        page.on("response", lambda response: errors["http"].append([urlsplit(response.url).path, response.status]) if response.status >= 400 else None)
        page.on("websocket", websocket)
        try:
            page.goto(cfg["url"], wait_until="networkidle")
            drive(page, cfg, evidence)
            scoped = [
                (call["method"], call["params"]) for call in calls
                if all(call["params"].get(key) == value for key, value in cfg["scope"].items())
            ]
            assert ("fs.listDirectories", cfg["scope"]) in scoped
            assert ("fs.createDirectory", {**cfg["scope"], "path": cfg["createdPath"]}) in scoped
            assert ("projects.branches", {**cfg["scope"], "path": cfg["repo"]}) in scoped
            assert ("projects.searchFiles", {**cfg["scope"], "roots": [cfg["repo"]], "query": "remote-draft-marker"}) in scoped
            assert len({params["id"] for method, params in scoped if method == "attachments.read"}) == 2
            assert not any(errors.values()), errors
            (evidence / "browser-result.json").write_text(json.dumps({"ok": True, "scopedCalls": scoped}, indent=2))
        except BaseException:
            page.screenshot(path=evidence / "failure.png")
            (evidence / "failure.txt").write_text(page.locator("body").inner_text())
            raise
        finally:
            (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
            browser.close()


if __name__ == "__main__":
    main()
