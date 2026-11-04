import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { domainToASCII } from 'node:url';
import { runInNewContext } from 'node:vm';
import { FilteringContext } from '../../src/js/filtering-context.js';
import { CompiledListReader, CompiledListWriter } from '../../src/js/static-filtering-io.js';
import { AstFilterParser, utils } from '../../src/js/static-filtering-parser.js';
import staticNetFilteringEngine from '../../src/js/static-net-filtering.js';
import { LineIterator } from '../../src/js/text-utils.js';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const controller = read('src/js/queree/controller.js');
const declarations = [ 'requiredLists', 'eligibilityExceptions' ].map(name => {
    const match = controller.match(new RegExp(`^const ${name} = \\[[\\s\\S]*?\\];`, 'm'));
    assert.ok(match, `Missing controller configuration: ${name}`);
    return match[0];
});
const { requiredLists, eligibilityExceptions } = runInNewContext(
    `${declarations.join('\n')}\n({ requiredLists, eligibilityExceptions });`
);
const assets = {
    'adguard-generic': 'assets/queree/adguard-ads.txt',
    'ublock-filters': 'dist/build/uAssets/prod/filters/filters.min.txt',
};
const environment = [ 'ublock', 'firefox', 'native_css_has', 'html_filtering', 'user_stylesheet' ];

publicSuffixList.parse(read(
    'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat'
), domainToASCII);

// Mirror the controller's native network-only profile, without browser imports.
function compile(assetKey, raw) {
    const writer = new CompiledListWriter();
    writer.properties.set('name', assetKey);
    const parser = new AstFilterParser({
        trustedSource: true,
        maxTokenLength: staticNetFilteringEngine.MAX_TOKEN_LENGTH,
        nativeCssHas: true,
        canFilterResponseBody: true,
    });
    const compiler = staticNetFilteringEngine.createCompiler(parser);
    const lines = new LineIterator(utils.preparser.prune(raw, environment));
    const errors = [];
    compiler.start(writer);
    while ( lines.eot() === false ) {
        let line = lines.next();
        while ( line.endsWith(' \\') && lines.peek(4) === '    ' ) {
            line = line.slice(0, -2).trim() + lines.next().trim();
        }
        parser.parse(line);
        if ( parser.isFilter() === false ) { continue; }
        if ( parser.hasError() ) {
            if ( parser.isNetworkFilter() ) { errors.push(line.trim()); }
            continue;
        }
        if ( parser.isNetworkFilter() === false ) { continue; }
        if ( compiler.compile(parser, writer) ) { continue; }
        if ( compiler.error !== undefined ) { errors.push(compiler.error); }
    }
    compiler.finish(writer);
    parser.finish();
    // The pinned AdGuard asset has these two pre-existing invalid network rules.
    assert.deepEqual(errors, assetKey === 'adguard-generic' ? [
        '.com/aS/feedclick?s=$all,match-case',
        '||nuvid.com/NB*.js$match-case',
    ] : [], `${assetKey}: unexpected network compilation diagnostics`);
    return writer.toString();
}

// Synthetic known-function requests, not page visits or effectiveness estimates.
// Native results: 0 = unmatched, 1 = blocked, 2 = excepted.
const controls = [
    [ 'Georgia GA4 beacon', 'site.extension.uga.edu',
        'https://stats.g.doubleclick.net/g/collect?v=2', 'beacon', 0 ],
    [ 'GA script', 'publisher.example',
        'https://www.google-analytics.com/analytics.js', 'script', 0 ],
    [ 'GA fetch', 'publisher.example',
        'https://www.google-analytics.com/g/collect?v=2', 'xmlhttprequest', 0 ],
    [ 'GA measurement image', 'www.ondemandkorea.com',
        'https://www.google-analytics.com/collect?v=1', 'image', 2 ],
    [ 'GA object', 'publisher.example',
        'https://www.google-analytics.com/collect?v=1', 'object', 2 ],
    [ 'Twitter script', 'publisher.example',
        'https://static.ads-twitter.com/uwt.js', 'script', 2 ],
    [ 'Twitter XHR', 'publisher.example',
        'https://static.ads-twitter.com/uwt.js', 'xmlhttprequest', 2 ],
    [ 'Amazon ad-system script', 'www.howstuffworks.com',
        'https://c.amazon-adsystem.com/aax2/apstag.js', 'script', 1 ],
    [ 'YouTube ad playback', 'www.youtube.com',
        'https://rr1.googlevideo.com/initplayback?source=youtube&c=TVHTML5&oad=123',
        'xmlhttprequest', 1 ],
    [ 'DFP ad script', 'www.theweathernetwork.com',
        'https://s.twnmm.com/js/a/dfpad/b.js', 'script', 1 ],
    [ 'Adobe Audience Manager', 'www.theweathernetwork.com',
        'https://s.twnmm.com/js/a/adobe_audience_manager.js', 'script', 2 ],
    [ 'Fox News GTM script after badfilter', 'www.foxnews.com',
        'https://www.googletagmanager.com/gtm.js?id=GTM-TEST', 'script', 0 ],
    [ 'GTM object', 'publisher.example',
        'https://www.googletagmanager.com/gtm.js?id=GTM-TEST', 'object', 2 ],
    [ 'Quantserve object', 'publisher.example',
        'https://secure.quantserve.com/quant.js', 'object', 2 ],
    [ 'Ordinary image', 'publisher.example',
        'https://publisher.example/images/logo.png', 'image', 0 ],
];

staticNetFilteringEngine.reset();
try {
    for ( const assetKey of requiredLists ) {
        assert.ok(Object.hasOwn(assets, assetKey), `No pinned asset for ${assetKey}`);
        staticNetFilteringEngine.fromCompiled(new CompiledListReader(
            compile(assetKey, read(assets[assetKey]))
        ));
    }
    staticNetFilteringEngine.fromCompiled(new CompiledListReader(compile(
        'queree-eligibility-exceptions', eligibilityExceptions.join('\n')
    )));
    staticNetFilteringEngine.freeze();
    staticNetFilteringEngine.optimize();

    const context = new FilteringContext();
    for ( const [ name, host, url, type, expected ] of controls ) {
        const originURL = `https://${host}/`;
        context.fromDetails({ originURL, url, type })
            .setMethod('GET')
            .setIPAddress('')
            .setTabOrigin(originURL);
        const actual = staticNetFilteringEngine.matchRequest(context);
        const rule = actual === 0 ? '' : staticNetFilteringEngine.toLogData()?.raw;
        assert.equal(actual, expected, `${name}: ${type} ${url}; rule=${rule}`);
    }
    console.log(`Passed: ${controls.length} native ad-profile controls using controller configuration`);
} finally {
    staticNetFilteringEngine.reset();
}
