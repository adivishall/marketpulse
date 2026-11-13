// Sign-in state. The backend issues a bearer token (see backend-handoff/API_CONTRACT.md).
const Auth = {
  user: null,
  listeners: [],
  onChange(fn) { this.listeners.push(fn); },
  emit() { renderUserBox(); this.listeners.forEach(fn => { try { fn(this.user); } catch (e) { console.error(e); } }); },
  async init() {
    if (Token.get()) {
      try { this.user = await Api.me(); } catch (e) { if (e.status === 401) Token.clear(); this.user = null; }
    }
    this.emit();
  },
  async login(u, p) { const r = await Api.login(u, p); Token.set(r.token); this.user = r.user; this.emit(); },
  async register(u, p) { const r = await Api.register(u, p); Token.set(r.token); this.user = r.user; this.emit(); },
  async logout() { try { await Api.logout(); } catch {} Token.clear(); this.user = null; this.emit(); },
  isAdmin() { return !!(this.user && this.user.roles.includes("admin")); },
};

document.addEventListener("mp:unauthorized", () => { if (Auth.user) { Token.clear(); Auth.user = null; Auth.emit(); toast("Your session ended. Please sign in again.", "warn"); } });

function renderUserBox() {
  const box = $("#userbox"); box.replaceChildren();
  $("#bellwrap").hidden = !Auth.user;
  if (!Auth.user) { box.append(h("button", { class: "btn", onclick: () => openLogin() }, "Sign in")); return; }
  const u = Auth.user;
  box.append(h("div", { class: "who" }, h("span", { class: "avatar", "aria-hidden": "true" }, u.username[0].toUpperCase()),
    h("span", {}, h("b", {}, u.username), u.roles.length ? h("small", {}, u.roles.join(", ")) : null)),
    h("button", { class: "ghost", onclick: () => Auth.logout() }, "Sign out"));
}

function openLogin(reason) {
  let mode = "login";
  const user = h("input", { autocomplete: "username", required: true, minlength: 3 });
  const pass = h("input", { type: "password", autocomplete: "current-password", required: true });
  const err = formError();
  const submit = h("button", { class: "btn", type: "submit" }, "Sign in");
  const swap = h("button", { type: "button", class: "linkbtn", onclick: () => {
    mode = mode === "login" ? "register" : "login";
    submit.textContent = mode === "login" ? "Sign in" : "Create account";
    swap.textContent = mode === "login" ? "New here? Create an account" : "Have an account? Sign in";
    pass.autocomplete = mode === "login" ? "current-password" : "new-password"; showErr(err, null);
  } }, "New here? Create an account");
  const form = h("form", { class: "stack", onsubmit: async e => {
    e.preventDefault(); showErr(err, null);
    try {
      await busy(submit, () => mode === "login" ? Auth.login(user.value, pass.value) : Auth.register(user.value, pass.value));
      m.close(); toast(`Signed in as ${Auth.user.username}`, "ok");
    } catch (ex) { showErr(err, ex); }
  } }, reason && h("p", { class: "mtext" }, reason), field("Username", user), field("Password", pass, "At least 8 characters for new accounts."), err,
    h("div", { class: "mfoot" }, swap, submit));
  const m = Modal.open("Sign in to MarketPulse", form);
  setTimeout(() => user.focus());
}

// Gate a feature view behind sign-in. Returns true when signed in.
function requireSignIn(container, what) {
  if (Auth.user) return true;
  container.replaceChildren(emptyState(`Sign in to use ${what}`, "Your portfolio, alerts and competitions are private to your account.",
    h("button", { class: "btn", onclick: () => openLogin() }, "Sign in")));
  return false;
}
