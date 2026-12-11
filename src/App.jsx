import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  Instagram,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  UserMinus,
  Users,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import { formatTimestamp, parseInstagramFiles } from './utils/instagramParser';
import { SAMPLE_INSTAGRAM_DATA } from './data/sampleData';

const STORAGE_KEY = 'ig_follow_tracker_state_v1';
const CANCELLED_STORAGE_KEY = 'ig_follow_tracker_cancelled_v1';

function loadSavedState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function loadSavedCancelled(legacySaved) {
  try {
    const raw = localStorage.getItem(CANCELLED_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed;
    }
    // Migrate legacy cancelledUsernames if present
    if (legacySaved?.cancelledUsernames?.length && legacySaved?.data?.pendingRequests?.length) {
      const legacySet = new Set(legacySaved.cancelledUsernames.map((u) => u.toLowerCase()));
      return legacySaved.data.pendingRequests.filter((p) =>
        legacySet.has(p.username.toLowerCase())
      );
    }
    return [];
  } catch {
    return [];
  }
}

function toLocalDateKey(ts) {
  if (!ts) return '';
  const ms = ts > 1e12 ? ts : ts * 1000;
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export default function App() {
  const saved = useMemo(() => loadSavedState(), []);

  const [data, setData] = useState(
    saved?.data
      ? {
          pendingRequests: saved.data.pendingRequests || [],
          notFollowingBack: saved.data.notFollowingBack || [],
        }
      : {
          pendingRequests: [],
          notFollowingBack: [],
        }
  );
  const [cancelledProfiles, setCancelledProfiles] = useState(() =>
    loadSavedCancelled(saved)
  );
  const cancelledUsernames = useMemo(
    () => new Set(cancelledProfiles.map((p) => p.username.toLowerCase())),
    [cancelledProfiles]
  );
  const [activeTab, setActiveTab] = useState('pending');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFilter, setDateFilter] = useState(() => {
    try {
      return localStorage.getItem('ig_follow_tracker_date_v1') || '';
    } catch {
      return '';
    }
  });
  const [sortBy, setSortBy] = useState(() => {
    try {
      return localStorage.getItem('ig_follow_tracker_sort_v1') || 'newest';
    } catch {
      return 'newest';
    }
  });
  const [selectedUsernames, setSelectedUsernames] = useState(() => new Set());
  const [isDragging, setIsDragging] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [cancelModalProfiles, setCancelModalProfiles] = useState(null);
  const [extensionConnected, setExtensionConnected] = useState(false);
  const [rateLimitMode, setRateLimitMode] = useState('safe');
  const [extProgress, setExtProgress] = useState(null);

  const fileInputRef = useRef(null);

  useEffect(() => {
    try {
      localStorage.setItem('ig_follow_tracker_sort_v1', sortBy);
    } catch {
      // Ignore storage quota errors
    }
  }, [sortBy]);

  useEffect(() => {
    try {
      if (dateFilter) {
        localStorage.setItem('ig_follow_tracker_date_v1', dateFilter);
      } else {
        localStorage.removeItem('ig_follow_tracker_date_v1');
      }
    } catch {
      // Ignore storage quota errors
    }
  }, [dateFilter]);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ data }));
    } catch {
      // Ignore storage quota errors
    }
  }, [data]);

  useEffect(() => {
    try {
      localStorage.setItem(
        CANCELLED_STORAGE_KEY,
        JSON.stringify(cancelledProfiles)
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [cancelledProfiles]);

  useEffect(() => {
    const handleExtMessage = (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || msg.source !== 'ig-tracker-ext') return;

      if (msg.type === 'IG_EXT_PONG') {
        setExtensionConnected(true);
        window.postMessage({ source: 'ig-tracker-app', type: 'IG_EXT_GET_STATUS' }, '*');
      } else if (msg.type === 'IG_EXT_STATUS' && msg.state) {
        setExtProgress(msg.state);
        if (Array.isArray(msg.state.cancelled) && msg.state.cancelled.length > 0) {
          setCancelledProfiles((prev) => {
            const existing = new Set(prev.map((p) => p.username.toLowerCase()));
            const additions = [];
            for (const u of msg.state.cancelled) {
              const key = u.toLowerCase();
              if (existing.has(key)) continue;
              existing.add(key);
              const matched = data.pendingRequests.find(
                (p) => p.username.toLowerCase() === key
              );
              additions.push(
                matched
                  ? { ...matched, cancelledAt: Date.now() }
                  : {
                      id: `cancelled:${key}`,
                      username: u,
                      displayName: '',
                      href: `https://www.instagram.com/${encodeURIComponent(u)}/`,
                      webUrl: `https://www.instagram.com/${encodeURIComponent(u)}/`,
                      appUrl: `instagram://user?username=${encodeURIComponent(u)}`,
                      timestamp: Math.floor(Date.now() / 1000),
                      category: 'pending',
                      cancelledAt: Date.now(),
                    }
              );
            }
            return additions.length > 0 ? [...additions, ...prev] : prev;
          });
          setSelectedUsernames((prev) => {
            const next = new Set(prev);
            for (const u of msg.state.cancelled) {
              next.delete(u.toLowerCase());
            }
            return next;
          });
        }
      } else if (msg.type === 'IG_EXT_ERROR') {
        setErrorMsg(msg.error || 'Extension communication error.');
      }
    };

    window.addEventListener('message', handleExtMessage);
    window.postMessage({ source: 'ig-tracker-app', type: 'IG_EXT_PING' }, '*');
    return () => window.removeEventListener('message', handleExtMessage);
  }, [data.pendingRequests]);

  const notFollowingBackList = data.notFollowingBack || [];

  const hasAnyData =
    data.pendingRequests.length > 0 ||
    notFollowingBackList.length > 0 ||
    cancelledProfiles.length > 0;

  const activePending = useMemo(
    () =>
      data.pendingRequests.filter(
        (p) => !cancelledUsernames.has(p.username.toLowerCase())
      ),
    [data.pendingRequests, cancelledUsernames]
  );

  const cancelledList = cancelledProfiles;

  const currentList = useMemo(() => {
    let list = activePending;
    if (activeTab === 'cancelled') list = cancelledList;
    else if (activeTab === 'notFollowingBack') list = notFollowingBackList;

    const q = searchQuery.trim().toLowerCase();
    const filteredBySearch = q
      ? list.filter(
          (item) =>
            item.username.toLowerCase().includes(q) ||
            (item.displayName && item.displayName.toLowerCase().includes(q))
        )
      : list;

    const filtered = dateFilter
      ? filteredBySearch.filter(
          (item) => toLocalDateKey(item.timestamp) === dateFilter
        )
      : filteredBySearch;

    return [...filtered].sort((a, b) => {
      if (sortBy === 'alpha') {
        return a.username.localeCompare(b.username);
      }
      if (sortBy === 'oldest') {
        return (a.timestamp || 0) - (b.timestamp || 0);
      }
      return (b.timestamp || 0) - (a.timestamp || 0);
    });
  }, [activeTab, activePending, cancelledList, notFollowingBackList, searchQuery, dateFilter, sortBy]);

  const handleFiles = async (fileList) => {
    setErrorMsg('');
    setStatusMsg('');
    const allFiles = Array.from(fileList || []);
    const jsonFiles = allFiles.filter((f) =>
      f.name.toLowerCase().endsWith('.json')
    );
    const zipFiles = allFiles.filter((f) =>
      f.name.toLowerCase().endsWith('.zip')
    );

    if (jsonFiles.length === 0 && zipFiles.length === 0) {
      setErrorMsg(
        'Please upload one or more valid .json or .zip files from your Instagram export.'
      );
      return;
    }

    try {
      const parsedFiles = [];

      for (const file of jsonFiles) {
        const text = await file.text();
        parsedFiles.push({
          fileName: file.name,
          data: JSON.parse(text),
        });
      }

      for (const zipFile of zipFiles) {
        const zip = await JSZip.loadAsync(zipFile);
        const jsonEntries = Object.values(zip.files).filter(
          (entry) =>
            !entry.dir &&
            entry.name.toLowerCase().endsWith('.json') &&
            !entry.name.startsWith('__MACOSX/')
        );

        const relevantEntries = jsonEntries.filter((entry) => {
          const baseName = (entry.name.split('/').pop() || '').toLowerCase();
          return (
            baseName.includes('pending_follow_requests') ||
            baseName.includes("follow_requests_you've_sent") ||
            baseName.includes('follow_requests_sent') ||
            /^followers([_-]?\d+)?\.json$/.test(baseName) ||
            /^following([_-]?\d+)?\.json$/.test(baseName)
          );
        });

        const entriesToParse =
          relevantEntries.length > 0 ? relevantEntries : jsonEntries;

        for (const entry of entriesToParse) {
          try {
            const text = await entry.async('string');
            const baseName = entry.name.split('/').pop() || entry.name;
            parsedFiles.push({
              fileName: baseName,
              data: JSON.parse(text),
              fromZip: true,
            });
          } catch {
            // Skip malformed JSON entries inside zip
          }
        }
      }

      if (parsedFiles.length === 0) {
        setErrorMsg('No valid .json files were found inside the uploaded file(s).');
        return;
      }

      const result = parseInstagramFiles(parsedFiles);

      if (
        result.pendingRequests.length === 0 &&
        result.notFollowingBack.length === 0 &&
        result.followingCount === 0 &&
        result.followersCount === 0
      ) {
        setErrorMsg(
          'No pending follow request, follower, or following entries were found in the uploaded file(s).'
        );
        return;
      }

      setData({
        pendingRequests: result.pendingRequests,
        notFollowingBack: result.notFollowingBack,
      });
      setSelectedUsernames(new Set());
      setActiveTab(
        result.pendingRequests.length > 0 ? 'pending' : 'notFollowingBack'
      );
      setStatusMsg(
        `Loaded ${result.pendingRequests.length} pending requests · ${result.followersCount} followers · ${result.followingCount} following · ${result.notFollowingBack.length} not following back.`
      );
      if (result.followingCount > 0 && result.followersCount === 0) {
        setErrorMsg(
          'Following list was loaded, but 0 followers were found. Make sure your followers JSON file (e.g. followers_1.json) is included so Not Following Back can be compared accurately.'
        );
      }
    } catch (err) {
      setErrorMsg(`Failed to parse JSON file: ${err.message}`);
    }
  };

  const handleLoadSample = () => {
    setErrorMsg('');
    const result = parseInstagramFiles([
      { fileName: 'sample_instagram_data.json', data: SAMPLE_INSTAGRAM_DATA },
    ]);
    setData({
      pendingRequests: result.pendingRequests,
      notFollowingBack: result.notFollowingBack,
    });
    setSelectedUsernames(new Set());
    setActiveTab('pending');
    setStatusMsg('Loaded sample Instagram export data.');
  };

  const handleClearData = () => {
    setData({
      pendingRequests: [],
      notFollowingBack: [],
    });
    setSelectedUsernames(new Set());
    setSearchQuery('');
    setDateFilter('');
    setStatusMsg('Cleared uploaded JSON. Your cancelled list is preserved.');
    setErrorMsg('');
    localStorage.removeItem(STORAGE_KEY);
    if (cancelledProfiles.length > 0) {
      setActiveTab('cancelled');
    }
  };

  const toggleSelect = (username) => {
    const key = username.toLowerCase();
    setSelectedUsernames((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const allVisibleSelected =
    activeTab === 'pending' &&
    currentList.length > 0 &&
    currentList.every((item) => selectedUsernames.has(item.username.toLowerCase()));

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedUsernames((prev) => {
        const next = new Set(prev);
        for (const item of currentList) {
          next.delete(item.username.toLowerCase());
        }
        return next;
      });
    } else {
      setSelectedUsernames((prev) => {
        const next = new Set(prev);
        for (const item of currentList) {
          next.add(item.username.toLowerCase());
        }
        return next;
      });
    }
  };

  const getProfileUrl = (profile) => profile.webUrl;

  const openCancelModal = () => {
    const selected = activePending.filter((p) =>
      selectedUsernames.has(p.username.toLowerCase())
    );
    if (selected.length > 0) {
      setCancelModalProfiles(selected);
    }
  };

  const confirmCancelRequests = (openInInstagram) => {
    if (!cancelModalProfiles?.length) return;

    if (openInInstagram) {
      cancelModalProfiles.forEach((profile, index) => {
        setTimeout(() => {
          window.open(getProfileUrl(profile), '_blank', 'noopener,noreferrer');
        }, index * 120);
      });
    }

    setCancelledProfiles((prev) => {
      const existing = new Set(prev.map((p) => p.username.toLowerCase()));
      const additions = cancelModalProfiles
        .filter((p) => !existing.has(p.username.toLowerCase()))
        .map((p) => ({ ...p, cancelledAt: Date.now() }));
      return additions.length > 0 ? [...additions, ...prev] : prev;
    });

    setSelectedUsernames((prev) => {
      const next = new Set(prev);
      for (const p of cancelModalProfiles) {
        next.delete(p.username.toLowerCase());
      }
      return next;
    });

    setStatusMsg(
      `Marked ${cancelModalProfiles.length} follow request${
        cancelModalProfiles.length > 1 ? 's' : ''
      } as cancelled.`
    );
    setCancelModalProfiles(null);
  };

  const startExtensionCancel = () => {
    if (!cancelModalProfiles?.length) return;
    const usernames = cancelModalProfiles.map((p) => p.username);
    window.postMessage(
      {
        source: 'ig-tracker-app',
        type: 'IG_EXT_START_CANCEL',
        usernames,
        rateLimitMode,
      },
      '*'
    );
    setCancelModalProfiles(null);
  };

  const stopExtensionCancel = () => {
    window.postMessage({ source: 'ig-tracker-app', type: 'IG_EXT_STOP_CANCEL' }, '*');
  };

  const restoreProfile = (username) => {
    const key = username.toLowerCase();
    setCancelledProfiles((prev) =>
      prev.filter((p) => p.username.toLowerCase() !== key)
    );
  };

  const markSingleCancelled = (profile) => {
    const key = profile.username.toLowerCase();
    setCancelledProfiles((prev) => {
      if (prev.some((p) => p.username.toLowerCase() === key)) return prev;
      return [{ ...profile, cancelledAt: Date.now() }, ...prev];
    });
    setSelectedUsernames((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    setStatusMsg(`Marked @${profile.username} as cancelled.`);
  };

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="brand">
          <div className="brand-icon">
            <Instagram size={22} />
          </div>
          <div>
            <h1>Instagram Pending Requests Tracker</h1>
            <p>Upload your Instagram ZIP or JSON export to view and cancel pending follow requests</p>
          </div>
        </div>

        <div className="header-actions">
          <span
            className="badge"
            style={{
              padding: '6px 10px',
              color: extensionConnected ? '#6ee7b7' : '#98a2b3',
              background: extensionConnected
                ? 'rgba(16, 185, 129, 0.14)'
                : 'rgba(255, 255, 255, 0.06)',
            }}
          >
            {extensionConnected ? 'Extension Connected' : 'Extension Not Detected'}
          </span>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.zip,application/json,application/zip"
            multiple
            hidden
            onChange={(e) => {
              handleFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            className="btn btn-primary"
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={16} />
            Upload JSON / ZIP
          </button>
          {hasAnyData && (
            <button className="btn btn-secondary" onClick={handleClearData}>
              <Trash2 size={16} />
              Clear
            </button>
          )}
        </div>
      </header>

      {errorMsg && (
        <div className="error-banner" role="alert">
          <AlertCircle size={18} />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && (
        <div className="notice-banner">
          <CheckCircle2 size={18} />
          <span>{statusMsg}</span>
        </div>
      )}

      {extProgress && (extProgress.running || extProgress.total > 0) && (
        <div className="bulk-bar" style={{ marginBottom: 16 }}>
          <div className="bulk-bar-info" style={{ flexWrap: 'wrap' }}>
            <span>{extProgress.statusText}</span>
            <span className="badge">
              {extProgress.completed}/{extProgress.total}
            </span>
            {extProgress.cancelled?.length > 0 && (
              <span className="badge">Cancelled: {extProgress.cancelled.length}</span>
            )}
            {extProgress.skipped?.length > 0 && (
              <span className="badge">Skipped: {extProgress.skipped.length}</span>
            )}
            {extProgress.failed?.length > 0 && (
              <span className="badge">Failed: {extProgress.failed.length}</span>
            )}
          </div>
          <div className="bulk-bar-actions">
            {extProgress.running ? (
              <button className="btn btn-danger" onClick={stopExtensionCancel}>
                Stop
              </button>
            ) : (
              <button className="btn btn-ghost" onClick={() => setExtProgress(null)}>
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {!hasAnyData ? (
        <div
          className={`upload-zone ${isDragging ? 'dragging' : ''}`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            handleFiles(e.dataTransfer.files);
          }}
        >
          <div className="upload-icon">
            <Upload size={24} />
          </div>
          <h2>Upload your Instagram Export ZIP or Pending Requests JSON</h2>
          <p>
            Drag and drop your Instagram export <code>.zip</code> file, or{' '}
            <code>pending_follow_requests.json</code>. Everything is processed locally in
            your browser.
          </p>
          <div className="upload-buttons">
            <button
              className="btn btn-primary"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload size={16} />
              Choose JSON / ZIP File(s)
            </button>
            <button className="btn btn-secondary" onClick={handleLoadSample}>
              <Users size={16} />
              Load Sample Data
            </button>
          </div>
        </div>
      ) : (
        <>
          <section className="stats-grid">
            <button
              className={`stat-card ${activeTab === 'pending' ? 'active' : ''}`}
              onClick={() => setActiveTab('pending')}
            >
              <div className="stat-label">Pending Requests</div>
              <div className="stat-value">{activePending.length}</div>
            </button>
            <button
              className={`stat-card ${activeTab === 'cancelled' ? 'active' : ''}`}
              onClick={() => setActiveTab('cancelled')}
            >
              <div className="stat-label">Cancelled</div>
              <div className="stat-value">{cancelledList.length}</div>
            </button>
            <button
              className={`stat-card ${activeTab === 'notFollowingBack' ? 'active' : ''}`}
              onClick={() => setActiveTab('notFollowingBack')}
            >
              <div className="stat-label">Not Following Back</div>
              <div className="stat-value">{notFollowingBackList.length}</div>
            </button>
          </section>

          <div className="toolbar">
            <div className="search-box">
              <Search size={16} />
              <input
                type="text"
                placeholder="Search username..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="toolbar-right">
              <div className="date-filter-wrap">
                <input
                  type="date"
                  className="select-input date-input"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  aria-label="Filter by date"
                  title="Filter by date"
                />
                {dateFilter && (
                  <button
                    className="btn btn-ghost date-clear-btn"
                    onClick={() => setDateFilter('')}
                    title="Clear date filter"
                    aria-label="Clear date filter"
                  >
                    <X size={15} />
                  </button>
                )}
              </div>

              <select
                className="select-input"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value)}
              >
                <option value="newest">Newest first</option>
                <option value="oldest">Oldest first</option>
                <option value="alpha">Username A–Z</option>
              </select>
            </div>
          </div>

          {activeTab === 'pending' && selectedUsernames.size > 0 && (
            <div className="bulk-bar">
              <div className="bulk-bar-info">
                <span>
                  {selectedUsernames.size} profile
                  {selectedUsernames.size > 1 ? 's' : ''} selected
                </span>
                <button
                  className="btn btn-ghost"
                  onClick={() => setSelectedUsernames(new Set())}
                >
                  Clear selection
                </button>
              </div>
              <div className="bulk-bar-actions">
                <button className="btn btn-danger" onClick={openCancelModal}>
                  <UserMinus size={16} />
                  Cancel Request ({selectedUsernames.size})
                </button>
              </div>
            </div>
          )}

          {currentList.length === 0 ? (
            <div className="profile-list no-header">
              <div className="empty-state">
                No profiles found in this list.
              </div>
            </div>
          ) : (
            <>
              {activeTab === 'pending' && (
                <div className="list-header">
                  <label className="select-all-wrap">
                    <input
                      type="checkbox"
                      className="checkbox"
                      checked={allVisibleSelected}
                      onChange={toggleSelectAll}
                    />
                    Select all ({currentList.length})
                  </label>
                  <span>Click any profile to open in Instagram</span>
                </div>
              )}

              <div
                className={`profile-list ${
                  activeTab !== 'pending' ? 'no-header' : ''
                }`}
              >
                {currentList.map((profile) => {
                  const key = profile.username.toLowerCase();
                  const isSelected = selectedUsernames.has(key);

                  return (
                    <div
                      key={profile.id}
                      className={`profile-row ${isSelected ? 'selected' : ''}`}
                      onClick={() =>
                        window.open(
                          getProfileUrl(profile),
                          '_blank',
                          'noopener,noreferrer'
                        )
                      }
                    >
                      <div className="profile-left">
                        {activeTab === 'pending' && (
                          <input
                            type="checkbox"
                            className="checkbox"
                            checked={isSelected}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleSelect(profile.username)}
                            aria-label={`Select ${profile.username}`}
                          />
                        )}

                        <div className="avatar">
                          {profile.username.slice(0, 2)}
                        </div>

                        <div className="profile-meta">
                          <a
                            href={getProfileUrl(profile)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="profile-link"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span>@{profile.username}</span>
                            <ExternalLink size={14} />
                          </a>
                          <div className="profile-date">
                            {profile.displayName ? `${profile.displayName} · ` : ''}
                            {formatTimestamp(profile.timestamp)}
                          </div>
                        </div>
                      </div>

                      <div className="profile-actions">
                        {activeTab === 'pending' && (
                          <button
                            className="btn btn-danger btn-icon"
                            onClick={(e) => {
                              e.stopPropagation();
                              markSingleCancelled(profile);
                            }}
                            title="Mark as cancelled"
                            aria-label={`Mark @${profile.username} as cancelled`}
                          >
                            <UserMinus size={17} />
                          </button>
                        )}

                        {activeTab === 'cancelled' && (
                          <button
                            className="btn btn-ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              restoreProfile(profile.username);
                            }}
                            title="Restore to pending list"
                          >
                            <RotateCcw size={15} />
                            Restore
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      {cancelModalProfiles && (
        <div
          className="modal-backdrop"
          onClick={() => setCancelModalProfiles(null)}
        >
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>Cancel Follow Requests ({cancelModalProfiles.length})</h3>
              <button
                className="btn btn-ghost"
                onClick={() => setCancelModalProfiles(null)}
                aria-label="Close modal"
              >
                <X size={18} />
              </button>
            </div>

            <p className="modal-desc">
              {extensionConnected
                ? 'The Chrome Extension is connected. It will visit each selected profile in a background Instagram tab and cancel the request with safe rate-limit delays.'
                : 'Load the chrome-extension folder in chrome://extensions to enable one-click auto-cancellation, or open profiles manually below.'}
            </p>

            {extensionConnected && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <label htmlFor="rateLimitSelect" style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                  Rate limit:
                </label>
                <select
                  id="rateLimitSelect"
                  className="select-input"
                  value={rateLimitMode}
                  onChange={(e) => setRateLimitMode(e.target.value)}
                >
                  <option value="safe">Safe (10–15s delay + 45–60s cooldown / 10)</option>
                  <option value="moderate">Moderate (6–10s delay + 30–40s cooldown / 10)</option>
                </select>
              </div>
            )}

            <div className="modal-list">
              {cancelModalProfiles.map((profile) => (
                <div key={profile.id} className="modal-list-item">
                  <span>@{profile.username}</span>
                  <a
                    href={getProfileUrl(profile)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-ghost"
                  >
                    Open <ExternalLink size={13} />
                  </a>
                </div>
              ))}
            </div>

            <div className="modal-actions">
              <button
                className="btn btn-secondary"
                onClick={() => setCancelModalProfiles(null)}
              >
                Back
              </button>
              <button
                className="btn btn-secondary"
                onClick={() => confirmCancelRequests(false)}
              >
                Mark Cancelled Only
              </button>
              {extensionConnected ? (
                <button className="btn btn-danger" onClick={startExtensionCancel}>
                  <UserMinus size={15} />
                  Auto-Cancel via Extension
                </button>
              ) : (
                <button
                  className="btn btn-danger"
                  onClick={() => confirmCancelRequests(true)}
                >
                  <ExternalLink size={15} />
                  Open in Instagram &amp; Mark Cancelled
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
