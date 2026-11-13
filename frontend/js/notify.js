// In-app notification centre (bell in the header) + optional browser notifications.
// Browser permission is requested ONLY when the user clicks "Turn on" here.
const Notify = (() => {
  const POLL_MS = 30000;
  const st = { items: [], unread: 0, timer: null, open: false };
  const key = k => `mp_${k}_${Auth.user ? Auth.user.user_id : 0}`;
  const store = { get: k => { try { return localStorage.getItem(key(k)); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(key(k), v); } catch {} } };
  const supported = () => "Notification" in window;
  const browserOn = () => supported() && Notification.permission === "granted" && store.get("browser") === "1";

  async function poll(first = false) {
    if (!Auth.user) return;
    let r;
    try { r = await Api.notifications("?limit=30"); } catch { return; }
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
      Alerts.refreshIfOpen();
    }
  }

  function renderBadge() {
    const b = $("#bellcount");
    b.hidden = !st.unread; b.textContent = st.unread > 99 ? "99+" : String(st.unread);
    $("#bell").setAttribute("aria-label", `Notifications, ${st.unread} unread`);
  }

  async function markRead(n) {
    if (n.is_read) return;
    try { await Api.readNotification(n.notification_id); n.is_read = true; st.unread = Math.max(0, st.unread - 1); renderBadge(); renderPanel(); } catch (e) { toast(e.message, "err"); }
  }
  async function markAll() {
    try { await Api.readAllNotifications(); st.items.forEach(n => n.is_read = true); st.unread = 0; renderBadge(); renderPanel(); } catch (e) { toast(e.message, "err"); }
  }
  async function toggleBrowser() {
    if (!supported()) { toast("This browser does not support notifications.", "warn"); return; }
    if (browserOn()) { store.set("browser", "0"); renderPanel(); return; }
    const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (p === "granted") { store.set("browser", "1"); toast("Browser notifications on for alerts that ask for them.", "ok"); }
    else toast("Browser notifications are blocked. Allow them in your browser's site settings to use this.", "warn");
    renderPanel();
  }

  function renderPanel() {
    const p = $("#notifpanel");
    const bstate = !supported() ? "Not supported" : browserOn() ? "On" : Notification.permission === "denied" ? "Blocked" : "Off";
    p.replaceChildren(
      h("div", { class: "nhead" }, h("b", {}, "Notifications"), h("button", { class: "linkbtn", disabled: !st.unread, onclick: markAll }, "Mark all as read")),
      h("div", { class: "nlist" }, st.items.length ? st.items.map(n => h("button", { class: "nitem" + (n.is_read ? "" : " unread"), onclick: () => markRead(n) },
        h("span", { class: "dot", "aria-hidden": "true" }), h("div", {}, h("b", {}, n.title), h("p", {}, n.message), h("small", {}, dt(n.created_at) + " · " + ago(n.created_at)))))
        : h("p", { class: "note pad" }, "No notifications yet. Triggered alerts will appear here.")),
      h("div", { class: "nfoot" }, h("span", {}, "Browser pop-ups: ", h("b", {}, bstate)),
        supported() && Notification.permission !== "denied" && h("button", { class: "mini", onclick: toggleBrowser }, browserOn() ? "Turn off" : "Turn on"),
        h("button", { class: "linkbtn", onclick: () => { close(); show("alerts"); } }, "Manage alerts →")));
  }

  function open() { st.open = true; $("#notifpanel").hidden = false; $("#bell").setAttribute("aria-expanded", "true"); renderPanel(); poll(); }
  function close() { st.open = false; $("#notifpanel").hidden = true; $("#bell").setAttribute("aria-expanded", "false"); }

  $("#bell").addEventListener("click", e => { e.stopPropagation(); st.open ? close() : open(); });
  document.addEventListener("click", e => { if (st.open && !$("#bellwrap").contains(e.target)) close(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && st.open) close(); });

  Auth.onChange(u => {
    clearInterval(st.timer); st.items = []; st.unread = 0; close();
    if (u) { poll(true); st.timer = setInterval(poll, POLL_MS); }
    renderBadge();
  });
  return { poll };
})();
