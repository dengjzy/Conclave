"""Drive the built workbench against a primary Core with a paired secondary Core."""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sys
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def switch_space(page, space_id):
    page.locator(".topbar-search").click()
    page.get_by_test_id(f"quick-space-{space_id}").click()
    page.wait_for_function("id => JSON.parse(localStorage.getItem('conclave.preferences')).activeSpaceId === id", arg=space_id)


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


def verify_remote_catalog(page, node_id, catalog_file, requests, evidence):
    agent = page.locator(".chat-draft-agent").filter(has_text="OpenCode")
    agent.click()
    retry = page.get_by_role("button", name="默认模型 · 重试", exact=True)
    expect(retry).to_be_enabled()
    page.screenshot(path=evidence / "remote-catalog-unavailable.png")
    Path(catalog_file).write_text(json.dumps({"data": [
        {"providerID": "fixture", "id": "recovered", "name": "Recovered", "enabled": True}
    ]}))
    retry.click()
    picker = page.locator(".chat-picker[aria-haspopup='menu']").filter(has_text="默认模型")
    picker.click()
    recovered = page.get_by_role("menuitemradio", name="fixture/Recovered")
    expect(recovered).to_be_visible()
    assert any(frame.get("method") == "conversations.chatCatalog" and
               frame["params"].get("nodeId") == node_id and frame["params"].get("refresh") is True
               for frame in requests)
    recovered.click()
    page.screenshot(path=evidence / "remote-catalog-recovered.png")
    page.reload(wait_until="networkidle")
    expect(page.get_by_test_id("draft-node")).to_have_value(node_id)
    agent.click()
    cached = page.evaluate("id => JSON.parse(localStorage.getItem('conclave.agentCatalogsByNode'))[id]", node_id + ":opencode")
    assert [model["id"] for model in cached["models"]] == ["fixture/recovered"]
    page.locator(".chat-picker[aria-haspopup='menu']").filter(has_text="默认模型").click()
    expect(recovered).to_be_visible()
    page.screenshot(path=evidence / "remote-catalog-restored.png")
    page.keyboard.press("Escape")


def verify_composer_commands(page, field):
    commands = page.get_by_role("listbox", name="斜杠命令")
    saved = commands.get_by_role("option").get_by_text("/pairing-check", exact=True)
    field.fill("/")
    expect(saved).to_be_visible()
    expect(commands.get_by_text("/peer", exact=True)).to_have_count(0)
    field.fill("/peer")
    expect(field).to_have_text("/peer")
    expect(commands).to_have_count(0)
    field.fill("/pairing-check")
    saved.click()
    expect(field).to_have_text("Check the pairing")


