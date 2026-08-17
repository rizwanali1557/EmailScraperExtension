/**
 * Background Service Worker — Targeted Page Scanner
 *
 * Instead of crawling the entire site, this scanner only checks
 * a handful of high-value pages (contact, about, team, etc.)
 * plus any keyword-matching links discovered on the current page.
 *
 * Architecture:
 *   Popup ←→ Port("scan-channel") ←→ Service Worker
 *   Messages: START_SCAN, STOP_SCAN, GET_STATE → worker
 *   Messages: SCAN_PROGRESS ← worker
 */

/* ══════════════════════════════════════════════
   Constants
   ══════════════════════════════════════════════ */

/** Common paths to probe on any domain */
const COMMON_PATHS = [
  "/",
  "/contact",
  "/contact-us",
  "/about",
  "/about-us",
  "/team",
  "/our-team",
  "/support",
  "/imprint",
  "/impressum",
  "/people",
  "/staff",
  "/careers",
  "/jobs",
  "/help",
  "/info",
  "/reach-us",
  "/get-in-touch",
];

/** Keywords to match in link href/text on the current page */
const LINK_KEYWORDS = [
  "contact",
  "about",
  "team",
  "support",
  "imprint",
  "impressum",
  "staff",
  "people",
  "directory",
  "careers",
  "jobs",
  "help",
  "reach",
  "connect",
];

/** File extensions to skip when discovering links */
const SKIP_EXTENSIONS = [
  ".pdf", ".jpg", ".jpeg", ".png", ".gif", ".svg", ".webp", ".bmp", ".ico",
  ".tiff", ".mp4", ".mp3", ".wav", ".avi", ".mov", ".webm", ".ogg",
  ".zip", ".rar", ".7z", ".tar", ".gz", ".bz2",
  ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".css", ".js", ".json", ".xml", ".rss", ".atom",
  ".woff", ".woff2", ".ttf", ".eot", ".otf",
  ".exe", ".dmg", ".msi", ".apk", ".deb", ".rpm",
];

/** Asset TLDs for filtering false-positive emails like foo@2x.png */
const ASSET_EMAIL_EXTENSIONS = [
  "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "tiff",
  "mp4", "mp3", "wav", "avi", "mov", "webm", "ogg",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "zip", "rar", "7z", "tar", "gz",
  "css", "js", "json", "xml", "woff", "woff2", "ttf", "eot",
];

/** Throttle delay between fetches (ms) */
const FETCH_DELAY_MS = 300;

/* ══════════════════════════════════════════════
   Scan State
   ══════════════════════════════════════════════ */

let state = createFreshState();

function createFreshState() {
  return {
    isRunning: false,
    baseOrigin: "",
    baseDomain: "",
    targetPages: [],       // All target URLs to check
    pagesScanned: 0,
    pagesFound: [],        // Pages that returned 200 + had HTML
    pagesSkipped: [],      // Pages that failed or were non-HTML
    emails: new Set(),
    currentUrl: "",
    phase: "idle",         // idle | discovering | scanning | done
  };
}

let connectedPorts = [];
let abortController = null;

/* ══════════════════════════════════════════════
   Email Extraction (from raw HTML string)
   ══════════════════════════════════════════════ */

function cleanEmail(raw) {
  let email = raw.trim().toLowerCase();
  email = email.replace(/[.,;:!?)>\]'"}]+$/, "");

  const afterAt = email.split("@")[1] || "";
  const ext = afterAt.split(".").pop();
  if (ASSET_EMAIL_EXTENSIONS.includes(ext)) return null;

  const localPart = email.split("@")[0];
  if (/^\d+$/.test(localPart)) return null;
  if (!/\.[a-z]{2,}$/.test(email)) return null;
  if (!email.includes("@")) return null;
  if (email.startsWith("@") || email.endsWith("@")) return null;

  return email;
}

