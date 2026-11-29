// GitHub istatistik kartlarını (private repolar dahil) üretir.
// Tasarım: github-readme-stats + github-readme-streak-stats "merko" teması.
// Kullanım: GH_TOKEN=<classic PAT: repo, read:user> node scripts/generate.mjs

import { writeFile, mkdir } from "node:fs/promises";

const TOKEN = process.env.GH_TOKEN;
if (!TOKEN) throw new Error("GH_TOKEN tanımlı değil");

const THEME = {
  bg: "#0a0f0b",
  border: "#e4e2e2",
  title: "#abd200",
  icon: "#b7d364",
  text: "#68b587",
  ring: "#b7d364",
  fire: "#b7d364",
  dim: "#68b587",
};
const FONT = "'Segoe UI', Ubuntu, 'Helvetica Neue', Sans-Serif";

// Dil kartı: derleme/yapılandırma dilleri senin yazdığın kodu temsil etmez
const EXCLUDED_LANGS = new Set(["CMake", "Makefile", "Linker Script", "Dockerfile", "Assembly", "HCL", "Mako"]);
const LANG_COUNT = 6;
// Ağırlık: byte^0.5 * repoSayısı^0.5 (github-readme-stats'in önerdiği denge; tek bir dev kütüphane tabloyu domine etmez)
const SIZE_WEIGHT = 0.5, COUNT_WEIGHT = 0.5;

async function gql(query, variables = {}) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { Authorization: `bearer ${TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

// ---------- Veri ----------

async function fetchData() {
  const base = await gql(`{
    viewer {
      login name
      followers { totalCount }
      pullRequests { totalCount }
      issues { totalCount }
      repositoriesContributedTo(first: 1, contributionTypes: [COMMIT, PULL_REQUEST, ISSUE, REPOSITORY]) { totalCount }
      contributionsCollection { contributionYears totalPullRequestReviewContributions }
    }
  }`);
  const v = base.viewer;

  // Yıldızlar + diller: sahibi olunan tüm repolar (private dahil, fork hariç)
  let stars = 0, repoCount = 0, cursor = null;
  const langs = new Map(); // name -> { size, count, color }
  do {
    const d = await gql(
      `query($c: String) { viewer { repositories(first: 100, after: $c, ownerAffiliations: OWNER) { totalCount
        nodes { stargazerCount isFork
          languages(first: 20, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } } }
        pageInfo { hasNextPage endCursor } } } }`,
      { c: cursor }
    );
    const r = d.viewer.repositories;
    repoCount = r.totalCount;
    for (const repo of r.nodes) {
      stars += repo.stargazerCount;
      if (repo.isFork) continue;
      for (const { size, node } of repo.languages.edges) {
        if (EXCLUDED_LANGS.has(node.name)) continue;
        const l = langs.get(node.name) ?? { size: 0, count: 0, color: node.color };
        l.size += size;
        l.count += 1;
        langs.set(node.name, l);
      }
    }
    cursor = r.pageInfo.hasNextPage ? r.pageInfo.endCursor : null;
  } while (cursor);

  // Yıl yıl katkı takvimi + commit sayıları
  let commits = 0;
  const days = new Map();
  for (const year of v.contributionsCollection.contributionYears) {
    const d = await gql(
      `query($from: DateTime!, $to: DateTime!) { viewer { contributionsCollection(from: $from, to: $to) {
        totalCommitContributions restrictedContributionsCount
        contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }`,
      { from: `${year}-01-01T00:00:00Z`, to: `${year}-12-31T23:59:59Z` }
    );
    const cc = d.viewer.contributionsCollection;
    // Token'ın göremediği private repolardaki katkılar "restricted" olarak gelir; bunlar da sayılır
    commits += cc.totalCommitContributions + cc.restrictedContributionsCount;
    for (const w of cc.contributionCalendar.weeks)
      for (const day of w.contributionDays) days.set(day.date, day.contributionCount);
  }

  return {
    name: v.name || v.login,
    login: v.login,
    stars,
    repos: repoCount,
    commits,
    prs: v.pullRequests.totalCount,
    issues: v.issues.totalCount,
    reviews: v.contributionsCollection.totalPullRequestReviewContributions,
    contributedTo: v.repositoriesContributedTo.totalCount,
    followers: v.followers.totalCount,
    langs,
    // Takvim yıl sonuna kadar gelecek günleri de döndürür; bugünden (İstanbul saati) sonrasını at
    days: [...days.entries()]
      .filter(([date]) => date <= new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Istanbul" }))
      .sort(([a], [b]) => a.localeCompare(b)),
  };
}

// ---------- Hesaplamalar ----------

// github-readme-stats'in eski (2023 öncesi, v2) sıralama algoritması
function normalcdf(mean, sigma, to) {
  const z = (to - mean) / Math.sqrt(2 * sigma * sigma);
  const t = 1 / (1 + 0.3275911 * Math.abs(z));
  const [a1, a2, a3, a4, a5] = [0.254829592, -0.284496736, 1.421413741, -1.453152027, 1.061405429];
  const erf = 1 - ((((a5 * t + a4) * t + a3) * t + a2) * t + a1) * t * Math.exp(-z * z);
  return 0.5 * (1 + Math.sign(z || 1) * erf);
}

function calculateRank({ repos, commits, contributedTo, followers, prs, issues, stars }) {
  const O = { commits: 1.65, contribs: 1.65, issues: 1, stars: 0.75, prs: 0.5, followers: 0.45, repos: 1 };
  const ALL_OFFSETS = O.contribs + O.issues + O.stars + O.prs + O.followers + O.repos;
  const [S, AA, A2, A3] = [1, 25, 45, 60];
  const TOTAL_VALUES = S + A2 + A3 + 100;
  const score =
    (commits * O.commits + contributedTo * O.contribs + issues * O.issues + stars * O.stars +
      prs * O.prs + followers * O.followers + repos * O.repos) / 100;
  const pct = normalcdf(score, TOTAL_VALUES, ALL_OFFSETS) * 100;
  const level = pct < S ? "S+" : pct < AA ? "S" : pct < A2 ? "A++" : pct < A3 ? "A+" : "B+";
  return { level, percentile: pct };
}

function calculateStreaks(days) {
  // Bugün henüz katkı yoksa seri bozulmuş sayılmaz (streak-stats davranışı)
  const total = days.reduce((s, [, c]) => s + c, 0);
  const firstDate = days.find(([, c]) => c > 0)?.[0] ?? days[0][0];

  let longest = { len: 0, start: null, end: null };
  let run = { len: 0, start: null };
  for (const [date, c] of days) {
    if (c > 0) {
      if (run.len === 0) run.start = date;
      run.len++;
      if (run.len > longest.len) longest = { len: run.len, start: run.start, end: date };
    } else run.len = 0;
  }

  let i = days.length - 1;
  if (days[i][1] === 0) i--;
  let current = { len: 0, start: null, end: null };
  if (i >= 0 && days[i][1] > 0) {
    current.end = days[i][0];
    while (i >= 0 && days[i][1] > 0) { current.len++; current.start = days[i][0]; i--; }
  }
  return { total, firstDate, lastDate: days[days.length - 1][0], current, longest };
}

// ---------- SVG yardımcıları ----------

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const kFormat = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k` : String(n));
const nFormat = (n) => n.toLocaleString("en-US");
const fmtDate = (iso, withYear = true) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", {
    day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC",
  });

