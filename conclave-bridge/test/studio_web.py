"""Shared-shell assertions on a real Bridge with an isolated provider approval."""

import json
import time
from urllib.parse import urlsplit
from pathlib import Path

from playwright.sync_api import expect


def watch_reads(page):
    """Wait for finite API requests and debounced SSE refreshes to finish before reloading."""
    inflight = set()
    last_activity = time.monotonic()

    def request_started(request):
        nonlocal last_activity
        path = urlsplit(request.url).path
        if path.startswith("/api/") and path != "/api/events":
            inflight.add(request)
            last_activity = time.monotonic()

    def request_ended(request):
        nonlocal last_activity
        if request in inflight:
            inflight.remove(request)
            last_activity = time.monotonic()

    page.on("request", request_started)
    page.on("requestfinished", request_ended)
    page.on("requestfailed", request_ended)

    def settle():
        started = time.monotonic()
        while inflight or time.monotonic() - max(started, last_activity) < 0.4:
            page.wait_for_timeout(25)
            assert time.monotonic() - started < 12, [r.url for r in inflight]

    return settle


def fits(page):
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), page.url


def exercise_studio(page, args, sandbox, headers, evidence, settle):
    def api(path, data, method="POST"):
        res = page.request.fetch(args.bridge_url + "/api/" + path, method=method, headers=headers, data=data)
        assert res.ok, res.text()
        return res.json()

    def add(title, **fields):
        return api("tasks", {"title": title, "projectDir": sandbox["sampleRepo"], **fields})["task"]

    root = page.locator("html")
    rail = page.get_by_role("complementary", name="侧边栏")
    expect(root).to_have_attribute("data-theme", "light")
    expect(root).to_have_css("color-scheme", "light")
    expect(rail).to_have_css("width", "220px")
    expect(page.locator(".topbar")).to_have_css("height", "52px")
    expect(page.get_by_role("region", name="待处理提醒")).to_have_count(0)
    for status in ["backlog", "todo"]:
        expect(page.locator(f'[data-status="{status}"]')).to_be_visible()
    fits(page)

    parent = add("交付项目工作区与协作看板", agent="pi", priority="medium")
    planned = add("补充 Fresh Resume 阈值切换测试", status="todo", agent="pi", priority="low")
    gate = add("核对发布前的工作树与依赖", parentId=parent["id"], status="todo", agent="claude", gateMode="manual")
    complete = add("统一侧边栏图标和状态颜色", agent="pi")
    api("tasks/" + complete["id"], {"status": "done"}, "PATCH")
    decision = add("重构 Bridge 工作台的任务路由", description="在隔离工作区检查分支与运行记录，然后继续交付。", agent="claude", priority="high", useWorktree=True)

    fixture = Path(sandbox["scratchDir"]) / "claude-config" / "reply.json"
    before = fixture.read_bytes() if fixture.exists() else None
    request_id = "studio-shell-approval"
    command = "git status --short --branch"
    try:
        fixture.write_text(json.dumps({"text": "Workspace verified.", "waitForRequest": request_id, "frames": [{
            "type": "control_request", "request_id": request_id,
            "request": {"subtype": "can_use_tool", "tool_name": "Bash", "input": {"command": command}, "tool_use_id": request_id}
        }]}))
        api("tasks/" + decision["id"] + "/dispatch", {})
        pulse = page.get_by_role("region", name="待处理提醒")
        expect(pulse).to_be_visible()
        page.get_by_role("button", name="收件箱", exact=True).click()
        approval = page.locator(f'article[data-task-id="{decision["id"]}"][data-kind=needs_approval]')
        approval.get_by_role("button").click()
        event_id = approval.get_attribute("data-event-id")
        detail = page.get_by_role("region", name="事件详情")
        expect(detail).to_contain_text(command)
        expect(detail.get_by_role("button", name="允许一次")).to_be_visible()
        page.screenshot(path=str(args.out / "split-inbox.png"))
        page.get_by_role("button", name="看板", exact=True).click()
        if pulse.get_attribute("data-event-id") != event_id:
            pulse.get_by_role("button", name="下一条提醒").click()
        expect(pulse).to_have_attribute("data-event-id", event_id)
        expect(pulse).to_contain_text(command)
        expect(pulse.get_by_role("button", name="本次会话允许")).to_be_visible()
        expect(pulse.get_by_role("button", name="拒绝")).to_be_visible()
        page.screenshot(path=str(args.out / "light-board-expanded.png"))
        page.get_by_role("button", name="收起侧边栏").click()
        expect(rail).to_have_css("width", "56px")
        settle()
        page.reload()
        expect(rail).to_have_css("width", "56px")
        expect(pulse).to_be_visible()
        if pulse.get_attribute("data-event-id") != event_id:
            pulse.get_by_role("button", name="下一条提醒").click()
        expect(pulse).to_have_attribute("data-event-id", event_id)
        fits(page)
        page.screenshot(path=str(args.out / "light-board-rail-pulse.png"))
        page.get_by_role("button", name="切换深色模式").click()
        expect(root).to_have_css("color-scheme", "dark")
        settle()
        page.reload()
        expect(root).to_have_attribute("data-theme", "dark")
        expect(page.locator("body")).to_have_css("background-color", "rgb(11, 13, 17)")
        expect(pulse).to_be_visible()
        page.screenshot(path=str(args.out / "dark-board.png"))
        page.get_by_role("button", name="切换浅色模式").click()
        page.keyboard.press("[")
        expect(rail).to_have_css("width", "220px")
        settle()
        page.reload()
        expect(rail).to_have_css("width", "220px")
        expect(root).to_have_attribute("data-theme", "light")
        page.set_viewport_size({"width": 720, "height": 900})
        expect(rail).to_have_css("width", "56px")
        page.get_by_role("button", name="看板筛选").click()
        expect(page.get_by_label("筛选状态")).to_be_visible()
        page.keyboard.press("Escape")
        fits(page)
        page.screenshot(path=str(args.out / "board-720.png"))
        page.set_viewport_size({"width": 1440, "height": 900})
        expect(rail).to_have_css("width", "220px")
        expect(pulse).to_be_visible()
        if pulse.get_attribute("data-event-id") != event_id:
            pulse.get_by_role("button", name="下一条提醒").click()
        with page.expect_response(lambda r: r.url.endswith(f"/inbox/{event_id}/respond")) as sent:
            pulse.get_by_role("button", name="允许一次").click()
        assert sent.value.ok and sent.value.json()["event"]["state"] == "archived"
        assert page.url.endswith("#board")
        expect(pulse.get_by_role("button", name="Gate 放行")).to_be_visible()
    finally:
        if before is None:
            fixture.unlink(missing_ok=True)
        else:
            fixture.write_bytes(before)

    with page.expect_response(lambda r: r.url.endswith('/' + gate['id'] + '/release')) as released:
        pulse.get_by_role("button", name="Gate 放行").click()
    assert released.value.ok, released.value.text()
    expect(pulse).to_have_count(0)
    expect(page.locator(f'[data-status=in_review] [data-task-id="{gate["id"]}"]')).to_be_visible()

    hide_empty = page.get_by_role("button", name="隐藏空列")
    hide_empty.click()
    expect(page.locator('[data-status="blocked"]')).to_have_count(0)
    hide_empty.click()
    expect(page.locator('[data-status="blocked"]')).to_be_visible()
    project_filter = rail.locator("button").filter(has_text=Path(sandbox["sampleRepo"]).name).first
    project_filter.click()
    expect(page.get_by_label("筛选项目")).to_have_value(sandbox["sampleRepo"])
    project_filter.click()
    expect(page.get_by_label("筛选项目")).to_have_value("")

    def open_task():
        page.locator(f'[data-task-id="{parent["id"]}"] .title').click()
        expect(page.get_by_role("dialog", name=parent["title"])).to_have_css("width", "368px")

    for target in ["#dag/" + parent["id"], "#inbox"]:
        open_task()
        page.evaluate("(hash) => {location.hash = hash}", target)
        expect(page.get_by_role("dialog")).to_have_count(0)
        expect(page.get_by_role("button", name="列表视图")).to_have_count(0)
        expect(page.get_by_role("button", name="新建任务")).to_have_count(0)
        fits(page)
        page.get_by_role("button", name="看板", exact=True).click()
    expect(page.get_by_role("button", name="新建任务")).to_be_visible()
    page.keyboard.press("c")
    expect(page.get_by_role("dialog", name="新建任务")).to_be_visible()
    page.evaluate("location.hash='vault'")
    expect(page.get_by_role("dialog")).to_have_count(0)
    expect(page.get_by_role("button", name="新建任务")).to_have_count(0)
    page.keyboard.press("c")
    expect(page.get_by_role("dialog", name="新建任务")).to_be_visible()
    page.keyboard.press("Escape")
    expect(page.get_by_role("dialog")).to_have_count(0)
    page.get_by_role("button", name="看板", exact=True).click()
    page.get_by_role("button", name="搜索任务", exact=True).click()
    search = page.get_by_role("dialog", name="搜索任务")
    search.get_by_role("searchbox").fill(planned["title"])
    search.get_by_role("button", name=planned["title"]).click()
    expect(page.get_by_role("dialog", name=planned["title"])).to_be_visible()
    page.keyboard.press("Escape")
    priority = page.get_by_label("筛选优先级")
    priority.select_option("high")
    hide_empty.click()
    expect(page.locator('section[data-status="todo"]')).to_have_count(0)
    intake = page.locator('button[data-status="todo"]')
    expect(intake).to_be_visible()
    reviewed = page.locator(f'[data-status=in_review] [data-task-id="{decision["id"]}"]')
    reviewed.drag_to(intake)
    expect(page.locator(f'section[data-status=todo] [data-task-id="{decision["id"]}"]')).to_be_visible()
    page.keyboard.press("z")
    expect(reviewed).to_be_visible()
    hide_empty.click()
    priority.select_option("")
    evidence["studio"] = {"approval": event_id, "approvedFrom": "board", "releasedGate": gate["id"],
                          "railWidths": [220, 56], "viewports": [1440, 720]}


