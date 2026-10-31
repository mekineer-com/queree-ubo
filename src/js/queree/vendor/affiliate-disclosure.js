/*******************************************************************************

    Quer.ee affirmative affiliate-disclosure detector
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const patterns = [
        /\bwhen you (?:buy|purchase) through (?:our|these|the) links,? (?:we|i) may earn (?:an? )?commissions?\b/i,
        /\b(?:we|i) may earn (?:an? )?commissions? (?:if|when) you (?:buy|purchase) through (?:our|these|the) links\b/i,
        /\bthis (?:page|article|post) contains affiliate links,? (?:and )?(?:we|i) may earn (?:an? )?commissions?\b/i,
        /\b(?:we|i) may earn money (?:from (?:our|the) partners )?when you click (?:on )?(?:a|our|the) (?:partner )?links?\b/i,
        /\bas an amazon associate,? (?:we|i) earn from qualifying purchases\b/i,
    ];
    const openingQuotes = new Set([ '"', "'", '\u2018', '\u201C' ]);
    const closingQuotes = new Set([ '"', "'", '\u2019', '\u201D' ]);

    globalThis.__quereeAffiliateDisclosure = text => {
        if ( typeof text !== 'string' ) { return; }
        const normalized = text.replace(/\s+/g, ' ').trim();
        for ( const pattern of patterns ) {
            const match = pattern.exec(normalized);
            if ( match === null ) { continue; }
            const before = normalized.slice(0, match.index).trimEnd().slice(-1);
            const after = normalized.slice(match.index + match[0].length)
                .trimStart().slice(0, 1);
            if ( openingQuotes.has(before) || closingQuotes.has(after) ) { continue; }
            return match[0].slice(0, 256);
        }
    };
})()
