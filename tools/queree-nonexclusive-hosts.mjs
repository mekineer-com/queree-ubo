const nonExclusiveHosts = new Set([
    'acnc.gov.au',
    'apps.apple.com',
    'bbc.co.uk',
    'beacons.ai',
    'bing.com',
    'github.com',
    'gitlab.com',
    'gmail.com',
    'google.com',
    'hotmail.com',
    'humanitix.com',
    'instagram.com',
    'linktr.ee',
    'lnkd.in',
    'notion.site',
    'notion.so',
    'play.google.com',
    'replit.com',
    'sites.google.com',
    'substack.com',
    'wix.com',
    'wordpress.com',
    'ycombinator.com',
]);

export function isNonExclusiveHost(domain) {
    return nonExclusiveHosts.has(domain);
}