function extractEmailsFromHtml(html) {
  const found = new Set();

  // 1️⃣  mailto: links
  const mailtoRe = /href\s*=\s*["']mailto:([^"'?#]+)/gi;
  let m;
  while ((m = mailtoRe.exec(html)) !== null) {
    const email = decodeURIComponent(m[1]).trim();
    if (email) found.add(email);
  }

  // 2️⃣  Standard email regex on full HTML
  const emailRe = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const emailMatches = html.match(emailRe);
  if (emailMatches) emailMatches.forEach((e) => found.add(e));

  // 3️⃣  Obfuscated: "name [at] domain [dot] com"
  const obfRe =
    /[a-zA-Z0-9._%+\-]+\s*[\[({]\s*at\s*[\])}]\s*[a-zA-Z0-9.\-]+\s*[\[({]\s*dot\s*[\])}]\s*[a-zA-Z]{2,}/gi;
  const obfMatches = html.match(obfRe);
  if (obfMatches) {
    obfMatches.forEach((raw) => {
      const cleaned = raw
        .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
        .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
        .trim();
      found.add(cleaned);
    });
  }

  const results = [];
  for (const raw of found) {
    const email = cleanEmail(raw);
    if (email) results.push(email);
  }
  return results;
}

/* ══════════════════════════════════════════════
   Link Discovery (keyword-matching only)
   ══════════════════════════════════════════════ */

function isSkippableLink(href) {
  if (/^(mailto:|tel:|javascript:|data:|ftp:|#)/i.test(href)) return true;
  const lower = href.toLowerCase();
  return SKIP_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/**
 * Scan HTML for <a> tags whose href or text contains any LINK_KEYWORD.
 * Returns same-domain URLs only.
 */
function discoverKeywordLinks(html, baseOrigin, baseDomain) {
  const links = new Set();

  // Match <a ...href="..."...>text</a>  — capture href and inner text
  const anchorRe = /<a\s[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;

  while ((m = anchorRe.exec(html)) !== null) {
    const href = m[1].trim();
    const text = m[2].replace(/<[^>]+>/g, "").trim().toLowerCase(); // strip nested tags

    if (isSkippableLink(href)) continue;

    // Check if href or anchor text contains a keyword
    const hrefLower = href.toLowerCase();
    const isKeyword = LINK_KEYWORDS.some(
      (kw) => hrefLower.includes(kw) || text.includes(kw)
    );
    if (!isKeyword) continue;

    try {
      const url = new URL(href, baseOrigin);
      if (url.hostname !== baseDomain) continue;
      url.hash = "";
      links.add(url.href);
    } catch {
      // Invalid URL — skip
    }
  }

  return [...links];
}

/* ══════════════════════════════════════════════
   Build Target Page List
   ══════════════════════════════════════════════ */

function buildTargetList(baseOrigin, baseDomain, discoveredLinks) {
  const seen = new Set();
  const targets = [];

  function addUrl(url) {
    // Normalize trailing slash inconsistencies
    const normalized = url.replace(/\/+$/, "") || url;
    const withSlash = normalized + "/";
    if (seen.has(normalized) || seen.has(withSlash)) return;
    seen.add(normalized);
    seen.add(withSlash);
    targets.push(normalized);
  }

  // 1️⃣ Common paths (guessed)
  for (const path of COMMON_PATHS) {
    addUrl(baseOrigin + path);
  }

  // 2️⃣ Discovered links from the current page
  for (const link of discoveredLinks) {
    addUrl(link);
  }

  return targets;
}

/* ══════════════════════════════════════════════
   Broadcast state to all connected popups
   ══════════════════════════════════════════════ */

function broadcastState() {
  const payload = {
    type: "SCAN_PROGRESS",
    isRunning: state.isRunning,
    phase: state.phase,
    pagesScanned: state.pagesScanned,
    totalPages: state.targetPages.length,
    pagesFound: state.pagesFound,
    pagesSkipped: state.pagesSkipped,
    emailCount: state.emails.size,
    emails: [...state.emails].sort(),
    currentUrl: state.currentUrl,
    baseDomain: state.baseDomain,
  };

  for (const port of connectedPorts) {
    try {
      port.postMessage(payload);
    } catch {
      /* port disconnected */
    }
  }
}

/* ══════════════════════════════════════════════
   Main Scan Logic
   ══════════════════════════════════════════════ */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pathLabel(url, baseOrigin) {
  try {
    const u = new URL(url);
    return u.pathname + u.search || "/";
  } catch {
    return url.replace(baseOrigin, "") || "/";
  }
}

async function startScan() {
  state.isRunning = true;
  state.phase = "discovering";
  broadcastState();

  // ── Phase 1: Discover links from current page ──
  let discoveredLinks = [];
  try {
    const resp = await fetch(state.baseOrigin, {
      signal: abortController?.signal,
      headers: { Accept: "text/html" },
      redirect: "follow",
    });
    if (resp.ok) {
      const ct = resp.headers.get("content-type") || "";
      if (ct.includes("text/html") || ct.includes("xhtml")) {
        const html = await resp.text();
        discoveredLinks = discoverKeywordLinks(
          html,
          state.baseOrigin,
          state.baseDomain
        );
        // Also extract emails from the home/current page
        const emails = extractEmailsFromHtml(html);
        emails.forEach((e) => state.emails.add(e));
      }
    }
  } catch {
    // Home page failed — still continue with common paths
  }

  // ── Build final target list ──
  state.targetPages = buildTargetList(
    state.baseOrigin,
    state.baseDomain,
    discoveredLinks
  );

  state.phase = "scanning";
  broadcastState();

  // ── Phase 2: Fetch each target page ──
  for (const url of state.targetPages) {
    if (!state.isRunning) break;

    state.currentUrl = url;
    broadcastState();

    try {
      const response = await fetch(url, {
        signal: abortController?.signal,
        headers: { Accept: "text/html,application/xhtml+xml" },
        redirect: "follow",
      });

      state.pagesScanned++;

      if (!response.ok) {
        state.pagesSkipped.push({
          url,
          path: pathLabel(url, state.baseOrigin),
          reason: `HTTP ${response.status}`,
        });
        broadcastState();
        await sleep(FETCH_DELAY_MS);
        continue;
      }

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("text/html") && !contentType.includes("xhtml")) {
        state.pagesSkipped.push({
          url,
          path: pathLabel(url, state.baseOrigin),
          reason: "Not HTML",
        });
        broadcastState();
        await sleep(FETCH_DELAY_MS);
        continue;
      }

      const html = await response.text();

      // Extract emails
      const emails = extractEmailsFromHtml(html);
      const newCount = emails.filter((e) => !state.emails.has(e)).length;
      emails.forEach((e) => state.emails.add(e));

      state.pagesFound.push({
        url,
        path: pathLabel(url, state.baseOrigin),
        emailsFound: newCount,
      });

      broadcastState();
      await sleep(FETCH_DELAY_MS);
    } catch (err) {
      state.pagesScanned++;
      if (err.name === "AbortError") break;

      state.pagesSkipped.push({
        url,
        path: pathLabel(url, state.baseOrigin),
        reason: "Fetch failed",
      });
      broadcastState();
      await sleep(FETCH_DELAY_MS);
    }
  }

  // ── Done ──
  state.isRunning = false;
  state.currentUrl = "";
  state.phase = "done";
  broadcastState();
}

/* ══════════════════════════════════════════════
   Port-based Communication with Popup
   ══════════════════════════════════════════════ */

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "scan-channel") return;

  connectedPorts.push(port);

  port.onDisconnect.addListener(() => {
    connectedPorts = connectedPorts.filter((p) => p !== port);
  });

  port.onMessage.addListener((msg) => {
    switch (msg.type) {
      case "START_SCAN": {
        let baseUrl;
        try {
          baseUrl = new URL(msg.url);
        } catch {
          return;
        }

        // Abort any existing scan
        if (state.isRunning && abortController) {
          abortController.abort();
        }

        abortController = new AbortController();
        state = createFreshState();
        state.baseOrigin = baseUrl.origin;
        state.baseDomain = baseUrl.hostname;

        startScan();
        break;
      }

      case "STOP_SCAN": {
        state.isRunning = false;
        if (abortController) {
          abortController.abort();
          abortController = null;
        }
        state.phase = "done";
        broadcastState();
        break;
      }

      case "GET_STATE": {
        broadcastState();
        break;
      }
    }
  });

  // Send current state immediately to newly connected popup
  broadcastState();
});
