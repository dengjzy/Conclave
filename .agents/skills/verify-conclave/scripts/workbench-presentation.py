"""Verify plugin-defined workbench pages and opt-in capabilities across real spaces."""

import argparse
import base64
import json
from pathlib import Path
import runpy
import subprocess
import tempfile
import uuid

from playwright.sync_api import expect

journey = runpy.run_path(str(Path(__file__).with_name("workbench-capabilities.py")))
ROOT = journey["ROOT"]
rpc = journey["rpc"]
EXTENSION = "conclave.transcription"
ACTION = EXTENSION + ":transcribe"
DEVICE = "设备验收"
EDITORIAL = "编辑部"
FIRMWARE = "核对引导日志"
ARTICLE = "整理采访提纲"


def switch(page, name):
    page.locator(".workbench-switcher-trigger").click()
    page.get_by_role("menuitemradio", name=name).click()
    expect(page.locator(".workbench-switcher-name")).to_have_text(name)


def create_space(page, name, template, extension=False):
    page.locator(".workbench-switcher-trigger").click()
    page.get_by_role("menuitem", name="＋ 新建工作台").click()
    dialog = page.locator("dialog.workbench-dialog")
    dialog.get_by_label("工作台名称", exact=True).fill(name)
    dialog.get_by_label("工作台模具（模板）", exact=True).select_option(template)
    checkbox = dialog.get_by_role("checkbox", name="录音转写", exact=True)
    expect(checkbox).not_to_be_checked()
    if extension:
        checkbox.check()
    dialog.locator("footer button.primary").click()
    expect(dialog).to_have_count(0)
    expect(page.locator(".workbench-switcher-name")).to_have_text(name)


def set_extension(page, enabled):
    page.locator(".workbench-config-btn").click()
    dialog = page.locator("dialog.workbench-dialog")
    checkbox = dialog.get_by_role("checkbox", name="录音转写", exact=True)
    expect(checkbox).to_be_checked(checked=not enabled)
    checkbox.set_checked(enabled)
    dialog.locator("footer button.primary").click()
    expect(dialog).to_have_count(0)


def home(page, layout, name):
    page.locator("button.overview-entry").click()
    if layout == "general":
        expect(page.locator(".overview-page")).to_be_visible()
        expect(page.locator(".workbench-home")).to_have_count(0)
    else:
        panel = page.locator(f'.workbench-home[data-layout="{layout}"]')
        expect(panel).to_be_visible()
        expect(panel).to_contain_text(name)
        return panel


def board(page, label, view):
    entry = page.locator(".sidebar-tasks-entry .inbox-entry")
    expect(entry).to_contain_text(label)
    entry.click()
    board = page.locator("section.task-board")
    expect(board.locator(".task-board-header h2")).to_have_text(label)
    expect(board.locator(".task-board-columns" if view == "board" else ".agenda-list-view")).to_be_visible()
    return board


def workflows(page):
    page.locator("button.sidebar-routines").click()
    catalog = page.locator(".workbench-workflows")
    expect(catalog).to_be_visible()
    return catalog


def open_action(page, name, task, foreign_task):
    catalog = workflows(page)
    catalog.locator("button[data-workflow]").filter(has_text=name).click()
    picker = catalog.locator("select.workbench-workflow-task")
    expect(picker.locator(f'option[value="{foreign_task["id"]}"]')).to_have_count(0)
    picker.select_option(task["id"])
    catalog.locator(".workbench-workflow-open").click()
    expect(page.locator(".task-detail .title-input")).to_have_value(task["title"])


def expect_action_unavailable(page, info, task, audio):
    try:
        rpc(page, info, "capabilities.start", taskId=task["id"], actionId=ACTION, nodeId="local",
            audioBase64=base64.b64encode(audio.read_bytes()).decode(), requestId=str(uuid.uuid4()))
    except ValueError as error:
        assert "capability-action-unavailable" in str(error), error
        return "capability-action-unavailable"
    raise AssertionError(f"The unavailable extension accepted a recording for task {task['id']}")


def open_plugin_settings(page):
    page.locator("button.statusbar-settings").click()
    page.locator("aside.settings-nav").get_by_role("button", name="插件", exact=True).click()
    return page.locator(".plugin-settings")


