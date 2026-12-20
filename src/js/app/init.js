import { websiteMapNav } from '../modules/navbar.js';
import { renderAboutPage } from "../modules/about.js";
import { renderError } from './error.js';
import { fetchPosts, renderPostList } from '../modules/postlist.js';
import { fetchPostContent, renderPostContent } from '../modules/article.js';
import { renderRightSidebar, renderMobileLabels } from '../modules/categories.js';
import { config } from './config.js';
import { t } from '../modules/locales.js';
import { initSearch } from '../modules/search.js';
import { initScrollToTop } from '../modules/scroll.js';

export async function initBlog() {
    try {
        const app = document.getElementById('app');
        const urlParams = new URLSearchParams(window.location.search);
        const postFile = urlParams.get('post');
        const page = urlParams.get('page');
        const label = urlParams.get('label');
        const searchQuery = urlParams.get('search');
        const currentPage = parseInt(urlParams.get('p')) || 1;

        // Set page type for CSS layout control
        if (postFile) app.setAttribute('data-page', 'post');
        else if (page === 'about') app.setAttribute('data-page', 'about');
        else if (searchQuery) app.setAttribute('data-page', 'search');
        else if (label) app.setAttribute('data-page', 'label');
        else app.setAttribute('data-page', 'home');

        websiteMapNav();

        // Enable transitions after initial render to avoid flash of wrong theme
        setTimeout(() => {
            document.body.classList.add('theme-transition');
        }, 50);

        const contentElement = document.getElementById('content');
        if (!contentElement) throw new Error('Content element not found');

        const descriptionHTML = `<p>${t('blogDescription')}</p>`;

        if (page === 'about') {
            contentElement.innerHTML = `<div class="loading-container"><div class="loading-spinner"></div><p class="loading-text">${t('loading')}</p></div>`;
            // Fetch posts (for header search) and render about page in parallel
            const [posts] = await Promise.all([
                fetchPosts(),
                renderAboutPage()
            ]);
            if (Array.isArray(posts)) initSearch(posts, app);
            initScrollToTop();
            return;
        }

        let loadingHTML = `
            <div id="mobile-banner" class="mobile-banner">
                <img src="${config.author.banner}" alt="Banner" width="703" height="469" loading="lazy" decoding="async">
            </div>
            <div id="mobile-labels" class="mobile-labels"></div>
        `;
        if (!postFile && !label && !searchQuery) {
            loadingHTML += `
            <div class="section-header">
                <h2 class="section-title">${t('latestPosts')}</h2>
                <div class="section-dots"><span></span><span></span><span></span><span></span></div>
            </div>
            `;
        }
        loadingHTML += `<div class="loading-container"><div class="loading-spinner"></div><p class="loading-text">${t('loading')}</p></div>`;
        contentElement.innerHTML = loadingHTML;

        if (postFile) {
            // Fetch posts index and article markdown in parallel
            const [posts, postResult] = await Promise.all([
                fetchPosts(),
                fetchPostContent(`${postFile}.md`).catch(err => ({ error: err }))
            ]);

            if (!Array.isArray(posts)) throw new Error('Invalid posts data');
            initSearch(posts, app);
            renderRightSidebar(posts, descriptionHTML);

            if (postResult.error || !postResult.metadata?.title || !postResult.content) {
                console.error('Error loading post:', postResult.error || 'Invalid post data');
                renderError(contentElement, { message: t('postNotFound') });
            } else {
                const matchingPost = posts.find(p => p.file === postFile || p.file === `${postFile}.md`);
                await renderPostContent(
                    postResult.metadata.title,
                    postResult.metadata.datetime,
                    postResult.content,
                    matchingPost?.categories || [],
                    matchingPost
                );
                renderMobileLabels(posts, descriptionHTML);
            }
        } else {
            const posts = await fetchPosts();
            if (!Array.isArray(posts)) throw new Error('Invalid posts data');

            initSearch(posts, app);
            renderRightSidebar(posts, descriptionHTML);
            renderPostList(posts, label, searchQuery || '', currentPage);
            renderMobileLabels(posts, descriptionHTML);
        }

        // --- Scroll Button with Progress ---
        initScrollToTop();
    } catch (error) {
        console.error('Critical error:', error);
        renderError(document.body, { title: 'Initialization Error', message: error.message });
    }
}
