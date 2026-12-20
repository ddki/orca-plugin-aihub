# Third-party code

`qrcode.cjs` is the unmodified `qrcode.js` from
[qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) 1.4.4 by
Kazuhiko Arase, licensed under the MIT License. It is vendored so the plugin can
render pairing QR codes offline without a build step or external dependency.

`mobile/vendor/noble.js` bundles the MIT-licensed
[@noble/ciphers](https://github.com/paulmillr/noble-ciphers) 2.5.0 (`aes.js` GCM)
and [@noble/hashes](https://github.com/paulmillr/noble-hashes) 2.5.1 (`hkdf`,
`hmac`, `sha2`) into one offline ES module. The mobile web client uses it so
protocol v2 encryption keeps working on plain-HTTP LAN pages where browsers do
not expose `crypto.subtle`.
