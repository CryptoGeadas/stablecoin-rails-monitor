import { test } from "node:test";
import assert from "node:assert/strict";
import { FINALITY, finalBand, finalText } from "./finality.mjs";

test("the time-until-final band is right at and around 2 and 15 minutes", () => {
  assert.equal(finalBand({ seconds: 119 }), "good");
  assert.equal(finalBand({ seconds: 119.9 }), "good");
  assert.equal(finalBand({ seconds: 120 }), "middle");
  assert.equal(finalBand({ seconds: 121 }), "middle");
  assert.equal(finalBand({ seconds: 899 }), "middle");
  assert.equal(finalBand({ seconds: 900 }), "middle");
  assert.equal(finalBand({ seconds: 900.5 }), "weak");
  assert.equal(finalBand({ seconds: 901 }), "weak");
  assert.equal(finalBand({ seconds: 900, over: true }), "weak", "over 15 min is over the line");
  assert.equal(finalBand({ seconds: 60, over: true }), "good");
});

test("every chain's time until final has a rule and a source link from the chain's own docs", () => {
  for (const [chain, f] of Object.entries(FINALITY)) {
    assert.ok(f.seconds > 0, chain);
    assert.ok(f.rule.length > 40, chain);
    assert.match(f.source, /^https:\/\/(ethereum\.org|developers\.tron\.network|docs\.bnbchain\.org|docs\.arbitrum\.io|docs\.base\.org|solana\.com)\//, chain);
  }
  assert.deepEqual(Object.keys(FINALITY).sort(), ["Arbitrum", "BNB Chain", "Base", "Ethereum", "Solana", "Tron"]);
});

test("the time until final reads in seconds or minutes, as about N (#30)", () => {
  assert.equal(finalText({ seconds: 1.125 }), "about 1.1 s");
  assert.equal(finalText({ seconds: 57 }), "about 57 s");
  assert.equal(finalText({ seconds: 900 }), "about 15 min");
  assert.equal(finalText({ seconds: 900, over: true }), "Over 15 min");
});
