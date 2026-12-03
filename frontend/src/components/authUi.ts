import { mockApi } from "../api";
import { featureOn } from "../config";
import { $, h, mount } from "../lib/dom";
import { session } from "../state/session";
import { busy, emptyState, field, formError, openModal, showError, toast } from "./ui";

export function renderUserBox() {
  const box = $("#userbox");
  $("#bellwrap").hidden = !session.user || !featureOn("notifications");
  if (!session.user) { mount(box, h("button", { class: "btn", onclick: () => openLogin() }, "Sign in")); return; }
  const u = session.user;
  mount(box, h("div", { class: "who" }, h("span", { class: "avatar", "aria-hidden": "true" }, u.username[0].toUpperCase()),
    h("span", { class: "whoname" }, h("b", {}, u.username), h("small", {}, u.roles.includes("admin") ? "Admin · Trader" : u.roles.length ? u.roles.join(", ") : "Trader"))),
    h("button", { class: "ghost", onclick: () => void session.logout() }, "Sign out"));
}

export function openLogin(reason?: string) {
  let mode: "login" | "register" = "login";
  const user = h("input", { autocomplete: "username", required: true, minlength: 3, maxlength: 30, name: "username" });
  const pass = h("input", { type: "password", autocomplete: "current-password", required: true, name: "password" });
  const err = formError();
  const submit = h("button", { class: "btn", type: "submit" }, "Sign in");
  const swap = h("button", { type: "button", class: "linkbtn", onclick: () => {
    mode = mode === "login" ? "register" : "login";
    submit.textContent = mode === "login" ? "Sign in" : "Create account";
    swap.textContent = mode === "login" ? "New here? Create an account" : "Have an account? Sign in";
    pass.autocomplete = mode === "login" ? "current-password" : "new-password"; showError(err, null);
  } }, "New here? Create an account");
  const demo = mockApi ? h("div", { class: "demobox" }, h("b", {}, "Demo mode accounts"), h("ul", {}, mockApi.demoAccounts().map(d =>
    h("li", {}, h("button", { type: "button", class: "linkbtn", onclick: () => { user.value = d.username; pass.value = d.password; } }, d.username), ` · ${d.note}`))),
    h("small", {}, "Mock data only. Nothing is sent to a server.")) : null;
  const form = h("form", { class: "stack", onsubmit: async (e: Event) => {
    e.preventDefault(); showError(err, null);
    if (mode === "register" && pass.value.length < 8) { showError(err, "Password must be at least 8 characters."); return; }
    try {
      await busy(submit, () => mode === "login" ? session.login(user.value, pass.value) : session.register(user.value, pass.value));
      m.close(); toast(`Signed in as ${session.user?.username}`, "ok");
    } catch (ex) { showError(err, ex); }
  } }, reason ? h("p", { class: "mtext" }, reason) : null, demo, field("Username", user), field("Password", pass, "At least 8 characters for new accounts."), err,
    h("div", { class: "mfoot" }, swap, submit));
  const m = openModal("Sign in to MarketPulse", form);
  setTimeout(() => user.focus());
}

/** Shows a sign-in prompt in `container` when signed out. Returns true when signed in. */
export function requireSignIn(container: HTMLElement, what: string): boolean {
  if (session.user) return true;
  mount(container, emptyState(`Sign in to use ${what}`, "Your portfolio, alerts and competitions are private to your account.",
    h("button", { class: "btn", onclick: () => openLogin() }, "Sign in")));
  return false;
}
