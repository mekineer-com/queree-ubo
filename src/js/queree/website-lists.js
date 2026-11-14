import { MatchPatternMap } from './vendor/ublacklist/match-pattern.js';
import { promotionSources } from './vendor/website-lists.js';

export const urlPatternMatcher = '@ublacklist/match-pattern@2.0.0';

const promotionPatterns = new MatchPatternMap();
for ( const source of promotionSources ) {
    for ( const rule of source.rules ) {
        promotionPatterns.set(rule, { kind: source.kind || 'advertising', list: source.name, rule });
    }
}

export function listedPromotionalURLReasons(rawURL) {
    let url;
    try {
        url = new URL(rawURL);
    } catch {
        return [];
    }
    if ( url.protocol !== 'http:' && url.protocol !== 'https:' ) { return []; }
    return promotionPatterns.get(url.href).map(reason => ({
        ...reason,
        request_url: url.href,
    }));
}
