/*******************************************************************************

    Quer.ee known platforms
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

export const approvedPlatforms = [
    'facebook.com',
    'linkedin.com',
    'reddit.com',
    'twitter.com',
    'x.com',
    'youtube.com',
];

export function approvedPlatformFromHostname(hostname) {
    hostname = hostname.toLowerCase().replace(/\.$/, '');
    return approvedPlatforms.find(domain =>
        hostname === domain || hostname.endsWith(`.${domain}`)
    );
}
