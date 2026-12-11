/**
 * Decodes Instagram's double-encoded UTF-8 mojibake strings (e.g. \u00f0\u009f\u00a6\u008b -> 🦋).
 */
function decodeInstagramText(str) {
  if (!str || typeof str !== 'string') return '';
  try {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code > 255) return str;
      bytes[i] = code;
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return str;
  }
}

/**
 * Extracts a clean Instagram username from an entry's value, title, or href.
 */
function extractUsername(entry, stringItem) {
  const rawValue = stringItem?.value?.trim();
  if (rawValue) return rawValue.replace(/^@/, '');

  const rawTitle = entry?.title?.trim();
  if (rawTitle) return rawTitle.replace(/^@/, '');

  const href = stringItem?.href?.trim();
  if (href) {
    try {
      const url = new URL(href);
      const parts = url.pathname.split('/').filter(Boolean);
      // Handle /_u/username or /username
      if (parts[0] === '_u' && parts[1]) return parts[1];
      if (parts[0]) return parts[0];
    } catch {
      // Fallback regex if URL is malformed
      const match = href.match(/instagram\.com\/(?:_u\/)?([^/?#]+)/i);
      if (match?.[1]) return match[1];
    }
  }

  return null;
}

/**
 * Normalizes an array of raw Instagram export items into a consistent profile list.
 * Supports both classic `string_list_data` exports and newer `label_values` exports.
 */
function normalizeItems(items, sourceCategory) {
  if (!Array.isArray(items)) return [];

  const seen = new Set();
  const result = [];

  for (const entry of items) {
    // Newer Meta/Instagram export format: { timestamp, media, label_values: [{ label, value }] }
    if (Array.isArray(entry?.label_values)) {
      const fields = {};
      for (const lv of entry.label_values) {
        if (lv?.label) {
          fields[lv.label.toLowerCase()] = lv.value ?? lv.href ?? '';
        }
      }

      let username = (
        fields.username ||
        fields.handle ||
        fields['user name'] ||
        entry?.title ||
        ''
      )
        .trim()
        .replace(/^@/, '');

      if (!username && (fields.url || fields.href)) {
        username = extractUsername(entry, { href: fields.url || fields.href }) || '';
      }

      if (username && !seen.has(username.toLowerCase())) {
        seen.add(username.toLowerCase());
        const timestamp = typeof entry?.timestamp === 'number' ? entry.timestamp : null;
        const displayName = decodeInstagramText((fields.name || '').trim());
        const webUrl = `https://www.instagram.com/${encodeURIComponent(username)}/`;
        const appUrl = `instagram://user?username=${encodeURIComponent(username)}`;

        result.push({
          id: `${sourceCategory}:${username.toLowerCase()}`,
          username,
          displayName,
          href: webUrl,
          webUrl,
          appUrl,
          timestamp,
          category: sourceCategory,
        });
      }
      continue;
    }

    // Classic Instagram export format: { title, string_list_data: [{ href, value, timestamp }] }
    const stringList = Array.isArray(entry?.string_list_data)
      ? entry.string_list_data
      : [entry];

    for (const item of stringList) {
      const username = extractUsername(entry, item);
      if (!username || seen.has(username.toLowerCase())) continue;
      seen.add(username.toLowerCase());

      const timestamp = typeof item?.timestamp === 'number'
        ? item.timestamp
        : typeof entry?.timestamp === 'number'
          ? entry.timestamp
          : null;

      const webUrl = `https://www.instagram.com/${encodeURIComponent(username)}/`;
      const appUrl = `instagram://user?username=${encodeURIComponent(username)}`;

      result.push({
        id: `${sourceCategory}:${username.toLowerCase()}`,
        username,
        displayName: '',
        href: item?.href || webUrl,
        webUrl,
        appUrl,
        timestamp,
        category: sourceCategory,
      });
    }
  }

  return result;
}

/**
 * Parses one or more Instagram JSON files and extracts pending follow requests,
 * followers, following, and accounts not following back.
 */
export function parseInstagramFiles(filesData) {
  const pendingMap = new Map();
  const followingMap = new Map();
  const followersMap = new Map();
  const unrecognizedFiles = [];

  const addAll = (targetMap, list) => {
    for (const item of list) {
      const key = item.username.toLowerCase();
      if (!targetMap.has(key)) {
        targetMap.set(key, item);
      }
    }
  };

  for (const { fileName, data, fromZip } of filesData) {
    const baseName = (fileName || '').split('/').pop().toLowerCase();
    let matchedAnyKey = false;

    if (Array.isArray(data)) {
      const isPendingName =
        baseName.includes('pending_follow_requests') ||
        baseName.includes("follow_requests_you've_sent") ||
        baseName.includes('follow_requests_sent');
      const isFollowersName = /^followers([_-]?\d+)?\.json$/.test(baseName);
      const isFollowingName = /^following([_-]?\d+)?\.json$/.test(baseName);

      if (isFollowersName) {
        addAll(followersMap, normalizeItems(data, 'followers'));
        matchedAnyKey = true;
      } else if (isFollowingName) {
        addAll(followingMap, normalizeItems(data, 'following'));
        matchedAnyKey = true;
      } else if (isPendingName) {
        addAll(pendingMap, normalizeItems(data, 'pending'));
        matchedAnyKey = true;
      } else if (!fromZip && filesData.length === 1) {
        // Allow a single manually uploaded custom-named JSON array as pending
        addAll(pendingMap, normalizeItems(data, 'pending'));
        matchedAnyKey = true;
      }
    } else if (data && typeof data === 'object') {
      const pendingKeys = [
        'relationships_follow_requests_sent',
        'relationships_permanent_follow_requests',
        'pending_follow_requests',
        'follow_requests_sent',
      ];
      for (const key of pendingKeys) {
        if (Array.isArray(data[key])) {
          addAll(pendingMap, normalizeItems(data[key], 'pending'));
          matchedAnyKey = true;
        }
      }

      if (Array.isArray(data.relationships_following)) {
        addAll(followingMap, normalizeItems(data.relationships_following, 'following'));
        matchedAnyKey = true;
      }

      if (Array.isArray(data.relationships_followers)) {
        addAll(followersMap, normalizeItems(data.relationships_followers, 'followers'));
        matchedAnyKey = true;
      }

      if (!matchedAnyKey) {
        const arrayEntries = Object.entries(data).filter(([, val]) => Array.isArray(val));
        for (const [key, arr] of arrayEntries) {
          const lowerKey = key.toLowerCase();
          if (
            (lowerKey.includes('request') || lowerKey.includes('pending')) &&
            !lowerKey.includes('received')
          ) {
            addAll(pendingMap, normalizeItems(arr, 'pending'));
            matchedAnyKey = true;
          } else if (lowerKey.includes('following')) {
            addAll(followingMap, normalizeItems(arr, 'following'));
            matchedAnyKey = true;
          } else if (lowerKey.includes('follower')) {
            addAll(followersMap, normalizeItems(arr, 'followers'));
            matchedAnyKey = true;
          }
        }
      }
    }

    if (!matchedAnyKey) {
      unrecognizedFiles.push(fileName);
    }
  }

  const followers = Array.from(followersMap.values());
  const following = Array.from(followingMap.values());
  const pendingRequests = Array.from(pendingMap.values());

  const followerSet = new Set(followers.map((f) => f.username.toLowerCase()));
  const notFollowingBack = following.filter(
    (f) => !followerSet.has(f.username.toLowerCase())
  );

  return {
    pendingRequests,
    notFollowingBack,
    followersCount: followers.length,
    followingCount: following.length,
    unrecognizedFiles,
  };
}

export function formatTimestamp(ts) {
  if (!ts) return 'Unknown date';
  const ms = ts > 1e12 ? ts : ts * 1000;
  return new Date(ms).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}
