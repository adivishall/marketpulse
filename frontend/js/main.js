// Boot: market data (existing views), dev-server info, sign-in state, then the route in the URL hash.
(async () => {
  const market = load();
  try {
    const info = await Api.devInfo();
    window.MP_MAX_QUOTE_AGE = info.max_quote_age_minutes;
    const p = $("#devpill"); p.hidden = false; p.title = info.data;
  } catch { /* production backend: no dev endpoint */ }
  await Promise.allSettled([market, Auth.init()]);
  route();
})();
