import { config } from '../app/config.js';
import { t } from './locales.js';

function buildLabelsHTML(posts) {
    const counts = {};
    for (const cat of config.categories) {
        counts[cat.slug] = 0;
    }
    for (const post of posts) {
        if (!post.categories) continue;
        for (const slug of post.categories) {
            if (slug in counts) counts[slug]++;
        }
    }

    return config.categories.map(cat => `
        <a href="?label=${cat.slug}" class="label-item">
            <i class="fa-solid fa-tag"></i>
            <span class="label-name">${t(cat.slug)}</span>
            <span class="label-count">(${counts[cat.slug] || 0})</span>
        </a>
    `).join('');
}

/**
 * Renders the desktop right sidebar once per page load.
 */
export function renderRightSidebar(posts, descriptionHTML) {
    const sidebarRight = document.getElementById('sidebar-right');
    if (!sidebarRight) return;

    const labelsHTML = buildLabelsHTML(posts);

    sidebarRight.innerHTML = `
        <div class="section-header">
            <h2>${t('aboutThisBlog')}</h2>
            <div class="section-dots"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="sidebar-about">
            <div class="sidebar-banner">
                <img src="${config.author.banner}" alt="Banner" width="703" height="469" loading="lazy" decoding="async">
            </div>
            <div class="sidebar-description">${descriptionHTML}</div>
        </div>
        <div class="section-header">
            <h2>${t('labels')}</h2>
            <div class="section-dots"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="labels-grid">
            ${labelsHTML}
        </div>
    `;
}

/**
 * Renders the mobile labels & description section after main #content has been populated.
 */
export function renderMobileLabels(posts, descriptionHTML) {
    const mobileLabels = document.getElementById('mobile-labels');
    if (!mobileLabels) return;

    const labelsHTML = buildLabelsHTML(posts);

    mobileLabels.innerHTML = `
        <div class="section-header">
            <h2>${t('aboutThisBlog')}</h2>
            <div class="section-dots"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="sidebar-about">
            <div class="sidebar-description">${descriptionHTML}</div>
        </div>
        <div class="section-header">
            <h2>${t('labels')}</h2>
            <div class="section-dots"><span></span><span></span><span></span><span></span></div>
        </div>
        <div class="labels-grid">
            ${labelsHTML}
        </div>
    `;
}

/**
 * Convenience wrapper kept for backwards compatibility.
 */
export function renderCategoriesSidebar(posts, descriptionHTML) {
    renderRightSidebar(posts, descriptionHTML);
    renderMobileLabels(posts, descriptionHTML);
}
