import path from 'node:path';

const URL_SCHEME = /^(?:https?|file|data):/i;
const MARKDOWN_IMAGE = /^!\[([^\]]*)\]\(([^)]+)\)$/;

function stripWrapping(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '<' && last === '>') || (first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

export function resolveImageSource(raw, { homeDir = '', cwd = '' } = {}) {
  const cleaned = stripWrapping(raw);
  if (!cleaned) return null;

  if (URL_SCHEME.test(cleaned)) {
    if (cleaned.toLowerCase().startsWith('data:') && !cleaned.toLowerCase().startsWith('data:image/')) {
      return null;
    }
    return cleaned;
  }

  if (cleaned === '~' || cleaned.startsWith('~/')) {
    if (!homeDir) return cleaned;
    return cleaned === '~' ? homeDir : path.join(homeDir, cleaned.slice(2));
  }

  if (path.isAbsolute(cleaned)) return cleaned;
  return cwd ? path.resolve(cwd, cleaned) : cleaned;
}

export function parseImageBlock(text, options = {}) {
  if (typeof text !== 'string') return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  let rawSource = lines[0];
  let caption = lines.slice(1).join(' ');

  const md = MARKDOWN_IMAGE.exec(rawSource);
  if (md) {
    rawSource = md[2];
    if (!caption && md[1].trim()) caption = md[1].trim();
  }

  const source = resolveImageSource(rawSource, options);
  if (!source) return null;

  return {
    source,
    displayPath: stripWrapping(rawSource),
    caption: caption || null,
  };
}

export function computeMaxBox({ terminalWidth = 80, terminalHeight = 40, maxCols = 80, maxRows = 24 } = {}) {
  const width = Math.max(16, Math.min(maxCols, Math.floor(terminalWidth) - 8));
  const height = Math.max(8, Math.min(maxRows, Math.floor(terminalHeight * 0.45)));
  return { width, height };
}

export function computeFittedBox({ imageWidth, imageHeight, cellAspectRatio = 2, maxWidth, maxHeight }) {
  if (!(imageWidth > 0) || !(imageHeight > 0) || !(maxWidth > 0) || !(maxHeight > 0)) return null;
  const ratio = cellAspectRatio > 0 ? cellAspectRatio : 2;
  const cellAspect = (imageWidth / imageHeight) * ratio;
  const scale = Math.min(maxWidth / cellAspect, maxHeight);
  return {
    width: Math.max(1, Math.min(maxWidth, Math.round(cellAspect * scale))),
    height: Math.max(1, Math.min(maxHeight, Math.round(scale))),
  };
}
