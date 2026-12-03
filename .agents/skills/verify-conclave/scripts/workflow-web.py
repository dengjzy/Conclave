"""Exercise the built v19 workbench through Chromium and check its SQLite records."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parents[3]
SPACES = ["Firmware Lab", "Studio Desk"]
MATTERS = ["Review boot image", "Review interview"]
CHATS = ["Firmware notes", "Editorial notes"]
NODES = ["Firmware runner", "mac-studio"]
SPLIT_CHAT = "Firmware verification"
DELIVERY_COMMIT = "Record delivery verification"


def sandbox(command, *args):
    result = subprocess.run(
        ["node", str(SCRIPTS / "sandbox.mjs"), command, *map(str, args)],
        cwd=ROOT, capture_output=True, text=True,
    )
    if result.returncode:
        raise RuntimeError(f"Sandbox {command} failed ({result.returncode})\n{result.stderr}")
    return result.stdout


def space(page, name, preset):
    page.get_by_test_id("space-switcher").click()
    page.get_by_test_id("space-new").click()
    page.get_by_test_id("space-preset").select_option(preset)
    page.get_by_test_id("space-name").fill(name)
    page.get_by_test_id("space-save").click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)
    board(page)


def board(page):
    page.get_by_test_id("nav-matters").click()
    expect(page.get_by_test_id("matter-board")).to_be_visible()


def open_history(page):
    page.locator(".topbar-search").click()
    page.locator(".file-quick-open").get_by_test_id("nav-conversations").click()
    expect(page.locator(".conversation-list")).to_be_visible()


def switch(page, name):
    page.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text=name).click()
    board(page)
    expect(page.get_by_test_id("matter-board")).to_have_attribute("aria-label", name)


def edit_stages(page):
    page.get_by_test_id("space-switcher").click()
    page.get_by_test_id("space-configure").click()
    dialog = page.get_by_test_id("workspace-drawer")
    expect(dialog.get_by_test_id("drawer-tab-space")).to_have_attribute("aria-selected", "true")
    dialog.get_by_test_id("space-name").fill(SPACES[0])
    stages = dialog.get_by_test_id("space-stages")
    fields = dialog.get_by_test_id("space-fields")
    dialog.get_by_test_id("space-add-stage").click()
    stage = stages.locator(".workbench-builder-row").last
    stage.get_by_label("阶段名称").fill("Release audit")
    stage.get_by_test_id("stage-semantic").select_option("review")
    stage.get_by_role("button", name="提前").click()
    dialog.get_by_test_id("space-add-field").click()
    fields.get_by_label("字段名称").last.fill("Release owner")
    dialog.get_by_test_id("space-save").click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(SPACES[0])
    expect(dialog).to_be_visible()
    page.reload(wait_until="networkidle")
    saved_workbench = page.get_by_test_id("matter-board")
    saved_workbench.get_by_test_id("workbench-layout-board").click()
    expect(saved_workbench.get_by_role("heading", name="Release audit")).to_be_visible()
    drawer(page, "space")
    expect(dialog.get_by_role("heading", name=SPACES[0] + " · 工作台设置", exact=True)).to_be_visible()
    expect(stages.get_by_label("阶段名称").nth(3)).to_have_value("Release audit")
    expect(stages.get_by_test_id("stage-semantic").nth(3)).to_have_value("review")
    expect(fields.get_by_label("字段名称").last).to_have_value("Release owner")
    dialog.get_by_test_id("drawer-close").click()


def delete_empty_space(page):
    space(page, "Disposable space", "general")
    dialog = drawer(page, "space")
    dialog.get_by_test_id("space-delete").click()
    confirm = page.locator(".confirm-dialog")
    expect(confirm).to_contain_text("Disposable space")
    confirm.get_by_role("button", name="取消", exact=True).click()
    expect(dialog.get_by_test_id("space-name")).to_have_value("Disposable space")
    dialog.get_by_test_id("space-delete").click()
    confirm.locator(".button.danger").click()
    expect(dialog).to_have_count(0)
    expect(page.get_by_test_id("space-switcher")).to_contain_text("通用工作台")
    page.get_by_test_id("space-switcher").click()
    expect(page.get_by_role("menuitemradio").filter(has_text="Disposable space")).to_have_count(0)
    page.keyboard.press("Escape")


def create_matter(page, title):
    page.get_by_test_id("topbar-create").click()
    page.get_by_test_id("board-new-matter").click()
    page.get_by_test_id("matter-title").fill(title)
    page.get_by_test_id("create-matter").click()
    expect(page.get_by_test_id("matter-detail").locator(".matter-name")).to_have_value(title)


def create_chat(page, title, project=None):
    page.get_by_test_id("topbar-create").click()
    page.get_by_test_id("topbar-new-conversation").click()
    page.locator(".chat-draft-agent").filter(has_text="Claude").click()
    if project:
        page.locator(".chat-draft-projects .chip-add-button").click()
        path_field = page.locator(".menu-form input")
        path_field.fill(project)
        path_field.press("Enter")
        expect(page.locator(".chat-draft-projects")).to_contain_text("sample-repo")
    field = page.get_by_role("textbox", name="第一条消息")
    field.fill(title)
    field.press("Enter")
    expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
    row = page.locator('.conversation-list .conversation-row[aria-current="true"]')
    row.click(button="right")
    page.get_by_role("menuitem", name="重命名", exact=True).click()
    editor = page.locator(".conversation-list .title-editor")
    editor.fill(title)
    editor.press("Enter")
    expect(row).to_contain_text(title)


def expect_capsule_clear(page, surface):
    expect(surface).to_be_visible()
    capsule = page.locator(".statusbar").bounding_box()
    box = surface.bounding_box()
    assert box["y"] + box["height"] + 8 <= capsule["y"], (box, capsule)


def split_conversations(page, evidence):
    switch(page, SPACES[0])
    create_chat(page, SPLIT_CHAT)
    rows = page.locator(".conversation-list .conversation-row")
    rows.filter(has_text=CHATS[0]).click()
    rows.filter(has_text=SPLIT_CHAT).click(button="right")
    page.get_by_role("menuitem", name="在右侧分屏打开", exact=False).click()

    left = page.locator('[data-split-pane="1"]')
    right = page.locator('[data-split-pane="2"]')

    def expect_pair():
        for pane, title in [(left, CHATS[0]), (right, SPLIT_CHAT)]:
            expect(pane).to_be_visible()
            expect(pane.locator(".conversation-title")).to_have_text(title)
            expect(pane.get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible()
        left_box, right_box = left.bounding_box(), right.bounding_box()
        assert left_box["x"] + left_box["width"] <= right_box["x"] + 1
        expect(right).to_have_attribute("data-pane-active", "true")

    expect_pair()
    page.reload(wait_until="networkidle")
    expect_pair()
    expect_capsule_clear(page, right.locator(".chat-send-anchor"))
    page.mouse.move(0, 0)
    expect(page.locator(".conversation-peek")).to_have_count(0)
    page.screenshot(path=evidence / "split-restored.png")

    page.set_viewport_size({"width": 390, "height": 720})
    dialog = drawer(page, "resources")
    expect(dialog).to_have_css("width", "390px")
    expect(dialog.get_by_test_id("resource-list")).to_contain_text("DB " + SPACES[0])
    dialog.get_by_test_id("resource-new").click()
    form = dialog.get_by_test_id("resource-form")
    button = form.locator('button[type="submit"]')
    button.scroll_into_view_if_needed()
    assert button.evaluate("""button => {
      const rect = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
    }""")
    assert dialog.evaluate("el => el.scrollWidth <= el.clientWidth")
    page.screenshot(path=evidence / "mobile-context-drawer.png")
    dialog.get_by_test_id("drawer-close").click()
    page.get_by_role("button", name="菜单", exact=True).click()
    expect(page.locator('.sidebar[data-drawer="open"]')).to_be_visible()
    page.get_by_test_id("space-switcher").click()
    expect(page.get_by_role("menuitemradio").filter(has_text=SPACES[1])).to_be_visible()
    page.screenshot(path=evidence / "mobile-space-switcher.png")
    page.get_by_role("menuitemradio").filter(has_text=SPACES[1]).click()
    expect(page.locator('.sidebar[data-drawer="open"]')).to_have_count(0)
    page.set_viewport_size({"width": 1440, "height": 900})
    board(page)
    expect(page.get_by_test_id("matter-board")).to_have_attribute("aria-label", SPACES[1])
    open_history(page)
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    expect(rows.filter(has_text=SPLIT_CHAT)).to_have_count(0)
    expect(rows.filter(has_text=CHATS[0])).to_have_count(0)
    expect(rows.filter(has_text=CHATS[1])).to_be_visible()

    switch(page, SPACES[0])
    open_history(page)
    rows.filter(has_text=SPLIT_CHAT).click()
    expect_pair()
    right.get_by_role("button", name="关闭这一列", exact=True).click()
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    expect(page.locator(".conversation-view .conversation-title")).to_have_text(CHATS[0])
    expect_capsule_clear(page, page.locator(".chat-send-anchor"))


def utilities(page, project, evidence):
    page.locator(".statusbar-files").click()
    page.locator(".file-tree-row").filter(has_text="index.js").click()
    editor = page.locator(".file-source .cm-content")
    expect_capsule_clear(page, page.locator(".utility-panel-dock"))
    editor.press("Control+End")
    editor.press("Enter")
    page.keyboard.insert_text("// Verified in Chromium")
    editor.press("Control+s")
    expect(page.locator(".file-editor-tabs [role=tab]")).to_have_attribute("title", str(Path(project) / "index.js"))
    page.locator(".statusbar-files").click()
    page.locator(".conversation-header .toolbar").get_by_role("button", name="检查器", exact=True).click()
    page.locator(".changed-file").filter(has_text="index.js").click()
    expect(page.locator(".file-diff")).to_contain_text("Verified in Chromium")
    page.screenshot(path=evidence / "git-diff.png")
    diff = subprocess.check_output(["git", "-C", project, "diff", "--", "index.js"], text=True)
    assert "+// Verified in Chromium" in diff.splitlines()
    (evidence / "git-diff.patch").write_text(diff)
    page.locator(".statusbar-terminal").click()
    terminal = page.locator(".terminal-panel .xterm-helper-textarea")
    terminal.focus()
    terminal.press_sequentially("echo CONCLAVE_UI_OK > terminal-proof.txt")
    terminal.press("Enter")
    # The file distinguishes executed shell output from the same text echoed while typing.
    proof = Path(project) / "terminal-proof.txt"
    for _ in range(100):
        if proof.exists() and proof.read_text().strip() == "CONCLAVE_UI_OK":
            break
        page.wait_for_timeout(50)
    assert proof.read_text().strip() == "CONCLAVE_UI_OK"
    page.reload(wait_until="networkidle")
    open_history(page)
    page.locator(".conversation-list .conversation-row").filter(has_text=CHATS[0]).click()
    if not page.locator(".terminal-panel").is_visible():
        page.locator(".statusbar-terminal").click()
    expect(page.locator(".terminal-tab")).to_have_count(1)
    page.screenshot(path=evidence / "terminal-restored.png")
    page.locator(".statusbar-ports").click()
    expect(page.locator(".ports-panel")).to_be_visible()
    page.locator(".statusbar-ports").click()
    page.locator(".statusbar-terminal").click()
    expect(page.locator(".terminal-panel")).to_have_count(0)


def verify_delivery_commit(page, project, evidence):
    subprocess.run(["git", "-C", project, "commit", "--allow-empty", "-m", DELIVERY_COMMIT], check=True, capture_output=True)
    sha = subprocess.check_output(["git", "-C", project, "rev-parse", "--short", "HEAD"], text=True).strip()
    page.get_by_test_id("nav-delivery").click()
    delivery = page.get_by_test_id("delivery")
    row = delivery.get_by_test_id(f"delivery-commit-{sha}")
    expect(row).to_contain_text(DELIVERY_COMMIT)
    page.screenshot(path=evidence / "delivery-commit.png")
    row.get_by_test_id("delivery-source").click()
    expect(page.locator(".conversation-view .conversation-title")).to_have_text(CHATS[0])
    inspector = page.locator(".conversation-header .toolbar").get_by_role("button", name="检查器", exact=True)
    expect(inspector).to_have_attribute("aria-pressed", "true")
    inspector.click()


def drawer(page, tab):
    dialog = page.get_by_test_id("workspace-drawer")
    if not dialog.is_visible():
        page.get_by_test_id("open-workspace-drawer").click()
    expect(dialog).to_be_visible()
    tab_button = dialog.get_by_test_id("drawer-tab-" + tab)
    tab_button.click()
    expect(tab_button).to_have_attribute("aria-selected", "true")
    return dialog


def open_matter(page, name):
    board(page)
    page.get_by_test_id("matter-board").get_by_role("button", name=name, exact=True).click()
    expect(page.get_by_test_id("matter-detail").locator(".matter-name")).to_have_value(name)


def settings(page, tab):
    if not page.locator(".settings-nav").is_visible():
        page.keyboard.press("Control+,")
    page.get_by_test_id("settings-" + tab).click()
    expect(page.locator(".settings-inner")).to_have_attribute("data-section", tab)


def start_form(panel, kind, name):
    panel.get_by_test_id(kind + "-new").click()
    form = panel.get_by_test_id(kind + "-form")
    form.locator('[name="name"]').fill(name)
    return form


def save_form(panel, kind, form, name):
    form.locator('button[type="submit"]').click()
    expect(form).to_have_count(0)
    expect(panel.get_by_test_id(kind + "-list")).to_contain_text(name)


def add_catalog(page, number, info):
    node_name, resource_name = NODES[number], "DB " + SPACES[number]
    panel = drawer(page, "workflow")
    form = start_form(panel, "node", node_name)
    if number == 0:
        form.get_by_role("radio", name="本机", exact=True).click()
        form.get_by_test_id("node-lease-mode").select_option("exclusive")
    else:
        form.get_by_role("radio", name="SSH 远程", exact=True).click()
        form.get_by_placeholder("dev-box.local").fill("mac-studio.example.invalid")
    save_form(panel, "node", form, node_name)
    choice = panel.get_by_test_id("node-choice").filter(has_text=node_name)
    choice.click()
    expect(choice).to_have_attribute("aria-pressed", "true")
    if number == 0:
        panel.get_by_test_id("node-test").click()
        expect(panel.get_by_role("status").filter(has_text="在线")).to_be_visible()
    panel = drawer(page, "resources")
    form = start_form(panel, "resource", resource_name)
    form.locator('[name="kind"]').select_option("database")
    form.locator('[name="path"]').fill("sqlite:///catalog-" + str(number) + ".db")
    node_id, = form.get_by_test_id("resource-node").select_option(label=node_name)
    form.get_by_role("button", name="填入只读数据库 MCP 示例").click()
    expect(form.get_by_test_id("resource-read-tools")).to_have_value("list_tables")
    save_form(panel, "resource", form, resource_name)
    if number == 0:
        binding = panel.get_by_test_id("resource-bindings").get_by_role("checkbox", name=resource_name, exact=True)
        binding.click()
        expect(binding).to_be_checked()
        panel = drawer(page, "workflow")
        form = start_form(panel, "workflow", "Review release")
        steps = [
            {"key": "build", "kind": "exec", "title": "Build sample", "exec": {
                "nodeId": node_id, "requiresLease": True,
                "command": [shutil.which("node"), str(SCRIPTS / "fixtures/recovery-capability.mjs"), "build", info["sampleRepo"], "wait-for-release"]
            }},
            {"key": "review", "kind": "gate", "title": "Review build", "gate": {
                "prompt": "Approve the sample artifact?",
                "pinInputs": [{"name": "image", "fromStep": "build", "outputName": "fw_image"}],
            }},
        ]
        form.get_by_test_id("workflow-success-stage").select_option("done")
        form.get_by_test_id("workflow-json").locator("summary").click()
        form.locator('[name="steps"]').fill(json.dumps(steps))
        form.get_by_test_id("workflow-json").locator("summary").click()
        form.get_by_test_id("workflow-gate-prompt").fill("Approve this exact sample artifact?")
        save_form(panel, "workflow", form, "Review release")
        form = start_form(panel, "trigger", "Manual release")
        form.locator('[name="workflow"]').select_option(label="Review release")
        form.locator('[name="matter"]').select_option(label=MATTERS[0])
        save_form(panel, "trigger", form, "Manual release")
    page.keyboard.press("Escape")


def peer_conversations(page, info, evidence):
    switch(page, SPACES[1])
    shim = Path(info["scratchDir"]) / "bin/claude"
    shutil.copyfile(SCRIPTS / "fixtures/peer-agent.mjs", shim)
    shim.chmod(0o755)
    panel = drawer(page, "workflow")
    name = "Peer review"
    form = start_form(panel, "workflow", name)
    form.get_by_test_id("workflow-template-peer").click()
    expect(form.get_by_role("checkbox", name="Peer Bus", exact=False)).to_be_checked()
    for index, key in enumerate(["dev", "tester"]):
        lane = form.locator(".workflow-lane-row").nth(index)
        lane.get_by_test_id("workflow-lane-identity").locator("summary").click()
        lane.get_by_test_id("workflow-lane-key").fill(key)
        lane.get_by_test_id("workflow-agent-node").select_option("local")
        lane.get_by_test_id("workflow-agent").select_option("claude")
    expect(form.get_by_test_id("workflow-json").locator("textarea").first).to_be_hidden()
    save_form(panel, "workflow", form, name)
    page.keyboard.press("Escape")
    open_matter(page, MATTERS[1])
    page.get_by_test_id("workflow-select").select_option(label=name)
    page.get_by_test_id("run-node-select").select_option("local")
    page.get_by_test_id("run-start").click()
    run = page.locator(".matter-run")
    expect(run).to_have_attribute("data-status", "succeeded", timeout=90000)
    messages = run.locator(".peer-messages p")
    expect(messages).to_have_count(3)
    for body, route in [("first build", "dev → tester"), ("test failed", "tester → dev"), ("fixed build", "dev → tester")]:
        message = messages.filter(has_text=body)
        expect(message).to_contain_text(route)
        expect(message).to_contain_text("delivered")
    expect(page.locator(".matter-inspector details")).to_have_count(3)
    run.get_by_role("button", name="打开会话", exact=True).first.click()
    chat = page.locator(".embedded-chat")
    expect(chat.get_by_text("received", exact=True).first).to_be_visible()
    page.screenshot(path=evidence / "peer-chat.png")
    open_history(page)
    expect(page.locator(".conversation-list .conversation-row")).to_have_count(1)
    expect(page.locator(".conversation-list")).to_contain_text(CHATS[1])

    board(page)
    panel = drawer(page, "workflow")
    form = panel.get_by_test_id("workflow-form")
    expect(form.get_by_test_id("workflow-name")).to_have_value(name)
    reviewer = form.locator(".workflow-lane-row").nth(1)
    reviewer.get_by_test_id("workflow-lane-identity").locator("summary").click()
    reviewer.get_by_test_id("workflow-lane-key").fill("reviewer")
    reviewer.get_by_test_id("workflow-agent-node").select_option(label=NODES[1])
    form.locator(".workflow-lane-row").first.get_by_test_id("workflow-agent").select_option("codex")
    form.locator(".workflow-add-step-bar").get_by_role("button", name="审批 Gate").click()
    form.get_by_test_id("workflow-gate-prompt").fill("核对固定产物摘要后批准进入下一步？")
    form.get_by_test_id("workflow-success-stage").select_option("published")
    save_form(panel, "workflow", form, name)
    page.reload(wait_until="networkidle")
    panel = drawer(page, "workflow")
    form = panel.get_by_test_id("workflow-form")
    expect(form.get_by_test_id("workflow-success-stage")).to_have_value("published")
    expect(form.get_by_test_id("workflow-gate-prompt")).to_have_value("核对固定产物摘要后批准进入下一步？")
    expect(form.get_by_test_id("workflow-lane-key").nth(1)).to_have_value("reviewer")
    expect(panel.get_by_test_id("node-choice").filter(has_text=NODES[1])).to_have_attribute("aria-pressed", "true")
    page.mouse.move(0, 0)
    page.screenshot(path=evidence / "workspace-drawer.png", animations="disabled")
    page.set_viewport_size({"width": 1440, "height": 1200})
    expect(form.get_by_test_id("workflow-success-stage")).to_be_in_viewport()
    page.screenshot(path=evidence / "workspace-drawer-full.png", animations="disabled")


def edit_and_remove_records(page):
    # The dependent trigger goes first on deletion so the workflow can be removed safely.
    entries = [("workflow", "node"), ("resources", "resource"), ("workflow", "workflow"), ("workflow", "trigger")]
    for tab, kind in entries:
        dialog = drawer(page, tab)
        name = f"Temporary {kind}"
        form = start_form(dialog, kind, name)
        if kind == "resource":
            form.get_by_test_id("resource-kind").select_option("directory")
            form.get_by_test_id("resource-path").fill("/example")
        if kind == "trigger":
            form.locator('[name="workflow"]').select_option(label="Edited workflow")
        if kind == "node":
            form.get_by_role("radio", name="SSH 远程", exact=True).click()
            form.get_by_placeholder("dev-box.local").fill("example.invalid")
        save_form(dialog, kind, form, name)
        panel = dialog.get_by_test_id(kind + "-list")
        panel.locator(".settings-row").filter(has_text=name).get_by_role("button", name="编辑").click()
        form = dialog.get_by_test_id(kind + "-form")
        form.locator('[name="name"]').fill(f"Edited {kind}")
        save_form(dialog, kind, form, f"Edited {kind}")
        expect(panel.get_by_text(name, exact=True)).to_have_count(0)
    page.reload(wait_until="networkidle")
    for tab, kind in reversed(entries):
        dialog = drawer(page, tab)
        panel = dialog.get_by_test_id(kind + "-list")
        name = f"Edited {kind}"
        row = panel.locator(".settings-row").filter(has_text=name)
        row.get_by_role("button", name="删除").click()
        page.locator(".confirm-dialog .button.danger").click()
        expect(row).to_have_count(0)
    page.keyboard.press("Escape")


def isolated(page, number):
    other = 1 - number
    board(page)
    board_panel = page.get_by_test_id("matter-board")
    expect(board_panel).to_contain_text(MATTERS[number])
    expect(board_panel).not_to_contain_text(MATTERS[other])
    open_history(page)
    conversations = page.locator(".conversation-list")
    expect(conversations).to_contain_text(CHATS[number])
    expect(conversations).not_to_contain_text(CHATS[other])
    page.get_by_test_id("nav-nodes").click()
    hub = page.get_by_test_id("nodes-hub")
    expect(hub).to_contain_text(NODES[number])
    expect(hub).not_to_contain_text(NODES[other])
    page.get_by_test_id("node-switcher").click()
    expect(page.locator(".node-options")).to_contain_text(NODES[number])
    expect(page.locator(".node-options")).not_to_contain_text(NODES[other])
    page.get_by_test_id("node-switcher-configure").click()
    dialog = page.get_by_test_id("workspace-drawer")
    expect(dialog.get_by_test_id("drawer-tab-workflow")).to_have_attribute("aria-selected", "true")
    for tab, kind, labels in [("workflow", "node", NODES), ("resources", "resource", ["DB " + name for name in SPACES])]:
        panel = drawer(page, tab).get_by_test_id(kind + "-list")
        expect(panel).to_contain_text(labels[number])
        expect(panel).not_to_contain_text(labels[other])
    resource_name = "DB " + SPACES[number]
    row = dialog.get_by_test_id("resource-list").locator(".settings-row").filter(has_text=resource_name)
    row.get_by_test_id("resource-edit").click()
    form = dialog.get_by_test_id("resource-form")
    expect(form.get_by_test_id("resource-path")).to_have_value(f"sqlite:///catalog-{number}.db")
    expect(form.get_by_test_id("resource-read-tools")).to_have_value("list_tables")
    if number == 0:
        expect(dialog.get_by_test_id("resource-bindings").get_by_role("checkbox", name=resource_name)).to_be_checked()
    drawer(page, "workflow")
    for kind, name in [("workflow", "Review release"), ("trigger", "Manual release")]:
        panel = dialog.get_by_test_id(kind + "-list")
        if number == 0:
            expect(panel).to_contain_text(name)
        else:
            expect(panel).not_to_contain_text(name)
    dialog.get_by_test_id("drawer-close").click()
    expect(dialog).to_have_count(0)
    board(page)


def drive(info, evidence, errors):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="zh-CN")
        page = context.new_page()
        page.set_default_timeout(15000)
        page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: errors["page"].append(str(err)))
        page.on("requestfailed", lambda req: errors["requests"].append([req.method, req.url, req.failure]))
        page.on("response", lambda res: errors["http"].append([res.status, res.url]) if res.status >= 400 else None)
        try:
            page.goto(info["url"], wait_until="networkidle")
            expect(page.get_by_test_id("overview")).to_be_visible()
            page.screenshot(path=evidence / "home.png")
            segment = page.locator(".usage-segment").filter(has=page.get_by_role("img", name="Claude Code", exact=True))
            segment.click()
            expect(page.locator(".usage-card-global")).to_contain_text("Sandbox reset announcement")
            expect(page.locator(".usage-card-credits")).to_contain_text("Sandbox credit")
            page.screenshot(path=evidence / "quota-announcement.png")
            page.keyboard.press("Escape")
            for i, name in enumerate(SPACES):
                space(page, name + " draft" if i == 0 else name, ["engineering", "content-studio"][i])
                if i == 0:
                    edit_stages(page)
                create_matter(page, MATTERS[i])
                if i == 0:
                    field = page.get_by_label("目标环境", exact=True)
                    field.fill("Test env")
                    page.locator(".matter-properties button").click()
                create_chat(page, CHATS[i], info["sampleRepo"] if i == 0 else None)
                if i == 0:
                    utilities(page, info["sampleRepo"], evidence)
                    verify_delivery_commit(page, info["sampleRepo"], evidence)
                add_catalog(page, i, info)
            delete_empty_space(page)
            split_conversations(page, evidence)
            edit_and_remove_records(page)
            for i in [0, 1, 0]:
                switch(page, SPACES[i])
                page.reload(wait_until="networkidle")
                expect(page.get_by_test_id("space-switcher")).to_contain_text(SPACES[i])
                isolated(page, i)
                page.screenshot(path=evidence / f"space-{i + 1}.png")
            open_matter(page, MATTERS[0])
            expect(page.get_by_label("目标环境", exact=True)).to_have_value("Test env")
            page.get_by_test_id("workflow-select").select_option(label="Review release")
            page.get_by_test_id("run-start").click()
            expect(page.locator(".matter-steps li[data-status=running]")).to_contain_text("Build sample")
            drawer(page, "workflow")
            release = page.get_by_role("button", name="强制放行", exact=True)
            expect(release).to_be_disabled()
            page.get_by_role("button", name="核查", exact=True).click()
            expect(page.get_by_role("status").filter(has_text="节点仍在占用中")).to_be_visible()
            page.get_by_label("放行原因").fill("Verified isolated fixture is waiting for the test signal")
            page.screenshot(path=evidence / "lease-verified.png")
            release.click()
            page.locator(".confirm-dialog .button.danger").click()
            expect(release).to_have_count(0)
            Path(info["sampleRepo"], "build-release").touch()
            page.keyboard.press("Escape")
            expect(page.get_by_test_id("gate-approve")).to_be_visible(timeout=30000)
            expect(page.locator(".matter-inspector summary")).to_have_text("fw_image")
            page.screenshot(path=evidence / "gate-pending.png")
            page.get_by_test_id("gate-approve").click()
            expect(page.locator(".matter-run")).to_have_attribute("data-status", "succeeded")
            page.reload(wait_until="networkidle")
            open_matter(page, MATTERS[0])
            expect(page.locator(".matter-run")).to_have_attribute("data-status", "succeeded")
            expect(page.get_by_role("combobox", name="阶段", exact=True)).to_have_value("done")
            expect(page.locator(".matter-steps li[data-status=succeeded]")).to_have_count(2)
            page.locator(".matter-inspector summary").click()
            expect(page.locator(".matter-inspector")).to_contain_text(hashlib.sha256(b"firmware").hexdigest())
            page.screenshot(path=evidence / "gate-approved.png")
            drawer(page, "workflow").get_by_test_id("drawer-tab-global").click()
            expect(page.get_by_test_id("workspace-drawer")).to_have_count(0)
            expect(page.get_by_test_id("global-settings")).to_be_visible()
            settings(page, "usage")
            quota = page.locator(".quota-settings")
            quota.locator(".settings-disclosure summary").first.click()
            expect(quota.get_by_role("switch", name="显示全员重置预告", exact=False)).to_be_visible()
            page.screenshot(path=evidence / "usage.png")
            settings(page, "history")
            expect(page.locator(".dashboard-grid")).to_be_visible()
            forecasts = page.locator("details").filter(has=page.locator(".usage-forecast"))
            forecasts.locator("summary").click()
            expect(forecasts.locator(".usage-forecast")).to_have_count(2)
            expect(forecasts).to_contain_text("Claude")
            page.screenshot(path=evidence / "forecasts.png")
            page.keyboard.press("Escape")
            peer_conversations(page, info, evidence)
            assert not any(errors.values()), errors
        except BaseException:
            page.screenshot(path=evidence / "failure.png")
            (evidence / "failure.txt").write_text(page.locator("body").inner_text())
            raise
        finally:
            browser.close()


def readback(evidence):
    snapshot = json.loads((evidence / "db-and-git-snapshot.json").read_text())
    assert snapshot["database"]["version"] == 77
    tables = snapshot["database"]["tables"]
    def rows(name):
        return tables[name]["rows"]
    records = [json.loads(row["data_json"]) for row in rows("workbench_spaces_v2")]
    spaces = {record["name"]: record for record in records}
    assert "Disposable space" not in spaces and SPACES[0] + " draft" not in spaces
    edited = spaces[SPACES[0]]
    assert edited["stages"][3]["title"] == "Release audit" and edited["stages"][3]["semantic"] == "review"
    assert any(field["label"] == "Release owner" for field in edited["fields"])
    workflow_chats = {s["conversation_id"] for s in rows("step_runs") if s["conversation_id"]}
    for i, name in enumerate(SPACES):
        space_record = spaces[name]
        sid = space_record["id"]
        assert [m["title"] for m in rows("matters") if m["space_id"] == sid] == [MATTERS[i]]
        expected_chats = [CHATS[0], SPLIT_CHAT] if i == 0 else [CHATS[1]]
        free_chats = [c for c in rows("conversations") if c["space_id"] == sid and not c.get("task_id") and c["id"] not in workflow_chats]
        assert sorted(c["title"] for c in free_chats) == sorted(expected_chats)
        node = next(n for n in rows("nodes") if n["label"] == NODES[i])
        assert json.loads(node["allowed_spaces_json"]) == [sid]
        if i == 0:
            assert node["lease_mode"] == "exclusive" and node["status"] == "online" and node["last_seen_at"]
        else:
            assert node["lease_mode"] == "shared" and json.loads(node["transport_json"])["kind"] == "ssh"
        assert space_record["defaultNodeId"] == node["id"]
        resource = next(r for r in rows("resources") if r["space_id"] == sid)
        assert resource["kind"] == "database" and resource["node_id"] == node["id"]
        if i == 0:
            assert resource["id"] in space_record["resourceIds"]
        assert resource["uri_or_path"] == f"sqlite:///catalog-{i}.db"
        connector = json.loads(resource["connector_json"])
        assert connector["mcpServerName"] == "reporting-db"
        assert connector["readOnlyRules"] == [{"tool": "list_tables", "strictArgs": True, "args": {}}]
    for table in ["nodes", "resources", "workflows", "triggers"]:
        assert all("Edited " not in json.dumps(row) for row in rows(table))
    matter = next(row for row in rows("matters") if row["title"] == MATTERS[0])
    assert matter["stage"] == "done"
    assert json.loads(matter["data_json"])["customFields"]["environment"] == "Test env"
    run, = [r for r in rows("work_runs") if r["matter_id"] == matter["id"]]
    trigger, = [json.loads(r["data_json"]) for r in rows("triggers")]
    assert trigger["workflowId"] == run["workflow_id"] and trigger["matterId"] == matter["id"] and trigger["enabled"]
    workflow = json.loads(run["data_json"])["workflowSnapshot"]
    assert workflow["onSuccessStage"] == "done"
    assert workflow["steps"][1]["gate"]["prompt"] == "Approve this exact sample artifact?"
    assert run["status"] == "succeeded" and run["space_id"] == edited["id"]
    steps = [s for s in rows("step_runs") if s["run_id"] == run["id"]]
    assert len(steps) == 2 and all(s["status"] == "succeeded" for s in steps)
    lease, = [lease for lease in rows("node_leases") if lease["run_id"] == run["id"]]
    assert lease["released_at"] and lease["status"] == "released"
    assert lease["verify_note"] == "Verified isolated fixture is waiting for the test signal"
    artifact, = [a for a in rows("artifacts") if a["run_id"] == run["id"]]
    gate = next(s for s in steps if s["step_key"] == "review")
    assert artifact["digest"] == hashlib.sha256(b"firmware").hexdigest()
    assert artifact["digest"] in json.loads(gate["approved_gate_digests_json"]).values()
    peer_matter = next(row for row in rows("matters") if row["title"] == MATTERS[1])
    peer_run, = [r for r in rows("work_runs") if r["matter_id"] == peer_matter["id"]]
    messages = [m for m in rows("peer_messages") if m["run_id"] == peer_run["id"]]
    peer_workflow = json.loads(peer_run["data_json"])["workflowSnapshot"]
    assert peer_workflow["peerPolicy"]["enabled"]
    lanes = peer_workflow["steps"][0]["lanes"]
    assert [lane["key"] for lane in lanes] == ["dev", "tester"]
    assert all(lane["agent"]["agent"] == "claude" and lane["agent"]["hostNodeId"] == "local" for lane in lanes)
    edited_peer = next(json.loads(row["definition_json"]) for row in rows("workflows") if row["id"] == peer_run["workflow_id"])
    assert edited_peer["onSuccessStage"] == "published" and edited_peer["steps"][-1]["kind"] == "gate"
    reviewer = edited_peer["steps"][0]["lanes"][1]
    ssh_node = next(row for row in rows("nodes") if row["label"] == NODES[1])
    assert reviewer["key"] == "reviewer" and reviewer["agent"]["hostNodeId"] == ssh_node["id"]
    assert len(messages) == 3 and all(m["status"] == "delivered" and m["delivered_stage_id"] for m in messages)
    assert len([s for s in rows("step_runs") if s["run_id"] == peer_run["id"] and s["conversation_id"]]) == 2
    assert "_legacy_tasks" in tables and "tasks" not in tables and "scheduled_runs" in tables
    terminal, = rows("terminals")
    assert terminal["cwd"].endswith("sample-repo") and terminal["space_id"] == edited["id"]
    sessions = snapshot["daemonSessions"]
    assert sessions["ok"] and any(s["sessionId"] == terminal["session_id"] for s in sessions["sessions"])
    git = snapshot["gitWorktrees"]
    repo = json.loads((evidence / "sandbox.json").read_text())["sampleRepo"]
    assert git["exists"] and f"worktree {repo}" in git["porcelain"] and "branch refs/heads/main" in git["porcelain"]
    assert {" M index.js", "?? terminal-proof.txt"} <= set(git["status"].splitlines())
    return {"spaces": [space["id"] for space in records], "run": run["id"], "artifact": artifact["id"], "gate": gate["id"],
            "completionStage": matter["stage"], "peerRun": peer_run["id"], "deliveredMessages": len(messages),
            "daemonTerminal": terminal["session_id"], "gitBranch": "main"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    evidence = (args.out or Path(tempfile.mkdtemp(prefix="conclave-web-"))).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    errors = {key: [] for key in ["console", "page", "requests", "http"]}
    sandbox("start", "--out", evidence, "--fake-agents", "--fixture-quota")
    file = evidence / "sandbox.json"
    try:
        info = json.loads(file.read_text())
        (evidence / "doctor.json").write_text(sandbox("doctor", "--sandbox", file))
        drive(info, evidence, errors)
    finally:
        (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", file)
    result = {"ok": True, "cards": ["01", "02", "04", "05", "09"], "errors": errors, "sqlite": readback(evidence)}
    (evidence / "result.json").write_text(json.dumps(result, indent=2) + "\n")
    print("workflow-web: ok · two spaces · split conversations · gate and artifact · peer chat · workspace drawer · F5 · SQLite/Git/daemon · " + str(evidence))


if __name__ == "__main__":
    main()
