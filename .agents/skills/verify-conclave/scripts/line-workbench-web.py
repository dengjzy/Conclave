"""Exercise Lines, Branch Map, and the bridge inspector against a real Core."""
import argparse
import json
import re
from pathlib import Path
import subprocess
import sys

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).with_name("sandbox.mjs")
PRIMARY = "Meta" if sys.platform == "darwin" else "Control"


def sandbox(*args):
    return subprocess.check_output(["node", str(SANDBOX), *map(str, args)], text=True)


def rpc(page, info, method, params=None):
    return page.evaluate("""([url, method, params]) => new Promise((resolve, reject) => {
      const socket = new WebSocket(url)
      socket.onerror = () => reject(new Error(`${method} failed to connect`))
      socket.onopen = () => socket.send(JSON.stringify({jsonrpc: '2.0', id: 1, method, params}))
      socket.onmessage = ({data}) => {
        const {id, error, result} = JSON.parse(data)
        if (id !== 1) return
        socket.close()
        if (error) reject(new Error(`${method}: ${JSON.stringify(error)}`))
        else resolve(result)
      }
    })""", [info["wsUrl"], method, params or {}])


def drive(page, info, out):
    repo = info["sampleRepo"]
    feature = Path(info["scratchDir"]) / "feature-tree"
    subprocess.run(["git", "-C", repo, "worktree", "add", "-b", "review/topic", str(feature)], check=True, capture_output=True)
    Path(info["home"], "exits.json").write_text(json.dumps({"actions": [{
        "id": "proof", "label": "Print Line ID", "kind": "command",
        "command": ["node", "-e", "let s=''; process.stdin.on('data', x=>s+=x); process.stdin.on('end', ()=>console.log(JSON.parse(s).lineId))"]
    }]}))
    page.goto(info["url"])
    nav = page.get_by_role("navigation", name="Workbench navigation")
    expect(nav.get_by_role("button")).to_have_count(3)
    expect(nav.get_by_text("Lines", exact=True)).to_have_attribute("aria-current", "page")
    page.keyboard.press(f"{PRIMARY}+n")
    expect(page.get_by_role("textbox", name="First message")).to_be_visible()
    page.get_by_test_id("open-settings").click()
    page.get_by_test_id("settings-agents").click()
    compat = next(check for check in rpc(page, info, "system.environment")["checks"] if check["tool"] == "claude")["compatibility"]
    assert compat["state"] == "newer-unverified"
    badge = page.get_by_text(f'Newer unverified · verified v{compat["verifiedVersion"]}', exact=True)
    expect(badge).to_be_visible()
    expect(badge).to_have_attribute("title", re.compile("pnpm agent:compat"))
    page.screenshot(path=out / "agent-compatibility.png")
    page.get_by_test_id("open-settings").click()
    origin = {"source": "bridge://fixture/issues/42", "externalId": "fixture:42", "url": "https://example.com/issues/42"}
    main_line = rpc(page, info, "lines.create", {"dir": repo, "title": "Imported Main", "origin": origin,
        "agent": "claude", "autoStart": True, "prompt": "Summarize the sample."})["conversation"]
    caller = {"source": "conclave://line", "externalId": main_line["id"], "label": "Original caller title", "nodeId": "local"}
    topic = rpc(page, info, "lines.create", {"dir": str(feature), "title": "Topic Line", "agent": "claude",
        "origin": caller, "prompt": "Unsent topic note"})["conversation"]
    off_main = rpc(page, info, "conversations.create", {"agent": "claude", "projectPaths": [], "deferStart": True})
    rpc(page, info, "conversations.rename", {"id": off_main["id"], "title": "Research Line"})
    sidebar = page.locator(".conversation-list")
    expect(sidebar.get_by_role("radio", name="Status", exact=True)).to_have_attribute("aria-checked", "true")
    group = page.get_by_role("group", name="Filter by Line status")
    expect(group).to_have_count(0)
    unread = sidebar.get_by_role("region", name="Unread", exact=True)
    expect(unread.get_by_text("Imported Main")).to_be_visible(timeout=25_000)
    page.reload()
    expect(unread.get_by_text("Imported Main")).to_be_visible()
    expect(sidebar.get_by_role("region", name="Idle", exact=True).get_by_text("Topic Line")).to_be_visible()
    page.screenshot(path=out / "status-sidebar.png")
    sidebar.get_by_role("radio", name="Project", exact=True).click()
    expect(group.get_by_role("button", name="All 3")).to_be_visible()
    review = group.get_by_role("button", name="To review 1")
    expect(review).to_be_visible(timeout=25_000)
    review.click()
    expect(sidebar.locator(".conversation-row")).to_have_count(1)
    review.click()
    expect(sidebar.locator(".conversation-row")).to_have_count(3)
    sidebar.get_by_role("radio", name="Node", exact=True).click()
    expect(sidebar.get_by_role("region", name="Local", exact=True)).to_be_visible()
    expect(sidebar.get_by_role("button", name=re.compile("Imported Main")).get_by_text("Bridge", exact=True)).to_be_visible()
    expect(sidebar.get_by_role("button", name=re.compile("Topic Line")).get_by_text("Peer", exact=True)).to_be_visible()
    page.get_by_test_id("nav-map").click()
    feature_group = page.get_by_role("region", name="review/topic", exact=True)
    expect(feature_group.get_by_text("Topic Line")).to_be_visible()
    expect(page.get_by_text("Research Line")).to_be_visible()
    expect(page.locator("main canvas")).to_have_count(0)
    page.screenshot(path=out / "branch-map.png")
    feature_group.get_by_role("button", name="Merge draft").click()
    composer = page.get_by_role("textbox", name="Message to Agent")
    expect(composer).to_contain_text("Unsent topic note")
    expect(composer).to_contain_text("Check whether review/topic")
    page.reload()
    expect(composer).to_contain_text("Unsent topic note")
    expect(composer).to_contain_text("Check whether review/topic")
    assert rpc(page, info, "conversations.get", {"id": topic["id"]})["sessionId"] is None
    current = subprocess.check_output(["git", "-C", str(feature), "branch", "--show-current"], text=True).strip()
    assert current == "review/topic"
    expect(sidebar.get_by_role("radio", name="Node", exact=True)).to_have_attribute("aria-checked", "true")
    page.get_by_test_id("nav-map").click()
    page.get_by_role("region", name="main", exact=True).get_by_role("button", name="Open", exact=True).click()
    expect(page.get_by_text("Fake Claude sandbox response.", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Fork", exact=True)).to_be_enabled()
    trigger = page.locator(".line-header-action[data-peer-active]")
    expect(trigger).to_have_attribute("data-peer-active", "false")
    expect(page.locator(".header-meta").get_by_role("link", name=origin["externalId"])).to_have_attribute("href", origin["url"])
    trigger.click()
    menu = page.get_by_role("dialog", name="Agent peer CLI")
    peer = menu.get_by_role("switch", name="Agent peer CLI")
    peer.click()
    expect(peer).to_have_attribute("aria-checked", "true")
    expect(menu.get_by_text("Changes take effect on the next Agent launch.")).to_be_visible()
    local = menu.get_by_role("group", name="Local", exact=True)
    claude = local.get_by_role("checkbox", name="Claude Code", exact=True)
    expect(claude).to_be_checked()
    claude.click()
    expect(menu.get_by_role("button", name="Selected only")).to_have_attribute("aria-pressed", "true")
    page.screenshot(path=out / "line-peer-menu.png")
    page.reload()
    expect(trigger).to_have_attribute("data-peer-active", "true")
    saved = rpc(page, info, "conversations.get", {"id": main_line["id"]})
    assert saved["peerCliEnabled"] is True
    assert {"nodeId": "local", "agent": "claude"} not in saved["peerCliTargets"]
    expect(trigger.locator(".line-peer-count")).to_have_text(str(len(saved["peerCliTargets"])))
    trigger.click()
    expect(peer).to_have_attribute("aria-checked", "true")
    expect(claude).not_to_be_checked()
    menu.get_by_role("button", name="Apply now").click()
    expect(menu.get_by_text("Changes take effect on the next Agent launch.")).to_have_count(0)
    assert rpc(page, info, "conversations.get", {"id": main_line["id"]})["sessionId"] is None
    page.keyboard.press("Escape")
    page.get_by_role("button", name="Inspector", exact=True).click()
    page.get_by_role("tab", name="line.md").click()
    expect(page.locator(".line-bridge-source")).to_contain_text("Summarize the sample.")
    expect(page.get_by_text(re.compile(r"1 Work records · ≈ \d+ tokens"))).to_be_visible()
    expect(page.get_by_role("button", name="Copy index path")).to_be_visible()
    page.screenshot(path=out / "line-index.png")
    page.get_by_role("tab", name="Entry/Exit").click()
    expect(page.get_by_role("link", name=origin["url"])).to_have_attribute("href", origin["url"])
    page.get_by_role("button", name="Print Line ID").click()
    expect(page.get_by_role("status").filter(has_text="Succeeded")).to_contain_text(main_line["id"])
    page.screenshot(path=out / "line-exit.png")
    page.get_by_role("button", name="Inspector", exact=True).click()
    page.get_by_role("button", name="Review", exact=True).click()
    expect(composer).to_contain_text("Review the latest Work")
    expect(page.locator(".chat-handoff-send")).to_be_visible()
    grid_toggle = page.get_by_test_id("topbar-live-grid")
    grid_toggle.click()
    monitor = page.get_by_role("region", name="Live monitor")
    expect(monitor).to_be_visible()
    expect(monitor.locator("[data-line-card]")).to_have_count(3)
    expect(grid_toggle).to_have_attribute("aria-pressed", "true")
    page.screenshot(path=out / "live-grid.png")
    page.keyboard.press(f"{PRIMARY}+Backslash")
    expect(monitor).to_have_count(0)
    page.keyboard.press(f"{PRIMARY}+Backslash")
    monitor.get_by_role("button", name="Open: Imported Main").click()
    expect(monitor).to_have_count(0)
    expect(page.locator(".conversation-view")).to_have_count(1)
    expect(page.locator("[data-split-pane]")).to_have_count(0)
    tabs = page.get_by_role("navigation", name="Open Line tabs")
    expected_tabs = [topic["id"], main_line["id"]]
    assert tabs.locator("[data-line-tab]").evaluate_all("nodes => nodes.map(node => node.dataset.lineTab)") == expected_tabs
    spawned = page.get_by_role("navigation", name="Spawned Lines")
    expect(spawned.get_by_role("button", name=re.compile("Topic Line"))).to_be_visible()
    page.screenshot(path=out / "session-tabs-and-children.png")
    spawned.get_by_role("button", name=re.compile("Topic Line")).click()
    expect(page.locator(".conversation-title")).to_have_text("Topic Line")
    page.keyboard.press(f"{PRIMARY}+Digit2")
    expect(page.locator(".conversation-title")).to_have_text("Imported Main")
    page.reload()
    expect(tabs.locator("[data-line-tab]")).to_have_count(2)
    assert tabs.locator("[data-line-tab]").evaluate_all("nodes => nodes.map(node => node.dataset.lineTab)") == expected_tabs
    expect(tabs.locator(f'[data-line-tab="{main_line["id"]}"]')).to_have_attribute("aria-current", "true")
    page.keyboard.press("Control+Backquote")
    drawer = page.get_by_role("complementary", name="Terminal", exact=True)
    expect(drawer.locator(".xterm-helper-textarea")).to_be_attached()
    drawer.get_by_role("button", name="Hide terminal").click()
    page.keyboard.press(f"{PRIMARY}+Comma")
    expect(page.get_by_test_id("global-settings")).to_be_visible()
    page.get_by_test_id("settings-shortcuts").click()
    expect(page.get_by_text("Toggle terminal drawer", exact=True)).to_be_visible()
    expect(page.get_by_test_id("global-settings").get_by_text("Live grid", exact=True)).to_be_visible()
    expect(page.get_by_text("Switch open tab", exact=True)).to_be_visible()
    expect(page.get_by_test_id("settings-tools")).to_have_count(0)
    page.get_by_test_id("open-settings").click()
    default = next(space for space in rpc(page, info, "workbenchesV2.list") if space["id"] == "default")
    rpc(page, info, "workbenchesV2.save", {**default, "id": "line-private", "name": "Private Lines"})
    page.keyboard.press(f"{PRIMARY}+k")
    page.get_by_test_id("quick-space-line-private").click()
    expect(sidebar.locator(".conversation-row")).to_have_count(0)
    expect(tabs).to_have_count(0)
    page.reload()
    expect(sidebar.locator(".conversation-row")).to_have_count(0)
    page.keyboard.press(f"{PRIMARY}+k")
    page.get_by_test_id("quick-space-default").click()
    expect(sidebar.locator(".conversation-row")).to_have_count(3)
    expect(tabs.locator("[data-line-tab]")).to_have_count(2)
    expect(tabs.locator(f'[data-line-tab="{main_line["id"]}"]')).to_have_attribute("aria-current", "true")
    tabs.locator(f'[data-line-tab="{main_line["id"]}"]').click(button="middle")
    expect(tabs.locator("[data-line-tab]")).to_have_count(1)
    expect(page.locator(".conversation-title")).to_have_text("Topic Line")
    page.set_viewport_size({"width": 390, "height": 760})
    page.get_by_role("button", name="Lines sidebar", exact=True).click()
    expect(page.get_by_role("dialog").filter(has=sidebar)).to_be_visible()
    page.screenshot(path=out / "mobile-lines.png")
    page.keyboard.press("Escape")
    page.get_by_test_id("nav-nodes").click()
    expect(page.get_by_test_id("node-inspection")).to_be_visible()
    expect(page.get_by_test_id("node-new")).to_be_visible()
    assert page.locator(".topbar").evaluate("el => el.scrollWidth <= el.clientWidth")
    page.set_viewport_size({"width": 1440, "height": 900})
    page.get_by_test_id("nav-map").click()
    feature_group.get_by_role("button", name="Open", exact=True).click()
    caller_link = page.get_by_role("button", name="← From Imported Main", exact=True)
    expect(caller_link).to_be_visible()
    page.screenshot(path=out / "line-caller.png")
    caller_link.click()
    expect(page.locator(".conversation-title").filter(has_text="Imported Main")).to_be_visible()
    page.get_by_test_id("nav-map").click()
    feature_group.get_by_role("button", name="Open", exact=True).click()
    inspector = page.get_by_role("button", name="Inspector", exact=True)
    if not page.get_by_role("tab", name="Entry/Exit").is_visible():
        inspector.click()
    page.get_by_role("tab", name="Entry/Exit").click()
    entry = page.locator(".line-bridge-entry")
    expect(entry).to_contain_text(caller["label"])
    expect(entry).to_contain_text(caller["nodeId"])
    entry.get_by_role("button", name=main_line["id"], exact=True).click()
    expect(page.locator(".conversation-title").filter(has_text="Imported Main")).to_be_visible()
    sidebar.get_by_role("radio", name="Status", exact=True).click()
    research = sidebar.locator(f'[data-conversation-id="{off_main["id"]}"]')
    research.click()
    expect(tabs.locator(f'[data-line-tab="{off_main["id"]}"]')).to_be_visible()
    tabs.locator(f'[data-line-tab="{main_line["id"]}"]').click()
    research.hover()
    idle_actions = research.locator("..").locator(".line-row-actions")
    expect(idle_actions).to_have_css("opacity", "1")
    idle_actions.get_by_role("button", name="Archive", exact=True).click()
    expect(research).to_have_count(0)
    expect(tabs.locator(f'[data-line-tab="{off_main["id"]}"]')).to_have_count(0)
    page.reload()
    expect(tabs.locator("[data-line-tab]")).to_have_count(2)
    expect(research).to_have_count(0)
    return {"lineId": main_line["id"], "topicId": topic["id"], "branch": current}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--channel")
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sandbox("start", "--out", out, "--fake-agents", "--fake-pi", "--fixture-agent-drift")
    descriptor = out / "sandbox.json"
    errors = []
    try:
        (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
        info = json.loads(descriptor.read_text())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True, channel=args.channel)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="en-US")
            page.add_init_script("""if (!localStorage.getItem('conclave.preferences')) {
              localStorage.setItem('conclave.preferences', JSON.stringify({ language: 'en', workspaceTabs: { default: { page: 'overview', tabs: [], active: null } } }))
            }""")
            page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
            page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
            try:
                result = drive(page, info, out)
                assert not errors, errors
            except Exception:
                page.screenshot(path=out / "failure.png")
                raise
            finally:
                browser.close()
    finally:
        (out / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", descriptor)
    snapshot = json.loads((out / "db-and-git-snapshot.json").read_text())
    conversations = snapshot["database"]["tables"]["conversations"]["rows"]
    assert {result["lineId"], result["topicId"]} <= {row["id"] for row in conversations}
    main = next(row for row in conversations if row["id"] == result["lineId"])
    metadata = json.loads(main["line_metadata"])
    assert metadata["peerCliEnabled"] is True
    assert {"nodeId": "local", "agent": "claude"} not in metadata["peerCliTargets"]
    assert f'refs/heads/{result["branch"]}' in snapshot["gitWorktrees"]["porcelain"]
    assert any(row["io"] == "pty" and not row["exited"] for row in snapshot["daemonSessions"]["sessions"])
    (out / "result.json").write_text(json.dumps(result, indent=2))
    print(f"Line workbench browser journey passed: {out}")


if __name__ == "__main__":
    main()