def verify_node_configuration(page, config, evidence, remote, node_id):
    form = page.get_by_test_id("node-form")
    form_url = form.get_by_test_id("node-core-url")
    fallbacks = form.get_by_test_id("node-core-fallbacks")
    checks = page.get_by_test_id("node-inspection")
    connection = checks.locator(".node-check").filter(has_text="连接状态")
    active_url = config["remote"]["url"]
    active_address = urlsplit(active_url).netloc
    nav_nodes = page.get_by_test_id("nav-nodes")
    edit = page.get_by_test_id("node-edit")

    edit.click()
    body = page.get_by_role("dialog", name="节点配置").locator(".modal-body")
    assert body.evaluate("el => parseFloat(getComputedStyle(el).paddingInlineStart) > 0")
    ssh_host = body.get_by_test_id("node-core-ssh-host")
    expect(ssh_host).to_be_visible()
    expect(ssh_host).to_have_attribute("placeholder", "build-host / 192.0.2.10")
    expect(form.get_by_test_id("node-core-token")).to_have_value("")
    form_url.fill(config["refusedUrl"])
    fallbacks.fill("not a URL")
    form.get_by_test_id("node-save").click()
    expect(form.get_by_role("alert")).to_contain_text("第 1 行")
    fallbacks.fill(active_url)
    ssh_host.fill("fixture-ssh")
    page.screenshot(path=evidence / "node-configuration.png")
    form.get_by_test_id("node-save").click()
    expect(form).to_have_count(0)
    expect(connection.locator(".node-badge")).to_have_text("备用地址")
    expect(connection).to_contain_text(f"SSH 隧道 · {active_address} → fixture-ssh")
    expect(remote).to_contain_text("已配对")
    page.screenshot(path=evidence / "node-fallback.png")

    page.reload(wait_until="networkidle")
    nav_nodes.click()
    remote.click()
    expect(connection.locator(".node-badge")).to_have_text("备用地址")
    edit.click()
    expect(form_url).to_have_value(config["refusedUrl"])
    expect(fallbacks).to_have_value(active_url)
    form_url.fill(active_url)
    fallbacks.fill(config["refusedUrl"])
    form.get_by_role("spinbutton", name="远端 Core 端口").fill("43551")
    form.get_by_role("checkbox", name="由 Core 自动托管并保活 SSH 隧道").check()
    form.get_by_test_id("node-save").click()
    expect(form).to_have_count(0)
    # The live secondary already listens on the loopback port, so Core reuses it.
    expect(connection).to_contain_text("隧道已保活")
    expect(connection.locator(".node-badge")).to_have_count(0)
    page.screenshot(path=evidence / "node-managed-tunnel.png")

    page.get_by_test_id("node-set-default").click()
    expect(remote).to_contain_text("当前默认")
    switcher = page.get_by_test_id("node-switcher")
    menu = page.get_by_role("dialog", name="切换工作台默认节点")
    choice = menu.locator(f'button[data-node-id="{node_id}"]')
    switcher.click()
    expect(choice).to_have_attribute("aria-pressed", "true")
    expect(menu.get_by_role("button", name="节点与会话", exact=True)).to_have_count(0)
    menu.locator('button[data-node-id="local"]').click()
    expect(menu).to_have_count(0)
    switcher.click()
    choice.click()
    expect(menu).to_have_count(0)
    page.reload(wait_until="networkidle")
    nav_nodes.click()
    remote.click()
    expect(remote).to_contain_text("当前默认")
    expect(connection).to_contain_text("隧道已保活")
    page.keyboard.press(f"{'Meta' if sys.platform == 'darwin' else 'Control'}+n")
    expect(page.get_by_test_id("draft-node")).to_have_value(node_id)
    field = page.get_by_role("textbox", name="第一条消息")
    verify_composer_commands(page, field)
    page.screenshot(path=evidence / "default-node-draft.png")
    switcher.click()
    menu.locator('button[data-node-id="local"]').click()
    expect(page.get_by_test_id("draft-node")).to_have_value("local")
    expect(field).to_have_text("Check the pairing")
    switcher.click()
    choice.click()
    expect(page.get_by_test_id("draft-node")).to_have_value(node_id)
    page.locator(".conversation-drafts").get_by_role("button", name="关闭", exact=True).click()
    nav_nodes.click()


