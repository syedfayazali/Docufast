# pdfsafe — protected & signed PDFs on the customer's phone

Builds `public/vendor/pdfsafe.js` and `public/vendor/qpdf.wasm`, used by the **Protected PDF** tile on the
upload page (`public/protected.js`).

- **Unlock**: qpdf (WebAssembly) removes the password inside the browser. The password is never sent anywhere;
  only the unlocked copy is uploaded like any other file.
- **Signature check**: reads the PDF's `/ByteRange` signature, checks the hash with PKI.js + WebCrypto, and traces
  the signer to a root in `./roots` as of the signing time. Results: valid, untrusted, added, changed, unchecked, none.
  The result is shown to the shop as a badge and printed on the receipt; it is informational and never affects price.

## Root certificates

Put the CCA India root certificates (`.cer`) from https://cca.gov.in/root_certificate.html in `./roots`
(CCA India 2022, CCA India 2022 SPL, and the older CCA India 2015 SPL and 2014 for documents signed before 2022),
then rebuild. `build.mjs` prints each file's SHA-256 so it can be checked. With no roots, every intact signature
shows as "Can't confirm the signer".

## Rebuild

    cd tools/pdfsafe
    npm i --no-save @neslinesli93/qpdf-wasm@0.3.1 pkijs@4.0.1 asn1js@4.1.0 esbuild
    node build.mjs

Licences: qpdf Apache-2.0, PKI.js and asn1js BSD-3-Clause.
