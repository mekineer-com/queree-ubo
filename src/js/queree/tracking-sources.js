/* Quer.ee tracking source selection; GPL-3.0-or-later. */

export const trackingAssetKey = 'queree-tracking-data';
export const trackingSource = {
    name: 'ghostery-trackerdb',
    url: 'https://github.com/ghostery/trackerdb/releases/latest/download/trackerdb.json',
    patterns: [
        'facebook_custom_audience',
        'linkedin_ads',
        'linkedin_analytics',
        'reddit_ads',
        'snapchat',
        'twitter_conversion_tracking',
    ],
};

export function trackingRules(content) {
    const data = JSON.parse(content);
    const rules = new Set();
    for ( const key of trackingSource.patterns ) {
        const filters = data.patterns?.[key]?.filters;
        if ( Array.isArray(filters) === false || filters.length === 0 ||
            filters.some(rule => typeof rule !== 'string' || rule.trim() === '' || /[\r\n]/.test(rule)) ) {
            throw new Error(`Quer.ee tracking rules are missing or invalid: ${key}`);
        }
        for ( const rule of filters ) { rules.add(rule); }
    }
    return Array.from(rules).join('\n');
}
