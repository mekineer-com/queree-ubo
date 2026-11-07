/* Quer.ee advertising profile; GPL-3.0-or-later. */

export const popupAdsAssetKey =
    'https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/popupads.txt';

export const requiredLists = [
    'adguard-generic',
    'ublock-filters',
    'easylist',
    'spa-0',
    popupAdsAssetKey,
];

export const eligibilityExceptions = [
    '@@||google-analytics.com^',
    '@@||stats.g.doubleclick.net^',
    '@@||static.ads-twitter.com/uwt.js',
    '@@||twnmm.com/js/*/adobe_audience_manager$script',
    '@@||secure.quantserve.com^$object',
    '@@||googletagmanager.com^',
    '||googletagmanager.com^$script,domain=foxnews.com,important,badfilter',
];

export const popupAdsAsset = {
    content: 'filters',
    contentURL: [
        popupAdsAssetKey,
        'assets/queree/popupads.txt',
    ],
    title: 'HaGeZi Pop-Up Ads (Quer.ee)',
    group: 'custom',
    external: true,
    off: true,
    submitter: 'queree',
    updateAfter: 8 / 24,
};

export function preserveAdProfileFallbacks(sources) {
    const adguard = sources['adguard-generic'];
    if ( adguard === undefined ) { return; }
    const urls = [].concat(adguard.contentURL || []);
    const fallback = 'assets/queree/adguard-ads.txt';
    if ( urls.includes(fallback) ) { return; }
    adguard.contentURL = [ ...urls, fallback ];
}

export async function initializeAdProfileAssets(ublock, assets) {
    if ( ublock.quereeFilterLists.size !== 0 ) { return; }
    await assets.registerAssetSource(popupAdsAssetKey, popupAdsAsset);
    // Also initialize native bad-list data when ordinary filters used a selfie.
    await ublock.getAvailableLists();
    for ( const key of requiredLists ) { ublock.quereeFilterLists.add(key); }
}