def verify(page, evidence, info, context, cleanup, errors):
    fixture = Path(__file__).resolve().parents[1] / "fixtures" / "device-operations"
    for path in (fixture, ROOT / "templates/editorial-workbench"):
        rpc(page, info, "plugins.install", source={"kind": "local", "path": str(path)})

    settings = open_plugin_settings(page)
    form = settings.locator("form.plugin-install")
    form.get_by_label("安装来源").select_option("local")
    form.get_by_label("插件路径").fill(str(ROOT / "templates/transcription-extension"))
    install = form.get_by_role("button", name="安装插件", exact=True)
    expect(install).to_be_disabled()
    form.get_by_role("checkbox", name="我信任这个插件及其来源").check()
    install.click()
    expect(settings.get_by_role("status")).to_have_text("插件已安装")
    plugin = settings.locator(".plugin-row").filter(has_text=EXTENSION)
    expect(plugin.get_by_role("switch", name="录音转写")).to_be_checked()
    expect(plugin).to_contain_text("工作台扩展 · 生成逐字稿")
    plugin.screenshot(path=evidence / "installed-extension.png")
    page.locator("button.settings-back").click()

    home(page, "general", "")
    board(page, "事项", "board")
    page.locator("button.sidebar-routines").click()
    tabs = page.locator("nav.agents-tabs")
    expect(tabs.get_by_role("button", name="周期规则")).to_be_visible()
    expect(tabs.get_by_role("button", name="队列与记录")).to_be_visible()
    expect(page.locator(".workbench-workflows")).to_have_count(0)

    create_space(page, DEVICE, "device-lab", extension=True)
    create_space(page, EDITORIAL, "editorial")
    spaces = {s["name"]: s["id"] for s in rpc(page, info, "workbenches.list")["spaces"]}
    device = rpc(page, info, "tasks.create", spaceId=spaces[DEVICE], title=FIRMWARE,
                 customFields={"board": "Demo-Board"})
    article = rpc(page, info, "tasks.create", spaceId=spaces[EDITORIAL], title=ARTICLE)

    switch(page, DEVICE)
    panel = home(page, "operations", DEVICE)
    expect(panel).to_contain_text(FIRMWARE)
    expect(panel).not_to_contain_text(ARTICLE)
    page.screenshot(path=evidence / "operations-home.png")
    agenda = board(page, "研发事项", "board")
    expect(agenda.locator(".task-card-fields")).to_contain_text("Demo-Board")
    expect(agenda).not_to_contain_text(ARTICLE)
    page.screenshot(path=evidence / "operations-agenda.png")
    agenda.locator("input.task-board-search").fill("引导")
    catalog = workflows(page)
    expect(catalog).to_contain_text("固件排查")
    expect(catalog).to_contain_text("生成逐字稿")
    page.screenshot(path=evidence / "operations-automation.png")
    tabs.get_by_role("button", name="周期规则").click()
    recurring = page.get_by_role("region", name="周期规则", exact=True)
    expect(recurring.locator(".routines-section")).to_be_visible()
    expect(recurring.get_by_role("button", name="新建自动化")).to_be_visible()
    tabs.get_by_role("button", name="队列与记录").click()
    queue = page.get_by_role("region", name="队列与记录", exact=True)
    expect(queue.get_by_role("region", name="等待中", exact=True)).to_contain_text("没有等待中的预约")
    tabs.get_by_role("button", name="工作流", exact=True).click()
    expect(catalog).to_contain_text("固件排查")
    open_action(page, "固件排查", device, article)
    expect(page.get_by_role("button", name="固件排查", exact=True)).to_be_focused()

    switch(page, EDITORIAL)
    panel = home(page, "editorial", EDITORIAL)
    expect(panel).to_contain_text(ARTICLE)
    expect(panel).not_to_contain_text(FIRMWARE)
    page.screenshot(path=evidence / "editorial-home.png")
    agenda = board(page, "采编台", "list")
    expect(agenda.locator("input.task-board-search")).to_have_value("")
    expect(agenda).to_contain_text(ARTICLE)
    expect(agenda).not_to_contain_text(FIRMWARE)
    page.screenshot(path=evidence / "editorial-agenda.png")
    agenda.get_by_role("button", name="看板", exact=True).click()
    page.reload(wait_until="networkidle")
    agenda = board(page, "采编台", "board")
    agenda.get_by_role("button", name="列表", exact=True).click()
    catalog = workflows(page)
    expect(catalog).to_contain_text("转写采访")
    expect(catalog).not_to_contain_text("生成逐字稿")
    expect(catalog).not_to_contain_text("固件排查")
    set_extension(page, True)
    open_action(page, "生成逐字稿", article, device)
    form = page.locator(".capability-form")
    expect(form.locator("select").filter(has=page.locator(f'option[value="{ACTION}"]'))).to_have_value(ACTION)
    set_extension(page, False)
    expect(workflows(page)).not_to_contain_text("生成逐字稿")

    switch(page, DEVICE)
    page.reload(wait_until="networkidle")
    expect(page.locator(".workbench-switcher-name")).to_have_text(DEVICE)
    home(page, "operations", DEVICE)
    open_action(page, "生成逐字稿", device, article)
    expect(page.locator(".capability-form input[type=file]")).to_be_focused()
    audio = Path(info["scratchDir"]) / "spoken-numbers.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i",
                    "flite=text=one two three four five six seven eight nine ten:voice=slt",
                    "-af", "aresample=16000,adelay=500,apad=pad_dur=1", audio], check=True)
    journey["submit"](page, audio, "生成逐字稿", "local")
    row = journey["wait_success"](page, 1)
    run_id = row.get_attribute("data-run-id")
    disabled_reason = expect_action_unavailable(page, info, article, audio)
    assert rpc(page, info, "capabilities.list", taskId=article["id"])["runs"] == []
    page.screenshot(path=evidence / "extension-transcript.png")

    page.close()
    journey["restart_core"](info, evidence, cleanup)
    page = context.new_page()
    journey["visit"](page, info)
    expect(page.locator(".workbench-switcher-name")).to_have_text(DEVICE)
    open_action(page, "生成逐字稿", device, article)
    expect(page.locator(f'article[data-run-id="{run_id}"]')).to_contain_text("ten")

    rpc(page, info, "plugins.setEnabled", id=EXTENSION, enabled=False)
    expect(page.locator(".capability-form")).to_have_count(0)
    expect(page.locator(f'article[data-run-id="{run_id}"]')).to_contain_text("ten")
    rpc(page, info, "plugins.setEnabled", id=EXTENSION, enabled=True)
    expect(page.get_by_role("button", name="生成逐字稿", exact=True)).to_be_visible()

    rpc(page, info, "plugins.setEnabled", id="qa.device-operations", enabled=False)
    home(page, "general", "")
    agenda = board(page, "事项", "board")
    agenda.get_by_role("button", name=FIRMWARE, exact=True).click()
    expect(page.get_by_role("button", name="生成逐字稿", exact=True)).to_be_visible()
    rpc(page, info, "plugins.setEnabled", id="qa.device-operations", enabled=True)
    home(page, "operations", DEVICE)
    plugin = open_plugin_settings(page).locator(".plugin-row").filter(has_text=EXTENSION)
    expect(plugin).to_contain_text("工作台扩展")
    expect(plugin).to_contain_text("生成逐字稿")
    plugin.get_by_role("button", name="卸载", exact=True).click()
    plugin.get_by_role("button", name="确认卸载", exact=True).click()
    expect(plugin).to_have_count(0)
    page.locator("button.settings-back").click()
    expect(workflows(page)).not_to_contain_text("生成逐字稿")
    open_action(page, "固件排查", device, article)
    expect(page.locator(".capability-form")).to_have_count(0)
    expect(page.locator(f'article[data-run-id="{run_id}"]')).to_contain_text("ten")
    uninstalled_reason = expect_action_unavailable(page, info, device, audio)

    page.screenshot(path=evidence / "history-after-uninstall.png")
    switch(page, EDITORIAL)
    home(page, "editorial", EDITORIAL)
    expect(workflows(page)).to_contain_text("转写采访")
    assert not errors, errors
    return {"spaces": spaces, "deviceTaskId": device["id"], "editorialTaskId": article["id"],
            "capabilityRunId": run_id, "rejectionAfterSpaceOptOut": disabled_reason,
            "rejectionAfterUninstall": uninstalled_reason, "browserErrors": errors}