def verify_remote_agents(page, node_label, node_id, evidence, terminal_output, requests):
    page.get_by_test_id("node-manage-agents").click()
    settings = page.get_by_test_id("global-settings")
    switcher = settings.get_by_test_id("agent-node-switcher")
    remote = switcher.get_by_role("radio", name=node_label)
    local = switcher.get_by_role("radio", name="本机")
    expect(remote).to_have_attribute("aria-checked", "true")
    row = settings.get_by_test_id("installed-agent-opencode")
    expect(row).to_contain_text("2.0.29")
    expect(row.get_by_role("switch")).to_have_count(0)
    expect(settings.get_by_role("button", name="连通性与健康体检")).to_have_count(0)
    local.click()
    expect(local).to_have_attribute("aria-checked", "true")
    expect(settings.get_by_role("button", name="连通性与健康体检")).to_be_visible()
    start = len(requests)
    remote.click()
    expect(remote).to_have_attribute("aria-checked", "true")
    check = settings.get_by_test_id("agents-check-updates")
    check.click()
    expect(check).to_be_enabled(timeout=30_000)
    scope = {"nodeId": node_id, "spaceId": "default"}
    for method in ("system.environment", "system.agentCliStatus"):
        assert any(frame.get("method") == method and frame.get("params") == {**scope, "refresh": True}
                   for frame in requests[start:]), method
    expect(settings.get_by_role("button", name="全部升级 (1)")).to_be_visible()
    page.screenshot(path=evidence / "remote-agents.png")
    row.get_by_role("button", name="升级到 v2.0.30").click()
    log = row.get_by_role("button", name="查看日志")
    expect(log).to_be_visible(timeout=30_000)
    assert any(frame.get("method") == "system.upgradeAgentCli" and frame.get("params") == {**scope, "agent": "opencode"}
               for frame in requests[start:])
    drawer = page.locator("aside.terminal-panel")
    expect(drawer).to_have_count(0)
    log.click()
    expect(remote).to_have_attribute("aria-checked", "true")
    expect(remote).to_have_text(node_label)
    expect(drawer).to_have_count(0)
    expect(page.locator(".statusbar-terminal .statusbar-count")).to_have_count(0)
    expect(row).to_contain_text("升级成功", timeout=30_000)
    expect(row.get_by_test_id("agent-cli-log-output")).to_contain_text("Fixture upgrade complete")
    assert "Fixture upgrade complete" in "".join(terminal_output), terminal_output
    page.screenshot(path=evidence / "remote-agent-upgrade-log.png")
    row.get_by_role("button", name="收起", exact=True).click()
    expect(row.get_by_test_id("agent-cli-log")).to_have_count(0)
    page.keyboard.press("Escape")
    expect(settings).to_have_count(0)


