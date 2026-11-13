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

const PRIVATE_VIEWS = new Set(["portfolio", "alerts", "arena"]);

initOverview();
initPortfolio();
initAlerts();
initArena();
initNotifications();
onNewNotifications(refreshAlertsIfOpen);
initDemoPanel(() => { void loadMarket(); void pollNotifications(); if (PRIVATE_VIEWS.has(route.view)) handleHash(); });

session.onChange(() => { renderUserBox(); if (PRIVATE_VIEWS.has(route.view)) handleHash(); });
window.addEventListener("hashchange", handleHash);
document.documentElement.dataset.apiMode = api.mode;

(async () => {
  renderUserBox();
  await Promise.allSettled([loadMarket(), session.init()]);
  handleHash();
})();
