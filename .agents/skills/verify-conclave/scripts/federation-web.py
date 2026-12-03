"""Drive the built workbench against a primary Core with a paired secondary Core."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def switch_space(page, name):
    page.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text=name).click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)


def open_history(page):
    page.locator(".topbar-search").click()
    page.locator(".file-quick-open").get_by_test_id("nav-conversations").click()
    expect(page.locator(".conversation-list")).to_be_visible()


def expand_session_folder(folder):
    if folder.get_attribute("open") is None:
        folder.locator("summary").click()
    expect(folder).to_have_js_property("open", True)


def append_external_turn(config):
    path = Path(config["externalTranscript"])
    updated_at = datetime.now(timezone.utc) + timedelta(seconds=3)
    with path.open("a") as transcript:
        for role, line in [("user", "Browser fixture appended a turn"), ("assistant", config["externalSession"]["update"])]:
            transcript.write(json.dumps({
                "type": "message", "id": f"browser-update-{role}", "timestamp": updated_at.isoformat(),
                "message": {"role": role, "content": [{"type": "text", "text": line}]}
            }) + "\n")
    timestamp = updated_at.timestamp()
    os.utime(path, (timestamp, timestamp))


def drive(page, config, evidence, terminal_output):
    node_label = config["remoteNode"]
    nav_nodes = page.get_by_test_id("nav-nodes")
    hub = page.get_by_test_id("nodes-hub")
    directory = hub.get_by_test_id("node-list")
    detail = hub.get_by_test_id("node-detail")
    nav_nodes.click()
    local = directory.locator('[data-testid="node-select"][data-node-id="local"]')
    expect(local).to_contain_text("本机")
    page.get_by_test_id("node-new").click()
    form = page.get_by_test_id("node-form")
    form.get_by_test_id("node-name").fill(node_label)
    form.get_by_test_id("node-core-url").fill(config["remote"]["url"])
    secret = form.get_by_test_id("node-core-token")
    expect(secret).to_have_attribute("type", "password")
    secret.fill(config["remote"]["token"])
    form.get_by_test_id("node-save").click()
    expect(form).to_have_count(0)

    remote = directory.get_by_test_id("node-select").filter(has_text=node_label)
    expect(remote).to_have_count(1)
    node_id = remote.get_attribute("data-node-id")
    remote.click()
    detail.get_by_test_id("node-test").click()
    expect(remote.locator(".node-dot")).to_have_attribute("data-status", "online")
    expect(remote).to_contain_text("已配对")
    inspection = detail.get_by_test_id("node-inspection")
    expect(detail.get_by_role("heading", name="节点运行检查", exact=True)).to_be_visible()
    expect(inspection.locator(".node-check")).to_have_count(4)
    daemon = "Rust Daemon" if os.getenv("CONCLAVE_REQUIRE_RUST") == "1" else "Daemon"
    for text in ("Core", daemon, "PTY 可用", "pi 1.3.0", config["providerName"], "deepseek-flash"):
        expect(inspection).to_contain_text(text)
    assert config["remote"]["token"] not in page.locator("body").inner_text()
    page.screenshot(path=evidence / "paired-node.png")
    routes = detail.locator(".node-route-settings")
    provider = routes.locator(".provider-entry").filter(has_text=config["providerName"])
    provider.get_by_role("button", name="测试连接", exact=True).click()
    expect(provider.locator(".provider-check[data-ok='true']")).to_have_count(2)
    page.screenshot(path=evidence / "remote-model-probe.png")
    page.set_viewport_size({"width": 390, "height": 720})
    expect(hub.get_by_test_id("node-mobile-select")).to_have_value(node_id)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.screenshot(path=evidence / "mobile-paired-node.png")
    page.set_viewport_size({"width": 1440, "height": 900})

    local.click()
    page.get_by_test_id("project-sessions-tab").click()
    projects = page.get_by_test_id("project-sessions")
    expect(projects).not_to_contain_text(config["externalSession"]["title"])
    remote.click()
    if not projects.is_visible():
        page.get_by_test_id("project-sessions-tab").click()
    folder = projects.get_by_test_id("project-session-folder").filter(
        has=page.locator("summary [title]").filter(has_text=config["externalProject"])
    ).filter(has_text=config["externalSession"]["title"])
    expect(folder).to_be_visible()
    missing = projects.get_by_test_id("project-session-folder").filter(has_text="External project without a directory")
    expect(missing).to_contain_text("目录已不存在")
    expect(missing.get_by_test_id("project-session-open")).to_have_count(0)
    search = projects.get_by_role("searchbox")
    search.fill(config["externalSession"]["title"])
    expect(folder).to_be_visible()
    expect(missing).to_have_count(0)
    search.clear()
    expect(missing).to_be_visible()
    expand_session_folder(missing)
    page.screenshot(path=evidence / "directory-groups.png")
    missing.get_by_test_id("project-session-preview").click()
    expect(page.get_by_role("dialog", name="External project without a directory")).to_be_visible()
    page.keyboard.press("Escape")
    expand_session_folder(folder)
    import_button = folder.get_by_test_id("project-session-open")
    expect(import_button).to_have_text("导入并打开")
    import_button.click()
    imported = page.locator(".chat-view").get_by_text(config["externalSession"]["reply"], exact=True)
    expect(imported).to_be_visible()
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)
    page.screenshot(path=evidence / "imported-conversation.png")

    append_external_turn(config)
    nav_nodes.click()
    remote.click()
    if not projects.is_visible():
        page.get_by_test_id("project-sessions-tab").click()
    expand_session_folder(folder)
    expect(import_button).to_have_text("同步并打开")
    import_button.click()
    expect(page.locator(".chat-view").get_by_text(config["externalSession"]["update"], exact=True)).to_be_visible()
    page.screenshot(path=evidence / "synced-conversation.png")

    nav_nodes.click()
    remote.click()
    detail.get_by_test_id("node-open-terminal").click()
    terminal = page.get_by_test_id("workspace-terminal").locator(".xterm-helper-textarea")
    expect(terminal).to_be_attached()
    terminal.focus()
    proof = Path(config["terminalProof"])
    terminal.press_sequentially(f"test -t 0 && printf 'FEDERATION-%s\\n' $((6*7)) | tee '{proof}'")
    terminal.press("Enter")
    for _ in range(150):
        if proof.exists() and "FEDERATION-42" in "".join(terminal_output):
            break
        page.wait_for_timeout(50)
    assert proof.read_text().strip() == "FEDERATION-42"
    assert "FEDERATION-42" in "".join(terminal_output), terminal_output
    terminal_tab = page.get_by_test_id("work-tab-bar").locator('[data-tab-kind="terminal"]')
    terminal_host = terminal_tab.locator(".work-tab-host")
    expect(terminal_host).to_have_text(node_label)
    assert terminal_host.evaluate("badge => badge.scrollWidth <= badge.clientWidth")
    expect(terminal_tab.get_by_test_id("work-tab-select")).to_have_attribute("title", re.compile(f"运行位置：{re.escape(node_label)}"))
    page.screenshot(path=evidence / "remote-terminal.png")
    terminal_tab.get_by_test_id("work-tab-close").click()
    expect(page.get_by_test_id("workspace-terminal")).to_have_count(0)

    nav_nodes.click()
    remote.click()
    detail.get_by_test_id("node-new-conversation").click()
    target = page.get_by_test_id("draft-node")
    expect(target).to_have_value(node_id)
    field = page.get_by_role("textbox", name="第一条消息")
    expect(field).to_be_visible()
    page.locator(".chat-draft-agent").filter(has_text="Pi").click()
    page.get_by_test_id("draft-provider").get_by_role("button").click()
    page.get_by_role("menuitemradio", name=config["providerName"], exact=False).click()
    active_draft = page.get_by_test_id("work-tab-bar").locator('[data-tab-kind="draft"][data-active="true"]')
    active_draft.get_by_test_id("work-tab-close").click()
    nav_nodes.click()
    remote.click()
    page.get_by_test_id("active-sessions-tab").click()
    provider.get_by_test_id("node-start-route").click()
    expect(target).to_have_value(node_id)
    expect(page.get_by_test_id("draft-provider")).to_contain_text(config["providerName"])
    page.screenshot(path=evidence / "remote-draft.png")
    field.fill(config["prompt"])
    field.press("Enter")
    remote_message = page.locator(".chat-view").get_by_text("Remote Pi: " + config["prompt"], exact=True)
    expect(remote_message).to_be_visible(timeout=50_000)
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)
    chat_input = page.get_by_role("textbox", name="给 Agent 的消息")
    chat_input.fill(config["followup"])
    chat_input.press("Enter")
    second_reply = page.locator(".chat-view").get_by_text("Remote Pi: " + config["followup"], exact=True)
    expect(second_reply).to_be_visible()
    page.reload(wait_until="networkidle")
    expect(remote_message).to_be_visible(timeout=20_000)
    expect(second_reply).to_be_visible()
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)
    active_chat = page.get_by_test_id("work-tab-bar").locator('[data-tab-kind="conversation"][data-active="true"]')
    chat_host = active_chat.locator(".work-tab-host")
    expect(chat_host).to_have_text(node_label)
    assert chat_host.evaluate("badge => badge.scrollWidth <= badge.clientWidth")
    page.screenshot(path=evidence / "remote-chat-restored.png")
    chat_id = active_chat.get_attribute("data-tab-id")
    active_chat.get_by_test_id("work-tab-close").click()
    expect(remote_message).to_have_count(0)
    page.get_by_test_id("nav-overview").click()
    page.get_by_test_id(f"overview-resume-{chat_id}").click()
    expect(remote_message).to_be_visible()
    expect(second_reply).to_be_visible()

    initial_space = page.get_by_test_id("space-switcher").locator("strong").inner_text().strip()
    switch_space(page, config["otherSpace"])
    expect(page.get_by_test_id("work-tab")).to_have_count(0)
    open_history(page)
    expect(page.locator(".conversation-list .conversation-row")).to_have_count(0)
    expect(remote_message).to_have_count(0)
    nav_nodes.click()
    expect(remote).to_have_count(0)
    page.reload(wait_until="networkidle")
    expect(page.get_by_test_id("space-switcher")).to_contain_text(config["otherSpace"])
    expect(remote).to_have_count(0)
    page.screenshot(path=evidence / "isolated-second-space.png")
    switch_space(page, initial_space)
    expect(remote_message).to_be_visible(timeout=15_000)
    page.get_by_test_id("handoff-node").select_option("local")
    chat_input.fill(config["handoff"])
    page.locator(".chat-handoff-send").click()
    reply = page.locator(".chat-view").get_by_text("Local Pi:", exact=False)
    expect(reply).to_be_visible(timeout=30_000)
    expect(page.get_by_role("button", name=f"原会话 · {node_label}", exact=True)).to_be_visible()
    expect(page.locator(".chat-view")).to_contain_text(config["handoff"])
    expect(page.locator(".chat-view")).to_contain_text(config["followup"])
    page.screenshot(path=evidence / "handoff-reply.png")
    return node_id


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    evidence = parser.parse_args().out
    config = json.load(sys.stdin)
    errors = {"console": [], "page": [], "requests": [], "http": [], "nonPrimaryWebSocket": []}
    terminal_output = []
    socket_ports = []
    leaked_secrets = []

    def receive(payload):
        if isinstance(payload, bytes):
            payload = payload.decode()
        if config["remote"]["token"] in payload:
            leaked_secrets.append("secondary credential returned on primary WebSocket")
        frame = json.loads(payload)
        if frame.get("method") == "sessions.data":
            terminal_output.append(frame["params"]["data"])

    def socket_open(socket):
        address = urlsplit(socket.url)
        socket_ports.append(address.port)
        if address.port != config["primaryPort"]:
            errors["nonPrimaryWebSocket"].append(address.netloc)
        socket.on("framereceived", receive)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
        page.set_default_timeout(20_000)
        page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: errors["page"].append(str(err)))
        page.on("requestfailed", lambda req: errors["requests"].append([req.method, urlsplit(req.url).path, req.failure]))
        page.on("response", lambda res: errors["http"].append([res.status, urlsplit(res.url).path]) if res.status >= 400 else None)
        page.on("websocket", socket_open)
        try:
            page.goto(config["url"], wait_until="networkidle")
            node_id = drive(page, config, evidence, terminal_output)
            assert socket_ports and not leaked_secrets and not any(errors.values()), (errors, leaked_secrets)
            (evidence / "browser-result.json").write_text(json.dumps({"ok": True, "nodeId": node_id, "sockets": socket_ports}, indent=2))
        except BaseException:
            page.screenshot(path=evidence / "failure.png")
            (evidence / "failure.txt").write_text(page.locator("body").inner_text())
            raise
        finally:
            (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
            browser.close()


if __name__ == "__main__":
    main()
