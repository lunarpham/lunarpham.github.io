import { renderError } from '../app/error.js';
import { config } from '../app/config.js';
import { t } from './locales.js';
import { isBookmarked, toggleBookmark } from './bookmarks.js';
import { formatDatetime, normalizeDatetime, toIsoAttr } from './datetime.js';

let markedModulePromise = null;

async function getMarked() {
    if (!markedModulePromise) {
        markedModulePromise = import('https://cdn.jsdelivr.net/npm/marked@15/lib/marked.esm.js').then(({ marked }) => {
            marked.use({
                breaks: true,
                gfm: true,
                renderer: {
                    image(token) {
                        const href = typeof token === 'object' ? (token.href || '') : String(token || '');
                        const title = typeof token === 'object' ? (token.title || '') : '';
                        const text = typeof token === 'object' ? (token.text || '') : '';
                        const safeAlt = text.replace(/"/g, '&quot;');
                        const titleAttr = title ? ` title="${title.replace(/"/g, '&quot;')}"` : '';
                        return `<img src="${href}" alt="${safeAlt}"${titleAttr} loading="lazy" decoding="async">`;
                    }
                }
            });
            return marked;
        });
    }
    return markedModulePromise;
}

async function highlightCodeBlocks(container) {
    const blocks = container.querySelectorAll('pre code');
    if (!blocks.length) return;

    if (!document.getElementById('hljs-theme-css')) {
        const link = document.createElement('link');
        link.id = 'hljs-theme-css';
        link.rel = 'stylesheet';
        link.href = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.8.0/styles/github-dark.min.css';
        document.head.appendChild(link);
    }

    if (typeof window.hljs === 'undefined') {
        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = 'https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.8.0/highlight.min.js';
            script.onload = resolve;
            script.onerror = reject;
            document.head.appendChild(script);
        });
    }

    blocks.forEach(block => window.hljs.highlightElement(block));
}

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

export async function fetchPostContent(file) {
    try {
        const response = await fetch(`./posts/${file}`);
        if (!response.ok) throw new Error(`Failed to load post: ${response.statusText}`);
        const markdown = await response.text();
        const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
        if (!match) throw new Error('Invalid markdown format');

        const frontMatter = match[1].trim();
        const content = markdown.slice(match[0].length).trim();
        const metadata = {};
        for (const line of frontMatter.split(/\r?\n/)) {
            const sepIdx = line.indexOf(':');
            if (sepIdx === -1) continue;
            const key = line.slice(0, sepIdx).trim();
            const val = line.slice(sepIdx + 1).trim();
            if (!key) continue;
            metadata[key] = stripOuterQuotes(val);
        }
        if (metadata.datetime) {
            metadata.datetime = normalizeDatetime(metadata.datetime);
        }
        if (!metadata.title || !metadata.datetime) throw new Error('Missing required fields');
        return { metadata, content };
    } catch (error) {
        console.error('Error in fetchPostContent:', error);
        throw error;
    }
}