def drive(page, config, evidence, terminal_output, requests):
    node_label = config["remoteNode"]
    nav_sessions = page.get_by_test_id("nav-conversations")
    expect(nav_sessions).to_have_text("会话")
    expect(page.get_by_test_id("nav-map")).to_have_text("Git Graph")
    nav_nodes = page.get_by_test_id("nav-nodes")
    hub = page.get_by_test_id("nodes-hub")
    directory = hub.get_by_test_id("node-list")
    detail = hub.get_by_test_id("node-detail")
    nav_nodes.click()
    local = directory.locator('[data-testid="node-select"][data-node-id="local"]')
    expect(local).to_contain_text("本机")
    page.get_by_test_id("node-new").click()
    form = page.get_by_test_id("node-form")
    expect(page.locator(".modal-body").get_by_test_id("node-form")).to_be_visible()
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
    expect(inspection.locator(".node-check")).to_have_count(3)
    daemon = "Rust Daemon" if os.getenv("CONCLAVE_REQUIRE_RUST") == "1" else "Daemon"
    for text in ("Core", daemon, "PTY 可用", "pi 1.3.0"):
        expect(inspection).to_contain_text(text)
    assert config["remote"]["token"] not in page.locator("body").inner_text()
    expect(detail.locator(".node-route-settings")).to_have_count(0)
    page.screenshot(path=evidence / "paired-node.png")
    verify_remote_agents(page, node_label, node_id, evidence, terminal_output, requests)
    page.set_viewport_size({"width": 390, "height": 720})
    expect(hub.get_by_test_id("node-mobile-select")).to_have_value(node_id)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    page.screenshot(path=evidence / "mobile-paired-node.png")
    page.set_viewport_size({"width": 1440, "height": 900})
    verify_node_configuration(page, config, evidence, remote, node_id)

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
    for button, label in [(missing.get_by_test_id("project-folder-delete-visible"), "删除当前显示的 1 条"),
                          (missing.get_by_test_id("project-session-delete"), "删除源文件")]:
        expect(button).to_have_accessible_name(label)
        expect(button).to_have_attribute("title", label)
        expect(button).to_have_css("width", "28px")
        expect(button).to_have_css("height", "28px")
        expect(button.locator("svg")).to_have_css("width", "14px")
        expect(button).to_have_css("background-color", "rgba(0, 0, 0, 0)")
        expect(button).to_have_css("font-weight", "400")
    delete_source = missing.get_by_test_id("project-session-delete")
    muted = delete_source.evaluate("button => getComputedStyle(button).color")
    delete_source.hover()
    expect(delete_source).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(delete_source).not_to_have_css("color", muted)
    page.mouse.move(0, 0)
    expect(delete_source).to_have_css("background-color", "rgba(0, 0, 0, 0)")
    page.screenshot(path=evidence / "directory-groups.png")
    page.keyboard.press("Tab")
    delete_source.focus()
    expect(delete_source).to_be_focused()
    expect(delete_source.and_(page.locator(":focus-visible"))).to_have_count(1)
    expect(delete_source).to_have_css("outline-width", "2px")
    expect(delete_source).not_to_have_css("background-color", "rgba(0, 0, 0, 0)")
    expect(delete_source).not_to_have_css("color", muted)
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
    imported_id = page.locator(".chat-view").get_attribute("data-conversation-id")
    assert imported_id

    nav_nodes.click()
    remote.click()
    if not projects.is_visible():
        page.get_by_test_id("project-sessions-tab").click()
    expect(folder.locator(".project-session-row")).to_have_attribute("data-status", "imported")
    delete_selected = projects.get_by_test_id("project-sessions-delete-selected")
    expect(delete_selected).to_have_count(0)
    projects.get_by_test_id("project-sessions-select-all").click()
    search.fill(config["externalSession"]["title"])
    expect(projects).to_contain_text("其中 1 个不在当前筛选中")
    expect(projects.get_by_test_id("project-sessions-import-selected")).to_have_count(0)
    expect(delete_selected).to_have_text("删除所选源文件（2）")
    page.screenshot(path=evidence / "remote-session-delete-selection.png")
    delete_selected.click()
    confirm = page.get_by_role("dialog", name="删除外部会话源文件")
    expect(confirm).to_contain_text("其中 1 个不在当前筛选中")
    confirm.get_by_role("button", name="删除", exact=True).click()
    expect(projects.get_by_role("status")).to_have_text("已删除 2 条外部会话源文件。")
    search.clear()
    expect(projects.get_by_test_id("project-session-folder")).to_have_count(0)
    expect(delete_selected).to_have_count(0)

    page.reload(wait_until="networkidle")
    nav_nodes.click()
    remote.click()
    page.get_by_test_id("project-sessions-tab").click()
    expect(projects).to_contain_text("没有找到在 Conclave 之外跑过的会话")
    page.screenshot(path=evidence / "remote-session-sources-deleted.png")
    nav_sessions.click()
    page.locator(f'.conversation-row[data-conversation-id="{imported_id}"]').click()
    expect(page.locator(".chat-view").get_by_text(config["externalSession"]["update"], exact=True)).to_be_visible()
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)

    nav_nodes.click()
    remote.click()
    detail.get_by_test_id("node-open-terminal").click()
    terminal_panel = page.locator("aside.terminal-panel")
    terminal = terminal_panel.locator(".xterm-helper-textarea")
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
    expect(terminal_panel.get_by_role("tab", selected=True)).to_contain_text(node_label)
    page.screenshot(path=evidence / "remote-terminal.png")
    terminal_panel.get_by_role("button", name="隐藏终端").click()
    expect(terminal_panel).to_have_count(0)

    nav_nodes.click()
    remote.click()
    detail.get_by_test_id("node-new-conversation").click()
    target = page.get_by_test_id("draft-node")
    expect(target).to_have_value(node_id)
    field = page.get_by_role("textbox", name="第一条消息")
    expect(field).to_be_visible()
    verify_remote_catalog(page, node_id, config["remoteCatalogFile"], requests, evidence)
    page.locator(".chat-draft-agent").filter(has_text="Pi").click()
    page.screenshot(path=evidence / "remote-draft.png")
    field.fill(config["prompt"])
    field.press("Enter")
    remote_message = page.locator(".chat-view").get_by_text("Pi: " + config["prompt"], exact=True)
    expect(remote_message).to_be_visible(timeout=50_000)
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)
    chat_input = page.get_by_role("textbox", name="给 Agent 的消息")
    chat_input.fill(config["followup"])
    chat_input.press("Enter")
    second_reply = page.locator(".chat-view").get_by_text("Pi: " + config["followup"], exact=True)
    expect(second_reply).to_be_visible()
    page.reload(wait_until="networkidle")
    expect(remote_message).to_be_visible(timeout=20_000)
    expect(second_reply).to_be_visible()
    expect(page.get_by_test_id("conversation-node")).to_contain_text(node_label)
    chat_host = page.get_by_test_id("conversation-node")
    assert chat_host.evaluate("badge => badge.scrollWidth <= badge.clientWidth")
    page.screenshot(path=evidence / "remote-chat-restored.png")
    check_context_receipt(page, evidence, "remote", second_reply)
    peer = page.locator(".line-header-action[data-peer-active]")
    expect(peer).to_have_attribute("data-peer-active", "true")
    peer.click()
    peer_menu = page.get_by_role("dialog", name="Agent 自由互通")
    peer_switch = peer_menu.get_by_role("switch", name="Agent 自由互通")
    selected_only = peer_menu.get_by_role("button", name="仅选中", exact=True)
    expect(peer_switch).to_have_attribute("aria-checked", "true")
    expect(peer_menu.get_by_role("button", name="全部可用", exact=True)).to_have_attribute("aria-pressed", "true")
    local_pi = peer_menu.get_by_role("group", name="本机", exact=True).get_by_role("checkbox", name="Pi", exact=True)
    remote_pi = peer_menu.get_by_role("group", name=node_label, exact=True).get_by_role("checkbox", name="Pi", exact=True)
    expect(local_pi).to_be_checked()
    expect(remote_pi).to_be_checked()
    selected_only.click()
    expect(selected_only).to_have_attribute("aria-pressed", "true")
    remote_pi.click()
    expect(remote_pi).not_to_be_checked()
    expect(local_pi).to_be_checked()
    page.screenshot(path=evidence / "federated-peer-targets.png")
    page.reload(wait_until="networkidle")
    expect(second_reply).to_be_visible()
    peer.click()
    expect(peer_switch).to_have_attribute("aria-checked", "true")
    expect(selected_only).to_have_attribute("aria-pressed", "true")
    expect(remote_pi).not_to_be_checked()
    expect(local_pi).to_be_checked()
    page.keyboard.press("Escape")
    verify_composer_commands(page, chat_input)
    page.screenshot(path=evidence / "restricted-peer-composer.png")
    chat_input.fill("")
    page.get_by_role("button", name="检查器", exact=True).click()
    page.get_by_role("tab", name="line.md").click()
    expect(page.locator(".line-bridge-source")).to_contain_text(config["followup"])
    page.get_by_role("tab", name="入口/出口").click()
    page.get_by_role("button", name="Remote fixture exit").click()
    expect(page.get_by_role("status").filter(has_text="成功")).to_contain_text("Remote exit ran")
    page.get_by_role("button", name="收起检查器").click()

    switch_space(page, config["otherSpaceId"])
    expect(page.locator(".conversation-list .conversation-row")).to_have_count(0)
    expect(remote_message).to_have_count(0)
    nav_nodes.click()
    expect(remote).to_have_count(0)
    page.reload(wait_until="networkidle")
    expect(page.locator(".conversation-list .conversation-row")).to_have_count(0)
    page.screenshot(path=evidence / "isolated-second-space.png")
    switch_space(page, "default")
    expect(remote_message).to_be_visible(timeout=15_000)
    expect(second_reply).to_be_visible()
    page.get_by_test_id("handoff-node").select_option("local")
    chat_input.fill(config["handoff"])
    page.locator(".chat-handoff-send").click()
    expect(page.get_by_role("button", name=f"原会话 · {node_label}", exact=True)).to_be_visible()
    reply = page.locator(".chat-view .chat-assistant").filter(has_text=config["handoff"])
    expect(reply).to_contain_text("Pi:", timeout=30_000)
    expect(page.locator(".chat-view")).to_contain_text(config["handoff"])
    expect(page.locator(".chat-view")).to_contain_text(config["followup"])
    page.screenshot(path=evidence / "handoff-reply.png")
    check_context_receipt(page, evidence, "local", reply)
    return node_id, imported_id


