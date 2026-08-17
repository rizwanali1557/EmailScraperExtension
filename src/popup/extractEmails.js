/**
 * Email extraction logic — runs inside the active tab via chrome.scripting.executeScript.
 * Finds emails from: mailto: links, visible text (regex), and obfuscated patterns.
 */

/** Image/asset file extensions to filter out false-positive emails */
const ASSET_EXTENSIONS = [
  "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "ico", "tiff",
  "mp4", "mp3", "wav", "avi", "mov", "webm", "ogg",
  "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx",
  "zip", "rar", "7z", "tar", "gz",
  "css", "js", "json", "xml", "woff", "woff2", "ttf", "eot",
];

/** Standard email regex — intentionally broad, cleaned up later */
const EMAIL_REGEX =
  /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;

/**
 * Obfuscated email patterns like:
 *   name [at] domain [dot] com
 *   name (at) domain (dot) com
 *   name {at} domain {dot} com
 */
const OBFUSCATED_REGEX =
  /[a-zA-Z0-9._%+\-]+\s*[\[({]\s*at\s*[\])}]\s*[a-zA-Z0-9.\-]+\s*[\[({]\s*dot\s*[\])}]\s*[a-zA-Z]{2,}/gi;

/**
 * Clean and validate an extracted email string.
 * Returns null if the email is a false positive.
 */
function cleanEmail(raw) {
  let email = raw.trim().toLowerCase();

  // Strip trailing punctuation that got captured (period, comma, semicolon, etc.)
  email = email.replace(/[.,;:!?)>\]]+$/, "");

  // Filter asset/image false-positives like foo@2x.png
  const afterAt = email.split("@")[1] || "";
  const ext = afterAt.split(".").pop();
  if (ASSET_EXTENSIONS.includes(ext)) return null;

  // Filter numeric-only local parts (e.g., 1234@domain.com from CSS)
  const localPart = email.split("@")[0];
  if (/^\d+$/.test(localPart)) return null;

  // Must have at least 2-char TLD
  if (!/\.[a-z]{2,}$/.test(email)) return null;

  return email;
}

/**
 * Converts obfuscated email text to standard format.
 * "name [at] domain [dot] com" → "name@domain.com"
 */
function deobfuscate(text) {
  return text
    .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
    .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
    .trim()
    .toLowerCase();
}

/**
 * Main extraction function — injected into the active tab.
 * Returns an array of unique, cleaned email addresses.
 */
export function extractEmails() {
  const found = new Set();

  // 1️⃣ mailto: links
  document.querySelectorAll('a[href^="mailto:"]').forEach((a) => {
    const href = a.getAttribute("href") || "";
    const email = href.replace(/^mailto:/i, "").split("?")[0].trim();
    if (email) found.add(email.toLowerCase());
  });

  // 2️⃣ Visible page text — regex scan
  const bodyText = document.body?.innerText || "";
  const regexMatches = bodyText.match(
    /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g
  );
  if (regexMatches) {
    regexMatches.forEach((m) => found.add(m));
  }

  // 3️⃣ Obfuscated patterns
  const obfuscatedMatches = bodyText.match(
    /[a-zA-Z0-9._%+\-]+\s*[\[({]\s*at\s*[\])}]\s*[a-zA-Z0-9.\-]+\s*[\[({]\s*dot\s*[\])}]\s*[a-zA-Z]{2,}/gi
  );
  if (obfuscatedMatches) {
    obfuscatedMatches.forEach((m) => {
      const cleaned = m
        .replace(/\s*[\[({]\s*at\s*[\])}]\s*/gi, "@")
        .replace(/\s*[\[({]\s*dot\s*[\])}]\s*/gi, ".")
        .trim()
        .toLowerCase();
      found.add(cleaned);
    });
  }

  // Also scan raw HTML source for emails hidden in attributes, comments, etc.
  const htmlSource = document.documentElement.innerHTML || "";
  const htmlMatches = htmlSource.match(
    /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g
  );
  if (htmlMatches) {
    htmlMatches.forEach((m) => found.add(m));
  }

  // Clean & filter
  const ASSET_EXT = [
    "png","jpg","jpeg","gif","svg","webp","bmp","ico","tiff",
    "mp4","mp3","wav","avi","mov","webm","ogg",
    "pdf","doc","docx","xls","xlsx","ppt","pptx",
    "zip","rar","7z","tar","gz",
    "css","js","json","xml","woff","woff2","ttf","eot",
  ];

  const results = [];
  for (const raw of found) {
    let email = raw.trim().toLowerCase();
    email = email.replace(/[.,;:!?)>\]]+$/, "");

    const afterAt = email.split("@")[1] || "";
    const ext = afterAt.split(".").pop();
    if (ASSET_EXT.includes(ext)) continue;

    const localPart = email.split("@")[0];
    if (/^\d+$/.test(localPart)) continue;
    if (!/\.[a-z]{2,}$/.test(email)) continue;
    if (!email.includes("@")) continue;

    results.push(email);
  }

  // Deduplicate after cleaning
  return [...new Set(results)].sort();
}
