"""DAG and Council interactions against a Bridge with a verified fake-agent sandbox."""
from pathlib import Path
import json
from playwright.sync_api import expect


def exercise_dag(page, args, sandbox, token, evidence):
    headers = {"Authorization": "Bearer " + token}

    def api(path, data=None):
        url = args.bridge_url + "/api/" + path
        response = page.request.get(url, headers=headers) if data is None else page.request.post(url, headers=headers, data=data)
        assert response.ok, response.text()
        return response.json()

    parent = api("tasks", {"projectDir": sandbox["sampleRepo"], "title": "Browser DAG", "agent": "claude"})["task"]
    route = "tasks/" + parent["id"]
    page.goto(args.bridge_url + "/#dag/" + parent["id"])
    expect(page.get_by_role("heading", name="Browser DAG", exact=True)).to_be_visible()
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
        expect(node(task)).to_contain_text("In review", timeout=35000)
        inspect(task)
        editor.get_by_role("button", name="验收节点").click()
        expect(node(task)).to_contain_text("Done")

    inspect(plan)
    editor.get_by_role("button", name="Gate 放行").click()
    approve(plan)
    approve(first)
    approve(sibling)
    inspect(merge)
    assert len(api("tasks/" + merge["id"] + "/runs")["runs"]) == 0
    editor.get_by_role("button", name="Gate 放行").click()
    expect(node(merge)).to_contain_text("In review", timeout=35000)
    before = len(api("tasks/" + sibling["id"] + "/runs")["runs"])
    editor.get_by_text("定向返工", exact=True).click()
    editor.get_by_label("返工节点").select_option(first["id"])
    editor.get_by_label("返工说明").fill("Verify the selected branch in Chromium")
    editor.get_by_role("button", name="开始返工").click()
    approve(first)
    inspect(merge)
    editor.get_by_role("button", name="Gate 放行").click()
    expect(node(merge)).to_contain_text("In review", timeout=35000)
    after = len(api("tasks/" + sibling["id"] + "/runs")["runs"])
    assert before == after == 1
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
    assert saved["layout_x"] != first["layout_x"]
    page.reload()
    expect(node(first)).to_be_visible()
    persisted = next(t for t in api(route + "/dag")["tasks"] if t["id"] == first["id"])
    assert (persisted["layout_x"], persisted["layout_y"]) == (saved["layout_x"], saved["layout_y"])
    page.get_by_role("button", name="子任务看板").click()
    expect(page.locator(".dag-board").get_by_role("button", name="Implement A")).to_be_visible()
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
    editor.get_by_text("Council 成员", exact=True).click()
    editor.get_by_role("button", name="添加成员").click()
    editor.get_by_role("button", name="添加成员").click()
    editor.get_by_label("成员 1", exact=True).select_option(json.dumps(["local", "claude"], separators=(",", ":")))
    editor.get_by_label("成员 2", exact=True).select_option(json.dumps(["local", "pi"], separators=(",", ":")))
    editor.get_by_role("button", name="拖动成员 1").drag_to(editor.locator(".council-editor li").nth(1))
    with page.expect_response(lambda r: r.url.endswith("/tasks/" + target["id"]) and r.request.method == "PATCH"):
        editor.get_by_role("button", name="保存 Council").click()
    config = next(t for t in api(route + "/dag")["tasks"] if t["id"] == target["id"])["council_config_json"]
    assert [m["agent"] for m in json.loads(config)["members"]] == ["pi","claude"]
    page.reload()
    inspect(target)
    editor.get_by_text("Council 成员", exact=True).click()
    expect(editor.get_by_label("成员 1", exact=True)).to_have_value('["local","pi"]')
    page.screenshot(path=str(args.out / "dag-council-reload.png"))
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
        page = browser.new_page(viewport={"width": 1540, "height": 960})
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
            for key in ["consoleErrors", "pageErrors", "requestFailures", "httpErrors"]:
                assert not evidence[key], evidence[key]
        except Exception:
            page.screenshot(path=str(args.out / "dag-failure.png"))
            raise
        finally:
            (args.out / "dag-browser-evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2))
            browser.close()
    print(f"DAG Chromium journey passed: {args.out / 'dag-browser-evidence.json'}")
