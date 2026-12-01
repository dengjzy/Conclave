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
SPLIT_CHAT = "Firmware verification"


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
    page.get_by_role("dialog").locator("select").first.select_option(preset)
    page.get_by_test_id("space-name").fill(name)
    page.get_by_test_id("space-save").click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)
    expect(page.get_by_test_id("matter-board")).to_be_visible()


def board(page):
    page.locator(".matter-board-link").click()
    expect(page.get_by_test_id("matter-board")).to_be_visible()


def switch(page, name):
    page.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text=name).click()
    expect(page.get_by_test_id("matter-board").get_by_role("heading", level=1)).to_have_text(name)


def create_matter(page, title):
    page.keyboard.press("Alt+n")
    page.get_by_test_id("matter-title").fill(title)
    page.get_by_test_id("create-matter").click()
    expect(page.get_by_test_id("matter-detail").locator(".matter-name")).to_have_value(title)


def create_chat(page, title, project=None):
    board(page)
    page.get_by_test_id("conversation-new").click()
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
    page.screenshot(path=evidence / "split-restored.png")

    page.set_viewport_size({"width": 390, "height": 720})
    page.get_by_role("button", name="菜单", exact=True).click()
    expect(page.locator('.sidebar[data-drawer="open"]')).to_be_visible()
    page.get_by_test_id("space-switcher").click()
    expect(page.get_by_role("menuitemradio").filter(has_text=SPACES[1])).to_be_visible()
    page.screenshot(path=evidence / "mobile-space-switcher.png")
    page.get_by_role("menuitemradio").filter(has_text=SPACES[1]).click()
    expect(page.locator('.sidebar[data-drawer="open"]')).to_have_count(0)
    page.set_viewport_size({"width": 1440, "height": 900})
    expect(page.get_by_test_id("matter-board").get_by_role("heading", level=1)).to_have_text(SPACES[1])
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    expect(rows.filter(has_text=SPLIT_CHAT)).to_have_count(0)
    expect(rows.filter(has_text=CHATS[0])).to_have_count(0)
    expect(rows.filter(has_text=CHATS[1])).to_be_visible()

    switch(page, SPACES[0])
    rows.filter(has_text=SPLIT_CHAT).click()
    expect_pair()
    right.get_by_role("button", name="关闭这一列", exact=True).click()
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    expect(page.locator(".conversation-view .conversation-title")).to_have_text(CHATS[0])


def utilities(page, project, evidence):
    page.locator(".statusbar-files").click()
    page.locator(".file-tree-row").filter(has_text="index.js").click()
    editor = page.locator(".file-source .cm-content")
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


def settings(page, tab):
    if not page.locator(".settings-nav").is_visible():
        page.keyboard.press("Control+,")
    page.get_by_test_id("settings-" + tab).click()
    expect(page.locator(".settings-inner")).to_have_attribute("data-section", tab)


def start_form(page, kind, name):
    page.get_by_test_id(kind + "-new").click()
    form = page.get_by_test_id(kind + "-form")
    form.locator('[name="name"]').fill(name)
    return form


def save_form(page, kind, form, name):
    form.locator('button[type="submit"]').click()
    expect(form).to_have_count(0)
    expect(page.get_by_test_id(kind + "-list").get_by_text(name, exact=True)).to_be_visible()


def add_catalog(page, number, info):
    node_name, resource_name = "Node " + SPACES[number], "DB " + SPACES[number]
    settings(page, "nodes")
    form = start_form(page, "node", node_name)
    form.locator('[name="leaseMode"]').select_option("exclusive")
    save_form(page, "node", form, node_name)
    settings(page, "resources")
    form = start_form(page, "resource", resource_name)
    form.locator('[name="kind"]').select_option("database")
    form.locator('[name="path"]').fill("sqlite:///catalog-" + str(number) + ".db")
    node_id, = form.locator('[name="node"]').select_option(label=node_name)
    form.locator("summary").click()
    form.get_by_role("button", name="填入数据库 MCP 示例").click()
    save_form(page, "resource", form, resource_name)
    if number == 0:
        settings(page, "workflows")
        form = start_form(page, "workflow", "Review release")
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
        form.locator('[name="steps"]').fill(json.dumps(steps))
        save_form(page, "workflow", form, "Review release")
        form = start_form(page, "trigger", "Manual release")
        form.locator('[name="workflow"]').select_option(label="Review release")
        form.locator('[name="matter"]').select_option(label=MATTERS[0])
        save_form(page, "trigger", form, "Manual release")
    page.keyboard.press("Escape")