const ICONS = {
  star: `<path fill-rule="evenodd" d="M8 .25a.75.75 0 01.673.418l1.882 3.815 4.21.612a.75.75 0 01.416 1.279l-3.046 2.97.719 4.192a.75.75 0 01-1.088.791L8 12.347l-3.766 1.98a.75.75 0 01-1.088-.79l.72-4.194L.818 6.374a.75.75 0 01.416-1.28l4.21-.611L7.327.668A.75.75 0 018 .25zm0 2.445L6.615 5.5a.75.75 0 01-.564.41l-3.097.45 2.24 2.184a.75.75 0 01.216.664l-.528 3.084 2.769-1.456a.75.75 0 01.698 0l2.77 1.456-.53-3.084a.75.75 0 01.216-.664l2.24-2.183-3.096-.45a.75.75 0 01-.564-.41L8 2.694v.001z"/>`,
  commits: `<path fill-rule="evenodd" d="M1.643 3.143L.427 1.927A.25.25 0 000 2.104V5.75c0 .138.112.25.25.25h3.646a.25.25 0 00.177-.427L2.715 4.215a6.5 6.5 0 11-1.18 4.458.75.75 0 10-1.493.154 8.001 8.001 0 101.6-5.684zM7.75 4a.75.75 0 01.75.75v2.992l2.028.812a.75.75 0 01-.557 1.392l-2.5-1A.75.75 0 017 8.25v-3.5A.75.75 0 017.75 4z"/>`,
  prs: `<path fill-rule="evenodd" d="M7.177 3.073L9.573.677A.25.25 0 0110 .854v4.792a.25.25 0 01-.427.177L7.177 3.427a.25.25 0 010-.354zM3.75 2.5a.75.75 0 100 1.5.75.75 0 000-1.5zm-2.25.75a2.25 2.25 0 113 2.122v5.256a2.251 2.251 0 11-1.5 0V5.372A2.25 2.25 0 011.5 3.25zM11 2.5h-1V4h1a1 1 0 011 1v5.628a2.251 2.251 0 101.5 0V5A2.5 2.5 0 0011 2.5zm1 10.25a.75.75 0 111.5 0 .75.75 0 01-1.5 0zM3.75 12a.75.75 0 100 1.5.75.75 0 000-1.5z"/>`,
  issues: `<path d="M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z"/><path fill-rule="evenodd" d="M8 0a8 8 0 100 16A8 8 0 008 0zM1.5 8a6.5 6.5 0 1113 0 6.5 6.5 0 01-13 0z"/>`,
  repo: `<path fill-rule="evenodd" d="M2 2.5A2.5 2.5 0 014.5 0h8.75a.75.75 0 01.75.75v12.5a.75.75 0 01-.75.75h-2.5a.75.75 0 110-1.5h1.75v-2h-8a1 1 0 00-.714 1.7.75.75 0 01-1.072 1.05A2.495 2.495 0 012 11.5v-9zm10.5-1V9h-8c-.356 0-.694.074-1 .208V2.5a1 1 0 011-1h8zM5 12.25v3.25a.25.25 0 00.4.2l1.45-1.087a.25.25 0 01.3 0L8.6 15.7a.25.25 0 00.4-.2v-3.25a.25.25 0 00-.25-.25h-3.5a.25.25 0 00-.25.25z"/>`,
};

