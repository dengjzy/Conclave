"""Exercise the top-bar workbench against an isolated daemon and built web client."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

from playwright.sync_api import expect, sync_playwright

SCRIPTS = Path(__file__).resolve().parent
SPACE = "Studio QA"
NODE = "Studio runner"
MATTER = "Review release"


def sandbox(*args):
    return subprocess.check_output(["node", str(SCRIPTS / "sandbox.mjs"), *map(str, args)], text=True)


def rpc(page, url, method, params):
    return page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      ws.onopen = () => ws.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
      ws.onerror = () => reject(new Error(method + ' connection failed'))
      ws.onmessage = ({data}) => {
        const frame = JSON.parse(data)
        if (frame.id !== 1) return
        ws.close()
        if (frame.error) reject(new Error(method + ': ' + JSON.stringify(frame.error)))
        else resolve(frame.result)
      }
    })""", [url, method, params])


def new_chat(page, name):
    page.get_by_test_id("nav-matters").click()
    page.get_by_test_id("conversation-new").click()
    expect(page.locator(".conversation-list")).to_be_visible()
    expect(page.get_by_test_id("nav-conversations")).to_have_attribute("aria-current", "page")
    page.locator(".chat-draft-agent").filter(has_text="Claude").click()
    field = page.get_by_role("textbox", name="第一条消息")
    field.fill(name)
    field.press("Enter")
    expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
    row = page.locator('.conversation-row[aria-current="true"]')
    row.click(button="right")
    page.get_by_role("menuitem", name="重命名", exact=True).click()
    editor = page.locator(".conversation-list .title-editor")
    editor.fill(name)
    editor.press("Enter")
    expect(row).to_contain_text(name)


