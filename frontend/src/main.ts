import "@fontsource-variable/plus-jakarta-sans";
import "./styles/base.css";
import "./styles/features.css";
import { api } from "./api";
import { handleHash, route } from "./router";
import { session } from "./state/session";
import { initOverview, loadMarket } from "./pages/overview";
import { initPortfolio } from "./pages/portfolio";
import { initAlerts, refreshAlertsIfOpen } from "./pages/alerts";
import { initArena } from "./pages/arena";
import { renderUserBox } from "./components/authUi";
import { initNotifications, onNewNotifications, pollNotifications } from "./components/notifications";
import { initDemoPanel } from "./components/demoPanel";
import { featureOn } from "./config";

const PRIVATE_VIEWS = new Set(["portfolio", "alerts", "arena"]);

initOverview();
initPortfolio();
// Pages whose backend routes are not built yet are left out (VITE_DISABLED_FEATURES).
for (const f of ["alerts", "arena"] as const) {
  if (!featureOn(f)) document.querySelectorAll(`.rail a[data-v="${f}"], .sections a[data-section="${f}"]`).forEach(a => a.remove());
}
if (featureOn("alerts")) initAlerts();
if (featureOn("arena")) initArena();
if (featureOn("notifications")) {
  initNotifications();
  if (featureOn("alerts")) onNewNotifications(refreshAlertsIfOpen);
}
initDemoPanel(() => { void loadMarket(); if (featureOn("notifications")) void pollNotifications(); if (PRIVATE_VIEWS.has(route.view)) handleHash(); });

session.onChange(() => { renderUserBox(); if (PRIVATE_VIEWS.has(route.view)) handleHash(); });
window.addEventListener("hashchange", handleHash);
document.documentElement.dataset.apiMode = api.mode;

(async () => {
  renderUserBox();
  await Promise.allSettled([loadMarket(), session.init()]);
  handleHash();
})();