// ---------- Kart 1: Genel istatistikler ----------

function statsCard(d) {
  const { level, percentile } = calculateRank(d);
  const rows = [
    ["star", "Total Stars Earned", d.stars],
    ["commits", "Total Commits", d.commits],
    ["prs", "Total PRs", d.prs],
    ["issues", "Total Issues", d.issues],
    ["repo", "Contributed to (last year)", d.contributedTo],
  ];
  const W = 467, H = 195;
  const R = 40, C = 2 * Math.PI * R;
  const dash = C * (percentile / 100); // halka dolulugu = 100 - yuzdelik (orijinal kartla ayni)

  const rowSvg = rows
    .map(([icon, label, value], i) => `
    <g transform="translate(25, ${55 + i * 25})">
      <svg x="0" y="0" width="16" height="16" viewBox="0 0 16 16" fill="${THEME.icon}">${ICONS[icon]}</svg>
      <text class="stat" x="25" y="12.5">${esc(label)}:</text>
      <text class="stat bold" x="219.01" y="12.5">${kFormat(value)}</text>
    </g>`)
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" role="img" aria-labelledby="title">
  <title id="title">${esc(d.name)}'s GitHub Stats</title>
  <style>
    .header { font: 600 18px ${FONT}; fill: ${THEME.title}; }
    .stat { font: 600 14px ${FONT}; fill: ${THEME.text}; }
    .bold { font-weight: 700; }
    .rank-text { font: 800 24px ${FONT}; fill: ${THEME.text}; }
    .rank-ring { stroke: ${THEME.ring}; fill: none; stroke-width: 6; opacity: 0.2; }
    .rank-progress { stroke: ${THEME.ring}; fill: none; stroke-width: 6; stroke-linecap: round; }
  </style>
  <rect x="0.5" y="0.5" rx="4.5" width="${W - 1}" height="${H - 1}" fill="${THEME.bg}" stroke="${THEME.border}" stroke-opacity="1"/>
  <text class="header" x="25" y="35">${esc(d.name)}'s GitHub Stats</text>
  ${rowSvg}
  <g transform="translate(${W - 100}, ${H / 2 + 10})">
    <circle class="rank-ring" cx="0" cy="0" r="${R}"/>
    <circle class="rank-progress" cx="0" cy="0" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${dash}" transform="rotate(-90)"/>
    <text class="rank-text" x="0" y="0" text-anchor="middle" dominant-baseline="central">${level}</text>
  </g>
</svg>
`;
}

// ---------- Kart 2: Seri (streak) ----------

function streakCard(d) {
  const s = calculateStreaks(d.days);
  const range = (a, b) => {
    if (!a) return "—";
    const sameYear = a.slice(0, 4) === b.slice(0, 4);
    return a === b ? fmtDate(a) : `${fmtDate(a, !sameYear)} - ${fmtDate(b)}`;
  };
  const W = 495, H = 195;
  const flame = `<path fill="${THEME.fire}" d="M12 0C12.9 4.2 16.6 6.1 17.7 10.2 18.9 14.7 16.4 19.5 12 20.4 7.6 21.3 3.4 18.2 3.1 13.7 2.9 10.9 4.2 8.4 6.3 6.9 6 8.5 6.6 10.2 8 11 8.4 7 10.6 4.4 12 0Z"/>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="title">
  <title id="title">${esc(d.name)}'s Contribution Streak</title>
  <style>
    .num { font: 700 28px ${FONT}; fill: ${THEME.title}; }
    .label { font: 400 14px ${FONT}; fill: ${THEME.text}; }
    .label-strong { font: 700 14px ${FONT}; fill: ${THEME.title}; }
    .date { font: 400 12px ${FONT}; fill: ${THEME.dim}; }
  </style>
  <rect x="0.5" y="0.5" rx="4.5" width="${W - 1}" height="${H - 1}" fill="${THEME.bg}" stroke="${THEME.border}"/>
  <line x1="165" y1="28" x2="165" y2="170" stroke="${THEME.border}" stroke-width="1"/>
  <line x1="330" y1="28" x2="330" y2="170" stroke="${THEME.border}" stroke-width="1"/>

  <g transform="translate(82.5, 48)" text-anchor="middle">
    <text class="num" y="32">${nFormat(s.total)}</text>
    <text class="label" y="70">Total Contributions</text>
    <text class="date" y="102">${fmtDate(s.firstDate)} - Present</text>
  </g>

  <g transform="translate(247.5, 0)" text-anchor="middle">
    <mask id="ring-mask">
      <rect x="-247.5" y="0" width="495" height="195" fill="white"/>
      <circle cx="0" cy="22" r="13" fill="black"/>
    </mask>
    <circle cx="0" cy="71" r="40" fill="none" stroke="${THEME.ring}" stroke-width="5" mask="url(#ring-mask)"/>
    <g transform="translate(-10.5, 10) scale(1.05)">${flame}</g>
    <text class="num" y="81">${nFormat(s.current.len)}</text>
    <text class="label-strong" y="140">Current Streak</text>
    <text class="date" y="166">${range(s.current.start, s.current.end)}</text>
  </g>

  <g transform="translate(412.5, 48)" text-anchor="middle">
    <text class="num" y="32">${nFormat(s.longest.len)}</text>
    <text class="label" y="70">Longest Streak</text>
    <text class="date" y="102">${range(s.longest.start, s.longest.end)}</text>
  </g>
</svg>
`;
}

// ---------- Kart 3: En çok kullanılan diller (github-readme-stats "compact" düzeni) ----------

function langsCard(d) {
  const scored = [...d.langs.entries()]
    .map(([name, l]) => ({ name, color: l.color || "#858585", score: l.size ** SIZE_WEIGHT * l.count ** COUNT_WEIGHT }))
    .sort((a, b) => b.score - a.score)
    .slice(0, LANG_COUNT);
  const total = scored.reduce((s, l) => s + l.score, 0);
  scored.forEach((l) => (l.pct = (l.score / total) * 100));

  const W = 300, barW = W - 50;
  const rowsCount = Math.ceil(scored.length / 2);
  const ROW = 32;
  const H = Math.max(195, 100 + rowsCount * ROW); // stats kartıyla aynı yükseklik

  let x = 0;
  const bar = scored
    .map((l) => {
      const w = (l.pct / 100) * barW;
      const seg = `<rect x="${x.toFixed(2)}" y="0" width="${w.toFixed(2)}" height="8" fill="${l.color}"/>`;
      x += w;
      return seg;
    })
    .join("");

  const items = scored
    .map((l, i) => {
      const col = i % 2, row = Math.floor(i / 2);
      return `
    <g transform="translate(${col * 150}, ${row * ROW})">
      <circle cx="5" cy="6" r="5" fill="${l.color}"/>
      <text class="lang" x="15" y="10">${esc(l.name)} ${l.pct.toFixed(2)}%</text>
    </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" role="img" aria-labelledby="title">
  <title id="title">Most Used Languages</title>
  <style>
    .header { font: 600 18px ${FONT}; fill: ${THEME.title}; }
    .lang { font: 400 11px ${FONT}; fill: ${THEME.text}; }
  </style>
  <rect x="0.5" y="0.5" rx="4.5" width="${W - 1}" height="${H - 1}" fill="${THEME.bg}" stroke="${THEME.border}"/>
  <text class="header" x="25" y="35">Most Used Languages</text>
  <g transform="translate(25, 60)">
    <mask id="bar-mask"><rect x="0" y="0" width="${barW}" height="8" rx="5" fill="white"/></mask>
    <g mask="url(#bar-mask)">${bar}</g>
  </g>
  <g transform="translate(25, 92)">${items}
  </g>
</svg>
`;
}

// ---------- Çalıştır ----------

const data = await fetchData();
await mkdir("cards", { recursive: true });
await writeFile("cards/stats.svg", statsCard(data));
await writeFile("cards/streak.svg", streakCard(data));
await writeFile("cards/langs.svg", langsCard(data));
console.log(
  `OK: ${data.commits} commit, ${data.stars} yıldız, ${data.prs} PR, ${data.issues} issue, ` +
    `${data.contributedTo} repo, ${calculateStreaks(data.days).total} toplam katkı`
);