def peer_conversations(page, info, evidence):
    switch(page, SPACES[1])
    shim = Path(info["scratchDir"]) / "bin/claude"
    shutil.copyfile(SCRIPTS / "fixtures/peer-agent.mjs", shim)
    shim.chmod(0o755)
    settings(page, "workflows")
    name = "Peer review"
    form = start_form(page, "workflow", name)
    lanes = [{"key": lane, "title": lane, "agent": {"agent": "claude"}} for lane in ["dev", "tester"]]
    form.locator('[name="steps"]').fill(json.dumps([{"key": "work", "title": "Build and test", "kind": "parallel", "lanes": lanes}]))
    form.locator("summary").click()
    form.locator('[name="peerPolicy"]').fill(json.dumps({"enabled": True}))
    save_form(page, "workflow", form, name)
    page.keyboard.press("Escape")
    page.locator(".sidebar-matters").get_by_text(MATTERS[1], exact=True).click()
    page.get_by_test_id("workflow-select").select_option(label=name)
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
    expect(page.locator(".conversation-list .conversation-row")).to_have_count(1)
    page.screenshot(path=evidence / "peer-chat.png")


def edit_and_remove_records(page):
    # The dependent trigger goes first on deletion so the workflow can be removed safely.
    entries = [("nodes", "node"), ("resources", "resource"), ("workflows", "workflow"), ("workflows", "trigger")]
    for tab, kind in entries:
        settings(page, tab)
        name = f"Temporary {kind}"
        form = start_form(page, kind, name)
        if kind == "resource":
            form.locator('[name="path"]').fill("/example")
        if kind == "trigger":
            form.locator('[name="workflow"]').select_option(label="Edited workflow")
        save_form(page, kind, form, name)
        panel = page.get_by_test_id(kind + "-list")
        panel.locator(".settings-row").filter(has_text=name).get_by_role("button", name="编辑").click()
        form = page.get_by_test_id(kind + "-form")
        form.locator('[name="name"]').fill(f"Edited {kind}")
        save_form(page, kind, form, f"Edited {kind}")
        expect(panel.get_by_text(name, exact=True)).to_have_count(0)
    page.reload(wait_until="networkidle")
    for tab, kind in reversed(entries):
        settings(page, tab)
        row = page.get_by_test_id(kind + "-list").locator(".settings-row").filter(has_text=f"Edited {kind}")
        row.get_by_role("button", name="删除").click()
        page.locator(".confirm-dialog .button.danger").click()
        expect(row).to_have_count(0)
    page.keyboard.press("Escape")


