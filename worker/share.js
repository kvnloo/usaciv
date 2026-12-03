// GET /play/<game>[~<param>]: the site's page with that game's link preview (title, description, URL) for chat apps
// and social sites, which never see the #play=… part of a link. The page switches itself to /#play=<game>[~<param>]
// before anything loads (a <base> keeps relative asset paths working), so it is the same app as ever.
import { CATALOG } from "../web/js/games/catalog.js";

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const PARAM = /^[A-Za-z0-9._%~-]{0,80}$/;

export async function playPage(request, env, id, param = "") {
  const url = new URL(request.url);
  const g = CATALOG.find((x) => x.id === id);
  if (!g || !PARAM.test(param)) return Response.redirect(new URL("/", url).toString(), 302);
  const res = await env.ASSETS.fetch(new Request(new URL("/", url)));
  if (!res.ok) return res;
  const link = `${url.origin}/play/${id}${param ? `~${param}` : ""}`;
  const daily = g.group === "daily";
  const title = `${g.icon} ${g.title}${daily ? ": today's puzzle" : ""} · usaciv`;
  const hash = `#play=${id}${param ? `~${param}` : ""}`;
  let html = await res.text();
  const set = (re, value) => { html = html.replace(re, (_, head) => `${head}${esc(value)}"`); };
  set(/(<meta property="og:title" content=")[^"]*"/, title);
  set(/(<meta name="twitter:title" content=")[^"]*"/, title);
  set(/(<meta property="og:description" content=")[^"]*"/, g.tagline);
  set(/(<meta name="twitter:description" content=")[^"]*"/, g.tagline);
  set(/(<meta name="description" content=")[^"]*"/, g.tagline);
  set(/(<meta property="og:url" content=")[^"]*"/, link);
  set(/(<link rel="canonical" href=")[^"]*"/, link);
  const original = /<title>([^<]*)<\/title>/.exec(html)?.[1] || "usaciv";
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`);
  // the preview title is for link previews; the open page goes back to the site's own title
  const boot = `history.replaceState(null, "", "/" + (location.hash || ${JSON.stringify(hash)}));`
    + `addEventListener("load", () => { document.title = ${JSON.stringify(original).replace(/</g, "\\u003c")}; });`;
  html = html.replace(/<head>/, `<head>\n  <base href="/">\n  <script>${boot}</script>`);
  return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=300" } });
}
