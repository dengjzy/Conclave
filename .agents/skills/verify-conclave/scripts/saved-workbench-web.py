"""Exercise the built saved workbench across layouts, MCP, reload and two spaces."""
import argparse
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import re
import subprocess
import tempfile
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright

SCRIPTS = Path(__file__).resolve().parent
ROOT = SCRIPTS.parents[3]
ENGINEERING = "固件回归实验室"
STUDIO = "影像创作工作室"
ISSUE = "唤醒后设备状态读取失败"
TOPIC = "桌面工作流怎么拍"
CUSTOM_VIEW = "剪辑台 · 封面与渠道"
CHANNELS = {"B 站": "横版 v4", "小红书": "竖版 v2", "YouTube": "横版 v4 + 英文字幕 v3"}


def sandbox(command, *args):
    ran = subprocess.run(["node", str(SCRIPTS / "sandbox.mjs"), command, *map(str, args)],
                         cwd=ROOT, capture_output=True, text=True, timeout=120)
    if ran.returncode:
        raise RuntimeError(f"Sandbox {command} failed\n{ran.stderr}")
    return ran.stdout


def rpc(page, info, method, params):
    return page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const ws = new WebSocket(url)
      const timer = setTimeout(() => { ws.close(); reject(new Error(`${method} timed out`)) }, 10000)
      ws.onopen = () => ws.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
      ws.onerror = () => { clearTimeout(timer); reject(new Error(`${method} connection failed`)) }
      ws.onmessage = ({data}) => {
        const frame = JSON.parse(data)
        if (frame.id !== 1) return
        clearTimeout(timer)
        ws.close()
        if (frame.error) reject(new Error(`${method}: ${JSON.stringify(frame.error)}`))
        else resolve(frame.result)
      }
    })""", [info["wsUrl"], method, params])


def create_space(page, info, name, template):
    page.get_by_test_id("space-switcher").click()
    page.get_by_test_id("space-new").click()
    page.get_by_test_id("space-preset").select_option(template)
    page.get_by_test_id("space-name").fill(name)
    page.get_by_test_id("space-save").click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)
    return next(row["id"] for row in rpc(page, info, "workbenchesV2.list", {}) if row["name"] == name)


def switch_space(page, name):
    page.get_by_test_id("space-switcher").click()
    page.get_by_role("menuitemradio").filter(has_text=name).click()
    expect(page.get_by_test_id("space-switcher")).to_contain_text(name)


def create_matter(page, info, space_id, title, body):
    page.get_by_test_id("nav-matters").click()
    page.get_by_test_id("topbar-create").click()
    page.get_by_test_id("board-new-matter").click()
    page.get_by_test_id("matter-title").fill(title)
    page.get_by_role("dialog").locator("textarea").fill(body)
    page.get_by_test_id("create-matter").click()
    expect(page.get_by_test_id("matter-detail").locator(".matter-name")).to_have_value(title)
    page.get_by_test_id("nav-matters").click()
    return next(row for row in rpc(page, info, "matters.list", {"spaceId": space_id}) if row["title"] == title)


def attach_cover_and_schedule(page, topic):
    page.get_by_test_id(f"workbench-select-{topic['id']}").click()
    page.get_by_test_id("workbench-attach-media").click()
    page.get_by_test_id("workbench-media-file").set_input_files(ROOT / "docs/assets/conclave-macbook-render.png")
    page.get_by_test_id("workbench-media-save").click()
    expect(page.get_by_test_id("workbench-media-save")).to_have_count(0)
    cover = page.get_by_test_id("workbench-renderer").locator("img").first
    expect(cover).to_be_visible()
    expect(cover).to_have_js_property("complete", True)
    assert cover.evaluate("image => image.naturalWidth > 0")
    for day, (channel, version) in enumerate(CHANNELS.items(), 1):
        page.get_by_test_id("workbench-add-publication").click()
        page.get_by_test_id("workbench-publication-channel").fill(channel)
        page.get_by_test_id("workbench-publication-version").fill("横版 v3" if channel == "B 站" else version)
        page.get_by_test_id("workbench-publication-account").fill("主账号")
        date = (datetime.now(timezone.utc) + timedelta(days=day)).strftime("%Y-%m-%dT20:00")
        page.get_by_test_id("workbench-publication-date").fill(date)
        page.get_by_test_id("workbench-publication-status").select_option("scheduled")
        page.get_by_test_id("workbench-publication-save").click()
        expect(page.get_by_test_id("workbench-publication-save")).to_have_count(0)


def switch_layout(page, layout):
    page.get_by_test_id(f"workbench-layout-{layout}").click()
    renderer = page.get_by_test_id("workbench-renderer")
    expect(renderer).to_have_attribute("data-layout", layout)
    return renderer


def mcp_update(info, evidence, conversation_id, view):
    calls = [
        {"method": "initialize", "params": {"protocolVersion": "2024-11-05"}},
        {"method": "tools/list"},
        {"method": "tools/call", "params": {"name": "conclave_workbench_view_list", "arguments": {}}},
        {"method": "tools/call", "params": {"name": "conclave_workbench_view_update", "arguments": {
            "id": view["id"], "expectedRevision": view["revision"],
            "layout": {**view["layout"], "coverRatio": "4:3"},
        }}},
    ]
    stdin = "".join(json.dumps({"jsonrpc": "2.0", "id": i, **call}) + "\n" for i, call in enumerate(calls, 1))
    run = subprocess.run(["node", "--import", "tsx", "packages/core/src/mcp-main.ts", "--home", info["home"],
                          "--conversation", conversation_id], cwd=ROOT, input=stdin, capture_output=True,
                         text=True, timeout=30)
    (evidence / "mcp-stdio.log").write_text(run.stdout + run.stderr)
    run.check_returncode()
    result = {frame["id"]: frame["result"] for frame in map(json.loads, run.stdout.splitlines())}
    assert any(tool["name"] == "conclave_workbench_view_update" for tool in result[2]["tools"])
    views = json.loads(result[3]["content"][0]["text"])["views"]
    assert {candidate["spaceId"] for candidate in views} == {view["spaceId"]}
    assert not result[4].get("isError"), result[4]
    changed = json.loads(result[4]["content"][0]["text"])
    assert changed["id"] == view["id"] and changed["revision"] == view["revision"] + 1, changed
    return changed


def expect_no_overflow(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), "document overflows viewport"
    for target in [".topbar", '[data-testid="work-tab-bar"]', '[data-testid="workbench-renderer"]', '[data-testid="saved-view-editor"]']:
        element = page.locator(target)
        if element.count() and element.first.is_visible():
            box = element.first.bounding_box()
            assert box["x"] >= -1 and box["x"] + box["width"] <= page.viewport_size["width"] + 1, (target, box)


def capture(page, evidence, name):
    expect_no_overflow(page)
    page.screenshot(path=evidence / (name + ".png"), animations="disabled")


def drive(page, info, evidence):
    page.goto(info["url"], wait_until="networkidle")
    engine = create_space(page, info, ENGINEERING, "engineering")
    issue = create_matter(page, info, engine, ISSUE, "第二次恢复时状态接口返回 EAGAIN。")
    rpc(page, info, "matters.save", {**issue, "externalRef": {
        "connectorId": "GitHub", "externalKey": "fw#184", "url": "https://example.invalid/issues/184",
        "snapshotMarkdown": "设备二次唤醒后读取失败，待串口复测。", "fetchedAt": int(datetime.now(timezone.utc).timestamp() * 1000),
    }})
    expect(page.get_by_role("button", name="快速新建", exact=True)).to_be_visible()
    page.get_by_role("radio", name="外部收件", exact=True).click()
    expect(page.get_by_test_id("workbench-renderer").get_by_text(ISSUE, exact=True)).to_be_visible()
    expect(page.get_by_test_id("workbench-inspector")).to_contain_text("设备二次唤醒后读取失败，待串口复测。")
    capture(page, evidence, "engineering-table")
    page.get_by_test_id("nav-overview").click()
    expect(page.get_by_test_id("overview").get_by_role("button", name="记一条 / 贴链接")).to_be_visible()
    page.get_by_test_id("overview-terminal-local").click()
    expect(page.get_by_test_id("workspace-terminal")).to_be_visible()
    terminal, = rpc(page, info, "terminals.list", {"spaceId": engine})
    page.get_by_test_id("nav-nodes").click()
    runtime = page.get_by_test_id("node-inspection").get_by_text(re.compile(r"Core \S+ · 协议 19"))
    expect(runtime).to_be_visible()
    assert not any(glyph in runtime.inner_text() for glyph in "\ufffd▯□")
    capture(page, evidence, "nodes-runtime")

    studio = create_space(page, info, STUDIO, "content-studio")
    topic = create_matter(page, info, studio, TOPIC, "脚本 v3 · 分镜 8 镜 · 竖版待审")
    assert topic["kind"] == "topic", topic
    attach_cover_and_schedule(page, topic)
    for layout in ("gallery", "board", "table", "groupedList"):
        renderer = switch_layout(page, layout)
        expect(renderer.locator(f'[data-row-id="{topic["id"]}"]')).to_have_count(1)
        if layout == "gallery":
            expect(renderer.get_by_text("YouTube", exact=True)).to_be_visible()
            capture(page, evidence, "studio-gallery")
    schedule = switch_layout(page, "calendar")
    expect(schedule.locator("[data-row-id]")).to_have_count(3)
    scheduled_view = next(view for view in rpc(page, info, "savedViews.list", {"spaceId": studio}) if view["layout"]["kind"] == "calendar")
    page.get_by_test_id(f"saved-view-{scheduled_view['id']}").click()
    bilibili = schedule.locator("[data-row-id]").filter(has_text="横版 v3")
    bilibili.get_by_role("button", name="编辑排期").click()
    page.get_by_test_id("workbench-publication-version").fill(CHANNELS["B 站"])
    page.get_by_test_id("workbench-publication-save").click()
    expect(page.get_by_test_id("workbench-publication-save")).to_have_count(0)
    for channel, version in CHANNELS.items():
        expect(schedule).to_contain_text(channel)
        expect(schedule).to_contain_text(version)
    expect(schedule.locator("[data-row-id]")).to_have_count(3)
    capture(page, evidence, "studio-schedule")

    gallery_view = next(view for view in rpc(page, info, "savedViews.list", {"spaceId": studio}) if view["layout"]["kind"] == "gallery")
    page.get_by_test_id(f"saved-view-{gallery_view['id']}").click()
    page.get_by_test_id("edit-saved-view").click()
    editor = page.get_by_test_id("saved-view-editor")
    expect(editor).to_be_visible()
    editor.get_by_test_id("saved-view-name").fill(CUSTOM_VIEW)
    editor.get_by_test_id("saved-view-cover-ratio").select_option("1:1")
    expect(editor.get_by_role("combobox", name="默认打开预设", exact=True)).to_be_visible()
    editor.get_by_role("button", name="新建启动预设", exact=True).click()
    editor.get_by_test_id("saved-view-recipe-name").fill("剪辑布局")
    editor.get_by_test_id("saved-view-recipe-layout").select_option(label="多窗格平铺")
    editor.get_by_test_id("saved-view-recipe-node").select_option("local")
    editor.get_by_test_id("saved-view-recipe-agent").select_option("claude")
    editor.get_by_test_id("saved-view-recipe-save").click()
    expect(editor.get_by_test_id("saved-view-recipe-save")).to_have_count(0)
    editor.get_by_test_id("saved-view-coauthor-instruction").scroll_into_view_if_needed()
    capture(page, evidence, "studio-editor-recipe")
    editor.get_by_test_id("saved-view-name").scroll_into_view_if_needed()
    expect(page.get_by_test_id("workbench-renderer").locator('[data-ratio="1:1"]')).to_be_visible()
    capture(page, evidence, "studio-editor")
    editor.get_by_test_id("saved-view-save-as").click()
    view_button = page.get_by_role("button").filter(has_text=CUSTOM_VIEW)
    expect(view_button).to_be_visible()
    view = next(row for row in rpc(page, info, "savedViews.list", {"spaceId": studio}) if row["name"] == CUSTOM_VIEW)
    assert view["layout"]["coverRatio"] == "1:1" and view["count"] == 1 and view["launchRecipeId"], view

    page.get_by_test_id("nav-overview").click()
    overview = page.get_by_test_id(f"overview-view-{view['id']}")
    expect(overview).to_have_text(re.compile(rf"{re.escape(CUSTOM_VIEW)}\s*1$"))
    capture(page, evidence, "overview-views")
    overview.click()
    expect(page.get_by_test_id(f"saved-view-{view['id']}")).to_have_attribute("aria-pressed", "true")
    page.get_by_test_id("edit-saved-view").click()
    editor.get_by_test_id("saved-view-coauthor-agent").select_option("claude")
    editor.get_by_test_id("saved-view-coauthor-instruction").fill("请将封面比例改为 4:3。")
    editor.get_by_test_id("saved-view-coauthor").click()
    coauthor = page.get_by_test_id("view-coauthor-draft").get_by_role("textbox", name="第一条消息")
    expect(coauthor).to_be_focused()
    expect(coauthor).to_contain_text("conclave_workbench_view_update")
    expect(coauthor).to_contain_text("请将封面比例改为 4:3。")
    coauthor.press("Enter")
    expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
    conversation = page.locator('[data-tab-kind="conversation"][data-active="true"]').get_attribute("data-tab-id")
    page.get_by_test_id("nav-matters").click()
    page.get_by_test_id("edit-saved-view").click()
    editor.get_by_test_id("saved-view-name").fill("本地未保存草稿")
    changed = mcp_update(info, evidence, conversation, view)
    expect(editor.get_by_text(re.compile("此配置已更新"))).to_be_visible()
    expect(editor.get_by_test_id("saved-view-save")).to_be_disabled()
    expect(editor.get_by_test_id("saved-view-name")).to_have_value("本地未保存草稿")
    capture(page, evidence, "editor-revision-conflict")
    editor.get_by_role("button", name="载入最新版本").click()
    expect(editor.get_by_test_id("saved-view-cover-ratio")).to_have_value("4:3")
    page.get_by_test_id("nav-overview").click()
    page.get_by_test_id(f"overview-view-{view['id']}").click()

    before = rpc(page, info, "conversations.list", {"spaceId": studio})
    page.get_by_test_id(f"workbench-select-{topic['id']}").click()
    page.get_by_test_id("workbench-inspector").get_by_role("button", name="开始处理", exact=True).click()
    ready = page.get_by_test_id("matter-workspace-ready")
    field = ready.get_by_role("textbox", name="第一条消息")
    expect(field).to_be_focused()
    expect(ready).to_contain_text("0 Token")
    expect(ready).to_have_attribute("data-matter-layout", "tiled")
    assert rpc(page, info, "conversations.list", {"spaceId": studio}) == before
    ready_tab = page.locator('[data-tab-kind="draft"][data-active="true"]')
    expect(ready_tab).to_contain_text(TOPIC)
    tab_id = ready_tab.get_attribute("data-tab-id")
    capture(page, evidence, "matter-ready")
    page.reload(wait_until="networkidle")
    expect(field).to_be_focused()
    expect(ready_tab).to_have_attribute("data-tab-id", tab_id)
    page.get_by_test_id("nav-matters").click()
    expect(page.get_by_test_id(f"saved-view-{view['id']}")).to_have_attribute("aria-pressed", "true")
    schedule = switch_layout(page, "calendar")
    expect(schedule.locator("[data-row-id]")).to_have_count(3)
    switch_layout(page, "gallery")
    page.get_by_test_id("open-matter-workspace").click()
    expect(ready_tab).to_have_attribute("data-tab-id", tab_id)
    field.fill("请整理拍摄提纲。")
    field.press("Enter")
    expect(page.locator(".chat-view").get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible(timeout=45000)
    active_chat = page.locator('[data-tab-kind="conversation"][data-active="true"]')
    expect(active_chat).to_contain_text(TOPIC)
    started = active_chat.get_attribute("data-tab-id")
    assert len(rpc(page, info, "conversations.list", {"spaceId": studio})) == len(before) + 1
    page.get_by_test_id("nav-matters").click()
    page.get_by_test_id("open-matter-workspace").click()
    expect(active_chat).to_have_attribute("data-tab-id", started)

    switch_space(page, ENGINEERING)
    page.get_by_test_id("nav-matters").click()
    expect(page.get_by_test_id(f"saved-view-{view['id']}")).to_have_count(0)
    expect(page.get_by_test_id("workbench-renderer")).to_contain_text(ISSUE)
    assert TOPIC not in page.get_by_test_id("matter-board").inner_text()
    assert rpc(page, info, "terminals.list", {"spaceId": engine}) == [terminal]
    switch_space(page, STUDIO)
    page.get_by_test_id("nav-matters").click()
    expect(page.get_by_test_id(f"saved-view-{view['id']}")).to_have_attribute("aria-pressed", "true")
    page.set_viewport_size({"width": 390, "height": 720})
    expect(page.get_by_test_id("workbench-renderer").get_by_text(TOPIC, exact=True)).to_be_visible()
    capture(page, evidence, "studio-mobile-gallery")
    page.get_by_test_id("edit-saved-view").click()
    expect(editor).to_be_visible()
    capture(page, evidence, "studio-mobile-editor")
    editor.get_by_test_id("saved-view-save").scroll_into_view_if_needed()
    expect(editor.get_by_test_id("saved-view-save")).to_be_in_viewport()
    capture(page, evidence, "studio-mobile-editor-actions")
    return {"engine": engine, "studio": studio, "issue": issue["id"], "topic": topic["id"],
            "view": changed, "terminalSession": terminal["sessionId"]}


def readback(evidence, ids):
    snapshot = json.loads((evidence / "db-and-git-snapshot.json").read_text())
    database = snapshot["database"]
    assert database["version"] == 77
    tables = database["tables"]
    matter = next(row for row in tables["matters"]["rows"] if row["id"] == ids["topic"])
    assert matter["space_id"] == ids["studio"]
    assert any(row["id"] == ids["issue"] and row["space_id"] == ids["engine"] for row in tables["matters"]["rows"])
    data = json.loads(matter["data_json"])
    assert {row["channel"]: row["assetVersion"] for row in data["publications"]} == CHANNELS
    assert len({row["id"] for row in data["publications"]}) == 3
    assert any(media["kind"] == "image" and media.get("attachmentId") for media in data["media"])
    view = next(row for row in tables["saved_workbench_views"]["rows"] if row["id"] == ids["view"]["id"])
    assert view["space_id"] == ids["studio"] and view["revision"] == ids["view"]["revision"]
    assert json.loads(view["data_json"])["layout"]["coverRatio"] == "4:3"
    recipe = next(row for row in tables["launch_recipes"]["rows"] if row["id"] == ids["view"]["launchRecipeId"])
    assert recipe["space_id"] == ids["studio"]
    assert json.loads(recipe["data_json"])["preferredLayout"] == "tiled"
    assert snapshot["gitWorktrees"]["exists"] and not snapshot["gitWorktrees"]["status"]
    assert snapshot["daemonSessions"]["ok"]
    assert any(session["sessionId"] == ids["terminalSession"] for session in snapshot["daemonSessions"]["sessions"])
    return {"version": database["version"], "viewRevision": view["revision"],
            "publications": [row["channel"] for row in data["publications"]], "terminalRetained": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("-o", "--out", type=Path)
    evidence = (parser.parse_args().out or Path(tempfile.mkdtemp(prefix="conclave-saved-views-"))).resolve()
    evidence.mkdir(parents=True, exist_ok=True)
    errors = {"console": [], "page": [], "requests": [], "http": []}
    sandbox("start", "--out", evidence, "--fake-agents")
    file = evidence / "sandbox.json"
    try:
        (evidence / "doctor.json").write_text(sandbox("doctor", "--sandbox", file))
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="zh-CN", timezone_id="UTC")
            page.set_default_timeout(15000)
            page.on("console", lambda msg: errors["console"].append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: errors["page"].append(str(err)))
            page.on("requestfailed", lambda request: errors["requests"].append([urlsplit(request.url).path, request.failure]))
            page.on("response", lambda response: errors["http"].append([response.status, urlsplit(response.url).path]) if response.status >= 400 else None)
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
    result = {"ok": True, "cards": ["01", "02", "10", "11", "12"], "errors": errors, "sqlite": readback(evidence, ids)}
    (evidence / "result.json").write_text(json.dumps(result, ensure_ascii=False, indent=2))
    print(f"saved-workbench-web: passed · Chromium desktop and mobile · F5 · MCP and SQLite · {evidence}")


if __name__ == "__main__":
    main()
