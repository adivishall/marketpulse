// Single place to change the backend address (or set window.MP_API_BASE before this script).
const API_BASE = window.MP_API_BASE || "http://127.0.0.1:5000";

const Token = {
  get() { try { return localStorage.getItem("mp_token"); } catch { return null; } },
  set(t) { try { localStorage.setItem("mp_token", t); } catch {} },
  clear() { try { localStorage.removeItem("mp_token"); } catch {} },
};

class ApiError extends Error {
  constructor(message, status, code, detail) { super(message); this.status = status; this.code = code; this.detail = detail; }
}

async function apiReq(method, path, body) {
  const headers = { Accept: "application/json" };
  const t = Token.get();
  if (t) headers.Authorization = "Bearer " + t;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let r;
  try {
    r = await fetch(API_BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw new ApiError(`Could not reach the server for ${path}. Is Flask running at ${API_BASE}?`, 0, "NETWORK");
  }
  if (r.status === 204) return null;
  let data = null;
  try { data = await r.json(); } catch { /* non-JSON body */ }
  if (!r.ok) {
    const er = data && data.error;
    if (r.status === 401 && t) document.dispatchEvent(new CustomEvent("mp:unauthorized"));
    throw new ApiError((er && er.message) || `${path} → HTTP ${r.status}`, r.status, er && er.code, er);
  }
  return data;
}
const apiGet = path => apiReq("GET", path);
const apiPost = (path, body = {}) => apiReq("POST", path, body);
const enc = encodeURIComponent;

const Api = {
  // existing market data
  companies: () => apiGet("/api/companies"),
  quotes: () => apiGet("/api/quotes"),
  sectors: () => apiGet("/api/sectors"),
  company: id => apiGet("/api/company/" + enc(id)),
  prices: (id, limit) => apiGet(`/api/stock-prices?company_id=${enc(id)}&limit=${enc(limit)}`),
  allPrices: () => apiGet("/api/stock-prices?limit=100000"),
  devInfo: () => apiGet("/api/dev/info"),

  // auth
  login: (username, password) => apiPost("/api/auth/login", { username, password }),
  register: (username, password) => apiPost("/api/auth/register", { username, password }),
  logout: () => apiPost("/api/auth/logout"),
  me: () => apiGet("/api/auth/me"),

  // portfolio-shaped endpoints; `acct` is a path config from Accounts.personal / Accounts.competition(id)
  summary: acct => apiGet(acct.summary),
  lots: acct => apiGet(acct.base + "/lots"),
  lot: (acct, id) => apiGet(acct.base + "/lots/" + enc(id)),
  transactions: acct => apiGet(acct.base + "/transactions"),
  trade: (acct, company_id, side, quantity) => apiPost(acct.base + "/trades", { company_id, side, quantity }),

  // smart alerts + notifications
  alerts: () => apiGet("/api/alerts"),
  createAlert: body => apiPost("/api/alerts", body),
  updateAlert: (id, body) => apiReq("PATCH", "/api/alerts/" + enc(id), body),
  pauseAlert: id => apiPost(`/api/alerts/${enc(id)}/pause`),
  resumeAlert: id => apiPost(`/api/alerts/${enc(id)}/resume`),
  deleteAlert: id => apiReq("DELETE", "/api/alerts/" + enc(id)),
  notifications: (q = "") => apiGet("/api/notifications" + q),
  readNotification: id => apiPost(`/api/notifications/${enc(id)}/read`),
  readAllNotifications: () => apiPost("/api/notifications/read-all"),

  // trading arena
  competitions: () => apiGet("/api/competitions"),
  competition: id => apiGet("/api/competitions/" + enc(id)),
  createCompetition: body => apiPost("/api/competitions", body),
  joinCompetition: (id, invitation_code) => apiPost(`/api/competitions/${enc(id)}/join`, invitation_code ? { invitation_code } : {}),
  joinByCode: invitation_code => apiPost("/api/competitions/join-by-code", { invitation_code }),
  leaderboard: id => apiGet(`/api/competitions/${enc(id)}/leaderboard`),
  regenerateCode: id => apiPost(`/api/competitions/${enc(id)}/invitation-code`),
};

const Accounts = {
  personal: { kind: "personal", base: "/api/portfolio", summary: "/api/portfolio" },
  competition: id => ({ kind: "competition", id, base: "/api/competitions/" + enc(id), summary: `/api/competitions/${enc(id)}/portfolio` }),
};
