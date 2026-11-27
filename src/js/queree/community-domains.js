/*******************************************************************************

    Quer.ee community-source category data
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

export const communityDomains = [
    'askubuntu.com',
    'facebook.com',
    'instagram.com',
    'linkedin.com',
    'mathoverflow.net',
    'medium.com',
    'pinterest.at',
    'pinterest.be',
    'pinterest.ca',
    'pinterest.ch',
    'pinterest.cl',
    'pinterest.co',
    'pinterest.co.at',
    'pinterest.co.in',
    'pinterest.co.kr',
    'pinterest.co.nz',
    'pinterest.co.uk',
    'pinterest.com',
    'pinterest.com.au',
    'pinterest.com.bo',
    'pinterest.com.ec',
    'pinterest.com.mx',
    'pinterest.com.pe',
    'pinterest.com.py',
    'pinterest.com.uy',
    'pinterest.com.vn',
    'pinterest.de',
    'pinterest.dk',
    'pinterest.ec',
    'pinterest.es',
    'pinterest.fr',
    'pinterest.hu',
    'pinterest.id',
    'pinterest.ie',
    'pinterest.in',
    'pinterest.it',
    'pinterest.jp',
    'pinterest.kr',
    'pinterest.mx',
    'pinterest.nl',
    'pinterest.nz',
    'pinterest.pe',
    'pinterest.ph',
    'pinterest.pt',
    'pinterest.ru',
    'pinterest.se',
    'pinterest.th',
    'pinterest.tw',
    'pinterest.uk',
    'pinterest.vn',
    'quora.com',
    'reddit.com',
    'serverfault.com',
    'stackapps.com',
    'stackexchange.com',
    'stackoverflow.com',
    'superuser.com',
    'threads.com',
    'threads.net',
    'tiktok.com',
    'twitter.com',
    'x.com',
    'youtube.com',
];

export function communityDomainFromHostname(hostname) {
    hostname = hostname.toLowerCase().replace(/\.$/, '');
    return communityDomains.find(domain =>
        hostname === domain || hostname.endsWith(`.${domain}`)
    );
}
