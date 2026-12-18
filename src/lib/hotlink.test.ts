import test from "node:test";
import assert from "node:assert/strict";
import { encodePages, pageUrls, safeBase, hotlinkApplies, skipsCopy } from "./hotlink";

const base = "https://m11.hentaiera.com/003/abcdef123/";

test("a regular gallery round-trips through the compact form", () => {
  const images = [`${base}1.webp`, `${base}2.jpg`, `${base}3.png`, `${base}4.gif`];
  const enc = encodePages(images)!;
  assert.deepEqual(enc, { base, exts: "wjpg" });
  assert.deepEqual(pageUrls({ srcBase: enc.base, srcExts: enc.exts }, 4, 1), images);
});

test("addresses that do not follow the n.ext shape are not kept", () => {
  assert.equal(encodePages([]), null);
  assert.equal(encodePages([`${base}1.webp`, `${base}3.webp`]), null); // a page missing
  assert.equal(encodePages([`${base}1.webp`, `https://other.example/2.webp`]), null); // a different folder
  assert.equal(encodePages([`${base}a.webp`]), null);
  assert.equal(encodePages([`${base}1.svg`]), null);
});

test("only plain https folders are accepted", () => {
  assert.equal(safeBase(base), true);
  for (const bad of ["http://x.com/a/", "https://x.com/a", "https://u:p@x.com/a/", 'https://x.com/a"/', "https://x.com/a b/", "javascript:alert(1)//", "https://x.com/a/?q=1/", 5, null]) {
    assert.equal(safeBase(bad), false, String(bad));
  }
});

test("stored addresses are used only when they cover every page", () => {
  assert.equal(pageUrls({ srcBase: base, srcExts: "ww" }, 3, 1), null);
  assert.equal(pageUrls({ srcBase: base, srcExts: "wx" }, 2, 1), null);
  assert.equal(pageUrls({ srcBase: null, srcExts: "ww" }, 2, 1), null);
  assert.equal(pageUrls({ srcBase: "http://x.com/a/", srcExts: "ww" }, 2, 1), null);
});

test("the switch: off by default, test lists works, on covers all", () => {
  assert.equal(hotlinkApplies({ mode: "off", works: new Set([5]), keepCopy: false }, 5), false);
  assert.equal(hotlinkApplies({ mode: "test", works: new Set([5]), keepCopy: false }, 5), true);
  assert.equal(hotlinkApplies({ mode: "test", works: new Set([5]), keepCopy: false }, 6), false);
  assert.equal(hotlinkApplies({ mode: "on", works: new Set(), keepCopy: false }, 6), true);
});

test("a Hitomi chapter points at our own proxy route, one address per page", () => {
  assert.deepEqual(pageUrls({ srcBase: "px:hitomi" }, 3, 77), ["/px/h/77/1.avif", "/px/h/77/2.avif", "/px/h/77/3.avif"]);
  assert.equal(pageUrls({ srcBase: "px:hitomi" }, 0, 77), null);
});

test("a MangaDex chapter points at our own route, and a switched-off address is not used", () => {
  const id = "6928ebb6-804f-4cf9-af5b-dd9337b75022";
  assert.deepEqual(pageUrls({ srcBase: `md:${id}` }, 2, 5), [`/px/m/${id}/1.jpg`, `/px/m/${id}/2.jpg`]);
  assert.equal(pageUrls({ srcBase: "md:not-a-uuid" }, 2, 5), null);
  assert.equal(pageUrls({ srcBase: `md:${id}`, srcOff: true }, 2, 5), null);
  assert.equal(pageUrls({ srcBase: base, srcExts: "ww", srcOff: true }, 2, 5), null);
});

test("a new import skips our own copy only when hotlinking is fully on, it has an address, and nobody has to review its pages", () => {
  const on = { mode: "on" as const, works: new Set<number>(), keepCopy: false };
  assert.equal(skipsCopy(on, "px:hitomi", false), true);
  assert.equal(skipsCopy(on, "https://x.com/a/", false), true);
  assert.equal(skipsCopy(on, null, false), false); // no address: our copy is the only source
  assert.equal(skipsCopy(on, "px:hitomi", true), false); // held for review: the review queue shows our copy
  assert.equal(skipsCopy({ ...on, mode: "test" }, "px:hitomi", false), false);
  assert.equal(skipsCopy({ ...on, mode: "off" }, "px:hitomi", false), false);
  assert.equal(skipsCopy({ ...on, keepCopy: true }, "px:hitomi", false), false); // the escape hatch
});
