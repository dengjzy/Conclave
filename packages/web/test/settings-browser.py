"""Verify Settings entry points and local project actions against a sandbox Core."""
import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory, gettempdir
import uuid

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).resolve().parents[3] / ".agents/skills/verify-conclave/scripts/sandbox.mjs"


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
        if (error) reject(new Error(`${method}: ${error.message}`))
        else resolve(result)
      }
    })""", [info["wsUrl"], method, params or {}])


def seed_sources(info, repo):
    folder = Path(info["home"], "profile/.pi/agent/sessions/settings-test")
    folder.mkdir(parents=True)
    now = datetime.now(timezone.utc).isoformat()
    files = {}
    for name in ["Delete fixture", "Keep fixture"]:
        source = folder / f"{uuid.uuid4()}.jsonl"
        source.write_text("".join(json.dumps(line) + "\n" for line in [
            {"type": "session", "version": 3, "id": source.stem, "cwd": str(repo), "timestamp": now},
            {"type": "message", "id": "user", "timestamp": now,
             "message": {"role": "user", "content": [{"type": "text", "text": name}]}},
            {"type": "message", "id": "assistant", "timestamp": now,
             "message": {"role": "assistant", "content": [{"type": "text", "text": "Sandbox reply"}]}}
        ]))
        files[name] = source
    return files


def section_without_visible_header(settings, section_id, name):
    section = settings.get_by_role("region", name=name, exact=True)
    expect(section).to_be_visible()
    expect(section).to_have_attribute("aria-labelledby", f"settings-{section_id}")
    heading = section.get_by_role("heading", level=2, name=name, exact=True)
    expect(heading).to_have_attribute("id", f"settings-{section_id}")
    expect(heading).to_have_class("visually-hidden")
    expect(heading).to_have_css("clip-path", "inset(50%)")
    expect(section.locator(".settings-section-header")).to_have_count(0)
    return section


def verify_agent_upgrade(page, section, out, requests):
    check = section.get_by_test_id("agents-check-updates")
    expect(check).to_have_text("Check for updates")
    expect(section.get_by_test_id("agent-node-switcher")).to_have_count(0)
    expect(section.get_by_role("button", name="Connectivity & Health Doctor")).to_be_visible()
    row = section.get_by_test_id("installed-agent-opencode")
    expect(row).to_contain_text("2.0.29")
    start = len(requests)
    check.click()
    expect(check).to_be_enabled(timeout=30_000)
    methods = {(frame.get("method"), json.dumps(frame.get("params"), sort_keys=True)) for frame in requests[start:]}
    for method in ("system.environment", "system.agentCliStatus"):
        assert (method, '{"refresh": true}') in methods, methods
    expect(section.get_by_role("button", name="Upgrade all (1)")).to_be_visible()
    expect(section.get_by_role("button", name="Check for updates", exact=True)).to_have_count(1)
    row.get_by_text("Details", exact=True).click()
    expect(row.locator("code").filter(has_text="opencode upgrade")).to_have_count(0)
    row.get_by_text("Details", exact=True).click()
    row.get_by_role("button", name="Upgrade to v2.0.30").click()
    drawer = page.locator("aside.terminal-panel")
    terminal_button = page.locator(".statusbar-terminal")
    badge = terminal_button.locator(".statusbar-count")
    log = row.get_by_test_id("agent-cli-log-toggle-opencode")
    viewer = row.get_by_test_id("agent-cli-log")
    output = viewer.get_by_test_id("agent-cli-log-output")
    expect(log).to_have_text("View log", timeout=30_000)
    expect(drawer).to_have_count(0)
    expect(badge).to_have_count(0)
    expect(row).to_contain_text("Upgrading 2.0.29 → 2.0.30…")
    log.click()
    expect(log).to_have_text("Hide log")
    expect(output).to_contain_text("Fixture upgrade started")
    expect(output).not_to_contain_text("old progress")
    expect(output).to_contain_text("checking installation")
    expect(viewer.locator(".agent-cli-log-status")).to_have_text("Running")
    page.screenshot(path=out / "settings-agents-upgrading.png")
    expect(row).to_contain_text("Upgrade complete", timeout=30_000)
    expect(row).to_contain_text("2.0.30")
    expect(output).to_contain_text("Fixture upgrade complete")
    assert "\x1b" not in output.text_content()
    expect(viewer.locator(".agent-cli-log-status")).to_have_text("Succeeded (0)")
    expect(drawer).to_have_count(0)
    expect(badge).to_have_count(0)
    viewer.get_by_role("button", name="Collapse").click()
    expect(viewer).to_have_count(0)
    expect(log).to_have_text("View log")
    page.reload()
    expect(row).to_contain_text("2.0.30", timeout=30_000)
    expect(log).to_be_visible()
    log.click()
    expect(output).to_contain_text("Fixture upgrade complete")
    expect(drawer).to_have_count(0)
    expect(badge).to_have_count(0)
    page.screenshot(path=out / "settings-agent-upgrade-log.png")
    terminal_button.click()
    expect(drawer.get_by_role("tab")).to_have_count(1)
    expect(drawer.get_by_role("tab", selected=True)).not_to_contain_text("升级")
    expect(badge).to_have_text("1")
    drawer.get_by_role("button", name="Hide terminal", exact=True).click()


def drive(page, info, out, repo, requests):
    sources = seed_sources(info, repo)
    config = Path(repo, ".conclave/project.json")
    original = json.loads(config.read_text())
    original["check"] = "pnpm test"
    config.write_text(json.dumps(original))
    page.goto(info["url"] + "#settings/support")
    settings = page.get_by_test_id("global-settings")
    expect(settings.get_by_role("region", name="About", exact=True)).to_be_visible()
    assert page.url.endswith("#settings/about")
    expect(settings.get_by_text("App version", exact=True)).to_be_visible()
    expect(settings.get_by_text("Client protocol version", exact=True)).to_be_visible()
    expect(settings.locator("a[href$='/issues/new']")).to_be_visible()
    expect(settings.locator("[data-testid^=settings-option-]")).to_have_text(["Shortcuts", "Notifications", "About"])
    expect(settings.get_by_test_id("settings-model-providers")).to_have_count(0)
    sub_tabs = settings.locator(".settings-related")
    tab_groups = [
        ("shortcuts", [("shortcuts", "Shortcuts"), ("notifications", "Notifications"), ("about", "About")]),
        ("usage", [("usage", "Usage quota"), ("history", "Usage history")]),
        ("agents", [("agents", "Agents"), ("run", "Run"), ("permissions", "Permissions"),
                    ("conversation", "Conversations"), ("chat-commands", "Chat commands")]),
    ]
    for category, tabs in tab_groups:
        nav_item = settings.get_by_test_id(f"settings-{category}")
        nav_item.click()
        for tab, name in tabs:
            sub_tabs.get_by_test_id(f"settings-option-{tab}").click()
            expect(nav_item).to_have_attribute("aria-current", "page")
            expect(sub_tabs.get_by_role("button")).to_have_text([label for _, label in tabs])
            expect(sub_tabs.locator('[aria-current="page"]')).to_have_text(name)
            section = section_without_visible_header(settings, tab, name)
            tabs_box = sub_tabs.bounding_box()
            assert section.bounding_box()["y"] > tabs_box["y"] + tabs_box["height"]
            if tab == "about":
                page.screenshot(path=out / "general-about.png")
            elif tab == "usage":
                expect(section.get_by_role("heading", level=3, name="Display", exact=True)).to_be_visible()
                page.screenshot(path=out / "settings-usage.png")
            elif tab == "agents":
                expect(section.get_by_text("External agents on this computer", exact=True)).to_have_count(0)
                page.screenshot(path=out / "settings-agents.png")
                verify_agent_upgrade(page, section, out, requests)
            elif tab == "permissions":
                expect(section.get_by_role("heading", level=3, name="Per-agent overrides", exact=True)).to_be_visible()

    section_top = None
    for tab, name in [("appearance", "Appearance"), ("accounts", "Accounts"), ("skills", "Skills"),
                      ("mcp", "MCP"), ("plugins", "Plugins"), ("debug", "Debug")]:
        nav_item = settings.get_by_test_id(f"settings-{tab}")
        nav_item.click()
        expect(nav_item).to_have_attribute("aria-current", "page")
        expect(sub_tabs).to_have_count(0)
        section = section_without_visible_header(settings, tab, name)
        top = section.bounding_box()["y"]
        if tab == "appearance":
            section_top = top
            expect(section.get_by_role("heading", level=3, name="Colors", exact=True)).to_be_visible()
            page.screenshot(path=out / "settings-appearance.png")
        else:
            assert top == section_top, (tab, top, section_top)

    search = settings.get_by_role("searchbox", name="Search settings")
    header = settings.locator(".settings-section-header")
    for query, title in [("about", "About"), ("appearance", "Appearance")]:
        search.fill(query)
        expect(sub_tabs).to_have_count(0)
        expect(header.get_by_role("heading", name=title, exact=True)).to_be_visible()
        if query == "about":
            page.screenshot(path=out / "general-search.png")
    search.fill("scheduled queue")
    schedule_heading = header.get_by_role("heading", name="Scheduled queue", exact=True)
    settings.get_by_test_id("settings-schedules").click()
    expect(search).to_have_value("")
    expect(settings.get_by_test_id("settings-schedules")).to_have_count(0)
    expect(sub_tabs).to_have_count(0)
    expect(schedule_heading).to_be_visible()
    page.reload()
    expect(settings.locator("[data-section=schedules]")).to_be_visible()
    expect(schedule_heading).to_be_visible()
    page.screenshot(path=out / "schedule-search.png")
    page.keyboard.press("Escape")
    expect(settings).to_have_count(0)

    page.goto(info["url"] + "#settings/session-import")
    project_sessions = page.get_by_test_id("project-sessions")
    expect(project_sessions).to_be_visible()
    expect(settings).to_have_count(0)
    expect(project_sessions.get_by_text("Delete fixture", exact=True)).to_be_visible()
    page.get_by_role("button", name="Show runtime checks", exact=True).click()
    expect(page.get_by_test_id("node-inspection").locator(".node-check")).to_have_count(3)
    expect(page.locator(".node-route-settings")).to_have_count(0)
    page.screenshot(path=out / "local-node-runtime.png")
    project_sessions.get_by_test_id("project-folder-pin").click()
    expect(project_sessions.get_by_test_id("project-folder-pin")).to_have_attribute("aria-pressed", "true")
    project_sessions.get_by_role("searchbox").fill("Delete fixture")
    delete = project_sessions.get_by_test_id("project-folder-delete-visible")
    expect(delete).to_have_accessible_name("Delete 1 shown")
    delete.click()
    dialog = page.get_by_role("dialog", name="Delete external session files")
    expect(dialog).to_contain_text("limited by filters and the scan limit")
    page.screenshot(path=out / "delete-visible-confirm.png")
    dialog.get_by_role("button", name="Cancel").click()
    assert sources["Delete fixture"].exists()
    delete.click()
    dialog.get_by_role("button", name="Delete", exact=True).click()
    expect(project_sessions.get_by_role("status")).to_contain_text("Deleted 1 external session file")
    assert not sources["Delete fixture"].exists() and sources["Keep fixture"].exists()
    expect(project_sessions.get_by_text("Delete fixture", exact=True)).to_have_count(0)

    page.get_by_role("navigation", name="Workbench navigation").get_by_role("button", name="Sessions", exact=True).click()
    row = page.get_by_test_id("sidebar-projects").locator(".sidebar-project-row").filter(has_text=repo.name)
    row.hover()
    row.get_by_role("button", name="Project configuration").click()
    editor = page.get_by_role("dialog", name="Project configuration")
    expect(editor.locator("textarea")).to_have_count(2)
    editor.locator("textarea").first.fill(".env")
    page.screenshot(path=out / "sidebar-project-config.png")
    editor.get_by_role("button", name="Save", exact=True).click()
    expect(editor).to_have_count(0)
    saved = json.loads(config.read_text())
    assert saved == {**original, "copy": [".env"]}, saved
    page.reload()
    row.hover()
    row.get_by_role("button", name="Project configuration").click()
    expect(editor.locator("textarea").first).to_have_value(".env")
    page.keyboard.press("Escape")
    expect(editor).to_have_count(0)

    page.goto(info["url"] + "#settings/chat-commands")
    settings.get_by_role("button", name="New command", exact=True).click()
    name = settings.locator("input[placeholder=fix-test]")
    name.fill("/schedule")
    settings.get_by_label("Prompt", exact=True).fill("Summarize this checkout")
    expect(settings.get_by_text("/schedule is a built-in command. Choose a different name.")).to_be_visible()
    submit = settings.locator("button[type=submit]")
    expect(submit).to_be_disabled()
    name.fill("review-notes")
    settings.locator("select").select_option(str(repo))
    submit.click()
    expect(settings.get_by_text("/review-notes", exact=True)).to_be_visible()
    page.reload()
    expect(settings.get_by_text("/review-notes", exact=True)).to_be_visible()
    commands = rpc(page, info, "chatCommands.list")
    assert [(cmd["name"], cmd["projectPath"]) for cmd in commands] == [("review-notes", str(repo))], commands
    [agent_cli] = rpc(page, info, "system.agentCliStatus", {"agent": "opencode"})
    assert agent_cli["currentVersion"] == "2.0.30" and agent_cli["phase"] == "succeeded", agent_cli
    assert any(terminal["id"] == agent_cli["terminalId"] and terminal["maintenance"]
               for terminal in rpc(page, info, "terminals.list")), agent_cli
    (out / "settings-readback.json").write_text(json.dumps({"config": saved, "commands": commands, "agentCli": agent_cli,
        "deletedSourceAbsent": not sources["Delete fixture"].exists(), "otherSourcePresent": sources["Keep fixture"].exists()}, indent=2))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sandbox("start", "--out", out, "--fake-agents", "--fake-pi", "--fixture-quota", "--fixture-agent-upgrade")
    descriptor = out / "sandbox.json"
    errors = []
    requests = []
    try:
        (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
        info = json.loads(descriptor.read_text())
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            page = browser.new_page(viewport={"width": 1440, "height": 900}, locale="en-US")
            page.add_init_script("""if (!localStorage.getItem('conclave.preferences')) {
              localStorage.setItem('conclave.preferences', JSON.stringify({language: 'en'}))
            }""")
            page.on("websocket", lambda socket: socket.on("framesent", lambda payload: requests.append(json.loads(payload))))
            page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
            page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
            try:
                # Core omits external sessions whose project is under its scratch paths.
                source_root = Path(__file__).resolve().parent
                if source_root.is_relative_to(Path(gettempdir()).resolve()):
                    source_root = Path(os.environ.get("CCB_EXTERNAL_TEST_ROOT", "/dev/shm"))
                with TemporaryDirectory(prefix=".settings-project-", dir=source_root) as temp:
                    repo = Path(temp)
                    shutil.copytree(info["sampleRepo"], repo, dirs_exist_ok=True)
                    drive(page, info, out, repo, requests)
                assert not errors, errors
            except Exception:
                page.screenshot(path=out / "failure.png")
                raise
            finally:
                browser.close()
    finally:
        (out / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", descriptor)
    print(f"Settings verified: {out}")


if __name__ == "__main__":
    main()
