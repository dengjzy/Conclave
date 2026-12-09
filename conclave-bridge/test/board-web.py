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


def send_exit(page, args, headers, line, index):
    workspace = Path(line["workspacePath"]).resolve()
    commit = subprocess.check_output(["git", "-C", str(workspace), "rev-parse", "HEAD"], text=True).strip()
    index_path = Path(index["indexPath"]).resolve().relative_to(workspace).as_posix()
    output_path = Path(index["outputsDir"]).resolve().relative_to(workspace).as_posix()
    payload = {
        "event": "line.exit",
        "timestamp": time.time_ns() // 1_000_000,
        "lineId": line["id"],
        "origin": line["origin"],
        "location": {
            "nodeId": line.get("nodeId") or "local",
            "dir": str(workspace),
            "branch": None,
            "commits": {"from": commit, "to": commit, "count": 0},
        },
        "artifacts": {"lineIndex": index_path, "outputsDir": output_path},
    }
    response = page.request.post(f"{args.bridge_url}/hooks/conclave/exit", headers=headers, data=payload)
    assert response.ok, response.text()
    return {"status": response.status, "payload": payload, "receipt": response.json()}


def exercise(page, args, sandbox, token, evidence):
    out = args.out
    headers = {"Authorization": f"Bearer {token}"}
    project = Path(sandbox["sampleRepo"]).resolve()
    title = "Verify bridge board " + uuid4().hex[:8]
    description = "Confirm the task board can send this brief to the sandbox Agent."
    note = "Check the sandbox task once more."

    page.goto(args.bridge_url)
    expect(page.get_by_label("Bridge Token")).to_be_visible()
    page.get_by_label("Bridge Token").fill(token)
    with page.expect_response(lambda res: res.url.endswith("/api/conclave/agents")) as metadata:
        page.get_by_role("button", name="登录", exact=True).click()
    assert metadata.value.ok
    catalog = metadata.value.json()
    project_option = next((path for path in catalog["workspaceRoots"] if Path(path).resolve() == project), None)
    assert project_option, catalog["workspaceRoots"]
    assert any(agent["id"] == args.agent for agent in catalog["agents"]), catalog["agents"]
    evidence["catalog"] = {"nodes": catalog["nodes"], "agents": catalog["agents"]}

    page.get_by_role("button", name="新建任务", exact=True).click()
    create = page.get_by_role("dialog", name="新建任务")
    create.get_by_label("标题", exact=True).fill(title)
    create.get_by_label("描述", exact=True).fill(description)
    create.get_by_label("项目目录", exact=True).select_option(project_option)
    create.get_by_label("节点", exact=True).select_option("local")
    create.get_by_label("Agent", exact=True).select_option(args.agent)
    create.get_by_label("权限模式", exact=True).select_option("ask")
    create.get_by_label("优先级", exact=True).select_option("high")
    page.screenshot(path=str(out / "new-task.png"))
    with page.expect_response(lambda res: res.url.endswith("/api/tasks") and res.request.method == "POST") as created:
        create.get_by_role("button", name="创建任务", exact=True).click()
    assert created.value.status == 201, created.value.text()
    task = created.value.json()["task"]
    task_id = task["id"]
    evidence["created"] = task
    detail = page.get_by_role("dialog", name=title)
    expect(detail.get_by_text("Backlog", exact=True)).to_be_visible()
    detail.get_by_role("button", name="移至 Todo", exact=True).click()
    expect(detail.get_by_text("Todo", exact=True)).to_be_visible()
    with page.expect_response(lambda res: res.url.endswith("/dispatch")) as dispatched:
        detail.get_by_role("button", name="派活", exact=True).click()
    assert dispatched.value.ok, dispatched.value.text()
    line_id = dispatched.value.json()["lineId"]
    evidence["dispatched"] = dispatched.value.json()
    link = detail.get_by_role("link", name="在 Conclave 中打开", exact=True)
    expect(link).to_have_attribute("href", f"{catalog['conclaveUrl']}#/line/{line_id}")
    page.screenshot(path=str(out / "dispatched-drawer.png"))
    detail.get_by_role("button", name="关闭", exact=True).click()
    page.locator('[data-status="in_progress"]').get_by_role("button", name=title, exact=True).wait_for()
    page.screenshot(path=str(out / "in-progress-board.png"))

    entry = project / ".conclave" / "inbox" / f"task-{task_id}.md"
    entry_content = entry.read_text()
    assert title in entry_content and description in entry_content
    evidence["entry"] = {"path": str(entry), "content": entry_content}
    line = core_rpc(sandbox, "conversations.get", {"id": line_id})
    assert line["origin"]["externalId"] == f"bridge:task:{task_id}", line["origin"]
    evidence["line"] = {key: line[key] for key in ["id", "title", "origin", "workspacePath", "agent"]}
    index = wait_for_index(sandbox, line_id, 1)
    evidence["exit"] = send_exit(page, args, headers, line, index)
    page.locator('[data-status="in_review"]').get_by_role("button", name=title, exact=True).wait_for()
    commit = evidence["exit"]["payload"]["location"]["commits"]["to"]
    summary_path = evidence["exit"]["payload"]["artifacts"]["lineIndex"]
    review = page.locator(f'[data-status="in_review"] [data-task-id="{task_id}"]')
    expect(review.get_by_text(commit[:7], exact=True)).to_be_visible()
    expect(review.get_by_text(summary_path, exact=True)).to_be_visible()
    page.screenshot(path=str(out / "in-review-board.png"))

    page.get_by_role("button", name="待我处理").click()
    inbox = page.locator("#inbox-view")
    inbox_card = inbox.locator(f'[data-task-id="{task_id}"]')
    inbox_card.get_by_role("button", name=title, exact=True).wait_for()
    page.reload()
    expect(page.get_by_label("Bridge Token")).to_be_hidden()
    expect(inbox_card.get_by_role("button", name=title, exact=True)).to_be_visible()
    expect(inbox_card.get_by_text(summary_path, exact=True)).to_be_visible()
    evidence["reloaded"] = task_state(page, args, headers, task_id)
    assert evidence["reloaded"]["status"] == "in_review"
    assert evidence["reloaded"]["last_commit"] == commit
    assert evidence["reloaded"]["summary_path"] == summary_path
    page.screenshot(path=str(out / "review-inbox-after-reload.png"))
    inbox_card.get_by_role("button", name=title, exact=True).click()
    expect(detail.locator("#detail-summary pre")).to_contain_text("## Work 1")
    expect(detail.get_by_text(commit, exact=True)).to_be_visible()
    page.screenshot(path=str(out / "review-drawer.png"))
    detail.get_by_role("button", name="关闭", exact=True).click()

    inbox_card.get_by_role("button", name="打回", exact=True).click()
    feedback = page.get_by_role("dialog", name="打回修改")
    feedback.get_by_label("修改意见", exact=True).fill(note)
    page.screenshot(path=str(out / "feedback.png"))
    with page.expect_response(lambda res: res.url.endswith("/feedback"), timeout=45000) as sent:
        feedback.get_by_role("button", name="发送反馈", exact=True).click()
    assert sent.value.ok, sent.value.text()
    evidence["feedback"] = sent.value.json()["task"]
    assert evidence["feedback"]["status"] == "in_progress"
    assert evidence["feedback"]["feedback"] == note
    expect(inbox_card).to_have_count(0)
    index = wait_for_index(sandbox, line_id, 2)
    assert note in index["content"], index["content"]
    (out / "core-line-index.md").write_text(index["content"])
    evidence["secondExit"] = send_exit(page, args, headers, line, index)
    inbox_card.get_by_role("button", name=title, exact=True).wait_for()
    inbox_card.get_by_role("button", name=title, exact=True).click()
    with page.expect_response(lambda res: res.url.endswith("/approve")) as approved:
        detail.get_by_role("button", name="验收完成", exact=True).click()
    assert approved.value.ok, approved.value.text()
    evidence["approved"] = approved.value.json()["task"]
    expect(detail.get_by_text("Done", exact=True)).to_be_visible()
    detail.get_by_role("button", name="关闭", exact=True).click()
    page.get_by_role("button", name="看板", exact=True).click()
    done = page.locator('[data-status="done"]').get_by_role("button", name=title, exact=True)
    expect(done).to_be_visible()
    page.screenshot(path=str(out / "done-board.png"))
    page.emulate_media(color_scheme="dark")
    page.screenshot(path=str(out / "done-board-dark.png"))
    done.click()
    detail.get_by_role("button", name="归档", exact=True).click()
    expect(detail.get_by_text("Archived", exact=True)).to_be_visible()
    detail.get_by_role("button", name="关闭", exact=True).click()
    expect(done).to_have_count(0)
    page.get_by_label("筛选状态", exact=True).select_option("archived")
    expect(page.locator('[data-status="archived"]').get_by_role("button", name=title, exact=True)).to_be_visible()
    evidence["archived"] = task_state(page, args, headers, task_id)
    assert evidence["archived"]["status"] == "archived"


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
        page = browser.new_page(viewport={"width": 1440, "height": 900}, color_scheme="light")
        page.on("console", lambda msg: evidence["consoleErrors"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda error: evidence["pageErrors"].append(str(error)))
        page.on("requestfailed", lambda request: evidence["requestFailures"].append({"url": request.url, "reason": request.failure}))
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
