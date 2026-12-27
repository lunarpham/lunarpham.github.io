const http = require('http');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { buildPostList, parseFrontMatter, normalizeDatetime } = require('./updatePostList');
const {
    getSafeStorageConfig,
    saveStorageConfig,
    uploadImage,
    testStorageConnection,
    listR2Images,
    deleteR2Object
} = require('./r2Storage');

const ROOT_DIR = path.join(__dirname, '..');
const POSTS_DIR = path.join(ROOT_DIR, 'posts');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const CATEGORIES_FILE = path.join(ROOT_DIR, 'src', 'js', 'app', 'categories.js');
const STUDIO_HTML = path.join(__dirname, 'studio.html');

const DEFAULT_PORT = 3456;
const portArg = process.argv.find(arg => arg.startsWith('--port='));
const PORT = Number(portArg ? portArg.split('=')[1] : process.env.PORT) || DEFAULT_PORT;

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml'
};

function sendJSON(res, status, data) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
}

function readRawBody(req, maxBytes = 25 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(new Error('Uploaded file exceeds 25 MB limit'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

function readBody(req, maxBytes = 5 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(new Error('Request body too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf-8');
                resolve(raw ? JSON.parse(raw) : {});
            } catch {
                reject(new Error('Invalid JSON payload'));
            }
        });
        req.on('error', reject);
    });
}

function sanitizeSlug(slug) {
    return String(slug || '')
        .trim()
        .replace(/\.md$/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
}

function sanitizeCategorySlug(slug) {
    return String(slug || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/gi, 'd')
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9-]+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^-|-$/g, '');
}

function formatNowDatetime() {
    const now = new Date();
    const pad = n => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
        `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function escapeFrontMatterValue(val) {
    return String(val || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, ' ').trim();
}

function parseCategoriesInput(categories, category) {
    if (Array.isArray(categories)) {
        return categories.map(c => String(c).trim()).filter(Boolean);
    }
    const raw = categories !== undefined && categories !== null ? categories : category;
    return String(raw || '')
        .split(',')
        .map(c => c.trim())
        .filter(Boolean);
}

function buildMarkdownFile({ title, datetime, thumbnail, summary, categories, content }) {
    const singleCategory = parseCategoriesInput(categories)[0] || '';

    const frontMatter = [
        '---',
        `title: "${escapeFrontMatterValue(title)}"`,
        `datetime: "${escapeFrontMatterValue(normalizeDatetime(datetime) || formatNowDatetime())}"`,
        `thumbnail: "${escapeFrontMatterValue(thumbnail)}"`,
        `summary: "${escapeFrontMatterValue(summary)}"`,
        `categories: ${singleCategory}`,
        '---'
    ].join('\n');

    const cleanBody = String(content || '').replace(/\r\n/g, '\n').replace(/^\n+/, '');
    return `${frontMatter}\n${cleanBody}${cleanBody.endsWith('\n') ? '' : '\n'}`;
}

function readCategories() {
    if (!fs.existsSync(CATEGORIES_FILE)) return [];
    const raw = fs.readFileSync(CATEGORIES_FILE, 'utf-8');
    const match = raw.match(/export\s+const\s+categories\s*=\s*(\[[\s\S]*?\])\s*;/);
    if (!match) return [];
    const parsed = JSON.parse(match[1]);
    return Array.isArray(parsed)
        ? parsed.map(c => ({
            slug: sanitizeCategorySlug(c.slug),
            en: String(c.en || c.slug || '').trim(),
            vi: String(c.vi || c.en || c.slug || '').trim()
        })).filter(c => c.slug)
        : [];
}

function writeCategories(list) {
    const seen = new Set();
    const cleaned = [];
    for (const item of list) {
        const slug = sanitizeCategorySlug(item.slug);
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        const en = String(item.en || slug).trim();
        const vi = String(item.vi || en).trim();
        cleaned.push({ slug, en, vi });
    }
    const content = `// Managed by Lunar Blog Post Studio (tools/studio.js)\nexport const categories = ${JSON.stringify(cleaned, null, 4)};\n`;
    fs.writeFileSync(CATEGORIES_FILE, content, 'utf-8');
    return cleaned;
}

function formatCategoriesForClient(list) {
    return list.map(c => ({
        slug: c.slug,
        en: c.en,
        vi: c.vi,
        label: c.en || c.slug,
        labelVi: c.vi || c.en || c.slug
    }));
}

