"""Drive the browser against a Bridge connected to a verify-conclave sandbox."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import time
from urllib.parse import urlsplit
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright
from studio_web import exercise_studio, watch_reads


RPC_SCRIPT = """
import { readFileSync } from 'node:fs'
const { endpoint, method, params } = JSON.parse(readFileSync(0, 'utf8'))
const socket = new WebSocket(endpoint)
try {
  const result = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Core RPC timed out')), 15000)
    socket.addEventListener('open', () => {
      socket.send(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }))
    }, { once: true })
    socket.addEventListener('message', ({ data }) => {
      const frame = JSON.parse(data)
      if (frame.id !== 1) return
      clearTimeout(timeout)
      if (frame.error) reject(new Error(JSON.stringify(frame.error)))
      else resolve(frame.result)
    })
    socket.addEventListener('error', () => {
      clearTimeout(timeout)
      reject(new Error('Could not open the sandbox Core RPC endpoint'))
    }, { once: true })
  })
  process.stdout.write(JSON.stringify(result))
} finally {
  socket.close()
}
"""


def core_rpc(sandbox, method, params):
    result = subprocess.run(
        ["node", "--input-type=module", "-e", RPC_SCRIPT],
        input=json.dumps({"endpoint": sandbox["wsUrl"], "method": method, "params": params}),
        capture_output=True,
        text=True,
        check=True,
        timeout=20,
    )
    return json.loads(result.stdout)


def wait_for_index(sandbox, line_id, work_count):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        index = core_rpc(sandbox, "lines.index", {"id": line_id})
        if index["workCount"] >= work_count:
            return index
        time.sleep(0.25)
    raise AssertionError(f"Core did not record {work_count} completed work item(s)")


def task_state(page, args, headers, task_id):
    response = page.request.get(f"{args.bridge_url}/api/tasks", headers=headers)
    assert response.ok, response.text()
    return next(task for task in response.json()["tasks"] if task["id"] == task_id)


def exercise(page, args, sandbox, token, evidence):
    out = args.out
    headers = {"Authorization": f"Bearer {token}"}
    title = "Browser worktree " + uuid4().hex[:8]
    project = sandbox["sampleRepo"]
    fixture = Path(sandbox["scratchDir"]) / "claude-config" / "reply.json"
    settle = watch_reads(page)
    page.goto(args.bridge_url)
    expect(page.get_by_label("Bridge Token")).to_be_focused()
    page.screenshot(path=str(out / "login.png"))
    page.get_by_label("Bridge Token").fill(token)
    with page.expect_response(lambda res: res.url.endswith("/api/conclave/agents")) as metadata:
        page.get_by_role("button", name="登录", exact=True).click()
    assert any(a["id"] == args.agent for a in metadata.value.json()["agents"])
    exercise_studio(page, args, sandbox, headers, evidence, settle)
    page.keyboard.press("c")
    create = page.get_by_role("dialog", name="新建任务")
    create.get_by_label("标题", exact=True).fill(title)
    create.get_by_label("描述", exact=True).fill("Confirm worktree routing in Chromium.")
    page.screenshot(path=str(out / "task-form.png"))
    page.once("dialog", lambda dialog: dialog.accept(project))
    create.get_by_label("项目目录").select_option("__browse__")
    expect(create.get_by_label("项目目录")).to_have_value(project)
    create.get_by_label("Agent", exact=True).select_option(args.agent)
    create.get_by_label("优先级").select_option("high")
    with page.expect_response(lambda r: r.url.endswith("/api/tasks") and r.request.method == "POST") as result:
        create.get_by_role("button", name="创建任务").click()
    task_id = result.value.json()["task"]["id"]
    detail = page.get_by_role("dialog", name=title, exact=True)
    detail.get_by_role("button", name="编辑", exact=True).click()
    detail.get_by_label("独立 Worktree").check()
    detail.get_by_role("button", name="保存设置").click()
    expect(detail.locator('[data-property="node"]')).to_have_attribute("title", "local")
    expect(detail.locator('[data-property="agent"]')).to_have_text("claude · 默认模型")
    expect(detail.locator('[data-property="branch"]')).to_contain_text("独立 Worktree")
    detail.get_by_role("button", name="关闭").click()
    card = page.locator(f'[data-task-id="{task_id}"]')
    card.drag_to(page.locator('[data-status="todo"]'))
    expect(page.locator('[data-status=todo]').get_by_role("button",name=title)).to_be_visible()
    page.keyboard.press("z")
    expect(page.locator('[data-status=backlog]').get_by_role("button",name=title)).to_be_visible()
    page.get_by_role("button",name="列表视图").click()
    page.get_by_label("筛选优先级").select_option("high")
    page.get_by_role("button",name=title,exact=True).click()
    with page.expect_response(lambda r:r.url.endswith("/dispatch")) as dispatched:
        detail.get_by_role("button",name="派活").click()
    line_id = dispatched.value.json()["lineId"]
    expect(detail.get_by_role("link", name="在 Conclave 中打开")).to_have_attribute("href", metadata.value.json()["conclaveUrl"]+"#/line/"+line_id)
    expect(detail.get_by_text("待验收", exact=True)).to_be_visible()
    expect(detail.locator("#detail-summary")).to_contain_text("Work 1")
    page.screenshot(path=str(out / "review-drawer.png"))
    detail.get_by_role("button",name="关闭").click()
    page.get_by_role("button",name="收件箱",exact=False).first.click()
    event = page.locator(f'article[data-task-id="{task_id}"]').first
    expect(event).to_be_visible()
    settle()
    page.reload()
    expect(page.get_by_label("Bridge Token")).to_be_hidden()
    expect(event).to_be_visible()
    page.keyboard.press("j")
    page.keyboard.press("k")
    page.keyboard.press("u")
    expect(event.locator(".unread")).to_have_count(0)
    page.keyboard.press("h")
    expect(event).to_have_count(0)
    page.get_by_role("button",name="Snoozed",exact=True).click()
    expect(event).to_be_visible()
    page.screenshot(path=str(out / "snoozed.png"))
    page.get_by_role("button",name="Inbox",exact=True).click()
    expect(event).to_be_visible(timeout=65000)
    page.keyboard.press("e")
    expect(event).to_have_count(0)
    page.keyboard.press("z")
    expect(event).to_be_visible()
    event.get_by_role("checkbox").check()
    page.get_by_role("button",name="批量归档").click()
    page.get_by_role("button",name="Archived",exact=True).click()
    expect(event).to_be_visible()
    page.screenshot(path=str(out / "archived-inbox.png"))
    event.get_by_role("button",name=title,exact=True).click()
    page.get_by_role("region", name="事件详情").get_by_role("button",name="查看摘要与审查").click()
    detail.get_by_label("修改意见").fill("Review fixes from the browser")
    detail.get_by_role("button",name="发送反馈").click()
    wait_for_index(sandbox,line_id,2)
    expect(detail.get_by_role("button",name="验收完成")).to_be_visible()
    detail.get_by_role("button",name="验收完成").click()
    expect(detail.get_by_text("已完成",exact=True)).to_be_visible()
    detail.get_by_role("button",name="归档",exact=True).click()
    expect(detail.get_by_text("已归档",exact=True)).to_be_visible()
    detail.get_by_role("button",name="关闭").click()
    page.get_by_role("button",name="看板",exact=True).click()
    page.get_by_label("筛选状态").select_option("archived")
    page.screenshot(path=str(out / "archived-board.png"))
    evidence["archived"] = task_state(page,args,headers,task_id)
    assert evidence["archived"]["status"] == "archived"
    fixture.write_text(json.dumps({"text":json.dumps({"title":"Generated card","description":"Preserved brief."})}))
    page.get_by_role("button",name="新建任务").click()
    create.get_by_role("button",name="一句话建卡").click()
    create.get_by_label("任务要求").fill("Draft a test task")
    create.get_by_label("Agent",exact=True).select_option(args.agent)
    with page.expect_response(lambda r:r.url.endswith("/create-with-agent"),timeout=65000) as generated:
        create.get_by_role("button",name="创建任务").click()
    assert generated.value.ok, generated.value.text()
    expect(page.get_by_role("dialog",name="Generated card")).to_be_visible()
    evidence["generated"] = generated.value.json()["task"]
    page.get_by_role("button",name="关闭",exact=True).click()
    page.get_by_role("button",name="收件箱",exact=False).first.click()
    page.get_by_role("button",name="Inbox",exact=True).click()
    expect(page.get_by_role("button",name="Generated card",exact=True).first).to_be_visible()
    page.screenshot(path=str(out / "generated-inbox.png"))
    page.get_by_role("button", name="切换深色模式").click()
    page.screenshot(path=str(out / "dark-inbox.png"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sandbox", required=True, type=Path)
    parser.add_argument("--bridge-url", required=True)
    parser.add_argument("--out", required=True, type=Path)
    parser.add_argument("--agent", default="claude")
    parser.add_argument("--token-env", default="CONCLAVE_BRIDGE_TOKEN")
    args = parser.parse_args()
    args.bridge_url = args.bridge_url.rstrip("/")
    sandbox = json.loads(args.sandbox.read_text())
    assert urlsplit(args.bridge_url).hostname == "127.0.0.1", "Expected a loopback Bridge"
    if not os.environ.get(args.token_env):
        parser.error(f"Set {args.token_env} to the sandbox Bridge token")
    args.out.mkdir(parents=True, exist_ok=True)
    evidence = {"consoleErrors": [], "pageErrors": [], "requestFailures": [], "httpErrors": []}
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900}, color_scheme="dark")
        page.on("console", lambda msg: evidence["consoleErrors"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda error: evidence["pageErrors"].append(str(error)))
        page.on("requestfailed", lambda request: evidence["requestFailures"].append({"url": request.url, "reason": request.failure}) if not (urlsplit(request.url).path == "/api/events" and request.failure == "net::ERR_ABORTED") else None)
        page.on("response", lambda res: evidence["httpErrors"].append({"url": res.url, "status": res.status}) if res.status >= 400 else None)
        expect.set_options(timeout=15000)
        page.set_default_timeout(15000)
        try:
            exercise(page, args, sandbox, os.environ[args.token_env], evidence)
            for key in ["consoleErrors", "pageErrors", "requestFailures", "httpErrors"]:
                assert not evidence[key], evidence[key]
        except Exception:
            page.screenshot(path=str(args.out / "failure.png"))
            raise
        finally:
            (args.out / "browser-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n")
            browser.close()
    print(f"Bridge board Chromium journey passed: {args.out / 'browser-result.json'}")


if __name__ == "__main__":
    main()
