const nonExclusiveHosts = new Set([
    'acnc.gov.au',
    'bbc.co.uk',
    'bing.com',
    'github.com',
    'gmail.com',
    'google.com',
    'hotmail.com',
    'humanitix.com',
    'instagram.com',
    'linktr.ee',
    'sites.google.com',
    'wix.com',
    'wordpress.com',
]);

export function isNonExclusiveHost(domain) {
    return nonExclusiveHosts.has(domain);
}
