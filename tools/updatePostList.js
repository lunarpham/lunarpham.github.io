const fs = require('fs');
const path = require('path');

const postsDir = path.join(__dirname, '..', 'posts');
const output = path.join(__dirname, '..', 'public', 'posts.json');

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_HM_RE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}$/;
const DATE_HMS_RE = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/;

function stripOuterQuotes(str) {
    const trimmed = String(str || '').trim();
    if (
        (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
        (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
        return trimmed.slice(1, -1).replace(/\\"/g, '"').trim();
    }
    return trimmed;
}

function normalizeDatetime(raw) {
    const cleaned = stripOuterQuotes(raw);
    if (!cleaned) return '';
    if (DATE_ONLY_RE.test(cleaned)) return `${cleaned} 00:00:00`;
    if (DATE_HM_RE.test(cleaned)) return `${cleaned.replace('T', ' ')}:00`;
    const match = cleaned.match(DATE_HMS_RE);
    if (match) return `${match[1]} ${match[2]}`;
    return cleaned;
}

function parseDatetimeMs(raw) {
    const normalized = normalizeDatetime(raw);
    if (!normalized) return 0;
    const ms = Date.parse(normalized.replace(' ', 'T'));
    return Number.isNaN(ms) ? 0 : ms;
}

function parseFrontMatter(markdown) {
    const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    if (!match) return { metadata: {}, body: markdown };

    const metadata = {};
    for (const line of match[1].split(/\r?\n/)) {
        const sepIdx = line.indexOf(':');
        if (sepIdx === -1) continue;
        const key = line.slice(0, sepIdx).trim();
        const value = line.slice(sepIdx + 1).trim();
        if (!key) continue;
        metadata[key] = stripOuterQuotes(value);
    }

    const body = markdown.slice(match[0].length);
    return { metadata, body };
}

function buildPostList() {
    if (!fs.existsSync(postsDir)) {
        fs.mkdirSync(postsDir, { recursive: true });
    }

    const posts = fs.readdirSync(postsDir)
        .filter(file => file.endsWith('.md'))
        .map(file => {
            const filePath = path.join(postsDir, file);
            const content = fs.readFileSync(filePath, 'utf-8');
            const { metadata } = parseFrontMatter(content);

            const categories = metadata.categories
                ? metadata.categories.split(',').map(c => c.trim()).filter(Boolean).slice(0, 1)
                : [];

            return {
                file: file.replace(/\.md$/i, ''),
                title: metadata.title || 'Untitled',
                datetime: normalizeDatetime(metadata.datetime) || 'Unknown Date',
                thumbnail: metadata.thumbnail || 'https://i.imgur.com/ereERid.png',
                summary: metadata.summary || 'No summary available.',
                categories
            };
        });

    // Sort posts by datetime descending (newest first), with filename tie-breaker
    posts.sort((a, b) => {
        const diff = parseDatetimeMs(b.datetime) - parseDatetimeMs(a.datetime);
        return diff !== 0 ? diff : b.file.localeCompare(a.file);
    });

    fs.writeFileSync(output, JSON.stringify(posts, null, 2) + '\n', 'utf-8');
    return posts;
}

if (require.main === module) {
    const posts = buildPostList();
    console.log(`Updated public/posts.json with ${posts.length} posts.`);
}

module.exports = {
    buildPostList,
    parseFrontMatter,
    normalizeDatetime,
    parseDatetimeMs,
    stripOuterQuotes
};
