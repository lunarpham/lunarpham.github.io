const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT_DIR = path.join(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

const IMAGE_EXT_BY_MIME = {
    'image/jpeg': '.jpg',
    'image/jpg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/avif': '.avif',
    'image/svg+xml': '.svg'
};

const IMAGE_FILE_RE = /\.(png|jpe?g|webp|gif|avif|svg)$/i;

// ===== Minimal Zero-Dependency .env Reader & Writer =====
function parseEnvContent(text) {
    const parsed = {};
    for (const rawLine of String(text || '').split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const cleaned = line.startsWith('export ') ? line.slice(7).trim() : line;
        const eqIdx = cleaned.indexOf('=');
        if (eqIdx === -1) continue;

        const key = cleaned.slice(0, eqIdx).trim();
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

        let val = cleaned.slice(eqIdx + 1);
        const trimmedVal = val.trim();
        if (
            (trimmedVal.startsWith('"') && trimmedVal.endsWith('"') && trimmedVal.length >= 2) ||
            (trimmedVal.startsWith("'") && trimmedVal.endsWith("'") && trimmedVal.length >= 2)
        ) {
            const quote = trimmedVal[0];
            val = trimmedVal.slice(1, -1);
            if (quote === '"') {
                val = val.replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
            }
        } else {
            // Strip inline comments for unquoted values (preceded by whitespace)
            const commentIdx = val.search(/\s+#/);
            if (commentIdx !== -1) val = val.slice(0, commentIdx);
            val = val.trim();
        }
        parsed[key] = val;
    }
    return parsed;
}

function formatEnvValue(val) {
    const str = String(val ?? '');
    if (str === '') return '';
    if (/[\s#"'\\]/.test(str)) {
        const escaped = str
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\r/g, '\\r')
            .replace(/\n/g, '\\n');
        return `"${escaped}"`;
    }
    return str;
}

function loadEnvFromDisk() {
    if (!fs.existsSync(ENV_PATH)) return {};
    try {
        const parsed = parseEnvContent(fs.readFileSync(ENV_PATH, 'utf-8'));
        for (const [k, v] of Object.entries(parsed)) {
            process.env[k] = v;
        }
        return parsed;
    } catch {
        return {};
    }
}

function writeEnvUpdates(updates) {
    const existingLines = fs.existsSync(ENV_PATH)
        ? fs.readFileSync(ENV_PATH, 'utf-8').split(/\r?\n/)
        : [
            '# Image Storage & Studio Environment Variables (gitignored)',
            ''
        ];

    const remaining = new Map(Object.entries(updates));
    const nextLines = existingLines.map(line => {
        const match = line.match(/^(\s*(?:export\s+)?)([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (!match) return line;
        const key = match[2];
        if (!remaining.has(key)) return line;
        const val = remaining.get(key);
        remaining.delete(key);
        return `${match[1]}${key}=${formatEnvValue(val)}`;
    });

    if (remaining.size > 0) {
        if (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() !== '') {
            nextLines.push('');
        }
        for (const [key, val] of remaining.entries()) {
            nextLines.push(`${key}=${formatEnvValue(val)}`);
        }
    }

    const output = nextLines.join('\n').replace(/\n*$/, '\n');
    fs.writeFileSync(ENV_PATH, output, 'utf-8');

    for (const [k, v] of Object.entries(updates)) {
        process.env[k] = String(v ?? '');
    }
}

function clampInt(val, min, max, fallback) {
    const n = parseInt(val, 10);
    if (Number.isNaN(n)) return fallback;
    return Math.max(min, Math.min(max, n));
}

function parseBool(val, fallback) {
    if (val === undefined || val === null || val === '') return fallback;
    const s = String(val).trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(s)) return true;
    if (['false', '0', 'no', 'off'].includes(s)) return false;
    return fallback;
}

function loadStorageConfig() {
    // Re-read .env so edits made directly in .env take effect immediately
    const fileEnv = loadEnvFromDisk();
    const env = (key, fallback = '') => {
        if (Object.prototype.hasOwnProperty.call(fileEnv, key)) return fileEnv[key];
        if (process.env[key] !== undefined) return process.env[key];
        return fallback;
    };

    return {
        provider: env('IMAGE_STORAGE_PROVIDER', 'r2') === 'custom' ? 'custom' : 'r2',
        r2: {
            endpoint: env('R2_ENDPOINT', '').trim(),
            bucket: env('R2_BUCKET', '').trim(),
            accessKeyId: env('R2_ACCESS_KEY_ID', '').trim(),
            secretAccessKey: env('R2_SECRET_ACCESS_KEY', '').trim(),
            publicUrl: env('R2_PUBLIC_URL', '').trim().replace(/\/+$/, ''),
            prefix: normalizePrefix(env('R2_PREFIX', 'uploads'))
        },
        custom: {
            endpoint: env('CUSTOM_UPLOAD_ENDPOINT', '').trim(),
            apiKey: env('CUSTOM_UPLOAD_API_KEY', '').trim(),
            headerName: env('CUSTOM_UPLOAD_HEADER_NAME', 'Authorization').trim() || 'Authorization',
            headerPrefix: env('CUSTOM_UPLOAD_HEADER_PREFIX', 'Bearer '),
            fieldName: env('CUSTOM_UPLOAD_FIELD_NAME', 'file').trim() || 'file',
            responseUrlPath: env('CUSTOM_UPLOAD_URL_PATH', 'url').trim() || 'url'
        },
        optimize: {
            enabled: parseBool(env('IMAGE_OPT_ENABLED', 'true'), true),
            maxWidth: clampInt(env('IMAGE_OPT_MAX_WIDTH', '1600'), 0, 4096, 1600),
            thumbMaxWidth: clampInt(env('IMAGE_OPT_THUMB_MAX_WIDTH', '800'), 0, 2400, 800),
            quality: clampInt(env('IMAGE_OPT_QUALITY', '85'), 10, 100, 85),
            convertToWebp: parseBool(env('IMAGE_OPT_WEBP', 'true'), true)
        }
    };
}

function getMissingFields(cfg) {
    if (cfg.provider === 'custom') {
        return cfg.custom.endpoint ? [] : ['Upload API Endpoint URL'];
    }
    const missing = [];
    if (!cfg.r2.endpoint) missing.push('S3 API Endpoint / Account ID');
    if (!cfg.r2.bucket) missing.push('Bucket Name');
    if (!cfg.r2.accessKeyId) missing.push('Access Key ID');
    if (!cfg.r2.secretAccessKey) missing.push('Secret Access Key');
    if (!cfg.r2.publicUrl) missing.push('Public Base URL (enable Public Development URL or Custom Domain in R2 bucket Settings)');
    return missing;
}

function isStorageConfigured(cfg) {
    return getMissingFields(cfg).length === 0;
}

function getSafeStorageConfig(cfg = loadStorageConfig()) {
    const missingFields = getMissingFields(cfg);
    return {
        provider: cfg.provider,
        configured: missingFields.length === 0,
        missingFields,
        r2: {
            endpoint: cfg.r2.endpoint,
            bucket: cfg.r2.bucket,
            accessKeyId: cfg.r2.accessKeyId,
            hasSecret: Boolean(cfg.r2.secretAccessKey),
            publicUrl: cfg.r2.publicUrl,
            prefix: cfg.r2.prefix
        },
        custom: {
            endpoint: cfg.custom.endpoint,
            hasApiKey: Boolean(cfg.custom.apiKey),
            headerName: cfg.custom.headerName,
            headerPrefix: cfg.custom.headerPrefix,
            fieldName: cfg.custom.fieldName,
            responseUrlPath: cfg.custom.responseUrlPath
        },
        optimize: {
            enabled: cfg.optimize?.enabled !== false,
            maxWidth: clampInt(cfg.optimize?.maxWidth, 0, 4096, 1600),
            thumbMaxWidth: clampInt(cfg.optimize?.thumbMaxWidth, 0, 2400, 800),
            quality: clampInt(cfg.optimize?.quality, 10, 100, 85),
            convertToWebp: cfg.optimize?.convertToWebp !== false
        }
    };
}

function normalizeR2Endpoint(rawEndpoint, bucketName = '') {
    let val = String(rawEndpoint || '').trim().replace(/\/+$/, '');
    if (!val) return '';
    // Allow pasting just the Cloudflare Account ID
    if (!/^https?:\/\//i.test(val)) {
        if (/^[a-f0-9]{32}$/i.test(val)) {
            val = `https://${val}.r2.cloudflarestorage.com`;
        } else {
            val = `https://${val}`;
        }
    }
    const parsed = new URL(val);
    // Strip accidental bucket path suffix if pasted from dashboard
    if (bucketName && parsed.pathname.replace(/^\/+|\/+$/g, '') === bucketName) {
        return `${parsed.protocol}//${parsed.host}`;
    }
    return `${parsed.protocol}//${parsed.host}`;
}

function normalizePrefix(prefix) {
    return String(prefix || '')
        .trim()
        .replace(/^\/+|\/+$/g, '')
        .replace(/[^a-zA-Z0-9/_-]+/g, '-');
}

function saveStorageConfig(incoming) {
    const current = loadStorageConfig();
    const next = {
        provider: incoming.provider === 'custom' ? 'custom' : 'r2',
        r2: {
            endpoint: String(incoming.r2?.endpoint ?? current.r2.endpoint).trim(),
            bucket: String(incoming.r2?.bucket ?? current.r2.bucket).trim(),
            accessKeyId: String(incoming.r2?.accessKeyId ?? current.r2.accessKeyId).trim(),
            secretAccessKey: incoming.r2?.clearSecret
                ? ''
                : (String(incoming.r2?.secretAccessKey || '').trim() || current.r2.secretAccessKey),
            publicUrl: String(incoming.r2?.publicUrl ?? current.r2.publicUrl).trim().replace(/\/+$/, ''),
            prefix: normalizePrefix(incoming.r2?.prefix ?? current.r2.prefix)
        },
        custom: {
            endpoint: String(incoming.custom?.endpoint ?? current.custom.endpoint).trim(),
            apiKey: incoming.custom?.clearApiKey
                ? ''
                : (String(incoming.custom?.apiKey || '').trim() || current.custom.apiKey),
            headerName: String(incoming.custom?.headerName ?? current.custom.headerName).trim() || 'Authorization',
            headerPrefix: incoming.custom?.headerPrefix !== undefined ? String(incoming.custom.headerPrefix) : current.custom.headerPrefix,
            fieldName: String(incoming.custom?.fieldName ?? current.custom.fieldName).trim() || 'file',
            responseUrlPath: String(incoming.custom?.responseUrlPath ?? current.custom.responseUrlPath).trim() || 'url'
        },
        optimize: {
            enabled: incoming.optimize?.enabled !== undefined ? Boolean(incoming.optimize.enabled) : (current.optimize?.enabled !== false),
            maxWidth: clampInt(incoming.optimize?.maxWidth ?? current.optimize?.maxWidth, 0, 4096, 1600),
            thumbMaxWidth: clampInt(incoming.optimize?.thumbMaxWidth ?? current.optimize?.thumbMaxWidth, 0, 2400, 800),
            quality: clampInt(incoming.optimize?.quality ?? current.optimize?.quality, 10, 100, 85),
            convertToWebp: incoming.optimize?.convertToWebp !== undefined ? Boolean(incoming.optimize.convertToWebp) : (current.optimize?.convertToWebp !== false)
        }
    };

    if (next.r2.endpoint) {
        try {
            next.r2.endpoint = normalizeR2Endpoint(next.r2.endpoint, next.r2.bucket);
        } catch {
            // Keep raw value so validation can report a clear error
        }
    }

    writeEnvUpdates({
        IMAGE_STORAGE_PROVIDER: next.provider,
        R2_ENDPOINT: next.r2.endpoint,
        R2_BUCKET: next.r2.bucket,
        R2_ACCESS_KEY_ID: next.r2.accessKeyId,
        R2_SECRET_ACCESS_KEY: next.r2.secretAccessKey,
        R2_PUBLIC_URL: next.r2.publicUrl,
        R2_PREFIX: next.r2.prefix,
        CUSTOM_UPLOAD_ENDPOINT: next.custom.endpoint,
        CUSTOM_UPLOAD_API_KEY: next.custom.apiKey,
        CUSTOM_UPLOAD_HEADER_NAME: next.custom.headerName,
        CUSTOM_UPLOAD_HEADER_PREFIX: next.custom.headerPrefix,
        CUSTOM_UPLOAD_FIELD_NAME: next.custom.fieldName,
        CUSTOM_UPLOAD_URL_PATH: next.custom.responseUrlPath,
        IMAGE_OPT_ENABLED: String(next.optimize.enabled),
        IMAGE_OPT_MAX_WIDTH: String(next.optimize.maxWidth),
        IMAGE_OPT_THUMB_MAX_WIDTH: String(next.optimize.thumbMaxWidth),
        IMAGE_OPT_QUALITY: String(next.optimize.quality),
        IMAGE_OPT_WEBP: String(next.optimize.convertToWebp)
    });

    return next;
}

// ===== AWS Signature Version 4 (Cloudflare R2 S3-compatible API) =====
function rfc3986Encode(str) {
    return encodeURIComponent(str).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

function encodeS3Path(keyPath) {
    return '/' + keyPath.split('/').filter(Boolean).map(rfc3986Encode).join('/');
}

function sha256Hex(data) {
    return crypto.createHash('sha256').update(data).digest('hex');
}

function hmac(key, data) {
    return crypto.createHmac('sha256', key).update(data).digest();
}

function formatAmzDate(date = new Date()) {
    const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
    return {
        amzDate: iso,            // YYYYMMDDTHHMMSSZ
        dateStamp: iso.slice(0, 8) // YYYYMMDD
    };
}

function signR2Request({ method, endpoint, bucket, key = '', query = {}, body = null, extraHeaders = {}, accessKeyId, secretAccessKey }) {
    const baseUrl = normalizeR2Endpoint(endpoint, bucket);
    const parsed = new URL(baseUrl);
    const host = parsed.host;
    const region = 'auto';
    const service = 's3';

    const pathSegments = key ? `${bucket}/${key}` : bucket;
    const canonicalUri = encodeS3Path(pathSegments);

    const queryPairs = Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${rfc3986Encode(k)}=${rfc3986Encode(String(v))}`);
    const canonicalQueryString = queryPairs.join('&');

    const payloadHash = body && body.length > 0 ? sha256Hex(body) : EMPTY_SHA256;
    const { amzDate, dateStamp } = formatAmzDate();

    const headerMap = {
        host,
        'x-amz-content-sha256': payloadHash,
        'x-amz-date': amzDate
    };
    for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null && v !== '') {
            headerMap[k.toLowerCase()] = String(v).trim();
        }
    }

    const sortedHeaderKeys = Object.keys(headerMap).sort();
    const canonicalHeaders = sortedHeaderKeys.map(k => `${k}:${headerMap[k]}\n`).join('');
    const signedHeaders = sortedHeaderKeys.join(';');

    const canonicalRequest = [
        method.toUpperCase(),
        canonicalUri,
        canonicalQueryString,
        canonicalHeaders,
        signedHeaders,
        payloadHash
    ].join('\n');

    const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
    const stringToSign = [
        'AWS4-HMAC-SHA256',
        amzDate,
        credentialScope,
        sha256Hex(canonicalRequest)
    ].join('\n');

    const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, region);
    const kService = hmac(kRegion, service);
    const kSigning = hmac(kService, 'aws4_request');
    const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    const fetchHeaders = {};
    for (const k of sortedHeaderKeys) {
        if (k !== 'host') fetchHeaders[k] = headerMap[k];
    }
    fetchHeaders['authorization'] = authorization;

    const url = `${baseUrl}${canonicalUri}${canonicalQueryString ? `?${canonicalQueryString}` : ''}`;
    return { url, headers: fetchHeaders };
}

function parseS3Error(xmlText, status) {
    const code = xmlText.match(/<Code>([^<]+)<\/Code>/)?.[1];
    const message = xmlText.match(/<Message>([^<]+)<\/Message>/)?.[1];
    if (code || message) return `R2 Error (${status}): ${code || ''} ${message || ''}`.trim();
    return `R2 request failed with HTTP ${status}`;
}

function buildObjectKey(prefix, originalName, contentType) {
    const now = new Date();
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const rand = crypto.randomBytes(3).toString('hex');

    const extFromName = path.extname(originalName || '').toLowerCase();
    const ext = (extFromName && IMAGE_FILE_RE.test(extFromName))
        ? extFromName
        : (IMAGE_EXT_BY_MIME[contentType] || '.png');

    const rawBase = path.basename(originalName || 'image', path.extname(originalName || ''));
    const safeBase = rawBase
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'image';

    const cleanPrefix = normalizePrefix(prefix);
    const filePart = `${Date.now()}-${rand}-${safeBase}${ext}`;
    return cleanPrefix ? `${cleanPrefix}/${ym}/${filePart}` : `${ym}/${filePart}`;
}

async function uploadToR2(cfg, { buffer, filename, contentType }) {
    const r2 = cfg.r2;
    const missing = getMissingFields(cfg);
    if (missing.length) {
        throw new Error(`Cloudflare R2 setup incomplete — missing: ${missing.join(', ')}.`);
    }

    const mime = contentType || 'application/octet-stream';
    const key = buildObjectKey(r2.prefix, filename, mime);
    const { url, headers } = signR2Request({
        method: 'PUT',
        endpoint: r2.endpoint,
        bucket: r2.bucket,
        key,
        body: buffer,
        extraHeaders: {
            'content-type': mime,
            'cache-control': 'public, max-age=31536000, immutable'
        },
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey
    });

    const res = await fetch(url, { method: 'PUT', headers, body: buffer });
    if (!res.ok) {
        throw new Error(parseS3Error(await res.text(), res.status));
    }

    const encodedKey = key.split('/').map(rfc3986Encode).join('/');
    const publicUrl = `${r2.publicUrl.replace(/\/+$/, '')}/${encodedKey}`;
    return { url: publicUrl, key, size: buffer.length, contentType: mime };
}

function getByDotPath(obj, dotPath) {
    if (!obj || !dotPath) return undefined;
    return dotPath.split('.').reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
}

async function uploadToCustomApi(cfg, { buffer, filename, contentType }) {
    const c = cfg.custom;
    if (!c.endpoint) {
        throw new Error('Custom upload endpoint URL is not configured.');
    }

    const form = new FormData();
    const blob = new Blob([buffer], { type: contentType || 'application/octet-stream' });
    form.append(c.fieldName || 'file', blob, filename || 'upload.png');

    const headers = {};
    if (c.apiKey) {
        headers[c.headerName || 'Authorization'] = `${c.headerPrefix ?? 'Bearer '}${c.apiKey}`;
    }

    const res = await fetch(c.endpoint, { method: 'POST', headers, body: form });
    const text = await res.text();
    if (!res.ok) {
        throw new Error(`Upload API failed (${res.status}): ${text.slice(0, 200)}`);
    }

    const trimmed = text.trim();
    if (/^https?:\/\//i.test(trimmed)) {
        return { url: trimmed, key: filename, size: buffer.length, contentType };
    }

    let json;
    try {
        json = JSON.parse(trimmed);
    } catch {
        throw new Error('Upload API returned non-JSON response that is not a URL.');
    }

    const extracted = getByDotPath(json, c.responseUrlPath || 'url')
        || json.url
        || json.data?.url
        || json.data?.link;

    if (!extracted || typeof extracted !== 'string') {
        throw new Error(`Could not find image URL at JSON path "${c.responseUrlPath || 'url'}".`);
    }

    return { url: extracted, key: filename, size: buffer.length, contentType };
}

async function uploadImage({ buffer, filename, contentType }) {
    const cfg = loadStorageConfig();
    if (cfg.provider === 'custom') {
        return uploadToCustomApi(cfg, { buffer, filename, contentType });
    }
    return uploadToR2(cfg, { buffer, filename, contentType });
}

async function testStorageConnection(overrideIncoming = null) {
    const current = loadStorageConfig();
    const cfg = overrideIncoming
        ? {
            provider: overrideIncoming.provider === 'custom' ? 'custom' : 'r2',
            r2: {
                ...current.r2,
                ...(overrideIncoming.r2 || {}),
                secretAccessKey: String(overrideIncoming.r2?.secretAccessKey || '').trim() || current.r2.secretAccessKey
            },
            custom: {
                ...current.custom,
                ...(overrideIncoming.custom || {}),
                apiKey: String(overrideIncoming.custom?.apiKey || '').trim() || current.custom.apiKey
            }
        }
        : current;

    if (cfg.provider === 'custom') {
        if (!cfg.custom.endpoint) throw new Error('Please enter an Upload Endpoint URL.');
        new URL(cfg.custom.endpoint);
        return { ok: true, message: `Custom endpoint URL looks valid (${cfg.custom.endpoint}).` };
    }

    const r2 = cfg.r2;
    if (!r2.endpoint || !r2.bucket || !r2.accessKeyId || !r2.secretAccessKey) {
        throw new Error('Please fill in Endpoint/Account ID, Bucket Name, Access Key ID, and Secret Access Key.');
    }

    const { url, headers } = signR2Request({
        method: 'GET',
        endpoint: r2.endpoint,
        bucket: r2.bucket,
        query: { 'list-type': '2', 'max-keys': '1' },
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey
    });

    const res = await fetch(url, { method: 'GET', headers });
    if (!res.ok) {
        throw new Error(parseS3Error(await res.text(), res.status));
    }

    const publicHint = r2.publicUrl ? '' : ' (Tip: set Public Base URL so uploaded images get public links.)';
    return { ok: true, message: `Connected to Cloudflare R2 bucket "${r2.bucket}"!${publicHint}` };
}

function decodeXmlEntities(str) {
    return str
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'");
}

async function listR2Images(limit = 60) {
    const cfg = loadStorageConfig();
    if (cfg.provider !== 'r2') {
        return { supported: false, images: [] };
    }
    const r2 = cfg.r2;
    const missing = getMissingFields(cfg);
    if (missing.length) {
        throw new Error(`Cloudflare R2 setup incomplete — missing: ${missing.join(', ')}.`);
    }

    const prefix = normalizePrefix(r2.prefix);
    const { url, headers } = signR2Request({
        method: 'GET',
        endpoint: r2.endpoint,
        bucket: r2.bucket,
        query: {
            'list-type': '2',
            'max-keys': String(limit),
            ...(prefix ? { prefix: `${prefix}/` } : {})
        },
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey
    });

    const res = await fetch(url, { method: 'GET', headers });
    const xml = await res.text();
    if (!res.ok) {
        throw new Error(parseS3Error(xml, res.status));
    }

    const items = [];
    const blockRe = /<Contents>([\s\S]*?)<\/Contents>/g;
    let m;
    while ((m = blockRe.exec(xml)) !== null) {
        const block = m[1];
        const keyRaw = block.match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
        if (!keyRaw) continue;
        const key = decodeXmlEntities(keyRaw);
        if (!IMAGE_FILE_RE.test(key)) continue;

        const lastModified = block.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1] || '';
        const size = Number(block.match(/<Size>(\d+)<\/Size>/)?.[1] || 0);
        const encodedKey = key.split('/').map(rfc3986Encode).join('/');
        items.push({
            key,
            url: `${r2.publicUrl.replace(/\/+$/, '')}/${encodedKey}`,
            size,
            lastModified
        });
    }

    items.sort((a, b) => Date.parse(b.lastModified || 0) - Date.parse(a.lastModified || 0));
    return { supported: true, images: items };
}

async function deleteR2Object(key) {
    const cfg = loadStorageConfig();
    if (cfg.provider !== 'r2') throw new Error('Delete is only supported for Cloudflare R2.');
    const r2 = cfg.r2;
    if (!r2.endpoint || !r2.bucket || !r2.accessKeyId || !r2.secretAccessKey) {
        throw new Error('Cloudflare R2 is not configured.');
    }

    const { url, headers } = signR2Request({
        method: 'DELETE',
        endpoint: r2.endpoint,
        bucket: r2.bucket,
        key,
        accessKeyId: r2.accessKeyId,
        secretAccessKey: r2.secretAccessKey
    });

    const res = await fetch(url, { method: 'DELETE', headers });
    if (!res.ok && res.status !== 204) {
        throw new Error(parseS3Error(await res.text(), res.status));
    }
    return { ok: true, key };
}

// Load .env into process.env on module load
loadEnvFromDisk();

module.exports = {
    ENV_PATH,
    parseEnvContent,
    loadEnvFromDisk,
    loadStorageConfig,
    getSafeStorageConfig,
    saveStorageConfig,
    normalizeR2Endpoint,
    signR2Request,
    uploadImage,
    testStorageConnection,
    listR2Images,
    deleteR2Object
};