def expect_split(page):
    for index, title in enumerate(["Release notes", "Second opinion"], 1):
        pane = page.locator(f'[data-split-pane="{index}"]')
        expect(pane.locator(".conversation-title")).to_have_text(title)
        expect(pane.get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible()
    expect(page.locator('[data-split-pane="2"]')).to_have_attribute("data-pane-active", "true")


def verify_conversations(page, evidence):
    for name in ["Release notes", "Second opinion"]:
        new_chat(page, name)
    expect(page.get_by_test_id("nav-conversations")).to_contain_text("2")
    rows = page.locator(".conversation-list .conversation-row")
    rows.filter(has_text="Release notes").click()
    rows.filter(has_text="Second opinion").click(button="right")
    page.get_by_role("menuitem", name="在右侧分屏打开", exact=False).click()
    expect_split(page)
    page.reload(wait_until="networkidle")
    expect_split(page)
    sender = page.locator('[data-split-pane="2"] .chat-send-anchor')
    expect(sender).to_be_visible()
    assert sender.bounding_box()["y"] + sender.bounding_box()["height"] + 8 <= page.locator(".statusbar").bounding_box()["y"]
    page.mouse.move(0, 0)
    page.screenshot(path=evidence / "split-restored.png")
    page.keyboard.press("Control+\\")
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    page.keyboard.press("Control+\\")
    expect(page.locator("[data-split-pane]")).to_have_count(2)


def verify_utilities(page, evidence):
    capsule = page.locator(".statusbar")
    assert capsule.bounding_box()["x"] > 0
    page.locator(".usage-segment").filter(has=page.get_by_role("img", name="Claude Code", exact=True)).click()
    expect(page.locator(".usage-card-global")).to_contain_text("Sandbox reset announcement")
    page.keyboard.press("Escape")
    for kind in ["files", "terminal", "ports"]:
        button = page.locator(".statusbar-" + kind)
        button.click()
        dock = page.locator(".utility-panel-dock")
        expect(dock).to_be_visible()
        box, panel = capsule.bounding_box(), dock.bounding_box()
        assert box["x"] + box["width"] <= panel["x"] + 1 or box["y"] >= panel["y"] + panel["height"] - 1
        button.click()
        expect(dock).to_have_count(0)
    page.locator(".statusbar-settings").click()
    expect(page.locator(".settings-nav")).to_be_visible()
    page.keyboard.press("Control+,")
    opener = page.get_by_test_id("open-workspace-drawer")
    opener.click()
    dialog = page.get_by_test_id("workspace-drawer")
    expect(dialog.get_by_role("heading", name=SPACE + " · 上下文配置")).to_be_visible()
    expect(dialog.get_by_test_id("drawer-tab-workflow")).to_have_attribute("aria-selected", "true")
    expect(dialog).to_have_css("width", "720px")
    expect(dialog.get_by_test_id("node-choice").filter(has_text=NODE)).to_have_attribute("aria-pressed", "true")
    page.mouse.move(0, 0)
    page.screenshot(path=evidence / "workspace-drawer.png", animations="disabled")
    page.mouse.click(20, 300)
    expect(dialog).to_have_count(0)
    expect(opener).to_be_focused()
    page.get_by_test_id("board-configure").click()
    expect(dialog.get_by_test_id("drawer-tab-workflow")).to_have_attribute("aria-selected", "true")
    dialog.get_by_test_id("drawer-tab-workflow").press("ArrowRight")
    expect(dialog.get_by_test_id("drawer-tab-space")).to_be_focused()
    expect(dialog.get_by_test_id("space-name")).to_have_value(SPACE)
    page.keyboard.press("Escape")
    expect(dialog).to_have_count(0)
    expect(page.get_by_test_id("board-configure")).to_be_focused()
    opener.click()
    page.keyboard.press("Control+,")
    expect(dialog).to_have_count(0)
    expect(page.get_by_test_id("global-settings")).to_be_visible()
    page.keyboard.press("Escape")
    page.locator(".topbar-search").click()
    expect(page.locator(".file-quick-open")).to_be_visible()
    page.keyboard.press("Escape")
    page.screenshot(path=evidence / "board.png")


def expect_reachable(page, control):
    control.scroll_into_view_if_needed()
    box = control.bounding_box()
    assert box["y"] + box["height"] + 8 <= page.locator(".statusbar").bounding_box()["y"]
    assert control.evaluate("""el => {
      const {x, y, width, height} = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
    }""")


def verify_mobile(page, info, space_id, evidence):
    page.set_viewport_size({"width": 390, "height": 720})
    menu = page.get_by_role("button", name="菜单", exact=True)
    menu.click()
    drawer = page.locator('.sidebar[data-drawer="open"]')
    expect(drawer).to_be_visible()
    expect(drawer.locator(".conversation-row")).to_have_count(2)
    expect(drawer.get_by_role("button", name="设置", exact=True)).to_be_visible()
    page.screenshot(path=evidence / "mobile-drawer.png")
    drawer.get_by_test_id("nav-nodes").click()
    expect(page.get_by_test_id("nodes-hub")).to_be_visible()
    expect(drawer).to_have_count(0)
    expect_reachable(page, page.get_by_test_id("node-list").locator(".settings-row").last.get_by_role("button", name="编辑"))
    menu.click()
    drawer.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text="通用工作台").click()
    expect(page.get_by_test_id("matter-board")).to_be_visible()
    expect(page.get_by_test_id("node-switcher")).not_to_contain_text(NODE)
    menu.click()
    expect(drawer.locator(".conversation-row")).to_have_count(0)
    drawer.get_by_test_id("nav-nodes").click()
    expect(page.get_by_test_id("node-list")).not_to_contain_text(NODE)
    page.keyboard.press("Alt+2")
    expect(page.get_by_test_id("space-switcher")).to_contain_text(SPACE)
    expect(page.get_by_test_id("matter-board")).to_be_visible()
    expect(page.get_by_test_id("node-switcher")).to_contain_text(NODE)
    assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
    for control in [".topbar", ".statusbar", ".topbar-config", ".statusbar-settings", ".topbar-node"]:
        box = page.locator(control).bounding_box()
        assert 0 <= box["x"] and box["x"] + box["width"] <= 391, (control, box)
    page.screenshot(path=evidence / "mobile-board.png")
    for index in range(12):
        rpc(page, info["wsUrl"], "matters.save", {"spaceId": space_id, "title": f"Mobile review {index + 1}", "stage": "todo"})
    board = page.get_by_test_id("matter-board")
    board.get_by_role("radio", name="列表").click()
    cards = board.locator(".matter-list-view .matter-card-title")
    expect(cards).to_have_count(13)
    assert board.evaluate("el => el.scrollHeight > el.clientHeight")
    tail = cards.last
    expect_reachable(page, tail)
    title = tail.inner_text()
    tail.click()
    expect(page.locator(".matter-name")).to_have_value(title)
    expect_reachable(page, page.get_by_test_id("run-start"))
    page.screenshot(path=evidence / "mobile-matter-detail.png")