function replaceCategoryInPosts(oldSlug, newSlug) {
    if (!fs.existsSync(POSTS_DIR)) return { updatedPostsCount: 0, posts: buildPostList() };

    let updatedPostsCount = 0;
    const files = fs.readdirSync(POSTS_DIR).filter(f => f.endsWith('.md'));

    for (const file of files) {
        const fullPath = path.join(POSTS_DIR, file);
        const raw = fs.readFileSync(fullPath, 'utf-8');
        const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        if (!fmMatch) continue;

        const { metadata } = parseFrontMatter(raw);
        const currentCats = metadata.categories
            ? metadata.categories.split(',').map(c => c.trim()).filter(Boolean)
            : [];

        if (!currentCats.includes(oldSlug)) continue;

        const nextCats = [];
        for (const c of currentCats) {
            const mapped = c === oldSlug ? newSlug : c;
            if (mapped && !nextCats.includes(mapped)) nextCats.push(mapped);
        }

        const updatedFmBlock = fmMatch[1].replace(
            /^categories\s*:.*$/m,
            `categories: ${nextCats[0] || ''}`
        );
        const updatedRaw = raw.replace(fmMatch[1], updatedFmBlock);
        fs.writeFileSync(fullPath, updatedRaw, 'utf-8');
        updatedPostsCount++;
    }

    const posts = buildPostList();
    return { updatedPostsCount, posts };
}

let cachedSiteMeta = null;
async function loadBlogConfig() {
    if (!cachedSiteMeta) {
        const configPath = path.join(ROOT_DIR, 'src', 'js', 'app', 'config.js');
        const { config } = await import(pathToFileURL(configPath).href);
        cachedSiteMeta = {
            title: config.title || 'Lunar Blog',
            author: config.author?.nickname || 'Author'
        };
    }

    return {
        ...cachedSiteMeta,
        categories: formatCategoriesForClient(readCategories()),
        storage: getSafeStorageConfig()
    };
}

function resolveSafePostPath(slug) {
    const safe = sanitizeSlug(slug);
    if (!safe) return null;
    const fullPath = path.resolve(POSTS_DIR, `${safe}.md`);
    if (!fullPath.startsWith(path.resolve(POSTS_DIR) + path.sep)) return null;
    return { slug: safe, fullPath };
}