def isolated(page, number):
    other = 1 - number
    for selector, values in [(".sidebar-matters", MATTERS), (".conversation-list", CHATS), (".node-health", ["Node " + s for s in SPACES])]:
        expect(page.locator(selector)).to_contain_text(values[number])
        expect(page.locator(selector)).not_to_contain_text(values[other])
    for tab, kind, prefix in [("nodes", "node", "Node "), ("resources", "resource", "DB ")]:
        settings(page, tab)
        panel = page.get_by_test_id(kind + "-list")
        expect(panel).to_contain_text(prefix + SPACES[number])
        expect(panel).not_to_contain_text(prefix + SPACES[other])
    settings(page, "workflows")
    for kind, name in [("workflow", "Review release"), ("trigger", "Manual release")]:
        panel = page.get_by_test_id(kind + "-list")
        if number == 0:
            expect(panel).to_contain_text(name)
        else:
            expect(panel).not_to_contain_text(name)
    page.keyboard.press("Escape")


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
            expect(page.get_by_test_id("matter-board")).to_be_visible()
            page.screenshot(path=evidence / "home.png")
            segment = page.locator(".usage-segment").filter(has=page.get_by_role("img", name="Claude Code", exact=True))
            segment.click()
            expect(page.locator(".usage-card-global")).to_contain_text("Sandbox reset announcement")
            expect(page.locator(".usage-card-credits")).to_contain_text("Sandbox credit")
            page.screenshot(path=evidence / "quota-announcement.png")
            page.keyboard.press("Escape")
            for i, name in enumerate(SPACES):
                space(page, name, ["alos-fw", "content-studio"][i])
                create_matter(page, MATTERS[i])
                if i == 0:
                    field = page.get_by_label("主板", exact=True)
                    field.fill("Test board")
                    page.locator(".matter-properties button").click()
                create_chat(page, CHATS[i], info["sampleRepo"] if i == 0 else None)
                if i == 0:
                    utilities(page, info["sampleRepo"], evidence)
                add_catalog(page, i, info)
            split_conversations(page, evidence)
            edit_and_remove_records(page)
            for i in [0, 1, 0]:
                switch(page, SPACES[i])
                page.reload(wait_until="networkidle")
                expect(page.get_by_test_id("space-switcher")).to_contain_text(SPACES[i])
                isolated(page, i)
                page.screenshot(path=evidence / f"space-{i + 1}.png")
            page.locator(".sidebar-matters").get_by_text(MATTERS[0], exact=True).click()
            expect(page.get_by_label("主板", exact=True)).to_have_value("Test board")
            page.get_by_test_id("workflow-select").select_option(label="Review release")
            page.get_by_test_id("run-start").click()
            expect(page.locator(".matter-steps li[data-status=running]")).to_contain_text("Build sample")
            settings(page, "nodes")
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
            page.locator(".sidebar-matters").get_by_text(MATTERS[0], exact=True).click()
            expect(page.locator(".matter-run")).to_have_attribute("data-status", "succeeded")
            expect(page.locator(".matter-steps li[data-status=succeeded]")).to_have_count(2)
            page.locator(".matter-inspector summary").click()
            expect(page.locator(".matter-inspector")).to_contain_text(hashlib.sha256(b"firmware").hexdigest())
            page.screenshot(path=evidence / "gate-approved.png")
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
    assert snapshot["database"]["version"] == 73
    tables = snapshot["database"]["tables"]
    def rows(name):
        return tables[name]["rows"]
    spaces = {s["name"]: s["id"] for s in (json.loads(row["data_json"]) for row in rows("workbench_spaces_v2"))}
    workflow_chats = {s["conversation_id"] for s in rows("step_runs") if s["conversation_id"]}
    for i, name in enumerate(SPACES):
        sid = spaces[name]
        assert [m["title"] for m in rows("matters") if m["space_id"] == sid] == [MATTERS[i]]
        expected_chats = [CHATS[0], SPLIT_CHAT] if i == 0 else [CHATS[1]]
        free_chats = [c for c in rows("conversations") if c["space_id"] == sid and not c.get("task_id") and c["id"] not in workflow_chats]
        assert sorted(c["title"] for c in free_chats) == sorted(expected_chats)
        node = next(n for n in rows("nodes") if n["label"] == "Node " + name)
        assert json.loads(node["allowed_spaces_json"]) == [sid] and node["lease_mode"] == "exclusive"
        resource = next(r for r in rows("resources") if r["space_id"] == sid)
        assert resource["kind"] == "database" and resource["node_id"] == node["id"]
        assert json.loads(resource["connector_json"])["mcpServerName"] == "reporting-db"
    for table in ["nodes", "resources", "workflows", "triggers"]:
        assert all("Edited " not in json.dumps(row) for row in rows(table))
    matter = next(row for row in rows("matters") if row["title"] == MATTERS[0])
    assert json.loads(matter["data_json"])["customFields"]["board"] == "Test board"
    run, = [r for r in rows("work_runs") if r["matter_id"] == matter["id"]]
    trigger, = [json.loads(r["data_json"]) for r in rows("triggers")]
    assert trigger["workflowId"] == run["workflow_id"] and trigger["matterId"] == matter["id"] and trigger["enabled"]
    assert run["status"] == "succeeded" and run["space_id"] == spaces[SPACES[0]]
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
    assert len(messages) == 3 and all(m["status"] == "delivered" and m["delivered_stage_id"] for m in messages)
    assert len([s for s in rows("step_runs") if s["run_id"] == peer_run["id"] and s["conversation_id"]]) == 2
    assert "_legacy_tasks" in tables and "tasks" not in tables and "scheduled_runs" in tables
    terminal, = rows("terminals")
    assert terminal["cwd"].endswith("sample-repo")
    sessions = snapshot["daemonSessions"]
    assert sessions["ok"] and any(s["sessionId"] == terminal["session_id"] for s in sessions["sessions"])
    assert snapshot["gitWorktrees"]["exists"]
    return {"spaces": list(spaces.values()), "run": run["id"], "artifact": artifact["id"], "gate": gate["id"],
            "peerRun": peer_run["id"], "deliveredMessages": len(messages)}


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
    print("workflow-web: ok · two spaces · split conversations · gate and artifact · peer chat · settings · F5 · SQLite · " + str(evidence))


if __name__ == "__main__":
    main()
