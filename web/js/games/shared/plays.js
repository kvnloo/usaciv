// Anonymous play counts (worker/plays.js): "start" when a game opens, "finish" when a daily is finished. Each browser
// sends each game/event at most once a day; no player id or token goes with it. Silent on a static copy (no /api).
import { net } from "./net.js";

export async function countPlay(game, event) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `usaciv:plays:${day}:${game}:${event}`;
  try { if (localStorage.getItem(key)) return; localStorage.setItem(key, "1"); } catch { return; }
  try {
    if (!(await net.available())) return;
    await fetch("/api/plays", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ game, event }), keepalive: true });
  } catch { /* counts are best effort */ }
}
