/* Quer.ee search page layouts; GPL-3.0-or-later. */

import bundled from './search-layouts-v1.json' with { type: 'json' };

export const layoutAssetKey = 'queree-search-layouts-v1';
let current = bundled;

export function searchLayouts() {
    return current;
}

// Keep the bundle as the schema. Selectors also appear inside generated CSS:
// allow simple selectors and attribute matches, not rules, escapes or functions.
function parseLayouts(text) {
    if ( typeof text !== 'string' || text.length > 16384 ) {
        throw new Error('Invalid search layout file');
    }
    const data = JSON.parse(text);
    if ( data?.format !== bundled.format || !Number.isSafeInteger(data.revision) ||
        data.revision < current.revision || Object.keys(data).length !== Object.keys(bundled).length ) {
        throw new Error('Incompatible or outdated search layout');
    }
    for ( const [ engine, fields ] of Object.entries(bundled) ) {
        if ( typeof fields !== 'object' ) { continue; }
        const layout = data[engine];
        if ( !layout || Object.keys(layout).length !== Object.keys(fields).length ) {
            throw new Error('Unexpected search layout fields');
        }
        for ( const name of Object.keys(fields) ) {
            const selector = layout[name];
            // Appended cards lose IDs, handlers and engine-specific JS attributes.
            const card = name === 'headingSelector' || name === 'containerSelector' || name === 'descriptionSelector';
            if ( typeof selector !== 'string' || selector.length > 512 ||
                (card && /#|\[(?:id\b|on|js(?:action|controller|data|name|model)\b|ping\b|srcdoc\b)/i.test(selector)) ||
                !/^(?:[\w.#>, -]|\[[\w-]+(?:[*^$~|]?="[\w=-]+")?\])+$/.test(selector) ||
                (data.revision === current.revision && selector !== current[engine][name]) ) {
                throw new Error('Invalid or unversioned search selector');
            }
            document.documentElement.matches(selector);
        }
    }
    return data;
}

export async function initializeSearchLayouts(assets) {
    assets.addObserver((topic, details) => {
        if ( details.assetKey !== layoutAssetKey ) { return; }
        if ( topic === 'before-asset-cache-write' ) {
            parseLayouts(details.content);
        } else if ( topic === 'after-asset-updated' ) {
            current = details.content ? parseLayouts(details.content) : bundled;
        }
    });
    await assets.registerAssetSource(layoutAssetKey, {
        content: 'text',
        contentURL: [ 'https://quer.ee/extension/layouts/v1.json' ],
        title: 'Quer.ee search layouts',
        submitter: 'queree',
        persistRegistry: true,
        updateAfter: 1,
    });
    const cached = await assets.fromCache(layoutAssetKey);
    if ( cached ) { current = parseLayouts(cached); }
}
