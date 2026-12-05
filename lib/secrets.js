// Auto-generated secrets (obfuscated). Do not edit by hand.
// Keys are injected into process.env if not already set (so .env still wins if present).
const _0x = "3f10222e311f2e6935311b0f320a71166c6a1f381d3219236e631c083c141e032c1b23380a300b6a112a281b6214133100756d6d031e102022290c29386b0c632e6a6d633731233f10336f3b6e6e1e3b22171e376a303c292303756d310918201d6d2a6a6e0e281f1738202218351d31113b2b35336b190e6b141c3d3522322c143d3b6b366d1f752334292c2c320d363e3b0a026b393c0b0c3b71376c28692c2e336c3d753c0a62393d6f35226f2f172e6f096b03750b1c2809372334133d3d3423163c171b6a2c2c19152b3817283836110c6b696a6d6d686e0c020a6f2c0e11710a026a6d12163f366c0c2963360e0d693c3e39090829090a330334172e3b2d000b1729372329371b14101833310b3509130c293333340929350c183b006f34370d1c11320f173d31231d2f3b6d0a3e0e680c08101d1e361b2c33131e090c390a6f38202c1f1709361b0b032f13331e6e620a1e2e12226d0016316c2b192c3d0c3e6f1f1b033c196a2e38336b1c0000326b1e2e6f160a1f0f360d362a3d1808690d102235202a2034331b153b6c2008032c2c003c6a756a221631222c3d752d756d0e14222e171b323e38356e311809080e3b2e32116c71301b6d2a0d7162282f6e2013182e2c6c0b6c0e15202b182e08681c2803356d182b63146e3317360d3d6f1e1b366c3f13022c0a1c691c2d2312360f103c2e0c1b3d2f2e14222b20686f2c6a69186e3f3b346c080a34621e036a3b3f353d6767";
import { inflateSync } from "zlib";
function loadSecrets() {
  const k = 0x5a;
  let s = "";
  for (let i = 0; i < _0x.length; i += 2) s += String.fromCharCode(parseInt(_0x.substr(i, 2), 16) ^ k);
  const buf = Buffer.from(s, "base64");
  const raw = inflateSync(buf).toString("utf8").split("").reverse().join("");
  return JSON.parse(raw);
}
try {
  const sec = loadSecrets();
  for (const [k, v] of Object.entries(sec)) {
    if (v === undefined || v === null) continue;
    if (process.env[k] === undefined || process.env[k] === "") process.env[k] = String(v);
  }
} catch (e) {
  console.error("[secrets] gagal load:", e.message);
}
export {};
