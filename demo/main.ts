import { players, sampleValue, statLabels, type Player, type Stat } from "./fixtures";

type View = "board" | "card" | "results";
type Selection = { player: Player; stat: Stat };
const get = (id: string) => document.getElementById(id)!;
const content = get("content");
const views = get("views");
const filters = get("filters");
const search = document.querySelector<HTMLInputElement>("#search")!;
const storageKey = "basketball-forecast-lab-v1";
const labels = { board: "Forecast board", card: "Research card", results: "Results" };
let view: View = "board";
let stat: Stat = "PTS";
let selected = players[0];
const picks = new Map<string, Selection>();
const key = (player: Player, metric: Stat) => `${player.id}:${metric}`;
const display = (value: number) => value.toFixed(1);
const isStat = (value: unknown): value is Stat => typeof value === "string" && Object.hasOwn(statLabels, value);

try {
  const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
  if (Array.isArray(saved)) for (const item of saved) {
    if (typeof item !== "string") continue;
    const [id, metric] = item.split(":");
    const player = players.find((candidate) => candidate.id === id);
    if (player && isStat(metric)) picks.set(key(player, metric), { player, stat: metric });
  }
} catch {
  // Storage may be blocked. The working card remains available for this page session.
}

function show(next: View, focus = false) {
  view = next;
  render();
  if (focus) {
    const title = get("view-title");
    title.tabIndex = -1;
    title.focus();
  }
}

function detail(player: Player) {
  const forecast = player.forecast.stats[stat];
  const history = player.samples.slice(0, 7).reverse();
  const max = Math.max(1, ...history.map((sample) => sampleValue(sample, stat)));
  const saved = picks.has(key(player, stat));
  return `<aside class="inspector" aria-labelledby="player-detail">
    <p class="eyebrow">${player.team} · ${statLabels[stat]}</p>
    <h2 id="player-detail" tabindex="-1">${player.name}</h2>
    <div class="inspector-score"><strong>${display(forecast.point)}</strong><span>Forecast</span></div>
    <dl class="detail-numbers">
      <div><dt>Baseline</dt><dd>${display(forecast.baseline)}</dd></div>
      <div><dt>Estimated range</dt><dd>${forecast.interval ? `${display(forecast.interval.lower)}–${display(forecast.interval.upper)}` : "Unavailable"}</dd></div>
      <div><dt>Games in model</dt><dd>${player.forecast.sampleCount}</dd></div>
    </dl>
    <h3>Recent synthetic games</h3>
    <ol class="history">${history.map((sample) => {
      const value = sampleValue(sample, stat);
      const date = sample.startsAt.slice(5, 10);
      return `<li><span>${date}</span><meter min="0" max="${max}" value="${value}" aria-label="${statLabels[stat]} on ${date}">${value}</meter><strong>${value}</strong></li>`;
    }).join("")}</ol>
    <button class="primary" type="button" data-action="${saved ? "remove" : "save"}" data-id="${player.id}" data-stat="${stat}">${saved ? "Remove from card" : "Save to card"}</button>
  </aside>`;
}

function board() {
  const query = search.value.trim().toLowerCase();
  const found = players.filter((p) => `${p.name} ${p.team} ${p.code}`.toLowerCase().includes(query));
  if (found.length && !found.includes(selected)) selected = found[0];
  return `<div class="board-grid">
    <section aria-labelledby="players-title"><div class="section-heading">
      <h2 id="players-title">Players</h2><span>${found.length} of ${players.length} · ${statLabels[stat]}</span>
    </div>
    ${found.length ? `<div class="table-head"><span>Player</span><span>Forecast</span></div>
      <ul class="rows">${found.map((player) => `<li><button class="player" type="button" aria-pressed="${player === selected}" data-action="detail" data-id="${player.id}">
        <span><strong>${player.name}</strong><small>${player.team}</small></span>
        <strong class="forecast">${display(player.forecast.stats[stat].point)}</strong>
      </button></li>`).join("")}</ul>` : '<p class="empty">No players match this search.</p>'}
    </section>${found.length ? detail(selected) : ""}
  </div>`;
}

function savedViews() {
  const isResults = view === "results";
  if (!picks.size) return `<p class="empty">${isResults ? "Save a forecast on the Board to compare it with the synthetic final." : "Your card is empty. Open a player on the Board and save a forecast."}</p><button class="primary" type="button" data-action="board">Back to board</button>`;
  return `<div class="section-heading"><h2>${isResults ? "Saved forecast vs. synthetic final" : "Saved forecasts"}</h2><span>${picks.size} saved</span></div>
    <ul class="rows saved">${[...picks.values()].map(({ player, stat: metric }) => {
    const projected = player.forecast.stats[metric].point;
    const actual = player.actual[metric];
    return `<li><span><strong>${player.name}</strong><small>${statLabels[metric]} · ${player.code}</small></span>
      <span class="paired"><span>Forecast <strong>${display(projected)}</strong></span>
      ${isResults ? `<span>Synthetic final <strong>${actual}</strong></span><span>Absolute error <strong>${display(Math.abs(actual - projected))}</strong></span>`
      : `<button type="button" data-action="remove" data-id="${player.id}" data-stat="${metric}" aria-label="Remove ${player.name} ${statLabels[metric]}">Remove</button>`}
      </span></li>`;
  }).join("")}</ul>`;
}

function render() {
  get("view-title").textContent = labels[view];
  get("count").textContent = String(picks.size);
  filters.hidden = view !== "board";
  for (const tab of views.querySelectorAll("button")) {
    if (tab.dataset.view === view) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
  }
  content.innerHTML = view === "board" ? board() : savedViews();
}

views.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const next = event.target.closest<HTMLButtonElement>("button")?.dataset.view;
  if (next === "board" || next === "card" || next === "results") show(next);
});
filters.addEventListener("change", (event) => {
  if (event.target instanceof HTMLInputElement && event.target.name === "stat" && isStat(event.target.value)) {
    stat = event.target.value;
    render();
  }
});
search.addEventListener("input", render);
content.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const button = event.target.closest<HTMLButtonElement>("button[data-action]");
  if (!button) return;
  const { action, id, stat: metric } = button.dataset;
  if (action === "board") { show("board", true); return; }
  const player = players.find((p) => p.id === id);
  if (!player) return;
  if (action === "detail") {
    selected = player;
    render();
    get("player-detail").focus();
    return;
  }
  if (!isStat(metric)) return;
  if (action === "save") picks.set(key(player, metric), { player, stat: metric });
  else if (action === "remove") picks.delete(key(player, metric));
  else return;
  try { localStorage.setItem(storageKey, JSON.stringify([...picks.keys()])); } catch { /* Session-only card. */ }
  render();
  get("status").textContent = `${player.name} ${statLabels[metric].toLowerCase()} ${action === "save" ? "saved" : "removed"}.`;
  if (view === "board") content.querySelector<HTMLButtonElement>(".primary")?.focus();
  else {
    const next = content.querySelector<HTMLButtonElement>("button");
    if (next) next.focus();
    else show(view, true);
  }
});
render();
