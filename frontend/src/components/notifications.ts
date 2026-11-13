// Notification bell: unread badge, dropdown history, mark read, browser pop-up preference.
// Browser permission is requested ONLY when the user clicks "Turn on".
import { api } from "../api";
import { config } from "../config";
import { $, h, mount } from "../lib/dom";
import { ago, dateTime } from "../lib/format";
import { session } from "../state/session";
import { go } from "../router";
import { toast } from "./ui";
import type { AppNotification } from "../types/models";

const st = { items: [] as AppNotification[], unread: 0, timer: 0 as number | ReturnType<typeof setInterval>, open: false, onNew: [] as Array<() => void> };
const key = (k: string) => `mp_${k}_${session.user?.user_id ?? 0}`;
const store = {
  get: (k: string) => { try { return localStorage.getItem(key(k)); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(key(k), v); } catch {} },
};
const supported = () => "Notification" in window;
const browserOn = () => supported() && Notification.permission === "granted" && store.get("browser") === "1";

/** Called whenever new notifications arrive (e.g. to refresh the alerts page). */
export function onNewNotifications(fn: () => void) { st.onNew.push(fn); }

export async function pollNotifications(first = false) {
  if (!session.user) return;
  let r;
  try { r = await api.notifications({ limit: 30 }); } catch { return; }
  const lastSeen = Number(store.get("last_seen") || 0);
  const maxId = r.notifications.reduce((m, n) => Math.max(m, n.notification_id), 0);
  const fresh = first && !lastSeen ? [] : r.notifications.filter(n => n.notification_id > lastSeen && !n.is_read);
  st.items = r.notifications; st.unread = r.unread_count;
  if (maxId > lastSeen) store.set("last_seen", String(maxId));
  renderBadge();
  if (st.open) renderPanel();
  if (fresh.length) {
    fresh.slice(0, 3).forEach(n => toast("🔔 " + n.title, "info"));
    if (browserOn()) fresh.filter(n => n.browser_push).forEach(n => { try { new Notification(n.title, { body: n.message, tag: "mp-" + n.notification_id }); } catch {} });
    st.onNew.forEach(fn => fn());
  }
}

function renderBadge() {
  const b = $("#bellcount");
  b.hidden = !st.unread;
  b.textContent = st.unread > 99 ? "99+" : String(st.unread);
  $("#bell").setAttribute("aria-label", `Notifications, ${st.unread} unread`);
}

async function markRead(n: AppNotification) {
  if (n.is_read) return;
  try { await api.markNotificationRead(n.notification_id); n.is_read = true; st.unread = Math.max(0, st.unread - 1); renderBadge(); renderPanel(); }
  catch (e) { toast((e as Error).message, "err"); }
}
async function markAll() {
  try { await api.markAllNotificationsRead(); st.items.forEach(n => { n.is_read = true; }); st.unread = 0; renderBadge(); renderPanel(); }
  catch (e) { toast((e as Error).message, "err"); }
}
async function toggleBrowser() {
  if (!supported()) { toast("This browser does not support notifications.", "warn"); return; }
  if (browserOn()) { store.set("browser", "0"); renderPanel(); return; }
  const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
  if (p === "granted") { store.set("browser", "1"); toast("Browser pop-ups are on for alerts that ask for them.", "ok"); }
  else toast("Browser notifications are blocked. Allow them in your browser's site settings to use this.", "warn");
  renderPanel();
}

function renderPanel() {
  const state = !supported() ? "Not supported" : browserOn() ? "On" : Notification.permission === "denied" ? "Blocked by browser" : "Off";
  mount($("#notifpanel"),
    h("div", { class: "nhead" }, h("b", {}, "Notifications"), h("button", { class: "linkbtn", disabled: !st.unread, onclick: () => void markAll() }, "Mark all as read")),
    h("div", { class: "nlist" }, st.items.length ? st.items.map(n => h("button", { class: "nitem" + (n.is_read ? "" : " unread"), onclick: () => void markRead(n), title: n.is_read ? "" : "Mark as read" },
      h("span", { class: "dot", "aria-hidden": "true" }), h("div", {}, h("b", {}, n.title), h("p", {}, n.message), h("small", {}, `${dateTime(n.created_at)} · ${ago(n.created_at)}${n.is_read ? "" : " · unread"}`))))
      : h("p", { class: "note pad" }, "No notifications yet. Triggered alerts will appear here.")),
    h("div", { class: "nfoot" }, h("span", {}, "Browser pop-ups: ", h("b", {}, state)),
      supported() && Notification.permission !== "denied" ? h("button", { class: "mini", onclick: () => void toggleBrowser() }, browserOn() ? "Turn off" : "Turn on") : null,
      h("button", { class: "linkbtn", onclick: () => { close(); go("alerts"); } }, "Manage alerts →")));
}
function open() { st.open = true; $("#notifpanel").hidden = false; $("#bell").setAttribute("aria-expanded", "true"); renderPanel(); void pollNotifications(); }
function close() { st.open = false; $("#notifpanel").hidden = true; $("#bell").setAttribute("aria-expanded", "false"); }

export function initNotifications() {
  $("#bell").addEventListener("click", e => { e.stopPropagation(); if (st.open) close(); else open(); });
  document.addEventListener("click", e => { if (st.open && !$("#bellwrap").contains(e.target as Node)) close(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && st.open) { close(); $("#bell").focus(); } });
  session.onChange(u => {
    clearInterval(st.timer); st.items = []; st.unread = 0; close();
    if (u) { void pollNotifications(true); st.timer = setInterval(() => void pollNotifications(), config.notificationPollMs); }
    renderBadge();
  });
}
