"""DAG and Council interactions against a Bridge with a verified fake-agent sandbox."""
from pathlib import Path
import json
from playwright.sync_api import expect
from studio_web import exercise_attention, watch_reads


def exercise_dag(page, args, sandbox, token, evidence):
    settle = watch_reads(page)
    headers = {"Authorization": "Bearer " + token}

    def api(path, data=None):
        url = args.bridge_url + "/api/" + path
        response = page.request.get(url, headers=headers) if data is None else page.request.post(url, headers=headers, data=data)
        assert response.ok, response.text()
        return response.json()

    parent = api("tasks", {"projectDir": sandbox["sampleRepo"], "title": "重构 Bridge 工作台视觉与交互", "agent": "claude"})["task"]
    route = "tasks/" + parent["id"]
    page.evaluate("id => {location.hash = 'dag/' + id}", parent["id"])
    expect(page.get_by_role("heading", name=parent["title"], exact=True)).to_be_visible()
    page.locator(".dag-template-menu > summary").click()
    page.get_by_label("DAG 模板").select_option("parallel-development")
    page.get_by_role("button", name="应用模板").click()
    nodes = page.locator(".react-flow__node")
    expect(nodes).to_have_count(4)
    graph = api(route + "/dag")
    plan, first, sibling, merge = graph["tasks"]
    editor = page.get_by_label("节点设置", exact=True)

    def node(task):
        return page.locator('.react-flow__node[data-id="' + task["id"] + '"]')

    def inspect(task):
        node(task).get_by_role("button", name=task["title"], exact=True).click()
        expect(editor.get_by_role("heading", name=task["title"], exact=True)).to_be_visible()

    def approve(task):
        expect(node(task)).to_contain_text("待验收", timeout=35000)
        inspect(task)
        editor.get_by_role("button", name="验收节点").click()
        expect(node(task)).to_contain_text("已完成")

    assert [t["title"] for t in graph["tasks"]] == ["Plan", "Implement A", "Implement B", "Integrate"]
    for task, title in zip(graph["tasks"], ["梳理交互与验收标准", "重写看板与双栏收件箱", "实现节点卡与检查器面板", "交叉审查与截图验收"]):
        inspect(task)
        editor.get_by_label("节点名称", exact=True).fill(title)
        with page.expect_response(lambda r: r.url.endswith("/tasks/" + task["id"]) and r.request.method == "PATCH") as edited:
            editor.get_by_role("button", name="保存节点", exact=True).click()
        assert edited.value.json()["task"]["title"] == title
        task["title"] = title
        expect(node(task).get_by_role("button", name=title, exact=True)).to_be_visible()
    inspect(plan)
    editor.get_by_role("button", name="Gate 放行").click()
    approve(plan)
    approve(first)
    approve(sibling)
    inspect(merge)
    assert len(api("tasks/" + merge["id"] + "/runs")["runs"]) == 0
    editor.get_by_role("button", name="Gate 放行").click()
    expect(node(merge)).to_contain_text("待验收", timeout=35000)
    before = len(api("tasks/" + sibling["id"] + "/runs")["runs"])
    editor.get_by_text("定向返工", exact=True).click()
    editor.get_by_label("返工节点").select_option(first["id"])
    editor.get_by_label("返工说明").fill("Verify the selected branch in Chromium")
    editor.get_by_role("button", name="开始返工").click()
    approve(first)
    inspect(merge)
    editor.get_by_role("button", name="Gate 放行").click()
    expect(node(merge)).to_contain_text("待验收", timeout=35000)
    after = len(api("tasks/" + sibling["id"] + "/runs")["runs"])
    assert before == after == 1
    with page.expect_response(lambda r: r.url.endswith("/tasks/" + first["id"]) and r.request.method == "PATCH"):
        page.get_by_role("button", name="自动排布").click()
    expect(page.get_by_role("button", name="自动排布")).to_be_enabled()
    arranged = api(route + "/dag")["tasks"]
    positions = {t["id"]: (t["layout_x"], t["layout_y"]) for t in arranged}
    assert positions[plan["id"]][0] < positions[first["id"]][0] < positions[merge["id"]][0]
    assert positions[first["id"]][0] == positions[sibling["id"]][0]
    assert positions[first["id"]][1] != positions[sibling["id"]][1]
    settle()
    page.reload()
    expect(nodes).to_have_count(4)
    assert positions == {t["id"]: (t["layout_x"], t["layout_y"]) for t in api(route + "/dag")["tasks"]}
    expect(node(first)).to_have_css("transform", f"matrix(1, 0, 0, 1, {int(positions[first['id']][0])}, {int(positions[first['id']][1])})")
    inspect(merge)
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.screenshot(path=str(args.out / "dag-selective-rework.png"))

    inspect(first)
    position = node(first).bounding_box()
    assert position
    x, y = position["x"] + 20, position["y"] + position["height"] - 10
    with page.expect_response(lambda r: r.url.endswith("/tasks/" + first["id"]) and r.request.method == "PATCH") as moved:
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + 40, y + 35, steps=12)
        page.mouse.up()
    assert moved.value.ok
    saved = moved.value.json()["task"]
    assert saved["layout_x"] != positions[first["id"]][0]
    settle()
    page.reload()
    expect(node(first)).to_be_visible()
    persisted = next(t for t in api(route + "/dag")["tasks"] if t["id"] == first["id"])
    assert (persisted["layout_x"], persisted["layout_y"]) == (saved["layout_x"], saved["layout_y"])
    page.get_by_role("button", name="子任务看板").click()
    expect(page.locator(".dag-board").get_by_role("button", name=f"Stage {first['stage']} {first['title']}", exact=True)).to_be_visible()
    page.get_by_role("button", name="DAG 画布").click()

    # Connect two independent backlog nodes without starting either.
    for title in ["Source", "Target"]:
        page.get_by_label("子任务名称").fill(title)
        with page.expect_response(lambda r: r.url.endswith("/api/tasks") and r.request.method == "POST") as created:
            page.get_by_role("button", name="添加节点").click()
        if title == "Source":
            source = created.value.json()["task"]
        else:
            target = created.value.json()["task"]
    page.locator(".react-flow__controls-fitview").click()
    src = node(source).locator(".react-flow__handle.source")
    dst = node(target).locator(".react-flow__handle.target")
    with page.expect_response(lambda r: r.url.endswith("/edges") and r.request.method == "POST") as connected:
        src.drag_to(dst)
    assert connected.value.ok
    assert any(e["from_id"] == source["id"] and e["to_id"] == target["id"] for e in api(route + "/dag")["edges"])
    inspect(target)
    editor.locator(".council-editor > summary").click()
    editor.get_by_role("button", name="添加成员").click()
    editor.get_by_role("button", name="添加成员").click()
    editor.get_by_label("成员 1", exact=True).select_option(json.dumps(["local", "claude"], separators=(",", ":")))
    editor.get_by_label("成员 2", exact=True).select_option(json.dumps(["local", "pi"], separators=(",", ":")))
    editor.get_by_role("button", name="拖动成员 1").drag_to(editor.locator(".council-editor li").nth(1))
    with page.expect_response(lambda r: r.url.endswith("/tasks/" + target["id"]) and r.request.method == "PATCH"):
        editor.get_by_role("button", name="保存 Council").click()
    config = next(t for t in api(route + "/dag")["tasks"] if t["id"] == target["id"])["council_config_json"]
    assert [m["agent"] for m in json.loads(config)["members"]] == ["pi","claude"]
    settle()
    page.reload()
    inspect(target)
    editor.locator(".council-editor > summary").click()
    expect(editor.get_by_label("成员 1", exact=True)).to_have_value('["local","pi"]')
    page.screenshot(path=str(args.out / "dag-council-reload.png"))
    page.locator(".dag-template-menu > summary").click()
    page.get_by_role("button", name="保存为模板").click()
    page.get_by_label("模板名", exact=True).fill("Browser delivery with Council")
    with page.expect_response(lambda r: r.url.endswith("/dag/templates") and r.request.method == "POST") as stored:
        page.get_by_role("button", name="保存模板", exact=True).click()
    definition = json.loads(stored.value.json()["template"]["definition_json"])
    assert len(definition["nodes"]) == 6 and len(definition["edges"]) == 1
    page.set_viewport_size({"width": 720, "height": 900})
    expect(editor).to_be_visible()
    expect(page.get_by_role("button", name="自动排布")).to_be_in_viewport()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.screenshot(path=str(args.out / "dag-narrow.png"))
    page.set_viewport_size({"width": 390, "height": 900})
    page.get_by_role("button", name="适应画布", exact=True).click()
    page.wait_for_function("""() => {
        const canvas = document.querySelector('.dag-canvas').getBoundingClientRect()
        return [...document.querySelectorAll('.react-flow__node')].every(element => {
            const rect = element.getBoundingClientRect()
            return rect.left >= canvas.left && rect.right <= canvas.right
        })
    }""")
    evidence["dag"] = {"parent": parent["id"], "siblingRunCountBefore": before, "siblingRunCountAfter": after,
                       "layout": [saved["layout_x"], saved["layout_y"]], "council": json.loads(config)}
    (args.out / "dag-browser-result.json").write_text(json.dumps(evidence["dag"], indent=2))


