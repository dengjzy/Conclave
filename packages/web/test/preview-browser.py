"""Verify that a browser reads a local file preview through Core instead of conclave-preview://."""
import argparse
import base64
import json
from pathlib import Path
import subprocess

from playwright.sync_api import expect, sync_playwright

SANDBOX = Path(__file__).resolve().parents[3] / ".agents/skills/verify-conclave/scripts/sandbox.mjs"
# A 1×1 PNG, the same bytes an agent would show.
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAYAAABU1PscAAAAcElEQVR42u3YsQ3AIAxE0Rsh01IwcxSxAYxAFIyMnV9ca93rbOt+Wo8cAQAAwHbgVcs0RwLeFN8BkVd5K4Q8y1sg5F1+FaETyq8g/gnYUf4rAgAAAAAAAGCVCAkIv42muAdSXGQpbuIUXwkeWwCCZgCsBqlMVoyWpgAAAABJRU5ErkJggg==")


def sandbox(*args):
    return subprocess.check_output(["node", str(SANDBOX), *map(str, args)], text=True)


def preview_fetch(page, path, token=None, credentials="same-origin"):
    return page.evaluate("""async ([path, token, credentials]) => {
      const url = '/api/preview?path=' + encodeURIComponent(path) + (token ? '&token=' + encodeURIComponent(token) : '')
      const response = await fetch(url, { credentials })
      const body = await response.arrayBuffer()
      return {
        status: response.status,
        type: response.headers.get('content-type'),
        cache: response.headers.get('cache-control'),
        policy: response.headers.get('content-security-policy'),
        bytes: body.byteLength
      }
    }""", [path, token, credentials])


def preview_image(page, path):
    return page.evaluate("""async (path) => new Promise((resolve) => {
      const image = new Image()
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight })
      image.onerror = () => resolve({ width: 0, height: 0 })
      image.src = '/api/preview?path=' + encodeURIComponent(path)
    })""", path)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    sandbox("start", "--out", out, "--fake-agents")
    descriptor = out / "sandbox.json"
    errors = []
    try:
        (out / "doctor.json").write_text(sandbox("doctor", "--sandbox", descriptor))
        info = json.loads(descriptor.read_text())
        image = Path(info["sampleRepo"]) / "shots/preview.png"
        image.parent.mkdir(parents=True, exist_ok=True)
        image.write_bytes(PNG)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            context = browser.new_context(viewport={"width": 1440, "height": 900}, locale="en-US")
            page = context.new_page()
            page.add_init_script("""if (!localStorage.getItem('conclave.preferences')) {
              localStorage.setItem('conclave.preferences', JSON.stringify({language: 'en'}))
            }""")
            page.on("console", lambda event: errors.append(event.text) if event.type == "error" else None)
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.on("requestfailed", lambda req: errors.append([req.url, req.failure]))
            page.on("response", lambda res: errors.append([res.url, res.status]) if res.status >= 400 else None)
            try:
                page.goto(info["url"])
                expect(page.locator("#root")).to_be_attached()
                page.wait_for_function("document.cookie.includes('conclave_token=')")
                assert "conclave-preview://" not in page.content()

                served = preview_fetch(page, str(image))
                assert served == {
                    "status": 200,
                    "type": "image/png",
                    "cache": "no-store",
                    "policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:",
                    "bytes": len(PNG)
                }, served
                drawn = preview_image(page, str(image))
                assert drawn == {"width": 48, "height": 32}, drawn

                # The refusals run on a page of their own, so their expected 401/404/400 responses
                # are not browser errors of the journey above.
                origin = page.evaluate("location.origin")
                negative = context.new_page()
                negative.goto(origin)
                refused = preview_fetch(negative, str(image), token="wrong", credentials="omit")
                assert refused["status"] == 401, refused
                anonymous = preview_fetch(negative, str(image), credentials="omit")
                assert anonymous["status"] == 401, anonymous
                missing = preview_fetch(negative, str(image.with_name("gone.png")))
                assert missing["status"] == 404, missing
                relative = preview_fetch(negative, "shots/preview.png")
                assert relative["status"] == 400, relative
                negative.close()

                page.evaluate("""async (url) => new Promise((resolve, reject) => {
                  const image = document.createElement('img')
                  image.id = 'preview-evidence'
                  image.alt = ''
                  image.style.cssText = 'position:fixed;right:24px;bottom:24px;width:96px;height:64px;border:1px solid #888;background:#fff;z-index:9999'
                  image.onload = resolve
                  image.onerror = () => reject(new Error('evidence image failed'))
                  image.src = url
                  document.body.append(image)
                })""", f"{origin}/api/preview?path=" + page.evaluate("path => encodeURIComponent(path)", str(image)))
                expect(page.locator("#preview-evidence")).to_have_js_property("naturalWidth", 48)
                page.screenshot(path=out / "preview-route.png")

                assert not errors, errors
                (out / "preview-readback.json").write_text(json.dumps({
                    "file": str(image),
                    "served": served,
                    "drawn": drawn,
                    "wrongTokenStatus": refused["status"],
                    "anonymousStatus": anonymous["status"],
                    "missingStatus": missing["status"],
                    "relativeStatus": relative["status"],
                    "browserErrors": errors
                }, indent=2))
            except Exception:
                page.screenshot(path=out / "failure.png")
                raise
            finally:
                browser.close()
    finally:
        (out / "browser-errors.json").write_text(json.dumps(errors, indent=2))
        sandbox("stop", "--sandbox", descriptor)
    print(f"Preview route verified: {out}")


if __name__ == "__main__":
    main()