def exercise(evidence):
    with journey["verification_sandbox"](evidence) as (browser, info, cleanup):
        with browser.new_context(viewport={"width": 1440, "height": 900}) as context:
            errors = []
            context.on("weberror", lambda e: errors.append(str(e.error)))
            context.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
            context.on("requestfailed", lambda r: errors.append(f"{r.method} {r.url}: {r.failure}"))
            context.on("response", lambda r: errors.append(f"{r.status} {r.url}") if r.status >= 400 else None)
            page = context.new_page()
            journey["visit"](page, info)
            try:
                result = verify(page, evidence, info, context, cleanup, errors)
            except Exception:
                for page in context.pages:
                    page.screenshot(path=evidence / "failure.png")
                raise

    tables = json.loads((evidence / "db-and-git-snapshot.json").read_text())["database"]["tables"]
    stored = {s["id"]: json.loads(s["data"]) for s in tables["workbench_spaces"]["rows"]}
    assert stored[result["spaces"][DEVICE]]["templateId"] == "device-lab"
    assert stored[result["spaces"][DEVICE]]["extensionIds"] == [EXTENSION]
    assert not stored[result["spaces"][EDITORIAL]].get("extensionIds")
    tasks = {t["id"]: t for t in tables["tasks"]["rows"]}
    assert tasks[result["deviceTaskId"]]["space_id"] == result["spaces"][DEVICE]
    assert tasks[result["editorialTaskId"]]["space_id"] == result["spaces"][EDITORIAL]
    run, = tables["capability_runs"]["rows"]
    assert (run["id"], run["task_id"], run["action_id"], run["status"]) == (
        result["capabilityRunId"], result["deviceTaskId"], ACTION, "succeeded")
    (evidence / "result.json").write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    evidence = (args.out or Path(tempfile.mkdtemp(prefix="conclave-presentation-"))).resolve()
    exercise(evidence)



if __name__ == "__main__":
    main()