if __name__ == "__main__":
    import argparse
    import os
    from urllib.parse import urlsplit
    from playwright.sync_api import sync_playwright

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sandbox", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--bridge-url", required=True)
    args = parser.parse_args()
    assert urlsplit(args.bridge_url).hostname == "127.0.0.1"
    sandbox = json.loads(args.sandbox.read_text())
    token = os.environ["CONCLAVE_BRIDGE_TOKEN"]
    evidence = {"consoleErrors": [], "pageErrors": [], "requestFailures": [], "httpErrors": []}
    with sync_playwright() as pw:
        browser = pw.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 900})
        page.on("console", lambda msg: evidence["consoleErrors"].append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda error: evidence["pageErrors"].append(str(error)))
        page.on("requestfailed", lambda req: evidence["requestFailures"].append(req.url) if not (urlsplit(req.url).path == "/api/events" and req.failure == "net::ERR_ABORTED") else None)
        page.on("response", lambda res: evidence["httpErrors"].append([res.url, res.status]) if res.status >= 400 else None)
        try:
            page.goto(args.bridge_url)
            page.get_by_label("Bridge Token").fill(token)
            page.get_by_role("button", name="登录", exact=True).click()
            expect(page.get_by_label("Bridge Token")).to_be_hidden()
            exercise_dag(page, args, sandbox, token, evidence)
            exercise_attention(page, args, sandbox, token, evidence)
            for key in ["consoleErrors", "pageErrors", "requestFailures", "httpErrors"]:
                assert not evidence[key], evidence[key]
        except Exception:
            page.screenshot(path=str(args.out / "dag-failure.png"))
            raise
        finally:
            (args.out / "dag-browser-evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
            browser.close()
    print(f"DAG Chromium journey passed: {args.out / 'dag-browser-evidence.json'}")
