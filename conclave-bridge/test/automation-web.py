"""Exercise the Bridge automation settings against an isolated fake-agent sandbox."""

import argparse
import json
import os
import time
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4

from playwright.sync_api import expect, sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sandbox", required=True, type=Path)
    parser.add_argument("--bridge-url", required=True)
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    assert urlparse(args.bridge_url).hostname == "127.0.0.1"
    box = json.loads(args.sandbox.read_text())
    assert Path(box["sampleRepo"]).resolve().is_relative_to(Path(box["scratchDir"]).resolve())
    token = os.environ["CONCLAVE_BRIDGE_TOKEN"]
    headers = {"Authorization": "Bearer " + token}
    evidence = {"consoleErrors": [], "pageErrors": [], "httpErrors": [], "requestErrors": []}
    tag = uuid4().hex[:8]
    name = "Browser automation " + tag
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        inflight = set()
        def started(request):
            if not request.url.endswith('/api/events'):
                inflight.add(request)
        page.on("request", started)
        page.on("requestfinished", lambda request: inflight.discard(request))
        page.on("requestfailed", lambda request: inflight.discard(request))
        page.on("console", lambda msg: evidence["consoleErrors"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda err: evidence["pageErrors"].append(str(err)))
        page.on("response", lambda res: evidence["httpErrors"].append([res.url, res.status]) if res.status >= 400 else None)
        page.on("requestfailed", lambda req: evidence["requestErrors"].append([req.url, req.failure])
                if not (req.url.endswith("/api/events") and req.failure == "net::ERR_ABORTED") else None)
        try:
            project_list = page.request.get(args.bridge_url + "/api/projects", headers=headers).json()["projects"]
            project = next((p for p in project_list if p["project_dir"] == box["sampleRepo"]), None)
            if not project:
                res = page.request.post(args.bridge_url + "/api/projects", headers=headers,
                                        data={"name": "Tracked sandbox", "projectDir": box["sampleRepo"]})
                assert res.ok, res.text()
                project = res.json()["project"]
            page.goto(args.bridge_url + "/#autopilots")
            page.get_by_label("Bridge Token").fill(token)
            page.get_by_role("button", name="登录", exact=True).click()
            page.get_by_role("button", name="新建自动任务").click()
            form = page.get_by_role("form", name="创建自动任务")
            form.get_by_label("名称").fill(name)
            form.get_by_label("项目目录").select_option(box["sampleRepo"])
            form.get_by_label("Cron 表达式").fill("0 0 31 2 *")
            form.get_by_label("模式", exact=True).select_option("run_only")
            form.get_by_label("Agent", exact=True).select_option("claude")
            form.get_by_label("任务说明").fill("Read the isolated sandbox project.")
            form.get_by_role("button", name="保存自动任务").click()
            row = page.get_by_role("region", name=name, exact=True)
            expect(row).to_be_visible()
            row.get_by_role("button", name="立即试跑").click()
            expect(page.get_by_role("status").filter(has_text=name + " 已派活")).to_be_visible(timeout=15000)
            row.get_by_role("checkbox").click()
            expect(row.get_by_role("checkbox")).not_to_be_checked()
            track = page.get_by_role("checkbox", name="跟踪 " + project["name"], exact=True)
            if not track.is_checked():
                track.click()
            expect(track).to_be_checked()
            # F5 closes the SSE connection. Let fetches from the last mutation finish first.
            last_busy = time.monotonic()
            deadline = last_busy + 10
            while time.monotonic() - last_busy < 0.4:
                page.wait_for_timeout(25)
                if inflight:
                    last_busy = time.monotonic()
                assert last_busy < deadline, [r.url for r in inflight]
            page.reload()
            expect(row.get_by_role("checkbox")).not_to_be_checked()
            expect(track).to_be_checked()
            page.screenshot(path=str(args.out / "autopilot-after-reload.png"))
            row.get_by_role("button", name="编辑", exact=True).click()
            editor = page.get_by_role("form", name="编辑自动任务")
            expect(editor.get_by_label("名称")).to_have_value(name)
            expect(editor.get_by_label("Cron 表达式")).to_have_value("0 0 31 2 *")
            page.set_viewport_size({"width": 720, "height": 900})
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.screenshot(path=str(args.out / "autopilot-editor-720.png"))
            editor.get_by_role("button", name="取消", exact=True).click()
            page.set_viewport_size({"width": 1440, "height": 900})
            alarm_id = json.loads((args.out / "automation-result.json").read_text())["inboxAlarm"]
            page.get_by_role("navigation").get_by_role("button", name="收件箱").click()
            alarm = page.locator(f'article[data-event-id="{alarm_id}"]')
            expect(alarm).to_contain_text("自动任务因连续失败已停用")
            alarm.click()
            detail = page.get_by_role("region", name="事件详情")
            expect(detail).to_have_attribute("data-focused-id", alarm_id)
            expect(detail).to_contain_text("missing.md")
            detail.get_by_role("link", name="打开自动任务").click()
            expect(page.get_by_role("heading", name="自动任务", exact=True)).to_be_visible()
            pulse = page.get_by_role("region", name="待处理提醒")
            expect(pulse).to_be_visible()
            seen = set()
            while pulse.get_attribute("data-event-id") != alarm_id:
                current = pulse.get_attribute("data-event-id")
                assert current not in seen, "Disabled job is missing from the attention strip"
                seen.add(current)
                pulse.get_by_role("button", name="下一条提醒").click()
            pulse.get_by_role("link", name="前往处理").click()
            expect(detail).to_have_attribute("data-focused-id", alarm_id)
            expect(detail.get_by_role("link", name="打开自动任务")).to_be_visible()
            evidence["persistedJob"] = name
            evidence["trackedProject"] = project["id"]
            for key in ["consoleErrors", "pageErrors", "httpErrors", "requestErrors"]:
                assert not evidence[key], evidence[key]
        except Exception:
            page.screenshot(path=str(args.out / "autopilot-failure.png"))
            raise
        finally:
            browser.close()
            (args.out / "automation-browser-result.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