def check_context_receipt(page, evidence, scope, ready):
    before = None
    for suffix in ("", "-reloaded"):
        expect(ready).to_be_visible(timeout=20_000)
        page.get_by_role("button", name="检查器", exact=True).click()
        page.get_by_role("tab", name="上下文", exact=True).click()
        details = page.locator("details.context-receipt")
        expect(details).to_be_visible()
        assert not details.evaluate("element => element.open")
        details.locator("summary").click()
        table = details.get_by_role("table")
        row = table.get_by_role("row").filter(has_text="工作区")
        expect(row).to_contain_text("已送达")
        content = table.inner_text()
        if before is not None:
            assert before == content
        before = content
        page.screenshot(path=evidence / f"{scope}-context-receipt{suffix}.png")
        page.get_by_role("button", name="收起检查器").click()
        if not suffix:
            page.reload(wait_until="networkidle")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    evidence = parser.parse_args().out
    config = json.load(sys.stdin)
    errors = {"console": [], "page": [], "requests": [], "http": [], "nonPrimaryWebSocket": []}
    terminal_output = []
    catalog_changes = []
    socket_ports = []
    leaked_secrets = []

    def receive(payload):
        if isinstance(payload, bytes):
            payload = payload.decode()
        if config["remote"]["token"] in payload:
            leaked_secrets.append("secondary credential returned on primary WebSocket")
        frame = json.loads(payload)
        if frame.get("method") == "conversations.chatCatalogChanged":
            change = frame["params"]
            if change["agent"] == "opencode" and change.get("nodeId"):
                catalog_changes.append({"nodeId": change["nodeId"], "models": [model["id"] for model in change["catalog"]["models"]]})
        if frame.get("method") == "sessions.data":
            terminal_output.append(frame["params"]["data"])
        result = frame.get("result")
        if isinstance(result, dict) and isinstance(result.get("buffer"), str):
            terminal_output.append(result["buffer"])

    requests = []

    def socket_open(socket):
        address = urlsplit(socket.url)
        socket_ports.append(address.port)
        if address.port != config["primaryPort"]:
            errors["nonPrimaryWebSocket"].append(address.netloc)
        socket.on("framereceived", receive)
        socket.on("framesent", lambda payload: requests.append(json.loads(payload)))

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
            node_id, imported_id = drive(page, config, evidence, terminal_output, requests)
            assert socket_ports and not leaked_secrets and not any(errors.values()), (errors, leaked_secrets)
            assert {"nodeId": node_id, "models": ["fixture/recovered"]} in catalog_changes
            (evidence / "browser-result.json").write_text(json.dumps({
                "ok": True, "nodeId": node_id, "importedId": imported_id,
                "sockets": socket_ports, "catalogChanges": catalog_changes
            }, indent=2))
        except BaseException:
            page.screenshot(path=evidence / "failure.png")
            (evidence / "failure.txt").write_text(page.locator("body").inner_text())
            raise
        finally:
            (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
            browser.close()


if __name__ == "__main__":
    main()
