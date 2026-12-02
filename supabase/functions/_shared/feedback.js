export const feedbackStatuses = [
  'new', 'under_review', 'awaiting_user', 'planned', 'in_progress', 'awaiting_user_reply', 'implemented', 'resolved', 'rejected', 'closed',
  // Statuses stored by earlier releases remain valid.
  'seen', 'working', 'important', 'archived',
];
export const feedbackPriorities = ['low', 'medium', 'high', 'critical'];
const legacyStatuses = { seen: 'under_review', working: 'in_progress', important: 'under_review', archived: 'closed' };

const maximumMessageLength = 5000;
const invisibleCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060\ufeff]/g;
const deviceControlCharacters = /[\p{Cc}\u2028\u2029]/u;
const deviceValues = {
  deviceType: new Set(['Desktop', 'Mobile', 'Tablet', 'Scanner', 'Console', 'Other', 'Unknown']),
  operatingSystem: new Set(['Windows', 'Android', 'iOS', 'macOS', 'Linux', 'ChromeOS', 'Other', 'Unknown']),
  browser: new Set(['Edge', 'Opera', 'Samsung Internet', 'Firefox', 'Chrome', 'Safari', 'Unknown']),
  verificationStatus: new Set(['not-verified', 'user-confirmed']),
};
const deviceTextLimits = {
  deviceName: 100,
  manufacturer: 100,
  model: 120,
  osVersion: 100,
  firmwareVersion: 100,
  assetTag: 100,
  serialNumber: 120,
  browserVersion: 100,
  octoVersion: 100,
  language: 100,
  timezone: 100,
};

function sanitizeText(value) {
  return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').replace(invisibleCharacters, '').trim() : '';
}

export function validateFeedbackSubmission(body, games) {
  if (!['suggestion', 'issue'].includes(body.type)) {
    throw Object.assign(new Error('Choose Suggestion or Issue.'), { status: 400 });
  }
  if (typeof body.message !== 'string') {
    throw Object.assign(new Error('Message is required and must be 5,000 characters or fewer.'), { status: 400 });
  }
  const message = sanitizeText(body.message);
  if (!message || message.length > maximumMessageLength) {
    throw Object.assign(new Error('Message is required and must be 5,000 characters or fewer.'), { status: 400 });
  }
  if (body.gameId !== undefined && body.gameId !== null && body.gameId !== ''
    && (typeof body.gameId !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(body.gameId))) {
    throw Object.assign(new Error('Choose a valid game from the library.'), { status: 400 });
  }
  const gameId = body.type === 'issue' && typeof body.gameId === 'string' && body.gameId ? body.gameId : null;
  if (gameId && !games.some((game) => game.id === gameId && game.status === 'published')) {
    throw Object.assign(new Error('Choose a game from the current public library.'), { status: 400 });
  }
  const rawDeviceInfo = body.deviceInfo;
  if (rawDeviceInfo !== undefined && rawDeviceInfo !== null
    && (typeof rawDeviceInfo !== 'object' || Array.isArray(rawDeviceInfo))) {
    throw Object.assign(new Error('Device details must be an object.'), { status: 400 });
  }
  const input = rawDeviceInfo && typeof rawDeviceInfo === 'object' ? rawDeviceInfo : {};
  if (input.deviceRelated !== undefined && typeof input.deviceRelated !== 'boolean') {
    throw Object.assign(new Error('Device-related status must be true or false.'), { status: 400 });
  }
  const deviceRelated = input.deviceRelated === true;
  const deviceInfo = { deviceRelated };
  // Client input cannot claim verified provenance; only server-controlled sources are stored.
  const sources = { deviceRelated: 'user-entered' };
  const addText = (key, source = 'user-entered') => {
    const value = input[key];
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string') {
      throw Object.assign(new Error(`${key} must be text.`), { status: 400 });
    }
    const trimmed = value.trim();
    if (deviceControlCharacters.test(trimmed)) {
      throw Object.assign(new Error(`${key} must not contain control characters.`), { status: 400 });
    }
    if (trimmed.length > deviceTextLimits[key]) {
      throw Object.assign(new Error(`${key} must be ${deviceTextLimits[key]} characters or fewer.`), { status: 400 });
    }
    if (!trimmed) return;
    deviceInfo[key] = trimmed;
    sources[key] = source;
  };
  const addChoice = (key, source = 'user-entered') => {
    const value = input[key];
    if (value === undefined || value === null || value === '') return;
    if (typeof value !== 'string' || !deviceValues[key].has(value)) {
      throw Object.assign(new Error(`${key} must be a supported value.`), { status: 400 });
    }
    deviceInfo[key] = value;
    sources[key] = source;
  };
  if (deviceRelated) {
    addText('deviceName');
    if (!deviceInfo.deviceName) {
      throw Object.assign(new Error('Device name is required when this inquiry is about a device.'), { status: 400 });
    }
    addChoice('deviceType', input.sources?.deviceType === 'browser-detected' ? 'browser-detected' : 'user-entered');
    addText('manufacturer');
    addText('model');
    addChoice('operatingSystem', input.sources?.operatingSystem === 'browser-detected' ? 'browser-detected' : 'user-entered');
    addText('osVersion', input.sources?.osVersion === 'browser-detected' ? 'browser-detected' : 'user-entered');
    addText('firmwareVersion');
    addText('assetTag');
    addText('serialNumber');
    addChoice('verificationStatus');
    if (!deviceInfo.verificationStatus) {
      throw Object.assign(new Error('Choose a verification status for the device.'), { status: 400 });
    }
    sources.verificationStatus = 'user-entered';
  }
  addChoice('browser', 'browser-detected');
  addText('browserVersion', 'browser-detected');
  addText('octoVersion', 'browser-detected');
  addText('language', 'browser-detected');
  addText('timezone', 'browser-detected');
  const resolution = input.screenResolution;
  if (typeof resolution === 'string' && /^\d{1,5} × \d{1,5}$/.test(resolution.trim())) {
    deviceInfo.screenResolution = resolution.trim();
    sources.screenResolution = 'browser-detected';
  }
  deviceInfo.sources = sources;
  return { type: body.type, gameId, message, deviceInfo };
}