export async function renderPostContent(title, datetime, markdownContent, categories = [], postObj = null) {
    const contentElement = document.getElementById('content');
    try {
        const marked = await getMarked();
        const formattedDatetime = formatDatetime(datetime);
        document.title = `${title} — ${config.title}`;

        // Build breadcrumb: Home > Category > Title
        const crumbs = [`<a href="/">${t('home')}</a>`];
        if (categories.length > 0) {
            const slug = categories[0];
            const label = t(slug) || slug;
            crumbs.push(`<a href="/?label=${slug}">${label}</a>`);
        }
        crumbs.push(`<span class="breadcrumb-current">${title}</span>`);
        const breadcrumbHTML = crumbs.join('<span class="breadcrumb-sep">›</span>');

        let actionButtonsHTML = '';
        if (postObj) {
            const isSaved = isBookmarked(postObj.file);
            const iconClass = isSaved ? 'fa-solid fa-bookmark' : 'fa-regular fa-bookmark';

            actionButtonsHTML = `
                <div class="article-actions" style="margin-left: auto; display: flex; gap: 8px; align-items: center;">
                    <button class="article-action-btn ${isSaved ? 'active' : ''}" id="article-bookmark-btn" aria-label="Bookmark">
                        <i class="${iconClass}"></i>
                    </button>
                    <button class="article-action-btn" id="article-share-btn" aria-label="Share">
                        <i class="fa-regular fa-paper-plane"></i>
                    </button>
                </div>
            `;
        }

        const modalThumbnail = postObj && postObj.thumbnail ? postObj.thumbnail : config.author.banner;
        const shareModalHTML = `
            <div id="share-modal" class="share-modal">
                <div class="share-modal-overlay"></div>
                <div class="share-modal-content">
                    <div class="share-modal-header">
                        <h3>${t('shareWith')}</h3>
                        <button id="close-share-modal" class="share-modal-close">Close <i class="fa-solid fa-xmark"></i></button>
                    </div>
                    <div class="share-modal-preview">
                        <img id="share-modal-thumb" data-src="${modalThumbnail}" alt="Thumbnail" decoding="async">
                        <div class="share-preview-info">
                            <div class="share-preview-title">${title}</div>
                            <div class="share-preview-domain">${window.location.hostname}</div>
                        </div>
                    </div>
                    <div class="share-options">
                        <button class="share-btn-option" data-platform="facebook"><i class="fa-brands fa-facebook-f"></i><span>Facebook</span></button>
                        <button class="share-btn-option" data-platform="whatsapp"><i class="fa-brands fa-whatsapp"></i><span>WhatsApp</span></button>
                        <button class="share-btn-option" data-platform="twitter"><i class="fa-brands fa-x-twitter"></i><span>X / Twitter</span></button>
                        <button class="share-btn-option" data-platform="telegram"><i class="fa-brands fa-telegram"></i><span>Telegram</span></button>
                        <button class="share-btn-option" data-platform="pinterest"><i class="fa-brands fa-pinterest"></i><span>Pinterest</span></button>
                        <button class="share-btn-option" data-platform="linkedin"><i class="fa-brands fa-linkedin-in"></i><span>LinkedIn</span></button>
                        <button class="share-btn-option" data-platform="line"><i class="fa-brands fa-line"></i><span>Line</span></button>
                        <button class="share-btn-option" data-platform="email"><i class="fa-solid fa-envelope"></i><span>Email</span></button>
                    </div>
                    <div class="share-link-section">
                        <div class="share-link-text">${t('orCopyLink')}</div>
                        <div class="share-copy-container">
                            <i class="fa-solid fa-link share-link-icon"></i>
                            <input type="text" id="share-link-input" value="${window.location.href}" readonly>
                            <button id="share-copy-btn"><i class="fa-regular fa-clipboard"></i></button>
                        </div>
                    </div>
                </div>
            </div>
        `;

        contentElement.innerHTML = `
            <div id="mobile-banner" class="mobile-banner">
                <img src="${config.author.banner}" alt="Banner" width="703" height="469" loading="lazy" decoding="async">
            </div>
            <div id="mobile-labels" class="mobile-labels"></div>
            <div class="article-container">
                <nav class="breadcrumb" aria-label="Breadcrumb">${breadcrumbHTML}</nav>
                <div class="article-meta" style="display: flex; align-items: center;">
                    <img src="${config.author.avatar}" alt="${config.author.nickname}" width="40" height="40" decoding="async">
                    <div>
                        <div class="article-meta-author">${config.author.nickname}</div>
                        <time class="article-meta-date" datetime="${toIsoAttr(datetime)}">${formattedDatetime}</time>
                    </div>
                    ${actionButtonsHTML}
                </div>
                <h1 class="article-title">${title}</h1>
                <div class="article-content">${marked.parse(markdownContent)}</div>
                <div class="back-to-posts-container">
                    <a href="/" class="back-to-posts-btn">
                        <i class="fa-solid fa-arrow-left"></i> ${t('backToPosts')}
                    </a>
                </div>
            </div>
            ${shareModalHTML}
        `;

        // Lazy-load Highlight.js only if the article contains code blocks
        highlightCodeBlocks(contentElement).catch(err => console.error('Failed to load highlight.js:', err));

        // Add event listener for bookmark inside article
        if (postObj) {
            const articleBookmarkBtn = document.getElementById('article-bookmark-btn');
            if (articleBookmarkBtn) {
                const syncArticleBookmarkUI = () => {
                    const saved = isBookmarked(postObj.file);
                    articleBookmarkBtn.classList.toggle('active', saved);
                    const icon = articleBookmarkBtn.querySelector('i');
                    if (icon) icon.className = saved ? 'fa-solid fa-bookmark' : 'fa-regular fa-bookmark';
                };

                articleBookmarkBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    let catLabel = t('general');
                    if (categories && categories.length > 0) {
                        catLabel = t(categories[0]) || categories[0];
                    }
                    const postData = {
                        id: postObj.file,
                        title: title,
                        url: `?post=${postObj.file.replace('.md', '')}`,
                        thumbnail: postObj.thumbnail,
                        categoryLabel: catLabel
                    };
                    const result = toggleBookmark(postData);

                    if (result === 'limit') {
                        const toast = document.createElement('div');
                        toast.className = 'bookmark-toast';
                        toast.textContent = t('bookmarkLimitReached');
                        document.body.appendChild(toast);
                        requestAnimationFrame(() => toast.classList.add('visible'));
                        setTimeout(() => {
                            toast.classList.remove('visible');
                            setTimeout(() => toast.remove(), 300);
                        }, 2500);
                        return;
                    }

                    syncArticleBookmarkUI();
                });

                window.addEventListener('bookmarks-updated', syncArticleBookmarkUI);
            }

            const shareBtn = document.getElementById('article-share-btn');
            const shareModal = document.getElementById('share-modal');
            const shareModalThumb = document.getElementById('share-modal-thumb');
            const closeBtn = document.getElementById('close-share-modal');
            const overlay = shareModal?.querySelector('.share-modal-overlay');
            const copyBtn = document.getElementById('share-copy-btn');
            const copyInput = document.getElementById('share-link-input');
            const optionBtns = document.querySelectorAll('.share-btn-option');

            if (shareBtn && shareModal) {
                const openModal = () => {
                    // Defer thumbnail download until user opens share modal
                    if (shareModalThumb && !shareModalThumb.getAttribute('src')) {
                        const deferredSrc = shareModalThumb.getAttribute('data-src');
                        if (deferredSrc) shareModalThumb.setAttribute('src', deferredSrc);
                    }
                    shareModal.classList.add('active');
                };
                const closeModal = () => shareModal.classList.remove('active');

                shareBtn.addEventListener('click', (e) => {
                    e.preventDefault();
                    openModal();
                });

                closeBtn?.addEventListener('click', closeModal);
                overlay?.addEventListener('click', closeModal);

                copyBtn?.addEventListener('click', async () => {
                    try {
                        await navigator.clipboard.writeText(copyInput.value);
                        copyInput.select();
                        const oldIcon = copyBtn.innerHTML;
                        copyBtn.innerHTML = '<i class="fa-solid fa-check" style="color: var(--green);"></i>';
                        setTimeout(() => copyBtn.innerHTML = oldIcon, 2000);
                    } catch (err) {
                        console.error('Copy failed', err);
                    }
                });

                optionBtns.forEach(btn => {
                    btn.addEventListener('click', () => {
                        const platform = btn.getAttribute('data-platform');
                        const url = encodeURIComponent(window.location.href);
                        const text = encodeURIComponent(title);
                        let shareUrl = '';

                        switch (platform) {
                            case 'facebook': shareUrl = `https://www.facebook.com/sharer/sharer.php?u=${url}`; break;
                            case 'twitter': shareUrl = `https://twitter.com/intent/tweet?url=${url}&text=${text}`; break;
                            case 'whatsapp': shareUrl = `https://api.whatsapp.com/send?text=${text}%20${url}`; break;
                            case 'telegram': shareUrl = `https://t.me/share/url?url=${url}&text=${text}`; break;
                            case 'linkedin': shareUrl = `https://www.linkedin.com/sharing/share-offsite/?url=${url}`; break;
                            case 'pinterest': shareUrl = `https://pinterest.com/pin/create/button/?url=${url}&description=${text}`; break;
                            case 'line': shareUrl = `https://social-plugins.line.me/lineit/share?url=${url}`; break;
                            case 'email': shareUrl = `mailto:?subject=${text}&body=${url}`; break;
                        }
                        if (shareUrl) window.open(shareUrl, '_blank', 'width=600,height=600');
                        closeModal();
                    });
                });
            }
        }
    } catch (error) {
        console.error('Error rendering post:', error);
        renderError(contentElement, { message: `Error: ${error.message}` });
    }
}
