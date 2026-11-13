(() => {
  const instances = new Map();

  function kill(id) {
    const chart = instances.get(id);
    if (chart) {
      chart.destroy();
      instances.delete(id);
    }
  }

  function make(id, config) {
    const canvas = document.getElementById(id);
    if (!canvas || typeof Chart === "undefined") return;
    kill(id);
    instances.set(id, new Chart(canvas, config));
  }

  const baseOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index", intersect: false },
    plugins: {
      legend: { labels: { color: "#c7d3e5", usePointStyle: true, boxWidth: 8 } },
      tooltip: { callbacks: {
        label(context) {
          const value = context.parsed.y;
          return `${context.dataset.label}: ${value == null ? "—" : "₹" + Number(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        }
      }}
    },
    scales: {
      x: { ticks: { color: "#8a9bb5", maxTicksLimit: 10 }, grid: { color: "rgba(138,155,181,.10)" } },
      y: { ticks: { color: "#8a9bb5", callback: value => "₹" + Number(value).toLocaleString("en-IN") }, grid: { color: "rgba(138,155,181,.12)" } }
    }
  };

  function chronological(records) {
    return [...records].sort((a, b) => {
      const da = new Date(a.trade_date).getTime();
      const db = new Date(b.trade_date).getTime();
      return (Number.isNaN(da) ? 0 : da) - (Number.isNaN(db) ? 0 : db);
    });
  }

  function price(id, records, includeOhlc = false) {
    const data = chronological(records);
    const labels = data.map(r => {
      const d = new Date(r.trade_date);
      return Number.isNaN(d.getTime()) ? String(r.trade_date ?? "—") : d.toLocaleDateString("en-IN");
    });
    const series = [{
      label: "Close",
      data: data.map(r => r.close_price == null ? null : Number(r.close_price)),
      borderColor: "#22d3ee",
      backgroundColor: "rgba(34,211,238,.12)",
      fill: true,
      tension: .25,
      pointRadius: data.length > 100 ? 0 : 2,
      borderWidth: 2,
      spanGaps: true
    }];
    if (includeOhlc) {
      [
        ["Open", "open_price", "#a78bfa"],
        ["High", "high_price", "#10b981"],
        ["Low", "low_price", "#ef4444"]
      ].forEach(([label, key, color]) => series.push({
        label, data: data.map(r => r[key] == null ? null : Number(r[key])),
        borderColor: color, backgroundColor: color, tension: .2,
        pointRadius: 0, borderWidth: 1.5, fill: false, spanGaps: true
      }));
    }
    make(id, {
      type: "line",
      data: { labels, datasets: series },
      options: { ...baseOptions, scales: {
        ...baseOptions.scales,
        y: { ...baseOptions.scales.y, beginAtZero: false }
      }}
    });
  }

  function doughnut(id, labels, values) {
    make(id, {
      type: "doughnut",
      data: {
        labels,
        datasets: [{
          data: values.map(v => Number(v) || 0),
          backgroundColor: ["#22d3ee", "#10b981", "#818cf8", "#f59e0b", "#f87171", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#fbbf24"],
          borderColor: "#111c30",
          borderWidth: 3
        }]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { color: "#c7d3e5", padding: 16, usePointStyle: true } } }
      }
    });
  }

  function bar(id, labels, values) {
    make(id, {
      type: "bar",
      data: { labels, datasets: [{
        label: "Average stored quote (₹)",
        data: values,
        backgroundColor: "rgba(34,211,238,.72)",
        borderColor: "#22d3ee",
        borderWidth: 1,
        borderRadius: 5
      }]},
      options: { ...baseOptions, plugins: { ...baseOptions.plugins, legend: { display: false } } }
    });
  }

  const PALETTE = ["#22d3ee", "#10b981", "#818cf8", "#f59e0b", "#f87171", "#38bdf8", "#a78bfa", "#34d399", "#fb7185", "#fbbf24", "#94a3b8"];
  const rupee = v => "₹" + Number(v).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // Portfolio allocation by market value (last slice is cash, drawn grey).
  function alloc(id, labels, values) {
    const total = values.reduce((a, b) => a + (Number(b) || 0), 0) || 1;
    make(id, {
      type: "doughnut",
      data: { labels, datasets: [{ data: values.map(v => Number(v) || 0),
        backgroundColor: labels.map((l, i) => l === "Cash" ? "#475569" : PALETTE[i % (PALETTE.length - 1)]),
        borderColor: "#111c30", borderWidth: 2 }] },
      options: { responsive: true, maintainAspectRatio: false, cutout: "62%",
        plugins: { legend: { position: "right", labels: { color: "#c7d3e5", usePointStyle: true, boxWidth: 8 } },
          tooltip: { callbacks: { label: c => `${c.label}: ${rupee(c.parsed)} (${(c.parsed / total * 100).toFixed(1)}%)` } } } }
    });
  }

  // Profit/loss bars: green above zero, red below.
  function plBar(id, labels, values) {
    const v = values.map(x => x == null ? null : Number(x));
    make(id, {
      type: "bar",
      data: { labels, datasets: [{ label: "Unrealized P/L", data: v, borderRadius: 4,
        backgroundColor: v.map(x => x >= 0 ? "rgba(16,185,129,.75)" : "rgba(239,68,68,.75)") }] },
      options: { ...baseOptions, plugins: { ...baseOptions.plugins, legend: { display: false },
        tooltip: { callbacks: { label: c => (c.parsed.y >= 0 ? "+" : "−") + rupee(Math.abs(c.parsed.y)) } } } }
    });
  }

  window.Charts = { price, doughnut, bar, alloc, plBar, kill };
})();
