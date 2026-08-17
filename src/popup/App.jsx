import { useState, useEffect, useRef, useCallback } from "react";

/** URLs we can't scan */
const RESTRICTED_PATTERNS = [
  /^chrome:\/\//,
  /^chrome-extension:\/\//,
  /^edge:\/\//,
  /^about:/,
  /^devtools:\/\//,
  /^chrome-search:\/\//,
  /^view-source:/,
];

function isRestricted(url) {
  return RESTRICTED_PATTERNS.some((rx) => rx.test(url));
}

export default function App() {
  const [scanState, setScanState] = useState({
    isRunning: false,
    phase: "idle",
    pagesScanned: 0,
    totalPages: 0,
    pagesFound: [],
    pagesSkipped: [],
    emailCount: 0,
    emails: [],
    currentUrl: "",
    baseDomain: "",
  });

  const [status, setStatus] = useState("idle"); // idle | running | done | restricted
  const [copiedIndex, setCopiedIndex] = useState(null);
  const [copiedAll, setCopiedAll] = useState(false);
  const [pageUrl, setPageUrl] = useState("");
  const [showPageDetails, setShowPageDetails] = useState(false);

  const portRef = useRef(null);

  // Connect to background service worker via port
  useEffect(() => {
    const port = chrome.runtime.connect({ name: "scan-channel" });
    portRef.current = port;

    port.onMessage.addListener((msg) => {
      if (msg.type === "SCAN_PROGRESS") {
        setScanState(msg);

        if (msg.isRunning) {
          setStatus("running");
        } else if (msg.phase === "done") {
          setStatus("done");
        }
      }
    });

    port.postMessage({ type: "GET_STATE" });

    chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
      if (tab?.url) {
        setPageUrl(tab.url);
        if (isRestricted(tab.url)) {
          setStatus("restricted");
        }
      }
    });

    return () => {
      try {
        port.disconnect();
      } catch {
        /* already disconnected */
      }
    };
  }, []);

  const handleStartScan = useCallback(() => {
    if (!pageUrl || isRestricted(pageUrl)) {
      setStatus("restricted");
      return;
    }

    setStatus("running");
    setCopiedIndex(null);
    setCopiedAll(false);
    setShowPageDetails(false);

    portRef.current?.postMessage({
      type: "START_SCAN",
      url: pageUrl,
    });
  }, [pageUrl]);

  const handleStopScan = useCallback(() => {
    portRef.current?.postMessage({ type: "STOP_SCAN" });
  }, []);

  async function copyToClipboard(text, index = null) {
    try {
      await navigator.clipboard.writeText(text);
      if (index !== null) {
        setCopiedIndex(index);
        setTimeout(() => setCopiedIndex(null), 1500);
      } else {
        setCopiedAll(true);
        setTimeout(() => setCopiedAll(false), 1500);
      }
    } catch {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand("copy");
      document.body.removeChild(textarea);
    }
  }

  function copyAll() {
    copyToClipboard(scanState.emails.join("\n"));
  }

  const progressPercent =
    scanState.totalPages > 0
      ? Math.round((scanState.pagesScanned / scanState.totalPages) * 100)
      : 0;

  return (
    <div className="popup-container">
      {/* Header */}
      <header className="popup-header">
        <div className="header-icon">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
            <rect x="2" y="4" width="20" height="16" rx="3" stroke="url(#hgrad)" strokeWidth="1.8" />
            <path d="M2 7l10 6 10-6" stroke="url(#hgrad)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <defs>
              <linearGradient id="hgrad" x1="2" y1="4" x2="22" y2="20">
                <stop stopColor="#6C63FF" />
                <stop offset="1" stopColor="#48CFB0" />
              </linearGradient>
            </defs>
          </svg>
        </div>
        <div>
          <h1 className="header-title">Email Extractor</h1>
          <p className="header-subtitle">
            Scans contact, about, team &amp; key pages — fast &amp; local
          </p>
        </div>
      </header>

      {/* Action Buttons */}
      {status === "running" ? (
        <button className="stop-btn" onClick={handleStopScan}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
            <rect x="6" y="6" width="12" height="12" rx="2" />
          </svg>
          Stop scan
        </button>
      ) : (
        <button
          className="scan-btn"
          onClick={handleStartScan}
          disabled={status === "restricted"}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          Scan pages
        </button>
      )}

      {/* Restricted */}
      {status === "restricted" && (
        <div className="message restricted">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
          </svg>
          <div>
            <strong>Can't scan this page</strong>
            <p>
              Browser internal pages (chrome://, edge://, about:) can't be
              scanned. Open a regular website and try again.
            </p>
          </div>
        </div>
      )}

      {/* Progress */}
      {(status === "running" || status === "done") && (
        <div className="progress-section">
          {/* Progress Bar */}
          {scanState.totalPages > 0 && (
            <div className="progress-bar-container">
              <div
                className={`progress-bar-fill ${status === "running" ? "animating" : ""}`}
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          )}

          {/* Phase indicator */}
          {status === "running" && (
            <div className="phase-badge">
              <span className="pulse-dot" />
              <span>
                {scanState.phase === "discovering"
                  ? "Discovering pages…"
                  : `Scanning ${scanState.pagesScanned} / ${scanState.totalPages} pages`}
              </span>
            </div>
          )}

          {/* Stats Grid */}
          <div className="stats-grid three-col">
            <div className="stat-card">
              <span className="stat-value">{scanState.pagesFound.length}</span>
              <span className="stat-label">Pages found</span>
            </div>
            <div className="stat-card highlight">
              <span className="stat-value">{scanState.emailCount}</span>
              <span className="stat-label">Emails</span>
            </div>
            <div className="stat-card">
              <span className="stat-value">{scanState.pagesSkipped.length}</span>
              <span className="stat-label">Skipped</span>
            </div>
          </div>

          {/* Currently scanning */}
          {status === "running" && scanState.currentUrl && (
            <div className="current-url">
              <span className="current-url-text" title={scanState.currentUrl}>
                {(() => {
                  try {
                    const u = new URL(scanState.currentUrl);
                    return u.pathname + u.search || "/";
                  } catch {
                    return scanState.currentUrl;
                  }
                })()}
              </span>
            </div>
          )}

          {/* Page Details Toggle */}
          {status === "done" &&
            (scanState.pagesFound.length > 0 ||
              scanState.pagesSkipped.length > 0) && (
              <button
                className="details-toggle"
                onClick={() => setShowPageDetails(!showPageDetails)}
              >
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  style={{
                    transform: showPageDetails ? "rotate(90deg)" : "rotate(0deg)",
                    transition: "transform 0.2s",
                  }}
                >
                  <polyline points="9 18 15 12 9 6" />
                </svg>
                {showPageDetails ? "Hide" : "Show"} page details
              </button>
            )}

          {/* Page Details */}
          {showPageDetails && (
            <div className="page-details">
              {scanState.pagesFound.length > 0 && (
                <div className="page-group">
                  <h3 className="page-group-title found-title">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#48cfb0" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    Found ({scanState.pagesFound.length})
                  </h3>
                  <ul className="page-list">
                    {scanState.pagesFound.map((p) => (
                      <li key={p.url} className="page-item found">
                        <span className="page-path">{p.path}</span>
                        {p.emailsFound > 0 && (
                          <span className="page-email-count">
                            +{p.emailsFound}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {scanState.pagesSkipped.length > 0 && (
                <div className="page-group">
                  <h3 className="page-group-title skipped-title">
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#ff6b6b" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                    Skipped ({scanState.pagesSkipped.length})
                  </h3>
                  <ul className="page-list">
                    {scanState.pagesSkipped.map((p) => (
                      <li key={p.url} className="page-item skipped">
                        <span className="page-path">{p.path}</span>
                        <span className="page-reason">{p.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Emails */}
      {(status === "done" ||
        (status === "running" && scanState.emailCount > 0)) && (
        <div className="results-section">
          <div className="results-header">
            <div className="email-count">
              <span className="count-badge">{scanState.emailCount}</span>
              <span className="count-label">
                {scanState.emailCount === 1 ? "email found" : "emails found"}
              </span>
            </div>
            {scanState.emailCount > 0 && (
              <button
                className={`copy-all-btn ${copiedAll ? "copied" : ""}`}
                onClick={copyAll}
              >
                {copiedAll ? (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    Copied!
                  </>
                ) : (
                  <>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                      <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                    </svg>
                    Copy all
                  </>
                )}
              </button>
            )}
          </div>

          {scanState.emailCount === 0 && status === "done" && (
            <div className="no-emails">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#555" strokeWidth="1.2">
                <path d="M22 17H2a3 3 0 003 3h14a3 3 0 003-3zM22 7a3 3 0 00-3-3H5a3 3 0 00-3 3v10M2 7l10 6 10-6" />
              </svg>
              <p>No email addresses found on this website.</p>
            </div>
          )}

          {scanState.emailCount > 0 && (
            <ul className="email-list">
              {scanState.emails.map((email, i) => (
                <li key={email} className="email-item">
                  <span className="email-text" title={email}>
                    {email}
                  </span>
                  <button
                    className={`copy-btn ${copiedIndex === i ? "copied" : ""}`}
                    onClick={() => copyToClipboard(email, i)}
                    title="Copy email"
                  >
                    {copiedIndex === i ? (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                        <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
                      </svg>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Footer */}
      <footer className="popup-footer">
        <span>100% local • No data sent anywhere</span>
      </footer>
    </div>
  );
}
