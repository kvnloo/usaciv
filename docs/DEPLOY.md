# Deploying this fork

Serve `web/` as a static site, or build `dist/usaciv/` with share cards,
crawler files, versioned JavaScript and an in-app source download:

```sh
uv run --with pytest python -m pytest -q
uv run python -m pipeline check
uv run python -m pipeline.earth --check
uv run --group harness python -m playwright install chromium-headless-shell
uv run --group harness python -m pipeline package
```

Set the absolute public URLs in `web/index.html` before packaging: `og:url`
supplies the origin and base path for canonical links, preview pages and the
sitemap. Deploy the contents of `dist/usaciv/` to that path.

The static build has no ratings backend. If you choose Cloudflare Pages and
want ratings, provision your own database and secret as described in
[RATINGS.md](RATINGS.md). The optional Pages Function has no database binding
in this fork; do not deploy to or reuse EarthCiv's production resources.

After publishing, check that the root opens the U.S. map, `?map=earth` shows
the hex overview, `?map=world` opens the catalog, and `?country=ca` and
`?country=my` load their own editions. Also check a legacy city link
(`#city=35620`), a packaged share link and `sitemap.xml`.