const server = http.createServer(async (req, res) => {
    try {
        const parsedUrl = new URL(req.url, `http://127.0.0.1:${PORT}`);
        const pathname = parsedUrl.pathname;

        // Serve Studio HTML
        if (req.method === 'GET' && (pathname === '/' || pathname === '/studio')) {
            const html = fs.readFileSync(STUDIO_HTML, 'utf-8');
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
            return;
        }

        // Serve public/ assets for preview
        if (req.method === 'GET' && pathname.startsWith('/public/')) {
            const rel = pathname.slice('/public/'.length);
            const filePath = path.resolve(PUBLIC_DIR, rel);
            if (filePath.startsWith(path.resolve(PUBLIC_DIR) + path.sep) && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
                fs.createReadStream(filePath).pipe(res);
                return;
            }
            res.writeHead(404);
            res.end('Not found');
            return;
        }

        // API: Blog config & categories
        if (req.method === 'GET' && pathname === '/api/config') {
            const data = await loadBlogConfig();
            sendJSON(res, 200, data);
            return;
        }

        // API: Image Storage config (Cloudflare R2 / Custom API)
        if (req.method === 'GET' && pathname === '/api/storage/config') {
            sendJSON(res, 200, getSafeStorageConfig());
            return;
        }

        if (req.method === 'PUT' && pathname === '/api/storage/config') {
            const body = await readBody(req);
            const saved = saveStorageConfig(body);
            sendJSON(res, 200, { ok: true, storage: getSafeStorageConfig(saved) });
            return;
        }

        if (req.method === 'POST' && pathname === '/api/storage/test') {
            const body = await readBody(req);
            try {
                const result = await testStorageConnection(body && Object.keys(body).length ? body : null);
                sendJSON(res, 200, result);
            } catch (testErr) {
                sendJSON(res, 400, { ok: false, error: testErr.message || 'Connection test failed' });
            }
            return;
        }

        if (req.method === 'POST' && pathname === '/api/upload') {
            const buffer = await readRawBody(req);
            if (!buffer || buffer.length === 0) {
                sendJSON(res, 400, { error: 'Empty file upload.' });
                return;
            }
            const contentType = String(req.headers['content-type'] || 'application/octet-stream').split(';')[0].trim();
            const rawName = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : 'image.png';
            const uploaded = await uploadImage({ buffer, filename: rawName, contentType });
            sendJSON(res, 200, { ok: true, ...uploaded });
            return;
        }

        if (req.method === 'GET' && pathname === '/api/storage/images') {
            const result = await listR2Images();
            sendJSON(res, 200, result);
            return;
        }

        if (req.method === 'DELETE' && pathname === '/api/storage/images') {
            const key = parsedUrl.searchParams.get('key') || '';
            if (!key) {
                sendJSON(res, 400, { error: 'Missing object key.' });
                return;
            }
            const result = await deleteR2Object(key);
            sendJSON(res, 200, result);
            return;
        }

        // API: List categories
        if (req.method === 'GET' && pathname === '/api/categories') {
            sendJSON(res, 200, { categories: formatCategoriesForClient(readCategories()) });
            return;
        }

        // API: Add category
        if (req.method === 'POST' && pathname === '/api/categories') {
            const body = await readBody(req);
            const en = String(body.en || body.label || '').trim();
            const vi = String(body.vi || body.labelVi || en).trim();
            const slug = sanitizeCategorySlug(body.slug || en);

            if (!slug) {
                sendJSON(res, 400, { error: 'A valid category slug is required.' });
                return;
            }
            if (!en) {
                sendJSON(res, 400, { error: 'English label is required.' });
                return;
            }

            const existing = readCategories();
            if (existing.some(c => c.slug === slug)) {
                sendJSON(res, 409, { error: `Category "${slug}" already exists.` });
                return;
            }

            const updated = writeCategories([...existing, { slug, en, vi }]);
            sendJSON(res, 200, { ok: true, categories: formatCategoriesForClient(updated) });
            return;
        }

        // API: Reorder categories
        if (req.method === 'PUT' && pathname === '/api/categories') {
            const body = await readBody(req);
            if (!Array.isArray(body.order)) {
                sendJSON(res, 400, { error: 'Expected "order" array of category slugs.' });
                return;
            }
            const existing = readCategories();
            const bySlug = new Map(existing.map(c => [c.slug, c]));
            const reordered = [];
            for (const slug of body.order) {
                const item = bySlug.get(slug);
                if (item) {
                    reordered.push(item);
                    bySlug.delete(slug);
                }
            }
            for (const leftover of bySlug.values()) reordered.push(leftover);

            const updated = writeCategories(reordered);
            sendJSON(res, 200, { ok: true, categories: formatCategoriesForClient(updated) });
            return;
        }

        // API: Edit category (rename slug / change EN & VI labels)
        if (req.method === 'PUT' && pathname.startsWith('/api/categories/')) {
            const oldSlug = sanitizeCategorySlug(decodeURIComponent(pathname.slice('/api/categories/'.length)));
            const body = await readBody(req);
            const existing = readCategories();
            const idx = existing.findIndex(c => c.slug === oldSlug);
            if (idx === -1) {
                sendJSON(res, 404, { error: 'Category not found.' });
                return;
            }

            const en = String(body.en ?? body.label ?? existing[idx].en).trim();
            const vi = String(body.vi ?? body.labelVi ?? existing[idx].vi ?? en).trim();
            const newSlug = sanitizeCategorySlug(body.slug || oldSlug);

            if (!newSlug) {
                sendJSON(res, 400, { error: 'A valid category slug is required.' });
                return;
            }
            if (!en) {
                sendJSON(res, 400, { error: 'English label is required.' });
                return;
            }
            if (newSlug !== oldSlug && existing.some(c => c.slug === newSlug)) {
                sendJSON(res, 409, { error: `Category "${newSlug}" already exists.` });
                return;
            }

            existing[idx] = { slug: newSlug, en, vi: vi || en };
            const updated = writeCategories(existing);

            let updatedPostsCount = 0;
            let posts = null;
            if (newSlug !== oldSlug && body.updatePosts !== false) {
                const resPosts = replaceCategoryInPosts(oldSlug, newSlug);
                updatedPostsCount = resPosts.updatedPostsCount;
                posts = resPosts.posts;
            }

            sendJSON(res, 200, {
                ok: true,
                oldSlug,
                newSlug,
                categories: formatCategoriesForClient(updated),
                updatedPostsCount,
                posts
            });
            return;
        }

        // API: Delete category
        if (req.method === 'DELETE' && pathname.startsWith('/api/categories/')) {
            const targetSlug = sanitizeCategorySlug(decodeURIComponent(pathname.slice('/api/categories/'.length)));
            const stripFromPosts = parsedUrl.searchParams.get('stripFromPosts') === 'true';
            const existing = readCategories();
            if (!existing.some(c => c.slug === targetSlug)) {
                sendJSON(res, 404, { error: 'Category not found.' });
                return;
            }

            const updated = writeCategories(existing.filter(c => c.slug !== targetSlug));
            let updatedPostsCount = 0;
            let posts = null;
            if (stripFromPosts) {
                const resPosts = replaceCategoryInPosts(targetSlug, null);
                updatedPostsCount = resPosts.updatedPostsCount;
                posts = resPosts.posts;
            }

            sendJSON(res, 200, {
                ok: true,
                deletedSlug: targetSlug,
                categories: formatCategoriesForClient(updated),
                updatedPostsCount,
                posts
            });
            return;
        }

        // API: List all posts
        if (req.method === 'GET' && pathname === '/api/posts') {
            const posts = buildPostList();
            sendJSON(res, 200, { posts });
            return;
        }

        // API: Get single post
        if (req.method === 'GET' && pathname.startsWith('/api/posts/')) {
            const rawSlug = decodeURIComponent(pathname.slice('/api/posts/'.length));
            const resolved = resolveSafePostPath(rawSlug);
            if (!resolved || !fs.existsSync(resolved.fullPath)) {
                sendJSON(res, 404, { error: 'Post not found' });
                return;
            }
            const rawMarkdown = fs.readFileSync(resolved.fullPath, 'utf-8');
            const { metadata, body } = parseFrontMatter(rawMarkdown);
            const categories = metadata.categories
                ? metadata.categories.split(',').map(c => c.trim()).filter(Boolean).slice(0, 1)
                : [];

            sendJSON(res, 200, {
                file: resolved.slug,
                title: metadata.title || '',
                datetime: normalizeDatetime(metadata.datetime) || formatNowDatetime(),
                thumbnail: metadata.thumbnail || '',
                summary: metadata.summary || '',
                categories,
                content: body
            });
            return;
        }

        // API: Create or update post
        if (req.method === 'POST' && pathname === '/api/posts') {
            const body = await readBody(req);
            const title = String(body.title || '').trim();
            const resolved = resolveSafePostPath(body.slug);

            if (!title) {
                sendJSON(res, 400, { error: 'Title is required.' });
                return;
            }
            if (!resolved) {
                sendJSON(res, 400, { error: 'A valid filename slug (letters, numbers, hyphens) is required.' });
                return;
            }

            const datetime = normalizeDatetime(body.datetime) || formatNowDatetime();
            if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(datetime)) {
                sendJSON(res, 400, { error: 'Datetime must be in YYYY-MM-DD HH:mm:ss format.' });
                return;
            }

            const originalResolved = body.originalSlug ? resolveSafePostPath(body.originalSlug) : null;
            const isRenaming = originalResolved && originalResolved.slug !== resolved.slug;
            const isCreatingNew = !originalResolved;

            if ((isCreatingNew || isRenaming) && fs.existsSync(resolved.fullPath) && !body.overwrite) {
                sendJSON(res, 409, { error: `A post named "${resolved.slug}.md" already exists.` });
                return;
            }

            if (!fs.existsSync(POSTS_DIR)) {
                fs.mkdirSync(POSTS_DIR, { recursive: true });
            }

            const categories = parseCategoriesInput(body.categories, body.category);
            if (categories.length > 1) {
                sendJSON(res, 400, { error: 'A post can only be assigned one category.' });
                return;
            }

            const markdown = buildMarkdownFile({
                title,
                datetime,
                thumbnail: body.thumbnail || '',
                summary: body.summary || '',
                categories,
                content: body.content || ''
            });

            fs.writeFileSync(resolved.fullPath, markdown, 'utf-8');

            if (isRenaming && fs.existsSync(originalResolved.fullPath)) {
                fs.unlinkSync(originalResolved.fullPath);
            }

            const posts = buildPostList();
            sendJSON(res, 200, {
                ok: true,
                file: resolved.slug,
                datetime,
                postsCount: posts.length,
                posts
            });
            return;
        }

        // API: Delete post
        if (req.method === 'DELETE' && pathname.startsWith('/api/posts/')) {
            const rawSlug = decodeURIComponent(pathname.slice('/api/posts/'.length));
            const resolved = resolveSafePostPath(rawSlug);
            if (!resolved || !fs.existsSync(resolved.fullPath)) {
                sendJSON(res, 404, { error: 'Post not found' });
                return;
            }
            fs.unlinkSync(resolved.fullPath);
            const posts = buildPostList();
            sendJSON(res, 200, { ok: true, postsCount: posts.length, posts });
            return;
        }

        // API: Manual rebuild posts.json
        if (req.method === 'POST' && pathname === '/api/rebuild') {
            const posts = buildPostList();
            sendJSON(res, 200, { ok: true, postsCount: posts.length, posts });
            return;
        }

        sendJSON(res, 404, { error: 'Not found' });
    } catch (err) {
        console.error('[Studio Error]', err);
        sendJSON(res, 500, { error: err.message || 'Internal server error' });
    }
});

server.listen(PORT, '127.0.0.1', () => {
    console.log(`\n  Lunar Blog Post Studio is running!`);
    console.log(`  Open: http://localhost:${PORT}`);
    console.log(`  Posts folder: ${POSTS_DIR}`);
    console.log(`  Press Ctrl+C to stop.\n`);
});