export function normalizeFeedback(row) {
  let deviceInfo = {};
  if (typeof row.device_info === 'string') {
    try {
      const parsed = JSON.parse(row.device_info || '{}');
      deviceInfo = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      deviceInfo = {};
    }
  } else if (row.device_info && typeof row.device_info === 'object' && !Array.isArray(row.device_info)) {
    deviceInfo = row.device_info;
  }
  const folder = typeof row.folder === 'string' && row.folder.trim() ? row.folder.trim() : 'inbox';
  const assignedTo = typeof row.assigned_admin === 'string' && row.assigned_admin.trim()
    ? row.assigned_admin.trim()
    : typeof row.assignee === 'string' && row.assignee.trim() ? row.assignee.trim() : null;
  const isRead = Boolean(row.is_read || row.read_at);
  const isPinned = Boolean(row.is_pinned || row.pinned_at);
  const isStarred = Boolean(row.is_starred || row.starred_at);
  return {
    id: row.id,
    ticketNumber: row.ticket_number || null,
    userAccessEnabled: Boolean(row.access_token_hash),
    type: row.type,
    gameId: row.game_id,
    message: row.message,
    deviceInfo,
    status: legacyStatuses[row.status] || row.status,
    priority: row.priority || 'medium',
    archived: Boolean(row.archived_at),
    deleted: Boolean(row.deleted_at),
    read: isRead,
    pinned: isPinned,
    starred: isStarred,
    folder,
    assignedTo,
    adminNotes: row.admin_notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function validateFeedbackPriority(priority) {
  if (!feedbackPriorities.includes(priority)) {
    throw Object.assign(new Error('Choose a valid ticket priority.'), { status: 400 });
  }
  return priority;
}

export function validateConversationMessage(value) {
  const message = sanitizeText(value);
  if (!message || message.length > maximumMessageLength) {
    throw Object.assign(new Error('A reply is required and must be 5,000 characters or fewer.'), { status: 400 });
  }
  return message;
}

export function validateFeedbackStatus(status) {
  if (!feedbackStatuses.includes(status)) {
    throw Object.assign(new Error('Choose a valid feedback status.'), { status: 400 });
  }
  return status;
}

export function validateAdminNotes(value) {
  if (typeof value !== 'string' || value.length > 5000) {
    throw Object.assign(new Error('Admin notes must be 5,000 characters or fewer.'), { status: 400 });
  }
  return sanitizeText(value);
}