def verify_workflow(page, info, evidence):
    board = page.get_by_test_id("matter-board")
    page.get_by_test_id("nav-nodes").click()
    for transport, label, selector, address in [
        ("SSH 远程", "SSH fixture", '[placeholder="dev-box.local"]', "127.0.0.1"),
        ("HTTP Worker", "HTTP fixture", '[type="url"]', f"http://127.0.0.1:{info['port']}")
    ]:
        page.get_by_test_id("node-new").click()
        form = page.get_by_test_id("node-form")
        form.locator('[name="name"]').fill(label)
        form.get_by_role("radio", name=transport).click()
        form.locator(selector).fill(address)
        form.locator('button[type="submit"]').click()
        row = page.get_by_test_id("node-list").locator(".settings-row").filter(has_text=label)
        expect(row).to_contain_text(address.removeprefix("http://"))
    http_node = page.get_by_test_id("node-list").locator(".settings-row").filter(has_text="HTTP fixture")
    http_node.get_by_role("button", name="编辑", exact=True).click()
    page.get_by_test_id("node-form").locator('[name="name"]').fill("HTTP standby")
    page.get_by_test_id("node-form").locator('button[type="submit"]').click()
    http_node = page.get_by_test_id("node-list").locator(".settings-row").filter(has_text="HTTP standby")
    http_node.get_by_role("button", name="设为默认", exact=True).click()
    expect(page.get_by_test_id("node-switcher")).to_contain_text("HTTP standby")
    page.get_by_test_id("node-new").click()
    form = page.get_by_test_id("node-form")
    form.locator('[name="name"]').fill(NODE)
    form.get_by_role("radio", name="本机", exact=True).click()
    form.locator('[name="leaseMode"]').select_option("exclusive")
    form.locator('button[type="submit"]').click()
    node_row = page.get_by_test_id("node-list").locator(".settings-row").filter(has_text=NODE)
    expect(node_row).to_be_visible()
    node_row.get_by_role("button", name="测试连接").click()
    expect(node_row).to_contain_text("连接测试：在线")
    page.get_by_test_id("node-switcher").click()
    option = page.locator(".node-option").filter(has_text=NODE)
    node_id = option.get_attribute("data-node-id")
    option.click()
    expect(page.get_by_test_id("node-switcher")).to_contain_text(NODE)
    page.reload(wait_until="networkidle")
    expect(page.get_by_test_id("node-switcher")).to_contain_text(NODE)

    url = info["wsUrl"]
    spaces = rpc(page, url, "workbenchesV2.list", {})
    space_id = next(space["id"] for space in spaces if space["name"] == SPACE)
    rpc(page, url, "matters.save", {"spaceId": space_id, "title": "Retired review", "stage": "abandoned"})
    rpc(page, url, "workflows.save", {
        "spaceId": space_id, "id": "studio-review", "name": "Studio review",
        "steps": [
            {"kind": "exec", "key": "build", "title": "Build", "exec": {
                "nodeId": node_id, "requiresLease": True, "command": [shutil.which("node"),
                    str(SCRIPTS / "fixtures/recovery-capability.mjs"), "build", info["sampleRepo"], "wait-for-release"]
            }},
            {"kind": "gate", "key": "review", "title": "Review artifact", "gate": {"prompt": "Approve artifact?",
                "pinInputs": [{"name": "image", "fromStep": "build", "outputName": "fw_image"}]}},
            {"kind": "gate", "key": "publish", "title": "Publish", "gate": {"prompt": "Publish release?"}}
        ]
    })
    page.get_by_test_id("board-new-matter").click()
    page.get_by_test_id("matter-title").fill(MATTER)
    page.get_by_test_id("create-matter").click()
    page.get_by_test_id("workflow-select").select_option(label="Studio review")
    expect(page.get_by_test_id("run-node-select")).to_have_value(node_id)
    page.get_by_test_id("run-start").click()
    expect(page.locator(".matter-steps li[data-status=running]")).to_contain_text("Build")
    page.get_by_test_id("nav-nodes").click()
    queue = page.get_by_test_id("node-run-queue")
    expect(queue).to_contain_text(MATTER)
    page.get_by_role("button", name="核查", exact=True).click()
    expect(page.get_by_role("status").filter(has_text="节点仍在占用中")).to_be_visible()
    page.get_by_label("放行原因").fill("Verified sandbox process is waiting for its fixture")
    page.get_by_role("button", name="强制放行", exact=True).click()
    page.locator(".confirm-dialog .button.danger").click()
    Path(info["sampleRepo"], "build-release").touch()
    expect(queue.locator(".run-gate-action")).to_contain_text("Review artifact")
    queue.get_by_role("button", name=MATTER).click()
    expect(page.locator(".matter-inspector summary")).to_have_text("fw_image")
    page.get_by_role("button", name="返回事项看板").click()
    expect(page.locator(".workspace .sidebar")).to_have_count(0)
    board.get_by_role("button", name="已取消", exact=False).click()
    expect(board.locator(".matter-card")).to_have_count(1)
    expect(board).to_contain_text("Retired review")
    board.get_by_role("button", name="需审批", exact=False).click()
    expect(board.locator(".matter-card")).to_contain_text(MATTER)
    board.get_by_label("筛选阶段").select_option(index=2)
    expect(board.locator(".matter-card")).to_have_count(0)
    board.get_by_label("筛选阶段").select_option(index=0)
    board.get_by_role("radio", name="列表").click()
    expect(board.locator(".matter-list-view")).to_be_visible()
    board.get_by_role("radio", name="看板").click()
    page.get_by_test_id("node-switcher").click()
    page.screenshot(path=evidence / "node-switcher.png")
    page.keyboard.press("Escape")
    board.get_by_role("button", name="批准", exact=True).click()
    expect(board.locator(".run-gate-action")).to_contain_text("Publish")
    page.get_by_test_id("nav-nodes").click()
    page.screenshot(path=evidence / "nodes-and-runs.png")
    queue.get_by_role("button", name="批准", exact=True).click()
    expect(queue.locator("[data-run-id]")).to_have_count(0)
    page.get_by_test_id("nav-matters").click()
    return space_id, node_id


