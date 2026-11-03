#!/usr/bin/env bash
#
# This script assumes a linux environment

set -e

echo "*** uBlock0.firefox: Creating web store package"

BLDIR=dist/build
DES="$BLDIR"/uBlock0.firefox
mkdir -p $DES
rm -rf $DES/*

echo "*** uBlock0.firefox: Copying common files"
bash ./tools/copy-common-files.sh $DES
rm "$DES"/js/queree/vendor/{commercial,corporate,institutional,public-interest}-domains.js
mkdir -p "$DES"/assets/queree
cp src/assets/queree/domain-index.bin "$DES"/assets/queree/
cp src/assets/queree/pdl-bloom.bin src/assets/queree/pdl-public-suffix-list.dat "$DES"/assets/queree/

# Firefox-specific
echo "*** uBlock0.firefox: Copying firefox-specific files"
cp platform/firefox/*.json $DES/
cp platform/firefox/*.js   $DES/js/

# Firefox store-specific
cp -R $DES/_locales/nb     $DES/_locales/no

# Firefox/webext-specific
rm $DES/img/icon_128.png

echo "*** uBlock0.firefox: Generating meta..."
python3 tools/make-firefox-meta.py $DES/

if [ "$1" = all ]; then
    echo "*** uBlock0.firefox: Creating package..."
    [ ! -e "$BLDIR/uBlock0.firefox.xpi" ] || rm "$BLDIR/uBlock0.firefox.xpi"
    pushd $DES > /dev/null
    zip ../$(basename $DES).xpi -qr *
    popd > /dev/null
elif [ -n "$1" ]; then
    echo "*** uBlock0.firefox: Creating versioned package..."
    pushd $DES > /dev/null
    zip ../$(basename $DES).xpi -qr *
    popd > /dev/null
    mv "$BLDIR"/uBlock0.firefox.xpi "$BLDIR"/uBlock0_"$1".firefox.xpi
fi

echo "*** uBlock0.firefox: Package done."