def exercise_attention(page, args, sandbox, token, evidence):
    """Follow a question from the strip and retry a failed Council at its checkpoint."""
    def api(path, body, method="POST"):
        result = page.request.fetch(args.bridge_url + "/api/" + path, method=method,
                                    headers={"Authorization": "Bearer " + token}, data=body)
        assert result.ok, result.text()
        return result.json()

    def task(title, **fields):
        return api("tasks", {"title": title, "projectDir": sandbox["sampleRepo"], "agent": "claude", **fields})["task"]["id"]

    pulse = page.get_by_role("region", name="待处理提醒")
    def find_reminder(task_id, kind):
        page.get_by_role("button", name="收件箱", exact=True).click()
        row = page.locator(f'article[data-task-id="{task_id}"][data-kind="{kind}"]')
        expect(row).to_be_visible(timeout=30000)
        event_id = row.get_attribute("data-event-id")
        page.get_by_role("button", name="看板", exact=True).click()
        expect(pulse).to_be_visible()
        seen = set()
        while pulse.get_attribute("data-event-id") != event_id:
            current = pulse.get_attribute("data-event-id")
            assert current not in seen, f"{kind} is missing from the strip"
            seen.add(current)
            pulse.get_by_role("button", name="下一条提醒").click()
        return event_id

    fixture = Path(sandbox["scratchDir"]) / "claude-config" / "reply.json"
    before = fixture.read_bytes() if fixture.exists() else None
    question = "先检查哪项工作区设置？"
    rid = "studio-scope-question"
    try:
        fixture.write_text(json.dumps({"text": "已检查工作树。", "waitForRequest": rid, "frames": [{
            "type": "control_request", "request_id": rid, "request": {"subtype": "can_use_tool", "tool_name": "AskUserQuestion",
            "tool_use_id": rid, "input": {"questions": [{"question": question, "header": "工作区", "multiSelect": False,
            "options": [{"label": "分支", "description": "核对当前分支"}, {"label": "工作树", "description": "核对隔离目录"}]}]}}}]}))
        asked = task("确认工作区检查范围")
        api("tasks/" + asked + "/dispatch", {})
        question_id = find_reminder(asked, "needs_question")
        pulse.get_by_role("link", name="前往处理").click()
        detail = page.get_by_role("region", name="事件详情")
        expect(detail).to_have_attribute("data-focused-id", question_id)
        expect(detail.get_by_role("group", name=question)).to_be_visible()
        page.set_viewport_size({"width": 720, "height": 900})
        fits(page)
        page.screenshot(path=str(args.out / "inbox-question-720.png"))
        detail.get_by_role("radio", name="工作树 核对隔离目录").check()
        with page.expect_response(lambda r: r.url.endswith("/" + question_id + "/respond")) as submitted:
            detail.get_by_role("button", name="提交回答").click()
        assert submitted.value.ok and submitted.value.json()["event"]["state"] == "archived"
        fixture.write_text(json.dumps({"text": "已完成协作检查。"}))
        parent = task("复核运行记录与交付范围")
        members = [{"agent": "claude"}, {"agent": "pi", "nodeId": "sandbox-offline-node"}]
        child = task("核对两位成员的运行结果", parentId=parent, status="todo", councilConfig={"mode": "relay", "members": members})
        api("tasks/" + child + "/release", {})
        failed = find_reminder(child, "run_failed")
        api("tasks/" + child, {"councilConfig": {"mode": "relay", "members": [{"agent": "claude"}, {"agent": "pi"}]}}, "PATCH")
        with page.expect_response(lambda r: r.url.endswith("/" + failed + "/retry")) as retried:
            pulse.get_by_role("button", name="重试").click()
        assert retried.value.ok and retried.value.json()["event"]["state"] == "archived"
        expect(page.locator(f'[data-status=in_review] [data-task-id="{child}"]')).to_be_visible(timeout=30000)

        widths = {}
        for theme in ["light", "dark"]:
            if theme == "dark":
                page.get_by_role("button", name="切换深色模式").click()
            for width in [720, 1440]:
                page.set_viewport_size({"width": width, "height": 900})
                for route, name in [("board", "任务看板"), ("inbox", "收件箱"), ("stats", "Stats"), ("vault", "Vault"),
                                    ("autopilots", "自动任务"), ("dag/" + parent, "复核运行记录与交付范围")]:
                    page.evaluate("route => location.hash = route", route)
                    expect(page.get_by_role("heading", name=name, exact=True).first).to_be_visible()
                    if route.startswith("dag/"):
                        expect(page.locator(".react-flow__node")).to_have_count(1)
                    fits(page)
                    widths[f'{theme}/{width}/{route.split("/")[0]}'] = page.evaluate("document.documentElement.scrollWidth")
        evidence["attention"] = {"question": question_id, "retry": failed, "rootWidths": widths}
    finally:
        if before is None:
            fixture.unlink(missing_ok=True)
        else:
            fixture.write_bytes(before)