def drive(page, info, evidence):
    page.goto(info["url"], wait_until="networkidle")
    expect(page.get_by_test_id("matter-board")).to_be_visible()
    assert page.locator(".topbar").bounding_box()["height"] == 52
    page.get_by_test_id("space-switcher").click()
    page.get_by_test_id("space-new").click()
    page.get_by_test_id("space-name").fill(SPACE)
    page.get_by_test_id("space-save").click()
    expect(page.get_by_test_id("matter-board")).to_have_attribute("aria-label", SPACE)
    ids = verify_workflow(page, info, evidence)
    verify_utilities(page, evidence)
    verify_conversations(page, evidence)
    verify_mobile(page, info, ids[0], evidence)
    return ids


def readback(evidence, space_id, node_id):
    snapshot = json.loads((evidence / "db-and-git-snapshot.json").read_text())
    tables = snapshot["database"]["tables"]
    spaces = [json.loads(row["data_json"]) for row in tables["workbench_spaces_v2"]["rows"]]
    assert next(space["defaultNodeId"] for space in spaces if space["id"] == space_id) == node_id
    run, = [run for run in tables["work_runs"]["rows"] if run["space_id"] == space_id]
    assert run["status"] == "succeeded"
    steps = [s for s in tables["step_runs"]["rows"] if s["run_id"] == run["id"]]
    assert len(steps) == 3 and all(s["status"] == "succeeded" for s in steps)
    artifact, = [row for row in tables["artifacts"]["rows"] if row["run_id"] == run["id"]]
    review = next(s for s in steps if s["step_key"] == "review")
    assert artifact["digest"] in json.loads(review["approved_gate_digests_json"]).values()
    lease, = [row for row in tables["node_leases"]["rows"] if row["run_id"] == run["id"]]
    assert lease["status"] == "released" and lease["verify_note"] == "Verified sandbox process is waiting for its fixture"
    assert {c["title"] for c in tables["conversations"]["rows"] if c["space_id"] == space_id} == {"Release notes", "Second opinion"}
    git = snapshot["gitWorktrees"]
    repo = json.loads((evidence / "sandbox.json").read_text())["sampleRepo"]
    assert git["exists"] and f"worktree {repo}" in git["porcelain"] and "branch refs/heads/main" in git["porcelain"]
    assert snapshot["daemonSessions"]["ok"]
    return {"space": space_id, "node": node_id, "run": run["id"], "steps": len(steps)}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    evidence = (parser.parse_args().out or Path(tempfile.mkdtemp(prefix="conclave-shell-"))).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    errors = {"console": [], "page": [], "requests": [], "http": []}
    sandbox("start", "--out", evidence, "--fake-agents", "--fixture-quota")
    file = evidence / "sandbox.json"
    try:
        (evidence / "doctor.json").write_text(sandbox("doctor", "--sandbox", file))
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN")
            page.set_default_timeout(15000)
            page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: errors["page"].append(str(err)))
            page.on("requestfailed", lambda req: errors["requests"].append([req.method, req.url, req.failure]))
            page.on("response", lambda res: errors["http"].append([res.status, res.url]) if res.status >= 400 else None)
            try:
                ids = drive(page, json.loads(file.read_text()), evidence)
                assert not any(errors.values()), errors
            except BaseException:
                page.screenshot(path=evidence / "failure.png")
                (evidence / "failure.txt").write_text(page.locator("body").inner_text())
                raise
            finally:
                browser.close()
    finally:
        (evidence / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", file)
    result = {"ok": True, "cards": ["01", "02", "04", "05", "09"], "errors": errors, "sqlite": readback(evidence, *ids)}
    (evidence / "result.json").write_text(json.dumps(result, indent=2))
    print(f"workspace-shell: passed · 1440×900 and 390×720 · F5 · SQLite · {evidence}")


if __name__ == "__main__":
    main()
