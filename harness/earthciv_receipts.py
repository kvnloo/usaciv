"""Smoke-test edition routing and capture real Canvas frames from a running pipeline serve."""
import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8765/")
    parser.add_argument("--chromium", help="use a system Chromium/Chrome executable instead of Playwright's browser")
    parser.add_argument("--out", type=Path, default=Path("docs/receipts/earthciv"))
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=args.chromium, args=["--disable-gpu"])
        page = browser.new_page(viewport={"width": 1440, "height": 940}, device_scale_factor=1)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        base = args.url.rstrip("/") + "/"

        def edition(suffix, label):
            page.goto(base + suffix)
            page.wait_for_function(
                "() => !document.getElementById('loading') && window.__app?.earthState === 'ready'"
            )
            assert label in page.title(), page.title()

        edition("", "United States")
        assert "?" not in page.url, page.url
        page.locator("#btn-ports").wait_for(state="visible")
        page.screenshot(path=args.out / "us.png")
        us_scale = page.evaluate("window.__app.cam.scale")

        edition("?map=earth", "Earth: every edition")
        page.wait_for_function("us => !window.__app.cam.moving && window.__app.cam.scale < us / 3", arg=us_scale)
        page.screenshot(path=args.out / "earth.png")
        assert (args.out / "us.png").read_bytes() != (args.out / "earth.png").read_bytes()
        edition("?country=ca", "Canada")
        edition("?country=my", "Malaysia")
        edition("#city=35620", "United States")
        assert page.evaluate("String(window.__app.state.selectedCity?.id)") == "35620"
        page.goto(base + "?map=world")
        page.wait_for_function("() => document.body.classList.contains('world-home') && window.__app?.mode === 'ports'")
        page.goto(base + "#ports=all")
        page.wait_for_function("() => document.body.classList.contains('world-home') && window.__app?.mode === 'ports'")
        assert "?map=world" in page.url, page.url
        assert not errors, errors
    print("Chromium smoke: US default, Earth overview, Canada, Malaysia, legacy city link and catalog passed")


if __name__ == "__main__":
    main()
