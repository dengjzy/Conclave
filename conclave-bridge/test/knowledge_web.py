"""Exercise Vault, reported context, rating and persisted stats on the seeded sandbox."""

from pathlib import Path
import json
from playwright.sync_api import expect
from studio_web import watch_reads


def exercise_knowledge(page, out: Path):
    settle = watch_reads(page)
    result = json.loads((out / "knowledge-result.json").read_text())
    page.emulate_media(color_scheme="light")
    page.get_by_role("button", name="Vault", exact=True).click()
    page.get_by_label("项目", exact=True).select_option(result["projectId"])
    page.get_by_role("button", name="topics/general.md", exact=True).click()
    reader = page.locator(".vault-document")
    expect(reader).to_contain_text("Green is the project primary colour.")
    expect(reader).to_contain_text("Amber is the project warning colour.")
    page.screenshot(path=str(out / "vault-topics.png"))
    for width in [720, 1440]:
        page.set_viewport_size({"width": width, "height": 900})
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        expect(reader).to_be_visible()
    page.get_by_role("button", name="MEMORY.md", exact=True).click()
    reader.get_by_role("button", name="编辑记忆").click()
    editor = reader.get_by_role("textbox", name="Markdown", exact=True)
    expect(editor).to_have_value("# Memory\n")
    editor.fill("# Browser draft")
    reader.get_by_role("button", name="取消").click()
    expect(reader).not_to_contain_text("Browser draft")
    page.get_by_text("Vault 设置", exact=True).click()
    expect(page.get_by_label("独立文档目录")).to_be_visible()
    settle()
    page.reload()
    page.get_by_label("项目", exact=True).select_option(result["projectId"])
    page.get_by_role("button", name="topics/general.md", exact=True).click()
    expect(reader).to_contain_text("Amber is the project warning colour.")
    page.get_by_role("button", name="Stats", exact=True).click()
    table = page.get_by_role("table")
    expect(table).to_contain_text("一次通过率")
    expect(table).to_contain_text("implement")
    expect(table).to_contain_text(f'{result["stats"]["savedTokensEst"]:,}')
    page.get_by_text("带摘要新开设置", exact=True).click()
    expect(page.get_by_label("上下文阈值（token）")).to_have_value("512000")
    expect(page.get_by_label("反馈或打回时自动带摘要新开")).to_be_checked()
    page.screenshot(path=str(out / "stats-and-settings.png"))
    expect(page.locator(".stats-metrics dd")).to_have_count(4)
    page.set_viewport_size({"width": 720, "height": 900})
    assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
    expect(table).to_be_visible()
    page.screenshot(path=str(out / "stats-720.png"))
    page.set_viewport_size({"width": 1440, "height": 900})
    settle()
    page.reload()
    expect(table).to_contain_text(f'{result["stats"]["savedTokensEst"]:,}')
    page.get_by_role("button", name="看板", exact=True).click()
    page.get_by_text("Warning colour", exact=True).first.click()
    drawer = page.get_by_role("dialog", name="Warning colour", exact=True)
    expect(drawer.get_by_label("厂商实报的上下文用量")).to_contain_text("3,000 / 未知")
    expect(drawer.get_by_role("button", name="带摘要新开")).to_be_visible()
    page.screenshot(path=str(out / "run-reported-context.png"))
    drawer.get_by_role("button", name="关闭").click()


def main():
    import argparse
    import os
    from urllib.parse import urlsplit
    from playwright.sync_api import sync_playwright
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bridge-url", required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    assert urlsplit(args.bridge_url).hostname == "127.0.0.1"
    errors = []
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1440, "height": 900}, color_scheme="light")
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("response", lambda r: errors.append(f"{r.status} {r.url}") if r.status >= 400 else None)
        page.on("requestfailed", lambda r: errors.append(r.url) if not (urlsplit(r.url).path == "/api/events" and r.failure == "net::ERR_ABORTED") else None)
        try:
            page.goto(args.bridge_url)
            page.get_by_label("Bridge Token").fill(os.environ["CONCLAVE_BRIDGE_TOKEN"])
            page.get_by_role("button", name="登录", exact=True).click()
            exercise_knowledge(page, args.out)
            assert not errors, errors
        finally:
            (args.out / "knowledge-browser-errors.json").write_text(json.dumps(errors, ensure_ascii=False))
            browser.close()
    print("Vault and Stats browser journey passed")


if __name__ == "__main__":
    main()
